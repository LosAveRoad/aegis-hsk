# AegisHSK — Non-Custodial AI Trading Guardrails & x402 v2 / HSP A2A Settlement on HashKey Chain

> **Dual-Track Submission — HSK Chain Horizon Hackathon · Seoul (DoraHacks)**
> - **Live Interactive Demo:** https://losaveroad.github.io/aegis-hsk/ · **GitHub Repo:** https://github.com/LosAveRoad/aegis-hsk
> - **Track 1 (AI Agent Trading):** Non-custodial `AegisTradingVault` + HSKSwap V3 `SwapRouter02.multicall` + live `QuoterV2` + Conversational Risk Controller + Automated Drawdown Circuit Breaker
> - **Track 2 (Agent Payments & A2A Settlement):** Full `x402 v2` HTTP 402 protocol (`EIP-3009` + canonical `Uniswap Permit2`), **HSP 8-Tool Agentic Payment MCP Client**, **Local Signing Firewall**, and on-chain `AegisSettlementLedger`

![AegisHSK Live Terminal](docs/aegis-hsk-terminal.png)

---

## Why AegisHSK?

Production AI agents on-chain face two catastrophic, symmetrical failure modes:

1. **Unbounded Execution Risk (Track 1):** Granting an LLM or quant agent direct wallet custody or raw router approval risks runaway swap loops, thin-pool sandwiching (e.g., HashKey Mainnet's thin `WHSK/USDC.e` pool at `0xB580...0E02` vs. deep `WHSK/USDT` 0.30% pool at `0x4ff5...05dC`), or unstopped portfolio drawdown.
2. **Unbounded Agentic Spend Risk (Track 2):** When that trading agent pays external data/alpha agents via A2A HTTP 402 (`x402 v2`) + HSP Agentic Payments, a prompt-injected or compromised seller can drain stablecoins using inflated invoices, unlisted `payTo` addresses, MITM-swapped payloads, or replayed authorizations.

**AegisHSK** unifies both tracks into a **defense-in-depth institutional execution & settlement stack on HashKey Chain (`eip155:177`)**: the AI agent buys verifiable orderflow intelligence over x402 v2 / HSP protected by a **Local Signing Firewall** and **on-chain EIP-712 mandate ledger**, then routes trades exclusively through a **non-custodial `AegisTradingVault`** where funds never leave owner custody and every single swap is enforced on-chain against strict risk invariants.

---

## System Architecture

```mermaid
flowchart LR
  subgraph T2["Track 2: A2A x402 v2 & HSP 8-Tool Settlement"]
    S["Seller Agent (HTTP 402 Resource)"] -->|"402 PAYMENT-REQUIRED (Base64 JSON)"| FW["Local Signing Firewall"]
    FW -->|"Pass: Cap / 24h / Allowlist / Expiry"| SIGN["Viem EIP-712 Signer (EIP-3009 & Permit2)"]
    FW -.->|"Block BEFORE Private Key"| BLK["Abort + Risk Audit Log"]
    SIGN -->|"PAYMENT-SIGNATURE + 8 HSP Tools"| HSP["HSP Agentic Payment MCP Client"]
    HSP -->|"200 PAYMENT-RESPONSE + Alpha Signal"| A["Autonomous AI Trading Agent"]
  end

  subgraph T1["Track 1: Risk-Guarded Trading Engine"]
    O["Vault Owner / Safe"] -->|"Conversational Risk NLP -> updateRiskPolicy()"| V["AegisTradingVault.sol"]
    A -->|"Live QuoterV2 (mainnet.hsk.xyz)"| Q["HSKSwap V3 QuoterV2"]
    A -->|"executeGuardedSwap()"| V
  end

  subgraph HSK["HashKey Chain Mainnet (eip155:177)"]
    HSP -->|"EIP-712 PaymentMandate + Replay Guard"| L["AegisSettlementLedger.sol"]
    V -->|"multicall(deadline, [exactInputSingle])"| R["HSKSwap V3 SwapRouter02"]
    R -->|"Output Locked to Vault"| V
    L -->|"MandateSettled Events"| BS["HashKey Blockscout"]
  end
```

---

## Exact Sponsor Stack & Code Pointers

| Sponsor Protocol / Contract | Canonical Address / Endpoint | Exact Implementation Pointer |
| :--- | :--- | :--- |
| **HashKey Chain Mainnet (`eip155:177`)** | `https://mainnet.hsk.xyz` / `https://hashkey.blockscout.com` | [`agent-engine/src/config/chains.ts`](agent-engine/src/config/chains.ts), [`contracts/foundry.toml`](contracts/foundry.toml) |
| **HSKSwap V3 `SwapRouter02`** *(wraps `exactInputSingle` inside `multicall(deadline, data)`)* | `0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3` | [`contracts/src/AegisTradingVault.sol`](contracts/src/AegisTradingVault.sol) (`_executeRouterMulticall`), [`agent-engine/src/trading/hskSwapClient.ts`](agent-engine/src/trading/hskSwapClient.ts) |
| **HSKSwap V3 `QuoterV2` & `Factory`** | `0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD` / `0x972cA9D1662F5e029cD18327D29026532E84c742` | [`contracts/test/HSKMainnetFork.t.sol`](contracts/test/HSKMainnetFork.t.sol), [`agent-engine/src/trading/hskSwapClient.ts`](agent-engine/src/trading/hskSwapClient.ts), [`web/src/lib/hskClient.ts`](web/src/lib/hskClient.ts) |
| **Allowlisted Tokens (`WHSK`, `USDT`, `USDC.e`)** | `0xB210...71Cf1`, `0xF1B5...9029`, `0x054e...8D0a` | [`contracts/script/DeployHSK.s.sol`](contracts/script/DeployHSK.s.sol), [`contracts/src/interfaces/IHSKSwapV3.sol`](contracts/src/interfaces/IHSKSwapV3.sol) (`SafeERC20Lite.forceApprove`) |
| **HSP Agentic Payment 8-Tool MCP** | `https://mcp-qa.hashkeymerchant.com/` *(with clearly-labeled Local QA Sandbox fallback)* | [`agent-engine/src/hsp/mcpClient.ts`](agent-engine/src/hsp/mcpClient.ts) (all 8 tools: `get_chain_config`, `create_order`, `get_order`, `estimate_fee`, `prepare_payment`, `finalize_payment`, `submit_payment`, `query_payment`) |
| **x402 v2 Protocol (`PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE`)** | Base64 UTF-8 JSON HTTP headers | [`agent-engine/src/x402/protocol.ts`](agent-engine/src/x402/protocol.ts), [`agent-engine/src/x402/a2aOrchestrator.ts`](agent-engine/src/x402/a2aOrchestrator.ts) |
| **EIP-3009 & Canonical Uniswap Permit2** | Permit2 `0x000000000022D473030F116dDEE9F6B43aC78BA3` / Proxy `0x402085c248EeA27D92E8b30b2C58ed07f9E20001` | [`agent-engine/src/x402/signer.ts`](agent-engine/src/x402/signer.ts) *(Permit2 domain omits `version`; exact `Witness(address to,uint256 validAfter)` order)* |
| **Local Signing Firewall** | Pre-sign policy interceptor | [`agent-engine/src/firewall/signingFirewall.ts`](agent-engine/src/firewall/signingFirewall.ts), [`web/src/lib/x402Browser.ts`](web/src/lib/x402Browser.ts) |
| **On-Chain EIP-712 Settlement Ledger** | `AegisSettlementLedger.sol` | [`contracts/src/AegisSettlementLedger.sol`](contracts/src/AegisSettlementLedger.sol) |

---

## Security Invariants Enforced

### Track 1 — `AegisTradingVault.sol`
- **Strict Non-Custodial Separation:** Only `owner` can call `withdraw()` or mutate risk policies. The AI `agent` can ONLY call `executeGuardedSwap()` with `recipient` hardcoded to `address(this)`.
- **SwapRouter02 Deadline Enforcement:** Because Uniswap V3 `SwapRouter02` omits `deadline` from `ExactInputSingleParams`, every swap is encoded as `ISwapRouter02.multicall(deadline, [exactInputSingle(...)])`.
- **Zero Dangling Allowance & USDT Compatibility:** Uses `SafeERC20Lite.forceApprove` for exact swap input amount and immediately resets allowance back to `0` after the multicall returns.
- **Six On-Chain Risk Guardrails:** Allowlisted tokens & V3 fee tiers (`100/500/3000/10000`), max single swap notional (`maxTradeAmountIn`), rolling 24-hour volume cap (`dailyVolumeLimit`), minimum cooldown (`minCooldownSeconds`), explicit slippage floor validated against `QuoterV2` reference (`maxSlippageBps`), and **automated portfolio drawdown Circuit Breaker** (`maxDrawdownBps` + `emergencyTrip()` + owner-only `resetCircuitBreaker()`).
- **No False Breaker Trips on Owner Withdrawals:** `withdraw()` rebases `peakPortfolioUsd6` so legitimate owner withdrawals never trigger a false drawdown halt.

### Track 2 — Local Signing Firewall + `AegisSettlementLedger.sol`
- **Fail-Closed Pre-Sign Intercept:** Every `prepare_payment` payload is audited against strict atomic integer format, order-amount MITM integrity, max single spend, rolling 24h budget, payee allowlist, CAIP-2 chain/asset allowlist, and validity window BEFORE the private key is ever invoked.
- **Exact Canonical Permit2 & EIP-3009 Cryptography:** Verified with `viem` `verifyTypedData` (Permit2 EIP-712 domain explicitly omits `version`, with exact `Witness(address to, uint256 validAfter)` field order).
- **On-Chain Signature Hardening:** `AegisSettlementLedger.sol` enforces EIP-712 domain binding (`block.chainid` + `address(this)`), EIP-2 low-`s` malleability protection (`s <= SECP256K1N_HALF`), per-buyer nonce & `orderId` replay prevention, on-chain `revokeNonce()`, and indexed `MandateSettled` events for HashKey Blockscout.

---

## Repository Layout

```text
aegis-hsk/
├── contracts/                   # Foundry Solidity ^0.8.24 smart contracts & tests
│   ├── src/
│   │   ├── AegisTradingVault.sol
│   │   ├── AegisSettlementLedger.sol
│   │   └── interfaces/IHSKSwapV3.sol
│   ├── script/DeployHSK.s.sol   # Supports HSK Mainnet (177), Testnet (133), Sepolia (11155111)
│   └── test/
│       ├── AegisHSK.t.sol       # 14 unit & adversarial tests (Track 1 + Track 2)
│       └── HSKMainnetFork.t.sol # Live HashKey Mainnet 177 QuoterV2 + SwapRouter02 fork swap!
├── agent-engine/                # TypeScript + Node 22 + Viem + Vitest
│   ├── src/
│   │   ├── config/chains.ts
│   │   ├── x402/{protocol,signer,a2aOrchestrator}.ts
│   │   ├── firewall/signingFirewall.ts
│   │   ├── hsp/mcpClient.ts     # Streamable HTTP 8-tool MCP + Local QA Sandbox fallback
│   │   ├── trading/{hskSwapClient,riskController}.ts
│   │   └── server.ts
│   └── test/                    # 16 Vitest unit & live HTTP 402 integration tests
├── web/                         # Institutional Dark Quant & Settlement Terminal (Vite + React + Tailwind)
│   └── src/
│       ├── lib/{hskClient,x402Browser}.ts
│       └── components/{Track1TradingConsole,Track2SettlementInspector,ArchitectureBlueprint}.tsx
├── DORAHACKS_TRACK1_SUBMISSION.md
├── DORAHACKS_TRACK2_SUBMISSION.md
└── DEMO_SCRIPT_3MIN.md
```

---

## Quickstart & Verification

### 1. Run Smart Contract Tests (Foundry)
```bash
cd contracts
forge test -vv
```
**Live HashKey Chain Mainnet (`177`) Fork Proof** (calls real `QuoterV2` & executes a real `10 USDT → WHSK` swap through real `SwapRouter02.multicall`):
```bash
cd contracts
forge test --match-contract HSKMainnetForkTest --fork-url https://mainnet.hsk.xyz -vv
```

### 2. Run Agent Engine TypeScript Build & Vitest Suite
```bash
cd agent-engine
npm install
npm run build
npm test
```

### 3. Launch Interactive Institutional Command Terminal
```bash
cd web
npm install
npm run dev
# Production build check:
npm run build
```

### 4. Deploy to HashKey Chain Testnet (`133`), Mainnet (`177`), or Sepolia (`11155111`)
```bash
cd contracts
cp ../.env.example .env  # Fill PRIVATE_KEY, AEGIS_OWNER, AEGIS_AGENT
forge script script/DeployHSK.s.sol:DeployHSK --rpc-url hashkey_testnet --broadcast -vvvv
```

---

## Verified Test Results

| Layer | Command | Verified Outcome |
| :--- | :--- | :--- |
| **Foundry Unit Suite** | `forge test -vv` | **15 / 15 PASS** (0 failed) |
| **Live HSK Mainnet 177 Fork** | `forge test --match-contract HSKMainnetForkTest --fork-url https://mainnet.hsk.xyz -vv` | **1 / 1 PASS** — Live `10 USDT → 125.0828 WHSK` swap via real `SwapRouter02.multicall` on pool `0x4ff5...05dC` |
| **Agent Engine Build + Vitest** | `npm run build && npm test` | **4 suites / 16 / 16 PASS** (real EIP-3009 & Permit2 recovery, live HTTP 402→200, live Mainnet 177 QuoterV2) |
| **Web Terminal Production Build** | `tsc -b && vite build` | **0 TypeScript errors**, clean chunked Vite bundle |
