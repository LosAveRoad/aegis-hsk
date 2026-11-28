// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AegisSettlementLedger
/// @author AegisHSK Team
/// @notice On-chain A2A x402 v2 & HSP Agentic Payment mandate verification and settlement audit ledger
///         for HashKey Chain (`eip155:177` / `eip155:133`) & Ethereum Sepolia (`eip155:11155111`).
/// @dev Verifies buyer-agent EIP-712 `PaymentMandate` signatures on-chain (with EIP-2 low-s malleability
///      guard), prevents nonce/order replay, enforces per-buyer single-payment & rolling 24h budget caps
///      plus optional payee allowlists, and emits Blockscout-indexed audit trails compatible with both
///      EIP-3009 (`TransferWithAuthorization`) and Uniswap Permit2 (`PermitWitnessTransferFrom`).
contract AegisSettlementLedger {
    // -------------------------------------------------------------------------
    // Constants (EIP-712 & EIP-2)
    // -------------------------------------------------------------------------
    uint8 public constant SCHEME_EIP3009 = 0;
    uint8 public constant SCHEME_PERMIT2 = 1;
    uint256 public constant ROLLING_WINDOW_SECONDS = 1 days;

    // secp256k1n / 2 (EIP-2 malleability boundary)
    uint256 private constant SECP256K1N_HALF =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    bytes32 public constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );

    bytes32 public constant PAYMENT_MANDATE_TYPEHASH = keccak256(
        "PaymentMandate(bytes32 orderId,address buyer,address seller,address token,uint256 amount,bytes32 paymentHash,uint8 scheme,uint256 validAfter,uint256 validBefore,uint256 nonce)"
    );

    bytes32 private constant NAME_HASH = keccak256("AegisSettlementLedger");
    bytes32 private constant VERSION_HASH = keccak256("1");

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------
    struct PaymentMandate {
        bytes32 orderId;      // keccak256(bytes(hspOrderId))
        address buyer;        // AI buyer agent EOA that signed the EIP-712 mandate
        address seller;       // Allowlisted merchant/service agent address
        address token;        // Settlement stablecoin (USDT / USDC.e / Sepolia USDC)
        uint256 amount;       // Atomic units (e.g., 2_500_000 = 2.50 USDT)
        bytes32 paymentHash;  // EIP-3009 authorization digest OR Permit2 witness digest
        uint8 scheme;         // 0 = EIP-3009, 1 = Permit2
        uint256 validAfter;   // Inclusive lower timestamp bound
        uint256 validBefore;  // Inclusive upper timestamp bound
        uint256 nonce;        // Unique buyer nonce
    }

    struct AgentPolicy {
        uint256 maxSinglePayment;
        uint256 dailyBudget;
        uint256 windowStart;
        uint256 windowSpent;
        bool allowlistRequired;
        bool active;
    }

    struct SettlementReceipt {
        bytes32 orderId;
        address buyer;
        address seller;
        address token;
        uint256 amount;
        bytes32 paymentHash;
        bytes32 hspTxRef;
        uint8 scheme;
        uint64 settledAt;
        address relayer;
    }

    // -------------------------------------------------------------------------
    // Storage
    // -------------------------------------------------------------------------
    mapping(address => AgentPolicy) public agentPolicies;
    mapping(address => mapping(address => bool)) public allowedPayees;
    mapping(address => mapping(uint256 => bool)) public usedNonces;
    mapping(bytes32 => bool) public settledOrders;
    mapping(bytes32 => SettlementReceipt) private _receipts;
    uint256 public totalSettlements;

    // -------------------------------------------------------------------------
    // Events (Indexed for HashKey Blockscout)
    // -------------------------------------------------------------------------
    event PolicyUpdated(
        address indexed buyer,
        uint256 maxSinglePayment,
        uint256 dailyBudget,
        bool allowlistRequired,
        bool active
    );
    event PayeeAllowlistUpdated(address indexed buyer, address indexed payee, bool allowed);
    event MandateRevoked(address indexed buyer, uint256 indexed nonce);
    event MandateSettled(
        bytes32 indexed orderId,
        address indexed buyer,
        address indexed seller,
        address token,
        uint256 amount,
        uint8 scheme,
        bytes32 paymentHash,
        bytes32 hspTxRef,
        uint256 nonce
    );

    // -------------------------------------------------------------------------
    // Custom Errors
    // -------------------------------------------------------------------------
    error ZeroAddress();
    error ZeroAmount();
    error InvalidScheme(uint8 scheme);
    error MandateNotYetValid(uint256 validAfter, uint256 currentTimestamp);
    error MandateExpired(uint256 validBefore, uint256 currentTimestamp);
    error OrderAlreadySettled(bytes32 orderId);
    error NonceAlreadyUsed(address buyer, uint256 nonce);
    error InvalidSignatureLength(uint256 length);
    error InvalidSignatureS();
    error InvalidSignatureV(uint8 v);
    error InvalidSigner(address recovered, address expectedBuyer);
    error SinglePaymentLimitExceeded(uint256 amount, uint256 maxSinglePayment);
    error DailyBudgetExceeded(uint256 projectedSpent, uint256 dailyBudget);
    error PayeeNotAllowlisted(address buyer, address seller);
    error InvalidBudgetBounds();

    // -------------------------------------------------------------------------
    // Policy Management (Self-Sovereign per Buyer Agent)
    // -------------------------------------------------------------------------

    /// @notice Configure on-chain spending guardrails for `msg.sender` buyer agent.
    function setPolicy(
        uint256 maxSinglePayment,
        uint256 dailyBudget,
        bool allowlistRequired,
        bool active
    ) external {
        if (active && (maxSinglePayment == 0 || dailyBudget == 0 || maxSinglePayment > dailyBudget)) {
            revert InvalidBudgetBounds();
        }
        AgentPolicy storage p = agentPolicies[msg.sender];
        p.maxSinglePayment = maxSinglePayment;
        p.dailyBudget = dailyBudget;
        p.allowlistRequired = allowlistRequired;
        p.active = active;

        emit PolicyUpdated(msg.sender, maxSinglePayment, dailyBudget, allowlistRequired, active);
    }

    /// @notice Allow or revoke a specific seller/payee address for `msg.sender`.
    function setPayeeAllowlist(address payee, bool allowed) external {
        if (payee == address(0)) revert ZeroAddress();
        allowedPayees[msg.sender][payee] = allowed;
        emit PayeeAllowlistUpdated(msg.sender, payee, allowed);
    }

    /// @notice Cancel an unused nonce on-chain so any signed mandate with that nonce cannot be settled.
    function revokeNonce(uint256 nonce) external {
        if (usedNonces[msg.sender][nonce]) revert NonceAlreadyUsed(msg.sender, nonce);
        usedNonces[msg.sender][nonce] = true;
        emit MandateRevoked(msg.sender, nonce);
    }

    // -------------------------------------------------------------------------
    // EIP-712 Settlement Verification & Audit Recording (Track 2 Core)
    // -------------------------------------------------------------------------

    /// @notice Verify a buyer-signed EIP-712 `PaymentMandate`, enforce on-chain spending policy,
    ///         consume the nonce, and record an immutable Blockscout-auditable settlement receipt.
    /// @param mandate The EIP-712 PaymentMandate matching x402 v2 + HSP order metadata.
    /// @param signature 65-byte ECDSA signature (`r || s || v`) produced by `mandate.buyer`.
    /// @param hspTxRef Hash of the HSP facilitator settlement tx or receipt reference.
    function settleMandate(
        PaymentMandate calldata mandate,
        bytes calldata signature,
        bytes32 hspTxRef
    ) external returns (bytes32 digest) {
        if (mandate.buyer == address(0) || mandate.seller == address(0) || mandate.token == address(0)) {
            revert ZeroAddress();
        }
        if (mandate.amount == 0) revert ZeroAmount();
        if (mandate.scheme > SCHEME_PERMIT2) revert InvalidScheme(mandate.scheme);
        if (block.timestamp < mandate.validAfter) {
            revert MandateNotYetValid(mandate.validAfter, block.timestamp);
        }
        if (block.timestamp > mandate.validBefore) {
            revert MandateExpired(mandate.validBefore, block.timestamp);
        }
        if (settledOrders[mandate.orderId]) revert OrderAlreadySettled(mandate.orderId);
        if (usedNonces[mandate.buyer][mandate.nonce]) {
            revert NonceAlreadyUsed(mandate.buyer, mandate.nonce);
        }

        // 1. Cryptographic EIP-712 signature verification
        digest = hashMandate(mandate);
        address recovered = _recoverSigner(digest, signature);
        if (recovered == address(0) || recovered != mandate.buyer) {
            revert InvalidSigner(recovered, mandate.buyer);
        }

        // 2. On-chain buyer budget & payee allowlist enforcement
        AgentPolicy storage policy = agentPolicies[mandate.buyer];
        if (policy.active) {
            if (mandate.amount > policy.maxSinglePayment) {
                revert SinglePaymentLimitExceeded(mandate.amount, policy.maxSinglePayment);
            }
            if (policy.allowlistRequired && !allowedPayees[mandate.buyer][mandate.seller]) {
                revert PayeeNotAllowlisted(mandate.buyer, mandate.seller);
            }
            if (policy.windowStart == 0 || block.timestamp >= policy.windowStart + ROLLING_WINDOW_SECONDS) {
                policy.windowStart = block.timestamp;
                policy.windowSpent = 0;
            }
            uint256 projected = policy.windowSpent + mandate.amount;
            if (projected > policy.dailyBudget) {
                revert DailyBudgetExceeded(projected, policy.dailyBudget);
            }
            policy.windowSpent = projected;
        }

        // 3. Replay protection & immutable receipt storage
        usedNonces[mandate.buyer][mandate.nonce] = true;
        settledOrders[mandate.orderId] = true;
        ++totalSettlements;

        _receipts[mandate.orderId] = SettlementReceipt({
            orderId: mandate.orderId,
            buyer: mandate.buyer,
            seller: mandate.seller,
            token: mandate.token,
            amount: mandate.amount,
            paymentHash: mandate.paymentHash,
            hspTxRef: hspTxRef,
            scheme: mandate.scheme,
            settledAt: uint64(block.timestamp),
            relayer: msg.sender
        });

        emit MandateSettled(
            mandate.orderId,
            mandate.buyer,
            mandate.seller,
            mandate.token,
            mandate.amount,
            mandate.scheme,
            mandate.paymentHash,
            hspTxRef,
            mandate.nonce
        );
    }

    // -------------------------------------------------------------------------
    // EIP-712 Hashing & View Helpers
    // -------------------------------------------------------------------------

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                NAME_HASH,
                VERSION_HASH,
                block.chainid,
                address(this)
            )
        );
    }

    function structHash(PaymentMandate calldata mandate) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                PAYMENT_MANDATE_TYPEHASH,
                mandate.orderId,
                mandate.buyer,
                mandate.seller,
                mandate.token,
                mandate.amount,
                mandate.paymentHash,
                mandate.scheme,
                mandate.validAfter,
                mandate.validBefore,
                mandate.nonce
            )
        );
    }

    function hashMandate(PaymentMandate calldata mandate) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash(mandate)));
    }

    function getReceipt(bytes32 orderId) external view returns (SettlementReceipt memory) {
        return _receipts[orderId];
    }

    function getRemainingDailyBudget(address buyer) external view returns (uint256) {
        AgentPolicy storage p = agentPolicies[buyer];
        if (!p.active) return type(uint256).max;
        if (p.windowStart == 0 || block.timestamp >= p.windowStart + ROLLING_WINDOW_SECONDS) {
            return p.dailyBudget;
        }
        if (p.windowSpent >= p.dailyBudget) return 0;
        return p.dailyBudget - p.windowSpent;
    }

    // -------------------------------------------------------------------------
    // Internal Signature Recovery (EIP-2 Low-S Protected)
    // -------------------------------------------------------------------------

    function _recoverSigner(bytes32 digest, bytes calldata signature) internal pure returns (address) {
        if (signature.length != 65) revert InvalidSignatureLength(signature.length);

        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) {
            v += 27;
        }
        if (v != 27 && v != 28) revert InvalidSignatureV(v);
        if (uint256(s) > SECP256K1N_HALF) revert InvalidSignatureS();

        return ecrecover(digest, v, r, s);
    }
}
