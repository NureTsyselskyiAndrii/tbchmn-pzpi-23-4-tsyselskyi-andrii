// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title Платіжний токен для угод
/// @notice Токен ERC-20 з емісією за роллю та роздачею невеликих сум для тестової мережі
contract PaymentToken is ERC20, AccessControl {
    /// @notice Роль, яка дозволяє емісію
    bytes32 public constant MINTER_ROLE = keccak256("MINTER_ROLE");
    /// @notice Сума однієї роздачі
    uint256 public constant FAUCET_AMOUNT = 1_000 ether;
    /// @notice Мінімальний час між роздачами одній адресі
    uint256 public constant FAUCET_INTERVAL = 1 days;

    /// @notice Коли адреса знову зможе отримати токени
    mapping(address user => uint256 time) public nextFaucetAt;

    /// @notice Роздачу використано зарано
    error FaucetNotReady(uint256 availableAt);

    /// @notice Користувач отримав тестові токени
    event FaucetUsed(address indexed user, uint256 amount, uint256 nextAt);

    /// @param admin Адміністратор, який також може випускати токени
    constructor(address admin) ERC20("Service Token", "SRV") {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MINTER_ROLE, admin);
    }

    /// @notice Випускає токени
    /// @param to Отримувач
    /// @param amount Сума
    function mint(address to, uint256 amount) external onlyRole(MINTER_ROLE) {
        _mint(to, amount);
    }

    /// @notice Видає тестові токени викликачу, не частіше ніж раз на добу
    function faucet() external {
        uint256 availableAt = nextFaucetAt[msg.sender];
        if (block.timestamp < availableAt) revert FaucetNotReady(availableAt);
        uint256 nextAt = block.timestamp + FAUCET_INTERVAL;
        nextFaucetAt[msg.sender] = nextAt;
        emit FaucetUsed(msg.sender, FAUCET_AMOUNT, nextAt);
        _mint(msg.sender, FAUCET_AMOUNT);
    }
}
