import type { Address, Hex } from 'viem';

export const X402_VERSION = 2 as const;

export const X402_HEADERS = {
  PAYMENT_REQUIRED: 'PAYMENT-REQUIRED',
  PAYMENT_SIGNATURE: 'PAYMENT-SIGNATURE',
  PAYMENT_RESPONSE: 'PAYMENT-RESPONSE',
} as const;

export type AuthorizationScheme = 'eip3009' | 'permit2';

export interface X402PaymentRequirements {
  scheme: 'exact';
  network: `eip155:${number}`;
  amount: string; // Strict atomic integer units string (e.g., "2500000" for 2.50 USDT)
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: {
    name: string;
    version: string;
    assetTransferMethod: AuthorizationScheme;
    hspOrderId?: string;
    resourceDescription?: string;
  };
}

export interface X402PaymentRequiredPayload {
  x402Version: 2;
  error?: string;
  resource: {
    url: string;
    description: string;
    mimeType: string;
  };
  accepts: X402PaymentRequirements[];
}

export interface EIP3009AuthorizationMessage {
  from: Address;
  to: Address;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: Hex; // bytes32
}

export interface Permit2AuthorizationMessage {
  permitted: {
    token: Address;
    amount: string;
  };
  spender: Address;
  nonce: string;
  deadline: string;
  witness: {
    to: Address;
    validAfter: string;
  };
}

export interface X402PaymentSignaturePayload {
  x402Version: 2;
  resource: {
    url: string;
    description?: string;
    mimeType?: string;
  };
  accepted: X402PaymentRequirements;
  payload: {
    signature: Hex;
    scheme: AuthorizationScheme;
    authorization: EIP3009AuthorizationMessage | Permit2AuthorizationMessage;
    signer: Address;
    hspOrderId?: string;
  };
}

export interface X402PaymentResponsePayload {
  x402Version: 2;
  success: boolean;
  transaction: Hex;
  network: `eip155:${number}`;
  payer: Address;
  payee: Address;
  amount: string;
  asset: Address;
  scheme: AuthorizationScheme;
  hspOrderId: string;
  explorerUrl: string;
  settledAt: string;
  errorReason?: string;
}

const ATOMIC_UINT_REGEX = /^[0-9]+$/;
const CAIP2_EVM_REGEX = /^eip155:[0-9]+$/;

export function encodeX402Header<T>(payload: T): string {
  const json = JSON.stringify(payload);
  return Buffer.from(json, 'utf8').toString('base64');
}

export function decodeX402Header<T>(encodedHeader: string): T {
  if (!encodedHeader || typeof encodedHeader !== 'string') {
    throw new Error('x402 header is empty or not a string');
  }
  const trimmed = encodedHeader.trim();
  const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new Error('x402 header is not valid Base64-encoded UTF-8 JSON');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('x402 header decoded payload must be a JSON object');
  }
  return parsed as T;
}

export function isValidAtomicAmount(value: string): boolean {
  return ATOMIC_UINT_REGEX.test(value) && BigInt(value) > 0n;
}

export function parseChainIdFromCaip2(network: string): number {
  if (!CAIP2_EVM_REGEX.test(network)) {
    throw new Error(`Invalid CAIP-2 EVM network identifier: ${network}`);
  }
  return Number(network.split(':')[1]);
}

export function validatePaymentRequired(payload: X402PaymentRequiredPayload): void {
  if (payload.x402Version !== 2) {
    throw new Error(`Unsupported x402Version: ${String(payload.x402Version)}`);
  }
  if (!Array.isArray(payload.accepts) || payload.accepts.length === 0) {
    throw new Error('PAYMENT-REQUIRED payload must contain at least one payment option in accepts[]');
  }
  for (const option of payload.accepts) {
    if (option.scheme !== 'exact') {
      throw new Error(`Unsupported x402 payment scheme: ${option.scheme}`);
    }
    parseChainIdFromCaip2(option.network);
    if (!isValidAtomicAmount(option.amount)) {
      throw new Error(`Invalid atomic unit amount in PAYMENT-REQUIRED: ${option.amount}`);
    }
  }
}
