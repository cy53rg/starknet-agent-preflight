import { describe, expect, it } from "vitest";
import { evaluateSessionKeyPolicy } from "../src/index.js";

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

describe("Starknet AA session-key policy evaluator", () => {
  const basePolicy = {
    policyId: "sn-agent-01",
    expiresAt: 2_000_000_000,
    maxPerTxAtomic: "5000000",
    maxDailyAtomic: "20000000",
    spent24hAtomic: "5000000",
    allowedContracts: [STRK],
    allowedSelectors: ["transfer"],
  };

  it("allows compliant session-key transfer and blocks upgrade/admin selectors", () => {
    const ok = evaluateSessionKeyPolicy(basePolicy, {
      targetContract: STRK,
      selector: "transfer",
      valueAtomic: "2000000",
      nowUnix: 1_800_000_000,
    });
    expect(ok.allowed).toBe(true);

    const blocked = evaluateSessionKeyPolicy(
      { ...basePolicy, allowedSelectors: ["transfer", "upgrade"] },
      {
        targetContract: STRK,
        selector: "upgrade",
        valueAtomic: "0",
        nowUnix: 1_800_000_000,
      },
    );
    expect(blocked.allowed).toBe(false);

    const overCap = evaluateSessionKeyPolicy(basePolicy, {
      targetContract: STRK,
      selector: "transfer",
      valueAtomic: "6000000",
      nowUnix: 1_800_000_000,
    });
    expect(overCap.allowed).toBe(false);
  });
});
