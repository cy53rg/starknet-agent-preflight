import {
  findStarknetToken,
  STARKNET_CHAIN_IDS,
  STARKNET_SELECTORS,
  type StarknetNetwork
} from "./constants.js";
import {
  decodeShortString,
  feltEquals,
  formatTokenAmount,
  isValidFelt252,
  normalizeFelt,
  padFelt64,
  parseTokenAmount,
  parseUint256
} from "./felt.js";
import {
  rpcBlockNumber,
  rpcCallContract,
  rpcChainId,
  rpcGetClassAt,
  rpcGetClassHashAt,
  rpcSpecVersion,
  StarknetRpcError,
  type RpcOptions,
  type StarknetContractClass
} from "./rpc.js";

export type PreflightVerdict = "PASS" | "WARN" | "FAIL";

export interface PreflightFinding {
  severity: "INFO" | "WARN" | "FAIL";
  code: string;
  message: string;
}

export interface NetworkPreflightReport {
  network: StarknetNetwork;
  endpoint: string;
  chainIdHex: string;
  chainIdName: string;
  expectedChainIdHex: string;
  chainIdMatch: boolean;
  blockNumber: number;
  specVersion: string | null;
  latencyMs: number;
  findings: PreflightFinding[];
  verdict: PreflightVerdict;
}

export interface ContractPreflightReport {
  network: StarknetNetwork;
  address: string;
  paddedAddress: string;
  endpoint: string;
  deployed: boolean;
  classHash: string | null;
  cairoVersion: "cairo2" | "cairo0" | "unknown";
  contractClassVersion: string | null;
  isAccountContract: boolean;
  isUpgradeable: boolean;
  supportsOutsideExecution: boolean;
  isErc20Like: boolean;
  externalEntryPointCount: number;
  detectedFunctions: string[];
  upgradeEntrypoints: string[];
  aaEntrypoints: string[];
  sessionEntrypoints: string[];
  knownTokenSymbol: string | null;
  findings: PreflightFinding[];
  verdict: PreflightVerdict;
}

export interface AccountTokenBalance {
  symbol: string;
  address: string;
  decimals: number;
  rawAtomic: string;
  formatted: string;
}

export interface AccountPreflightOptions extends RpcOptions {
  minStrk?: string;
  minEth?: string;
  includeUsdc?: boolean;
  allowUndeployed?: boolean;
}

export interface AccountPreflightReport {
  network: StarknetNetwork;
  address: string;
  paddedAddress: string;
  endpoint: string;
  deployed: boolean;
  classHash: string | null;
  cairoVersion: "cairo2" | "cairo0" | "unknown";
  isAccountContract: boolean;
  isUpgradeable: boolean;
  supportsOutsideExecution: boolean;
  balances: {
    STRK: AccountTokenBalance;
    ETH: AccountTokenBalance;
    USDC?: AccountTokenBalance;
  };
  hasFeeFunds: boolean;
  findings: PreflightFinding[];
  verdict: PreflightVerdict;
}

function computeVerdict(findings: PreflightFinding[]): PreflightVerdict {
  if (findings.some((f) => f.severity === "FAIL")) return "FAIL";
  if (findings.some((f) => f.severity === "WARN")) return "WARN";
  return "PASS";
}

interface AbiItem {
  type?: string;
  name?: string;
  items?: AbiItem[];
}

function extractAbiFunctionNames(abi: string | unknown[] | undefined): string[] {
  if (!abi) return [];
  let parsed: unknown = abi;
  if (typeof abi === "string") {
    try {
      parsed = JSON.parse(abi);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];

  const names = new Set<string>();
  const walk = (items: AbiItem[]) => {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "function" && typeof item.name === "string") {
        names.add(item.name);
      } else if (item.type === "interface" && Array.isArray(item.items)) {
        walk(item.items);
      }
    }
  };
  walk(parsed as AbiItem[]);
  return [...names];
}

function extractExternalSelectors(cls: StarknetContractClass): Set<string> {
  const set = new Set<string>();
  const externals = cls.entry_points_by_type?.EXTERNAL ?? [];
  for (const ep of externals) {
    if (ep && typeof ep.selector === "string" && isValidFelt252(ep.selector)) {
      set.add(normalizeFelt(ep.selector));
    }
  }
  return set;
}

const UPGRADE_FUNCTION_NAMES = [
  "upgrade",
  "replace_class",
  "replace_class_hash",
  "set_implementation"
];

const AA_FUNCTION_NAMES = [
  "__validate__",
  "__execute__",
  "__validate_declare__",
  "__validate_deploy__",
  "is_valid_signature",
  "isValidSignature"
];

