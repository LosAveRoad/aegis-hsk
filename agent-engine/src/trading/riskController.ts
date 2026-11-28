import { type Hex, encodeFunctionData } from 'viem';
import { ALLOWED_V3_FEE_TIERS, type HskV3FeeTier } from '../config/chains.js';
import { AEGIS_VAULT_ABI } from './hskSwapClient.js';

export interface VaultRiskPolicyState {
  maxTradeUsd: number;         // e.g., 150 USDT
  dailyVolumeLimitUsd: number; // e.g., 1000 USDT
  dailyVolumeSpentUsd: number;
  maxSlippageBps: number;      // e.g., 50 (0.50%)
  minCooldownSeconds: number;  // e.g., 60s
  secondsSinceLastSwap: number;
  maxDrawdownBps: number;      // e.g., 300 (3.00%)
  currentDrawdownBps: number;
  paused: boolean;
  circuitBreakerTripped: boolean;
}

export interface ParsedRiskCommandResult {
  understood: boolean;
  summary: string;
  appliedChanges: string[];
  nextPolicy: VaultRiskPolicyState;
  onChainCalldataPreview?: Hex;
}

export interface TradePreflightEvaluation {
  approved: boolean;
  violations: string[];
  checks: Array<{
    name: string;
    passed: boolean;
    detail: string;
  }>;
}

