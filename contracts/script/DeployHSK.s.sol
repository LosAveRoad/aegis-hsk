// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {AegisTradingVault} from "../src/AegisTradingVault.sol";
import {AegisSettlementLedger} from "../src/AegisSettlementLedger.sol";

/// @title DeployHSK
/// @notice Multi-network Foundry deployment script for AegisHSK supporting:
///         - HashKey Chain Mainnet (`eip155:177`)
///         - HashKey Chain Testnet (`eip155:133`)
///         - Ethereum Sepolia (`eip155:11155111`)
contract DeployHSK is Script {
    // HashKey Chain Mainnet (177) canonical addresses
    address internal constant HSK_MAINNET_SWAP_ROUTER02 = 0x2c16f75b95Cf1390c328aB70e2CEE7f4b80bD8F3;
    address internal constant HSK_MAINNET_WHSK = 0xB210D2120d57b758EE163cFfb43e73728c471Cf1;
    address internal constant HSK_MAINNET_USDT = 0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029;
    address internal constant HSK_MAINNET_USDCE = 0x054ed45810DbBAb8B27668922D110669c9D88D0a;

    // Ethereum Sepolia (11155111) test USDC
    address internal constant SEPOLIA_USDC = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238;

    function run() external returns (AegisTradingVault vault, AegisSettlementLedger ledger) {
        uint256 deployerKey = vm.envOr("PRIVATE_KEY", uint256(0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80));
        address deployer = vm.addr(deployerKey);
        address owner = vm.envOr("AEGIS_OWNER", deployer);
        address agent = vm.envOr("AEGIS_AGENT", deployer);

        address swapRouter;
        address whsk;
        address usdt;
        address usdce;

        if (block.chainid == 177) {
            swapRouter = HSK_MAINNET_SWAP_ROUTER02;
            whsk = HSK_MAINNET_WHSK;
            usdt = HSK_MAINNET_USDT;
            usdce = HSK_MAINNET_USDCE;
        } else if (block.chainid == 133) {
            swapRouter = vm.envOr("HSK_TESTNET_SWAP_ROUTER02", HSK_MAINNET_SWAP_ROUTER02);
            whsk = vm.envOr("HSK_TESTNET_WHSK", HSK_MAINNET_WHSK);
            usdt = vm.envOr("HSK_TESTNET_USDT", HSK_MAINNET_USDT);
            usdce = vm.envOr("HSK_TESTNET_USDCE", HSK_MAINNET_USDCE);
        } else if (block.chainid == 11155111) {
            swapRouter = vm.envOr("SEPOLIA_SWAP_ROUTER02", HSK_MAINNET_SWAP_ROUTER02);
            whsk = address(0);
            usdt = address(0);
            usdce = SEPOLIA_USDC;
        } else {
            swapRouter = vm.envOr("CUSTOM_SWAP_ROUTER02", HSK_MAINNET_SWAP_ROUTER02);
            whsk = HSK_MAINNET_WHSK;
            usdt = HSK_MAINNET_USDT;
            usdce = HSK_MAINNET_USDCE;
        }

        vm.startBroadcast(deployerKey);

        vault = new AegisTradingVault(
            owner,
            agent,
            swapRouter,
            60,   // minCooldownSeconds = 60s
            50,   // maxSlippageBps = 0.50%
            300   // maxDrawdownBps = 3.00%
        );

        // Configure allowlisted tokens if caller is owner and token contract is deployed on this network
        if (owner == deployer) {
            if (whsk != address(0) && whsk.code.length > 0) {
                vault.configureToken(
                    whsk,
                    true,
                    18,
                    2_000 ether,    // max single swap: 2,000 WHSK (~$160)
                    15_000 ether,   // 24h cap: 15,000 WHSK (~$1,200)
                    80_000          // $0.08 reference USD price (6 dec)
                );
            }
            if (usdt != address(0) && usdt.code.length > 0) {
                vault.configureToken(
                    usdt,
                    true,
                    6,
                    150 * 1e6,      // max single swap: 150 USDT
                    1_000 * 1e6,    // 24h cap: 1,000 USDT
                    1_000_000       // $1.00 reference USD price (6 dec)
                );
            }
            if (usdce != address(0) && usdce.code.length > 0) {
                vault.configureToken(
                    usdce,
                    true,
                    6,
                    150 * 1e6,      // max single swap: 150 USDC.e
                    1_000 * 1e6,    // 24h cap: 1,000 USDC.e
                    1_000_000       // $1.00 reference USD price (6 dec)
                );
            }
        }

        ledger = new AegisSettlementLedger();

        vm.stopBroadcast();

        console2.log("Chain ID:              ", block.chainid);
        console2.log("AegisTradingVault:     ", address(vault));
        console2.log("AegisSettlementLedger: ", address(ledger));
        console2.log("SwapRouter02 target:   ", swapRouter);
    }
}
