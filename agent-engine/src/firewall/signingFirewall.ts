import { type Address, isAddress } from 'viem';
import { type AuthorizationScheme, isValidAtomicAmount } from '../x402/protocol.js';

export interface SigningFirewallPolicy {
  maxSingleSpendAtomic: bigint;      // e.g., 10_000_000n ($10.00 USDT)
  dailyBudgetAtomic: bigint;         // e.g., 50_000_000n ($50.00 USDT / 24h)
  allowedPayees: Address[];          // Strict allowlist of merchant/seller addresses
  enforcePayeeAllowlist: boolean;
  allowedAssets: Address[];          // e.g., [USDT, USDC.e, Sepolia USDC]
  allowedNetworks: `eip155:${number}`[];
  maxValidityWindowSeconds: number;  // Reject overly long authorizations (default: 3600s)
  minRemainingValiditySeconds: number; // Reject nearly-expired authorizations (default: 30s)
}

export interface PreparePaymentAuditInput {
  orderId: string;
  network: `eip155:${number}`;
  asset: Address;
  payTo: Address;
  amountAtomic: string;
  expectedOrderAmountAtomic?: string; // Guard against tampered prepare_payment payloads
  scheme: AuthorizationScheme;
  validAfter: number;
  validBefore: number;
  nowUnix?: number;
}

export interface FirewallRuleCheck {
  ruleId: string;
  label: string;
  passed: boolean;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
  detail: string;
}

export interface FirewallAuditResult {
  allowed: boolean;
  blockedReasons: string[];
  checks: FirewallRuleCheck[];
  riskScore: number; // 0 (safe) to 100 (critical threat blocked)
  projectedDailySpentAtomic: string;
  remainingDailyBudgetAtomic: string;
}

interface SpendRecord {
  timestamp: number;
  amountAtomic: bigint;
  orderId: string;
}

/**
 * Local Signing Firewall / Policy Engine
 * Intercepts every HSP `prepare_payment` payload BEFORE the buyer agent's private key
 * is ever invoked to sign an EIP-3009 or Permit2 typed-data authorization.
 */
export class LocalSigningFirewall {
  private policy: SigningFirewallPolicy;
  private spendHistory: SpendRecord[] = [];

  constructor(policy: SigningFirewallPolicy) {
    this.policy = { ...policy };
  }

  getPolicy(): SigningFirewallPolicy {
    return { ...this.policy };
  }

  updatePolicy(patch: Partial<SigningFirewallPolicy>): SigningFirewallPolicy {
    this.policy = { ...this.policy, ...patch };
    return this.getPolicy();
  }

  getRolling24hSpent(nowUnix = Math.floor(Date.now() / 1000)): bigint {
    const cutoff = nowUnix - 86_400;
    this.spendHistory = this.spendHistory.filter((r) => r.timestamp >= cutoff);
    return this.spendHistory.reduce((acc, rec) => acc + rec.amountAtomic, 0n);
  }

  recordCommittedSpend(orderId: string, amountAtomic: bigint, nowUnix = Math.floor(Date.now() / 1000)): void {
    this.spendHistory.push({ orderId, amountAtomic, timestamp: nowUnix });
  }

  resetSpendHistory(): void {
    this.spendHistory = [];
  }

