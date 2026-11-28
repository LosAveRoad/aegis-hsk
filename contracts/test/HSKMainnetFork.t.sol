// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {AegisTradingVault} from "../src/AegisTradingVault.sol";
import {IQuoterV2, IHSKSwapV3Factory, IERC20Minimal} from "../src/interfaces/IHSKSwapV3.sol";

/// @title HSKMainnetForkTest
/// @notice Live HashKey Chain Mainnet (`eip155:177`) integration test verifying real HSKSwap V3
///         `Factory`, `QuoterV2`, and `SwapRouter02.multicall(deadline, [exactInputSingle])`
///         end-to-end execution through `AegisTradingVault`.
/// @dev Run explicitly against live mainnet RPC:
///      `forge test --match-contract HSKMainnetForkTest --fork-url https://mainnet.hsk.xyz -vv`
contract HSKMainnetForkTest is Test {
    address internal constant FACTORY = 0x972cA9D1662F5e029cD18327D29026532E84c742;
    address internal constant SWAP_ROUTER02 = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    address internal constant QUOTER_V2 = 0x603f70466fDdbE3F238220B9a74FFF419a2BbFDD;
    address internal constant WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address internal constant USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address internal constant USDCE = 0x054ed45810DbBAb8B27668922D110669c9D88D0a;

    function test_MainnetFork_LiveQuoterV2AndVaultSwap() public {
        // Gracefully skip when running local unit test suite without `--fork-url`
        if (block.chainid != 177) {
            return;
        }

        // 1. Verify canonical HSKSwap V3 WHSK/USDT 0.3% pool exists on HashKey Mainnet (177)
        address pool = IHSKSwapV3Factory(FACTORY).getPool(WHSK, USDT, 3000);
        assertTrue(pool != address(0), "WHSK/USDT 3000 pool must exist on HSK mainnet");
        console2.log("Live HSKSwap V3 WHSK/USDT 3000 Pool:", pool);

        // 2. Call real QuoterV2 on HashKey Chain Mainnet for 10 USDT -> WHSK
        uint256 amountInUsdt = 10e6;
        (uint256 quotedWhsk, , , uint256 gasEst) = IQuoterV2(QUOTER_V2).quoteExactInputSingle(
            IQuoterV2.QuoteExactInputSingleParams({
                tokenIn: USDT,
                tokenOut: WHSK,
                amountIn: amountInUsdt,
                fee: 3000,
                sqrtPriceLimitX96: 0
            })
        );
        assertGt(quotedWhsk, 0, "QuoterV2 must return non-zero WHSK output");
        console2.log("Live QuoterV2 (10 USDT -> WHSK wei):", quotedWhsk);
        console2.log("Estimated swap gas:", gasEst);

        // 3. Deploy AegisTradingVault pointing at REAL SwapRouter02 on forked HashKey Mainnet
        address owner = makeAddr("forkOwner");
        address agent = makeAddr("forkAgent");
        AegisTradingVault vault = new AegisTradingVault(owner, agent, SWAP_ROUTER02, 60, 50, 300);

        vm.startPrank(owner);
        vault.configureToken(USDT, true, 6, 150e6, 1_000e6, 1_000_000);
        vault.configureToken(WHSK, true, 18, 2_000e18, 15_000e18, 80_000);
        vault.configureToken(USDCE, true, 6, 150e6, 1_000e6, 1_000_000);
        vm.stopPrank();

        // Fund vault directly via Forge `deal` on forked mainnet USDT storage
        deal(USDT, address(vault), 100e6);
        assertEq(IERC20Minimal(USDT).balanceOf(address(vault)), 100e6);

        // 4. Execute REAL HSKSwap V3 SwapRouter02.multicall(deadline, [exactInputSingle])!
        uint256 minOut = (quotedWhsk * 9950) / 10_000;
        vm.prank(agent);
        uint256 receivedWhsk = vault.executeGuardedSwap(
            AegisTradingVault.GuardedSwapParams({
                tokenIn: USDT,
                tokenOut: WHSK,
                fee: 3000,
                amountIn: amountInUsdt,
                amountOutMinimum: minOut,
                referenceAmountOut: quotedWhsk,
                deadline: block.timestamp + 300,
                sqrtPriceLimitX96: 0
            })
        );

        assertGe(receivedWhsk, minOut, "Received WHSK must honor slippage floor");
        assertEq(IERC20Minimal(WHSK).balanceOf(address(vault)), receivedWhsk);
        assertEq(IERC20Minimal(USDT).allowance(address(vault), SWAP_ROUTER02), 0);
        console2.log("LIVE FORK SWAP SUCCEEDED! Vault received WHSK wei:", receivedWhsk);
    }
}
