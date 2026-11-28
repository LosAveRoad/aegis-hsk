# DoraHacks Submission — Track 1: AI Agent Trading (HSK Chain Horizon Hackathon · Seoul)

## Project Name
**AegisHSK — Non-Custodial Risk-Guarded AI Trading Vault for HSKSwap V3**

## Submission Links & Deliverables
- **Live Interactive Demo:** https://losaveroad.github.io/aegis-hsk/
- **Public GitHub Repository:** https://github.com/LosAveRoad/aegis-hsk
- **Demo Video (1080p, 2m00s):** Ready for YouTube upload (`aegis-hsk-demo-1080p.mp4`)
- **Verified Deployment Script (HashKey Testnet `133` & Mainnet `177`):** `contracts/script/DeployHSK.s.sol` (dry-run verified against `https://testnet.hsk.xyz` and `https://mainnet.hsk.xyz`)

## One-Liner
Non-custodial Solidity trading vault + live HSKSwap V3 `QuoterV2` & `SwapRouter02.multicall` execution engine + conversational natural-language risk governance with an automated on-chain drawdown circuit breaker on HashKey Chain (`eip155:177`).

## Problem Statement
Autonomous AI trading agents deployed on DEXs routinely fail in two ways:
1. **Custodial blast radius:** Giving an agent a hot wallet EOA or unlimited ERC-20 router approvals means a single prompt injection or hallucinated loop can drain the entire treasury.
2. **Real liquidity & slippage traps:** On live HashKey Chain Mainnet (`177`), `WHSK/USDT` (0.30%, `0x4ff5...05dC`) has healthy execution depth while `WHSK/USDC.e` (0.30%, `0xB580...0E02`) exhibits >98% thin-pool slippage. Without strict on-chain slippage ceilings anchored to `QuoterV2`, autonomous bots suffer catastrophic fills.

## Solution & Architecture
- **`contracts/src/AegisTradingVault.sol`:**
  - **Custody separation:** Only `owner` can `withdraw()` or configure risk policies; the AI `agent` can ONLY call `executeGuardedSwap(...)` with swap proceeds hardcoded to `recipient = address(this)`.
  - **SwapRouter02 Deadline Multicall:** Wraps `ISwapRouter02.exactInputSingle` (which omits `deadline`) inside `ISwapRouter02.multicall(uint256 deadline, bytes[] data)` targeting canonical HSKSwap V3 `SwapRouter02` (`0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3`), using `SafeERC20Lite.forceApprove` for USDT safety and resetting allowance to `0` immediately post-swap.
  - **6 Hard On-Chain Guardrails:**
    1. Allowlisted tokens (`WHSK`, `USDT`, `USDC.e`) & V3 fee tiers (`100`, `500`, `3000`, `10000`)
    2. Max single trade notional (`maxTradeAmountIn`)
    3. Rolling 24-hour volume limit (`dailyVolumeLimit`, auto-resets after `86400s`)
    4. Minimum inter-swap cooldown (`minCooldownSeconds`)
    5. On-chain slippage floor (`maxSlippageBps` validated against `QuoterV2` `referenceAmountOut` + post-balance delta check)
    6. Automated portfolio drawdown **Circuit Breaker** (`maxDrawdownBps`, fail-closed `emergencyTrip()`, owner-only `resetCircuitBreaker()`, plus peak high-water mark rebasing on owner `withdraw()` to prevent false trips).
- **`agent-engine/src/trading/{hskSwapClient,riskController}.ts`:**
  - Live read-only `viem` client querying `QuoterV2` (`0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD`) and `Factory` (`0x972cA9D1662F5e029cD18327D29026532E84c742`) on `https://mainnet.hsk.xyz`.
  - Conversational Risk Controller compiling natural-language commands (`"cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%"`) into validated `updateRiskPolicy(...)` calldata.
- **`web/` Institutional Command Terminal (Tab 1):**
  - Live `eip155:177` RPC block & `WHSK/USDT` quote reader, real-time guardrail meters, interactive conversational command bar, thin-pool slippage trap simulator (`WHSK → USDC.e`), and raw `SwapRouter02.multicall` ABI inspector.

## Live Mainnet Verification Proof
Ran `forge test --match-contract HSKMainnetForkTest --fork-url https://mainnet.hsk.xyz -vv` against live HashKey Chain Mainnet (`177`):
- Verified `WHSK/USDT` 3000 pool: `0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC`
- Live `QuoterV2` quote: `10 USDT → 125.082853735899490530 WHSK`
- Executed live guarded swap through `AegisTradingVault` → real `SwapRouter02.multicall` → received exact `125.082853735899490530 WHSK` in vault with `0` residual allowance!
