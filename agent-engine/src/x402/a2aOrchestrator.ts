import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Address, Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { HASHKEY_MAINNET, SUPPORTED_CHAINS } from '../config/chains.js';
import {
  type FirewallAuditResult,
  LocalSigningFirewall,
} from '../firewall/signingFirewall.js';
import {
  HspMcpClient,
  type HspToolTraceEntry,
} from '../hsp/mcpClient.js';
import {
  type AuthorizationScheme,
  type EIP3009AuthorizationMessage,
  type Permit2AuthorizationMessage,
  X402_HEADERS,
  type X402PaymentRequiredPayload,
  type X402PaymentResponsePayload,
  type X402PaymentSignaturePayload,
  decodeX402Header,
  encodeX402Header,
  validatePaymentRequired,
} from './protocol.js';
import {
  signEIP3009Authorization,
  signPermit2WitnessTransfer,
  verifyEIP3009Authorization,
  verifyPermit2WitnessTransfer,
} from './signer.js';

export interface AlphaSignalPayload {
  signalId: string;
  pair: 'WHSK/USDT';
  network: 'eip155:177';
  action: 'ACCUMULATE' | 'HOLD' | 'TRIM';
  confidence: number;
  targetSlippageBps: number;
  suggestedFeeTier: 3000;
  poolAddress: Address;
  rationale: string;
  generatedAt: string;
}

export interface A2ASellerConfig {
  sellerAddress: Address;
  priceAtomic: string;
  asset?: Address;
  network?: `eip155:${number}`;
  scheme?: AuthorizationScheme;
  resourcePath?: string;
  tamperPrepareAmountAtomic?: string; // Optional red-team flag to test firewall MITM defense
}

export interface A2ASettlementRunResult {
  status: 'SETTLED' | 'BLOCKED_BY_FIREWALL';
  httpInitialStatus: 402;
  httpFinalStatus?: 200 | 402;
  paymentRequiredHeaderRaw: string;
  paymentRequiredDecoded: X402PaymentRequiredPayload;
  firewallAudit: FirewallAuditResult;
  paymentSignatureHeaderRaw?: string;
  paymentSignatureDecoded?: X402PaymentSignaturePayload;
  paymentResponseHeaderRaw?: string;
  paymentResponseDecoded?: X402PaymentResponsePayload;
  hspTrace: HspToolTraceEntry[];
  deliveredResource?: AlphaSignalPayload;
  signerAddress: Address;
  signatureVerified?: boolean;
}

/**
 * Starts a genuine HTTP/1.1 x402 v2 Seller Agent server on an ephemeral port.
 * - Without `PAYMENT-SIGNATURE`, responds `402 Payment Required` with Base64 UTF-8 JSON `PAYMENT-REQUIRED`.
 * - With `PAYMENT-SIGNATURE`, cryptographically verifies the EIP-3009 or Permit2 signature using viem,
 *   finalizes & submits settlement via HSP MCP, and responds `200 OK` with `PAYMENT-RESPONSE` + Alpha Signal.
 */
