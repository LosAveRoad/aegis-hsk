import type { Address } from 'viem';

export const CANONICAL_PERMIT2_ADDRESS =
  '0x000000000022D473030F116dDEE9F6B43aC78BA3' as const satisfies Address;

export const X402_PERMIT2_PROXY_ADDRESS =
  '0x402085c248EeA27D92E8b30b2C58ed07f9E20001' as const satisfies Address;

export const HSP_QA_MCP_ENDPOINT = 'https://mcp-qa.hashkeymerchant.com/';

export interface TokenConfig {
  symbol: 'WHSK' | 'USDT' | 'USDC.e' | 'USDC';
  name: string;
  eip712Version: string;
  address: Address;
  decimals: number;
  referencePriceUsd: number;
}

export interface ChainConfig {
  chainId: number;
  caip2: `eip155:${number}`;
  name: string;
  rpcUrl: string;
  explorerUrl: string;
  hskSwapV3?: {
    factory: Address;
    swapRouter02: Address;
    quoterV2: Address;
    whskUsdt3000Pool: Address;
    whskUsdce3000Pool: Address;
  };
  tokens: Record<string, TokenConfig>;
}

export const HASHKEY_MAINNET: ChainConfig = {
  chainId: 177,
  caip2: 'eip155:177',
  name: 'HashKey Chain Mainnet',
  rpcUrl: 'https://mainnet.hsk.xyz',
  explorerUrl: 'https://hashkey.blockscout.com',
  hskSwapV3: {
    factory: '0x972cA9D1662F5e029cD18327D29026532E84c742',
    swapRouter02: '0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3',
    quoterV2: '0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD',
    whskUsdt3000Pool: '0x4ff515761864e7838B0AdB8b5b2B8B7A068905dC',
    whskUsdce3000Pool: '0xB580D654cE892181937Aac80EA165950CB7D0E02',
  },
  tokens: {
    WHSK: {
      symbol: 'WHSK',
      name: 'Wrapped HSK',
      eip712Version: '1',
      address: '0xB210D2120d57b758EE163cFfb43e73728c471Cf1',
      decimals: 18,
      referencePriceUsd: 0.0795,
    },
    USDT: {
      symbol: 'USDT',
      name: 'Tether USD',
      eip712Version: '1',
      address: '0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029',
      decimals: 6,
      referencePriceUsd: 1.0,
    },
    'USDC.e': {
      symbol: 'USDC.e',
      name: 'Bridged USDC',
      eip712Version: '2',
      address: '0x054ed45810DbBAb8B27668922D110669c9D88D0a',
      decimals: 6,
      referencePriceUsd: 1.0,
    },
  },
};

export const HASHKEY_TESTNET: ChainConfig = {
  chainId: 133,
  caip2: 'eip155:133',
  name: 'HashKey Chain Testnet',
  rpcUrl: 'https://testnet.hsk.xyz',
  explorerUrl: 'https://testnet-explorer.hsk.xyz',
  tokens: {
    USDT: {
      symbol: 'USDT',
      name: 'Tether USD',
      eip712Version: '1',
      address: '0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029',
      decimals: 6,
      referencePriceUsd: 1.0,
    },
  },
};

export const ETHEREUM_SEPOLIA: ChainConfig = {
  chainId: 11155111,
  caip2: 'eip155:11155111',
  name: 'Ethereum Sepolia',
  rpcUrl: 'https://ethereum-sepolia-rpc.publicnode.com',
  explorerUrl: 'https://sepolia.etherscan.io',
  tokens: {
    USDC: {
      symbol: 'USDC',
      name: 'USDC',
      eip712Version: '2',
      address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
      decimals: 6,
      referencePriceUsd: 1.0,
    },
  },
};

export const SUPPORTED_CHAINS: Record<`eip155:${number}`, ChainConfig> = {
  'eip155:177': HASHKEY_MAINNET,
  'eip155:133': HASHKEY_TESTNET,
  'eip155:11155111': ETHEREUM_SEPOLIA,
};

export const ALLOWED_V3_FEE_TIERS = [100, 500, 3000, 10000] as const;
export type HskV3FeeTier = (typeof ALLOWED_V3_FEE_TIERS)[number];
