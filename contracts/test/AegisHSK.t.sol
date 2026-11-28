// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AegisTradingVault} from "../src/AegisTradingVault.sol";
import {AegisSettlementLedger} from "../src/AegisSettlementLedger.sol";
import {ISwapRouter02} from "../src/interfaces/IHSKSwapV3.sol";

/// @notice Minimal ERC-20 mock with configurable decimals (supports 6-dec USDT/USDC.e and 18-dec WHSK)
contract MockERC20 {
    string public name;
    string public symbol;
    uint8 public immutable decimals;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory _name, string memory _symbol, uint8 _decimals) {
        name = _name;
        symbol = _symbol;
        decimals = _decimals;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "INSUFFICIENT_BALANCE");
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "INSUFFICIENT_ALLOWANCE");
        allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Faithful mock of HSKSwap V3 `SwapRouter02` implementing `multicall(uint256 deadline, bytes[] data)`
///         wrapping `exactInputSingle(ExactInputSingleParams)` (which has NO deadline field).
contract MockSwapRouter02 is ISwapRouter02 {
    uint256 public nextAmountOut;
    bool public enforceDeadline = true;
    uint256 public lastDeadline;
    address public lastRecipient;
    uint256 public multicallCount;

    function setNextAmountOut(uint256 _amountOut) external {
        nextAmountOut = _amountOut;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        MockERC20(params.tokenIn).transferFrom(msg.sender, address(this), params.amountIn);
        amountOut = nextAmountOut;
        require(amountOut >= params.amountOutMinimum, "Too little received");
        lastRecipient = params.recipient;
        MockERC20(params.tokenOut).transfer(params.recipient, amountOut);
    }

    function multicall(uint256 deadline, bytes[] calldata data)
        external
        payable
        override
        returns (bytes[] memory results)
    {
        if (enforceDeadline) {
            require(block.timestamp <= deadline, "Transaction too old");
        }
        lastDeadline = deadline;
        multicallCount += 1;
        results = new bytes[](data.length);
        for (uint256 i = 0; i < data.length; ++i) {
            (bool ok, bytes memory ret) = address(this).delegatecall(data[i]);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
            results[i] = ret;
        }
    }
}

