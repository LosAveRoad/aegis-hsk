import { describe, expect, it } from 'vitest';
import { keccak256, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  CANONICAL_PERMIT2_ADDRESS,
  HASHKEY_MAINNET,
  X402_PERMIT2_PROXY_ADDRESS,
} from '../src/config/chains.js';
import {
  type X402PaymentRequiredPayload,
  decodeX402Header,
  encodeX402Header,
  validatePaymentRequired,
} from '../src/x402/protocol.js';
import {
  PERMIT2_WITNESS_TYPES,
  generateBytes32Nonce,
  signAegisPaymentMandate,
  signEIP3009Authorization,
  signPermit2WitnessTransfer,
  verifyAegisPaymentMandate,
  verifyEIP3009Authorization,
  verifyPermit2WitnessTransfer,
} from '../src/x402/signer.js';

const TEST_PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80' as const;
const SELLER_ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' as const;
const LEDGER_ADDR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const;

describe('x402 v2 Protocol & EIP-712 Cryptographic Signing', () => {
  it('encodes and decodes Base64 UTF-8 JSON PAYMENT-REQUIRED headers cleanly', () => {
    const payload: X402PaymentRequiredPayload = {
      x402Version: 2,
      resource: {
        url: 'https://alpha.aegishsk.ai/v1/signal',
        description: 'HSKSwap V3 WHSK/USDT Alpha Signal',
        mimeType: 'application/json',
      },
      accepts: [
        {
          scheme: 'exact',
          network: 'eip155:177',
          amount: '2500000',
          asset: HASHKEY_MAINNET.tokens.USDT.address,
          payTo: SELLER_ADDR,
          maxTimeoutSeconds: 300,
          extra: {
            name: 'Tether USD',
            version: '1',
            assetTransferMethod: 'eip3009',
          },
        },
      ],
    };

    const encoded = encodeX402Header(payload);
    expect(encoded).not.toContain('{');
    const decoded = decodeX402Header<X402PaymentRequiredPayload>(encoded);
    expect(() => validatePaymentRequired(decoded)).not.toThrow();
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts[0].network).toBe('eip155:177');
    expect(decoded.accepts[0].amount).toBe('2500000');
  });

  it('signs and cryptographically recovers EIP-3009 TransferWithAuthorization', async () => {
    const now = BigInt(Math.floor(Date.now() / 1000));
    const signed = await signEIP3009Authorization({
      privateKey: TEST_PK,
      domain: {
        name: 'Tether USD',
        version: '1',
        chainId: 177,
        verifyingContract: HASHKEY_MAINNET.tokens.USDT.address,
      },
      to: SELLER_ADDR,
      value: 2_500_000n,
      validAfter: now - 30n,
      validBefore: now + 300n,
      nonce: generateBytes32Nonce('eip3009-unit-test'),
    });

    expect(signed.signer).toBe(privateKeyToAccount(TEST_PK).address);
    expect(signed.signature.length).toBe(132); // 0x + 65 bytes hex

    const valid = await verifyEIP3009Authorization({
      domain: signed.domain,
      message: signed.message,
      signature: signed.signature,
    });
    expect(valid).toBe(true);

    // Tampered amount must fail cryptographic verification
    const tamperedValid = await verifyEIP3009Authorization({
      domain: signed.domain,
      message: { ...signed.message, value: '999999999' },
      signature: signed.signature,
    });
    expect(tamperedValid).toBe(false);
  });

  it('signs and verifies Uniswap Permit2 PermitWitnessTransferFrom with NO version in domain and exact Witness(address to,uint256 validAfter) order', async () => {
    // Assert exact canonical Permit2 schema invariants
    expect(PERMIT2_WITNESS_TYPES.Witness).toEqual([
      { name: 'to', type: 'address' },
      { name: 'validAfter', type: 'uint256' },
    ]);

    const now = BigInt(Math.floor(Date.now() / 1000));
    const signed = await signPermit2WitnessTransfer({
      privateKey: TEST_PK,
      chainId: 177,
      token: HASHKEY_MAINNET.tokens['USDC.e'].address,
      amount: 5_000_000n,
      spender: X402_PERMIT2_PROXY_ADDRESS,
      nonce: 123456789n,
      deadline: now + 300n,
      witnessTo: SELLER_ADDR,
      witnessValidAfter: now - 10n,
    });

    // Domain MUST omit `version` and target canonical Permit2 address
    expect('version' in signed.domain).toBe(false);
    expect(signed.domain.name).toBe('Permit2');
    expect(signed.domain.verifyingContract).toBe(CANONICAL_PERMIT2_ADDRESS);

    const valid = await verifyPermit2WitnessTransfer({
      signer: signed.signer,
      domain: signed.domain,
      message: signed.message,
      signature: signed.signature,
    });
    expect(valid).toBe(true);

    // Tampered witness recipient must fail cryptographic recovery
    const tampered = await verifyPermit2WitnessTransfer({
      signer: signed.signer,
      domain: signed.domain,
      message: {
        ...signed.message,
        witness: { ...signed.message.witness, to: LEDGER_ADDR },
      },
      signature: signed.signature,
    });
    expect(tampered).toBe(false);
  });

  it('signs and verifies AegisSettlementLedger EIP-712 PaymentMandate', async () => {
    const now = BigInt(Math.floor(Date.now() / 1000));
    const signed = await signAegisPaymentMandate({
      privateKey: TEST_PK,
      chainId: 177,
      ledgerAddress: LEDGER_ADDR,
      mandate: {
        orderId: keccak256(toHex('hsp_ord_test_001')),
        seller: SELLER_ADDR,
        token: HASHKEY_MAINNET.tokens.USDT.address,
        amount: 2_500_000n,
        paymentHash: keccak256(toHex('eip3009-digest')),
        scheme: 0,
        validAfter: now - 10n,
        validBefore: now + 300n,
        nonce: 1n,
      },
    });

    const verified = await verifyAegisPaymentMandate({
      chainId: 177,
      ledgerAddress: LEDGER_ADDR,
      mandate: signed.mandate,
      signature: signed.signature,
    });
    expect(verified).toBe(true);
  });
});
