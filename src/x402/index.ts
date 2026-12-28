import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  findStarknetToken,
  STARKNET_CHAIN_IDS,
  STARKNET_SELECTORS,
  type StarknetNetwork
} from "../starknet/constants.js";
import {
  feltEquals,
  formatTokenAmount,
  isValidFelt252,
  normalizeFelt,
  padFelt64,
  parseTokenAmount,
  parseUint256
} from "../starknet/felt.js";
import {
  rpcGetTransactionReceipt,
  type FetchLike,
  type RpcOptions,
  type StarknetTxEvent
} from "../starknet/rpc.js";

export interface StarknetX402Challenge {
  version: "starknet-x402-v1";
  challengeId: string;
  network: StarknetNetwork;
  chainIdHex: string;
  chainIdName: string;
  tokenSymbol: string;
  tokenAddress: string;
  decimals: number;
  recipient: string;
  amountAtomic: string;
  amountDecimal: string;
  expiresAt: number;
  resource?: string;
  memo?: string;
}

export interface StarknetX402PaymentHeader {
  version: "starknet-x402-v1";
  challengeId?: string;
  network: StarknetNetwork;
  txHash: string;
  payer?: string;
}

export interface CreateChallengeParams {
  network?: StarknetNetwork;
  /** Token symbol ("STRK", "ETH", "USDC") or custom ERC-20 felt252 address. */
  token?: string;
  /** Custom token decimals if using a non-standard token address. */
  decimals?: number;
  recipient: string;
  /** Decimal token amount (e.g. "0.25" or "1.5"). */
  amountDecimal: string;
  /** Expiry TTL in seconds (default 300). */
  ttlSeconds?: number;
  nowUnix?: number;
  resource?: string;
  memo?: string;
  challengeId?: string;
}

export interface ReplayStore {
  has(key: string): boolean;
  /** Atomically records key if absent. Returns true if newly recorded, false if already consumed (replay). */
  consume(key: string, metadata?: Record<string, unknown>): boolean;
}

export class MemoryReplayStore implements ReplayStore {
  private readonly seen = new Map<string, Record<string, unknown>>();

  has(key: string): boolean {
    return this.seen.has(key);
  }

  consume(key: string, metadata: Record<string, unknown> = {}): boolean {
    if (this.seen.has(key)) return false;
    this.seen.set(key, { ...metadata, recordedAt: Date.now() });
    return true;
  }
}

export class FileReplayStore implements ReplayStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  private readAll(): Record<string, Record<string, unknown>> {
    if (!fs.existsSync(this.filePath)) return {};
    const raw = fs.readFileSync(this.filePath, "utf8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Record<string, unknown>>;
    return parsed && typeof parsed === "object" ? parsed : {};
  }

  private writeAtomic(data: Record<string, Record<string, unknown>>): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  has(key: string): boolean {
    const data = this.readAll();
    return Object.prototype.hasOwnProperty.call(data, key);
  }