  evaluate(input: PreparePaymentAuditInput): FirewallAuditResult {
    const now = input.nowUnix ?? Math.floor(Date.now() / 1000);
    const checks: FirewallRuleCheck[] = [];
    const blockedReasons: string[] = [];

    // 1. Strict atomic integer check (prevents floating-point / decimal unit confusion)
    const validAtomic = isValidAtomicAmount(input.amountAtomic);
    const amountBigInt = validAtomic ? BigInt(input.amountAtomic) : 0n;
    checks.push({
      ruleId: 'ATOMIC_UNITS',
      label: 'Strict Atomic Integer Format',
      passed: validAtomic,
      severity: 'CRITICAL',
      detail: validAtomic
        ? `Valid positive integer atomic amount: ${input.amountAtomic}`
        : `Malformed or non-positive atomic amount: "${input.amountAtomic}"`,
    });
    if (!validAtomic) blockedReasons.push('Malformed non-atomic unit amount');

    // 2. Payload tampering / amount-mismatch protection
    if (input.expectedOrderAmountAtomic !== undefined) {
      const amountMatches = validAtomic && input.amountAtomic === input.expectedOrderAmountAtomic;
      checks.push({
        ruleId: 'ORDER_INTEGRITY',
        label: 'Order-to-Authorization Amount Integrity',
        passed: amountMatches,
        severity: 'CRITICAL',
        detail: amountMatches
          ? `Authorization amount matches quoted order (${input.expectedOrderAmountAtomic})`
          : `TAMPER DETECTED: Authorization asks ${input.amountAtomic} vs quoted order ${input.expectedOrderAmountAtomic}`,
      });
      if (!amountMatches) blockedReasons.push('Authorization amount mismatches quoted order');
    }

    // 3. Single payment cap
    const withinSingleCap = validAtomic && amountBigInt <= this.policy.maxSingleSpendAtomic;
    checks.push({
      ruleId: 'MAX_SINGLE_SPEND',
      label: 'Single Payment Ceiling',
      passed: withinSingleCap,
      severity: 'CRITICAL',
      detail: withinSingleCap
        ? `${amountBigInt.toString()} <= cap ${this.policy.maxSingleSpendAtomic.toString()}`
        : `Requested ${amountBigInt.toString()} exceeds max single spend ${this.policy.maxSingleSpendAtomic.toString()}`,
    });
    if (!withinSingleCap) blockedReasons.push('Exceeds single-payment spending limit');

    // 4. Rolling 24h daily budget
    const spent24h = this.getRolling24hSpent(now);
    const projectedSpent = spent24h + amountBigInt;
    const withinDaily = validAtomic && projectedSpent <= this.policy.dailyBudgetAtomic;
    checks.push({
      ruleId: 'DAILY_BUDGET_24H',
      label: 'Rolling 24h Daily Budget',
      passed: withinDaily,
      severity: 'CRITICAL',
      detail: withinDaily
        ? `Projected 24h spend ${projectedSpent.toString()} <= daily cap ${this.policy.dailyBudgetAtomic.toString()}`
        : `Projected 24h spend ${projectedSpent.toString()} exceeds daily budget ${this.policy.dailyBudgetAtomic.toString()}`,
    });
    if (!withinDaily) blockedReasons.push('Exceeds rolling 24h daily budget');

    // 5. Payee allowlist check
    const validPayeeAddress = isAddress(input.payTo);
    const payeeAllowed =
      validPayeeAddress &&
      (!this.policy.enforcePayeeAllowlist ||
        this.policy.allowedPayees.some((a) => a.toLowerCase() === input.payTo.toLowerCase()));
    checks.push({
      ruleId: 'PAYEE_ALLOWLIST',
      label: 'Allowlisted Payee Verification',
      passed: payeeAllowed,
      severity: 'CRITICAL',
      detail: payeeAllowed
        ? `Payee ${input.payTo} verified in agent allowlist`
        : `UNAUTHORIZED PAYEE: ${input.payTo} is not allowlisted`,
    });
    if (!payeeAllowed) blockedReasons.push(`Payee ${input.payTo} is not on allowlist`);

    // 6. Asset & CAIP-2 network allowlist
    const networkAllowed = this.policy.allowedNetworks.includes(input.network);
    const assetAllowed =
      isAddress(input.asset) &&
      this.policy.allowedAssets.some((a) => a.toLowerCase() === input.asset.toLowerCase());
    const chainAndAssetOk = networkAllowed && assetAllowed;
    checks.push({
      ruleId: 'NETWORK_AND_ASSET',
      label: 'CAIP-2 Network & Stablecoin Allowlist',
      passed: chainAndAssetOk,
      severity: 'HIGH',
      detail: chainAndAssetOk
        ? `Authorized ${input.network} / asset ${input.asset}`
        : `Disallowed network (${input.network}) or asset (${input.asset})`,
    });
    if (!chainAndAssetOk) blockedReasons.push('Disallowed network or asset');

    // 7. Authorization validity window & expiry hygiene
    const remaining = input.validBefore - now;
    const windowLength = input.validBefore - input.validAfter;
    const notExpired = remaining >= this.policy.minRemainingValiditySeconds;
    const boundedWindow = windowLength > 0 && windowLength <= this.policy.maxValidityWindowSeconds;
    const validAfterReasonable = input.validAfter <= now + 60;
    const expiryOk = notExpired && boundedWindow && validAfterReasonable;
    checks.push({
      ruleId: 'EXPIRY_WINDOW',
      label: 'Authorization Expiry & Window Hygiene',
      passed: expiryOk,
      severity: 'HIGH',
      detail: expiryOk
        ? `Valid window ${windowLength}s (expires in ${remaining}s <= max ${this.policy.maxValidityWindowSeconds}s)`
        : !notExpired
          ? `Authorization expired or expires too soon (${remaining}s remaining)`
          : `Validity window (${windowLength}s) exceeds max allowed (${this.policy.maxValidityWindowSeconds}s)`,
    });
    if (!expiryOk) blockedReasons.push('Invalid or expired authorization window');

    const failedCount = checks.filter((c) => !c.passed).length;
    const allowed = failedCount === 0;
    const riskScore = allowed ? 8 : Math.min(100, 45 + failedCount * 18);

    const remainingAfter =
      this.policy.dailyBudgetAtomic > projectedSpent
        ? this.policy.dailyBudgetAtomic - projectedSpent
        : 0n;

    return {
      allowed,
      blockedReasons,
      checks,
      riskScore,
      projectedDailySpentAtomic: projectedSpent.toString(),
      remainingDailyBudgetAtomic: remainingAfter.toString(),
    };
  }
}
