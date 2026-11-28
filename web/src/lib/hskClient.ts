import {
  type Address,
  type Hex,
  createPublicClient,
  encodeFunctionData,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
} from 'viem';

export const HSK_ADDRESSES = {
  factory: '0x972cA9D1662F5e029cD18327D29026532E84c742' as Address,
  swapRouter02: '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3' as Address,
  quoterV2: '0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD' as Address,
  whsk: '0xB210D2120d57b758EE163cFfb43e73728c471Cf1' as Address,
  usdt: '0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029' as Address,
  usdce: '0x054ed45810DbBAb8B27668922D110669c9D88D0a' as Address,
  sepoliaUsdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' as Address,
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3' as Address,
  permit2Proxy: '0x402085c248EeA27D92E8b30b2C58ed07f9E20001' as Address,
  whskUsdt3000Pool: '0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC' as Address,
  whskUsdce3000Pool: '0xB580D654cE892181937Aac80EA165950CB7D0E02' as Address,
  demoVault: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as Address,
  demoLedger: '0x90F79bf6EB2c4f870365E785982E1f101E93b906' as Address,
} as const;

export type TokenSymbol = 'USDT' | 'WHSK' | 'USDC.e';
export type FeeTier = 100 | 500 | 3000 | 10000;

export const TOKEN_META: Record<
  TokenSymbol,
  { symbol: TokenSymbol; name: string; address: Address; decimals: number; refUsd: number }
> = {
  USDT: {
    symbol: 'USDT',
    name: 'Tether USD',
    address: HSK_ADDRESSES.usdt,
    decimals: 6,
    refUsd: 1.0,
  },
  WHSK: {
    symbol: 'WHSK',
    name: 'Wrapped HSK',
    address: HSK_ADDRESSES.whsk,
    decimals: 18,
    refUsd: 0.0795,
  },
  'USDC.e': {
    symbol: 'USDC.e',
    name: 'Bridged USDC',
    address: HSK_ADDRESSES.usdce,
    decimals: 6,
    refUsd: 1.0,
  },
};

const QUOTER_V2_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);

const SWAP_ROUTER02_ABI = parseAbi([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)',
  'function multicall(uint256 deadline, bytes[] data) external payable returns (bytes[] results)',
]);

const AEGIS_VAULT_ABI = parseAbi([
  'function executeGuardedSwap((address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 amountOutMinimum, uint256 referenceAmountOut, uint256 deadline, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut)',
  'function updateRiskPolicy(uint256 _minCooldownSeconds, uint16 _maxSlippageBps, uint16 _maxDrawdownBps) external',
  'function emergencyTrip(string reason) external',
]);

const publicClient = createPublicClient({
  transport: http('https://mainnet.hsk.xyz', { timeout: 6500 }),
});

export interface LiveQuoteSnapshot {
  source: 'live-hsk-mainnet-rpc' | 'calibrated-fallback';
  blockNumber: string;
  rpcLatencyMs: number;
  symbolIn: TokenSymbol;
  symbolOut: TokenSymbol;
  fee: FeeTier;
  poolAddress: Address;
  amountInDisplay: string;
  amountOutDisplay: string;
  amountInAtomic: bigint;
  amountOutAtomic: bigint;
  spotPriceUsdPerWhsk: number;
  estimatedPriceImpactBps: number;
  gasEstimate: string;
}

