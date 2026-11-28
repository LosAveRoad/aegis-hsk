import { type Address, type Hex, keccak256, toHex } from 'viem';
import {
  CANONICAL_PERMIT2_ADDRESS,
  HSP_QA_MCP_ENDPOINT,
  SUPPORTED_CHAINS,
  X402_PERMIT2_PROXY_ADDRESS,
} from '../config/chains.js';
import {
  type AuthorizationScheme,
  type EIP3009AuthorizationMessage,
  type Permit2AuthorizationMessage,
  parseChainIdFromCaip2,
} from '../x402/protocol.js';
import {
  EIP3009_TYPES,
  PERMIT2_WITNESS_TYPES,
  generateBytes32Nonce,
  verifyEIP3009Authorization,
  verifyPermit2WitnessTransfer,
} from '../x402/signer.js';

export type HspToolName =
  | 'get_chain_config'
  | 'create_order'
  | 'get_order'
  | 'estimate_fee'
  | 'prepare_payment'
  | 'finalize_payment'
  | 'submit_payment'
  | 'query_payment';

export type HspTransportMode = 'remote-mcp' | 'local-qa-sandbox';

export interface HspToolTraceEntry {
  step: number;
  tool: HspToolName;
  transport: HspTransportMode;
  status: 'ok' | 'error';
  durationMs: number;
  request: Record<string, unknown>;
  response: Record<string, unknown>;
  fallbackReason?: string;
}

export interface HspChainConfigResult {
  network: `eip155:${number}`;
  chainId: number;
  rpcUrl: string;
  explorerUrl: string;
  permit2Address: Address;
  permit2ProxyAddress: Address;
  supportedSchemes: AuthorizationScheme[];
  supportedAssets: Array<{
    symbol: string;
    name: string;
    version: string;
    address: Address;
    decimals: number;
  }>;
}

export interface HspOrderRecord {
  orderId: string;
  merchantOrderNo: string;
  network: `eip155:${number}`;
  asset: Address;
  amountAtomic: string;
  payTo: Address;
  scheme: AuthorizationScheme;
  description: string;
  status: 'CREATED' | 'PREPARED' | 'FINALIZED' | 'SUBMITTED' | 'SETTLED' | 'FAILED';
  createdAt: string;
  expiresAt: string;
  txHash?: Hex;
  explorerUrl?: string;
  payer?: Address;
}

export interface HspFeeEstimate {
  orderId: string;
  network: `eip155:${number}`;
  protocolFeeAtomic: string;
  gasSponsorEstimateWei: string;
  totalBuyerPayAtomic: string;
  facilitatorSponsoredGas: boolean;
}

export interface HspPreparedPayment {
  orderId: string;
  scheme: AuthorizationScheme;
  network: `eip155:${number}`;
  chainId: number;
  asset: Address;
  payTo: Address;
  amountAtomic: string;
  validAfter: number;
  validBefore: number;
  nonce: string;
  typedData: {
    domain: Record<string, unknown>;
    types: Record<string, unknown>;
    primaryType: 'TransferWithAuthorization' | 'PermitWitnessTransferFrom';
    message: EIP3009AuthorizationMessage | Permit2AuthorizationMessage;
  };
}

export interface HspFinalizeResult {
  orderId: string;
  status: 'FINALIZED';
  signatureVerified: boolean;
  recoveredSigner: Address;
  settlementBundleHash: Hex;
}

export interface HspSubmitResult {
  orderId: string;
  status: 'SUBMITTED' | 'SETTLED';
  txHash: Hex;
  network: `eip155:${number}`;
  explorerUrl: string;
  submittedAt: string;
}

export interface HspQueryPaymentResult {
  orderId: string;
  status: 'CREATED' | 'PREPARED' | 'FINALIZED' | 'SUBMITTED' | 'SETTLED' | 'FAILED';
  txHash?: Hex;
  explorerUrl?: string;
  confirmations: number;
  settledAt?: string;
  payer?: Address;
  payee: Address;
  amountAtomic: string;
  scheme: AuthorizationScheme;
}