export const DEFAULT_VAULT_RISK_POLICY: VaultRiskPolicyState = {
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

/**
 * Parses natural-language risk governance commands into validated on-chain policy updates
 * + exact `AegisTradingVault.updateRiskPolicy(...)` calldata.
 *
 * Examples:
 * - "cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%"
 * - "set daily limit 500 USDT, cooldown 120s, max slippage 30 bps"
 * - "emergency pause" / "trip circuit breaker" / "resume trading"
 */
export function parseConversationalRiskCommand(
  command: string,
  current: VaultRiskPolicyState
): ParsedRiskCommandResult {
  const text = command.trim();
  const lower = text.toLowerCase();
  const next: VaultRiskPolicyState = { ...current };
  const changes: string[] = [];

  // Emergency / pause / resume directives
  if (/(emergency\s*trip|trip\s*circuit\s*breaker|halt\s*agent|kill\s*switch)/.test(lower)) {
    next.circuitBreakerTripped = true;
    changes.push('Tripped Circuit Breaker (agent execution halted)');
  } else if (/(reset\s*circuit\s*breaker|resume\s*trading|unpause)/.test(lower)) {
    next.circuitBreakerTripped = false;
    next.paused = false;
    changes.push('Reset Circuit Breaker & resumed guarded trading');
  } else if (/\bpause\b/.test(lower) && !/pause\s+if\s+drawdown/.test(lower)) {
    next.paused = true;
    changes.push('Paused vault execution');
  }

  // Max single trade cap: "cap trade at 150 USDT" / "max trade 200"
  const maxTradeMatch = lower.match(
    /(?:cap\s+trade(?:\s+at)?|max\s+trade(?:\s+size)?(?:\s+at)?|trade\s+cap(?:\s+at)?)\s*\$?(\d+(?:\.\d+)?)/
  );
  if (maxTradeMatch) {
    const val = Math.max(1, Math.min(100_000, Number(maxTradeMatch[1])));
    next.maxTradeUsd = val;
    changes.push(`maxTradeAmountIn = ${val} USDT`);
  }

  // Daily volume limit: "daily limit 1000 USDT" / "24h cap 500"
  const dailyMatch = lower.match(
    /(?:daily\s+(?:limit|cap|volume)(?:\s+at|\s+to)?|24h\s+(?:limit|cap)(?:\s+at|\s+to)?)\s*\$?(\d+(?:\.\d+)?)/
  );
  if (dailyMatch) {
    const val = Math.max(next.maxTradeUsd, Math.min(1_000_000, Number(dailyMatch[1])));
    next.dailyVolumeLimitUsd = val;
    changes.push(`dailyVolumeLimit = ${val} USDT`);
  }

  // Slippage: "max slippage 0.5%" OR "slippage 50 bps"
  const slippagePctMatch = lower.match(/(?:max\s+)?slippage(?:\s+at|\s+to|\s*<=?)?\s*(\d+(?:\.\d+)?)\s*%/);
  const slippageBpsMatch = lower.match(/(?:max\s+)?slippage(?:\s+at|\s+to|\s*<=?)?\s*(\d+)\s*bps/);
  if (slippagePctMatch) {
    const bps = Math.max(5, Math.min(1000, Math.round(Number(slippagePctMatch[1]) * 100)));
    next.maxSlippageBps = bps;
    changes.push(`maxSlippageBps = ${bps} (${(bps / 100).toFixed(2)}%)`);
  } else if (slippageBpsMatch) {
    const bps = Math.max(5, Math.min(1000, Number(slippageBpsMatch[1])));
    next.maxSlippageBps = bps;
    changes.push(`maxSlippageBps = ${bps} (${(bps / 100).toFixed(2)}%)`);
  }

  // Drawdown circuit breaker: "pause if drawdown > 3%" / "max drawdown 2.5%"
  const drawdownPctMatch = lower.match(
    /(?:drawdown(?:\s*(?:>|>=|above|over|limit|cap))?)\s*(\d+(?:\.\d+)?)\s*%/
  );
  const drawdownBpsMatch = lower.match(
    /(?:drawdown(?:\s*(?:>|>=|above|over|limit|cap))?)\s*(\d+)\s*bps/
  );
  if (drawdownPctMatch) {
    const bps = Math.max(25, Math.min(5000, Math.round(Number(drawdownPctMatch[1]) * 100)));
    next.maxDrawdownBps = bps;
    changes.push(`maxDrawdownBps = ${bps} (${(bps / 100).toFixed(2)}%)`);
  } else if (drawdownBpsMatch) {
    const bps = Math.max(25, Math.min(5000, Number(drawdownBpsMatch[1])));
    next.maxDrawdownBps = bps;
    changes.push(`maxDrawdownBps = ${bps} (${(bps / 100).toFixed(2)}%)`);
  }

  // Cooldown: "cooldown 90s" / "cooldown 2m"
  const cooldownMatch = lower.match(/cooldown(?:\s+at|\s+to)?\s*(\d+)\s*(s|sec|seconds|m|min|minutes)?/);
  if (cooldownMatch) {
    const raw = Number(cooldownMatch[1]);
    const unit = cooldownMatch[2] ?? 's';
    const seconds = unit.startsWith('m') ? raw * 60 : raw;
    next.minCooldownSeconds = Math.max(0, Math.min(86_400, seconds));
    changes.push(`minCooldownSeconds = ${next.minCooldownSeconds}s`);
  }

  if (changes.length === 0) {
    return {
      understood: false,
      summary:
        'No recognized risk directive found. Try: "cap trade at 150 USDT, max slippage 0.5%, pause if drawdown > 3%, cooldown 60s"',
      appliedChanges: [],
      nextPolicy: current,
    };
  }

  const onChainCalldataPreview = next.circuitBreakerTripped && !current.circuitBreakerTripped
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
    summary: `Compiled ${changes.length} on-chain policy update(s): ${changes.join(' · ')}`,
    appliedChanges: changes,
    nextPolicy: next,
    onChainCalldataPreview,
  };
}

/**
 * Evaluates a proposed HSKSwap V3 trade against all `AegisTradingVault` on-chain guardrails
 * BEFORE submitting a transaction.
 */
