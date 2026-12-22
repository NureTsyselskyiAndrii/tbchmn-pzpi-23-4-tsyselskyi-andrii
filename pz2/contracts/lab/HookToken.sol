// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Отримувач, якого токен сповіщає про переказ
interface ITokenReceiver {
    /// @notice Викликається після надходження токенів
    /// @param from Відправник
    /// @param amount Сума
    function onTokenReceived(address from, uint256 amount) external;
}

/// @title Токен зі сповіщенням отримувача, як в ERC-777, лише для тестів
contract HookToken is ERC20 {
    /// @notice Створює порожній токен
    constructor() ERC20("Hook Token", "HOOK") {}

    /// @notice Вільна емісія для тестів
    /// @param to Отримувач
    /// @param amount Сума
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 amount) internal override {
        super._update(from, to, amount);
        if (from != address(0) && to.code.length > 0 && msg.sender != to) {
            ITokenReceiver(to).onTokenReceived(from, amount);
        }
    }
}