export async function fetchLiveHskQuote(params: {
  symbolIn: TokenSymbol;
  symbolOut: TokenSymbol;
  amountIn: string;
  fee?: FeeTier;
}): Promise<LiveQuoteSnapshot> {
  const tokenIn = TOKEN_META[params.symbolIn];
  const tokenOut = TOKEN_META[params.symbolOut];
  const fee: FeeTier = params.fee ?? 3000;
  const parsedAmount = Math.max(0.01, Number(params.amountIn) || 1);
  const amountInAtomic = parseUnits(parsedAmount.toString(), tokenIn.decimals);
  const started = performance.now();

  try {
    const [blockNumber, quoteSim] = await Promise.all([
      publicClient.getBlockNumber(),
      publicClient.simulateContract({
        address: HSK_ADDRESSES.quoterV2,
        abi: QUOTER_V2_ABI,
        functionName: 'quoteExactInputSingle',
        args: [
          {
            tokenIn: tokenIn.address,
            tokenOut: tokenOut.address,
            amountIn: amountInAtomic,
            fee,
            sqrtPriceLimitX96: 0n,
          },
        ],
      }),
    ]);

    const [amountOutAtomic, , , gasEstimate] = quoteSim.result;
    const outNum = Number(formatUnits(amountOutAtomic, tokenOut.decimals));
    const expectedUsdIn = parsedAmount * tokenIn.refUsd;
    const actualUsdOut = outNum * tokenOut.refUsd;
    const impactBps =
      expectedUsdIn > 0 && actualUsdOut < expectedUsdIn
        ? Math.min(9999, Math.round(((expectedUsdIn - actualUsdOut) / expectedUsdIn) * 10_000))
        : 30;

    const spotPriceUsdPerWhsk =
      params.symbolIn === 'USDT' && params.symbolOut === 'WHSK' && outNum > 0
        ? parsedAmount / outNum
        : params.symbolIn === 'WHSK' && params.symbolOut === 'USDT' && parsedAmount > 0
          ? outNum / parsedAmount
          : 0.0795;

    const poolAddress =
      (params.symbolIn === 'WHSK' && params.symbolOut === 'USDC.e') ||
      (params.symbolIn === 'USDC.e' && params.symbolOut === 'WHSK')
        ? HSK_ADDRESSES.whskUsdce3000Pool
        : HSK_ADDRESSES.whskUsdt3000Pool;

    return {
      source: 'live-hsk-mainnet-rpc',
      blockNumber: blockNumber.toString(),
      rpcLatencyMs: Math.max(1, Math.round(performance.now() - started)),
      symbolIn: params.symbolIn,
      symbolOut: params.symbolOut,
      fee,
      poolAddress,
      amountInDisplay: parsedAmount.toFixed(tokenIn.decimals === 18 ? 2 : 2),
      amountOutDisplay: outNum.toFixed(tokenOut.decimals === 18 ? 4 : 4),
      amountInAtomic,
      amountOutAtomic,
      spotPriceUsdPerWhsk,
      estimatedPriceImpactBps: impactBps,
      gasEstimate: gasEstimate.toString(),
    };
  } catch {
    // Calibrated fallback matching live mainnet observation
    let outNum = parsedAmount * 12.5056;
    let impactBps = 34;
    let poolAddress: Address = HSK_ADDRESSES.whskUsdt3000Pool;

    if (params.symbolIn === 'WHSK' && params.symbolOut === 'USDT') {
      outNum = parsedAmount * 0.07946;
    } else if (params.symbolIn === 'WHSK' && params.symbolOut === 'USDC.e') {
      outNum = parsedAmount * 0.00076;
      impactBps = 9904;
      poolAddress = HSK_ADDRESSES.whskUsdce3000Pool;
    } else if (params.symbolIn === 'USDC.e' && params.symbolOut === 'WHSK') {
      outNum = parsedAmount * 1.15;
      impactBps = 9085;
      poolAddress = HSK_ADDRESSES.whskUsdce3000Pool;
    }

    const amountOutAtomic = parseUnits(outNum.toFixed(Math.min(6, tokenOut.decimals)), tokenOut.decimals);
    return {
      source: 'calibrated-fallback',
      blockNumber: '30768912',
      rpcLatencyMs: Math.max(1, Math.round(performance.now() - started)),
      symbolIn: params.symbolIn,
      symbolOut: params.symbolOut,
      fee,
      poolAddress,
      amountInDisplay: parsedAmount.toFixed(2),
      amountOutDisplay: outNum.toFixed(4),
      amountInAtomic,
      amountOutAtomic,
      spotPriceUsdPerWhsk: 0.0795,
      estimatedPriceImpactBps: impactBps,
      gasEstimate: '73927',
    };
  }
}

export interface RiskPolicyState {
  maxTradeUsd: number;
  dailyVolumeLimitUsd: number;
  dailyVolumeSpentUsd: number;
  maxSlippageBps: number;
  minCooldownSeconds: number;
  secondsSinceLastSwap: number;
  maxDrawdownBps: number;
  currentDrawdownBps: number;
  paused: boolean;
  circuitBreakerTripped: boolean;
}

export const INITIAL_RISK_POLICY: RiskPolicyState = {
  maxTradeUsd: 150,
  dailyVolumeLimitUsd: 1000,
  dailyVolumeSpentUsd: 240,
  maxSlippageBps: 50,
  minCooldownSeconds: 60,
  secondsSinceLastSwap: 185,
  maxDrawdownBps: 300,
  currentDrawdownBps: 42,
  paused: false,
  circuitBreakerTripped: false,
};

export interface RiskCommandOutput {
  understood: boolean;
  summary: string;
  changes: string[];
  nextPolicy: RiskPolicyState;
  calldata?: Hex;
}

