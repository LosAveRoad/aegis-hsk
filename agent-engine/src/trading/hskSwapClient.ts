import {
  type Address,
  type Hex,
  createPublicClient,
  encodeFunctionData,
  formatUnits,
  http,
  parseAbi,
} from 'viem';
import { HASHKEY_MAINNET, type HskV3FeeTier } from '../config/chains.js';

export const QUOTER_V2_ABI = parseAbi([
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
]);

export const FACTORY_V3_ABI = parseAbi([
  'function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool)',
]);

export const SWAP_ROUTER02_ABI = parseAbi([
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) external payable returns (uint256 amountOut)',
  'function multicall(uint256 deadline, bytes[] data) external payable returns (bytes[] results)',
]);

export const AEGIS_VAULT_ABI = parseAbi([
  'function executeGuardedSwap((address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 amountOutMinimum, uint256 referenceAmountOut, uint256 deadline, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut)',
  'function updateRiskPolicy(uint256 _minCooldownSeconds, uint16 _maxSlippageBps, uint16 _maxDrawdownBps) external',
  'function emergencyTrip(string reason) external',
]);

export interface SwapQuoteResult {
  source: 'live-hsk-mainnet-rpc' | 'deterministic-fallback';
  chainId: 177;
  blockNumber: string;
  poolAddress: Address;
  tokenIn: Address;
  tokenOut: Address;
  symbolIn: string;
  symbolOut: string;
  fee: HskV3FeeTier;
  amountInAtomic: string;
  amountOutAtomic: string;
  amountInFormatted: string;
  amountOutFormatted: string;
  effectiveRate: number;
  estimatedPriceImpactBps: number;
  gasEstimate: string;
  rpcLatencyMs: number;
}

export interface SwapCalldataBundle {
  innerExactInputSingleCalldata: Hex;
  routerMulticallCalldata: Hex;
  vaultExecuteGuardedSwapCalldata: Hex;
  amountOutMinimumAtomic: string;
  deadline: number;
}

/**
 * Live read-only HSKSwap V3 QuoterV2 & Factory client for HashKey Chain Mainnet (`eip155:177`)
 * with deterministic fallback when offline or RPC unreachable.
 */
export class HskSwapV3Client {
  private readonly rpcUrl: string;
  private readonly client;

  constructor(rpcUrl = HASHKEY_MAINNET.rpcUrl) {
    this.rpcUrl = rpcUrl;
    this.client = createPublicClient({
      transport: http(this.rpcUrl, { timeout: 6000 }),
    });
  }