  consume(key: string, metadata: Record<string, unknown> = {}): boolean {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const lockPath = `${this.filePath}.lock`;
    let lockFd: number | null = null;

    // Spin briefly for exclusive lock file to prevent concurrent double-consume races
    const deadline = Date.now() + 2500;
    while (lockFd === null) {
      try {
        lockFd = fs.openSync(lockPath, "wx");
      } catch (err) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out acquiring replay lock at ${lockPath}: ${String(err)}`);
        }
        const start = Date.now();
        while (Date.now() - start < 15) {
          // short spin
        }
      }
    }

    try {
      const data = this.readAll();
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        return false;
      }
      data[key] = { ...metadata, recordedAt: Date.now() };
      this.writeAtomic(data);
      return true;
    } finally {
      try {
        fs.closeSync(lockFd);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }
}

export function resolveX402Token(
  network: StarknetNetwork,
  tokenInput = "STRK",
  customDecimals?: number
): { symbol: string; address: string; decimals: number } {
  const known = findStarknetToken(network, tokenInput);
  if (known) {
    return {
      symbol: known.symbol,
      address: padFelt64(known.address),
      decimals: known.decimals
    };
  }
  if (!isValidFelt252(tokenInput)) {
    throw new Error(
      `Unknown Starknet token "${tokenInput}". Use STRK, ETH, USDC, or a valid felt252 ERC-20 address.`
    );
  }
  return {
    symbol: "ERC20",
    address: padFelt64(tokenInput),
    decimals: customDecimals ?? 18
  };
}

export function createStarknetX402Challenge(
  params: CreateChallengeParams
): StarknetX402Challenge {
  const network: StarknetNetwork = params.network ?? "mainnet";
  if (!isValidFelt252(params.recipient)) {
    throw new Error(`Invalid recipient felt252 address: "${params.recipient}"`);
  }
  const token = resolveX402Token(network, params.token ?? "STRK", params.decimals);
  const amountAtomic = parseTokenAmount(params.amountDecimal, token.decimals);
  if (amountAtomic <= 0n) {
    throw new Error("x402 challenge amount must be greater than zero");
  }
  const nowUnix = params.nowUnix ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = params.ttlSeconds ?? 300;
  const chain = STARKNET_CHAIN_IDS[network];
  const challengeId =
    params.challengeId ?? `snx402_${crypto.randomBytes(12).toString("hex")}`;

  return {
    version: "starknet-x402-v1",
    challengeId,
    network,
    chainIdHex: chain.hex,
    chainIdName: chain.name,
    tokenSymbol: token.symbol,
    tokenAddress: token.address,
    decimals: token.decimals,
    recipient: padFelt64(params.recipient),
    amountAtomic: amountAtomic.toString(),
    amountDecimal: formatTokenAmount(amountAtomic, token.decimals),
    expiresAt: nowUnix + ttlSeconds,
    ...(params.resource ? { resource: params.resource } : {}),
    ...(params.memo ? { memo: params.memo } : {})
  };
}

export function encodeX402Header(payload: StarknetX402Challenge | StarknetX402PaymentHeader): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeX402Header<T = unknown>(encoded: string): T {
  const raw = Buffer.from(encoded.trim(), "base64url").toString("utf8");
  return JSON.parse(raw) as T;
}

export function buildX402ResponseHeaders(challenge: StarknetX402Challenge): Record<string, string> {
  const encoded = encodeX402Header(challenge);
  return {
    "X-Payment-Required": encoded,
    "WWW-Authenticate": `X402 network="starknet:${challenge.network}", token="${challenge.tokenSymbol}", recipient="${challenge.recipient}", amount="${challenge.amountAtomic}", challenge="${challenge.challengeId}"`
  };
}

export interface ParsedStarknetTransfer {
  eventIndex: number;
  tokenAddress: string;
  from: string;
  to: string;
  amountAtomic: bigint;
  layout: "cairo2-indexed" | "cairo0-unindexed";
}

// Parses both Cairo 2 OpenZeppelin indexed Transfer events:
//   keys: [TransferSelector, from, to], data: [amount_low, amount_high]
// and Cairo 0 / unindexed Transfer events:
//   keys: [TransferSelector], data: [from, to, amount_low, amount_high]
export function parseStarknetTransferEvents(
  events: readonly StarknetTxEvent[]
): ParsedStarknetTransfer[] {
  const matches: ParsedStarknetTransfer[] = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || !Array.isArray(ev.keys) || ev.keys.length === 0) continue;
    if (!feltEquals(ev.keys[0], STARKNET_SELECTORS.Transfer)) continue;
    if (!isValidFelt252(ev.from_address)) continue;

    // Cairo 2 indexed layout: keys=[Transfer, from, to], data=[low, high]
    if (
      ev.keys.length >= 3 &&
      Array.isArray(ev.data) &&
      ev.data.length >= 2 &&
      isValidFelt252(ev.keys[1]) &&
      isValidFelt252(ev.keys[2])
    ) {
      try {
        const amountAtomic = parseUint256(ev.data[0], ev.data[1]);
        matches.push({
          eventIndex: i,
          tokenAddress: normalizeFelt(ev.from_address),
          from: normalizeFelt(ev.keys[1]),
          to: normalizeFelt(ev.keys[2]),
          amountAtomic,
          layout: "cairo2-indexed"
        });
        continue;
      } catch {
        // fall through to unindexed parser
      }
    }

    // Cairo 0 / unindexed layout: keys=[Transfer], data=[from, to, low, high]
    if (
      ev.keys.length === 1 &&
      Array.isArray(ev.data) &&
      ev.data.length >= 4 &&
      isValidFelt252(ev.data[0]) &&
      isValidFelt252(ev.data[1])
    ) {
      try {
        const amountAtomic = parseUint256(ev.data[2], ev.data[3]);
        matches.push({
          eventIndex: i,
          tokenAddress: normalizeFelt(ev.from_address),
          from: normalizeFelt(ev.data[0]),
          to: normalizeFelt(ev.data[1]),
          amountAtomic,
          layout: "cairo0-unindexed"
        });
      } catch {
        // ignore malformed event
      }
    }
  }

  return matches;
}

export interface VerifyStarknetX402Params extends RpcOptions {
  txHash: string;
  recipient: string;
  /** Minimum payment amount in atomic units (string) OR use minAmountDecimal. */
  minAmountAtomic?: string;
  /** Minimum payment amount in decimal units (e.g. "0.5"). */
  minAmountDecimal?: string;
  /** Token symbol ("STRK", "ETH", "USDC") or custom ERC-20 felt252 address. */
  token?: string;
  decimals?: number;
  expectedSender?: string;
  expiresAt?: number;
  nowUnix?: number;
  replayStore?: ReplayStore;
}

export interface StarknetX402VerificationResult {
  valid: boolean;
  network: StarknetNetwork;
  endpoint: string;
  txHash: string;
  executionStatus: string | null;
  finalityStatus: string | null;
  blockNumber: number | null;
  tokenSymbol: string;
  tokenAddress: string;
  recipient: string;
  matchedSender: string | null;
  matchedAmountAtomic: string | null;
  matchedAmountDecimal: string | null;
  matchedEventLayout: "cairo2-indexed" | "cairo0-unindexed" | null;
  replayKey: string;
  replayed: boolean;
  reason: string;
}

export async function verifyStarknetX402Payment(
  params: VerifyStarknetX402Params
): Promise<StarknetX402VerificationResult> {
  const network: StarknetNetwork = params.network ?? "mainnet";
  const token = resolveX402Token(network, params.token ?? "STRK", params.decimals);
  const nowUnix = params.nowUnix ?? Math.floor(Date.now() / 1000);

  const fail = (
    reason: string,
    extra: Partial<StarknetX402VerificationResult> = {}
  ): StarknetX402VerificationResult => ({
    valid: false,
    network,
    endpoint: extra.endpoint ?? params.rpcUrl ?? "",
    txHash: isValidFelt252(params.txHash) ? normalizeFelt(params.txHash) : params.txHash,
    executionStatus: extra.executionStatus ?? null,
    finalityStatus: extra.finalityStatus ?? null,
    blockNumber: extra.blockNumber ?? null,
    tokenSymbol: token.symbol,
    tokenAddress: token.address,
    recipient: isValidFelt252(params.recipient) ? padFelt64(params.recipient) : params.recipient,
    matchedSender: extra.matchedSender ?? null,
    matchedAmountAtomic: extra.matchedAmountAtomic ?? null,
    matchedAmountDecimal: extra.matchedAmountDecimal ?? null,
    matchedEventLayout: extra.matchedEventLayout ?? null,
    replayKey: extra.replayKey ?? `${network}:${params.txHash}`,
    replayed: extra.replayed ?? false,
    reason
  });

  if (!isValidFelt252(params.txHash)) {
    return fail(`Invalid Starknet transaction hash felt252: "${params.txHash}"`);
  }
  if (!isValidFelt252(params.recipient)) {
    return fail(`Invalid recipient felt252 address: "${params.recipient}"`);
  }
  if (params.expectedSender && !isValidFelt252(params.expectedSender)) {
    return fail(`Invalid expectedSender felt252 address: "${params.expectedSender}"`);
  }
  if (params.expiresAt !== undefined && nowUnix > params.expiresAt) {
    return fail(`Payment challenge expired at unix ${params.expiresAt} (current ${nowUnix})`);
  }

  let minAtomic: bigint;
  if (params.minAmountAtomic !== undefined) {
    if (!/^\d+$/.test(params.minAmountAtomic.trim())) {
      return fail(`Invalid minAmountAtomic: "${params.minAmountAtomic}"`);
    }
    minAtomic = BigInt(params.minAmountAtomic.trim());
  } else if (params.minAmountDecimal !== undefined) {
    minAtomic = parseTokenAmount(params.minAmountDecimal, token.decimals);
  } else {
    return fail("Either minAmountAtomic or minAmountDecimal is required");
  }

  const normalizedTxHash = normalizeFelt(params.txHash);
  const replayKey = `${network}:${normalizedTxHash}`;

  if (params.replayStore?.has(replayKey)) {
    return fail(`Transaction ${normalizedTxHash} has already been redeemed (replay rejected)`, {
      replayKey,
      replayed: true
    });
  }

  const receiptRes = await rpcGetTransactionReceipt(normalizedTxHash, params);
  const receipt = receiptRes.result;
  const executionStatus = receipt.execution_status ?? null;
  const finalityStatus = receipt.finality_status ?? receipt.status ?? null;
  const blockNumber = receipt.block_number ?? null;

  if (executionStatus !== "SUCCEEDED") {
    return fail(
      `Transaction execution_status is "${executionStatus ?? "UNKNOWN"}" (must be "SUCCEEDED")${receipt.revert_reason ? `: ${receipt.revert_reason}` : ""}`,
      {
        endpoint: receiptRes.endpoint,
        executionStatus,
        finalityStatus,
        blockNumber,
        replayKey
      }
    );
  }

  if (finalityStatus !== "ACCEPTED_ON_L2" && finalityStatus !== "ACCEPTED_ON_L1") {
    return fail(
      `Transaction finality_status is "${finalityStatus ?? "UNKNOWN"}" (must be ACCEPTED_ON_L2 or ACCEPTED_ON_L1)`,
      {
        endpoint: receiptRes.endpoint,
        executionStatus,
        finalityStatus,
        blockNumber,
        replayKey
      }
    );
  }

  const transfers = parseStarknetTransferEvents(receipt.events ?? []);
  const matchingTokenAndRecipient = transfers.filter(
    (t) =>
      feltEquals(t.tokenAddress, token.address) &&
      feltEquals(t.to, params.recipient) &&
      (!params.expectedSender || feltEquals(t.from, params.expectedSender))
  );

  if (matchingTokenAndRecipient.length === 0) {
    return fail(
      `No matching ${token.symbol} Transfer event to recipient ${padFelt64(params.recipient)} found in transaction receipt`,
      {
        endpoint: receiptRes.endpoint,
        executionStatus,
        finalityStatus,
        blockNumber,
        replayKey
      }
    );
  }

  // Pick largest matching transfer event (or sum if multiple? Standard x402 checks a single matching transfer >= minAtomic)
  const best = matchingTokenAndRecipient.reduce((a, b) =>
    b.amountAtomic > a.amountAtomic ? b : a
  );

  if (best.amountAtomic < minAtomic) {
    return fail(
      `Matched ${token.symbol} transfer amount ${formatTokenAmount(best.amountAtomic, token.decimals)} (${best.amountAtomic.toString()}) is below required ${formatTokenAmount(minAtomic, token.decimals)} (${minAtomic.toString()})`,
      {
        endpoint: receiptRes.endpoint,
        executionStatus,
        finalityStatus,
        blockNumber,
        matchedSender: padFelt64(best.from),
        matchedAmountAtomic: best.amountAtomic.toString(),
        matchedAmountDecimal: formatTokenAmount(best.amountAtomic, token.decimals),
        matchedEventLayout: best.layout,
        replayKey
      }
    );
  }

  if (params.replayStore) {
    const consumed = params.replayStore.consume(replayKey, {
      network,
      txHash: normalizedTxHash,
      tokenAddress: token.address,
      recipient: padFelt64(params.recipient),
      amountAtomic: best.amountAtomic.toString()
    });
    if (!consumed) {
      return fail(`Transaction ${normalizedTxHash} was concurrently redeemed (replay rejected)`, {
        endpoint: receiptRes.endpoint,
        executionStatus,
        finalityStatus,
        blockNumber,
        matchedSender: padFelt64(best.from),
        matchedAmountAtomic: best.amountAtomic.toString(),
        matchedAmountDecimal: formatTokenAmount(best.amountAtomic, token.decimals),
        matchedEventLayout: best.layout,
        replayKey,
        replayed: true
      });
    }
  }

  return {
    valid: true,
    network,
    endpoint: receiptRes.endpoint,
    txHash: normalizedTxHash,
    executionStatus,
    finalityStatus,
    blockNumber,
    tokenSymbol: token.symbol,
    tokenAddress: token.address,
    recipient: padFelt64(params.recipient),
    matchedSender: padFelt64(best.from),
    matchedAmountAtomic: best.amountAtomic.toString(),
    matchedAmountDecimal: formatTokenAmount(best.amountAtomic, token.decimals),
    matchedEventLayout: best.layout,
    replayKey,
    replayed: false,
    reason: `Verified ${formatTokenAmount(best.amountAtomic, token.decimals)} ${token.symbol} transfer (${finalityStatus})`
  };
}

export interface StarknetX402MiddlewareOptions {
  /** Allowed Starknet networks (default ["mainnet", "sepolia"]). */
  allowedNetworks?: readonly StarknetNetwork[];
  /** Optional allowlist of token symbols or felt252 addresses. */
  allowedTokens?: readonly string[];
  /** Optional allowlist of recipient felt252 addresses. */
  allowedRecipients?: readonly string[];
  /** Maximum spend per request in atomic token units (required guardrail). */
  maxSpendAtomic: string;
  /** Callback that executes the Starknet ERC-20 transfer and returns the txHash. */
  pay: (challenge: StarknetX402Challenge) => Promise<{ txHash: string; payer?: string }>;
  nowUnix?: () => number;
}

export function withStarknetX402(
  options: StarknetX402MiddlewareOptions,
  fetchImpl: FetchLike = globalThis.fetch
): FetchLike {
  const maxSpend = BigInt(options.maxSpendAtomic);
  const allowedNetworks = options.allowedNetworks ?? ["mainnet", "sepolia"];

  const wrapped: FetchLike = async (input, init) => {
    const firstResponse = await fetchImpl(input, init);
    if (firstResponse.status !== 402) {
      return firstResponse;
    }

    const encodedHeader = firstResponse.headers.get("x-payment-required");
    if (!encodedHeader) {
      return firstResponse;
    }

    const challenge = decodeX402Header<StarknetX402Challenge>(encodedHeader);
    if (challenge.version !== "starknet-x402-v1") {
      throw new Error(`Unsupported x402 challenge version: ${String(challenge.version)}`);
    }

    const nowUnix = options.nowUnix ? options.nowUnix() : Math.floor(Date.now() / 1000);
    if (nowUnix > challenge.expiresAt) {
      throw new Error(`Refusing expired Starknet x402 challenge ${challenge.challengeId}`);
    }

    if (!allowedNetworks.includes(challenge.network)) {
      throw new Error(`Starknet x402 network "${challenge.network}" is not allowed`);
    }

    if (options.allowedTokens && options.allowedTokens.length > 0) {
      const tokenOk = options.allowedTokens.some(
        (allowed) =>
          allowed.toUpperCase() === challenge.tokenSymbol.toUpperCase() ||
          feltEquals(allowed, challenge.tokenAddress)
      );
      if (!tokenOk) {
        throw new Error(
          `Starknet x402 token "${challenge.tokenSymbol}" (${challenge.tokenAddress}) is not allowlisted`
        );
      }
    }

    if (options.allowedRecipients && options.allowedRecipients.length > 0) {
      const recipientOk = options.allowedRecipients.some((allowed) =>
        feltEquals(allowed, challenge.recipient)
      );
      if (!recipientOk) {
        throw new Error(`Starknet x402 recipient ${challenge.recipient} is not allowlisted`);
      }
    }

    const requiredAmount = BigInt(challenge.amountAtomic);
    if (requiredAmount > maxSpend) {
      throw new Error(
        `Starknet x402 requested amount ${requiredAmount.toString()} exceeds local maxSpendAtomic ${maxSpend.toString()}`
      );
    }

    const payment = await options.pay(challenge);
    const paymentHeader: StarknetX402PaymentHeader = {
      version: "starknet-x402-v1",
      challengeId: challenge.challengeId,
      network: challenge.network,
      txHash: normalizeFelt(payment.txHash),
      ...(payment.payer ? { payer: padFelt64(payment.payer) } : {})
    };

    const retryHeaders = new Headers(init?.headers ?? {});
    retryHeaders.set("X-PAYMENT", encodeX402Header(paymentHeader));

    return fetchImpl(input, {
      ...init,
      headers: retryHeaders
    });
  };

  return wrapped;
}