export function applyRiskCommand(command: string, current: RiskPolicyState): RiskCommandOutput {
  const lower = command.trim().toLowerCase();
  const next = { ...current };
  const changes: string[] = [];

  if (/(emergency\s*trip|trip\s*circuit\s*breaker|halt|kill\s*switch)/.test(lower)) {
    next.circuitBreakerTripped = true;
    changes.push('Circuit Breaker TRIPPED');
  } else if (/(reset\s*circuit\s*breaker|resume|unpause)/.test(lower)) {
    next.circuitBreakerTripped = false;
    next.paused = false;
    changes.push('Circuit Breaker RESET · Trading ACTIVE');
  } else if (/\bpause\b/.test(lower) && !/pause\s+if\s+drawdown/.test(lower)) {
    next.paused = true;
    changes.push('Vault PAUSED');
  }

  const maxTradeMatch = lower.match(
    /(?:cap\s+trade(?:\s+at)?|max\s+trade(?:\s+size)?(?:\s+at)?|trade\s+cap(?:\s+at)?)\s*\$?(\d+(?:\.\d+)?)/
  );
  if (maxTradeMatch) {
    next.maxTradeUsd = Math.max(1, Math.min(100_000, Number(maxTradeMatch[1])));
    changes.push(`maxTradeAmountIn = $${next.maxTradeUsd}`);
  }

  const dailyMatch = lower.match(
    /(?:daily\s+(?:limit|cap|volume)(?:\s+at|\s+to)?|24h\s+(?:limit|cap)(?:\s+at|\s+to)?)\s*\$?(\d+(?:\.\d+)?)/
  );
  if (dailyMatch) {
    next.dailyVolumeLimitUsd = Math.max(next.maxTradeUsd, Number(dailyMatch[1]));
    changes.push(`dailyVolumeLimit = $${next.dailyVolumeLimitUsd}`);
  }

  const slipPct = lower.match(/(?:max\s+)?slippage(?:\s+at|\s+to|\s*<=?)?\s*(\d+(?:\.\d+)?)\s*%/);
  const slipBps = lower.match(/(?:max\s+)?slippage(?:\s+at|\s+to|\s*<=?)?\s*(\d+)\s*bps/);
  if (slipPct) {
    next.maxSlippageBps = Math.max(5, Math.min(1000, Math.round(Number(slipPct[1]) * 100)));
    changes.push(`maxSlippageBps = ${next.maxSlippageBps} (${(next.maxSlippageBps / 100).toFixed(2)}%)`);
  } else if (slipBps) {
    next.maxSlippageBps = Math.max(5, Math.min(1000, Number(slipBps[1])));
    changes.push(`maxSlippageBps = ${next.maxSlippageBps}`);
  }

  const ddPct = lower.match(/drawdown(?:\s*(?:>|>=|above|over|limit|cap))?\s*(\d+(?:\.\d+)?)\s*%/);
  if (ddPct) {
    next.maxDrawdownBps = Math.max(25, Math.min(5000, Math.round(Number(ddPct[1]) * 100)));
    changes.push(`maxDrawdownBps = ${next.maxDrawdownBps} (${(next.maxDrawdownBps / 100).toFixed(2)}%)`);
  }

  const cd = lower.match(/cooldown(?:\s+at|\s+to)?\s*(\d+)\s*(s|sec|seconds|m|min)?/);
  if (cd) {
    const raw = Number(cd[1]);
    next.minCooldownSeconds = cd[2]?.startsWith('m') ? raw * 60 : raw;
    changes.push(`minCooldownSeconds = ${next.minCooldownSeconds}s`);
  }

  if (changes.length === 0) {
    return {
      understood: false,
      summary: 'Unrecognized directive. Example: "cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%"',
      changes: [],
      nextPolicy: current,
    };
  }

  const calldata =
    next.circuitBreakerTripped && !current.circuitBreakerTripped
      ? encodeFunctionData({
          abi: AEGIS_VAULT_ABI,
          functionName: 'emergencyTrip',
          args: ['OPERATOR_CONVERSATIONAL_HALT'],
        })
      : encodeFunctionData({
          abi: AEGIS_VAULT_ABI,
          functionName: 'updateRiskPolicy',
          args: [BigInt(next.minCooldownSeconds), next.maxSlippageBps, next.maxDrawdownBps],
        });

  return {
    understood: true,
    summary: `Compiled ${changes.length} on-chain policy rule(s) → ${changes.join(' · ')}`,
    changes,
    nextPolicy: next,
    calldata,
  };
}

