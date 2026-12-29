# starknet-agent-preflight

Zero-custody Starknet preflight verifier, Cairo Account Abstraction session-key policy evaluator, x402 STRK/USDC HTTP 402 payment rail, CLI, and 7-tool Model Context Protocol (MCP) server for Starknet AI agents.

Built by **MeshFrontLab**.

## Capabilities

1. **Pure JSON-RPC Starknet Preflight (`src/starknet/preflight.ts`)**: Verifies Starknet Mainnet (`SN_MAIN`) and Sepolia (`SN_SEPOLIA`) liveness, inspects live contract class hashes, detects Cairo 2 Sierra vs Cairo 0 legacy contracts, flags `upgrade` / Account Abstraction (`__validate__`, `__execute__`) / outside-execution entrypoints, and checks STRK, ETH, and USDC balances before agent execution.
2. **Cairo AA Session-Key Policy Guard (`src/policy/index.ts`)**: Evaluates per-tx caps, rolling 24h caps, contract allowlists, selector allowlists, expiry timestamps, and hard-blocks high-risk admin/upgrade selectors (`upgrade`, `replace_class`, `set_owner`, `transfer_ownership`, `revoke_all_sessions`).
3. **Starknet x402 STRK/USDC Payment Rail (`src/x402/index.ts`)**: Issues `starknet-x402-v1` HTTP 402 challenges, verifies on-chain `starknet_getTransactionReceipt` ERC-20 `Transfer` events (`execution_status === "SUCCEEDED"`, `ACCEPTED_ON_L2` / `ACCEPTED_ON_L1`), and prevents replay attacks via atomic `FileReplayStore`.
4. **7-Tool Stdio MCP Server (`src/mcp/server.ts`)**: Exposes `starknet_preflight_network`, `starknet_preflight_contract`, `starknet_preflight_account`, `starknet_x402_challenge`, `starknet_x402_verify`, `starknet_evaluate_session_policy`, and `starknet_list_tokens`.

## Quick Start

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Interactive Workbench

Live on GitHub Pages at https://cy53rg.github.io/starknet-agent-preflight/.

## License

MIT

## Post-Quantum Security & Cryptographic Agility (NIST FIPS 203/204)

This repository ships MeshFrontLab's zero-dependency Post-Quantum security layer (`src/pq/index.ts`) and a machine-readable CycloneDX 1.6 Cryptographic Bill of Materials ([cbom.json](cbom.json)):

- **HNDL Defense (NIST FIPS 203):** Native Node.js 24+ hybrid `X25519+ML-KEM-768` + `HKDF-SHA-256` + `AES-256-GCM` envelope encryption with AAD-bound suite headers and algorithm-downgrade rejection.
- **Hybrid Agile Receipts (NIST FIPS 204 + Hash-Based Fallback):** Dual-signed `Ed25519+ML-DSA-65` and zero-dependency `Ed25519+WOTS+-SHA256` envelopes with 32-byte `SHA3-256` `pqCommitment` anchors and payload-size budget guards.
- **Quantum-Readiness Auditing & CI Verification:** Deterministic `PASS / WARN / FAIL` scoring (Starknet Cairo AA account quantum-readiness auditing, hybrid Ed25519+ML-DSA-65 / WOTS+-SHA256 receipt co-signing, and X25519+ML-KEM-768 HNDL envelope encryption, exposed via MCP tool `starknet_pq_readiness`) backed by automated CI round-trip, 1-bit tamper, downgrade, payload-budget, and `cbom.json` validation tests.
