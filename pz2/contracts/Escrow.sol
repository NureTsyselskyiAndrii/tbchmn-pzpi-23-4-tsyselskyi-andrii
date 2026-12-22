// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IUserRegistry} from "./interfaces/IUserRegistry.sol";

/// @title Ескроу для оплати послуг
/// @notice Тримає депозит замовника, доки роботу не прийнято або арбітр не вирішив спір
contract Escrow is AccessControl, Pausable, ReentrancyGuardTransient, EIP712 {
    using SafeERC20 for IERC20;

    /// @notice Роль арбітра
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    /// @notice Роль, яка вмикає аварійну зупинку
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Структура, яку підписує замовник для прийняття роботи без газу
    bytes32 public constant APPROVAL_TYPEHASH = keccak256("Approval(uint256 dealId,uint256 validUntil)");
    /// @notice Скільки часу замовник має на перевірку роботи
    uint256 public constant REVIEW_PERIOD = 3 days;
    /// @notice Скільки часу арбітр має на рішення
    uint256 public constant ARBITRATION_PERIOD = 14 days;
    /// @notice Найдовший строк виконання
    uint256 public constant MAX_DURATION = 365 days;
    /// @notice Частки рахуються в сотих відсотка
    uint256 public constant BPS = 10_000;
    /// @notice Найбільша комісія платформи: 5 %
    uint256 public constant MAX_FEE_BPS = 500;
    /// @notice Найбільша довжина тексту в байтах
    uint256 public constant MAX_TEXT_LENGTH = 512;
    /// @notice Найбільша кількість записів в одній відповіді
    uint256 public constant MAX_PAGE = 50;

    /// @notice Стан угоди
    enum State {
        None,
        Created,
        Accepted,
        Submitted,
        Disputed,
        Completed,
        Resolved,
        Refunded,
        Cancelled
    }

    /// @notice Угода займає два слоти сховища
    /// @dev timer: кінець перевірки у стані Submitted, кінець арбітражу у стані Disputed
    struct Deal {
        address customer;
        uint32 deadline;
        uint32 timer;
        uint16 feeBps;
        State state;
        address contractor;
        uint96 amount;
    }

    /// @notice Платіжний токен
    IERC20 public immutable token;
    /// @notice Реєстр користувачів
    IUserRegistry public immutable registry;
    /// @notice Отримувач комісій
    address public treasury;
    /// @notice Комісія для нових угод
    uint16 public feeBps;
    /// @notice Кількість створених угод
    uint256 public dealCount;
    /// @notice Сума, яку адреса може забрати
    mapping(address user => uint256 amount) public withdrawable;

    mapping(uint256 id => Deal deal) internal _deals;

    /// @notice Нульова адреса там, де вона недопустима
    error ZeroAddress();
    /// @notice Сума нульова або завелика
    error InvalidAmount(uint256 amount);
    /// @notice Строк уже минув або задовгий
    error InvalidDeadline(uint256 deadline);
    /// @notice Текст порожній або задовгий
    error InvalidText();
    /// @notice Замовник і виконавець є однією особою
    error SelfDeal();
    /// @notice Користувача не зареєстровано
    error UserNotRegistered(address user);
    /// @notice Викликач не є потрібним учасником угоди
    error NotParty(address caller);
    /// @notice Дія недоступна в поточному стані
    error WrongState(uint256 id, State current);
    /// @notice Строк дії минув
    error TooLate(uint256 deadline);
    /// @notice Дія стане доступною пізніше
    error TooEarly(uint256 availableAt);
    /// @notice Арбітр є стороною угоди
    error ArbiterIsParty();
    /// @notice Частка перевищує допустиму
    error InvalidShare(uint256 share);
    /// @notice Підпис не належить замовнику
    error InvalidSignature();
    /// @notice Немає коштів для виплати
    error NothingToWithdraw();
    /// @notice Розмір сторінки поза межами від 1 до MAX_PAGE
    error InvalidPageSize(uint256 size);

    /// @notice Створено угоду і внесено депозит
    event DealCreated(
        uint256 indexed id,
        address indexed customer,
        address indexed contractor,
        uint256 amount,
        uint256 deadline,
        string terms
    );
    /// @notice Виконавець узяв угоду
    event DealAccepted(uint256 indexed id);
    /// @notice Виконавець передав роботу
    event WorkSubmitted(uint256 indexed id, string result, uint256 reviewEndsAt);
    /// @notice Роботу прийнято
    event DealCompleted(uint256 indexed id, uint256 payout, uint256 fee);
    /// @notice Замовник відкрив спір
    event DisputeOpened(uint256 indexed id, string reason, uint256 arbitrationEndsAt);
    /// @notice Спір вирішено
    event DisputeResolved(uint256 indexed id, address indexed resolver, uint256 toContractor, uint256 toCustomer);
    /// @notice Замовник скасував угоду
    event DealCancelled(uint256 indexed id);
    /// @notice Депозит повернуто через прострочення
    event DealRefunded(uint256 indexed id);
    /// @notice Користувач забрав кошти
    event Withdrawn(address indexed user, uint256 amount);
    /// @notice Змінено комісію
    event FeeChanged(uint16 feeBps);
    /// @notice Змінено отримувача комісій
    event TreasuryChanged(address indexed treasury);

    /// @param admin Адміністратор
    /// @param token_ Платіжний токен
    /// @param registry_ Реєстр користувачів
    /// @param treasury_ Отримувач комісій
    /// @param feeBps_ Комісія в сотих відсотка
    constructor(address admin, IERC20 token_, IUserRegistry registry_, address treasury_, uint16 feeBps_)
        EIP712("Escrow", "1")
    {
        if (admin == address(0) || address(token_) == address(0) || address(registry_) == address(0)) {
            revert ZeroAddress();
        }
        token = token_;
        registry = registry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _setTreasury(treasury_);
        _setFee(feeBps_);
    }

    /// @notice Створює угоду і переводить депозит на контракт
    /// @param contractor Виконавець
    /// @param amount Сума угоди
    /// @param deadline Останній момент, коли можна передати роботу
    /// @param terms Умови роботи, зберігаються лише в події
    /// @return id Номер угоди
    function createDeal(address contractor, uint256 amount, uint256 deadline, string calldata terms)
        external
        whenNotPaused
        nonReentrant
        returns (uint256 id)
    {
        if (amount == 0 || amount > type(uint96).max) revert InvalidAmount(amount);
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_DURATION) revert InvalidDeadline(deadline);
        if (contractor == msg.sender) revert SelfDeal();
        _checkText(terms);
        if (!registry.isRegistered(msg.sender)) revert UserNotRegistered(msg.sender);
        if (!registry.isRegistered(contractor)) revert UserNotRegistered(contractor);

        id = ++dealCount;
        _deals[id] = Deal({
            customer: msg.sender,
            deadline: uint32(deadline),
            timer: 0,
            feeBps: feeBps,
            state: State.Created,
            contractor: contractor,
            amount: uint96(amount)
        });
        emit DealCreated(id, msg.sender, contractor, amount, deadline, terms);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Виконавець погоджується на угоду
    /// @param id Номер угоди
    function acceptDeal(uint256 id) external whenNotPaused {
        Deal storage deal = _inState(id, State.Created);
        if (msg.sender != deal.contractor) revert NotParty(msg.sender);
        if (block.timestamp > deal.deadline) revert TooLate(deal.deadline);
        deal.state = State.Accepted;
        emit DealAccepted(id);
    }

    /// @notice Замовник скасовує угоду, яку ще не взяли в роботу
    /// @param id Номер угоди
    function cancelDeal(uint256 id) external {
        Deal storage deal = _inState(id, State.Created);
        if (msg.sender != deal.customer) revert NotParty(msg.sender);
        deal.state = State.Cancelled;
        withdrawable[msg.sender] += deal.amount;
        emit DealCancelled(id);
    }

    /// @notice Виконавець передає роботу до дедлайну включно
    /// @param id Номер угоди
    /// @param result Посилання на результат
    function submitWork(uint256 id, string calldata result) external {
        Deal storage deal = _inState(id, State.Accepted);
        if (msg.sender != deal.contractor) revert NotParty(msg.sender);
        if (block.timestamp > deal.deadline) revert TooLate(deal.deadline);
        _checkText(result);
        uint256 reviewEndsAt = block.timestamp + REVIEW_PERIOD;
        deal.state = State.Submitted;
        deal.timer = uint32(reviewEndsAt);
        emit WorkSubmitted(id, result, reviewEndsAt);
    }

    /// @notice Замовник приймає роботу
    /// @param id Номер угоди
    function approveWork(uint256 id) external nonReentrant {
        Deal storage deal = _inState(id, State.Submitted);
        if (msg.sender != deal.customer) revert NotParty(msg.sender);
        _complete(id, deal);
    }

    /// @notice Приймає роботу за підписом замовника, газ платить викликач
    /// @param id Номер угоди
    /// @param validUntil Останній момент дії підпису
    /// @param signature Підпис EIP-712
    function approveWorkBySig(uint256 id, uint256 validUntil, bytes calldata signature) external nonReentrant {
        if (block.timestamp > validUntil) revert TooLate(validUntil);
        Deal storage deal = _inState(id, State.Submitted);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(APPROVAL_TYPEHASH, id, validUntil)));
        if (!SignatureChecker.isValidSignatureNow(deal.customer, digest, signature)) revert InvalidSignature();
        _complete(id, deal);
    }

    /// @notice Виконавець завершує угоду, якщо замовник не відповів за час перевірки
    /// @param id Номер угоди
    function claimAfterReview(uint256 id) external nonReentrant {
        Deal storage deal = _inState(id, State.Submitted);
        if (msg.sender != deal.contractor) revert NotParty(msg.sender);
        if (block.timestamp <= deal.timer) revert TooEarly(uint256(deal.timer) + 1);
        _complete(id, deal);
    }

    /// @notice Замовник повертає депозит, якщо роботу не передано вчасно
    /// @param id Номер угоди
    function refundExpired(uint256 id) external nonReentrant {
        Deal storage deal = _inState(id, State.Accepted);
        if (msg.sender != deal.customer) revert NotParty(msg.sender);
        if (block.timestamp <= deal.deadline) revert TooEarly(uint256(deal.deadline) + 1);
        deal.state = State.Refunded;
        withdrawable[msg.sender] += deal.amount;
        emit DealRefunded(id);
        registry.recordOutcome(deal.contractor, IUserRegistry.Outcome.Failure);
    }

    /// @notice Замовник відкриває спір, доки триває перевірка
    /// @param id Номер угоди
    /// @param reason Причина
    function openDispute(uint256 id, string calldata reason) external {
        Deal storage deal = _inState(id, State.Submitted);
        if (msg.sender != deal.customer) revert NotParty(msg.sender);
        if (block.timestamp > deal.timer) revert TooLate(deal.timer);
        _checkText(reason);
        uint256 arbitrationEndsAt = block.timestamp + ARBITRATION_PERIOD;
        deal.state = State.Disputed;
        deal.timer = uint32(arbitrationEndsAt);
        emit DisputeOpened(id, reason, arbitrationEndsAt);
    }

    /// @notice Арбітр ділить депозит між сторонами
    /// @param id Номер угоди
    /// @param contractorBps Частка виконавця в сотих відсотка
    function resolveDispute(uint256 id, uint256 contractorBps)
        external
        virtual
        onlyRole(ARBITER_ROLE)
        whenNotPaused
        nonReentrant
    {
        Deal storage deal = _inState(id, State.Disputed);
        if (msg.sender == deal.customer || msg.sender == deal.contractor) revert ArbiterIsParty();
        _resolve(id, deal, contractorBps);
        if (contractorBps > BPS / 2) {
            registry.recordOutcome(deal.contractor, IUserRegistry.Outcome.Success);
            registry.recordOutcome(deal.customer, IUserRegistry.Outcome.Failure);
        } else if (contractorBps < BPS / 2) {
            registry.recordOutcome(deal.contractor, IUserRegistry.Outcome.Failure);
            registry.recordOutcome(deal.customer, IUserRegistry.Outcome.Success);
        }
    }

    /// @notice Ділить депозит навпіл, якщо арбітр не відповів вчасно
    /// @param id Номер угоди
    function settleStaleDispute(uint256 id) external {
        Deal storage deal = _inState(id, State.Disputed);
        if (msg.sender != deal.customer && msg.sender != deal.contractor) revert NotParty(msg.sender);
        if (block.timestamp <= deal.timer) revert TooEarly(uint256(deal.timer) + 1);
        _resolve(id, deal, BPS / 2);
    }

    /// @notice Виплачує викликачу всі його доступні кошти
    function withdraw() external virtual nonReentrant {
        uint256 amount = withdrawable[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        withdrawable[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
        token.safeTransfer(msg.sender, amount);
    }

    /// @notice Зупиняє нові угоди та рішення арбітрів
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice Знімає зупинку
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Змінює комісію для нових угод
    /// @param feeBps_ Комісія в сотих відсотка
    function setFee(uint16 feeBps_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setFee(feeBps_);
    }

    /// @notice Змінює отримувача комісій
    /// @param treasury_ Нова адреса
    function setTreasury(address treasury_) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setTreasury(treasury_);
    }

    /// @notice Повертає угоду
    /// @param id Номер угоди
    function getDeal(uint256 id) external view returns (Deal memory) {
        if (_deals[id].state == State.None) revert WrongState(id, State.None);
        return _deals[id];
    }

    /// @notice Повертає сторінку угод за зростанням номера
    /// @param offset Скільки угод пропустити
    /// @param limit Розмір сторінки
    function getDeals(uint256 offset, uint256 limit) external view returns (Deal[] memory deals) {
        if (limit == 0 || limit > MAX_PAGE) revert InvalidPageSize(limit);
        uint256 total = dealCount;
        uint256 size = 0;
        if (offset < total) size = Math.min(total - offset, limit);
        deals = new Deal[](size);
        for (uint256 i = 0; i < size; i++) {
            deals[i] = _deals[offset + i + 1];
        }
    }

    function _complete(uint256 id, Deal storage deal) private {
        uint256 amount = deal.amount;
        uint256 fee = (amount * deal.feeBps) / BPS;
        deal.state = State.Completed;
        withdrawable[deal.contractor] += amount - fee;
        if (fee != 0) withdrawable[treasury] += fee;
        emit DealCompleted(id, amount - fee, fee);
        registry.recordOutcome(deal.contractor, IUserRegistry.Outcome.Success);
        registry.recordOutcome(deal.customer, IUserRegistry.Outcome.Success);
    }

    function _resolve(uint256 id, Deal storage deal, uint256 contractorBps) internal {
        if (contractorBps > BPS) revert InvalidShare(contractorBps);
        uint256 amount = deal.amount;
        uint256 toContractor = (amount * contractorBps) / BPS;
        deal.state = State.Resolved;
        withdrawable[deal.contractor] += toContractor;
        withdrawable[deal.customer] += amount - toContractor;
        emit DisputeResolved(id, msg.sender, toContractor, amount - toContractor);
    }

    function _inState(uint256 id, State expected) internal view returns (Deal storage deal) {
        deal = _deals[id];
        if (deal.state != expected) revert WrongState(id, deal.state);
    }

    function _setFee(uint16 feeBps_) private {
        if (feeBps_ > MAX_FEE_BPS) revert InvalidShare(feeBps_);
        feeBps = feeBps_;
        emit FeeChanged(feeBps_);
    }

    function _setTreasury(address treasury_) private {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasuryChanged(treasury_);
    }

    function _checkText(string calldata text) private pure {
        if (bytes(text).length == 0 || bytes(text).length > MAX_TEXT_LENGTH) revert InvalidText();
    }
}