const SESSION_OUTSIDE_FUNCTION_NAMES = [
  "execute_from_outside",
  "execute_from_outside_v2",
  "is_valid_outside_execution_nonce",
  "add_session",
  "revoke_session",
  "register_session"
];

function inspectContractClass(cls: StarknetContractClass) {
  const cairoVersion: "cairo2" | "cairo0" | "unknown" = Array.isArray(cls.sierra_program)
    ? "cairo2"
    : typeof cls.program === "string"
      ? "cairo0"
      : "unknown";

  const abiFunctions = extractAbiFunctionNames(cls.abi);
  const fnSet = new Set(abiFunctions);
  const selectors = extractExternalSelectors(cls);

  const hasEntrypoint = (name: string, selectorHex?: string): boolean => {
    if (fnSet.has(name)) return true;
    if (selectorHex && selectors.has(normalizeFelt(selectorHex))) return true;
    return false;
  };

  const upgradeEntrypoints: string[] = [];
  for (const name of UPGRADE_FUNCTION_NAMES) {
    const sel = (STARKNET_SELECTORS as Record<string, string>)[name];
    if (hasEntrypoint(name, sel)) upgradeEntrypoints.push(name);
  }

  const aaEntrypoints: string[] = [];
  for (const name of AA_FUNCTION_NAMES) {
    const sel = (STARKNET_SELECTORS as Record<string, string>)[name];
    if (hasEntrypoint(name, sel)) aaEntrypoints.push(name);
  }

  const sessionEntrypoints: string[] = [];
  for (const name of SESSION_OUTSIDE_FUNCTION_NAMES) {
    const sel = (STARKNET_SELECTORS as Record<string, string>)[name];
    if (hasEntrypoint(name, sel)) sessionEntrypoints.push(name);
  }

  const hasValidate = aaEntrypoints.includes("__validate__");
  const hasExecute = aaEntrypoints.includes("__execute__");
  const isAccountContract = hasValidate && hasExecute;
  const isUpgradeable = upgradeEntrypoints.length > 0;
  const supportsOutsideExecution = sessionEntrypoints.length > 0;

  const hasBalanceOf =
    hasEntrypoint("balanceOf", STARKNET_SELECTORS.balanceOf) ||
    hasEntrypoint("balance_of", STARKNET_SELECTORS.balance_of);
  const hasTransfer = hasEntrypoint("transfer", STARKNET_SELECTORS.transfer);
  const isErc20Like = hasBalanceOf && hasTransfer;

  return {
    cairoVersion,
    contractClassVersion: cls.contract_class_version ?? null,
    abiFunctions,
    externalEntryPointCount: selectors.size,
    upgradeEntrypoints,
    aaEntrypoints,
    sessionEntrypoints,
    isAccountContract,
    isUpgradeable,
    supportsOutsideExecution,
    isErc20Like
  };
}

export async function preflightStarknetNetwork(
  options: RpcOptions = {}
): Promise<NetworkPreflightReport> {
  const network: StarknetNetwork = options.network ?? "mainnet";
  const expected = STARKNET_CHAIN_IDS[network];
  const findings: PreflightFinding[] = [];

  const chainRes = await rpcChainId(options);
  const pinnedOptions: RpcOptions = { ...options, rpcUrl: chainRes.endpoint };
  const blockRes = await rpcBlockNumber(pinnedOptions);

  let specVersion: string | null = null;
  try {
    const specRes = await rpcSpecVersion(pinnedOptions);
    specVersion = specRes.result;
  } catch {
    specVersion = null;
  }

  const chainIdHex = normalizeFelt(chainRes.result);
  let chainIdName = chainIdHex;
  try {
    chainIdName = decodeShortString(chainIdHex);
  } catch {
    chainIdName = chainIdHex;
  }

  const chainIdMatch = feltEquals(chainIdHex, expected.hex);
  if (!chainIdMatch) {
    findings.push({
      severity: "FAIL",
      code: "CHAIN_ID_MISMATCH",
      message: `RPC returned chainId ${chainIdName} (${chainIdHex}), expected ${expected.name} (${expected.hex})`
    });
  } else {
    findings.push({
      severity: "INFO",
      code: "CHAIN_ID_VERIFIED",
      message: `Verified Starknet ${expected.name} (${chainIdHex}) at block ${blockRes.result}`
    });
  }

  if (blockRes.result <= 0) {
    findings.push({
      severity: "WARN",
      code: "LOW_BLOCK_NUMBER",
      message: `RPC returned non-positive block number ${blockRes.result}`
    });
  }

  return {
    network,
    endpoint: chainRes.endpoint,
    chainIdHex,
    chainIdName,
    expectedChainIdHex: expected.hex,
    chainIdMatch,
    blockNumber: blockRes.result,
    specVersion,
    latencyMs: chainRes.latencyMs + blockRes.latencyMs,
    findings,
    verdict: computeVerdict(findings)
  };
}

