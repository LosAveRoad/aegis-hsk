# AegisHSK — 3-Minute Winning Demo Script (HSK Chain Horizon Hackathon · Seoul)

> **Structure:** 0:00 Pain Hook → 0:30 Architecture → 0:45 Live Dual-Track Proof → 2:15 Sponsor Stack & Impact

---

### [0:00 – 0:30] The Pain Hook (Real Money, Real Failure Modes)
- *(Screen: Open AegisHSK Terminal on Tab 1 — Live HashKey Chain `177` RPC strip pulsing green with real block number & WHSK/USDT quote)*
- **Voiceover:**
  > "Autonomous AI agents on-chain have two fatal vulnerabilities today. First, if you give a trading bot a hot wallet on a DEX, one bad loop or one thin pool wipes you out — on live HashKey Chain mainnet right now, swapping WHSK into USDT on the 0.3% pool gets clean execution, while routing into the thin WHSK/USDC.e pool suffers over 98% slippage. Second, when that same agent buys alpha signals over HTTP 402 using x402 and HSP Agentic Payments, a single prompt-injected seller can slip in a $250 invoice to a rogue wallet and drain the agent's stablecoins.
  > **AegisHSK** solves both in one unified, non-custodial defense-in-depth stack built natively for HashKey Chain."

---

### [0:30 – 0:45] Architecture Overview
- *(Screen: Click **Tab 3 — Architecture & Contracts** showing the clean SVG Dual-Track Blueprint)*
- **Voiceover:**
  > "On the Track 2 side, our Buyer Agent speaks native **x402 v2** and the **8-tool HSP Agentic Payment MCP**, with every `prepare_payment` payload intercepted by our **Local Signing Firewall** BEFORE the private key is touched, anchored on-chain by `AegisSettlementLedger.sol`. Once verified alpha intelligence unlocks, Track 1 executes trades strictly through `AegisTradingVault.sol` — a non-custodial vault that wraps HSKSwap V3 `SwapRouter02.exactInputSingle` inside `multicall(deadline, data)` with six hard on-chain guardrails and an automated drawdown circuit breaker."

---

### [0:45 – 1:35] Live Proof Part 1 — Track 2 (x402 v2, Permit2/EIP-3009, HSP 8-Tool & Signing Firewall)
- *(Screen: Click **Tab 2 — Track 2 · x402 & HSP A2A**)*
- **Action 1 (Red-Team Attack Proof):** Keep policy at Max Single Spend `$10`, Allowlist ON. Click **"Test Malicious Request ($250 Drain → Unlisted Payee)"**.
  > "Watch what happens when a compromised seller returns an HTTP 402 asking for $250 to an unlisted wallet. HSP tools 1 through 5 run, and the instant `prepare_payment` arrives, our **Local Signing Firewall** intercepts it — flagging Max Single Spend, Daily Budget, and Payee Allowlist violations. Look at step 6: aborted. **The private key is never even invoked.**"
- **Action 2 (Live Cryptographic Settlement):** Switch scheme to **Uniswap Permit2** (or show EIP-3009 then Permit2) and click **"Buy Alpha Signal ($2.50)"**.
  > "Now let's buy an institutional HSKSwap orderflow signal from an allowlisted seller using **Uniswap Permit2**. All 8 HSP MCP tools complete in sequence; right here in the browser, `viem` signs canonical `PermitWitnessTransferFrom` — explicitly omitting `version` in the Permit2 domain and preserving exact `Witness(address to, uint256 validAfter)` order — recovers the signer, emits Base64 UTF-8 `PAYMENT-SIGNATURE`, and unlocks `200 PAYMENT-RESPONSE` with our Blockscout receipt and live WHSK/USDT alpha signal."
- **Action 3 (Dual-Track Bridge):** Click **"Route to Track 1 Vault →"**.

---

### [1:35 – 2:15] Live Proof Part 2 — Track 1 (Live HSKSwap V3 QuoterV2, Conversational Risk & On-Chain Guardrails)
- *(Screen: Now on **Tab 1 — Track 1 · Trading Guardrails** with the green Track 2 Alpha Signal banner active)*
- **Action 4 (Conversational Policy Compiler):** Click preset `"cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%"` → click **Compile Policy**.
  > "Our operator speaks plain English — the controller compiles those bounds straight into `AegisTradingVault.updateRiskPolicy` calldata and updates all four guardrail meters live."
- **Action 5 (Thin-Pool Slippage Trap vs Safe Execution):**
  1. Click **`WHSK → USDC.e (Thin Pool Trap)`** — live `QuoterV2` on `https://mainnet.hsk.xyz` immediately shows >9,800 bps impact → Pre-flight invariant card flips crimson with `SlippageFloorTooLoose()`!
  2. Click **`USDT → WHSK (Deep Pool)`** — live `QuoterV2` shows ~34 bps impact → All 6 invariants green → Click **"Execute Guarded Swap (Multicall)"** and point to the `SwapRouter02.multicall(deadline, [exactInputSingle])` hex inspector (`0x5ae401dc`).
  3. Click **"Emergency Trip"** on Circuit Breaker card to show instant fail-closed lockdown until owner reset.

---

### [2:15 – 3:00] Sponsor Stack Proof, Live Mainnet Fork & Impact
- *(Screen: Quick terminal flash of verified Foundry + Mainnet Fork + Vitest outputs, then back to Architecture Contract Registry)*
- **Voiceover:**
  > "Nothing here is mocked vaporware. Our Foundry suite passes **15/15 unit & adversarial tests**, our TypeScript engine passes **16/16 Vitest tests** including live HTTP 402→200 round-trips, and we even ran a **live HashKey Chain Mainnet (`177`) fork test** where `AegisTradingVault` queried real `QuoterV2` and swapped **10 real USDT into 125.0828 WHSK** through real HSKSwap V3 `SwapRouter02.multicall` down to the exact wei, with zero residual router allowance.
  > **AegisHSK** gives HashKey Chain builders a drop-in institutional safety rail for both autonomous DeFi trading and agent-to-agent commerce. Thank you!"
