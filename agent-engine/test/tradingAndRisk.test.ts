import { describe, expect, it } from 'vitest';
import { decodeFunctionData, parseUnits } from 'viem';
import { HASHKEY_MAINNET } from '../src/config/chains.js';
import {
  HskSwapV3Client,
  SWAP_ROUTER02_ABI,
  buildGuardedSwapCalldata,
} from '../src/trading/hskSwapClient.js';
import {
  DEFAULT_VAULT_RISK_POLICY,
  evaluateTradeGuardrails,
  parseConversationalRiskCommand,
} from '../src/trading/riskController.js';

const VAULT_ADDR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const;

describe('Track 1: HSKSwap V3 Quoter, SwapRouter02 Multicall & Conversational Risk Controller', () => {
  it('parses natural-language risk governance commands into policy updates and on-chain calldata', () => {
    const parsed = parseConversationalRiskCommand(
      'cap trade at 120 USDT, daily limit 600 USDT, max slippage 0.4%, pause if drawdown > 2.5%, cooldown 90s',
      DEFAULT_VAULT_RISK_POLICY
    );

    expect(parsed.understood).toBe(true);
    expect(parsed.nextPolicy.maxTradeUsd).toBe(120);
    expect(parsed.nextPolicy.dailyVolumeLimitUsd).toBe(600);
    expect(parsed.nextPolicy.maxSlippageBps).toBe(40);
    expect(parsed.nextPolicy.maxDrawdownBps).toBe(250);
    expect(parsed.nextPolicy.minCooldownSeconds).toBe(90);
    expect(parsed.onChainCalldataPreview?.startsWith('0x')).toBe(true);

    const tripped = parseConversationalRiskCommand('trip circuit breaker', parsed.nextPolicy);
    expect(tripped.nextPolicy.circuitBreakerTripped).toBe(true);

    const resumed = parseConversationalRiskCommand('resume trading', tripped.nextPolicy);
    expect(resumed.nextPolicy.circuitBreakerTripped).toBe(false);
    expect(resumed.nextPolicy.paused).toBe(false);
  });

  it('encodes exact SwapRouter02.multicall(deadline, [exactInputSingle]) calldata', () => {
    const deadline = 1_764_400_000;
    const bundle = buildGuardedSwapCalldata({
      vaultAddress: VAULT_ADDR,
      tokenIn: HASHKEY_MAINNET.tokens.USDT.address,
      tokenOut: HASHKEY_MAINNET.tokens.WHSK.address,
      fee: 3000,
      amountInAtomic: 100_000_000n,
      quotedAmountOutAtomic: 1_250_000_000_000_000_000_000n,
      maxSlippageBps: 50,
      deadline,
    });

    const decodedOuter = decodeFunctionData({
      abi: SWAP_ROUTER02_ABI,
      data: bundle.routerMulticallCalldata,
    });
    expect(decodedOuter.functionName).toBe('multicall');
    expect(decodedOuter.args[0]).toBe(BigInt(deadline));

    const innerCalls = decodedOuter.args[1] as readonly `0x${string}`[];
    expect(innerCalls).toHaveLength(1);

    const decodedInner = decodeFunctionData({
      abi: SWAP_ROUTER02_ABI,
      data: innerCalls[0],
    });
    expect(decodedInner.functionName).toBe('exactInputSingle');
    const exactParams = decodedInner.args[0];
    expect(exactParams.recipient).toBe(VAULT_ADDR);
    expect(exactParams.fee).toBe(3000);
    expect(exactParams.amountOutMinimum).toBe(
      (1_250_000_000_000_000_000_000n * 9950n) / 10_000n
    );
  });

  it('rejects thin-pool adverse slippage and oversized trades during pre-flight checks', () => {
    const safeCheck = evaluateTradeGuardrails({
      policy: DEFAULT_VAULT_RISK_POLICY,
      tradeNotionalUsd: 100,
      feeTier: 3000,
      estimatedPriceImpactBps: 35,
    });
    expect(safeCheck.approved).toBe(true);

    const thinPoolCheck = evaluateTradeGuardrails({
      policy: DEFAULT_VAULT_RISK_POLICY,
      tradeNotionalUsd: 100,
      feeTier: 3000,
      estimatedPriceImpactBps: 9800, // Thin WHSK/USDC.e pool!
    });
    expect(thinPoolCheck.approved).toBe(false);
    expect(thinPoolCheck.violations[0]).toContain('slippage');

    const oversizedCheck = evaluateTradeGuardrails({
      policy: DEFAULT_VAULT_RISK_POLICY,
      tradeNotionalUsd: 250,
      feeTier: 3000,
      estimatedPriceImpactBps: 35,
    });
    expect(oversizedCheck.approved).toBe(false);
  });

  it('fetches live HSKSwap V3 QuoterV2 quote on HashKey Mainnet 177 (or graceful fallback)', async () => {
    const client = new HskSwapV3Client();
    const quote = await client.quoteExactInputSingle({
      symbolIn: 'USDT',
      symbolOut: 'WHSK',
      amountInAtomic: parseUnits('10', 6),
      fee: 3000,
    });

    expect(quote.chainId).toBe(177);
    expect(BigInt(quote.amountOutAtomic)).toBeGreaterThan(0n);
    expect(quote.poolAddress.toLowerCase()).toBe(
      HASHKEY_MAINNET.hskSwapV3!.whskUsdt3000Pool.toLowerCase()
    );
  });
});
