import { STARKNET_PUBLIC_RPCS, type StarknetNetwork } from "./constants.js";
import { normalizeFelt } from "./felt.js";

export type FetchLike = typeof fetch;

export interface RpcOptions {
  network?: StarknetNetwork;
  rpcUrl?: string;
  rpcUrls?: readonly string[];
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export class StarknetRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  readonly endpoint: string;

  constructor(message: string, code: number, endpoint: string, data?: unknown) {
    super(message);
    this.name = "StarknetRpcError";
    this.code = code;
    this.endpoint = endpoint;
    this.data = data;
  }
}

export interface RpcCallResult<T> {
  result: T;
  endpoint: string;
  latencyMs: number;
}

export interface StarknetEntryPoint {
  selector: string;
  function_idx?: number;
  offset?: string | number;
}

export interface StarknetContractClass {
  sierra_program?: string[];
  program?: string;
  contract_class_version?: string;
  entry_points_by_type?: {
    EXTERNAL?: StarknetEntryPoint[];
    L1_HANDLER?: StarknetEntryPoint[];
    CONSTRUCTOR?: StarknetEntryPoint[];
  };
  abi?: string | unknown[];
}

export interface StarknetTxEvent {
  from_address: string;
  keys: string[];
  data: string[];
}

export interface StarknetTransactionReceipt {
  type?: string;
  transaction_hash: string;
  actual_fee?: { amount: string; unit?: string } | string;
  execution_status?: "SUCCEEDED" | "REVERTED" | string;
  finality_status?: "ACCEPTED_ON_L2" | "ACCEPTED_ON_L1" | "RECEIVED" | "REJECTED" | string;
  status?: string;
  revert_reason?: string;
  block_hash?: string;
  block_number?: number;
  events?: StarknetTxEvent[];
}

export function resolveRpcEndpoints(options: RpcOptions = {}): string[] {
  if (options.rpcUrl) {
    return [options.rpcUrl];
  }
  if (options.rpcUrls && options.rpcUrls.length > 0) {
    return [...options.rpcUrls];
  }
  const network = options.network ?? "mainnet";
  return [...STARKNET_PUBLIC_RPCS[network]];
}

// Contract-not-found / tx-not-found / execution errors are deterministic on-chain responses
// and should NOT be hidden by blindly masking them as transport failures.
function isDeterministicStarknetError(code: number): boolean {
  // 20: Contract not found, 21: Invalid message selector, 24: Block not found,
  // 29: Tx hash not found, 40: Contract error
  return code === 20 || code === 21 || code === 24 || code === 29 || code === 40;
}

export async function starknetRpcCall<T>(
  method: string,
  params: unknown[],
  options: RpcOptions = {}
): Promise<RpcCallResult<T>> {
  const endpoints = resolveRpcEndpoints(options);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) {
    throw new Error("No fetch implementation available in this runtime");
  }
  const timeoutMs = options.timeoutMs ?? 12000;
  const failures: string[] = [];

  for (const endpoint of endpoints) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params
        }),
        signal: controller.signal
      });

      if (!response.ok) {
        failures.push(`${endpoint}: HTTP ${response.status}`);
        continue;
      }

      const payload = (await response.json()) as {
        result?: T;
        error?: JsonRpcError;
      };

      if (payload.error) {
        const rpcErr = new StarknetRpcError(
          `Starknet RPC error (${payload.error.code}): ${payload.error.message}`,
          payload.error.code,
          endpoint,
          payload.error.data
        );
        if (isDeterministicStarknetError(payload.error.code)) {
          throw rpcErr;
        }
        failures.push(`${endpoint}: RPC ${payload.error.code} ${payload.error.message}`);
        continue;
      }

      if (payload.result === undefined) {
        failures.push(`${endpoint}: Missing result field`);
        continue;
      }

      return {
        result: payload.result,
        endpoint,
        latencyMs: Date.now() - started
      };
    } catch (err) {
      if (err instanceof StarknetRpcError && isDeterministicStarknetError(err.code)) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`${endpoint}: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(
    `All Starknet RPC endpoints failed for ${method}: ${failures.join(" | ")}`
  );
}

export async function rpcChainId(options: RpcOptions = {}): Promise<RpcCallResult<string>> {
  return starknetRpcCall<string>("starknet_chainId", [], options);
}

export async function rpcBlockNumber(options: RpcOptions = {}): Promise<RpcCallResult<number>> {
  return starknetRpcCall<number>("starknet_blockNumber", [], options);
}

export async function rpcSpecVersion(options: RpcOptions = {}): Promise<RpcCallResult<string>> {
  return starknetRpcCall<string>("starknet_specVersion", [], options);
}

export async function rpcGetClassHashAt(
  contractAddress: string,
  options: RpcOptions = {},
  blockId: string | Record<string, unknown> = "latest"
): Promise<RpcCallResult<string>> {
  return starknetRpcCall<string>(
    "starknet_getClassHashAt",
    [blockId, normalizeFelt(contractAddress)],
    options
  );
}

export async function rpcGetClassAt(
  contractAddress: string,
  options: RpcOptions = {},
  blockId: string | Record<string, unknown> = "latest"
): Promise<RpcCallResult<StarknetContractClass>> {
  return starknetRpcCall<StarknetContractClass>(
    "starknet_getClassAt",
    [blockId, normalizeFelt(contractAddress)],
    options
  );
}

export async function rpcCallContract(
  request: {
    contract_address: string;
    entry_point_selector: string;
    calldata: string[];
  },
  options: RpcOptions = {},
  blockId: string | Record<string, unknown> = "latest"
): Promise<RpcCallResult<string[]>> {
  return starknetRpcCall<string[]>(
    "starknet_call",
    [
      {
        contract_address: normalizeFelt(request.contract_address),
        entry_point_selector: normalizeFelt(request.entry_point_selector),
        calldata: request.calldata.map((c) => normalizeFelt(c))
      },
      blockId
    ],
    options
  );
}

export async function rpcGetTransactionReceipt(
  txHash: string,
  options: RpcOptions = {}
): Promise<RpcCallResult<StarknetTransactionReceipt>> {
  return starknetRpcCall<StarknetTransactionReceipt>(
    "starknet_getTransactionReceipt",
    [normalizeFelt(txHash)],
    options
  );
}