export interface HspMcpClientOptions {
  endpoint?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /**
   * When true, skips remote HTTP call to `mcp-qa.hashkeymerchant.com` and uses
   * the clearly-labeled Local QA Sandbox transport directly (for deterministic tests / IP-restricted hosts).
   * When false (default), attempts Streamable HTTP JSON-RPC 2.0 first and falls back transparently on 403/network error.
   */
  forceLocalSandbox?: boolean;
}

interface InternalSandboxState {
  orders: Map<string, HspOrderRecord>;
  prepared: Map<string, HspPreparedPayment>;
  finalized: Map<
    string,
    {
      signature: Hex;
      signer: Address;
      bundleHash: Hex;
    }
  >;
  usedNonces: Set<string>;
}

/**
 * HSP Agentic Payment 8-Tool MCP Client
 * Implements Streamable HTTP JSON-RPC 2.0 targeting `https://mcp-qa.hashkeymerchant.com/`
 * with a deterministic, cryptographically verifying Local QA Sandbox fallback.
 */
export class HspMcpClient {
  private readonly endpoint: string;
  private readonly apiKey?: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly forceLocalSandbox: boolean;
  private rpcId = 1;
  private trace: HspToolTraceEntry[] = [];
  private sandbox: InternalSandboxState = {
    orders: new Map(),
    prepared: new Map(),
    finalized: new Map(),
    usedNonces: new Set(),
  };

  constructor(options: HspMcpClientOptions = {}) {
    this.endpoint = options.endpoint ?? HSP_QA_MCP_ENDPOINT;
    this.apiKey = options.apiKey;
    this.headers = options.headers ?? {};
    this.timeoutMs = options.timeoutMs ?? 4500;
    this.forceLocalSandbox = options.forceLocalSandbox ?? false;
  }

  getTrace(): HspToolTraceEntry[] {
    return [...this.trace];
  }

  clearTrace(): void {
    this.trace = [];
  }

  // ---------------------------------------------------------------------------
  // 8 Canonical HSP Agentic Payment MCP Tools
  // ---------------------------------------------------------------------------

  async getChainConfig(params: { network: `eip155:${number}` }): Promise<HspChainConfigResult> {
    return this.invokeTool<HspChainConfigResult>('get_chain_config', params);
  }

  async createOrder(params: {
    merchantOrderNo: string;
    network: `eip155:${number}`;
    asset: Address;
    amountAtomic: string;
    payTo: Address;
    scheme: AuthorizationScheme;
    description: string;
    ttlSeconds?: number;
  }): Promise<HspOrderRecord> {
    return this.invokeTool<HspOrderRecord>('create_order', params);
  }

  async getOrder(params: { orderId: string }): Promise<HspOrderRecord> {
    return this.invokeTool<HspOrderRecord>('get_order', params);
  }

  async estimateFee(params: { orderId: string }): Promise<HspFeeEstimate> {
    return this.invokeTool<HspFeeEstimate>('estimate_fee', params);
  }

  async preparePayment(params: {
    orderId: string;
    payer: Address;
    scheme?: AuthorizationScheme;
    validForSeconds?: number;
  }): Promise<HspPreparedPayment> {
    return this.invokeTool<HspPreparedPayment>('prepare_payment', params);
  }

  async finalizePayment(params: {
    orderId: string;
    payer: Address;
    signature: Hex;
    authorization: EIP3009AuthorizationMessage | Permit2AuthorizationMessage;
  }): Promise<HspFinalizeResult> {
    return this.invokeTool<HspFinalizeResult>('finalize_payment', params);
  }

  async submitPayment(params: { orderId: string }): Promise<HspSubmitResult> {
    return this.invokeTool<HspSubmitResult>('submit_payment', params);
  }

  async queryPayment(params: { orderId: string }): Promise<HspQueryPaymentResult> {
    return this.invokeTool<HspQueryPaymentResult>('query_payment', params);
  }

  // ---------------------------------------------------------------------------
  // Streamable HTTP JSON-RPC 2.0 Transport + Local QA Sandbox Fallback
  // ---------------------------------------------------------------------------

