// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Репутація валідаторів і вибір автора блоку
/// @notice Приймає рішення моделі від оракула та вибирає автора з вагою «стейк × репутація»
interface IProposerSelector {
    struct Model {
        string cid;
        uint64 registeredAt;
        bool revoked;
    }

    struct Round {
        bytes32 modelHash;
        bytes32 inputHash;
        uint64 epoch;
        uint64 submittedAt;
    }

    event ModelRegistered(bytes32 indexed modelHash, string cid);
    event ModelActivated(bytes32 indexed modelHash);
    event ModelRevoked(bytes32 indexed modelHash);
    event RoundSubmitted(uint64 indexed round, uint64 indexed epoch, bytes32 indexed modelHash, bytes32 inputHash);
    event ReputationChanged(uint64 indexed round, uint32 indexed id, uint16 previous, uint16 target, uint16 applied);
    event WeightChanged(uint32 indexed id, uint256 weight);
    event EpochStarted(uint64 indexed epoch, bytes32 seed);
    event ProposerSelected(uint64 indexed epoch, uint8 indexed slot, uint32 indexed id);

    error ModelNotActive(bytes32 modelHash);
    error ModelAlreadyRegistered(bytes32 modelHash);
    error UnexpectedRound(uint64 received, uint64 expected);
    error RoundTooEarly(uint64 epoch, uint64 allowedFrom);
    error LengthMismatch(uint256 ids, uint256 targets);
    error IdsNotAscending(uint32 previous, uint32 current);
    error ReputationOutOfRange(uint16 target);
    error EpochNotFinished(uint64 nextEpochAt);
    error SlotOutOfRange(uint8 slot);
    error ProposerAlreadySelected(uint64 epoch, uint8 slot);
    error NoActiveValidators();

    /// @notice Додає версію моделі. Лише MODEL_ADMIN_ROLE
    function registerModel(bytes32 modelHash, string calldata cid) external;

    /// @notice Робить зареєстровану модель чинною. Лише MODEL_ADMIN_ROLE
    function activateModel(bytes32 modelHash) external;

    /// @notice Відкликає модель. Лише MODEL_ADMIN_ROLE
    function revokeModel(bytes32 modelHash) external;

    /// @notice Записує раунд рішень. Крок зміни обмежено. Лише ORACLE_ROLE
    function submitReputations(
        uint64 round,
        uint64 epoch,
        bytes32 modelHash,
        bytes32 inputHash,
        uint32[] calldata ids,
        uint16[] calldata targets
    ) external;

    /// @notice Починає наступну епоху та фіксує її зерно
    function startEpoch() external returns (uint64 epoch);

    /// @notice Вибирає і записує автора блоку для слоту поточної епохи
    function selectProposer(uint8 slot) external returns (uint32 id);

    /// @notice Оновлює вагу після зміни стейку або стану. Лише STAKE_ROLE
    function syncStake(uint32 id, uint64 activeStakeGwei) external;

    /// @notice Зупиняє прийом рішень оракула. Лише PAUSER_ROLE
    function pause() external;

    /// @notice Знімає паузу. Лише DEFAULT_ADMIN_ROLE
    function unpause() external;

    function reputationOf(uint32 id) external view returns (uint16);

    function weightOf(uint32 id) external view returns (uint256);

    function totalWeight() external view returns (uint256);

    function currentEpoch() external view returns (uint64);

    function proposerOf(uint64 epoch, uint8 slot) external view returns (uint32);

    function roundOf(uint64 round) external view returns (Round memory);

    function modelOf(bytes32 modelHash) external view returns (Model memory);
}
