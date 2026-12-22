// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {IProposerSelector} from "./interfaces/IProposerSelector.sol";
import {ISlashingCourt} from "./interfaces/ISlashingCourt.sol";
import {IStakeManager} from "./interfaces/IStakeManager.sol";

/// @title Докази порушень, штрафи та апеляції
/// @notice Карає лише за два підписи одного слоту, прогноз моделі тут не використовується
contract SlashingCourt is ISlashingCourt, AccessControl, EIP712 {
    /// @notice Роль арбітра
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    /// @notice Структура, яку підписує автор блоку
    bytes32 public constant HEADER_TYPEHASH = keccak256("Header(uint64 epoch,uint8 slot,bytes32 blockHash)");
    /// @notice Штраф без апеляції та найбільший штраф арбітра: 20 %
    uint16 public constant BASE_PENALTY = 2000;

    /// @notice Реєстр стейку
    IStakeManager public immutable STAKES;
    /// @notice Джерело номера епохи
    IProposerSelector public immutable SELECTOR;
    /// @notice Строк подання апеляції, секунди
    uint64 public immutable APPEAL_WINDOW;
    /// @notice Строк розгляду апеляції, секунди
    uint64 public immutable RULING_WINDOW;
    /// @notice Скільки епох доказ лишається чинним
    uint64 public immutable EVIDENCE_EPOCHS;

    /// @inheritdoc ISlashingCourt
    uint256 public caseCount;
    /// @notice Чи використано доказ для валідатора, епохи та слоту
    mapping(bytes32 evidenceKey => bool) public evidenceUsed;
    mapping(uint256 caseId => Case) private _cases;

    /// @param admin Адміністратор ролей
    /// @param stakes Реєстр стейку
    /// @param selector Контракт вибору автора блоку
    /// @param appealWindow Строк подання апеляції, секунди
    /// @param rulingWindow Строк розгляду апеляції, секунди
    /// @param evidenceEpochs Строк чинності доказу, епохи
    constructor(address admin, IStakeManager stakes, IProposerSelector selector, uint64 appealWindow, uint64 rulingWindow, uint64 evidenceEpochs) EIP712("ValidatorReputation", "1") {
        if (admin == address(0) || address(stakes) == address(0) || address(selector) == address(0)) revert ZeroAddress();
        if (appealWindow == 0 || rulingWindow == 0 || evidenceEpochs == 0) revert InvalidPeriod();
        if ((uint256(evidenceEpochs) + 1) * selector.EPOCH_DURATION() > stakes.WITHDRAWAL_DELAY()) revert InvalidPeriod();
        STAKES = stakes;
        SELECTOR = selector;
        APPEAL_WINDOW = appealWindow;
        RULING_WINDOW = rulingWindow;
        EVIDENCE_EPOCHS = evidenceEpochs;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @inheritdoc ISlashingCourt
    function reportDoubleSign(
        uint32 validatorId,
        Header calldata first,
        bytes calldata firstSignature,
        Header calldata second,
        bytes calldata secondSignature
    ) external returns (uint256 caseId) {
        if (first.epoch != second.epoch || first.slot != second.slot) revert DifferentSlots();
        if (first.blockHash == second.blockHash) revert SameBlock();
        _requireFresh(first.epoch);
        bytes32 key = keccak256(abi.encode(validatorId, first.epoch, first.slot));
        if (evidenceUsed[key]) revert EvidenceAlreadyUsed(key);
        address signer = STAKES.validatorOf(validatorId).signer;
        if (signer == address(0) || !_signed(signer, first, firstSignature) || !_signed(signer, second, secondSignature)) revert InvalidSignature(validatorId);

        evidenceUsed[key] = true;
        caseId = ++caseCount;
        bytes32 evidenceHash = keccak256(abi.encode(first, firstSignature, second, secondSignature));
        Case storage item = _cases[caseId];
        item.reporter = msg.sender;
        item.deadline = uint64(block.timestamp) + APPEAL_WINDOW;
        item.validatorId = validatorId;
        item.status = CaseStatus.Opened;
        item.evidenceHash = evidenceHash;
        emit CaseOpened(caseId, validatorId, msg.sender, evidenceHash);
        STAKES.freeze(validatorId);
    }

    /// @inheritdoc ISlashingCourt
    function appeal(uint256 caseId, bytes32 appealHash) external {
        Case storage item = _cases[caseId];
        if (item.status != CaseStatus.Opened) revert WrongCaseStatus(caseId, item.status);
        if (block.timestamp > item.deadline) revert DeadlinePassed(caseId, item.deadline);
        if (appealHash == 0) revert InvalidAppealHash();
        if (STAKES.validatorOf(item.validatorId).owner != msg.sender) revert NotValidatorOwner(item.validatorId, msg.sender);
        uint64 deadline = uint64(block.timestamp) + RULING_WINDOW;
        item.status = CaseStatus.Appealed;
        item.deadline = deadline;
        item.appealHash = appealHash;
        emit CaseAppealed(caseId, appealHash, deadline);
    }

    /// @inheritdoc ISlashingCourt
    function resolveAppeal(uint256 caseId, uint16 penaltyBps) external onlyRole(ARBITER_ROLE) {
        Case storage item = _cases[caseId];
        if (item.status != CaseStatus.Appealed) revert WrongCaseStatus(caseId, item.status);
        if (block.timestamp > item.deadline) revert DeadlinePassed(caseId, item.deadline);
        if (penaltyBps > BASE_PENALTY) revert PenaltyTooHigh(penaltyBps, BASE_PENALTY);
        if (msg.sender == item.reporter || msg.sender == STAKES.validatorOf(item.validatorId).owner) revert ArbiterIsParty(caseId);
        _resolve(caseId, item, penaltyBps);
    }

    /// @inheritdoc ISlashingCourt
    function finalize(uint256 caseId) external {
        Case storage item = _cases[caseId];
        if (item.status != CaseStatus.Opened && item.status != CaseStatus.Appealed) revert WrongCaseStatus(caseId, item.status);
        if (block.timestamp <= item.deadline) revert DeadlineNotPassed(caseId, item.deadline);
        _resolve(caseId, item, BASE_PENALTY);
    }

    /// @inheritdoc ISlashingCourt
    function caseOf(uint256 caseId) external view returns (Case memory) {
        return _cases[caseId];
    }

    function _resolve(uint256 caseId, Case storage item, uint16 penaltyBps) private {
        if (penaltyBps == 0) {
            item.status = CaseStatus.Dismissed;
            emit CaseResolved(caseId, CaseStatus.Dismissed, 0, msg.sender);
            STAKES.unfreeze(item.validatorId);
        } else {
            item.status = CaseStatus.Penalized;
            emit CaseResolved(caseId, CaseStatus.Penalized, penaltyBps, msg.sender);
            STAKES.slash(item.validatorId, penaltyBps, item.reporter);
        }
    }

    function _requireFresh(uint64 epoch) private view {
        uint64 current = SELECTOR.currentEpoch();
        if (epoch > current) revert EvidenceFromFuture(epoch, current);
        if (epoch + EVIDENCE_EPOCHS < current) revert EvidenceTooOld(epoch, current - EVIDENCE_EPOCHS);
    }

    function _signed(address signer, Header calldata header, bytes calldata signature) private view returns (bool) {
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(HEADER_TYPEHASH, header.epoch, header.slot, header.blockHash)));
        (address recovered, , ) = ECDSA.tryRecoverCalldata(digest, signature);
        return recovered == signer;
    }
}