export async function preflightStarknetContract(
  address: string,
  options: RpcOptions = {}
): Promise<ContractPreflightReport> {
  const network: StarknetNetwork = options.network ?? "mainnet";
  const findings: PreflightFinding[] = [];

  if (!isValidFelt252(address)) {
    findings.push({
      severity: "FAIL",
      code: "INVALID_ADDRESS",
      message: `Contract address "${address}" is not a valid Starknet felt252 hex value`
    });
    return {
      network,
      address,
      paddedAddress: address,
      endpoint: options.rpcUrl ?? "",
      deployed: false,
      classHash: null,
      cairoVersion: "unknown",
      contractClassVersion: null,
      isAccountContract: false,
      isUpgradeable: false,
      supportsOutsideExecution: false,
      isErc20Like: false,
      externalEntryPointCount: 0,
      detectedFunctions: [],
      upgradeEntrypoints: [],
      aaEntrypoints: [],
      sessionEntrypoints: [],
      knownTokenSymbol: null,
      findings,
      verdict: "FAIL"
    };
  }

  const normalized = normalizeFelt(address);
  const padded = padFelt64(address);
  const knownToken = findStarknetToken(network, normalized);

  let classHash: string;
  let endpoint: string;
  try {
    const res = await rpcGetClassHashAt(normalized, options);
    classHash = normalizeFelt(res.result);
    endpoint = res.endpoint;
  } catch (err) {
    if (err instanceof StarknetRpcError && err.code === 20) {
      findings.push({
        severity: "FAIL",
        code: "CONTRACT_NOT_DEPLOYED",
        message: `No deployed contract class found at ${padded} on Starknet ${network}`
      });
      return {
        network,
        address: normalized,
        paddedAddress: padded,
        endpoint: err.endpoint,
        deployed: false,
        classHash: null,
        cairoVersion: "unknown",
        contractClassVersion: null,
        isAccountContract: false,
        isUpgradeable: false,
        supportsOutsideExecution: false,
        isErc20Like: false,
        externalEntryPointCount: 0,
        detectedFunctions: [],
        upgradeEntrypoints: [],
        aaEntrypoints: [],
        sessionEntrypoints: [],
        knownTokenSymbol: knownToken?.symbol ?? null,
        findings,
        verdict: "FAIL"
      };
    }
    throw err;
  }

  const pinnedOptions: RpcOptions = { ...options, rpcUrl: endpoint };
  const classRes = await rpcGetClassAt(normalized, pinnedOptions);
  const inspected = inspectContractClass(classRes.result);

  if (inspected.cairoVersion === "cairo2") {
    findings.push({
      severity: "INFO",
      code: "CAIRO2_SIERRA",
      message: `Contract uses Cairo 2 Sierra class (${inspected.contractClassVersion ?? "sierra"}) with class hash ${classHash}`
    });
  } else if (inspected.cairoVersion === "cairo0") {
    findings.push({
      severity: "WARN",
      code: "LEGACY_CAIRO0",
      message: `Contract uses legacy Cairo 0 class hash ${classHash}; verify ABI and upgrade posture before high-value calls`
    });
  } else {
    findings.push({
      severity: "WARN",
      code: "UNKNOWN_CLASS_FORMAT",
      message: "RPC returned a class definition without sierra_program or legacy Cairo 0 program fields"
    });
  }

  if (inspected.isUpgradeable) {
    findings.push({
      severity: "WARN",
      code: "UPGRADEABLE_CONTRACT",
      message: `Contract exposes upgrade entrypoints (${inspected.upgradeEntrypoints.join(", ")}); class logic can change under admin authority`
    });
  }

  if (inspected.isAccountContract) {
    findings.push({
      severity: "INFO",
      code: "ACCOUNT_ABSTRACTION_CONTRACT",
      message: `Contract implements Starknet Account Abstraction (${inspected.aaEntrypoints.join(", ")})`
    });
  }

  if (inspected.supportsOutsideExecution) {
    findings.push({
      severity: "INFO",
      code: "OUTSIDE_EXECUTION_OR_SESSION_SUPPORT",
      message: `Contract exposes outside-execution or session-key entrypoints (${inspected.sessionEntrypoints.join(", ")})`
    });
  }

  if (knownToken) {
    findings.push({
      severity: "INFO",
      code: "KNOWN_OFFICIAL_TOKEN",
      message: `Matches verified Starknet ${network} token ${knownToken.symbol} (${knownToken.name}, ${knownToken.decimals} decimals)`
    });
  }

  return {
    network,
    address: normalized,
    paddedAddress: padded,
    endpoint,
    deployed: true,
    classHash,
    cairoVersion: inspected.cairoVersion,
    contractClassVersion: inspected.contractClassVersion,
    isAccountContract: inspected.isAccountContract,
    isUpgradeable: inspected.isUpgradeable,
    supportsOutsideExecution: inspected.supportsOutsideExecution,
    isErc20Like: inspected.isErc20Like,
    externalEntryPointCount: inspected.externalEntryPointCount,
    detectedFunctions: inspected.abiFunctions,
    upgradeEntrypoints: inspected.upgradeEntrypoints,
    aaEntrypoints: inspected.aaEntrypoints,
    sessionEntrypoints: inspected.sessionEntrypoints,
    knownTokenSymbol: knownToken?.symbol ?? null,
    findings,
    verdict: computeVerdict(findings)
  };
}

