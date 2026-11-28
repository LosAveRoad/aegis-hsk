import {
  type Address,
  type Hex,
  getAddress,
  hashTypedData,
  keccak256,
  toHex,
  verifyTypedData,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CANONICAL_PERMIT2_ADDRESS } from '../config/chains.js';
import type {
  EIP3009AuthorizationMessage,
  Permit2AuthorizationMessage,
} from './protocol.js';

// =============================================================================
// 1. EIP-3009: TransferWithAuthorization
// =============================================================================

export const EIP3009_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

export interface EIP3009Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

export interface SignedEIP3009Result {
  domain: EIP3009Domain;
  message: EIP3009AuthorizationMessage;
  digest: Hex;
  signature: Hex;
  signer: Address;
}

export async function signEIP3009Authorization(params: {
  privateKey: Hex;
  domain: EIP3009Domain;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}): Promise<SignedEIP3009Result> {
  const account = privateKeyToAccount(params.privateKey);
  const messageStruct = {
    from: getAddress(account.address),
    to: getAddress(params.to),
    value: params.value,
    validAfter: params.validAfter,
    validBefore: params.validBefore,
    nonce: params.nonce,
  };

  const typedData = {
    domain: {
      name: params.domain.name,
      version: params.domain.version,
      chainId: params.domain.chainId,
      verifyingContract: getAddress(params.domain.verifyingContract),
    },
    types: EIP3009_TYPES,
    primaryType: 'TransferWithAuthorization' as const,
    message: messageStruct,
  };

  const digest = hashTypedData(typedData);
  const signature = await account.signTypedData(typedData);

  return {
    domain: typedData.domain,
    message: {
      from: messageStruct.from,
      to: messageStruct.to,
      value: messageStruct.value.toString(),
      validAfter: messageStruct.validAfter.toString(),
      validBefore: messageStruct.validBefore.toString(),
      nonce: messageStruct.nonce,
    },
    digest,
    signature,
    signer: messageStruct.from,
  };
}

export async function verifyEIP3009Authorization(params: {
  domain: EIP3009Domain;
  message: EIP3009AuthorizationMessage;
  signature: Hex;
}): Promise<boolean> {
  return verifyTypedData({
    address: getAddress(params.message.from),
    domain: {
      name: params.domain.name,
      version: params.domain.version,
      chainId: params.domain.chainId,
      verifyingContract: getAddress(params.domain.verifyingContract),
    },
    types: EIP3009_TYPES,
    primaryType: 'TransferWithAuthorization',
    message: {
      from: getAddress(params.message.from),
      to: getAddress(params.message.to),
      value: BigInt(params.message.value),
      validAfter: BigInt(params.message.validAfter),
      validBefore: BigInt(params.message.validBefore),
      nonce: params.message.nonce,
    },
    signature: params.signature,
  });
}

// =============================================================================
// 2. Uniswap Permit2: PermitWitnessTransferFrom (x402 v2 exact canonical schema)
//    CRITICAL:
//    - Domain MUST omit `version`: { name: 'Permit2', chainId, verifyingContract }
//    - Exact struct field order: Witness(address to, uint256 validAfter)
// =============================================================================

export const PERMIT2_WITNESS_TYPES = {
  PermitWitnessTransferFrom: [
    { name: 'permitted', type: 'TokenPermissions' },
    { name: 'spender', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'witness', type: 'Witness' },
  ],
  TokenPermissions: [
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
  ],
  Witness: [
    { name: 'to', type: 'address' },
    { name: 'validAfter', type: 'uint256' },
  ],
} as const;

export interface Permit2Domain {
  name: 'Permit2';
  chainId: number;
  verifyingContract: Address;
  // NOTE: Intentionally NO `version` field per canonical Uniswap Permit2 EIP-712 domain!
}

export interface SignedPermit2Result {
  domain: Permit2Domain;
  message: Permit2AuthorizationMessage;
  digest: Hex;
  signature: Hex;
  signer: Address;
}

