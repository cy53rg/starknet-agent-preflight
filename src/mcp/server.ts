import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  getStarknetTokens,
  STARKNET_CHAIN_IDS,
  STARKNET_PUBLIC_RPCS
} from "../starknet/constants.js";
import {
  preflightStarknetAccount,
  preflightStarknetContract,
  preflightStarknetNetwork
} from "../starknet/preflight.js";
import type { FetchLike } from "../starknet/rpc.js";
import {
  buildX402ResponseHeaders,
  createStarknetX402Challenge,
  FileReplayStore,
  MemoryReplayStore,
  verifyStarknetX402Payment,
  type ReplayStore
} from "../x402/index.js";
import { evaluateSessionKeyPolicy } from "../policy/index.js";
import { evaluatePqReadiness } from "../pq/index.js";

export interface McpServerDeps {
  fetchImpl?: FetchLike;
  replayStore?: ReplayStore;
  nowUnix?: () => number;
}

const networkSchema = z.enum(["mainnet", "sepolia"]).default("mainnet");

function jsonResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2)
      }
    ],
    isError
  };
}

export function createStarknetPreflightMcpServer(
  deps: McpServerDeps = {}
): McpServer {
  const server = new McpServer({
    name: "starknet-agent-preflight",
    version: "0.1.0"
  });

  const defaultReplayStore = deps.replayStore ?? new MemoryReplayStore();

  server.tool(
    "starknet_preflight_network",
    "Verify Starknet Mainnet or Sepolia JSON-RPC liveness, chainId (SN_MAIN / SN_SEPOLIA), specVersion, and latest block number.",
    {
      network: networkSchema.describe("Starknet network (mainnet or sepolia)"),
      rpcUrl: z.string().url().optional().describe("Optional custom Starknet JSON-RPC URL")
    },
    async ({ network, rpcUrl }) => {
      try {
        const report = await preflightStarknetNetwork({
          network,
          rpcUrl,
          fetchImpl: deps.fetchImpl
        });
        return jsonResult(report, report.verdict === "FAIL");
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  server.tool(
    "starknet_preflight_contract",
    "Validate a Starknet felt252 contract address, fetch live class hash and ABI, detect Cairo 2 Sierra vs Cairo 0 legacy, upgradeable entrypoints, Account Abstraction (__validate__, __execute__), and session/outside-execution capabilities.",
    {
      address: z.string().min(1).describe("Starknet contract felt252 hex address (0x...)"),
      network: networkSchema.describe("Starknet network (mainnet or sepolia)"),
      rpcUrl: z.string().url().optional().describe("Optional custom Starknet JSON-RPC URL")
    },
    async ({ address, network, rpcUrl }) => {
      try {
        const report = await preflightStarknetContract(address, {
          network,
          rpcUrl,
          fetchImpl: deps.fetchImpl
        });
        return jsonResult(report, report.verdict === "FAIL");
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  server.tool(
    "starknet_preflight_account",
    "Verify whether a Starknet Account Abstraction wallet is deployed, inspect its class hash and AA entrypoints, check STRK and ETH fee balances (and optional USDC), and flag undeployed counterfactual or unfunded accounts before agent execution.",
    {
      address: z.string().min(1).describe("Starknet account felt252 hex address (0x...)"),
      network: networkSchema.describe("Starknet network (mainnet or sepolia)"),
      rpcUrl: z.string().url().optional().describe("Optional custom Starknet JSON-RPC URL"),
      minStrk: z.string().optional().describe("Optional warning threshold in decimal STRK (e.g. '1.0')"),
      minEth: z.string().optional().describe("Optional warning threshold in decimal ETH (e.g. '0.001')"),
      includeUsdc: z.boolean().default(false).describe("Also query official USDC balance"),
      allowUndeployed: z.boolean().default(false).describe("Treat undeployed counterfactual account as WARN instead of FAIL")
    },
    async ({ address, network, rpcUrl, minStrk, minEth, includeUsdc, allowUndeployed }) => {
      try {
        const report = await preflightStarknetAccount(address, {
          network,
          rpcUrl,
          minStrk,
          minEth,
          includeUsdc,
          allowUndeployed,
          fetchImpl: deps.fetchImpl
        });
        return jsonResult(report, report.verdict === "FAIL");
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  server.tool(
    "starknet_x402_challenge",
    "Build a Starknet HTTP 402 x402 payment challenge and response headers for STRK, ETH, USDC, or a custom Starknet ERC-20 token.",
    {
      recipient: z.string().min(1).describe("Recipient Starknet felt252 hex address"),
      amountDecimal: z.string().min(1).describe("Decimal token amount (e.g. '0.5' or '2.0')"),
      token: z.string().default("STRK").describe("Token symbol (STRK, ETH, USDC) or custom ERC-20 felt252 address"),
      decimals: z.number().int().min(0).max(36).optional().describe("Decimals when using a custom ERC-20 address"),
      network: networkSchema.describe("Starknet network (mainnet or sepolia)"),
      ttlSeconds: z.number().int().positive().default(300).describe("Challenge expiry TTL in seconds"),
      resource: z.string().optional().describe("Protected HTTP resource path or URL"),
      memo: z.string().optional().describe("Optional payment memo")
    },
    async ({ recipient, amountDecimal, token, decimals, network, ttlSeconds, resource, memo }) => {
      try {
        const challenge = createStarknetX402Challenge({
          network,
          recipient,
          amountDecimal,
          token,
          decimals,
          ttlSeconds,
          resource,
          memo,
          nowUnix: deps.nowUnix ? deps.nowUnix() : undefined
        });
        const headers = buildX402ResponseHeaders(challenge);
        return jsonResult({ challenge, headers });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  server.tool(
    "starknet_x402_verify",
    "Verify a Starknet x402 payment transaction receipt on-chain: checks execution_status SUCCEEDED, finality ACCEPTED_ON_L2/L1, ERC-20 Transfer event (Cairo 2 indexed or Cairo 0 unindexed), recipient match, minimum uint256 amount, and atomic replay protection.",
    {
      txHash: z.string().min(1).describe("Starknet transaction hash felt252 (0x...)"),
      recipient: z.string().min(1).describe("Expected recipient Starknet felt252 address"),
      minAmountDecimal: z.string().optional().describe("Minimum required amount in decimal units (e.g. '0.5')"),
      minAmountAtomic: z.string().optional().describe("Minimum required amount in atomic integer units"),
      token: z.string().default("STRK").describe("Token symbol (STRK, ETH, USDC) or custom ERC-20 felt252 address"),
      decimals: z.number().int().min(0).max(36).optional().describe("Decimals when using a custom ERC-20 address"),
      expectedSender: z.string().optional().describe("Optional expected sender felt252 address"),
      expiresAt: z.number().int().optional().describe("Optional unix timestamp challenge expiry"),
      network: networkSchema.describe("Starknet network (mainnet or sepolia)"),
      rpcUrl: z.string().url().optional().describe("Optional custom Starknet JSON-RPC URL"),
      replayFile: z.string().optional().describe("Optional path to persistent atomic FileReplayStore JSON file")
    },
    async ({
      txHash,
      recipient,
      minAmountDecimal,
      minAmountAtomic,
      token,
      decimals,
      expectedSender,
      expiresAt,
      network,
      rpcUrl,
      replayFile
    }) => {
      try {
        const store = replayFile ? new FileReplayStore(replayFile) : defaultReplayStore;
        const result = await verifyStarknetX402Payment({
          txHash,
          recipient,
          minAmountDecimal,
          minAmountAtomic,
          token,
          decimals,
          expectedSender,
          expiresAt,
          network,
          rpcUrl,
          replayStore: store,
          nowUnix: deps.nowUnix ? deps.nowUnix() : undefined,
          fetchImpl: deps.fetchImpl
        });
        return jsonResult(result, !result.valid);
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  server.tool(
    "starknet_evaluate_session_policy",
    "Evaluate a proposed Starknet Account Abstraction session-key call against per-tx cap, 24h rolling cap, contract allowlist, selector allowlist/blocklist, and expiry timestamp guardrails.",
    {
      policy: z.object({
        policyId: z.string().optional(),
        network: networkSchema.optional(),
        accountAddress: z.string().optional(),
        sessionPublicKey: z.string().optional(),
        expiresAt: z.number().int().describe("Session key expiry unix timestamp in seconds"),
        maxPerTxAtomic: z.string().describe("Max spend per transaction in atomic units"),
        maxDailyAtomic: z.string().describe("Max cumulative 24h spend in atomic units"),
        spent24hAtomic: z.string().optional().describe("Already spent in rolling 24h window in atomic units"),
        allowedContracts: z.array(z.string()).describe("Allowed target contract felt252 addresses"),
        allowedSelectors: z.array(z.string()).describe("Allowed entrypoint names or felt252 selectors"),
        blockedSelectors: z.array(z.string()).optional().describe("Optional custom blocked selectors list"),
        allowAnyContract: z.boolean().optional(),
        warnUtilizationPercent: z.number().min(1).max(100).optional()
      }),
      intent: z.object({
        targetContract: z.string().describe("Target contract felt252 address"),
        selector: z.string().describe("Entrypoint name (e.g. 'transfer') or felt252 selector"),
        valueAtomic: z.string().optional().describe("Spend amount in atomic units (default '0')"),
        nowUnix: z.number().int().optional()
      })
    },
    async ({ policy, intent }) => {
      try {
        const result = evaluateSessionKeyPolicy(policy, {
          ...intent,
          nowUnix: intent.nowUnix ?? (deps.nowUnix ? deps.nowUnix() : undefined)
        });
        return jsonResult(result, !result.allowed);
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  server.tool(
    "starknet_list_tokens",
    "List verified official Starknet token addresses (STRK, ETH, USDC), chainId metadata, and default public JSON-RPC endpoints for Mainnet or Sepolia.",
    {
      network: networkSchema.describe("Starknet network (mainnet or sepolia)")
    },
    async ({ network }) => {
      return jsonResult({
        network,
        chainId: STARKNET_CHAIN_IDS[network],
        defaultRpcs: STARKNET_PUBLIC_RPCS[network],
        tokens: getStarknetTokens(network)
      });
    }
  );

  server.tool(
    "starknet_pq_readiness",
    "Evaluate post-quantum readiness for a Starknet native AA account, Cairo validator, or x402 rail and return a deterministic PASS/WARN/FAIL score and migration guidance.",
    {
      address: z.string().optional(),
      chain: z.string().default("starknet-mainnet"),
      outboundTxCount: z.number().int().nonnegative().default(0),
      isSmartAccount: z.boolean().default(true),
      staticUpgradeAdmin: z.boolean().default(false),
      hardcodedEcrecoverOrBn254: z.boolean().default(false),
      hasHybridReceipts: z.boolean().default(false),
      hasCbom: z.boolean().default(false),
      tlsHybridKex: z.boolean().default(false)
    },
    async (args) => {
      const report = evaluatePqReadiness({ ...args, chain: args.chain ?? "starknet-mainnet" });
      return jsonResult(report, report.pqReadiness === "FAIL");
    }
  );

  return server;
}

export async function startStdioMcpServer(deps: McpServerDeps = {}): Promise<void> {
  const server = createStarknetPreflightMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