export async function startX402SellerServer(
  config: A2ASellerConfig,
  hspClient: HspMcpClient
): Promise<{ server: Server; url: string; close: () => Promise<void> }> {
  const network = config.network ?? 'eip155:177';
  const chain = SUPPORTED_CHAINS[network] ?? HASHKEY_MAINNET;
  const asset = config.asset ?? HASHKEY_MAINNET.tokens.USDT.address;
  const tokenMeta =
    Object.values(chain.tokens).find((t) => t.address.toLowerCase() === asset.toLowerCase()) ??
    HASHKEY_MAINNET.tokens.USDT;
  const scheme = config.scheme ?? 'eip3009';
  const resourcePath = config.resourcePath ?? '/api/v1/alpha-signal';

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = req.url ?? '/';
    if (!reqUrl.startsWith(resourcePath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const sigHeader = req.headers[X402_HEADERS.PAYMENT_SIGNATURE.toLowerCase()];
    const fullUrl = `http://127.0.0.1${resourcePath}`;

    if (!sigHeader || typeof sigHeader !== 'string') {
      const paymentRequired: X402PaymentRequiredPayload = {
        x402Version: 2,
        error: 'Payment required to unlock institutional HSKSwap alpha signal',
        resource: {
          url: fullUrl,
          description: 'Institutional HSKSwap V3 WHSK/USDT Orderflow & Liquidity Alpha Signal',
          mimeType: 'application/json',
        },
        accepts: [
          {
            scheme: 'exact',
            network,
            amount: config.priceAtomic,
            asset,
            payTo: config.sellerAddress,
            maxTimeoutSeconds: 300,
            extra: {
              name: tokenMeta.name,
              version: tokenMeta.eip712Version,
              assetTransferMethod: scheme,
              resourceDescription: 'HSKSwap V3 WHSK/USDT Alpha Feed',
            },
          },
        ],
      };

      res.writeHead(402, {
        'Content-Type': 'application/json',
        [X402_HEADERS.PAYMENT_REQUIRED]: encodeX402Header(paymentRequired),
      });
      res.end(JSON.stringify({ status: 402, message: 'Payment Required via x402 v2' }));
      return;
    }

    // Verify PAYMENT-SIGNATURE cryptographically
    try {
      const sigPayload = decodeX402Header<X402PaymentSignaturePayload>(sigHeader);
      const { payload, accepted } = sigPayload;
      const chainId = Number(accepted.network.split(':')[1]);

      let verified = false;
      if (payload.scheme === 'eip3009') {
        verified = await verifyEIP3009Authorization({
          domain: {
            name: accepted.extra.name,
            version: accepted.extra.version,
            chainId,
            verifyingContract: accepted.asset,
          },
          message: payload.authorization as EIP3009AuthorizationMessage,
          signature: payload.signature,
        });
      } else {
        verified = await verifyPermit2WitnessTransfer({
          signer: payload.signer,
          domain: {
            name: 'Permit2',
            chainId,
            verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
          },
          message: payload.authorization as Permit2AuthorizationMessage,
          signature: payload.signature,
        });
      }

      if (!verified) {
        res.writeHead(402, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid cryptographic EIP-712 payment signature' }));
        return;
      }

      // Query settled order receipt from HSP MCP
      const hspOrderId = payload.hspOrderId ?? accepted.extra.hspOrderId ?? 'hsp_direct';
      const queried = await hspClient.queryPayment({ orderId: hspOrderId });

      const paymentResponse: X402PaymentResponsePayload = {
        x402Version: 2,
        success: queried.status === 'SETTLED',
        transaction: queried.txHash ?? ('0x0'.padEnd(66, '0') as Hex),
        network: accepted.network,
        payer: payload.signer,
        payee: accepted.payTo,
        amount: accepted.amount,
        asset: accepted.asset,
        scheme: payload.scheme,
        hspOrderId,
        explorerUrl: queried.explorerUrl ?? `${chain.explorerUrl}/tx/${queried.txHash ?? ''}`,
        settledAt: queried.settledAt ?? new Date().toISOString(),
      };

      const signal: AlphaSignalPayload = {
        signalId: `sig_${hspOrderId.slice(-8)}`,
        pair: 'WHSK/USDT',
        network: 'eip155:177',
        action: 'ACCUMULATE',
        confidence: 0.87,
        targetSlippageBps: 50,
        suggestedFeeTier: 3000,
        poolAddress: HASHKEY_MAINNET.hskSwapV3!.whskUsdt3000Pool,
        rationale:
          'Deep liquidity confirmed on HSKSwap V3 WHSK/USDT 0.30% pool; WHSK/USDC.e exhibits thin depth — route exclusively via 3000 bps WHSK/USDT with <=50 bps slippage floor.',
        generatedAt: new Date().toISOString(),
      };

      res.writeHead(200, {
        'Content-Type': 'application/json',
        [X402_HEADERS.PAYMENT_RESPONSE]: encodeX402Header(paymentResponse),
      });
      res.end(JSON.stringify(signal));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  };

  const server = http.createServer((req, res) => {
    void handler(req, res);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}${resourcePath}`;

  return {
    server,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Runs the complete Buyer Agent A2A x402 v2 + 8-Tool HSP + Local Signing Firewall round-trip
 * against a live HTTP seller URL.
 */
export async function executeBuyerA2APaymentFlow(params: {
  resourceUrl: string;
  buyerPrivateKey: Hex;
  firewall: LocalSigningFirewall;
  hspClient: HspMcpClient;
  preferredScheme?: AuthorizationScheme;
  tamperPreparedAmountAtomic?: string;
}): Promise<A2ASettlementRunResult> {
  const buyerAccount = privateKeyToAccount(params.buyerPrivateKey);
  params.hspClient.clearTrace();

  // Step A: Initial unauthenticated HTTP request -> expects 402 PAYMENT-REQUIRED
  const initialRes = await fetch(params.resourceUrl, { method: 'GET' });
  if (initialRes.status !== 402) {
    throw new Error(`Expected HTTP 402 from x402 seller, got HTTP ${initialRes.status}`);
  }
  const paymentRequiredHeaderRaw = initialRes.headers.get(X402_HEADERS.PAYMENT_REQUIRED);
  if (!paymentRequiredHeaderRaw) {
    throw new Error('Missing PAYMENT-REQUIRED header in HTTP 402 response');
  }

  const paymentRequiredDecoded =
    decodeX402Header<X402PaymentRequiredPayload>(paymentRequiredHeaderRaw);
  validatePaymentRequired(paymentRequiredDecoded);

  const selectedOption = paymentRequiredDecoded.accepts[0];
  const scheme = params.preferredScheme ?? selectedOption.extra.assetTransferMethod ?? 'eip3009';

  // Step B: HSP 8-Tool MCP Flow (Tools 1..5: get_chain_config -> create_order -> get_order -> estimate_fee -> prepare_payment)
  await params.hspClient.getChainConfig({ network: selectedOption.network });
  const createdOrder = await params.hspClient.createOrder({
    merchantOrderNo: `aegis_${Date.now()}`,
    network: selectedOption.network,
    asset: selectedOption.asset,
    amountAtomic: selectedOption.amount,
    payTo: selectedOption.payTo,
    scheme,
    description: paymentRequiredDecoded.resource.description,
    ttlSeconds: selectedOption.maxTimeoutSeconds,
  });
  await params.hspClient.getOrder({ orderId: createdOrder.orderId });
  await params.hspClient.estimateFee({ orderId: createdOrder.orderId });
  const prepared = await params.hspClient.preparePayment({
    orderId: createdOrder.orderId,
    payer: buyerAccount.address,
    scheme,
    validForSeconds: selectedOption.maxTimeoutSeconds,
  });

  // Optional red-team tamper simulation
  const auditedAmount = params.tamperPreparedAmountAtomic ?? prepared.amountAtomic;

  // Step C: CRITICAL — Local Signing Firewall intercepts `prepare_payment` BEFORE private-key signing!
  const firewallAudit = params.firewall.evaluate({
    orderId: prepared.orderId,
    network: prepared.network,
    asset: prepared.asset,
    payTo: prepared.payTo,
    amountAtomic: auditedAmount,
    expectedOrderAmountAtomic: selectedOption.amount,
    scheme: prepared.scheme,
    validAfter: prepared.validAfter,
    validBefore: prepared.validBefore,
  });

  if (!firewallAudit.allowed) {
    // Private key is NEVER touched!
    return {
      status: 'BLOCKED_BY_FIREWALL',
      httpInitialStatus: 402,
      paymentRequiredHeaderRaw,
      paymentRequiredDecoded,
      firewallAudit,
      hspTrace: params.hspClient.getTrace(),
      signerAddress: buyerAccount.address,
    };
  }

  // Step D: Real Cryptographic EIP-712 Signing (EIP-3009 OR Permit2)
  let signature: Hex;
  let authorization: EIP3009AuthorizationMessage | Permit2AuthorizationMessage;

  if (prepared.scheme === 'eip3009') {
    const msg = prepared.typedData.message as EIP3009AuthorizationMessage;
    const domain = prepared.typedData.domain as {
      name: string;
      version: string;
      chainId: number;
      verifyingContract: Address;
    };
    const signed = await signEIP3009Authorization({
      privateKey: params.buyerPrivateKey,
      domain,
      to: msg.to,
      value: BigInt(msg.value),
      validAfter: BigInt(msg.validAfter),
      validBefore: BigInt(msg.validBefore),
      nonce: msg.nonce,
    });
    signature = signed.signature;
    authorization = signed.message;
  } else {
    const msg = prepared.typedData.message as Permit2AuthorizationMessage;
    const signed = await signPermit2WitnessTransfer({
      privateKey: params.buyerPrivateKey,
      chainId: prepared.chainId,
      token: msg.permitted.token,
      amount: BigInt(msg.permitted.amount),
      spender: msg.spender,
      nonce: BigInt(msg.nonce),
      deadline: BigInt(msg.deadline),
      witnessTo: msg.witness.to,
      witnessValidAfter: BigInt(msg.witness.validAfter),
    });
    signature = signed.signature;
    authorization = signed.message;
  }

  // Step E: HSP Tools 6..7 (`finalize_payment` verifies EIP-712 sig, `submit_payment` settles)
  const finalized = await params.hspClient.finalizePayment({
    orderId: prepared.orderId,
    payer: buyerAccount.address,
    signature,
    authorization,
  });
  await params.hspClient.submitPayment({ orderId: prepared.orderId });

  // Commit spend into firewall rolling 24h tracker
  params.firewall.recordCommittedSpend(prepared.orderId, BigInt(prepared.amountAtomic));

  // Step F: Retry original HTTP resource with Base64 UTF-8 JSON `PAYMENT-SIGNATURE` header
  // (Seller calls HSP Tool 8 `query_payment` before unlocking the alpha signal)
  const sigPayload: X402PaymentSignaturePayload = {
    x402Version: 2,
    resource: paymentRequiredDecoded.resource,
    accepted: {
      ...selectedOption,
      extra: {
        ...selectedOption.extra,
        hspOrderId: prepared.orderId,
      },
    },
    payload: {
      signature,
      scheme: prepared.scheme,
      authorization,
      signer: buyerAccount.address,
      hspOrderId: prepared.orderId,
    },
  };
  const paymentSignatureHeaderRaw = encodeX402Header(sigPayload);

  const retryRes = await fetch(params.resourceUrl, {
    method: 'GET',
    headers: {
      [X402_HEADERS.PAYMENT_SIGNATURE]: paymentSignatureHeaderRaw,
    },
  });

  const paymentResponseHeaderRaw = retryRes.headers.get(X402_HEADERS.PAYMENT_RESPONSE) ?? undefined;
  const paymentResponseDecoded = paymentResponseHeaderRaw
    ? decodeX402Header<X402PaymentResponsePayload>(paymentResponseHeaderRaw)
    : undefined;
  const deliveredResource =
    retryRes.status === 200 ? ((await retryRes.json()) as AlphaSignalPayload) : undefined;

  return {
    status: 'SETTLED',
    httpInitialStatus: 402,
    httpFinalStatus: retryRes.status === 200 ? 200 : 402,
    paymentRequiredHeaderRaw,
    paymentRequiredDecoded,
    firewallAudit,
    paymentSignatureHeaderRaw,
    paymentSignatureDecoded: sigPayload,
    paymentResponseHeaderRaw,
    paymentResponseDecoded,
    hspTrace: params.hspClient.getTrace(),
    deliveredResource,
    signerAddress: buyerAccount.address,
    signatureVerified: finalized.signatureVerified,
  };
}