contract AegisHSKTest is Test {
    AegisTradingVault internal vault;
    AegisSettlementLedger internal ledger;
    MockSwapRouter02 internal router;

    MockERC20 internal whsk;
    MockERC20 internal usdt;
    MockERC20 internal usdce;
    MockERC20 internal rogueToken;

    address internal owner = makeAddr("owner");
    address internal agent = makeAddr("tradingAgent");
    address internal attacker = makeAddr("attacker");

    uint256 internal buyerPk = 0xA11CE00000000000000000000000000000000000000000000000000000000001;
    address internal buyer;
    address internal seller = makeAddr("alphaSignalSeller");
    address internal rogueSeller = makeAddr("rogueSeller");
    address internal relayer = makeAddr("hspRelayer");

    function setUp() public {
        vm.warp(1_764_300_000);
        buyer = vm.addr(buyerPk);

        whsk = new MockERC20("Wrapped HSK", "WHSK", 18);
        usdt = new MockERC20("Tether USD", "USDT", 6);
        usdce = new MockERC20("Bridged USDC", "USDC.e", 6);
        rogueToken = new MockERC20("Rug Token", "RUG", 18);

        router = new MockSwapRouter02();

        // Deploy Track 1 Vault: cooldown=60s, maxSlippage=50bps (0.5%), maxDrawdown=300bps (3.0%)
        vault = new AegisTradingVault(owner, agent, address(router), 60, 50, 300);

        vm.startPrank(owner);
        vault.configureToken(address(usdt), true, 6, 150e6, 300e6, 1_000_000);       // $1.00
        vault.configureToken(address(whsk), true, 18, 2_000e18, 5_000e18, 80_000);   // $0.08
        vault.configureToken(address(usdce), true, 6, 150e6, 300e6, 1_000_000);      // $1.00
        vm.stopPrank();

        // Seed owner & deposit 1,000 USDT into non-custodial vault
        usdt.mint(owner, 1_000e6);
        vm.startPrank(owner);
        usdt.approve(address(vault), 1_000e6);
        vault.deposit(address(usdt), 1_000e6);
        vm.stopPrank();

        // Seed mock router liquidity
        whsk.mint(address(router), 500_000e18);
        usdt.mint(address(router), 500_000e6);
        usdce.mint(address(router), 500_000e6);

        // Deploy Track 2 Settlement Ledger
        ledger = new AegisSettlementLedger();
        vm.startPrank(buyer);
        ledger.setPolicy(10e6, 25e6, true, true); // Max $10/req, $25/day, allowlist ON
        ledger.setPayeeAllowlist(seller, true);
        vm.stopPrank();
    }

    // =========================================================================
    // TRACK 1: AegisTradingVault Tests
    // =========================================================================

    function test_Track1_GuardedSwapViaSwapRouter02Multicall() public {
        // 100 USDT -> 1,250 WHSK ($100 worth at $0.08/WHSK)
        uint256 amountIn = 100e6;
        uint256 quotedOut = 1_250e18;
        uint256 minOut = (quotedOut * 9950) / 10_000; // 0.50% slippage floor
        router.setNextAmountOut(quotedOut);

        AegisTradingVault.GuardedSwapParams memory params = AegisTradingVault.GuardedSwapParams({
            tokenIn: address(usdt),
            tokenOut: address(whsk),
            fee: 3000,
            amountIn: amountIn,
            amountOutMinimum: minOut,
            referenceAmountOut: quotedOut,
            deadline: block.timestamp + 300,
            sqrtPriceLimitX96: 0
        });

        // Verify previewMulticallData selector matches SwapRouter02.multicall(uint256,bytes[])
        bytes memory preview = vault.previewMulticallData(params);
        bytes4 selector;
        assembly {
            selector := mload(add(preview, 32))
        }
        assertEq(selector, ISwapRouter02.multicall.selector, "Must wrap in SwapRouter02.multicall");

        vm.prank(agent);
        uint256 received = vault.executeGuardedSwap(params);

        assertEq(received, quotedOut);
        assertEq(router.multicallCount(), 1, "Must execute through SwapRouter02.multicall");
        assertEq(router.lastDeadline(), params.deadline, "Multicall must forward deadline");
        assertEq(router.lastRecipient(), address(vault), "Proceeds must remain in non-custodial vault");
        assertEq(usdt.allowance(address(vault), address(router)), 0, "Approval must be reset to 0");
        assertEq(vault.remainingDailyVolume(address(usdt)), 200e6);
        assertEq(vault.totalSwapsExecuted(), 1);
        assertFalse(vault.circuitBreakerTripped());
    }

    function test_Track1_RejectUnauthorizedCaller() public {
        AegisTradingVault.GuardedSwapParams memory params = _defaultSwapParams(50e6, 625e18);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(AegisTradingVault.UnauthorizedAgent.selector, attacker));
        vault.executeGuardedSwap(params);
    }

    function test_Track1_RejectAgentAttemptingWithdraw() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AegisTradingVault.UnauthorizedOwner.selector, agent));
        vault.withdraw(address(usdt), agent, 100e6);
    }

    function test_Track1_RejectUnlistedTokenAndFeeTier() public {
        AegisTradingVault.GuardedSwapParams memory badToken = _defaultSwapParams(50e6, 625e18);
        badToken.tokenOut = address(rogueToken);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AegisTradingVault.TokenNotAllowed.selector, address(rogueToken)));
        vault.executeGuardedSwap(badToken);

        AegisTradingVault.GuardedSwapParams memory badFee = _defaultSwapParams(50e6, 625e18);
        badFee.fee = 2500; // non-canonical fee tier
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AegisTradingVault.FeeTierNotAllowed.selector, uint24(2500)));
        vault.executeGuardedSwap(badFee);
    }

    function test_Track1_RejectMaxTradeSizeExceeded() public {
        // Max single trade for USDT is 150 USDT
        AegisTradingVault.GuardedSwapParams memory params = _defaultSwapParams(151e6, 1_887e18);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AegisTradingVault.TradeSizeExceedsMax.selector, 151e6, 150e6)
        );
        vault.executeGuardedSwap(params);
    }

    function test_Track1_RejectCooldownActive() public {
        router.setNextAmountOut(1_250e18);
        vm.prank(agent);
        vault.executeGuardedSwap(_defaultSwapParams(100e6, 1_250e18));

        // Attempt another swap 30 seconds later (cooldown is 60s)
        uint256 nextAllowed = block.timestamp + 60;
        vm.warp(block.timestamp + 30);

        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AegisTradingVault.CooldownActive.selector, nextAllowed, block.timestamp)
        );
        vault.executeGuardedSwap(_defaultSwapParams(100e6, 1_250e18));
    }

    function test_Track1_RejectRolling24hDailyCapAndResetAfter24h() public {
        // Daily USDT cap is 300 USDT. Execute 150 + 150 = 300 USDT.
        router.setNextAmountOut(1_875e18);
        vm.prank(agent);
        vault.executeGuardedSwap(_defaultSwapParams(150e6, 1_875e18));

        vm.warp(block.timestamp + 61);
        vm.prank(agent);
        vault.executeGuardedSwap(_defaultSwapParams(150e6, 1_875e18));

        // 3rd swap of 10 USDT inside same 24h window -> must revert
        vm.warp(block.timestamp + 61);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AegisTradingVault.DailyVolumeLimitExceeded.selector, 310e6, 300e6)
        );
        vault.executeGuardedSwap(_defaultSwapParams(10e6, 125e18));

        // Fast-forward > 24 hours from window start -> rolling budget resets!
        vm.warp(block.timestamp + 1 days);
        assertEq(vault.remainingDailyVolume(address(usdt)), 300e6);

        router.setNextAmountOut(125e18);
        vm.prank(agent);
        vault.executeGuardedSwap(_defaultSwapParams(10e6, 125e18));
        assertEq(vault.remainingDailyVolume(address(usdt)), 290e6);
    }

    function test_Track1_RejectLooseSlippageFloorAndRouterSlippage() public {
        // 1. Agent attempts to pass overly loose amountOutMinimum (1% slippage vs 0.5% policy)
        AegisTradingVault.GuardedSwapParams memory loose = _defaultSwapParams(100e6, 1_250e18);
        loose.amountOutMinimum = (1_250e18 * 9900) / 10_000;
        uint256 minRequired = (1_250e18 * 9950) / 10_000;

        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(
                AegisTradingVault.SlippageFloorTooLoose.selector,
                loose.amountOutMinimum,
                minRequired
            )
        );
        vault.executeGuardedSwap(loose);

        // 2. Policy floor is tight, but pool suffers adverse slippage -> reverts on router
        router.setNextAmountOut(1_200e18); // 4% slippage
        vm.prank(agent);
        vm.expectRevert(bytes("Too little received"));
        vault.executeGuardedSwap(_defaultSwapParams(100e6, 1_250e18));
    }

    function test_Track1_CircuitBreakerTripsOnDrawdownAndOwnerResets() public {
        // Execute 150 USDT -> 1,875 WHSK ($150 worth at $0.08). Portfolio stays $1,000.
        router.setNextAmountOut(1_875e18);
        vm.prank(agent);
        vault.executeGuardedSwap(_defaultSwapParams(150e6, 1_875e18));
        assertEq(vault.computePortfolioValueUsd6(), 1_000e6);

        // WHSK drops 25% ($0.08 -> $0.06): 1,875 * 0.06 = $112.50 -> Total vault = $962.50 (-3.75% > 3.00% limit!)
        vm.prank(owner);
        vault.updateReferencePrice(address(whsk), 60_000);
        assertEq(vault.computePortfolioValueUsd6(), 962_500_000);

        // Next swap attempt triggers pre-trade drawdown check (375 bps >= 300 bps)
        vm.warp(block.timestamp + 65);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AegisTradingVault.DrawdownBreachedPreTrade.selector, 375, 300)
        );
        vault.executeGuardedSwap(_defaultSwapParams(50e6, 833e18));

        // Agent or owner can also invoke emergencyTrip() explicitly
        vm.prank(agent);
        vault.emergencyTrip("VOLATILITY_SPIKE");
        assertTrue(vault.circuitBreakerTripped());

        vm.prank(agent);
        vm.expectRevert(AegisTradingVault.CircuitBreakerActive.selector);
        vault.executeGuardedSwap(_defaultSwapParams(50e6, 833e18));

        // Agent cannot reset circuit breaker
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AegisTradingVault.UnauthorizedOwner.selector, agent));
        vault.resetCircuitBreaker();

        // Owner resets circuit breaker -> rebases peak to current valuation ($962.50)
        vm.prank(owner);
        vault.resetCircuitBreaker();
        assertFalse(vault.circuitBreakerTripped());
        assertEq(vault.peakPortfolioUsd6(), 962_500_000);
    }

    function test_Track1_OwnerWithdrawRebasesPeakWithoutFalseCircuitBreaker() public {
        // Owner withdraws 500 USDT (50% of vault) — must NOT trip 3% drawdown breaker!
        vm.prank(owner);
        vault.withdraw(address(usdt), owner, 500e6);

        assertEq(vault.peakPortfolioUsd6(), 500e6);
        assertFalse(vault.circuitBreakerTripped());

        // Agent can still execute valid guarded swap on remaining 500 USDT
        router.setNextAmountOut(1_250e18);
        vm.prank(agent);
        vault.executeGuardedSwap(_defaultSwapParams(100e6, 1_250e18));
        assertEq(vault.totalSwapsExecuted(), 1);
    }

    // =========================================================================
    // TRACK 2: AegisSettlementLedger Tests (EIP-712 + Replay + Policy)
    // =========================================================================

    function test_Track2_SettleEIP3009AndPermit2Mandates() public {
        // 1. Settle EIP-3009 mandate (scheme = 0)
        AegisSettlementLedger.PaymentMandate memory m1 = _buildMandate(
            keccak256("hsp_ord_001"),
            seller,
            2_500_000, // 2.50 USDT
            ledger.SCHEME_EIP3009(),
            1
        );
        bytes memory sig1 = _signMandate(buyerPk, m1);

        vm.prank(relayer);
        ledger.settleMandate(m1, sig1, keccak256("hsp_tx_eip3009_001"));

        AegisSettlementLedger.SettlementReceipt memory r1 = ledger.getReceipt(m1.orderId);
        assertEq(r1.buyer, buyer);
        assertEq(r1.seller, seller);
        assertEq(r1.amount, 2_500_000);
        assertEq(r1.scheme, ledger.SCHEME_EIP3009());
        assertEq(r1.relayer, relayer);
        assertEq(ledger.getRemainingDailyBudget(buyer), 22_500_000);

        // 2. Settle Permit2 mandate (scheme = 1)
        AegisSettlementLedger.PaymentMandate memory m2 = _buildMandate(
            keccak256("hsp_ord_002"),
            seller,
            5_000_000, // 5.00 USDT
            ledger.SCHEME_PERMIT2(),
            2
        );
        bytes memory sig2 = _signMandate(buyerPk, m2);

        vm.prank(relayer);
        ledger.settleMandate(m2, sig2, keccak256("hsp_tx_permit2_002"));

        assertEq(ledger.totalSettlements(), 2);
        assertEq(ledger.getRemainingDailyBudget(buyer), 17_500_000);
    }

    function test_Track2_RejectReplayAttack() public {
        AegisSettlementLedger.PaymentMandate memory m = _buildMandate(
            keccak256("hsp_ord_replay"),
            seller,
            3_000_000,
            ledger.SCHEME_EIP3009(),
            42
        );
        bytes memory sig = _signMandate(buyerPk, m);

        ledger.settleMandate(m, sig, keccak256("hsp_tx_42"));

        // Replay exact same orderId -> OrderAlreadySettled
        vm.expectRevert(
            abi.encodeWithSelector(AegisSettlementLedger.OrderAlreadySettled.selector, m.orderId)
        );
        ledger.settleMandate(m, sig, keccak256("hsp_tx_42"));

        // Replay same nonce with different orderId -> NonceAlreadyUsed
        m.orderId = keccak256("hsp_ord_replay_new");
        bytes memory sigReuse = _signMandate(buyerPk, m);
        vm.expectRevert(
            abi.encodeWithSelector(AegisSettlementLedger.NonceAlreadyUsed.selector, buyer, uint256(42))
        );
        ledger.settleMandate(m, sigReuse, keccak256("hsp_tx_42b"));
    }

    function test_Track2_RejectForgedSignatureAndHighSMalleability() public {
        AegisSettlementLedger.PaymentMandate memory m = _buildMandate(
            keccak256("hsp_ord_forged"),
            seller,
            2_000_000,
            ledger.SCHEME_EIP3009(),
            7
        );
        uint256 wrongPk = 0xBAD0000000000000000000000000000000000000000000000000000000000999;
        bytes memory forgedSig = _signMandate(wrongPk, m);

        vm.expectRevert(
            abi.encodeWithSelector(AegisSettlementLedger.InvalidSigner.selector, vm.addr(wrongPk), buyer)
        );
        ledger.settleMandate(m, forgedSig, keccak256("hsp_tx_forged"));

        // High-s signature malleability attack (s' = secp256k1n - s)
        bytes32 digest = ledger.hashMandate(m);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerPk, digest);
        uint256 secp256k1N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 highS = bytes32(secp256k1N - uint256(s));
        uint8 flippedV = v == 27 ? 28 : 27;
        bytes memory malleableSig = abi.encodePacked(r, highS, flippedV);

        vm.expectRevert(AegisSettlementLedger.InvalidSignatureS.selector);
        ledger.settleMandate(m, malleableSig, keccak256("hsp_tx_malleable"));
    }

    function test_Track2_RejectOverBudgetUnlistedPayeeExpiredAndRevokedNonce() public {
        // 1. Single payment exceeds $10 max
        AegisSettlementLedger.PaymentMandate memory overSingle = _buildMandate(
            keccak256("hsp_ord_over_single"),
            seller,
            15_000_000, // $15 > $10 cap
            ledger.SCHEME_EIP3009(),
            100
        );
        bytes memory sigOver = _signMandate(buyerPk, overSingle);
        vm.expectRevert(
            abi.encodeWithSelector(
                AegisSettlementLedger.SinglePaymentLimitExceeded.selector,
                15_000_000,
                10_000_000
            )
        );
        ledger.settleMandate(overSingle, sigOver, keccak256("tx"));

        // 2. Unlisted payee
        AegisSettlementLedger.PaymentMandate memory unlisted = _buildMandate(
            keccak256("hsp_ord_unlisted"),
            rogueSeller,
            5_000_000,
            ledger.SCHEME_PERMIT2(),
            101
        );
        bytes memory sigUnlisted = _signMandate(buyerPk, unlisted);
        vm.expectRevert(
            abi.encodeWithSelector(AegisSettlementLedger.PayeeNotAllowlisted.selector, buyer, rogueSeller)
        );
        ledger.settleMandate(unlisted, sigUnlisted, keccak256("tx"));

        // 3. Expired mandate
        AegisSettlementLedger.PaymentMandate memory expired = _buildMandate(
            keccak256("hsp_ord_expired"),
            seller,
            2_000_000,
            ledger.SCHEME_EIP3009(),
            102
        );
        expired.validBefore = block.timestamp - 1;
        bytes memory sigExpired = _signMandate(buyerPk, expired);
        vm.expectRevert(
            abi.encodeWithSelector(
                AegisSettlementLedger.MandateExpired.selector,
                expired.validBefore,
                block.timestamp
            )
        );
        ledger.settleMandate(expired, sigExpired, keccak256("tx"));

        // 4. Buyer revokes nonce on-chain prior to settlement
        vm.prank(buyer);
        ledger.revokeNonce(103);

        AegisSettlementLedger.PaymentMandate memory revoked = _buildMandate(
            keccak256("hsp_ord_revoked"),
            seller,
            2_000_000,
            ledger.SCHEME_EIP3009(),
            103
        );
        bytes memory sigRevoked = _signMandate(buyerPk, revoked);
        vm.expectRevert(
            abi.encodeWithSelector(AegisSettlementLedger.NonceAlreadyUsed.selector, buyer, uint256(103))
        );
        ledger.settleMandate(revoked, sigRevoked, keccak256("tx"));

        // 5. Rolling daily budget exhaustion ($10 + $10 + $6 = $26 > $25 cap)
        AegisSettlementLedger.PaymentMandate memory p1 = _buildMandate(keccak256("d1"), seller, 10e6, 0, 201);
        AegisSettlementLedger.PaymentMandate memory p2 = _buildMandate(keccak256("d2"), seller, 10e6, 0, 202);
        AegisSettlementLedger.PaymentMandate memory p3 = _buildMandate(keccak256("d3"), seller, 6e6, 0, 203);
        ledger.settleMandate(p1, _signMandate(buyerPk, p1), keccak256("t1"));
        ledger.settleMandate(p2, _signMandate(buyerPk, p2), keccak256("t2"));

        bytes memory sig3 = _signMandate(buyerPk, p3);
        vm.expectRevert(
            abi.encodeWithSelector(AegisSettlementLedger.DailyBudgetExceeded.selector, 26e6, 25e6)
        );
        ledger.settleMandate(p3, sig3, keccak256("t3"));
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    function _defaultSwapParams(uint256 amountIn, uint256 quotedOut)
        internal
        view
        returns (AegisTradingVault.GuardedSwapParams memory)
    {
        return AegisTradingVault.GuardedSwapParams({
            tokenIn: address(usdt),
            tokenOut: address(whsk),
            fee: 3000,
            amountIn: amountIn,
            amountOutMinimum: (quotedOut * 9950) / 10_000,
            referenceAmountOut: quotedOut,
            deadline: block.timestamp + 300,
            sqrtPriceLimitX96: 0
        });
    }

    function _buildMandate(
        bytes32 orderId,
        address _seller,
        uint256 amount,
        uint8 scheme,
        uint256 nonce
    ) internal view returns (AegisSettlementLedger.PaymentMandate memory) {
        return AegisSettlementLedger.PaymentMandate({
            orderId: orderId,
            buyer: buyer,
            seller: _seller,
            token: address(usdt),
            amount: amount,
            paymentHash: keccak256(abi.encodePacked(orderId, amount, scheme, nonce)),
            scheme: scheme,
            validAfter: block.timestamp - 10,
            validBefore: block.timestamp + 600,
            nonce: nonce
        });
    }

    function _signMandate(uint256 pk, AegisSettlementLedger.PaymentMandate memory m)
        internal
        view
        returns (bytes memory)
    {
        bytes32 digest = ledger.hashMandate(m);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
}