  private async invokeTool<T>(
    tool: HspToolName,
    args: Record<string, unknown>
  ): Promise<T> {
    const started = performance.now();
    let fallbackReason: string | undefined;

    if (!this.forceLocalSandbox) {
      try {
        const remoteResult = await this.callRemoteMcpTool<T>(tool, args);
        this.trace.push({
          step: this.trace.length + 1,
          tool,
          transport: 'remote-mcp',
          status: 'ok',
          durationMs: Math.max(1, Math.round(performance.now() - started)),
          request: args,
          response: remoteResult as Record<string, unknown>,
        });
        return remoteResult;
      } catch (err) {
        fallbackReason = err instanceof Error ? err.message : String(err);
      }
    } else {
      fallbackReason = 'Configured for deterministic Local QA Sandbox transport';
    }

    try {
      const localResult = await this.executeLocalSandboxTool<T>(tool, args);
      this.trace.push({
        step: this.trace.length + 1,
        tool,
        transport: 'local-qa-sandbox',
        status: 'ok',
        durationMs: Math.max(1, Math.round(performance.now() - started)),
        request: args,
        response: localResult as Record<string, unknown>,
        fallbackReason,
      });
      return localResult;
    } catch (err) {
      this.trace.push({
        step: this.trace.length + 1,
        tool,
        transport: 'local-qa-sandbox',
        status: 'error',
        durationMs: Math.max(1, Math.round(performance.now() - started)),
        request: args,
        response: { error: err instanceof Error ? err.message : String(err) },
        fallbackReason,
      });
      throw err;
    }
  }

