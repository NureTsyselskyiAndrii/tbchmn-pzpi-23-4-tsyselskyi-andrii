// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Реєстр користувачів з репутацією
interface IUserRegistry {
    /// @notice Наслідок угоди для репутації учасника
    enum Outcome {
        Success,
        Failure
    }

    /// @notice Чи зареєстрований користувач
    /// @param user Адреса користувача
    function isRegistered(address user) external view returns (bool);

    /// @notice Записує наслідок угоди
    /// @param user Адреса учасника
    /// @param outcome Успіх або порушення
    function recordOutcome(address user, Outcome outcome) external;
}
