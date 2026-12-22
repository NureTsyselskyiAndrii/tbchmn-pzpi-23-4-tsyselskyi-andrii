// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Докази порушень, штрафи та апеляції
/// @notice Перевіряє два підписи одного слоту, заморожує стейк і веде справу до рішення
interface ISlashingCourt {
    enum CaseStatus {
        None,
        Opened,
        Appealed,
        Penalized,
        Dismissed
    }

    struct Header {
        uint64 epoch;
        uint8 slot;
        bytes32 blockHash;
    }

    struct Case {
        uint32 validatorId;
        CaseStatus status;
        uint64 deadline;
        address reporter;
        bytes32 evidenceHash;
        string appealCid;
    }

    event CaseOpened(uint256 indexed caseId, uint32 indexed validatorId, address indexed reporter, bytes32 evidenceHash);
    event CaseAppealed(uint256 indexed caseId, string appealCid);
    event CaseResolved(uint256 indexed caseId, CaseStatus status, uint16 penaltyBps, address indexed resolver);

    error SameBlock();
    error DifferentSlots();
    error InvalidSignature(uint32 validatorId);
    error EvidenceTooOld(uint64 epoch, uint64 oldestAllowed);
    error EvidenceFromFuture(uint64 epoch, uint64 current);
    error EvidenceAlreadyUsed(bytes32 evidenceHash);
    error WrongCaseStatus(uint256 caseId, CaseStatus current);
    error AppealWindowClosed(uint256 caseId, uint64 deadline);
    error AppealWindowOpen(uint256 caseId, uint64 deadline);
    error PenaltyTooHigh(uint16 penaltyBps, uint16 maximum);
    error NotValidatorOwner(uint32 id, address caller);

    /// @notice Відкриває справу за двома різними блоками, підписаними для одного слоту
    function reportDoubleSign(
        uint32 validatorId,
        Header calldata first,
        bytes calldata firstSignature,
        Header calldata second,
        bytes calldata secondSignature
    ) external returns (uint256 caseId);

    /// @notice Подає апеляцію з CID пояснення. Лише власник валідатора
    function appeal(uint256 caseId, string calldata appealCid) external;

    /// @notice Ухвалює рішення за апеляцією, нульовий штраф закриває справу. Лише ARBITER_ROLE
    function resolveAppeal(uint256 caseId, uint16 penaltyBps) external;

    /// @notice Стягує базовий штраф, якщо апеляції не було або арбітр не відповів у строк
    function finalize(uint256 caseId) external;

    function caseOf(uint256 caseId) external view returns (Case memory);

    function caseCount() external view returns (uint256);
}
