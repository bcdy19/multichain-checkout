// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20Payment {
    function balanceOf(address account) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IERC20Permit {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external;
}

/// @title PaymentRouter
/// @notice Moves a stablecoin payment from the payer straight to the merchant and tags it with an order reference.
/// @dev The router never holds funds. The off-chain indexer trusts only `PaymentReceived` events emitted by this
///      contract, so the event is emitted only after the merchant's balance grew by exactly `amount`.
contract PaymentRouter {
    IERC20Payment public immutable token;
    address public immutable recipient;

    event PaymentReceived(bytes32 indexed orderReference, address indexed payer, uint256 amount);

    error InvalidConfiguration();
    error InvalidPayment();
    error IncorrectCredit();
    error TransferFailed();

    constructor(address tokenAddress, address recipientAddress) {
        if (tokenAddress.code.length == 0 || recipientAddress == address(0)) revert InvalidConfiguration();
        token = IERC20Payment(tokenAddress);
        recipient = recipientAddress;
    }

    /// @notice Pays an order using an allowance the payer granted beforehand.
    function pay(bytes32 orderReference, uint256 amount) external {
        _pay(orderReference, amount);
    }

    /// @notice Pays an order with an EIP-2612 permit so the payer signs once instead of approve + pay.
    /// @dev The permit call is wrapped in try/catch: anyone who sees the signature in the mempool can submit the
    ///      permit first, which would otherwise make this call revert even though the allowance now exists.
    function payWithPermit(bytes32 orderReference, uint256 amount, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external
    {
        try IERC20Permit(address(token)).permit(msg.sender, address(this), amount, deadline, v, r, s) {} catch {}
        _pay(orderReference, amount);
    }

    function _pay(bytes32 orderReference, uint256 amount) private {
        if (orderReference == bytes32(0) || amount == 0 || msg.sender == recipient) revert InvalidPayment();

        uint256 previousBalance = token.balanceOf(recipient);
        if (!token.transferFrom(msg.sender, recipient, amount)) revert TransferFailed();
        uint256 newBalance = token.balanceOf(recipient);
        // Rejects fee-on-transfer or otherwise misbehaving tokens: the event must describe what the merchant received.
        if (newBalance < previousBalance || newBalance - previousBalance != amount) revert IncorrectCredit();

        emit PaymentReceived(orderReference, msg.sender, amount);
    }
}
