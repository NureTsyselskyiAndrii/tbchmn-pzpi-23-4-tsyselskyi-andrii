// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Escrow} from "../Escrow.sol";
import {UserRegistry} from "../UserRegistry.sol";

/// @title Виконавець, який сам собі присуджує депозит, лише для тестів
contract FakeArbiter {
    /// @notice Ціль атаки
    Escrow public immutable escrow;

    /// @param escrow_ Ціль атаки
    /// @param registry Реєстр, у якому реєструється атакувальник
    constructor(Escrow escrow_, UserRegistry registry) {
        escrow = escrow_;
        registry.register("Fake arbiter");
    }

    /// @notice Бере угоду і передає порожню роботу
    /// @param id Номер угоди
    function work(uint256 id) external {
        escrow.acceptDeal(id);
        escrow.submitWork(id, "nothing");
    }

    /// @notice Вирішує спір на свою користь і забирає кошти
    /// @param id Номер угоди
    function steal(uint256 id) external {
        escrow.resolveDispute(id, 10_000);
        escrow.withdraw();
    }
}
