import { describe, expect, it } from "vitest";
import {
  STARKNET_CHAIN_IDS,
  STARKNET_SELECTORS,
  preflightStarknetAccount,
  preflightStarknetContract,
  preflightStarknetNetwork,
} from "../src/index.js";

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ACCOUNT = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeRpcFetch(overrides: Partial<Record<string, unknown>> = {}) {
  return async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? "{}") as { method: string; id: number; params?: unknown };
    let result: unknown = "0x0";
    if (body.method in overrides) {
      const v = overrides[body.method];
      result = typeof v === "function" ? (v as (p: unknown) => unknown)(body.params) : v;
    } else if (body.method === "starknet_chainId") {
      result = STARKNET_CHAIN_IDS.mainnet.hex;
    } else if (body.method === "starknet_blockNumber") {
      result = 1_234_567;
    } else if (body.method === "starknet_specVersion") {
      result = "0.7.1";
    } else if (body.method === "starknet_getClassHashAt") {
      result = "0x02a1b2c3d4e5";
    } else if (body.method === "starknet_getClassAt") {
      result = {
        contract_class_version: "0.1.0",
        sierra_program: ["0x1"],
        entry_points_by_type: { EXTERNAL: [{ selector: "0x1", function_idx: 0 }] },
        abi: JSON.stringify([
          { type: "function", name: "__validate__" },
          { type: "function", name: "__execute__" },
          { type: "function", name: "transfer" },
          { type: "function", name: "balanceOf" },
        ]),
      };
    } else if (body.method === "starknet_call") {
      // 5 STRK / ETH (low, high)
      result = ["0x4563918244f40000", "0x0"];
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: body.id, result }),
      text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result }),
    };
  };
}

describe("Starknet JSON-RPC preflight verifier", () => {
  it("verifies Starknet Mainnet chainId SN_MAIN and block height", async () => {
    const res = await preflightStarknetNetwork({
      network: "mainnet",
      fetchImpl: makeRpcFetch(),
    });
    expect(res.verdict).toBe("PASS");
    expect(res.chainIdMatch).toBe(true);
    expect(res.blockNumber).toBe(1_234_567);
  });

  it("inspects Cairo 2 Sierra contract and detects AA entrypoints", async () => {
    const res = await preflightStarknetContract(STRK, {
      network: "mainnet",
      fetchImpl: makeRpcFetch(),
    });
    expect(res.deployed).toBe(true);
    expect(res.cairoVersion).toBe("cairo2");
    expect(res.isAccountContract).toBe(true);
    expect(res.knownTokenSymbol).toBe("STRK");
  });

  it("checks deployed Starknet AA account STRK and ETH fee balances", async () => {
    const res = await preflightStarknetAccount(ACCOUNT, {
      network: "mainnet",
      minStrk: "1.0",
      minEth: "0.001",
      fetchImpl: makeRpcFetch(),
    });
    expect(res.deployed).toBe(true);
    expect(res.verdict).toBe("PASS");
    expect(STARKNET_SELECTORS.balanceOf).toBeTruthy();
  });
});
