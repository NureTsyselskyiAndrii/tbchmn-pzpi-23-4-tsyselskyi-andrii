// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IUserRegistry} from "./interfaces/IUserRegistry.sol";

/// @title Реєстр замовників і виконавців
/// @notice Зберігає профілі та репутацію, яку змінює лише контракт угод
contract UserRegistry is IUserRegistry, AccessControl {
    /// @notice Роль контракту угод
    bytes32 public constant ESCROW_ROLE = keccak256("ESCROW_ROLE");
    /// @notice Найбільша довжина імені в байтах
    uint256 public constant MAX_NAME_LENGTH = 64;
    /// @notice Найбільша кількість записів в одній відповіді
    uint256 public constant MAX_PAGE = 50;
    /// @notice Початкова репутація
    uint16 public constant START_REPUTATION = 100;
    /// @notice Найбільша репутація
    uint16 public constant MAX_REPUTATION = 1000;
    /// @notice Приріст за успішну угоду
    uint16 public constant REWARD = 10;
    /// @notice Зменшення за порушення
    uint16 public constant PENALTY = 30;

    /// @notice Профіль користувача
    struct Profile {
        string name;
        uint40 registeredAt;
        uint32 succeeded;
        uint32 failed;
        uint16 reputation;
    }

    mapping(address user => Profile profile) private _profiles;
    address[] private _users;

    /// @notice Користувача вже зареєстровано
    error AlreadyRegistered(address user);
    /// @notice Користувача не зареєстровано
    error NotRegistered(address user);
    /// @notice Ім'я порожнє або задовге
    error InvalidName();
    /// @notice Розмір сторінки поза межами від 1 до MAX_PAGE
    error InvalidPageSize(uint256 size);

    /// @notice Зареєстровано користувача
    event UserRegistered(address indexed user, string name);
    /// @notice Змінено репутацію
    event ReputationChanged(address indexed user, Outcome outcome, uint16 reputation);

    /// @param admin Адміністратор реєстру
    constructor(address admin) {
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Реєструє викликача
    /// @param name Ім'я, яке бачитимуть інші
    function register(string calldata name) external {
        if (_profiles[msg.sender].registeredAt != 0) revert AlreadyRegistered(msg.sender);
        if (bytes(name).length == 0 || bytes(name).length > MAX_NAME_LENGTH) revert InvalidName();
        _profiles[msg.sender] = Profile(name, uint40(block.timestamp), 0, 0, START_REPUTATION);
        _users.push(msg.sender);
        emit UserRegistered(msg.sender, name);
    }

    /// @inheritdoc IUserRegistry
    function recordOutcome(address user, Outcome outcome) external onlyRole(ESCROW_ROLE) {
        Profile storage profile = _profiles[user];
        if (profile.registeredAt == 0) revert NotRegistered(user);
        uint16 reputation = profile.reputation;
        if (outcome == Outcome.Success) {
            profile.succeeded++;
            reputation = uint16(Math.min(uint256(reputation) + REWARD, MAX_REPUTATION));
        } else {
            profile.failed++;
            reputation = uint16(Math.saturatingSub(reputation, PENALTY));
        }
        profile.reputation = reputation;
        emit ReputationChanged(user, outcome, reputation);
    }

    /// @inheritdoc IUserRegistry
    function isRegistered(address user) external view returns (bool) {
        return _profiles[user].registeredAt != 0;
    }

    /// @notice Повертає профіль
    /// @param user Адреса користувача
    function profileOf(address user) external view returns (Profile memory) {
        if (_profiles[user].registeredAt == 0) revert NotRegistered(user);
        return _profiles[user];
    }

    /// @notice Кількість користувачів
    function userCount() external view returns (uint256) {
        return _users.length;
    }

    /// @notice Повертає сторінку списку користувачів
    /// @param offset Скільки записів пропустити
    /// @param limit Розмір сторінки
    function getUsers(uint256 offset, uint256 limit)
        external
        view
        returns (address[] memory users, Profile[] memory profiles)
    {
        if (limit == 0 || limit > MAX_PAGE) revert InvalidPageSize(limit);
        uint256 total = _users.length;
        uint256 size = 0;
        if (offset < total) size = Math.min(total - offset, limit);
        users = new address[](size);
        profiles = new Profile[](size);
        for (uint256 i = 0; i < size; i++) {
            users[i] = _users[offset + i];
            profiles[i] = _profiles[users[i]];
        }
    }
}
