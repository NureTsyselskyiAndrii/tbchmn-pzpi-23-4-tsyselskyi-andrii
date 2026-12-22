// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Escrow} from "../Escrow.sol";
import {IUserRegistry} from "../interfaces/IUserRegistry.sol";

/// @title Навмисно вразлива копія, лише для тестів
/// @notice withdraw переказує кошти до зміни стану, resolveDispute не перевіряє роль
contract VulnerableEscrow is Escrow {
    using SafeERC20 for IERC20;

    /// @notice Параметри такі самі, як у Escrow
    constructor(address admin, IERC20 token_, IUserRegistry registry_, address treasury_, uint16 feeBps_)
        Escrow(admin, token_, registry_, treasury_, feeBps_)
    {}

    /// @notice Вразливість: зовнішній виклик перед обнуленням балансу
    function withdraw() external override {
        uint256 amount = withdrawable[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        token.safeTransfer(msg.sender, amount);
        withdrawable[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Вразливість: немає перевірки ролі арбітра
    /// @param id Номер угоди
    /// @param contractorBps Частка виконавця
    function resolveDispute(uint256 id, uint256 contractorBps) external override {
        Deal storage deal = _inState(id, State.Disputed);
        _resolve(id, deal, contractorBps);
    }
}
