// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal batch executor simulating an EIP-7702 delegate or ERC-4337 smart account.
contract TestBatchAccount {
    struct BatchCall {
        address to;
        uint256 value;
        bytes data;
    }

    receive() external payable {}

    function executeBatch(BatchCall[] calldata calls) external payable {
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

/// @notice Minimal mock ERC-20 with optional silent-fail approve(spender, 0).
contract TestMockERC20 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public silentFailZeroApprove;

    constructor(bool _silentFailZeroApprove) {
        silentFailZeroApprove = _silentFailZeroApprove;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        if (silentFailZeroApprove && amount == 0) {
            return false;
        }
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "insufficient");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// @notice Mock swapper that sends ERC-20 or native coin back to msg.sender.
contract TestMockSwapper {
    receive() external payable {}

    function sendErc20(address token, uint256 amount) external {
        require(TestMockERC20(token).transfer(msg.sender, amount), "transfer failed");
    }

    function sendNative(uint256 amount) external {
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "native send failed");
    }
}

/// @notice Minimal ERC-7821 / EIP-7702 atomic batch delegate (mode 0x0100..00 = revert on any inner failure).
contract Minimal7821Delegate {
    bytes32 public constant BATCHED_CALL_MODE =
        0x0100000000000000000000000000000000000000000000000000000000000000;

    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    error Unauthorized();
    error UnsupportedExecutionMode(bytes32 mode);

    receive() external payable {}

    function supportsExecutionMode(bytes32 mode) external pure returns (bool) {
        return mode == BATCHED_CALL_MODE;
    }

    function execute(bytes32 mode, bytes calldata executionData) external payable {
        if (msg.sender != address(this)) revert Unauthorized();
        if (mode != BATCHED_CALL_MODE) revert UnsupportedExecutionMode(mode);
        Call[] memory calls = abi.decode(executionData, (Call[]));
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory ret) = calls[i].to.call{value: calls[i].value}(calls[i].data);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

/// @notice Standard ERC-20 test token with configurable decimals and standard Transfer/Approval events.
contract TestStandardERC20 {
    uint8 public immutable decimals;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(uint8 _decimals) {
        decimals = _decimals;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "insufficient");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        emit Transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "allowance");
        require(balanceOf[from] >= amount, "insufficient");
        allowance[from][msg.sender] = allowed - amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
        return true;
    }
}

/// @notice Minimal DEX router for Anvil E2E tests: pulls tokenIn (or native msg.value) and sends tokenOut.
contract TestDexRouter {
    receive() external payable {}

    function swap(address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut) external payable {
        if (tokenIn == address(0)) {
            require(msg.value == amountIn, "bad native amountIn");
        } else {
            require(TestStandardERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn), "transferFrom failed");
        }
        if (tokenOut == address(0)) {
            (bool ok, ) = msg.sender.call{value: amountOut}("");
            require(ok, "native payout failed");
        } else {
            require(TestStandardERC20(tokenOut).transfer(msg.sender, amountOut), "payout failed");
        }
    }
}
