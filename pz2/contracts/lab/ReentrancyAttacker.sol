// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Escrow} from "../Escrow.sol";
import {UserRegistry} from "../UserRegistry.sol";
import {ITokenReceiver} from "./HookToken.sol";

/// @title Атакувальник повторним входом, лише для тестів
contract ReentrancyAttacker is ITokenReceiver {
    /// @notice Ціль атаки
    Escrow public immutable escrow;
    /// @notice Скільки разів вдалося увійти повторно
    uint256 public reentered;

    /// @param escrow_ Ціль атаки
    /// @param registry Реєстр, у якому реєструється атакувальник
    constructor(Escrow escrow_, UserRegistry registry) {
        escrow = escrow_;
        registry.register("Attacker");
    }

    /// @notice Створює і скасовує угоду, щоб отримати законне право на виплату, а потім краде решту
    /// @param contractor Будь-який зареєстрований користувач
    /// @param amount Власний внесок атакувальника
    function attack(address contractor, uint256 amount) external {
        escrow.token().approve(address(escrow), amount);
        uint256 id = escrow.createDeal(contractor, amount, block.timestamp + 1 days, "bait");
        escrow.cancelDeal(id);
        escrow.withdraw();
    }

    /// @inheritdoc ITokenReceiver
    function onTokenReceived(address from, uint256 amount) external {
        IERC20 token = escrow.token();
        if (from != address(escrow) || token.balanceOf(address(escrow)) < amount) return;
        try escrow.withdraw() {
            reentered++;
        } catch {}
    }
}
