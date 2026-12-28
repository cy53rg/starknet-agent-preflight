import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FileReplayStore,
  MemoryReplayStore,
  STARKNET_SELECTORS,
  createStarknetX402Challenge,
  verifyStarknetX402Payment,
} from "../src/index.js";

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const RECIPIENT = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SENDER = "0x0199999999999999999999999999999999999999999999999999999999999999";
const TX_HASH = "0x0555555555555555555555555555555555555555555555555555555555555555";

function makeReceiptFetch(amountLowHex = "0xde0b6b3a7640000", execStatus = "SUCCEEDED") {
  return async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? "{}") as { id: number };
    const receipt = {
      transaction_hash: TX_HASH,
      execution_status: execStatus,
      finality_status: "ACCEPTED_ON_L2",
      block_number: 999_999,
      events: [
        {
          from_address: STRK,
          keys: [STARKNET_SELECTORS.Transfer, SENDER, RECIPIENT],
          data: [amountLowHex, "0x0"],
        },
      ],
    };
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: "2.0", id: body.id, result: receipt }),
      text: async () => JSON.stringify({ jsonrpc: "2.0", id: body.id, result: receipt }),
    };
  };
}

describe("Starknet x402 STRK/USDC payment rail", () => {
  it("builds a Starknet x402 challenge and verifies an on-chain Transfer receipt with replay blocking", async () => {
    const ch = createStarknetX402Challenge({
      network: "mainnet",
      token: "STRK",
      recipient: RECIPIENT,
      amountDecimal: "1.0",
      nowUnix: 1_750_000_000,
    });
    expect(ch.tokenSymbol).toBe("STRK");
    expect(ch.amountAtomic).toBe("1000000000000000000");

    const store = new MemoryReplayStore();
    const ok = await verifyStarknetX402Payment({
      txHash: TX_HASH,
      recipient: RECIPIENT,
      minAmountDecimal: "1.0",
      token: "STRK",
      network: "mainnet",
      replayStore: store,
      fetchImpl: makeReceiptFetch(),
    });
    expect(ok.valid).toBe(true);

    const replay = await verifyStarknetX402Payment({
      txHash: TX_HASH,
      recipient: RECIPIENT,
      minAmountDecimal: "1.0",
      token: "STRK",
      network: "mainnet",
      replayStore: store,
      fetchImpl: makeReceiptFetch(),
    });
    expect(replay.valid).toBe(false);
  });

  it("persists consumed tx hashes across restarts in FileReplayStore and rejects reverted txs", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sn-x402-"));
    const p = path.join(tmp, "replay.json");
    const store1 = new FileReplayStore(p);

    const reverted = await verifyStarknetX402Payment({
      txHash: TX_HASH,
      recipient: RECIPIENT,
      minAmountDecimal: "1.0",
      token: "STRK",
      network: "mainnet",
      replayStore: store1,
      fetchImpl: makeReceiptFetch("0xde0b6b3a7640000", "REVERTED"),
    });
    expect(reverted.valid).toBe(false);

    const accepted = await verifyStarknetX402Payment({
      txHash: TX_HASH,
      recipient: RECIPIENT,
      minAmountDecimal: "1.0",
      token: "STRK",
      network: "mainnet",
      replayStore: store1,
      fetchImpl: makeReceiptFetch(),
    });
    expect(accepted.valid).toBe(true);

    const store2 = new FileReplayStore(p);
    expect(store2.has(accepted.replayKey)).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