export async function signPermit2WitnessTransfer(params: {
  privateKey: Hex;
  chainId: number;
  verifyingContract?: Address;
  token: Address;
  amount: bigint;
  spender: Address;
  nonce: bigint;
  deadline: bigint;
  witnessTo: Address;
  witnessValidAfter: bigint;
}): Promise<SignedPermit2Result> {
  const account = privateKeyToAccount(params.privateKey);
  const domain: Permit2Domain = {
    name: 'Permit2',
    chainId: params.chainId,
    verifyingContract: getAddress(params.verifyingContract ?? CANONICAL_PERMIT2_ADDRESS),
  };

  const messageStruct = {
    permitted: {
      token: getAddress(params.token),
      amount: params.amount,
    },
    spender: getAddress(params.spender),
    nonce: params.nonce,
    deadline: params.deadline,
    witness: {
      to: getAddress(params.witnessTo),
      validAfter: params.witnessValidAfter,
    },
  };

  const typedData = {
    domain,
    types: PERMIT2_WITNESS_TYPES,
    primaryType: 'PermitWitnessTransferFrom' as const,
    message: messageStruct,
  };

  const digest = hashTypedData(typedData);
  const signature = await account.signTypedData(typedData);

  return {
    domain,
    message: {
      permitted: {
        token: messageStruct.permitted.token,
        amount: messageStruct.permitted.amount.toString(),
      },
      spender: messageStruct.spender,
      nonce: messageStruct.nonce.toString(),
      deadline: messageStruct.deadline.toString(),
      witness: {
        to: messageStruct.witness.to,
        validAfter: messageStruct.witness.validAfter.toString(),
      },
    },
    digest,
    signature,
    signer: getAddress(account.address),
  };
}

export async function verifyPermit2WitnessTransfer(params: {
  signer: Address;
  domain: Permit2Domain;
  message: Permit2AuthorizationMessage;
  signature: Hex;
}): Promise<boolean> {
  return verifyTypedData({
    address: getAddress(params.signer),
    domain: {
      name: 'Permit2',
      chainId: params.domain.chainId,
      verifyingContract: getAddress(params.domain.verifyingContract),
    },
    types: PERMIT2_WITNESS_TYPES,
    primaryType: 'PermitWitnessTransferFrom',
    message: {
      permitted: {
        token: getAddress(params.message.permitted.token),
        amount: BigInt(params.message.permitted.amount),
      },
      spender: getAddress(params.message.spender),
      nonce: BigInt(params.message.nonce),
      deadline: BigInt(params.message.deadline),
      witness: {
        to: getAddress(params.message.witness.to),
        validAfter: BigInt(params.message.witness.validAfter),
      },
    },
    signature: params.signature,
  });
}

// =============================================================================
// 3. AegisSettlementLedger On-Chain EIP-712 PaymentMandate
//    Matches contracts/src/AegisSettlementLedger.sol byte-for-byte
// =============================================================================

export const AEGIS_MANDATE_TYPES = {
  PaymentMandate: [
    { name: 'orderId', type: 'bytes32' },
    { name: 'buyer', type: 'address' },
    { name: 'seller', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'paymentHash', type: 'bytes32' },
    { name: 'scheme', type: 'uint8' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const;

export interface AegisPaymentMandate {
  orderId: Hex;
  buyer: Address;
  seller: Address;
  token: Address;
  amount: bigint;
  paymentHash: Hex;
  scheme: 0 | 1; // 0 = EIP-3009, 1 = Permit2
  validAfter: bigint;
  validBefore: bigint;
  nonce: bigint;
}

export async function signAegisPaymentMandate(params: {
  privateKey: Hex;
  chainId: number;
  ledgerAddress: Address;
  mandate: Omit<AegisPaymentMandate, 'buyer'>;
}): Promise<{ mandate: AegisPaymentMandate; digest: Hex; signature: Hex }> {
  const account = privateKeyToAccount(params.privateKey);
  const fullMandate: AegisPaymentMandate = {
    ...params.mandate,
    buyer: getAddress(account.address),
    seller: getAddress(params.mandate.seller),
    token: getAddress(params.mandate.token),
  };

  const typedData = {
    domain: {
      name: 'AegisSettlementLedger',
      version: '1',
      chainId: params.chainId,
      verifyingContract: getAddress(params.ledgerAddress),
    },
    types: AEGIS_MANDATE_TYPES,
    primaryType: 'PaymentMandate' as const,
    message: fullMandate,
  };

  const digest = hashTypedData(typedData);
  const signature = await account.signTypedData(typedData);

  return { mandate: fullMandate, digest, signature };
}

export async function verifyAegisPaymentMandate(params: {
  chainId: number;
  ledgerAddress: Address;
  mandate: AegisPaymentMandate;
  signature: Hex;
}): Promise<boolean> {
  return verifyTypedData({
    address: getAddress(params.mandate.buyer),
    domain: {
      name: 'AegisSettlementLedger',
      version: '1',
      chainId: params.chainId,
      verifyingContract: getAddress(params.ledgerAddress),
    },
    types: AEGIS_MANDATE_TYPES,
    primaryType: 'PaymentMandate',
    message: params.mandate,
    signature: params.signature,
  });
}

export function generateBytes32Nonce(seed?: string): Hex {
  const entropy = seed ?? `${Date.now()}-${Math.random()}-${Math.random()}`;
  return keccak256(toHex(entropy));
}
