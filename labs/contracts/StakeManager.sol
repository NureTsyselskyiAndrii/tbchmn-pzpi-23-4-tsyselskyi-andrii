// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IProposerSelector} from "./interfaces/IProposerSelector.sol";
import {IStakeManager} from "./interfaces/IStakeManager.sol";

/// @title Реєстр валідаторів і їхнього стейку
/// @notice Зберігає стейк, веде стани валідаторів і виконує рішення суду
contract StakeManager is IStakeManager, AccessControl, Pausable, ReentrancyGuardTransient, EIP712 {
    /// @notice Роль контракту SlashingCourt
    bytes32 public constant COURT_ROLE = keccak256("COURT_ROLE");
    /// @notice Роль, яка вмикає аварійну зупинку
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Структура, яку підписує ключ валідатора під час реєстрації
    bytes32 public constant REGISTRATION_TYPEHASH = keccak256("Registration(address owner)");
    /// @notice Частки рахуються в сотих відсотка
    uint256 public constant BPS = 10_000;
    /// @notice Частка штрафу для повідомника: 5 %
    uint256 public constant REWARD_BPS = 500;

    /// @notice Найменший стейк для реєстрації, gwei
    uint64 public immutable MIN_STAKE;
    /// @inheritdoc IStakeManager
    uint64 public immutable WITHDRAWAL_DELAY;
    /// @notice Контракт вибору автора блоку
    IProposerSelector public immutable SELECTOR;
    /// @notice Адреса резерву, куди йде решта штрафу
    address public immutable TREASURY;

    /// @inheritdoc IStakeManager
    uint32 public validatorCount;
    /// @notice Валідатор за ключем підпису. Ключ не можна використати вдруге
    mapping(address signer => uint32 id) public idOfSigner;
    /// @notice Кошти, які адреса може забрати через claim
    mapping(address account => uint256 amountWei) public credits;
    mapping(uint32 id => Validator) private _validators;

    modifier onlyValidatorOwner(uint32 id) {
        if (_validators[id].owner != msg.sender) revert NotValidatorOwner(id, msg.sender);
        _;
    }

    /// @param admin Адміністратор ролей
    /// @param selector Контракт вибору автора блоку
    /// @param treasury Адреса резерву
    /// @param minStakeGwei Найменший стейк, gwei
    /// @param withdrawalDelay Затримка виведення, секунди
    constructor(address admin, IProposerSelector selector, address treasury, uint64 minStakeGwei, uint64 withdrawalDelay) EIP712("ValidatorReputation", "1") {
        if (admin == address(0) || address(selector) == address(0) || treasury == address(0)) revert ZeroAddress();
        if (minStakeGwei == 0) revert StakeTooSmall(0, 1 gwei);
        SELECTOR = selector;
        TREASURY = treasury;
        MIN_STAKE = minStakeGwei;
        WITHDRAWAL_DELAY = withdrawalDelay;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @inheritdoc IStakeManager
    function register(address signer, bytes calldata proof) external payable whenNotPaused returns (uint32 id) {
        if (signer == address(0)) revert ZeroAddress();
        uint256 minimum = uint256(MIN_STAKE) * 1 gwei;
        if (msg.value < minimum) revert StakeTooSmall(msg.value, minimum);
        uint64 stakeGwei = _toGwei(msg.value);
        if (idOfSigner[signer] != 0) revert SignerAlreadyUsed(signer);
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(REGISTRATION_TYPEHASH, msg.sender)));
        (address recovered, , ) = ECDSA.tryRecoverCalldata(digest, proof);
        if (recovered != signer) revert InvalidSignerProof(signer);

        id = ++validatorCount;
        idOfSigner[signer] = id;
        _validators[id] = Validator(msg.sender, stakeGwei, Status.Active, signer, 0);
        emit ValidatorRegistered(id, msg.sender, signer, stakeGwei);
        emit StatusChanged(id, Status.None, Status.Active);
        SELECTOR.syncStake(id, stakeGwei);
    }

    /// @inheritdoc IStakeManager
    function addStake(uint32 id) external payable whenNotPaused onlyValidatorOwner(id) {
        Validator storage validator = _validators[id];
        if (validator.status != Status.Active) revert WrongStatus(id, validator.status);
        if (msg.value == 0) revert StakeTooSmall(0, 1 gwei);
        uint64 added = _toGwei(msg.value);
        uint64 stakeGwei = validator.stakeGwei + added;
        validator.stakeGwei = stakeGwei;
        emit StakeIncreased(id, added, stakeGwei);
        SELECTOR.syncStake(id, stakeGwei);
    }

    /// @inheritdoc IStakeManager
    function requestExit(uint32 id) external onlyValidatorOwner(id) {
        Validator storage validator = _validators[id];
        if (validator.status != Status.Active) revert WrongStatus(id, validator.status);
        uint64 withdrawableAt = uint64(block.timestamp) + WITHDRAWAL_DELAY;
        validator.withdrawableAt = withdrawableAt;
        _setStatus(id, validator, Status.Exiting);
        emit ExitRequested(id, withdrawableAt);
        SELECTOR.syncStake(id, 0);
    }

    /// @inheritdoc IStakeManager
    function withdraw(uint32 id) external nonReentrant onlyValidatorOwner(id) {
        Validator storage validator = _validators[id];
        Status status = validator.status;
        if (status != Status.Exiting && status != Status.Slashed) revert WrongStatus(id, status);
        if (block.timestamp < validator.withdrawableAt) revert StakeStillLocked(id, validator.withdrawableAt);
        uint256 amount = uint256(validator.stakeGwei) * 1 gwei;
        validator.stakeGwei = 0;
        _setStatus(id, validator, Status.Withdrawn);
        emit Withdrawn(id, msg.sender, amount);
        _send(msg.sender, amount);
    }

    /// @inheritdoc IStakeManager
    function claim() external nonReentrant {
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToClaim(msg.sender);
        credits[msg.sender] = 0;
        emit CreditClaimed(msg.sender, amount);
        _send(msg.sender, amount);
    }

    /// @inheritdoc IStakeManager
    function freeze(uint32 id) external onlyRole(COURT_ROLE) {
        Validator storage validator = _validators[id];
        Status status = validator.status;
        if (status != Status.Active && status != Status.Exiting) revert WrongStatus(id, status);
        _setStatus(id, validator, Status.Frozen);
        if (status == Status.Active) SELECTOR.syncStake(id, 0);
    }

    /// @inheritdoc IStakeManager
    function unfreeze(uint32 id) external onlyRole(COURT_ROLE) {
        Validator storage validator = _validators[id];
        if (validator.status != Status.Frozen) revert WrongStatus(id, validator.status);
        if (validator.withdrawableAt == 0) {
            _setStatus(id, validator, Status.Active);
            SELECTOR.syncStake(id, validator.stakeGwei);
        } else {
            _setStatus(id, validator, Status.Exiting);
        }
    }

    /// @inheritdoc IStakeManager
    function slash(uint32 id, uint16 penaltyBps, address reporter) external onlyRole(COURT_ROLE) {
        Validator storage validator = _validators[id];
        if (validator.status != Status.Frozen) revert WrongStatus(id, validator.status);
        uint256 stakeGwei = validator.stakeGwei;
        uint256 penaltyGwei = (stakeGwei * penaltyBps) / BPS;
        uint256 penalty = penaltyGwei * 1 gwei;
        uint256 reward = (penalty * REWARD_BPS) / BPS;
        validator.stakeGwei = SafeCast.toUint64(stakeGwei - penaltyGwei);
        validator.withdrawableAt = uint64(block.timestamp) + WITHDRAWAL_DELAY;
        credits[reporter] += reward;
        credits[TREASURY] += penalty - reward;
        _setStatus(id, validator, Status.Slashed);
        emit ValidatorSlashed(id, penalty, reporter, reward);
    }

    /// @inheritdoc IStakeManager
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @inheritdoc IStakeManager
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @inheritdoc IStakeManager
    function validatorOf(uint32 id) external view returns (Validator memory) {
        return _validators[id];
    }

    function _setStatus(uint32 id, Validator storage validator, Status current) private {
        emit StatusChanged(id, validator.status, current);
        validator.status = current;
    }

    function _toGwei(uint256 amountWei) private pure returns (uint64) {
        if (amountWei % 1 gwei != 0) revert StakeNotWholeGwei(amountWei);
        return SafeCast.toUint64(amountWei / 1 gwei);
    }

    function _send(address recipient, uint256 amountWei) private {
        (bool sent, ) = recipient.call{value: amountWei}("");
        if (!sent) revert TransferFailed(recipient);
    }
}
