# DoraHacks Submission — Track 2: Agent Payments & A2A Settlement (HSK Chain Horizon Hackathon · Seoul)

## Project Name
**AegisHSK — x402 v2 + HSP 8-Tool Agentic Payment Settlement with Local Signing Firewall**

## Submission Links & Deliverables
- **Live Interactive Demo:** https://losaveroad.github.io/aegis-hsk/
- **Public GitHub Repository:** https://github.com/LosAveRoad/aegis-hsk
- **Demo Video (1080p, 2m00s):** Ready for YouTube upload (`aegis-hsk-demo-1080p.mp4`)
- **Verified Deployment Script (HashKey Testnet `133` & Mainnet `177`):** `contracts/script/DeployHSK.s.sol` (dry-run verified against `https://testnet.hsk.xyz` and `https://mainnet.hsk.xyz`)

## One-Liner
End-to-end A2A HTTP 402 (`x402 v2`) payment settlement pipeline supporting both `EIP-3009` and canonical `Uniswap Permit2`, full 8-tool HSP Agentic Payment MCP integration, a fail-closed **Local Signing Firewall**, and an on-chain EIP-712 `AegisSettlementLedger` on HashKey Chain (`eip155:177`).

## Problem Statement
Machine-to-machine agent commerce unlocks autonomous purchasing of alpha feeds, inference, and risk telemetry via HTTP 402 (`x402 v2`) and HSP Agentic Payments. However, blindly signing `prepare_payment` typed data exposes autonomous buyer agents to:
- Prompt-injected sellers inflating `amount` above treasury limits,
- Unauthorized `payTo` drain addresses,
- MITM payload swaps between initial `402 PAYMENT-REQUIRED` quote and `prepare_payment`,
- Subtle Permit2 EIP-712 domain/struct serialization bugs (such as erroneously including `version` in the Permit2 domain or misordering `Witness`), and
- On-chain signature replay or high-`s` malleability attacks.

## Solution & Architecture
- **Full `x402 v2` Protocol (`agent-engine/src/x402/{protocol,signer,a2aOrchestrator}.ts`):**
  - Base64 UTF-8 JSON encoding/decoding for `PAYMENT-REQUIRED` (HTTP 402), `PAYMENT-SIGNATURE` (retry), and `PAYMENT-RESPONSE` (HTTP 200 receipt) with CAIP-2 (`eip155:177`, `eip155:133`, `eip155:11155111`) validation.
  - Real `viem` cryptographic EIP-712 signing & verification for BOTH:
    - **EIP-3009** (`TransferWithAuthorization`)
    - **Uniswap Permit2** (`PermitWitnessTransferFrom`, verifyingContract `0x000000000022D473030F116dDEE9F6B43aC78BA3`, proxy spender `0x402085c248EeA27D92E8b30b2C58ed07f9E20001`, domain **explicitly omitting `version`**, exact struct order `Witness(address to, uint256 validAfter)`).
- **HSP 8-Tool Agentic Payment MCP Client (`agent-engine/src/hsp/mcpClient.ts`):**
  - Implements Streamable HTTP JSON-RPC 2.0 targeting `https://mcp-qa.hashkeymerchant.com/` across all 8 canonical tools: `get_chain_config`, `create_order`, `get_order`, `estimate_fee`, `prepare_payment`, `finalize_payment`, `submit_payment`, `query_payment`.
  - Includes a clearly-labeled `local-qa-sandbox` fallback transport that activates gracefully when the QA endpoint enforces IP allowlisting (HTTP 403) while performing **real cryptographic `viem` EIP-712 recovery** and nonce replay protection.
- **Local Signing Firewall (`agent-engine/src/firewall/signingFirewall.ts`):**
  - Intercepts `prepare_payment` BEFORE private-key signing. Enforces strict atomic integer formatting, order-to-prepare amount integrity, single-payment cap, rolling 24h budget, payee allowlist, CAIP-2 network/asset allowlist, and bounded expiry hygiene.
- **On-Chain Audit Ledger (`contracts/src/AegisSettlementLedger.sol`):**
  - Verifies buyer-agent EIP-712 `PaymentMandate` signatures on-chain with EIP-2 low-`s` protection, prevents order/nonce replay, enforces per-buyer budget policies & `revokeNonce()`, and emits Blockscout-indexed `MandateSettled` events.
- **Interactive Settlement Inspector (`web/` Tab 2):**
  - Live in-browser `viem` EIP-712 signing & verification, one-click **"Buy Alpha Signal (HTTP 402 → Settle)"** (routes unlocked alpha directly to Track 1!), **"Test Malicious Over-Budget Request ($250)"**, and **"Test Tampered Payload"** demonstrating immediate pre-sign firewall blocking, plus Raw Base64 / Decoded JSON inspection and 8-step HSP timeline!

## Verified Automated Tests
- **Foundry (`contracts/test/AegisHSK.t.sol`):** Track 2 EIP-3009 & Permit2 mandate settlement, replay rejection, forged signer + high-`s` malleability rejection, single cap / daily budget / unlisted payee / expired / revoked nonce rejection — **ALL PASSING**.
- **Vitest (`agent-engine/test/{x402,firewall,hspAndA2A}.test.ts`):** Live local HTTP/1.1 `402 → 8-Tool HSP → Sign → 200 OK` round-trips for both EIP-3009 and Permit2 + malicious over-budget seller halted at step 5 before private-key signing — **ALL PASSING**.
