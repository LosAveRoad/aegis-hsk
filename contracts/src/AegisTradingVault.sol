// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20Minimal, ISwapRouter02, SafeERC20Lite} from "./interfaces/IHSKSwapV3.sol";

/// @title AegisTradingVault
/// @author AegisHSK Team
/// @notice Non-custodial, risk-guarded AI trading vault for HSKSwap V3 (`SwapRouter02`) on HashKey Chain.
/// @dev Separation of privilege:
///      - Owner retains sole custody (`deposit`, `withdraw`) and policy administration.
///      - Authorized AI Agent can ONLY execute allowlisted HSKSwap V3 swaps via `SwapRouter02.multicall`
///        with vault-recipient lock, per-swap notional caps, rolling 24h volume caps, cooldown enforcement,
///        slippage floor verification, and an automated portfolio drawdown Circuit Breaker.
contract AegisTradingVault {
    using SafeERC20Lite for address;

    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant ROLLING_WINDOW_SECONDS = 1 days;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    struct TokenPolicy {
        bool allowed;
        uint8 decimals;
        uint256 maxTradeAmountIn;
        uint256 dailyVolumeLimit;
        uint256 windowStart;
        uint256 windowSpent;
        uint256 referencePriceUsd6; // 6-decimal USD price per 1 whole token (e.g., 1_000_000 = $1.00)
    }

    struct GuardedSwapParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint256 referenceAmountOut; // Off-chain QuoterV2 quote for on-chain maxSlippageBps validation
        uint256 deadline;
        uint160 sqrtPriceLimitX96;
    }

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    address public owner;
    address public agent;
    address public immutable swapRouter;

    uint256 public minCooldownSeconds;
    uint256 public lastSwapTimestamp;
    uint16 public maxSlippageBps;   // e.g. 50 = 0.50% max slippage vs referenceAmountOut
    uint16 public maxDrawdownBps;   // e.g. 300 = 3.00% drawdown trips circuit breaker

    uint256 public peakPortfolioUsd6;
    uint256 public totalSwapsExecuted;

    bool public paused;
    bool public circuitBreakerTripped;

    uint256 private _reentrancyLock = 1;

    mapping(address => TokenPolicy) public tokenPolicies;
    mapping(uint24 => bool) public allowedFeeTiers;
    address[] private _trackedTokens;
    mapping(address => bool) private _isTracked;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event AgentUpdated(address indexed previousAgent, address indexed newAgent);
    event TokenConfigured(
        address indexed token,
        bool allowed,
        uint8 decimals,
        uint256 maxTradeAmountIn,
        uint256 dailyVolumeLimit,
        uint256 referencePriceUsd6
    );
    event FeeTierUpdated(uint24 indexed fee, bool allowed);
    event RiskPolicyUpdated(
        uint256 minCooldownSeconds,
        uint16 maxSlippageBps,
        uint16 maxDrawdownBps
    );
    event ReferencePriceUpdated(address indexed token, uint256 referencePriceUsd6);
    event Deposited(address indexed sender, address indexed token, uint256 amount, uint256 newPeakUsd6);
    event Withdrawn(address indexed to, address indexed token, uint256 amount, uint256 rebasedPeakUsd6);
    event GuardedSwapExecuted(
        uint256 indexed swapId,
        address indexed tokenIn,
        address indexed tokenOut,
        uint24 fee,
        uint256 amountIn,
        uint256 amountOut,
        uint256 amountOutMinimum,
        uint256 portfolioUsd6After
    );
    event PauseUpdated(bool paused);
    event CircuitBreakerTripped(
        address indexed triggeredBy,
        uint256 currentPortfolioUsd6,
        uint256 peakPortfolioUsd6,
        uint256 drawdownBps,
        string reason
    );
    event CircuitBreakerReset(uint256 rebasedPeakUsd6);

    // -------------------------------------------------------------------------
    // Custom Errors
    // -------------------------------------------------------------------------
    error ZeroAddress();
    error UnauthorizedOwner(address caller);
    error UnauthorizedAgent(address caller);
    error UnauthorizedEmergencyCaller(address caller);
    error ReentrancyDetected();
    error VaultPaused();
    error CircuitBreakerActive();
    error SwapExpired(uint256 deadline, uint256 currentTimestamp);
    error IdenticalTokens();
    error TokenNotAllowed(address token);
    error FeeTierNotAllowed(uint24 fee);
    error ZeroAmount();
    error TradeSizeExceedsMax(uint256 amountIn, uint256 maxTradeAmountIn);
    error DailyVolumeLimitExceeded(uint256 attemptedTotal, uint256 dailyVolumeLimit);
    error CooldownActive(uint256 nextAllowedTimestamp, uint256 currentTimestamp);
    error ZeroMinOutput();
    error MissingReferenceQuote();
    error SlippageFloorTooLoose(uint256 amountOutMinimum, uint256 minRequiredByPolicy);
    error SlippageExceeded(uint256 actualAmountOut, uint256 amountOutMinimum);
    error InsufficientVaultBalance(address token, uint256 requested, uint256 available);
    error InvalidBps(uint16 bps);
    error InvalidDecimals(uint8 decimals);
    error DrawdownBreachedPreTrade(uint256 drawdownBps, uint16 maxDrawdownBps);

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------
    modifier onlyOwner() {
        if (msg.sender != owner) revert UnauthorizedOwner(msg.sender);
        _;
    }

    modifier onlyAgent() {
        if (msg.sender != agent) revert UnauthorizedAgent(msg.sender);
        _;
    }

    modifier nonReentrant() {
        if (_reentrancyLock != 1) revert ReentrancyDetected();
        _reentrancyLock = 2;
        _;
        _reentrancyLock = 1;
    }

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------
    /// @param _owner Vault owner (sole custodian & policy admin).
    /// @param _agent AI trading agent address (swap-only within policy bounds).
    /// @param _swapRouter HSKSwap V3 SwapRouter02 address.
    /// @param _minCooldownSeconds Minimum seconds between consecutive swaps.
    /// @param _maxSlippageBps Max slippage vs QuoterV2 reference quote (in bps, e.g. 50 = 0.5%).
    /// @param _maxDrawdownBps Max portfolio drawdown before Circuit Breaker trips (in bps, e.g. 300 = 3%).
    constructor(
        address _owner,
        address _agent,
        address _swapRouter,
        uint256 _minCooldownSeconds,
        uint16 _maxSlippageBps,
        uint16 _maxDrawdownBps
    ) {
        if (_owner == address(0) || _agent == address(0) || _swapRouter == address(0)) {
            revert ZeroAddress();
        }
        if (_maxSlippageBps > BPS_DENOMINATOR || _maxDrawdownBps > BPS_DENOMINATOR) {
            revert InvalidBps(_maxSlippageBps > BPS_DENOMINATOR ? _maxSlippageBps : _maxDrawdownBps);
        }

        owner = _owner;
        agent = _agent;
        swapRouter = _swapRouter;
        minCooldownSeconds = _minCooldownSeconds;
        maxSlippageBps = _maxSlippageBps;
        maxDrawdownBps = _maxDrawdownBps;

        // Default Uniswap V3 / HSKSwap V3 canonical fee tiers
        allowedFeeTiers[100] = true;
        allowedFeeTiers[500] = true;
        allowedFeeTiers[3000] = true;
        allowedFeeTiers[10000] = true;

        emit OwnershipTransferred(address(0), _owner);
        emit AgentUpdated(address(0), _agent);
        emit RiskPolicyUpdated(_minCooldownSeconds, _maxSlippageBps, _maxDrawdownBps);
    }

    // -------------------------------------------------------------------------
    // Custody Functions (Owner-Controlled Withdrawals)
    // -------------------------------------------------------------------------

    /// @notice Deposit allowlisted ERC-20 tokens into the vault and update high-water mark.
    function deposit(address token, uint256 amount) external nonReentrant {
        if (!tokenPolicies[token].allowed) revert TokenNotAllowed(token);
        if (amount == 0) revert ZeroAmount();

        token.safeTransferFrom(msg.sender, address(this), amount);

        uint256 currentVal = computePortfolioValueUsd6();
        if (currentVal > peakPortfolioUsd6) {
            peakPortfolioUsd6 = currentVal;
        }
        emit Deposited(msg.sender, token, amount, peakPortfolioUsd6);
    }

    /// @notice Withdraw funds from the vault. Strictly restricted to the vault owner.
    /// @dev Rebases `peakPortfolioUsd6` after withdrawal so legitimate owner withdrawals
    ///      cannot falsely trip the automated drawdown circuit breaker.
    function withdraw(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 bal = IERC20Minimal(token).balanceOf(address(this));
        if (amount > bal) revert InsufficientVaultBalance(token, amount, bal);

        token.safeTransfer(to, amount);

        uint256 postVal = computePortfolioValueUsd6();
        peakPortfolioUsd6 = postVal;
        emit Withdrawn(to, token, amount, postVal);
    }

    // -------------------------------------------------------------------------
    // Guarded AI Trading Execution (Track 1 Core)
    // -------------------------------------------------------------------------

    /// @notice Execute a policy-guarded swap on HSKSwap V3 via `SwapRouter02.multicall`.
    /// @dev Wraps `ISwapRouter02.exactInputSingle` inside `multicall(deadline, [calldata])`
    ///      because SwapRouter02's `ExactInputSingleParams` has no `deadline` field.
    ///      Swapped output is strictly locked to `recipient = address(this)`.
    function executeGuardedSwap(GuardedSwapParams calldata params)
        external
        onlyAgent
        nonReentrant
        returns (uint256 amountOut)
    {
        uint256 swapId = _validateAndRecordSwap(params);
        amountOut = _executeRouterMulticall(params);
        uint256 postPortfolioUsd6 = _evaluatePostTradeDrawdown();

        emit GuardedSwapExecuted(
            swapId,
            params.tokenIn,
            params.tokenOut,
            params.fee,
            params.amountIn,
            amountOut,
            params.amountOutMinimum,
            postPortfolioUsd6
        );
    }

    function _validateAndRecordSwap(GuardedSwapParams calldata params) internal returns (uint256 swapId) {
        if (paused) revert VaultPaused();
        if (circuitBreakerTripped) revert CircuitBreakerActive();
        if (params.deadline < block.timestamp) {
            revert SwapExpired(params.deadline, block.timestamp);
        }
        if (params.tokenIn == params.tokenOut) revert IdenticalTokens();

        TokenPolicy storage inPolicy = tokenPolicies[params.tokenIn];
        if (!inPolicy.allowed) revert TokenNotAllowed(params.tokenIn);
        if (!tokenPolicies[params.tokenOut].allowed) revert TokenNotAllowed(params.tokenOut);
        if (!allowedFeeTiers[params.fee]) revert FeeTierNotAllowed(params.fee);
        if (params.amountIn == 0) revert ZeroAmount();
        if (params.amountOutMinimum == 0) revert ZeroMinOutput();

        // 1. Pre-trade drawdown circuit-breaker check
        uint256 prePortfolioUsd6 = computePortfolioValueUsd6();
        if (peakPortfolioUsd6 == 0) {
            peakPortfolioUsd6 = prePortfolioUsd6;
        } else if (maxDrawdownBps > 0 && prePortfolioUsd6 < peakPortfolioUsd6) {
            uint256 preDrawdownBps = ((peakPortfolioUsd6 - prePortfolioUsd6) * BPS_DENOMINATOR) / peakPortfolioUsd6;
            if (preDrawdownBps >= maxDrawdownBps) {
                circuitBreakerTripped = true;
                emit CircuitBreakerTripped(
                    msg.sender,
                    prePortfolioUsd6,
                    peakPortfolioUsd6,
                    preDrawdownBps,
                    "PRE_TRADE_DRAWDOWN_LIMIT"
                );
                revert DrawdownBreachedPreTrade(preDrawdownBps, maxDrawdownBps);
            }
        }

        // 2. Per-swap notional cap
        if (params.amountIn > inPolicy.maxTradeAmountIn) {
            revert TradeSizeExceedsMax(params.amountIn, inPolicy.maxTradeAmountIn);
        }

        // 3. Cooldown enforcement
        if (lastSwapTimestamp != 0 && block.timestamp < lastSwapTimestamp + minCooldownSeconds) {
            revert CooldownActive(lastSwapTimestamp + minCooldownSeconds, block.timestamp);
        }

        // 4. Rolling 24-hour volume cap
        if (inPolicy.windowStart == 0 || block.timestamp >= inPolicy.windowStart + ROLLING_WINDOW_SECONDS) {
            inPolicy.windowStart = block.timestamp;
            inPolicy.windowSpent = 0;
        }
        uint256 projectedSpent = inPolicy.windowSpent + params.amountIn;
        if (projectedSpent > inPolicy.dailyVolumeLimit) {
            revert DailyVolumeLimitExceeded(projectedSpent, inPolicy.dailyVolumeLimit);
        }

        // 5. Slippage ceiling enforcement against QuoterV2 reference output
        if (maxSlippageBps > 0) {
            if (params.referenceAmountOut == 0) revert MissingReferenceQuote();
            uint256 minRequired = (params.referenceAmountOut * (BPS_DENOMINATOR - maxSlippageBps)) / BPS_DENOMINATOR;
            if (params.amountOutMinimum < minRequired) {
                revert SlippageFloorTooLoose(params.amountOutMinimum, minRequired);
            }
        }

        // 6. Vault solvency check
        uint256 balanceIn = IERC20Minimal(params.tokenIn).balanceOf(address(this));
        if (params.amountIn > balanceIn) {
            revert InsufficientVaultBalance(params.tokenIn, params.amountIn, balanceIn);
        }

        // Effects (CEI)
        inPolicy.windowSpent = projectedSpent;
        lastSwapTimestamp = block.timestamp;
        swapId = ++totalSwapsExecuted;
    }

    function _executeRouterMulticall(GuardedSwapParams calldata params) internal returns (uint256 received) {
        uint256 balanceOutBefore = IERC20Minimal(params.tokenOut).balanceOf(address(this));

        // Exact approval -> SwapRouter02.multicall(deadline, [exactInputSingle]) -> zero approval
        params.tokenIn.forceApprove(swapRouter, params.amountIn);

        bytes[] memory calls = new bytes[](1);
        calls[0] = abi.encodeCall(
            ISwapRouter02.exactInputSingle,
            (
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: params.tokenIn,
                    tokenOut: params.tokenOut,
                    fee: params.fee,
                    recipient: address(this), // Non-custodial invariant: proceeds ALWAYS return to vault
                    amountIn: params.amountIn,
                    amountOutMinimum: params.amountOutMinimum,
                    sqrtPriceLimitX96: params.sqrtPriceLimitX96
                })
            )
        );

        bytes[] memory results = ISwapRouter02(swapRouter).multicall(params.deadline, calls);
        abi.decode(results[0], (uint256));

        // Clear any leftover approval immediately
        params.tokenIn.forceApprove(swapRouter, 0);

        // Belt-and-suspenders post-balance verification
        received = IERC20Minimal(params.tokenOut).balanceOf(address(this)) - balanceOutBefore;
        if (received < params.amountOutMinimum) {
            revert SlippageExceeded(received, params.amountOutMinimum);
        }
    }

    function _evaluatePostTradeDrawdown() internal returns (uint256 postPortfolioUsd6) {
        postPortfolioUsd6 = computePortfolioValueUsd6();
        if (postPortfolioUsd6 > peakPortfolioUsd6) {
            peakPortfolioUsd6 = postPortfolioUsd6;
        } else if (peakPortfolioUsd6 > 0 && maxDrawdownBps > 0) {
            uint256 postDrawdownBps = ((peakPortfolioUsd6 - postPortfolioUsd6) * BPS_DENOMINATOR) / peakPortfolioUsd6;
            if (postDrawdownBps >= maxDrawdownBps) {
                circuitBreakerTripped = true;
                emit CircuitBreakerTripped(
                    msg.sender,
                    postPortfolioUsd6,
                    peakPortfolioUsd6,
                    postDrawdownBps,
                    "POST_TRADE_DRAWDOWN_LIMIT"
                );
            }
        }
    }

    // -------------------------------------------------------------------------
    // Policy & Circuit Breaker Administration
    // -------------------------------------------------------------------------

    function configureToken(
        address token,
        bool allowed,
        uint8 decimals,
        uint256 maxTradeAmountIn,
        uint256 dailyVolumeLimit,
        uint256 referencePriceUsd6
    ) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        if (decimals > 18) revert InvalidDecimals(decimals);

        TokenPolicy storage p = tokenPolicies[token];
        p.allowed = allowed;
        p.decimals = decimals;
        p.maxTradeAmountIn = maxTradeAmountIn;
        p.dailyVolumeLimit = dailyVolumeLimit;
        p.referencePriceUsd6 = referencePriceUsd6;

        if (!_isTracked[token]) {
            _isTracked[token] = true;
            _trackedTokens.push(token);
        }

        uint256 currentVal = computePortfolioValueUsd6();
        if (currentVal > peakPortfolioUsd6) {
            peakPortfolioUsd6 = currentVal;
        }

        emit TokenConfigured(token, allowed, decimals, maxTradeAmountIn, dailyVolumeLimit, referencePriceUsd6);
    }

    function updateReferencePrice(address token, uint256 referencePriceUsd6) external onlyOwner {
        if (!_isTracked[token]) revert TokenNotAllowed(token);
        tokenPolicies[token].referencePriceUsd6 = referencePriceUsd6;
        emit ReferencePriceUpdated(token, referencePriceUsd6);
    }

    function setFeeTierAllowed(uint24 fee, bool allowed) external onlyOwner {
        allowedFeeTiers[fee] = allowed;
        emit FeeTierUpdated(fee, allowed);
    }

    function updateRiskPolicy(
        uint256 _minCooldownSeconds,
        uint16 _maxSlippageBps,
        uint16 _maxDrawdownBps
    ) external onlyOwner {
        if (_maxSlippageBps > BPS_DENOMINATOR || _maxDrawdownBps > BPS_DENOMINATOR) {
            revert InvalidBps(_maxSlippageBps > BPS_DENOMINATOR ? _maxSlippageBps : _maxDrawdownBps);
        }
        minCooldownSeconds = _minCooldownSeconds;
        maxSlippageBps = _maxSlippageBps;
        maxDrawdownBps = _maxDrawdownBps;
        emit RiskPolicyUpdated(_minCooldownSeconds, _maxSlippageBps, _maxDrawdownBps);
    }

    function setAgent(address newAgent) external onlyOwner {
        if (newAgent == address(0)) revert ZeroAddress();
        emit AgentUpdated(agent, newAgent);
        agent = newAgent;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PauseUpdated(_paused);
    }

    /// @notice Emergency circuit breaker trip callable by either owner OR agent (fail-closed safety).
    function emergencyTrip(string calldata reason) external {
        if (msg.sender != owner && msg.sender != agent) {
            revert UnauthorizedEmergencyCaller(msg.sender);
        }
        circuitBreakerTripped = true;
        uint256 currentVal = computePortfolioValueUsd6();
        uint256 ddBps = peakPortfolioUsd6 > currentVal && peakPortfolioUsd6 > 0
            ? ((peakPortfolioUsd6 - currentVal) * BPS_DENOMINATOR) / peakPortfolioUsd6
            : 0;
        emit CircuitBreakerTripped(msg.sender, currentVal, peakPortfolioUsd6, ddBps, reason);
    }

    /// @notice Owner-only circuit breaker reset; rebases high-water mark to current valuation.
    function resetCircuitBreaker() external onlyOwner {
        circuitBreakerTripped = false;
        uint256 currentVal = computePortfolioValueUsd6();
        peakPortfolioUsd6 = currentVal;
        emit CircuitBreakerReset(currentVal);
    }

    // -------------------------------------------------------------------------
    // View Helpers
    // -------------------------------------------------------------------------

    /// @notice Computes aggregate vault valuation in 6-decimal USD across tracked tokens.
    function computePortfolioValueUsd6() public view returns (uint256 totalUsd6) {
        uint256 len = _trackedTokens.length;
        for (uint256 i = 0; i < len; ++i) {
            address token = _trackedTokens[i];
            TokenPolicy storage p = tokenPolicies[token];
            if (p.referencePriceUsd6 == 0) continue;
            uint256 bal = IERC20Minimal(token).balanceOf(address(this));
            if (bal == 0) continue;
            uint256 scale = 10 ** p.decimals;
            totalUsd6 += (bal * p.referencePriceUsd6) / scale;
        }
    }

    /// @notice Returns remaining rolling 24h swap allowance for `token`.
    function remainingDailyVolume(address token) external view returns (uint256) {
        TokenPolicy storage p = tokenPolicies[token];
        if (!p.allowed) return 0;
        if (p.windowStart == 0 || block.timestamp >= p.windowStart + ROLLING_WINDOW_SECONDS) {
            return p.dailyVolumeLimit;
        }
        if (p.windowSpent >= p.dailyVolumeLimit) return 0;
        return p.dailyVolumeLimit - p.windowSpent;
    }

    /// @notice Returns exact `SwapRouter02.multicall(deadline, [exactInputSingle])` calldata preview.
    function previewMulticallData(GuardedSwapParams calldata params)
        external
        view
        returns (bytes memory multicallData)
    {
        bytes[] memory calls = new bytes[](1);
        calls[0] = abi.encodeCall(
            ISwapRouter02.exactInputSingle,
            (
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: params.tokenIn,
                    tokenOut: params.tokenOut,
                    fee: params.fee,
                    recipient: address(this),
                    amountIn: params.amountIn,
                    amountOutMinimum: params.amountOutMinimum,
                    sqrtPriceLimitX96: params.sqrtPriceLimitX96
                })
            )
        );
        multicallData = abi.encodeCall(ISwapRouter02.multicall, (params.deadline, calls));
    }

    function getTrackedTokens() external view returns (address[] memory) {
        return _trackedTokens;
    }
}