export function evaluateTradeGuardrails(params: {
  policy: VaultRiskPolicyState;
  tradeNotionalUsd: number;
  feeTier: number;
  estimatedPriceImpactBps: number;
}): TradePreflightEvaluation {
  const { policy, tradeNotionalUsd, feeTier, estimatedPriceImpactBps } = params;
  const checks: TradePreflightEvaluation['checks'] = [];
  const violations: string[] = [];

  const notPaused = !policy.paused && !policy.circuitBreakerTripped;
  checks.push({
    name: 'Circuit Breaker & Pause State',
    passed: notPaused,
    detail: notPaused
      ? 'Vault active & circuit breaker armed'
      : policy.circuitBreakerTripped
        ? 'BLOCKED: CircuitBreakerActive()'
        : 'BLOCKED: VaultPaused()',
  });
  if (!notPaused) violations.push('Vault paused or circuit breaker tripped');

  const drawdownOk = policy.currentDrawdownBps < policy.maxDrawdownBps;
  checks.push({
    name: 'Drawdown Ceiling',
    passed: drawdownOk,
    detail: `Current ${(policy.currentDrawdownBps / 100).toFixed(2)}% vs max ${(policy.maxDrawdownBps / 100).toFixed(2)}%`,
  });
  if (!drawdownOk) violations.push('Portfolio drawdown exceeds circuit breaker threshold');

  const feeOk = (ALLOWED_V3_FEE_TIERS as readonly number[]).includes(feeTier as HskV3FeeTier);
  checks.push({
    name: 'HSKSwap V3 Fee Tier Allowlist',
    passed: feeOk,
    detail: feeOk ? `Fee tier ${feeTier} (${feeTier / 10_000}%) allowlisted` : `Fee tier ${feeTier} rejected`,
  });
  if (!feeOk) violations.push('Fee tier not allowlisted');

  const sizeOk = tradeNotionalUsd > 0 && tradeNotionalUsd <= policy.maxTradeUsd;
  checks.push({
    name: 'Max Single Swap Cap',
    passed: sizeOk,
    detail: `$${tradeNotionalUsd.toFixed(2)} vs max $${policy.maxTradeUsd.toFixed(2)}`,
  });
  if (!sizeOk) violations.push(`Trade $${tradeNotionalUsd.toFixed(2)} exceeds single-swap cap $${policy.maxTradeUsd}`);

  const projectedDaily = policy.dailyVolumeSpentUsd + tradeNotionalUsd;
  const dailyOk = projectedDaily <= policy.dailyVolumeLimitUsd;
  checks.push({
    name: 'Rolling 24h Volume Limit',
    passed: dailyOk,
    detail: `Projected $${projectedDaily.toFixed(2)} / $${policy.dailyVolumeLimitUsd.toFixed(2)}`,
  });
  if (!dailyOk) violations.push('Rolling 24h daily volume cap exceeded');

  const cooldownOk = policy.secondsSinceLastSwap >= policy.minCooldownSeconds;
  checks.push({
    name: 'Inter-Swap Cooldown',
    passed: cooldownOk,
    detail: `${policy.secondsSinceLastSwap}s elapsed vs ${policy.minCooldownSeconds}s required`,
  });
  if (!cooldownOk) violations.push('Cooldown window still active');

  // Allow pool fee tier (~30 bps) + maxSlippageBps tolerance
  const effectiveMaxImpact = policy.maxSlippageBps + Math.round(feeTier / 100);
  const slippageOk = estimatedPriceImpactBps <= effectiveMaxImpact;
  checks.push({
    name: 'Slippage & Pool Depth Guard',
    passed: slippageOk,
    detail: slippageOk
      ? `Est. impact ${estimatedPriceImpactBps} bps <= ceiling ${effectiveMaxImpact} bps`
      : `BLOCKED: Thin pool / slippage ${estimatedPriceImpactBps} bps > ${effectiveMaxImpact} bps`,
  });
  if (!slippageOk) violations.push(`Estimated pool price impact (${estimatedPriceImpactBps} bps) violates slippage ceiling`);

  return {
    approved: violations.length === 0,
    violations,
    checks,
  };
}
