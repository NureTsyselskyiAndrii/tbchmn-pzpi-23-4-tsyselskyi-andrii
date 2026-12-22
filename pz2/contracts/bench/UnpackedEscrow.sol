// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Escrow} from "../Escrow.sol";
import {IUserRegistry} from "../interfaces/IUserRegistry.sol";

/// @title Угоди без пакування полів, лише для вимірювання газу
/// @notice Повторює перевірки createDeal, acceptDeal і submitWork з Escrow
contract UnpackedEscrow is Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice Кожне поле займає окремий слот
    struct Deal {
        address customer;
        address contractor;
        uint256 amount;
        uint256 deadline;
        uint256 timer;
        uint256 feeBps;
        Escrow.State state;
    }

    /// @notice Платіжний токен
    IERC20 public immutable token;
    /// @notice Реєстр користувачів
    IUserRegistry public immutable registry;
    /// @notice Комісія
    uint256 public feeBps = 100;
    /// @notice Кількість угод
    uint256 public dealCount;
    /// @notice Угоди
    mapping(uint256 id => Deal deal) public deals;

    /// @param token_ Платіжний токен
    /// @param registry_ Реєстр користувачів
    constructor(IERC20 token_, IUserRegistry registry_) {
        token = token_;
        registry = registry_;
    }

    /// @notice Створює угоду
    function createDeal(address contractor, uint256 amount, uint256 deadline, string calldata terms)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 id)
    {
        if (amount == 0 || amount > type(uint96).max) revert Escrow.InvalidAmount(amount);
        if (deadline <= block.timestamp || deadline > block.timestamp + 365 days) {
            revert Escrow.InvalidDeadline(deadline);
        }
        if (contractor == msg.sender) revert Escrow.SelfDeal();
        if (bytes(terms).length == 0 || bytes(terms).length > 512) revert Escrow.InvalidText();
        if (!registry.isRegistered(msg.sender)) revert Escrow.UserNotRegistered(msg.sender);
        if (!registry.isRegistered(contractor)) revert Escrow.UserNotRegistered(contractor);
        id = ++dealCount;
        deals[id] = Deal(msg.sender, contractor, amount, deadline, 0, feeBps, Escrow.State.Created);
        _saveTerms(id, terms);
        emit Escrow.DealCreated(id, msg.sender, contractor, amount, deadline, terms);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Приймає угоду
    function acceptDeal(uint256 id) external whenNotPaused {
        Deal storage deal = deals[id];
        if (deal.state != Escrow.State.Created) revert Escrow.WrongState(id, deal.state);
        if (msg.sender != deal.contractor) revert Escrow.NotParty(msg.sender);
        if (block.timestamp > deal.deadline) revert Escrow.TooLate(deal.deadline);
        deal.state = Escrow.State.Accepted;
        emit Escrow.DealAccepted(id);
    }

    /// @notice Передає роботу
    function submitWork(uint256 id, string calldata result) external {
        Deal storage deal = deals[id];
        if (deal.state != Escrow.State.Accepted) revert Escrow.WrongState(id, deal.state);
        if (msg.sender != deal.contractor) revert Escrow.NotParty(msg.sender);
        if (block.timestamp > deal.deadline) revert Escrow.TooLate(deal.deadline);
        if (bytes(result).length == 0 || bytes(result).length > 512) revert Escrow.InvalidText();
        uint256 reviewEndsAt = block.timestamp + 3 days;
        deal.state = Escrow.State.Submitted;
        deal.timer = reviewEndsAt;
        _saveResult(id, result);
        emit Escrow.WorkSubmitted(id, result, reviewEndsAt);
    }

    function _saveTerms(uint256 id, string calldata terms) internal virtual {}

    function _saveResult(uint256 id, string calldata result) internal virtual {}
}

/// @title Початкова версія: поля не упаковано, тексти лежать у сховищі
contract InitialEscrow is UnpackedEscrow {
    /// @notice Умови угод
    mapping(uint256 id => string text) public termsOf;
    /// @notice Результати робіт
    mapping(uint256 id => string text) public resultOf;

    /// @notice Параметри такі самі, як в UnpackedEscrow
    constructor(IERC20 token_, IUserRegistry registry_) UnpackedEscrow(token_, registry_) {}

    function _saveTerms(uint256 id, string calldata terms) internal override {
        termsOf[id] = terms;
    }

    function _saveResult(uint256 id, string calldata result) internal override {
        resultOf[id] = result;
    }
}
