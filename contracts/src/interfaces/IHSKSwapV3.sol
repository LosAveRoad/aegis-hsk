// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IHSKSwapV3 & SafeERC20Lite
/// @notice Minimal, gas-efficient interfaces for HSKSwap V3 (Uniswap V3 SwapRouter02 & QuoterV2)
///         on HashKey Chain (`eip155:177`) plus USDT-safe ERC-20 transfer/approval helpers.
interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function decimals() external view returns (uint8);
}

/// @notice Uniswap V3 SwapRouter02 interface deployed on HashKey Chain Mainnet at:
///         `0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3`
/// @dev CRITICAL: SwapRouter02's `ExactInputSingleParams` intentionally omits `deadline`.
///      Callers MUST wrap `exactInputSingle` calldata inside `multicall(uint256 deadline, bytes[] data)`.
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut);

    function multicall(uint256 deadline, bytes[] calldata data)
        external
        payable
        returns (bytes[] memory results);
}

/// @notice HSKSwap V3 QuoterV2 interface deployed on HashKey Chain Mainnet at:
///         `0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD`
interface IQuoterV2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams memory params)
        external
        returns (
            uint256 amountOut,
            uint160 sqrtPriceX96After,
            uint32 initializedTicksCrossed,
            uint256 gasEstimate
        );
}

/// @notice HSKSwap V3 Factory interface deployed on HashKey Chain Mainnet at:
///         `0x972cA9D1662F5e029cD18327D29026532E84c742`
interface IHSKSwapV3Factory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool);
}

/// @notice Safe ERC-20 helper handling non-standard tokens (such as USDT) that either return no bool
///         or require resetting allowance to zero prior to setting a new non-zero allowance.
library SafeERC20Lite {
    error ERC20TransferFailed(address token);
    error ERC20ApproveFailed(address token);

    function safeTransfer(address token, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, amount)
        );
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert ERC20TransferFailed(token);
        }
    }

    function safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transferFrom.selector, from, to, amount)
        );
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert ERC20TransferFailed(token);
        }
    }

    function forceApprove(address token, address spender, uint256 amount) internal {
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, amount)
        );
        if (ok && (data.length == 0 || abi.decode(data, (bool)))) {
            return;
        }
        // Fallback for USDT-style tokens requiring zero reset before non-zero approve
        (bool resetOk, bytes memory resetData) = token.call(
            abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, 0)
        );
        if (!resetOk || (resetData.length != 0 && !abi.decode(resetData, (bool)))) {
            revert ERC20ApproveFailed(token);
        }
        (ok, data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.approve.selector, spender, amount)
        );
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            revert ERC20ApproveFailed(token);
        }
    }
}
