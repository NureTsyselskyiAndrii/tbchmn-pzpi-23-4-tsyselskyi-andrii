// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Реєстр валідаторів і їхнього стейку
/// @notice Приймає стейк, повертає його після затримки та виконує рішення SlashingCourt
interface IStakeManager {
    enum Status {
        None,
        Active,
        Exiting,
        Frozen,
        Slashed,
        Withdrawn
    }

    struct Validator {
        address owner;
        uint64 stakeGwei;
        Status status;
        address signer;
        uint64 withdrawableAt;
    }

    event ValidatorRegistered(uint32 indexed id, address indexed owner, address signer, uint64 stakeGwei);
    event StakeIncreased(uint32 indexed id, uint64 addedGwei, uint64 stakeGwei);
    event ExitRequested(uint32 indexed id, uint64 withdrawableAt);
    event Withdrawn(uint32 indexed id, address indexed owner, uint256 amountWei);
    event StatusChanged(uint32 indexed id, Status previous, Status current);
    event ValidatorSlashed(uint32 indexed id, uint64 penaltyGwei, address indexed reporter, uint256 rewardWei);

    error StakeTooSmall(uint256 sent, uint256 minimum);
    error StakeNotWholeGwei(uint256 sent);
    error SignerAlreadyUsed(address signer);
    error NotValidatorOwner(uint32 id, address caller);
    error WrongStatus(uint32 id, Status current);
    error StakeStillLocked(uint32 id, uint64 withdrawableAt);
    error TransferFailed(address recipient);

    /// @notice Реєструє валідатора з ключем підпису блоків і вносить стейк
    function register(address signer) external payable returns (uint32 id);

    /// @notice Збільшує стейк активного валідатора
    function addStake(uint32 id) external payable;

    /// @notice Починає вихід і запускає затримку виведення
    function requestExit(uint32 id) external;

    /// @notice Повертає залишок стейку власникові після затримки
    function withdraw(uint32 id) external;

    /// @notice Заморожує стейк на час розгляду справи. Лише COURT_ROLE
    function freeze(uint32 id) external;

    /// @notice Повертає валідатора в попередній стан. Лише COURT_ROLE
    function unfreeze(uint32 id) external;

    /// @notice Списує частку стейку та виключає валідатора назавжди. Лише COURT_ROLE
    function slash(uint32 id, uint16 penaltyBps, address reporter) external;

    /// @notice Зупиняє реєстрацію та внесення стейку. Виведення працює далі. Лише PAUSER_ROLE
    function pause() external;

    /// @notice Знімає паузу. Лише DEFAULT_ADMIN_ROLE
    function unpause() external;

    function validatorOf(uint32 id) external view returns (Validator memory);

    function validatorCount() external view returns (uint32);
}