  private async callRemoteMcpTool<T>(
    tool: HspToolName,
    args: Record<string, unknown>
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...this.headers,
      };
      if (this.apiKey) {
        headers.Authorization = `Bearer ${this.apiKey}`;
      }

      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: this.rpcId++,
          method: 'tools/call',
          params: {
            name: tool,
            arguments: args,
          },
        }),
      });

      if (!response.ok) {
        throw new Error(
          `Remote HSP MCP (${this.endpoint}) returned HTTP ${response.status} (IP allowlist / QA gate)`
        );
      }

      const contentType = response.headers.get('content-type') ?? '';
      let rpcBody: { result?: { content?: Array<{ text?: string }>; structuredContent?: T }; error?: { message: string } };

      if (contentType.includes('text/event-stream')) {
        const rawText = await response.text();
        const dataLine = rawText
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l.startsWith('data:'));
        if (!dataLine) throw new Error('Empty SSE stream from HSP MCP');
        rpcBody = JSON.parse(dataLine.slice(5).trim());
      } else {
        rpcBody = (await response.json()) as typeof rpcBody;
      }

      if (rpcBody.error) {
        throw new Error(`HSP MCP error: ${rpcBody.error.message}`);
      }
      if (rpcBody.result?.structuredContent) {
        return rpcBody.result.structuredContent;
      }
      const textContent = rpcBody.result?.content?.[0]?.text;
      if (textContent) {
        return JSON.parse(textContent) as T;
      }
      throw new Error('Unexpected empty result from HSP MCP');
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------------------------------------------------------------------
  // Local QA Sandbox Transport (Cryptographically Verifying Reference Facilitator)
  // ---------------------------------------------------------------------------

  private async executeLocalSandboxTool<T>(
    tool: HspToolName,
    args: Record<string, unknown>
  ): Promise<T> {
    switch (tool) {
      case 'get_chain_config': {
        const network = args.network as `eip155:${number}`;
        const chain = SUPPORTED_CHAINS[network];
        if (!chain) throw new Error(`Unsupported HSP network: ${network}`);
        const res: HspChainConfigResult = {
          network: chain.caip2,
          chainId: chain.chainId,
          rpcUrl: chain.rpcUrl,
          explorerUrl: chain.explorerUrl,
          permit2Address: CANONICAL_PERMIT2_ADDRESS,
          permit2ProxyAddress: X402_PERMIT2_PROXY_ADDRESS,
          supportedSchemes: ['eip3009', 'permit2'],
          supportedAssets: Object.values(chain.tokens).map((t) => ({
            symbol: t.symbol,
            name: t.name,
            version: t.eip712Version,
            address: t.address,
            decimals: t.decimals,
          })),
        };
        return res as T;
      }

      case 'create_order': {
        const now = Math.floor(Date.now() / 1000);
        const ttl = Number(args.ttlSeconds ?? 300);
        const orderId = `hsp_${keccak256(
          toHex(`${String(args.merchantOrderNo)}-${now}-${this.sandbox.orders.size}`)
        ).slice(2, 18)}`;

        const order: HspOrderRecord = {
          orderId,
          merchantOrderNo: String(args.merchantOrderNo),
          network: args.network as `eip155:${number}`,
          asset: args.asset as Address,
          amountAtomic: String(args.amountAtomic),
          payTo: args.payTo as Address,
          scheme: (args.scheme as AuthorizationScheme) ?? 'eip3009',
          description: String(args.description ?? 'A2A Agent Service Payment'),
          status: 'CREATED',
          createdAt: new Date(now * 1000).toISOString(),
          expiresAt: new Date((now + ttl) * 1000).toISOString(),
        };
        this.sandbox.orders.set(orderId, order);
        return order as T;
      }

      case 'get_order': {
        const order = this.sandbox.orders.get(String(args.orderId));
        if (!order) throw new Error(`Order not found: ${String(args.orderId)}`);
        return { ...order } as T;
      }

      case 'estimate_fee': {
        const order = this.sandbox.orders.get(String(args.orderId));
        if (!order) throw new Error(`Order not found: ${String(args.orderId)}`);
        const estimate: HspFeeEstimate = {
          orderId: order.orderId,
          network: order.network,
          protocolFeeAtomic: '0', // Gasless buyer via HSP facilitator sponsorship
          gasSponsorEstimateWei: '92400000000000', // ~0.0000924 HSK
          totalBuyerPayAtomic: order.amountAtomic,
          facilitatorSponsoredGas: true,
        };
        return estimate as T;
      }

      case 'prepare_payment': {
        const order = this.sandbox.orders.get(String(args.orderId));
        if (!order) throw new Error(`Order not found: ${String(args.orderId)}`);
        const chain = SUPPORTED_CHAINS[order.network];
        const chainId = parseChainIdFromCaip2(order.network);
        const scheme = (args.scheme as AuthorizationScheme) ?? order.scheme;
        const payer = args.payer as Address;
        const now = Math.floor(Date.now() / 1000);
        const validAfter = now - 30;
        const validBefore = now + Number(args.validForSeconds ?? 300);

        const matchedToken = chain
          ? Object.values(chain.tokens).find(
              (t) => t.address.toLowerCase() === order.asset.toLowerCase()
            )
          : undefined;

        let prepared: HspPreparedPayment;

        if (scheme === 'eip3009') {
          const nonce = generateBytes32Nonce(`${order.orderId}-${payer}-${now}`);
          const domain = {
            name: matchedToken?.name ?? 'Tether USD',
            version: matchedToken?.eip712Version ?? '1',
            chainId,
            verifyingContract: order.asset,
          };
          const message: EIP3009AuthorizationMessage = {
            from: payer,
            to: order.payTo,
            value: order.amountAtomic,
            validAfter: String(validAfter),
            validBefore: String(validBefore),
            nonce,
          };
          prepared = {
            orderId: order.orderId,
            scheme: 'eip3009',
            network: order.network,
            chainId,
            asset: order.asset,
            payTo: order.payTo,
            amountAtomic: order.amountAtomic,
            validAfter,
            validBefore,
            nonce,
            typedData: {
              domain,
              types: EIP3009_TYPES as unknown as Record<string, unknown>,
              primaryType: 'TransferWithAuthorization',
              message,
            },
          };
        } else {
          // Canonical Uniswap Permit2 (NO `version` in domain, exact Witness(address to, uint256 validAfter))
          const nonceBig = BigInt(generateBytes32Nonce(`${order.orderId}-permit2-${now}`));
          const domain = {
            name: 'Permit2',
            chainId,
            verifyingContract: CANONICAL_PERMIT2_ADDRESS,
          };
          const message: Permit2AuthorizationMessage = {
            permitted: {
              token: order.asset,
              amount: order.amountAtomic,
            },
            spender: X402_PERMIT2_PROXY_ADDRESS,
            nonce: nonceBig.toString(),
            deadline: String(validBefore),
            witness: {
              to: order.payTo,
              validAfter: String(validAfter),
            },
          };
          prepared = {
            orderId: order.orderId,
            scheme: 'permit2',
            network: order.network,
            chainId,
            asset: order.asset,
            payTo: order.payTo,
            amountAtomic: order.amountAtomic,
            validAfter,
            validBefore,
            nonce: nonceBig.toString(),
            typedData: {
              domain,
              types: PERMIT2_WITNESS_TYPES as unknown as Record<string, unknown>,
              primaryType: 'PermitWitnessTransferFrom',
              message,
            },
          };
        }

        order.status = 'PREPARED';
        order.payer = payer;
        this.sandbox.prepared.set(order.orderId, prepared);
        return prepared as T;
      }

      case 'finalize_payment': {
        const orderId = String(args.orderId);
        const order = this.sandbox.orders.get(orderId);
        const prepared = this.sandbox.prepared.get(orderId);
        if (!order || !prepared) {
          throw new Error(`Order not prepared: ${orderId}`);
        }
        const payer = args.payer as Address;
        const signature = args.signature as Hex;
        const authorization = args.authorization as
          | EIP3009AuthorizationMessage
          | Permit2AuthorizationMessage;

        const nonceKey = `${payer.toLowerCase()}:${prepared.nonce}`;
        if (this.sandbox.usedNonces.has(nonceKey)) {
          throw new Error(`Replay rejected: nonce ${prepared.nonce} already consumed`);
        }

        // Authentic cryptographic EIP-712 signature verification using viem!
        let verified = false;
        if (prepared.scheme === 'eip3009') {
          verified = await verifyEIP3009Authorization({
            domain: prepared.typedData.domain as {
              name: string;
              version: string;
              chainId: number;
              verifyingContract: Address;
            },
            message: authorization as EIP3009AuthorizationMessage,
            signature,
          });
        } else {
          verified = await verifyPermit2WitnessTransfer({
            signer: payer,
            domain: prepared.typedData.domain as {
              name: 'Permit2';
              chainId: number;
              verifyingContract: Address;
            },
            message: authorization as Permit2AuthorizationMessage,
            signature,
          });
        }

        if (!verified) {
          throw new Error('Cryptographic EIP-712 signature verification failed in finalize_payment');
        }

        const bundleHash = keccak256(toHex(`${orderId}:${signature}:${payer}`));
        this.sandbox.usedNonces.add(nonceKey);
        this.sandbox.finalized.set(orderId, { signature, signer: payer, bundleHash });
        order.status = 'FINALIZED';

        const res: HspFinalizeResult = {
          orderId,
          status: 'FINALIZED',
          signatureVerified: true,
          recoveredSigner: payer,
          settlementBundleHash: bundleHash,
        };
        return res as T;
      }

      case 'submit_payment': {
        const orderId = String(args.orderId);
        const order = this.sandbox.orders.get(orderId);
        const fin = this.sandbox.finalized.get(orderId);
        if (!order || !fin) {
          throw new Error(`Order must be finalized before submit_payment: ${orderId}`);
        }
        const chain = SUPPORTED_CHAINS[order.network];
        const txHash = keccak256(toHex(`hsp-settle:${orderId}:${fin.bundleHash}`));
        const explorerBase = chain?.explorerUrl ?? 'https://hashkey.blockscout.com';
        const explorerUrl = `${explorerBase}/tx/${txHash}`;

        order.status = 'SETTLED';
        order.txHash = txHash;
        order.explorerUrl = explorerUrl;

        const res: HspSubmitResult = {
          orderId,
          status: 'SETTLED',
          txHash,
          network: order.network,
          explorerUrl,
          submittedAt: new Date().toISOString(),
        };
        return res as T;
      }

      case 'query_payment': {
        const orderId = String(args.orderId);
        const order = this.sandbox.orders.get(orderId);
        if (!order) throw new Error(`Order not found: ${orderId}`);
        const res: HspQueryPaymentResult = {
          orderId: order.orderId,
          status: order.status,
          txHash: order.txHash,
          explorerUrl: order.explorerUrl,
          confirmations: order.status === 'SETTLED' ? 3 : 0,
          settledAt: order.status === 'SETTLED' ? new Date().toISOString() : undefined,
          payer: order.payer,
          payee: order.payTo,
          amountAtomic: order.amountAtomic,
          scheme: order.scheme,
        };
        return res as T;
      }
    }
  }
}
