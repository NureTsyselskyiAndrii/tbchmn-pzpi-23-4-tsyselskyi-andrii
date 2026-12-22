// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISlashingCourt} from "../interfaces/ISlashingCourt.sol";
import {IStakeManager} from "../interfaces/IStakeManager.sol";

/// @title Власник, який намагається вивести стейк двічі
contract ReentrantOwner {
    IStakeManager private immutable STAKES;
    uint32 public id;
    bool public blocked;

    constructor(IStakeManager stakes) {
        STAKES = stakes;
    }

    function register(address signer, bytes calldata proof) external payable {
        id = STAKES.register{value: msg.value}(signer, proof);
    }

    function exit() external {
        STAKES.requestExit(id);
    }

    function withdraw() external {
        STAKES.withdraw(id);
    }

    receive() external payable {
        try STAKES.withdraw(id) {} catch {
            blocked = true;
        }
    }
}

/// @title Повідомник, який не приймає кошти
contract RejectingReporter {
    function report(
        ISlashingCourt court,
        uint32 id,
        ISlashingCourt.Header calldata first,
        bytes calldata firstSignature,
        ISlashingCourt.Header calldata second,
        bytes calldata secondSignature
    ) external {
        court.reportDoubleSign(id, first, firstSignature, second, secondSignature);
    }

    function claim(IStakeManager stakes) external {
        stakes.claim();
    }
}
