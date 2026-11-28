import { describe, expect, it } from 'vitest';
import { HASHKEY_MAINNET } from '../src/config/chains.js';
import { LocalSigningFirewall } from '../src/firewall/signingFirewall.js';

const ALLOWLISTED_SELLER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const ROGUE_SELLER = '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc' as const;
const NOW = 1_764_350_000;

function createDefaultFirewall() {
  return new LocalSigningFirewall({
    maxSingleSpendAtomic: 10_000_000n, // $10.00
    dailyBudgetAtomic: 25_000_000n,    // $25.00
    allowedPayees: [ALLOWLISTED_SELLER],
    enforcePayeeAllowlist: true,
    allowedAssets: [HASHKEY_MAINNET.tokens.USDT.address, HASHKEY_MAINNET.tokens['USDC.e'].address],
    allowedNetworks: ['eip155:177', 'eip155:133'],
    maxValidityWindowSeconds: 3600,
    minRemainingValiditySeconds: 30,
  });
}

describe('LocalSigningFirewall Policy Enforcement', () => {
  it('approves a valid payment authorization within all bounds', () => {
    const fw = createDefaultFirewall();
    const res = fw.evaluate({
      orderId: 'hsp_ok_1',
      network: 'eip155:177',
      asset: HASHKEY_MAINNET.tokens.USDT.address,
      payTo: ALLOWLISTED_SELLER,
      amountAtomic: '2500000',
      expectedOrderAmountAtomic: '2500000',
      scheme: 'eip3009',
      validAfter: NOW - 10,
      validBefore: NOW + 300,
      nowUnix: NOW,
    });

    expect(res.allowed).toBe(true);
    expect(res.blockedReasons).toHaveLength(0);
    expect(res.riskScore).toBeLessThan(20);
  });

  it('blocks over-budget single payment & unlisted payee before private key signing', () => {
    const fw = createDefaultFirewall();
    const res = fw.evaluate({
      orderId: 'hsp_malicious_1',
      network: 'eip155:177',
      asset: HASHKEY_MAINNET.tokens.USDT.address,
      payTo: ROGUE_SELLER,
      amountAtomic: '250000000', // $250 >> $10 single cap & $25 daily cap
      expectedOrderAmountAtomic: '250000000',
      scheme: 'permit2',
      validAfter: NOW - 10,
      validBefore: NOW + 300,
      nowUnix: NOW,
    });

    expect(res.allowed).toBe(false);
    expect(res.blockedReasons.length).toBeGreaterThanOrEqual(3);
    expect(res.checks.find((c) => c.ruleId === 'MAX_SINGLE_SPEND')?.passed).toBe(false);
    expect(res.checks.find((c) => c.ruleId === 'DAILY_BUDGET_24H')?.passed).toBe(false);
    expect(res.checks.find((c) => c.ruleId === 'PAYEE_ALLOWLIST')?.passed).toBe(false);
  });

  it('blocks MITM tampered prepare_payment amount mismatch', () => {
    const fw = createDefaultFirewall();
    const res = fw.evaluate({
      orderId: 'hsp_mitm_1',
      network: 'eip155:177',
      asset: HASHKEY_MAINNET.tokens.USDT.address,
      payTo: ALLOWLISTED_SELLER,
      amountAtomic: '9000000',
      expectedOrderAmountAtomic: '2500000',
      scheme: 'eip3009',
      validAfter: NOW - 10,
      validBefore: NOW + 300,
      nowUnix: NOW,
    });

    expect(res.allowed).toBe(false);
    expect(res.checks.find((c) => c.ruleId === 'ORDER_INTEGRITY')?.passed).toBe(false);
  });

  it('blocks malformed non-atomic decimal amounts and expired / overly long validity windows', () => {
    const fw = createDefaultFirewall();
    const res = fw.evaluate({
      orderId: 'hsp_bad_format',
      network: 'eip155:177',
      asset: HASHKEY_MAINNET.tokens.USDT.address,
      payTo: ALLOWLISTED_SELLER,
      amountAtomic: '2.50', // MUST be atomic integer string
      scheme: 'eip3009',
      validAfter: NOW - 100,
      validBefore: NOW - 5, // Expired!
      nowUnix: NOW,
    });

    expect(res.allowed).toBe(false);
    expect(res.checks.find((c) => c.ruleId === 'ATOMIC_UNITS')?.passed).toBe(false);
    expect(res.checks.find((c) => c.ruleId === 'EXPIRY_WINDOW')?.passed).toBe(false);
  });

  it('enforces rolling 24h cumulative budget across multiple committed payments', () => {
    const fw = createDefaultFirewall();
    fw.recordCommittedSpend('ord_1', 10_000_000n, NOW - 100);
    fw.recordCommittedSpend('ord_2', 10_000_000n, NOW - 50);

    // Next $6 would bring 24h total to $26 > $25 cap
    const blocked = fw.evaluate({
      orderId: 'ord_3',
      network: 'eip155:177',
      asset: HASHKEY_MAINNET.tokens.USDT.address,
      payTo: ALLOWLISTED_SELLER,
      amountAtomic: '6000000',
      scheme: 'eip3009',
      validAfter: NOW - 10,
      validBefore: NOW + 300,
      nowUnix: NOW,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.checks.find((c) => c.ruleId === 'DAILY_BUDGET_24H')?.passed).toBe(false);

    // 25 hours later, old records roll off and $6 succeeds
    const afterWindow = fw.evaluate({
      orderId: 'ord_4',
      network: 'eip155:177',
      asset: HASHKEY_MAINNET.tokens.USDT.address,
      payTo: ALLOWLISTED_SELLER,
      amountAtomic: '6000000',
      scheme: 'eip3009',
      validAfter: NOW + 90_000 - 10,
      validBefore: NOW + 90_000 + 300,
      nowUnix: NOW + 90_000,
    });
    expect(afterWindow.allowed).toBe(true);
  });
});
