// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Репутація валідаторів і вибір автора блоку
/// @notice Приймає рішення моделі від оракула та вибирає автора з вагою «стейк × репутація»
interface IProposerSelector {
    /// @notice Версія моделі
    struct Model {
        string cid;
        uint64 registeredAt;
        bool revoked;
    }

    /// @notice Рішення моделі за один раунд
    /// @dev inputHash є SHA-256 файлу входів, resultHash є keccak256 від abi.encode(ids, targets)
    struct Round {
        bytes32 modelHash;
        bytes32 inputHash;
        bytes32 resultHash;
        uint64 epoch;
        uint64 submittedAt;
        address oracle;
    }

    /// @notice Додано версію моделі
    event ModelRegistered(bytes32 indexed modelHash, string cid);
    /// @notice Модель стала чинною
    event ModelActivated(bytes32 indexed modelHash);
    /// @notice Модель відкликано
    event ModelRevoked(bytes32 indexed modelHash);
    /// @notice Адресу оракула замінено
    event OracleReplaced(address indexed previous, address indexed current);
    /// @notice Записано раунд рішень
    event RoundSubmitted(uint64 indexed round, uint64 indexed epoch, bytes32 indexed modelHash, bytes32 inputHash);
    /// @notice Репутацію змінено з урахуванням обмеження кроку
    event ReputationChanged(uint64 indexed round, uint32 indexed id, uint16 previous, uint16 target, uint16 applied);
    /// @notice Активний стейк валідатора змінився
    event ActiveStakeChanged(uint32 indexed id, uint64 activeStakeGwei, uint256 weight);
    /// @notice Почато епоху, зерно дасть хеш блоку seedBlock
    event EpochStarted(uint64 indexed epoch, uint64 seedBlock);
    /// @notice Зерно епохи зафіксовано
    event SeedFixed(uint64 indexed epoch, bytes32 seed);
    /// @notice Вибрано автора блоку
    event ProposerSelected(uint64 indexed epoch, uint8 indexed slot, uint32 indexed id);

    error ZeroAddress();
    error InvalidPeriod();
    error CapacityExceeded(uint32 id);
    error UnknownValidator(uint32 id);
    error InvalidModel();
    error ModelAlreadyRegistered(bytes32 modelHash);
    error ModelNotRegistered(bytes32 modelHash);
    error ModelAlreadyRevoked(bytes32 modelHash);
    error ModelNotActive(bytes32 modelHash);
    error UnexpectedRound(uint64 received, uint64 expected);
    error RoundTooEarly(uint64 epoch, uint64 allowedFrom);
    error EpochFromFuture(uint64 epoch, uint64 current);
    error InvalidInputHash();
    error EmptyRound();
    error LengthMismatch(uint256 ids, uint256 targets);
    error IdsNotAscending(uint32 previous, uint32 current);
    error ReputationOutOfRange(uint16 target);
    error EpochAlreadyStarted(uint64 epoch);
    error EpochNotStarted(uint64 epoch);
    error SeedNotReady(uint64 seedBlock);
    error SeedExpired(uint64 epoch);
    error SlotOutOfRange(uint8 slot);
    error ProposerAlreadySelected(uint64 epoch, uint8 slot);
    error NoActiveValidators();

    /// @notice Додає версію моделі. Лише MODEL_ADMIN_ROLE
    /// @param modelHash SHA-256 файлу моделі
    /// @param cid Адреса файлу моделі
    function registerModel(bytes32 modelHash, string calldata cid) external;

    /// @notice Робить зареєстровану модель чинною. Лише MODEL_ADMIN_ROLE
    function activateModel(bytes32 modelHash) external;

    /// @notice Відкликає модель. Лише MODEL_ADMIN_ROLE
    function revokeModel(bytes32 modelHash) external;

    /// @notice Замінює адресу оракула, стара втрачає роль. Лише DEFAULT_ADMIN_ROLE
    function replaceOracle(address newOracle) external;

    /// @notice Записує раунд рішень. Крок зміни обмежено. Лише ORACLE_ROLE
    /// @param round Номер раунду, на одиницю більший за попередній
    /// @param epoch Епоха, за даними до якої працювала модель
    /// @param modelHash Чинна версія моделі
    /// @param inputHash SHA-256 файлу вхідних даних
    /// @param ids Номери валідаторів за зростанням
    /// @param targets Цільова репутація від 0 до 10 000
    function submitReputations(
        uint64 round,
        uint64 epoch,
        bytes32 modelHash,
        bytes32 inputHash,
        uint32[] calldata ids,
        uint16[] calldata targets
    ) external;

    /// @notice Починає поточну епоху і призначає блок, хеш якого стане зерном
    function startEpoch() external returns (uint64 epoch);

    /// @notice Вибирає і записує автора блоку для слоту поточної епохи
    function selectProposer(uint8 slot) external returns (uint32 id);

    /// @notice Оновлює вагу після зміни стейку або стану. Лише STAKE_ROLE
    function syncStake(uint32 id, uint64 activeStakeGwei) external;

    /// @notice Зупиняє прийом рішень оракула. Лише PAUSER_ROLE
    function pause() external;

    /// @notice Знімає паузу. Лише DEFAULT_ADMIN_ROLE
    function unpause() external;

    /// @notice Репутація валідатора, нуль для невідомого
    function reputationOf(uint32 id) external view returns (uint16);

    /// @notice Вага валідатора у виборі автора
    function weightOf(uint32 id) external view returns (uint256);

    /// @notice Сума ваг усіх валідаторів
    function totalWeight() external view returns (uint256);

    /// @notice Номер поточної епохи за часом блоку
    function currentEpoch() external view returns (uint64);

    /// @notice Автор блоку для слоту, нуль якщо його ще не вибрано
    function proposerOf(uint64 epoch, uint8 slot) external view returns (uint32);

    /// @notice Записаний раунд рішень
    function roundOf(uint64 round) external view returns (Round memory);

    /// @notice Дані про версію моделі
    function modelOf(bytes32 modelHash) external view returns (Model memory);

    /// @notice Тривалість епохи, секунди
    function EPOCH_DURATION() external view returns (uint64);
}