  async quoteExactInputSingle(params: {
    symbolIn: 'WHSK' | 'USDT' | 'USDC.e';
    symbolOut: 'WHSK' | 'USDT' | 'USDC.e';
    amountInAtomic: bigint;
    fee?: HskV3FeeTier;
    offlineFallbackOnly?: boolean;
  }): Promise<SwapQuoteResult> {
    const tokenInCfg = HASHKEY_MAINNET.tokens[params.symbolIn];
    const tokenOutCfg = HASHKEY_MAINNET.tokens[params.symbolOut];
    const fee = params.fee ?? 3000;
    const hskSwap = HASHKEY_MAINNET.hskSwapV3!;
    const started = performance.now();

    if (!params.offlineFallbackOnly) {
      try {
        const [blockNumber, poolAddress, quoteSim] = await Promise.all([
          this.client.getBlockNumber(),
          this.client.readContract({
            address: hskSwap.factory,
            abi: FACTORY_V3_ABI,
            functionName: 'getPool',
            args: [tokenInCfg.address, tokenOutCfg.address, fee],
          }),
          this.client.simulateContract({
            address: hskSwap.quoterV2,
            abi: QUOTER_V2_ABI,
            functionName: 'quoteExactInputSingle',
            args: [
              {
                tokenIn: tokenInCfg.address,
                tokenOut: tokenOutCfg.address,
                amountIn: params.amountInAtomic,
                fee,
                sqrtPriceLimitX96: 0n,
              },
            ],
          }),
        ]);

        const [amountOut, , , gasEstimate] = quoteSim.result;
        const amountInNum = Number(formatUnits(params.amountInAtomic, tokenInCfg.decimals));
        const amountOutNum = Number(formatUnits(amountOut, tokenOutCfg.decimals));
        const effectiveRate = amountInNum > 0 ? amountOutNum / amountInNum : 0;

        // Estimate price impact relative to reference mid-price
        const expectedUsdIn = amountInNum * tokenInCfg.referencePriceUsd;
        const actualUsdOut = amountOutNum * tokenOutCfg.referencePriceUsd;
        const impactBps =
          expectedUsdIn > 0 && actualUsdOut < expectedUsdIn
            ? Math.round(((expectedUsdIn - actualUsdOut) / expectedUsdIn) * 10_000)
            : 30;

        return {
          source: 'live-hsk-mainnet-rpc',
          chainId: 177,
          blockNumber: blockNumber.toString(),
          poolAddress,
          tokenIn: tokenInCfg.address,
          tokenOut: tokenOutCfg.address,
          symbolIn: params.symbolIn,
          symbolOut: params.symbolOut,
          fee,
          amountInAtomic: params.amountInAtomic.toString(),
          amountOutAtomic: amountOut.toString(),
          amountInFormatted: amountInNum.toFixed(tokenInCfg.decimals === 18 ? 4 : 2),
          amountOutFormatted: amountOutNum.toFixed(tokenOutCfg.decimals === 18 ? 4 : 6),
          effectiveRate,
          estimatedPriceImpactBps: impactBps,
          gasEstimate: gasEstimate.toString(),
          rpcLatencyMs: Math.max(1, Math.round(performance.now() - started)),
        };
      } catch {
        // Fall through cleanly to calibrated mainnet snapshot fallback
      }
    }

    // Calibrated fallback matching live HashKey Mainnet 177 pool observations
    const amountInNum = Number(formatUnits(params.amountInAtomic, tokenInCfg.decimals));
    let outNum = 0;
    let impactBps = 35;
    let poolAddress = hskSwap.whskUsdt3000Pool;

    if (params.symbolIn === 'USDT' && params.symbolOut === 'WHSK') {
      outNum = amountInNum * 12.5056;
    } else if (params.symbolIn === 'WHSK' && params.symbolOut === 'USDT') {
      outNum = amountInNum * 0.07946;
    } else if (params.symbolIn === 'WHSK' && params.symbolOut === 'USDC.e') {
      // Reflects actual observed thin-pool depth on WHSK/USDC.e (demonstrates slippage risk!)
      poolAddress = hskSwap.whskUsdce3000Pool;
      outNum = amountInNum * 0.00076;
      impactBps = 9900;
    } else {
      outNum = (amountInNum * tokenInCfg.referencePriceUsd) / tokenOutCfg.referencePriceUsd * 0.997;
    }

    const scaleOut = 10 ** tokenOutCfg.decimals;
    const amountOutAtomic = BigInt(Math.max(1, Math.floor(outNum * scaleOut)));

    return {
      source: 'deterministic-fallback',
      chainId: 177,
      blockNumber: '30768912',
      poolAddress,
      tokenIn: tokenInCfg.address,
      tokenOut: tokenOutCfg.address,
      symbolIn: params.symbolIn,
      symbolOut: params.symbolOut,
      fee,
      amountInAtomic: params.amountInAtomic.toString(),
      amountOutAtomic: amountOutAtomic.toString(),
      amountInFormatted: amountInNum.toFixed(tokenInCfg.decimals === 18 ? 4 : 2),
      amountOutFormatted: outNum.toFixed(tokenOutCfg.decimals === 18 ? 4 : 6),
      effectiveRate: amountInNum > 0 ? outNum / amountInNum : 0,
      estimatedPriceImpactBps: impactBps,
      gasEstimate: '74200',
      rpcLatencyMs: Math.max(1, Math.round(performance.now() - started)),
    };
  }
}

/**
 * Builds exact ABI-encoded calldata for BOTH:
 *  1. HSKSwap V3 `SwapRouter02.multicall(uint256 deadline, bytes[] [exactInputSingle(...)])`
 *     (since SwapRouter02 has NO deadline field inside ExactInputSingleParams!)
 *  2. `AegisTradingVault.executeGuardedSwap(...)`
 */
export function buildGuardedSwapCalldata(params: {
  vaultAddress: Address;
  tokenIn: Address;
  tokenOut: Address;
  fee: HskV3FeeTier;
  amountInAtomic: bigint;
  quotedAmountOutAtomic: bigint;
  maxSlippageBps: number;
  deadline: number;
}): SwapCalldataBundle {
  const amountOutMinimum =
    (params.quotedAmountOutAtomic * BigInt(10_000 - params.maxSlippageBps)) / 10_000n;

  const innerExactInputSingleCalldata = encodeFunctionData({
    abi: SWAP_ROUTER02_ABI,
    functionName: 'exactInputSingle',
    args: [
      {
        tokenIn: params.tokenIn,
        tokenOut: params.tokenOut,
        fee: params.fee,
        recipient: params.vaultAddress,
        amountIn: params.amountInAtomic,
        amountOutMinimum,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });

  const routerMulticallCalldata = encodeFunctionData({
    abi: SWAP_ROUTER02_ABI,
    functionName: 'multicall',
    args: [BigInt(params.deadline), [innerExactInputSingleCalldata]],
  });

  const vaultExecuteGuardedSwapCalldata = encodeFunctionData({
    abi: AEGIS_VAULT_ABI,
    functionName: 'executeGuardedSwap',
    args: [
      {
        tokenIn: params.tokenIn,
        tokenOut: params.tokenOut,
        fee: params.fee,
        amountIn: params.amountInAtomic,
        amountOutMinimum,
        referenceAmountOut: params.quotedAmountOutAtomic,
        deadline: BigInt(params.deadline),
        sqrtPriceLimitX96: 0n,
      },
    ],
  });

  return {
    innerExactInputSingleCalldata,
    routerMulticallCalldata,
    vaultExecuteGuardedSwapCalldata,
    amountOutMinimumAtomic: amountOutMinimum.toString(),
    deadline: params.deadline,
  };
}
