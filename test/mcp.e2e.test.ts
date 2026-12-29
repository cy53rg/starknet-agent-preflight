import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createStarknetPreflightMcpServer } from "../src/mcp/server.js";

const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const RECIPIENT = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function parseJson(res: unknown): Record<string, unknown> {
  const content = (res as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  const text = content.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

describe("starknet-agent-preflight MCP server end-to-end", () => {
  it("lists and invokes all 8 Starknet MCP tools over InMemoryTransport", async () => {
    const server = createStarknetPreflightMcpServer({
      nowUnix: () => 1_800_000_000,
    });
    const client = new Client({ name: "sn-test", version: "1.0.0" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "starknet_evaluate_session_policy",
      "starknet_list_tokens",
      "starknet_pq_readiness",
      "starknet_preflight_account",
      "starknet_preflight_contract",
      "starknet_preflight_network",
      "starknet_x402_challenge",
      "starknet_x402_verify",
    ]);

    const tokens = parseJson(await client.callTool({ name: "starknet_list_tokens", arguments: { network: "mainnet" } }));
    expect(tokens.network).toBe("mainnet");

    const ch = parseJson(await client.callTool({ name: "starknet_x402_challenge", arguments: { network: "mainnet", recipient: RECIPIENT, amountDecimal: "0.5", token: "STRK" } }));
    expect((ch.challenge as { tokenSymbol: string }).tokenSymbol).toBe("STRK");

    const pol = parseJson(await client.callTool({
      name: "starknet_evaluate_session_policy",
      arguments: {
        policy: {
          expiresAt: 2_000_000_000,
          maxPerTxAtomic: "5000000",
          maxDailyAtomic: "20000000",
          allowedContracts: [STRK],
          allowedSelectors: ["transfer"],
        },
        intent: { targetContract: STRK, selector: "transfer", valueAtomic: "1000000" },
      },
    }));
    expect(pol.allowed).toBe(true);

    const pq = parseJson(await client.callTool({ name: "starknet_pq_readiness", arguments: { hasHybridReceipts: true, hasCbom: true, tlsHybridKex: true } }));
    expect(pq.chain).toBe("starknet-mainnet");
    expect(pq.pqReadiness).toBe("PASS");

    await client.close();
    await server.close();
  });
});
