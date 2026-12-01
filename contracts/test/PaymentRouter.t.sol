// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {PaymentRouter} from "../src/PaymentRouter.sol";

/// @dev Charges a 1% fee on every transfer, so the recipient gets less than `amount`.
contract FeeOnTransferToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 value) external {
        balanceOf[to] += value;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value;
        balanceOf[from] -= value;
        balanceOf[to] += value - value / 100;
        return true;
    }
}

/// @dev Reports success without moving any balance.
contract SilentFailToken {
    function balanceOf(address) external pure returns (uint256) {
        return 0;
    }

    function transferFrom(address, address, uint256) external pure returns (bool) {
        return false;
    }
}

contract PaymentRouterTest is Test {
    event PaymentReceived(bytes32 indexed orderReference, address indexed payer, uint256 amount);

    MockUSDC internal usdc;
    PaymentRouter internal router;

    address internal merchant = makeAddr("merchant");
    uint256 internal payerKey = 0xA11CE;
    address internal payer = vm.addr(payerKey);
    bytes32 internal constant ORDER = keccak256("order-1");

    function setUp() public {
        usdc = new MockUSDC();
        router = new PaymentRouter(address(usdc), merchant);
        usdc.mint(payer, 1_000e6);
    }

    function test_Pay_MovesFundsToMerchantAndEmitsEvent() public {
        vm.startPrank(payer);
        usdc.approve(address(router), 10e6);

        vm.expectEmit(true, true, false, true, address(router));
        emit PaymentReceived(ORDER, payer, 10e6);
        router.pay(ORDER, 10e6);
        vm.stopPrank();

        assertEq(usdc.balanceOf(merchant), 10e6);
        assertEq(usdc.balanceOf(payer), 990e6);
        assertEq(usdc.balanceOf(address(router)), 0, "router must never hold funds");
    }

    function test_PayWithPermit_SingleSignature() public {
        (uint8 v, bytes32 r, bytes32 s, uint256 deadline) = _signPermit(10e6);

        vm.expectEmit(true, true, false, true, address(router));
        emit PaymentReceived(ORDER, payer, 10e6);
        vm.prank(payer);
        router.payWithPermit(ORDER, 10e6, deadline, v, r, s);

        assertEq(usdc.balanceOf(merchant), 10e6);
        assertEq(usdc.allowance(payer, address(router)), 0);
    }

    function test_PayWithPermit_StillPaysWhenPermitWasFrontRun() public {
        (uint8 v, bytes32 r, bytes32 s, uint256 deadline) = _signPermit(10e6);
        // Someone copies the signature from the mempool and submits the permit first.
        usdc.permit(payer, address(router), 10e6, deadline, v, r, s);

        vm.prank(payer);
        router.payWithPermit(ORDER, 10e6, deadline, v, r, s);
        assertEq(usdc.balanceOf(merchant), 10e6);
    }

    function test_PayWithPermit_RevertsWithoutAllowanceWhenSignatureIsInvalid() public {
        (uint8 v, bytes32 r, bytes32 s, uint256 deadline) = _signPermit(10e6);

        vm.prank(payer);
        vm.expectRevert(MockUSDC.InsufficientAllowance.selector);
        router.payWithPermit(ORDER, 11e6, deadline, v, r, s);
    }

    function test_RevertWhen_ReferenceIsZero() public {
        vm.prank(payer);
        vm.expectRevert(PaymentRouter.InvalidPayment.selector);
        router.pay(bytes32(0), 1e6);
    }

    function test_RevertWhen_AmountIsZero() public {
        vm.prank(payer);
        vm.expectRevert(PaymentRouter.InvalidPayment.selector);
        router.pay(ORDER, 0);
    }

    function test_RevertWhen_MerchantPaysItself() public {
        usdc.mint(merchant, 10e6);
        vm.startPrank(merchant);
        usdc.approve(address(router), 10e6);
        vm.expectRevert(PaymentRouter.InvalidPayment.selector);
        router.pay(ORDER, 10e6);
        vm.stopPrank();
    }

    function test_RevertWhen_TokenTakesAFee() public {
        FeeOnTransferToken feeToken = new FeeOnTransferToken();
        PaymentRouter feeRouter = new PaymentRouter(address(feeToken), merchant);
        feeToken.mint(payer, 100e6);

        vm.startPrank(payer);
        feeToken.approve(address(feeRouter), 100e6);
        vm.expectRevert(PaymentRouter.IncorrectCredit.selector);
        feeRouter.pay(ORDER, 100e6);
        vm.stopPrank();
    }

    function test_RevertWhen_TransferReturnsFalse() public {
        PaymentRouter badRouter = new PaymentRouter(address(new SilentFailToken()), merchant);
        vm.prank(payer);
        vm.expectRevert(PaymentRouter.TransferFailed.selector);
        badRouter.pay(ORDER, 1e6);
    }

    function test_RevertWhen_ConfiguredWithoutToken() public {
        vm.expectRevert(PaymentRouter.InvalidConfiguration.selector);
        new PaymentRouter(makeAddr("not-a-contract"), merchant);

        vm.expectRevert(PaymentRouter.InvalidConfiguration.selector);
        new PaymentRouter(address(usdc), address(0));
    }

    function testFuzz_Pay_CreditsExactAmount(bytes32 orderReference, uint256 amount) public {
        vm.assume(orderReference != bytes32(0));
        amount = bound(amount, 1, 1_000e6);

        vm.startPrank(payer);
        usdc.approve(address(router), amount);
        router.pay(orderReference, amount);
        vm.stopPrank();

        assertEq(usdc.balanceOf(merchant), amount);
        assertEq(usdc.balanceOf(payer) + usdc.balanceOf(merchant), 1_000e6);
    }

    function _signPermit(uint256 value) internal view returns (uint8 v, bytes32 r, bytes32 s, uint256 deadline) {
        deadline = block.timestamp + 1 hours;
        bytes32 structHash =
            keccak256(abi.encode(usdc.PERMIT_TYPEHASH(), payer, address(router), value, usdc.nonces(payer), deadline));
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", usdc.DOMAIN_SEPARATOR(), structHash));
        (v, r, s) = vm.sign(payerKey, digest);
    }
}
