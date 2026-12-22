// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ProposerSelector} from "../../contracts/ProposerSelector.sol";
import {SlashingCourt} from "../../contracts/SlashingCourt.sol";
import {StakeManager} from "../../contracts/StakeManager.sol";
import {IProposerSelector} from "../../contracts/interfaces/IProposerSelector.sol";
import {ISlashingCourt} from "../../contracts/interfaces/ISlashingCourt.sol";
import {IStakeManager} from "../../contracts/interfaces/IStakeManager.sol";

interface Vm {
    function addr(uint256 key) external pure returns (address);
    function sign(uint256 key, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function deal(address account, uint256 balance) external;
    function warp(uint256 timestamp) external;
}

abstract contract Setup {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant DOMAIN = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    address internal constant ORACLE = address(0xA11CE);
    address internal constant TREASURY = address(0x7EA5);
    address internal constant ARBITER = address(0xA2B);
    address internal constant REPORTER = address(0x4E9);
    bytes32 internal constant MODEL = keccak256("model");
    uint64 internal constant EPOCH = 384;
    uint64 internal constant ROUND = 20;

    ProposerSelector public selector;
    StakeManager public stakes;
    SlashingCourt public court;

    function _deploy() internal {
        VM.warp(1_800_000_000);
        selector = new ProposerSelector(address(this), ORACLE, EPOCH, ROUND);
        stakes = new StakeManager(address(this), IProposerSelector(address(selector)), TREASURY, 1 gwei, 7 days);
        court = new SlashingCourt(address(this), IStakeManager(address(stakes)), IProposerSelector(address(selector)), 1 days, 3 days, 1350);
        selector.grantRole(selector.STAKE_ROLE(), address(stakes));
        selector.grantRole(selector.MODEL_ADMIN_ROLE(), address(this));
        stakes.grantRole(stakes.COURT_ROLE(), address(court));
        court.grantRole(court.ARBITER_ROLE(), ARBITER);
        selector.registerModel(MODEL, "cid");
        selector.activateModel(MODEL);
    }

    function _signature(uint256 key, address target, bytes32 structHash) internal view returns (bytes memory) {
        bytes32 domain = keccak256(abi.encode(DOMAIN, keccak256("ValidatorReputation"), keccak256("1"), block.chainid, target));
        (uint8 v, bytes32 r, bytes32 s) = VM.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    function _register(uint32 number, uint256 stakeGwei) internal returns (address owner) {
        owner = address(uint160(0x100000 + number));
        uint256 key = 0xBEEF0000 + number;
        bytes memory proof = _signature(key, address(stakes), keccak256(abi.encode(stakes.REGISTRATION_TYPEHASH(), owner)));
        VM.deal(owner, stakeGwei * 1 gwei);
        VM.prank(owner);
        stakes.register{value: stakeGwei * 1 gwei}(VM.addr(key), proof);
    }

    function _header(uint32 id, ISlashingCourt.Header memory header) internal view returns (bytes memory) {
        return _signature(0xBEEF0000 + id, address(court), keccak256(abi.encode(court.HEADER_TYPEHASH(), header.epoch, header.slot, header.blockHash)));
    }
}

contract Handler is Setup {
    uint32 public constant LIMIT = 12;
    uint256 public calls;
    uint256 public wrongTransitions;
    uint256 public wrongSteps;
    uint256 public slashedWithoutCase;
    mapping(uint32 => IStakeManager.Status) public seen;

    constructor() {
        _deploy();
    }

    function register(uint64 stakeGwei) external {
        if (stakes.validatorCount() == LIMIT) return;
        _register(stakes.validatorCount() + 1, 1 gwei + (stakeGwei % 1e12));
        _check();
    }

    function addStake(uint32 seed, uint64 amount) external {
        uint32 id = _pick(seed, IStakeManager.Status.Active);
        if (id == 0) return;
        uint256 value = (uint256(amount % 1e12) + 1) * 1 gwei;
        address owner = stakes.validatorOf(id).owner;
        VM.deal(owner, value);
        VM.prank(owner);
        stakes.addStake{value: value}(id);
        _check();
    }

    function requestExit(uint32 seed) external {
        uint32 id = _pick(seed, IStakeManager.Status.Active);
        if (id == 0) return;
        VM.prank(stakes.validatorOf(id).owner);
        stakes.requestExit(id);
        _check();
    }

    function withdraw(uint32 seed, bool slashed) external {
        uint32 id = _pick(seed, slashed ? IStakeManager.Status.Slashed : IStakeManager.Status.Exiting);
        if (id == 0) return;
        IStakeManager.Validator memory validator = stakes.validatorOf(id);
        if (block.timestamp < validator.withdrawableAt) VM.warp(validator.withdrawableAt);
        VM.prank(validator.owner);
        stakes.withdraw(id);
        _check();
    }

    function report(uint32 seed, uint8 slot, bool exiting) external {
        uint32 id = _pick(seed, exiting ? IStakeManager.Status.Exiting : IStakeManager.Status.Active);
        if (id == 0) return;
        ISlashingCourt.Header memory first = ISlashingCourt.Header(selector.currentEpoch(), slot % 32, keccak256("a"));
        ISlashingCourt.Header memory second = ISlashingCourt.Header(first.epoch, first.slot, keccak256("b"));
        if (court.evidenceUsed(keccak256(abi.encode(id, first.epoch, first.slot)))) return;
        bytes memory a = _header(id, first);
        bytes memory b = _header(id, second);
        VM.prank(REPORTER);
        court.reportDoubleSign(id, first, a, second, b);
        _check();
    }

    function settle(uint256 seed, uint16 penalty, bool withAppeal, bool silent) external {
        uint256 count = court.caseCount();
        if (count == 0) return;
        uint256 caseId = (seed % count) + 1;
        ISlashingCourt.Case memory item = court.caseOf(caseId);
        if (item.status != ISlashingCourt.CaseStatus.Opened) return;
        if (withAppeal && block.timestamp <= item.deadline) {
            VM.prank(stakes.validatorOf(item.validatorId).owner);
            court.appeal(caseId, keccak256("appeal"));
            if (!silent) {
                VM.prank(ARBITER);
                court.resolveAppeal(caseId, penalty % 2001);
                _check();
                return;
            }
        }
        uint64 deadline = court.caseOf(caseId).deadline;
        if (block.timestamp <= deadline) VM.warp(deadline + 1);
        court.finalize(caseId);
        _check();
    }

    function submit(uint256 seed) external {
        uint32 count = stakes.validatorCount();
        if (count == 0) return;
        uint64 round = selector.lastRound();
        uint64 next = selector.roundOf(round).epoch + ROUND;
        if (selector.currentEpoch() < next) VM.warp(selector.GENESIS() + uint256(next) * EPOCH);
        uint32[] memory ids = new uint32[](count);
        uint16[] memory targets = new uint16[](count);
        uint16[] memory before = new uint16[](count);
        for (uint32 i = 0; i < count; ++i) {
            ids[i] = i + 1;
            targets[i] = uint16(uint256(keccak256(abi.encode(seed, i))) % 10_001);
            before[i] = selector.reputationOf(i + 1);
        }
        uint64 epoch = selector.currentEpoch();
        VM.prank(ORACLE);
        selector.submitReputations(round + 1, epoch, MODEL, keccak256(abi.encode(seed)), ids, targets);
        for (uint32 i = 0; i < count; ++i) {
            uint16 current = selector.reputationOf(i + 1);
            if (current + 1000 < before[i] || current > before[i] + 250) ++wrongSteps;
        }
        _check();
    }

    function claim(bool treasury) external {
        address account = treasury ? TREASURY : REPORTER;
        if (stakes.credits(account) == 0) return;
        VM.prank(account);
        stakes.claim();
        _check();
    }

    function wait_(uint32 time) external {
        VM.warp(block.timestamp + (time % 2 days));
    }

    function _pick(uint32 seed, IStakeManager.Status status) private view returns (uint32) {
        uint32 count = stakes.validatorCount();
        for (uint32 i = 0; i < count; ++i) {
            uint32 id = uint32((uint256(seed) + i) % count) + 1;
            if (stakes.validatorOf(id).status == status) return id;
        }
        return 0;
    }

    function _check() private {
        ++calls;
        for (uint32 id = 1; id <= stakes.validatorCount(); ++id) {
            IStakeManager.Status current = stakes.validatorOf(id).status;
            IStakeManager.Status previous = seen[id];
            if (current == previous) continue;
            if (!_allowed(previous, current)) ++wrongTransitions;
            if (current == IStakeManager.Status.Slashed && !_penalized(id)) ++slashedWithoutCase;
            seen[id] = current;
        }
    }

    function _penalized(uint32 id) private view returns (bool) {
        for (uint256 i = 1; i <= court.caseCount(); ++i) {
            ISlashingCourt.Case memory item = court.caseOf(i);
            if (item.validatorId == id && item.status == ISlashingCourt.CaseStatus.Penalized) return true;
        }
        return false;
    }

    function _allowed(IStakeManager.Status a, IStakeManager.Status b) private pure returns (bool) {
        if (a == IStakeManager.Status.None) return b == IStakeManager.Status.Active;
        if (a == IStakeManager.Status.Active) return b == IStakeManager.Status.Exiting || b == IStakeManager.Status.Frozen;
        if (a == IStakeManager.Status.Exiting) return b == IStakeManager.Status.Withdrawn || b == IStakeManager.Status.Frozen;
        if (a == IStakeManager.Status.Frozen) return b == IStakeManager.Status.Active || b == IStakeManager.Status.Exiting || b == IStakeManager.Status.Slashed;
        if (a == IStakeManager.Status.Slashed) return b == IStakeManager.Status.Withdrawn;
        return false;
    }
}

contract InvariantTest {
    Handler private handler;
    ProposerSelector private selector;
    StakeManager private stakes;

    function setUp() public {
        handler = new Handler();
        selector = handler.selector();
        stakes = handler.stakes();
    }

    function targetContracts() external view returns (address[] memory targets) {
        targets = new address[](1);
        targets[0] = address(handler);
    }

    function invariant_BalanceEqualsStakesAndCredits() public view {
        uint256 owed = stakes.credits(address(0x7EA5)) + stakes.credits(address(0x4E9));
        for (uint32 id = 1; id <= stakes.validatorCount(); ++id) owed += uint256(stakes.validatorOf(id).stakeGwei) * 1 gwei;
        require(address(stakes).balance == owed, "balance");
    }

    function invariant_OnlyActiveValidatorsHaveWeight() public view {
        uint256 total = 0;
        for (uint32 id = 1; id <= stakes.validatorCount(); ++id) {
            IStakeManager.Validator memory validator = stakes.validatorOf(id);
            uint256 weight = validator.status == IStakeManager.Status.Active ? uint256(validator.stakeGwei) * selector.reputationOf(id) : 0;
            require(selector.weightOf(id) == weight, "weight");
            total += weight;
        }
        require(selector.totalWeight() == total, "total");
    }

    function invariant_ReputationStaysInRangeAndStepIsLimited() public view {
        for (uint32 id = 1; id <= stakes.validatorCount(); ++id) {
            uint16 reputation = selector.reputationOf(id);
            require(reputation >= 1000 && reputation <= 10_000, "range");
        }
        require(handler.wrongSteps() == 0, "step");
    }

    function invariant_OnlyAllowedTransitions() public view {
        require(handler.wrongTransitions() == 0, "transition");
    }

    function invariant_SlashOnlyAfterPenalizedCase() public view {
        require(handler.slashedWithoutCase() == 0, "slash");
    }
}

contract FuzzTest is Setup {
    function setUp() public {
        _deploy();
    }

    function testFuzz_StepIsLimited(uint16[6] calldata targets) public {
        _register(1, 1 gwei);
        uint32[] memory ids = new uint32[](1);
        uint16[] memory values = new uint16[](1);
        ids[0] = 1;
        for (uint64 i = 0; i < 6; ++i) {
            values[0] = targets[i] % 10_001;
            uint16 before = selector.reputationOf(1);
            VM.warp(selector.GENESIS() + uint256(i + 1) * ROUND * EPOCH);
            VM.prank(ORACLE);
            selector.submitReputations(i + 1, (i + 1) * ROUND, MODEL, keccak256("x"), ids, values);
            uint16 current = selector.reputationOf(1);
            require(current >= 1000 && current <= 10_000, "range");
            require(current + 1000 >= before && current <= before + 250, "step");
        }
    }

    function testFuzz_PenaltyIsSplitWithoutLoss(uint64 stake, uint16 penaltyBps) public {
        uint256 stakeGwei = 1 gwei + (stake % 1e17);
        _register(1, stakeGwei);
        stakes.grantRole(stakes.COURT_ROLE(), address(this));
        stakes.freeze(1);
        stakes.slash(1, penaltyBps % 2001, REPORTER);
        uint256 rest = uint256(stakes.validatorOf(1).stakeGwei) * 1 gwei;
        require(rest + stakes.credits(REPORTER) + stakes.credits(TREASURY) == stakeGwei * 1 gwei, "sum");
        require(rest * 10_000 >= stakeGwei * 1 gwei * 8000, "limit");
    }

    function testFuzz_WithdrawOnlyAfterDelay(uint32 early) public {
        address owner = _register(1, 1 gwei);
        VM.prank(owner);
        stakes.requestExit(1);
        uint64 allowed = stakes.validatorOf(1).withdrawableAt;
        VM.warp(allowed - 1 - (early % 7 days));
        VM.prank(owner);
        (bool sent, ) = address(stakes).call(abi.encodeCall(stakes.withdraw, (1)));
        require(!sent, "early");
        VM.warp(allowed);
        VM.prank(owner);
        stakes.withdraw(1);
        require(owner.balance == 1 ether, "amount");
    }

    function testFuzz_ForeignSignatureIsRejected(uint256 key, bytes32 a, bytes32 b) public {
        _register(1, 1 gwei);
        key = (key % 1e60) + 1;
        if (key == 0xBEEF0001 || a == b) return;
        ISlashingCourt.Header memory first = ISlashingCourt.Header(0, 1, a);
        ISlashingCourt.Header memory second = ISlashingCourt.Header(0, 1, b);
        bytes memory forged = _signature(key, address(court), keccak256(abi.encode(court.HEADER_TYPEHASH(), uint64(0), uint8(1), a)));
        (bool sent, ) = address(court).call(abi.encodeCall(court.reportDoubleSign, (1, first, forged, second, _header(1, second))));
        require(!sent, "forged");
    }
}
