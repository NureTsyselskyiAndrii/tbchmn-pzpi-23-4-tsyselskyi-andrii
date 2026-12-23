// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ProposerSelector} from "../ProposerSelector.sol";

/// @title Вибір автора проходом по всіх валідаторах, лише для порівняння газу
contract LinearSelector is ProposerSelector {
    constructor(address admin, address firstOracle, uint64 epochDuration, uint64 roundEpochs) ProposerSelector(admin, firstOracle, epochDuration, roundEpochs) {}

    function _find(uint256 point) internal view override returns (uint32 id) {
        for (id = 1; ; ++id) {
            Entry memory entry = _entries[id];
            uint256 weight = uint256(entry.activeStakeGwei) * entry.reputation;
            if (point < weight) return id;
            point -= weight;
        }
    }
}

/// @title Оновлення дерева окремо для кожного валідатора, лише для порівняння газу
contract OneByOneSelector is ProposerSelector {
    constructor(address admin, address firstOracle, uint64 epochDuration, uint64 roundEpochs) ProposerSelector(admin, firstOracle, epochDuration, roundEpochs) {}

    function _setLeaves(uint256[] memory nodes, uint256[] memory weights) internal override {
        for (uint256 i = 0; i < nodes.length; ++i) _setLeaf(nodes[i] - CAPACITY, weights[i]);
    }
}

/// @title Запис пояснення апеляції рядком CID і хешем, лише для порівняння газу
contract AppealRecord {
    mapping(uint256 => string) private _cids;
    mapping(uint256 => bytes32) private _hashes;

    function storeCid(uint256 id, string calldata cid) external {
        _cids[id] = cid;
    }

    function storeHash(uint256 id, bytes32 hash) external {
        _hashes[id] = hash;
    }
}

/// @title Доступ до пошуку в дереві, лише для перевірки меж
contract SelectorHarness is ProposerSelector {
    constructor(address admin, address firstOracle, uint64 epochDuration, uint64 roundEpochs) ProposerSelector(admin, firstOracle, epochDuration, roundEpochs) {}

    function find(uint256 point) external view returns (uint32) {
        return _find(point);
    }
}

/// @title Вибір автора часткою загальної ваги замість остачі, лише для порівняння стійкості
contract ScaledSelector is ProposerSelector {
    constructor(address admin, address firstOracle, uint64 epochDuration, uint64 roundEpochs) ProposerSelector(admin, firstOracle, epochDuration, roundEpochs) {}

    function previewScaled(uint8 slot) external view returns (uint32) {
        uint256 share = uint128(uint256(keccak256(abi.encode(blockhash(seedBlock), slot))));
        return _find((share * totalWeight()) >> 128);
    }
}
