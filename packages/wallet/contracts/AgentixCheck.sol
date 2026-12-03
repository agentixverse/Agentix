// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @title AgentixCheck
/// @notice Stateless on-chain post-condition checker for atomic swap batches.
///         Holds no funds and no privileges. Uses EIP-1153 transient storage
///         keyed by (msg.sender, token) with a separate "set" flag slot and
///         single-use consumption on assertMinDelta.
contract AgentixCheck {
    error SnapshotAlreadySet(address account, address token);
    error SnapshotNotSet(address account, address token);
    error AllowanceNotZero(address token, address spender, uint256 allowance);
    error MinDeltaNotMet(address token, uint256 beforeBalance, uint256 afterBalance, uint256 minDelta);

    function _slots(address account, address token) private pure returns (bytes32 valSlot, bytes32 setSlot) {
        valSlot = keccak256(abi.encode(account, token));
        setSlot = keccak256(abi.encode(account, token, uint256(1)));
    }

    function _balanceOf(address account, address token) private view returns (uint256) {
        if (token == address(0)) {
            return account.balance;
        }
        return IERC20Minimal(token).balanceOf(account);
    }

    /// @notice Record the caller's current balance of `token` (address(0) for native coin).
    ///         Reverts if a snapshot for (msg.sender, token) is already active in this tx.
    function snapshot(address token) external {
        (bytes32 valSlot, bytes32 setSlot) = _slots(msg.sender, token);
        uint256 isSet;
        assembly {
            isSet := tload(setSlot)
        }
        if (isSet != 0) {
            revert SnapshotAlreadySet(msg.sender, token);
        }

        uint256 bal = _balanceOf(msg.sender, token);
        assembly {
            tstore(valSlot, bal)
            tstore(setSlot, 1)
        }
    }

    /// @notice Assert that `msg.sender`'s allowance for `spender` on `token` is zero.
    ///         Catches tokens whose `approve(spender, 0)` silently returns `false`.
    function assertAllowanceZero(address token, address spender) external view {
        uint256 current = IERC20Minimal(token).allowance(msg.sender, spender);
        if (current != 0) {
            revert AllowanceNotZero(token, spender, current);
        }
    }

    /// @notice Assert that `msg.sender`'s balance of `token` increased by at least `minDelta`
    ///         since `snapshot(token)`, and clear the snapshot (single-use consumption).
    function assertMinDelta(address token, uint256 minDelta) external {
        (bytes32 valSlot, bytes32 setSlot) = _slots(msg.sender, token);
        uint256 isSet;
        uint256 beforeBal;
        assembly {
            isSet := tload(setSlot)
            beforeBal := tload(valSlot)
        }
        if (isSet == 0) {
            revert SnapshotNotSet(msg.sender, token);
        }

        // Clear both slots immediately (single-use consumption for ERC-4337 multi-UserOp safety)
        assembly {
            tstore(setSlot, 0)
            tstore(valSlot, 0)
        }

        uint256 afterBal = _balanceOf(msg.sender, token);
        if (afterBal < beforeBal || afterBal - beforeBal < minDelta) {
            revert MinDeltaNotMet(token, beforeBal, afterBal, minDelta);
        }
    }
}
