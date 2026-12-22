// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IProposerSelector} from "./interfaces/IProposerSelector.sol";

/// @title Репутація валідаторів і вибір автора блоку
/// @notice Обмежує вплив моделі та вибирає автора за деревом ваг
contract ProposerSelector is IProposerSelector, AccessControl, Pausable {
    /// @notice Дані валідатора, один слот сховища
    struct Entry {
        uint64 activeStakeGwei;
        uint16 reputation;
    }

    /// @notice Роль сервісу-оракула, видається лише через replaceOracle
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");
    /// @notice Роль, яка керує версіями моделі
    bytes32 public constant MODEL_ADMIN_ROLE = keccak256("MODEL_ADMIN_ROLE");
    /// @notice Роль контракту StakeManager
    bytes32 public constant STAKE_ROLE = keccak256("STAKE_ROLE");
    /// @notice Роль, яка вмикає аварійну зупинку
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Найбільше зниження репутації за раунд
    uint16 public constant MAX_DROP = 1000;
    /// @notice Найбільше підвищення репутації за раунд
    uint16 public constant MAX_RISE = 250;
    /// @notice Найменша репутація
    uint16 public constant MIN_REPUTATION = 1000;
    /// @notice Найбільша репутація
    uint16 public constant MAX_REPUTATION = 10_000;
    /// @notice Репутація після реєстрації
    uint16 public constant START_REPUTATION = 5000;
    /// @notice Кількість слотів в епосі
    uint8 public constant SLOTS = 32;
    /// @notice Кількість листків дерева, номер валідатора менший за неї
    uint256 public constant CAPACITY = 1024;
    uint256 private constant HALF = type(uint128).max;
    bytes32 private constant LOCKED_ROLE = keccak256("LOCKED_ROLE");

    /// @inheritdoc IProposerSelector
    uint64 public immutable EPOCH_DURATION;
    /// @notice Найменша відстань між раундами, епохи
    uint64 public immutable ROUND_EPOCHS;
    /// @notice Час початку нульової епохи
    uint64 public immutable GENESIS;

    /// @notice Чинна версія моделі
    bytes32 public activeModel;
    /// @notice Поточна адреса оракула
    address public oracle;
    /// @notice Номер останнього раунду
    uint64 public lastRound;
    /// @notice Остання почата епоха
    uint64 public startedEpoch;
    /// @notice Блок, хеш якого стане зерном початої епохи
    uint64 public seedBlock;
    /// @notice Зерно епохи
    mapping(uint64 epoch => bytes32 seed) public seedOf;
    mapping(uint32 id => Entry) internal _entries;
    mapping(uint256 parent => uint256 children) private _pairs;
    mapping(bytes32 modelHash => Model) private _models;
    mapping(uint64 round => Round) private _rounds;
    mapping(uint64 epoch => mapping(uint8 slot => uint32 id)) private _proposers;

    /// @param admin Адміністратор ролей
    /// @param firstOracle Адреса сервісу-оракула
    /// @param epochDuration Тривалість епохи, секунди
    /// @param roundEpochs Найменша відстань між раундами, епохи
    constructor(address admin, address firstOracle, uint64 epochDuration, uint64 roundEpochs) {
        if (admin == address(0) || firstOracle == address(0)) revert ZeroAddress();
        if (epochDuration == 0 || roundEpochs == 0) revert InvalidPeriod();
        EPOCH_DURATION = epochDuration;
        ROUND_EPOCHS = roundEpochs;
        GENESIS = uint64(block.timestamp);
        oracle = firstOracle;
        _setRoleAdmin(ORACLE_ROLE, LOCKED_ROLE);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, firstOracle);
        emit OracleReplaced(address(0), firstOracle);
    }

    /// @inheritdoc IProposerSelector
    function registerModel(bytes32 modelHash, string calldata cid) external onlyRole(MODEL_ADMIN_ROLE) {
        if (modelHash == 0 || bytes(cid).length == 0 || bytes(cid).length > 128) revert InvalidModel();
        if (_models[modelHash].registeredAt != 0) revert ModelAlreadyRegistered(modelHash);
        _models[modelHash] = Model(cid, uint64(block.timestamp), false);
        emit ModelRegistered(modelHash, cid);
    }

    /// @inheritdoc IProposerSelector
    function activateModel(bytes32 modelHash) external onlyRole(MODEL_ADMIN_ROLE) {
        _requireUsable(modelHash);
        activeModel = modelHash;
        emit ModelActivated(modelHash);
    }

    /// @inheritdoc IProposerSelector
    function revokeModel(bytes32 modelHash) external onlyRole(MODEL_ADMIN_ROLE) {
        _requireUsable(modelHash);
        _models[modelHash].revoked = true;
        if (activeModel == modelHash) activeModel = 0;
        emit ModelRevoked(modelHash);
    }

    /// @inheritdoc IProposerSelector
    function replaceOracle(address newOracle) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newOracle == address(0)) revert ZeroAddress();
        address previous = oracle;
        _revokeRole(ORACLE_ROLE, previous);
        _grantRole(ORACLE_ROLE, newOracle);
        oracle = newOracle;
        emit OracleReplaced(previous, newOracle);
    }

    /// @inheritdoc IProposerSelector
    function submitReputations(
        uint64 round,
        uint64 epoch,
        bytes32 modelHash,
        bytes32 inputHash,
        uint32[] calldata ids,
        uint16[] calldata targets
    ) external whenNotPaused onlyRole(ORACLE_ROLE) {
        _checkRound(round, epoch, modelHash, inputHash);
        if (ids.length == 0) revert EmptyRound();
        if (ids.length != targets.length) revert LengthMismatch(ids.length, targets.length);
        lastRound = round;
        _rounds[round] = Round(modelHash, inputHash, keccak256(abi.encode(ids, targets)), epoch, uint64(block.timestamp), msg.sender);
        emit RoundSubmitted(round, epoch, modelHash, inputHash);
        (uint256[] memory nodes, uint256[] memory weights) = _applyTargets(round, ids, targets);
        _setLeaves(nodes, weights);
    }

    /// @inheritdoc IProposerSelector
    function startEpoch() external returns (uint64 epoch) {
        epoch = currentEpoch();
        if (seedBlock != 0 && startedEpoch == epoch) revert EpochAlreadyStarted(epoch);
        startedEpoch = epoch;
        seedBlock = uint64(block.number) + 1;
        emit EpochStarted(epoch, seedBlock);
    }

    /// @inheritdoc IProposerSelector
    function selectProposer(uint8 slot) external returns (uint32 id) {
        if (slot >= SLOTS) revert SlotOutOfRange(slot);
        uint64 epoch = startedEpoch;
        if (seedBlock == 0) revert EpochNotStarted(epoch);
        if (_proposers[epoch][slot] != 0) revert ProposerAlreadySelected(epoch, slot);
        uint256 total = totalWeight();
        if (total == 0) revert NoActiveValidators();
        id = _find(uint256(keccak256(abi.encode(_fixSeed(epoch), slot))) % total);
        _proposers[epoch][slot] = id;
        emit ProposerSelected(epoch, slot, id);
    }

    /// @inheritdoc IProposerSelector
    function syncStake(uint32 id, uint64 activeStakeGwei) external onlyRole(STAKE_ROLE) {
        if (id == 0 || id >= CAPACITY) revert CapacityExceeded(id);
        Entry storage entry = _entries[id];
        if (entry.reputation == 0) entry.reputation = START_REPUTATION;
        entry.activeStakeGwei = activeStakeGwei;
        uint256 weight = uint256(activeStakeGwei) * entry.reputation;
        emit ActiveStakeChanged(id, activeStakeGwei, weight);
        _setLeaf(id, weight);
    }

    /// @inheritdoc IProposerSelector
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @inheritdoc IProposerSelector
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @inheritdoc IProposerSelector
    function reputationOf(uint32 id) external view returns (uint16) {
        return _entries[id].reputation;
    }

    /// @inheritdoc IProposerSelector
    function weightOf(uint32 id) external view returns (uint256) {
        if (id >= CAPACITY) return 0;
        uint256 node = CAPACITY + id;
        return (_pairs[node >> 1] >> _shift(node)) & HALF;
    }

    /// @inheritdoc IProposerSelector
    function proposerOf(uint64 epoch, uint8 slot) external view returns (uint32) {
        return _proposers[epoch][slot];
    }

    /// @inheritdoc IProposerSelector
    function roundOf(uint64 round) external view returns (Round memory) {
        return _rounds[round];
    }

    /// @inheritdoc IProposerSelector
    function modelOf(bytes32 modelHash) external view returns (Model memory) {
        return _models[modelHash];
    }

    /// @inheritdoc IProposerSelector
    function totalWeight() public view returns (uint256) {
        return _sum(_pairs[1]);
    }

    /// @inheritdoc IProposerSelector
    function currentEpoch() public view returns (uint64) {
        return (uint64(block.timestamp) - GENESIS) / EPOCH_DURATION;
    }

    function _requireUsable(bytes32 modelHash) private view {
        if (_models[modelHash].registeredAt == 0) revert ModelNotRegistered(modelHash);
        if (_models[modelHash].revoked) revert ModelAlreadyRevoked(modelHash);
    }

    function _checkRound(uint64 round, uint64 epoch, bytes32 modelHash, bytes32 inputHash) private view {
        uint64 previous = lastRound;
        if (round != previous + 1) revert UnexpectedRound(round, previous + 1);
        if (modelHash == 0 || modelHash != activeModel) revert ModelNotActive(modelHash);
        if (inputHash == 0) revert InvalidInputHash();
        if (epoch > currentEpoch()) revert EpochFromFuture(epoch, currentEpoch());
        uint64 allowedFrom = _rounds[previous].epoch + ROUND_EPOCHS;
        if (epoch < allowedFrom) revert RoundTooEarly(epoch, allowedFrom);
    }

    function _applyTargets(uint64 round, uint32[] calldata ids, uint16[] calldata targets) private returns (uint256[] memory nodes, uint256[] memory weights) {
        nodes = new uint256[](ids.length);
        weights = new uint256[](ids.length);
        uint32 last = 0;
        for (uint256 i = 0; i < ids.length; ++i) {
            uint32 id = ids[i];
            uint16 target = targets[i];
            if (id <= last) revert IdsNotAscending(last, id);
            if (target > MAX_REPUTATION) revert ReputationOutOfRange(target);
            Entry memory entry = _entries[id];
            if (entry.reputation == 0) revert UnknownValidator(id);
            uint16 applied = _limit(entry.reputation, target);
            if (applied != entry.reputation) {
                emit ReputationChanged(round, id, entry.reputation, target, applied);
                entry.reputation = applied;
                _entries[id] = entry;
            }
            nodes[i] = CAPACITY + id;
            weights[i] = uint256(entry.activeStakeGwei) * applied;
            last = id;
        }
    }

    function _limit(uint16 current, uint16 target) private pure returns (uint16) {
        if (target < MIN_REPUTATION) target = MIN_REPUTATION;
        if (target < current && current - target > MAX_DROP) return current - MAX_DROP;
        if (target > current && target - current > MAX_RISE) return current + MAX_RISE;
        return target;
    }

    function _fixSeed(uint64 epoch) private returns (bytes32 seed) {
        seed = seedOf[epoch];
        if (seed == 0) {
            uint64 source = seedBlock;
            if (block.number <= source) revert SeedNotReady(source);
            seed = blockhash(source);
            if (seed == 0) revert SeedExpired(epoch);
            seedOf[epoch] = seed;
            emit SeedFixed(epoch, seed);
        }
    }

    function _find(uint256 point) internal view virtual returns (uint32) {
        uint256 node = 1;
        while (node < CAPACITY) {
            uint256 pair = _pairs[node];
            uint256 left = pair & HALF;
            node <<= 1;
            if (point >= left) {
                point -= left;
                ++node;
            }
        }
        return uint32(node - CAPACITY);
    }

    function _setLeaf(uint256 id, uint256 weight) internal {
        uint256 node = CAPACITY + id;
        while (node > 1) {
            uint256 pair = _replace(_pairs[node >> 1], node, weight);
            node >>= 1;
            _pairs[node] = pair;
            weight = _sum(pair);
        }
    }

    function _setLeaves(uint256[] memory nodes, uint256[] memory weights) internal virtual {
        uint256 count = nodes.length;
        while (nodes[0] > 1) {
            uint256 parents = 0;
            uint256 i = 0;
            while (i < count) {
                uint256 parent = nodes[i] >> 1;
                uint256 pair = _replace(_pairs[parent], nodes[i], weights[i]);
                ++i;
                if (i < count && nodes[i] >> 1 == parent) {
                    pair = _replace(pair, nodes[i], weights[i]);
                    ++i;
                }
                _pairs[parent] = pair;
                nodes[parents] = parent;
                weights[parents] = _sum(pair);
                ++parents;
            }
            count = parents;
        }
    }

    function _replace(uint256 pair, uint256 node, uint256 weight) private pure returns (uint256) {
        uint256 shift = _shift(node);
        return (pair & ~(HALF << shift)) | (weight << shift);
    }

    function _shift(uint256 node) private pure returns (uint256) {
        return (node & 1) << 7;
    }

    function _sum(uint256 pair) private pure returns (uint256) {
        return (pair & HALF) + (pair >> 128);
    }
}
