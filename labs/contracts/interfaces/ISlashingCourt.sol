// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Докази порушень, штрафи та апеляції
/// @notice Перевіряє два підписи одного слоту, заморожує стейк і веде справу до рішення
interface ISlashingCourt {
    /// @notice Стан справи
    enum CaseStatus {
        None,
        Opened,
        Appealed,
        Penalized,
        Dismissed
    }

    /// @notice Заголовок блоку, який підписує валідатор
    struct Header {
        uint64 epoch;
        uint8 slot;
        bytes32 blockHash;
    }

    /// @notice Справа про подвійний підпис
    /// @dev deadline: кінець подання апеляції у стані Opened, кінець розгляду у стані Appealed
    struct Case {
        address reporter;
        uint64 deadline;
        uint32 validatorId;
        CaseStatus status;
        bytes32 evidenceHash;
        bytes32 appealHash;
    }

    /// @notice Відкрито справу
    event CaseOpened(uint256 indexed caseId, uint32 indexed validatorId, address indexed reporter, bytes32 evidenceHash);
    /// @notice Подано апеляцію
    event CaseAppealed(uint256 indexed caseId, bytes32 appealHash, uint64 deadline);
    /// @notice Справу вирішено
    event CaseResolved(uint256 indexed caseId, CaseStatus status, uint16 penaltyBps, address indexed resolver);

    error ZeroAddress();
    error InvalidPeriod();
    error SameBlock();
    error DifferentSlots();
    error InvalidSignature(uint32 validatorId);
    error EvidenceTooOld(uint64 epoch, uint64 oldestAllowed);
    error EvidenceFromFuture(uint64 epoch, uint64 current);
    error EvidenceAlreadyUsed(bytes32 evidenceKey);
    error WrongCaseStatus(uint256 caseId, CaseStatus current);
    error DeadlinePassed(uint256 caseId, uint64 deadline);
    error DeadlineNotPassed(uint256 caseId, uint64 deadline);
    error InvalidAppealHash();
    error PenaltyTooHigh(uint16 penaltyBps, uint16 maximum);
    error NotValidatorOwner(uint32 id, address caller);
    error ArbiterIsParty(uint256 caseId);

    /// @notice Відкриває справу за двома різними блоками, підписаними для одного слоту
    function reportDoubleSign(
        uint32 validatorId,
        Header calldata first,
        bytes calldata firstSignature,
        Header calldata second,
        bytes calldata secondSignature
    ) external returns (uint256 caseId);

    /// @notice Подає апеляцію. Лише власник валідатора
    /// @param appealHash SHA-256 файлу з поясненням
    function appeal(uint256 caseId, bytes32 appealHash) external;

    /// @notice Ухвалює рішення за апеляцією, нульовий штраф закриває справу. Лише ARBITER_ROLE
    function resolveAppeal(uint256 caseId, uint16 penaltyBps) external;

    /// @notice Стягує базовий штраф, якщо апеляції не було або арбітр не відповів у строк
    function finalize(uint256 caseId) external;

    /// @notice Дані справи
    function caseOf(uint256 caseId) external view returns (Case memory);

    /// @notice Кількість справ
    function caseCount() external view returns (uint256);
}