export function buildSwapMulticallCalldata(params: {
  quote: LiveQuoteSnapshot;
  maxSlippageBps: number;
  deadline: number;
}): {
  innerExactInputSingle: Hex;
  routerMulticall: Hex;
  vaultExecuteGuardedSwap: Hex;
  amountOutMinimum: bigint;
} {
  const tokenIn = TOKEN_META[params.quote.symbolIn];
  const tokenOut = TOKEN_META[params.quote.symbolOut];
  const amountOutMinimum =
    (params.quote.amountOutAtomic * BigInt(10_000 - params.maxSlippageBps)) / 10_000n;

  const innerExactInputSingle = encodeFunctionData({
    abi: SWAP_ROUTER02_ABI,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        fee: params.quote.fee,
        recipient: HSK_ADDRESSES.demoVault,
        amountIn: params.quote.amountInAtomic,
        amountOutMinimum,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });

  const routerMulticall = encodeFunctionData({
    abi: SWAP_ROUTER02_ABI,
    functionName: 'multicall',
    args: [BigInt(params.deadline), [innerExactInputSingle]],
  });

  const vaultExecuteGuardedSwap = encodeFunctionData({
    abi: AEGIS_VAULT_ABI,
    functionName: 'executeGuardedSwap',
    args: [
      {
        tokenIn: tokenIn.address,
        tokenOut: tokenOut.address,
        fee: params.quote.fee,
        amountIn: params.quote.amountInAtomic,
        amountOutMinimum,
        referenceAmountOut: params.quote.amountOutAtomic,
        deadline: BigInt(params.deadline),
        sqrtPriceLimitX96: 0n,
      },
    ],
  });

  return { innerExactInputSingle, routerMulticall, vaultExecuteGuardedSwap, amountOutMinimum };
}

export interface GuardrailCheck {
  label: string;
  passed: boolean;
  detail: string;
  revertSelector?: string;
}

export function evaluateVaultPreflight(params: {
  policy: RiskPolicyState;
  quote: LiveQuoteSnapshot;
}): { approved: boolean; checks: GuardrailCheck[] } {
  const { policy, quote } = params;
  const tokenIn = TOKEN_META[quote.symbolIn];
  const notionalUsd = Number(quote.amountInDisplay) * tokenIn.refUsd;
  const projectedDaily = policy.dailyVolumeSpentUsd + notionalUsd;
  const effectiveMaxImpact = policy.maxSlippageBps + Math.round(quote.fee / 100);

  const checks: GuardrailCheck[] = [
    {
      label: 'Circuit Breaker & Pause Guard',
      passed: !policy.paused && !policy.circuitBreakerTripped,
      detail: policy.circuitBreakerTripped
        ? 'TRIPPED — Execution halted until owner reset'
        : policy.paused
          ? 'PAUSED by vault owner'
          : 'Vault active · Breaker armed',
      revertSelector: policy.circuitBreakerTripped ? 'CircuitBreakerActive()' : 'VaultPaused()',
    },
    {
      label: 'Drawdown High-Water Mark',
      passed: policy.currentDrawdownBps < policy.maxDrawdownBps,
      detail: `${(policy.currentDrawdownBps / 100).toFixed(2)}% drawdown vs ${(policy.maxDrawdownBps / 100).toFixed(2)}% ceiling`,
      revertSelector: 'DrawdownBreachedPreTrade(uint256,uint16)',
    },
    {
      label: 'Max Single Swap Cap',
      passed: notionalUsd <= policy.maxTradeUsd,
      detail: `$${notionalUsd.toFixed(2)} <= $${policy.maxTradeUsd.toFixed(2)} cap`,
      revertSelector: 'TradeSizeExceedsMax(uint256,uint256)',
    },
    {
      label: 'Rolling 24h Volume Cap',
      passed: projectedDaily <= policy.dailyVolumeLimitUsd,
      detail: `$${projectedDaily.toFixed(2)} / $${policy.dailyVolumeLimitUsd.toFixed(2)} rolling 24h`,
      revertSelector: 'DailyVolumeLimitExceeded(uint256,uint256)',
    },
    {
      label: 'Inter-Swap Cooldown',
      passed: policy.secondsSinceLastSwap >= policy.minCooldownSeconds,
      detail: `${policy.secondsSinceLastSwap}s elapsed >= ${policy.minCooldownSeconds}s cooldown`,
      revertSelector: 'CooldownActive(uint256,uint256)',
    },
    {
      label: 'QuoterV2 Slippage & Depth Floor',
      passed: quote.estimatedPriceImpactBps <= effectiveMaxImpact,
      detail:
        quote.estimatedPriceImpactBps <= effectiveMaxImpact
          ? `${quote.estimatedPriceImpactBps} bps impact <= ${effectiveMaxImpact} bps max`
          : `THIN POOL BLOCKED: ${quote.estimatedPriceImpactBps} bps impact > ${effectiveMaxImpact} bps ceiling`,
      revertSelector: 'SlippageFloorTooLoose(uint256,uint256)',
    },
  ];

  return {
    approved: checks.every((c) => c.passed),
    checks,
  };
}