async function queryErc20Balance(
  tokenAddress: string,
  accountAddress: string,
  options: RpcOptions
): Promise<{ raw: bigint; endpoint: string }> {
  try {
    const res = await rpcCallContract(
      {
        contract_address: tokenAddress,
        entry_point_selector: STARKNET_SELECTORS.balanceOf,
        calldata: [accountAddress]
      },
      options
    );
    const raw = parseUint256(res.result[0] ?? "0x0", res.result[1] ?? "0x0");
    return { raw, endpoint: res.endpoint };
  } catch (err) {
    // Fallback to Cairo 2 snake_case balance_of selector if camelCase balanceOf is unavailable
    if (err instanceof StarknetRpcError && (err.code === 21 || err.code === 40)) {
      const res = await rpcCallContract(
        {
          contract_address: tokenAddress,
          entry_point_selector: STARKNET_SELECTORS.balance_of,
          calldata: [accountAddress]
        },
        options
      );
      const raw = parseUint256(res.result[0] ?? "0x0", res.result[1] ?? "0x0");
      return { raw, endpoint: res.endpoint };
    }
    throw err;
  }
}

export async function preflightStarknetAccount(
  address: string,
  options: AccountPreflightOptions = {}
): Promise<AccountPreflightReport> {
  const network: StarknetNetwork = options.network ?? "mainnet";
  const strkToken = findStarknetToken(network, "STRK")!;
  const ethToken = findStarknetToken(network, "ETH")!;
  const usdcToken = findStarknetToken(network, "USDC")!;
  const findings: PreflightFinding[] = [];

  const zeroBalance = (t: typeof strkToken): AccountTokenBalance => ({
    symbol: t.symbol,
    address: t.address,
    decimals: t.decimals,
    rawAtomic: "0",
    formatted: "0"
  });

  if (!isValidFelt252(address)) {
    findings.push({
      severity: "FAIL",
      code: "INVALID_ACCOUNT_ADDRESS",
      message: `Account address "${address}" is not a valid Starknet felt252 hex value`
    });
    return {
      network,
      address,
      paddedAddress: address,
      endpoint: options.rpcUrl ?? "",
      deployed: false,
      classHash: null,
      cairoVersion: "unknown",
      isAccountContract: false,
      isUpgradeable: false,
      supportsOutsideExecution: false,
      balances: {
        STRK: zeroBalance(strkToken),
        ETH: zeroBalance(ethToken)
      },
      hasFeeFunds: false,
      findings,
      verdict: "FAIL"
    };
  }

  const normalized = normalizeFelt(address);
  const padded = padFelt64(address);

  let deployed = false;
  let classHash: string | null = null;
  let endpoint = options.rpcUrl ?? "";
  let cairoVersion: "cairo2" | "cairo0" | "unknown" = "unknown";
  let isAccountContract = false;
  let isUpgradeable = false;
  let supportsOutsideExecution = false;

  try {
    const chRes = await rpcGetClassHashAt(normalized, options);
    deployed = true;
    classHash = normalizeFelt(chRes.result);
    endpoint = chRes.endpoint;

    const pinned: RpcOptions = { ...options, rpcUrl: endpoint };
    const clsRes = await rpcGetClassAt(normalized, pinned);
    const inspected = inspectContractClass(clsRes.result);
    cairoVersion = inspected.cairoVersion;
    isAccountContract = inspected.isAccountContract;
    isUpgradeable = inspected.isUpgradeable;
    supportsOutsideExecution = inspected.supportsOutsideExecution;

    if (!isAccountContract) {
      findings.push({
        severity: "WARN",
        code: "NOT_STANDARD_AA_ACCOUNT",
        message: `Deployed contract at ${padded} does not expose both __validate__ and __execute__ AA entrypoints`
      });
    } else {
      findings.push({
        severity: "INFO",
        code: "ACCOUNT_DEPLOYED",
        message: `Account contract is deployed (${cairoVersion}, class hash ${classHash})`
      });
    }

    if (supportsOutsideExecution) {
      findings.push({
        severity: "INFO",
        code: "SESSION_OR_OUTSIDE_EXECUTION_READY",
        message: "Account supports outside execution or session-key delegation"
      });
    }
  } catch (err) {
    if (err instanceof StarknetRpcError && err.code === 20) {
      deployed = false;
      endpoint = err.endpoint;
      findings.push({
        severity: options.allowUndeployed ? "WARN" : "FAIL",
        code: "UNDEPLOYED_COUNTERFACTUAL_ACCOUNT",
        message: `Account ${padded} is not deployed on Starknet ${network}; send a DEPLOY_ACCOUNT transaction before invoking contracts`
      });
    } else {
      throw err;
    }
  }

  const balanceOpts: RpcOptions = endpoint ? { ...options, rpcUrl: endpoint } : options;
  const strkRes = await queryErc20Balance(strkToken.address, normalized, balanceOpts);
  endpoint = endpoint || strkRes.endpoint;
  const pinnedBalanceOpts: RpcOptions = { ...options, rpcUrl: endpoint };
  const ethRes = await queryErc20Balance(ethToken.address, normalized, pinnedBalanceOpts);

  let usdcBalance: AccountTokenBalance | undefined;
  if (options.includeUsdc) {
    try {
      const usdcRes = await queryErc20Balance(usdcToken.address, normalized, pinnedBalanceOpts);
      usdcBalance = {
        symbol: usdcToken.symbol,
        address: usdcToken.address,
        decimals: usdcToken.decimals,
        rawAtomic: usdcRes.raw.toString(),
        formatted: formatTokenAmount(usdcRes.raw, usdcToken.decimals)
      };
    } catch {
      findings.push({
        severity: "WARN",
        code: "USDC_BALANCE_UNAVAILABLE",
        message: `Could not query USDC balance at ${usdcToken.address}`
      });
    }
  }

  const strkBal: AccountTokenBalance = {
    symbol: strkToken.symbol,
    address: strkToken.address,
    decimals: strkToken.decimals,
    rawAtomic: strkRes.raw.toString(),
    formatted: formatTokenAmount(strkRes.raw, strkToken.decimals)
  };

  const ethBal: AccountTokenBalance = {
    symbol: ethToken.symbol,
    address: ethToken.address,
    decimals: ethToken.decimals,
    rawAtomic: ethRes.raw.toString(),
    formatted: formatTokenAmount(ethRes.raw, ethToken.decimals)
  };

  const hasFeeFunds = strkRes.raw > 0n || ethRes.raw > 0n;
  const minStrkAtomic = options.minStrk
    ? parseTokenAmount(options.minStrk, strkToken.decimals)
    : 0n;
  const minEthAtomic = options.minEth
    ? parseTokenAmount(options.minEth, ethToken.decimals)
    : 0n;

  if (!hasFeeFunds) {
    findings.push({
      severity: "FAIL",
      code: "UNFUNDED_ACCOUNT",
      message: "Account has zero STRK and zero ETH balance; cannot pay Starknet L2 transaction fees"
    });
  } else {
    if (minStrkAtomic > 0n && strkRes.raw < minStrkAtomic) {
      findings.push({
        severity: "WARN",
        code: "LOW_STRK_FEE_BUFFER",
        message: `STRK balance (${strkBal.formatted}) is below configured threshold (${options.minStrk} STRK)`
      });
    }
    if (minEthAtomic > 0n && ethRes.raw < minEthAtomic) {
      findings.push({
        severity: "WARN",
        code: "LOW_ETH_FEE_BUFFER",
        message: `ETH balance (${ethBal.formatted}) is below configured threshold (${options.minEth} ETH)`
      });
    }
  }

  return {
    network,
    address: normalized,
    paddedAddress: padded,
    endpoint,
    deployed,
    classHash,
    cairoVersion,
    isAccountContract,
    isUpgradeable,
    supportsOutsideExecution,
    balances: {
      STRK: strkBal,
      ETH: ethBal,
      ...(usdcBalance ? { USDC: usdcBalance } : {})
    },
    hasFeeFunds,
    findings,
    verdict: computeVerdict(findings)
  };
}
