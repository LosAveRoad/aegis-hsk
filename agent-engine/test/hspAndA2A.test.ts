import { describe, expect, it } from 'vitest';
import { HASHKEY_MAINNET } from '../src/config/chains.js';
import { LocalSigningFirewall } from '../src/firewall/signingFirewall.js';
import { HspMcpClient } from '../src/hsp/mcpClient.js';
import {
  executeBuyerA2APaymentFlow,
  startX402SellerServer,
} from '../src/x402/a2aOrchestrator.js';

const BUYER_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
const ALLOWLISTED_SELLER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const ROGUE_SELLER = '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc' as const;

function makeFirewall() {
  return new LocalSigningFirewall({
    maxSingleSpendAtomic: 10_000_000n,
    dailyBudgetAtomic: 50_000_000n,
    allowedPayees: [ALLOWLISTED_SELLER],
    enforcePayeeAllowlist: true,
    allowedAssets: [HASHKEY_MAINNET.tokens.USDT.address, HASHKEY_MAINNET.tokens['USDC.e'].address],
    allowedNetworks: ['eip155:177', 'eip155:133'],
    maxValidityWindowSeconds: 3600,
    minRemainingValiditySeconds: 30,
  });
}

describe('HSP 8-Tool MCP Pipeline & End-to-End A2A HTTP 402 Round-Trip', () => {
  it('completes full 402 -> 8-tool HSP -> EIP-3009 Sign -> 200 OK flow over live local HTTP', async () => {
    const hsp = new HspMcpClient({ forceLocalSandbox: true });
    const fw = makeFirewall();
    const seller = await startX402SellerServer(
      {
        sellerAddress: ALLOWLISTED_SELLER,
        priceAtomic: '2500000',
        scheme: 'eip3009',
      },
      hsp
    );

    try {
      const result = await executeBuyerA2APaymentFlow({
        resourceUrl: seller.url,
        buyerPrivateKey: BUYER_PK,
        firewall: fw,
        hspClient: hsp,
        preferredScheme: 'eip3009',
      });

      expect(result.status).toBe('SETTLED');
      expect(result.httpInitialStatus).toBe(402);
      expect(result.httpFinalStatus).toBe(200);
      expect(result.signatureVerified).toBe(true);
      expect(result.paymentResponseDecoded?.success).toBe(true);
      expect(result.paymentResponseDecoded?.scheme).toBe('eip3009');
      expect(result.deliveredResource?.pair).toBe('WHSK/USDT');

      // Assert all 8 canonical HSP MCP tools executed in order!
      const toolsExecuted = result.hspTrace.map((t) => t.tool);
      expect(toolsExecuted).toEqual([
        'get_chain_config',
        'create_order',
        'get_order',
        'estimate_fee',
        'prepare_payment',
        'finalize_payment',
        'submit_payment',
        'query_payment',
      ]);
    } finally {
      await seller.close();
    }
  });

  it('completes full 402 -> 8-tool HSP -> Permit2 Sign -> 200 OK flow over live local HTTP', async () => {
    const hsp = new HspMcpClient({ forceLocalSandbox: true });
    const fw = makeFirewall();
    const seller = await startX402SellerServer(
      {
        sellerAddress: ALLOWLISTED_SELLER,
        priceAtomic: '4000000',
        asset: HASHKEY_MAINNET.tokens['USDC.e'].address,
        scheme: 'permit2',
      },
      hsp
    );

    try {
      const result = await executeBuyerA2APaymentFlow({
        resourceUrl: seller.url,
        buyerPrivateKey: BUYER_PK,
        firewall: fw,
        hspClient: hsp,
        preferredScheme: 'permit2',
      });

      expect(result.status).toBe('SETTLED');
      expect(result.httpFinalStatus).toBe(200);
      expect(result.paymentResponseDecoded?.scheme).toBe('permit2');
      expect(result.paymentSignatureDecoded?.payload.scheme).toBe('permit2');
      expect(result.hspTrace).toHaveLength(8);
    } finally {
      await seller.close();
    }
  });

  it('blocks malicious over-budget & unlisted seller BEFORE signing or finalizing payment', async () => {
    const hsp = new HspMcpClient({ forceLocalSandbox: true });
    const fw = makeFirewall();
    const rogue = await startX402SellerServer(
      {
        sellerAddress: ROGUE_SELLER,
        priceAtomic: '250000000', // $250 USDT malicious invoice!
        scheme: 'eip3009',
      },
      hsp
    );

    try {
      const result = await executeBuyerA2APaymentFlow({
        resourceUrl: rogue.url,
        buyerPrivateKey: BUYER_PK,
        firewall: fw,
        hspClient: hsp,
      });

      expect(result.status).toBe('BLOCKED_BY_FIREWALL');
      expect(result.firewallAudit.allowed).toBe(false);
      expect(result.paymentSignatureHeaderRaw).toBeUndefined();
      expect(result.paymentResponseHeaderRaw).toBeUndefined();
      expect(result.deliveredResource).toBeUndefined();

      // Execution halted immediately after prepare_payment (step 5); steps 6-8 NEVER ran!
      const toolsExecuted = result.hspTrace.map((t) => t.tool);
      expect(toolsExecuted).toEqual([
        'get_chain_config',
        'create_order',
        'get_order',
        'estimate_fee',
        'prepare_payment',
      ]);
    } finally {
      await rogue.close();
    }
  });
});
