// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title Реєстр валідаторів і їхнього стейку
/// @notice Приймає стейк, повертає його після затримки та виконує рішення SlashingCourt
interface IStakeManager {
    /// @notice Стан валідатора
    enum Status {
        None,
        Active,
        Exiting,
        Frozen,
        Slashed,
        Withdrawn
    }

    /// @notice Валідатор займає два слоти сховища
    /// @dev withdrawableAt дорівнює нулю, доки вихід не почато
    struct Validator {
        address owner;
        uint64 stakeGwei;
        Status status;
        address signer;
        uint64 withdrawableAt;
    }

    /// @notice Валідатора зареєстровано
    event ValidatorRegistered(uint32 indexed id, address indexed owner, address signer, uint64 stakeGwei);
    /// @notice Стейк збільшено
    event StakeIncreased(uint32 indexed id, uint64 addedGwei, uint64 stakeGwei);
    /// @notice Почато вихід
    event ExitRequested(uint32 indexed id, uint64 withdrawableAt);
    /// @notice Залишок стейку повернено
    event Withdrawn(uint32 indexed id, address indexed owner, uint256 amountWei);
    /// @notice Стан валідатора змінився
    event StatusChanged(uint32 indexed id, Status previous, Status current);
    /// @notice Стягнуто штраф
    event ValidatorSlashed(uint32 indexed id, uint256 penaltyWei, address indexed reporter, uint256 rewardWei);
    /// @notice Нараховані кошти виплачено
    event CreditClaimed(address indexed account, uint256 amountWei);

    error ZeroAddress();
    error StakeTooSmall(uint256 sent, uint256 minimum);
    error StakeNotWholeGwei(uint256 sent);
    error SignerAlreadyUsed(address signer);
    error InvalidSignerProof(address signer);
    error NotValidatorOwner(uint32 id, address caller);
    error WrongStatus(uint32 id, Status current);
    error StakeStillLocked(uint32 id, uint64 withdrawableAt);
    error NothingToClaim(address account);
    error TransferFailed(address recipient);

    /// @notice Реєструє валідатора і вносить стейк
    /// @param signer Адреса ключа, яким валідатор підписує блоки
    /// @param proof Підпис цього ключа під адресою власника
    function register(address signer, bytes calldata proof) external payable returns (uint32 id);

    /// @notice Збільшує стейк активного валідатора
    function addStake(uint32 id) external payable;

    /// @notice Починає вихід і запускає затримку виведення
    function requestExit(uint32 id) external;

    /// @notice Повертає залишок стейку власникові після затримки
    function withdraw(uint32 id) external;

    /// @notice Виплачує нараховану винагороду або частку резерву
    function claim() external;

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

    /// @notice Повертає дані валідатора
    function validatorOf(uint32 id) external view returns (Validator memory);

    /// @notice Кількість зареєстрованих валідаторів
    function validatorCount() external view returns (uint32);

    /// @notice Затримка між запитом на вихід і виведенням, секунди
    function WITHDRAWAL_DELAY() external view returns (uint64);
}
