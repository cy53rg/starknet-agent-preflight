#!/usr/bin/env node
import fs from "node:fs";
import {
  getStarknetTokens,
  STARKNET_CHAIN_IDS,
  STARKNET_PUBLIC_RPCS,
  type StarknetNetwork
} from "../starknet/constants.js";
import {
  preflightStarknetAccount,
  preflightStarknetContract,
  preflightStarknetNetwork
} from "../starknet/preflight.js";
import {
  buildX402ResponseHeaders,
  createStarknetX402Challenge,
  FileReplayStore,
  verifyStarknetX402Payment
} from "../x402/index.js";
import {
  evaluateSessionKeyPolicy,
  type SessionKeyPolicy
} from "../policy/index.js";
import { startStdioMcpServer } from "../mcp/server.js";

function parseArgs(argv: string[]): {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
} {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const val = flags[key];
  return typeof val === "string" ? val : undefined;
}

function getBoolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true || flags[key] === "true";
}

function parseNetwork(flags: Record<string, string | boolean>): StarknetNetwork {
  const raw = getStringFlag(flags, "network") ?? "mainnet";
  if (raw === "mainnet" || raw === "sepolia") return raw;
  throw new Error(`Invalid --network "${raw}". Expected "mainnet" or "sepolia".`);
}

function printHelp(): void {
  const help = [
    "starknet-agent-preflight CLI",
    "",
    "Usage:",
    "  starknet-agent-preflight network [--network mainnet|sepolia] [--rpc <url>]",
    "  starknet-agent-preflight contract <address> [--network mainnet|sepolia] [--rpc <url>]",
    "  starknet-agent-preflight account <address> [--network mainnet|sepolia] [--rpc <url>] [--min-strk <dec>] [--min-eth <dec>] [--usdc] [--allow-undeployed]",
    "  starknet-agent-preflight tokens [--network mainnet|sepolia]",
    "  starknet-agent-preflight x402-challenge --recipient <felt> --amount <dec> [--token STRK|ETH|USDC|<felt>] [--network mainnet|sepolia] [--ttl <sec>] [--resource <path>] [--memo <text>]",
    "  starknet-agent-preflight x402-verify --tx <hash> --recipient <felt> (--min-amount <dec> | --min-atomic <int>) [--token STRK|ETH|USDC|<felt>] [--network mainnet|sepolia] [--rpc <url>] [--sender <felt>] [--replay-file <path>]",
    "  starknet-agent-preflight policy --policy <json-or-file> --target <felt> --selector <name-or-hex> [--amount <atomic>]",
    "  starknet-agent-preflight mcp"
  ].join("\n");
  console.log(help);
}

async function main(): Promise<void> {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "mcp") {
    await startStdioMcpServer();
    return;
  }

  if (command === "tokens") {
    const network = parseNetwork(flags);
    console.log(
      JSON.stringify(
        {
          network,
          chainId: STARKNET_CHAIN_IDS[network],
          defaultRpcs: STARKNET_PUBLIC_RPCS[network],
          tokens: getStarknetTokens(network)
        },
        null,
        2
      )
    );
    return;
  }

  if (command === "network") {
    const network = parseNetwork(flags);
    const rpcUrl = getStringFlag(flags, "rpc");
    const report = await preflightStarknetNetwork({ network, rpcUrl });
    console.log(JSON.stringify(report, null, 2));
    if (report.verdict === "FAIL") process.exitCode = 1;
    return;
  }

  if (command === "contract") {
    const address = positional[0] ?? getStringFlag(flags, "address");
    if (!address) {
      throw new Error("Missing contract address. Usage: starknet-agent-preflight contract <felt252>");
    }
    const network = parseNetwork(flags);
    const rpcUrl = getStringFlag(flags, "rpc");
    const report = await preflightStarknetContract(address, { network, rpcUrl });
    console.log(JSON.stringify(report, null, 2));
    if (report.verdict === "FAIL") process.exitCode = 1;
    return;
  }

  if (command === "account") {
    const address = positional[0] ?? getStringFlag(flags, "address");
    if (!address) {
      throw new Error("Missing account address. Usage: starknet-agent-preflight account <felt252>");
    }
    const network = parseNetwork(flags);
    const rpcUrl = getStringFlag(flags, "rpc");
    const report = await preflightStarknetAccount(address, {
      network,
      rpcUrl,
      minStrk: getStringFlag(flags, "min-strk"),
      minEth: getStringFlag(flags, "min-eth"),
      includeUsdc: getBoolFlag(flags, "usdc"),
      allowUndeployed: getBoolFlag(flags, "allow-undeployed")
    });
    console.log(JSON.stringify(report, null, 2));
    if (report.verdict === "FAIL") process.exitCode = 1;
    return;
  }

  if (command === "x402-challenge") {
    const recipient = getStringFlag(flags, "recipient");
    const amountDecimal = getStringFlag(flags, "amount");
    if (!recipient || !amountDecimal) {
      throw new Error("Missing --recipient or --amount");
    }
    const network = parseNetwork(flags);
    const ttlRaw = getStringFlag(flags, "ttl");
    const challenge = createStarknetX402Challenge({
      network,
      recipient,
      amountDecimal,
      token: getStringFlag(flags, "token") ?? "STRK",
      ttlSeconds: ttlRaw ? Number(ttlRaw) : 300,
      resource: getStringFlag(flags, "resource"),
      memo: getStringFlag(flags, "memo")
    });
    console.log(
      JSON.stringify(
        {
          challenge,
          headers: buildX402ResponseHeaders(challenge)
        },
        null,
        2
      )
    );
    return;
  }

  if (command === "x402-verify") {
    const txHash = getStringFlag(flags, "tx");
    const recipient = getStringFlag(flags, "recipient");
    const minAmountDecimal = getStringFlag(flags, "min-amount");
    const minAmountAtomic = getStringFlag(flags, "min-atomic");
    if (!txHash || !recipient || (!minAmountDecimal && !minAmountAtomic)) {
      throw new Error("Missing --tx, --recipient, or --min-amount/--min-atomic");
    }
    const network = parseNetwork(flags);
    const replayFile = getStringFlag(flags, "replay-file");
    const result = await verifyStarknetX402Payment({
      txHash,
      recipient,
      minAmountDecimal,
      minAmountAtomic,
      token: getStringFlag(flags, "token") ?? "STRK",
      expectedSender: getStringFlag(flags, "sender"),
      network,
      rpcUrl: getStringFlag(flags, "rpc"),
      replayStore: replayFile ? new FileReplayStore(replayFile) : undefined
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.valid) process.exitCode = 1;
    return;
  }

  if (command === "policy") {
    const policyArg = getStringFlag(flags, "policy");
    const targetContract = getStringFlag(flags, "target");
    const selector = getStringFlag(flags, "selector");
    if (!policyArg || !targetContract || !selector) {
      throw new Error("Missing --policy, --target, or --selector");
    }
    const policyRaw = fs.existsSync(policyArg)
      ? fs.readFileSync(policyArg, "utf8")
      : policyArg;
    const policy = JSON.parse(policyRaw) as SessionKeyPolicy;
    const result = evaluateSessionKeyPolicy(policy, {
      targetContract,
      selector,
      valueAtomic: getStringFlag(flags, "amount") ?? "0"
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.allowed) process.exitCode = 1;
    return;
  }

  throw new Error(`Unknown command "${command}". Run with --help for usage.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
