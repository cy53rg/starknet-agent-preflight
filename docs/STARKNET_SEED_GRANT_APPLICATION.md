# Starknet Foundation Seed Grants Application Pack (`starknet-agent-preflight`)

Target Program: **Starknet Foundation Seed Grants** (`https://www.starknet.io/ecosystem/grant/`, up to `$25,000 STRK`, ~2 week review)
Requested Grant: **`$15,000 STRK`** (3 monthly milestones of `$5,000`)
Builder / Team: **MeshFrontLab (Meshfront Ltd)**
GitHub Repo: `https://github.com/cy53rg/starknet-agent-preflight`
Live Workbench: `https://cy53rg.github.io/starknet-agent-preflight/`
Contact Email: `genesissolomon17@yahoo.com`
X Handle: `@o_optiq` (`https://x.com/o_optiq`)

## 1. Executive Summary
Starknet's native Account Abstraction and session keys make it uniquely suited for autonomous AI agents, yet agent developers lack a lightweight, zero-custody preflight, post-quantum readiness, and payment verification layer. `starknet-agent-preflight` ships today as a post-quantum hardened TypeScript SDK, CLI, 8-tool MCP server, and live browser workbench that checks deployed Cairo 2/Cairo 0 contracts, verifies AA account deployment and STRK/ETH fee balances, enforces session-key selector/spend policies (hard-blocking admin upgrade selectors), audits quantum readiness (`starknet_pq_readiness`), and gates HTTP APIs/MCP tools behind verified on-chain STRK/USDC x402 transfers.

## 2. Working MVP Proof (Shipped Today)
- Pure JSON-RPC v0.7/v0.8 client with automatic public RPC fallback and zero heavy native dependencies.
- Full TypeScript strict build + automated Vitest suite covering preflight, x402 Transfer verification, atomic `FileReplayStore`, AA session-key policy evaluation, Post-Quantum security (`src/pq/index.ts`, `cbom.json`: NIST FIPS 203 `X25519+ML-KEM-768` HNDL encryption, NIST FIPS 204 `Ed25519+ML-DSA-65` + zero-dependency `WOTS+-SHA256` receipt co-signing, deterministic PQ readiness scoring, and CI tamper/downgrade/budget tests), and `InMemoryTransport` MCP E2E across all 8 tools.
- Interactive GitHub Pages workbench at https://cy53rg.github.io/starknet-agent-preflight/.

## 3. 3-Month Execution Roadmap (`$15,000 STRK`)
- **Month 1 (`$5,000`):** Publish `starknet-agent-preflight` v1.0 to npm, add live SNIP-9 outside-execution & Cartridge/Argent session-key verification adapters, and contribute an upstream open-source PR to Starknet developer tooling.
- **Month 2 (`$5,000`):** Deploy a non-custodial Cairo 2 on-chain Agent Policy & Receipt Registry contract on Starknet Sepolia and Mainnet with Starkscan verification, plus Next.js/Hono x402 STRK middleware starter templates.
- **Month 3 (`$5,000`):** Onboard 15+ Starknet agent repos or paid MCP servers using `starknet-agent-preflight`, ship Python MCP client bridge, and publish open completion report and benchmarks.
