// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {QuestReceipt} from "./QuestReceipt.sol";
import {GuildCouncil} from "./GuildCouncil.sol";

/// @title GuildEscrow, quests paid in GuildCoin, milestone by milestone
/// @notice Deploying this also creates the receipt NFT and the dispute council.
/// @dev Every function that moves coins updates state first; GuildCoin has no transfer callbacks.
contract GuildEscrow {
    using SafeERC20 for IERC20;

    enum Status { Open, Active, Disputed, Completed, Cancelled }

    struct Quest {
        address client;
        address freelancer;
        string title;
        uint256[] amounts;
        uint256 current;        // milestone awaiting payment
        uint256 remaining;      // coins still locked
        uint64 reviewDeadline;  // 0 until work is submitted
        string work;            // link or note for the current milestone
        uint256 caseId;         // open or latest dispute
        Status status;
    }

    IERC20 public immutable coin;
    QuestReceipt public immutable receipts;
    GuildCouncil public immutable council;
    uint64 public immutable reviewPeriod;

    uint256 public questCount;
    mapping(uint256 => Quest) private quests;

    event QuestPosted(uint256 indexed questId, address indexed client, address indexed freelancer, uint256 total);
    event QuestAccepted(uint256 indexed questId);
    event WorkSubmitted(uint256 indexed questId, uint256 milestone, string work, uint64 reviewDeadline);
    event MilestonePaid(uint256 indexed questId, uint256 milestone, uint256 amount);
    event DisputeOpened(uint256 indexed questId, uint256 indexed caseId, address by);
    event DisputeResolved(uint256 indexed questId, uint8 outcome);
    event QuestCancelled(uint256 indexed questId, uint256 refund);

    constructor(IERC20 _coin, uint64 _review, uint64 _evidence, uint64 _commit, uint64 _reveal) {
        coin = _coin;
        reviewPeriod = _review;
        receipts = new QuestReceipt();
        council = new GuildCouncil(_coin, _evidence, _commit, _reveal);
    }

    /// @notice 1. Client posts a quest and locks the whole reward (approve the coins first).
    function createQuest(address freelancer, string calldata title, uint256[] calldata amounts) external returns (uint256 id) {
        require(freelancer != address(0) && freelancer != msg.sender, "Pick another wallet as freelancer");
        require(bytes(title).length > 0 && bytes(title).length <= 60, "Title needed (60 characters max)");
        require(amounts.length > 0 && amounts.length <= 10, "1 to 10 milestones");
        uint256 total;
        for (uint256 i; i < amounts.length; ++i) {
            require(amounts[i] > 0, "Milestone cannot be zero");
            total += amounts[i];
        }
        id = ++questCount;
        Quest storage q = quests[id];
        q.client = msg.sender;
        q.freelancer = freelancer;
        q.title = title;
        q.amounts = amounts;
        q.remaining = total;
        coin.safeTransferFrom(msg.sender, address(this), total);
        emit QuestPosted(id, msg.sender, freelancer, total);
    }

    /// @notice 2. Freelancer accepts: both sides receive an NFT receipt.
    function acceptQuest(uint256 id) external {
        Quest storage q = _quest(id);
        require(msg.sender == q.freelancer && q.status == Status.Open, "Not yours to accept");
        q.status = Status.Active;
        receipts.mint(q.client, id, q.remaining, q.amounts.length, true);
        receipts.mint(q.freelancer, id, q.remaining, q.amounts.length, false);
        emit QuestAccepted(id);
    }

    /// @notice 3. Freelancer submits work, which starts the review clock.
    function submitWork(uint256 id, string calldata work) external {
        Quest storage q = _quest(id);
        require(msg.sender == q.freelancer && q.status == Status.Active, "Cannot submit now");
        require(q.reviewDeadline == 0 && bytes(work).length > 0 && bytes(work).length <= 300, "Already submitted, or empty");
        q.work = work;
        q.reviewDeadline = uint64(block.timestamp) + reviewPeriod;
        emit WorkSubmitted(id, q.current, work, q.reviewDeadline);
    }

    /// @notice 4. Client approves and the milestone is paid.
    function approveWork(uint256 id) external {
        Quest storage q = _quest(id);
        require(msg.sender == q.client && q.status == Status.Active && q.reviewDeadline != 0, "Nothing to approve");
        _pay(q, id);
    }

    /// @notice 5. If the client stays silent past the deadline, anyone can release the payment.
    function claimAfterReview(uint256 id) external {
        Quest storage q = _quest(id);
        require(q.status == Status.Active && q.reviewDeadline != 0 && block.timestamp >= q.reviewDeadline, "Review still open");
        _pay(q, id);
    }

    /// @notice 6. Client takes the reward back, only before the freelancer accepts.
    function cancelQuest(uint256 id) external {
        Quest storage q = _quest(id);
        require(msg.sender == q.client && q.status == Status.Open, "Cannot cancel");
        uint256 refund = q.remaining;
        q.remaining = 0;
        q.status = Status.Cancelled;
        coin.safeTransfer(q.client, refund);
        emit QuestCancelled(id, refund);
    }

    /// @notice 7. Either side takes a dispute to the council (approve the 30 GLD fee first).
    function openDispute(uint256 id, string calldata reason) external {
        Quest storage q = _quest(id);
        require((msg.sender == q.client || msg.sender == q.freelancer) && q.status == Status.Active, "Cannot dispute now");
        require(bytes(reason).length > 0 && bytes(reason).length <= 300, "Give a reason (300 characters max)");
        q.status = Status.Disputed;
        coin.safeTransferFrom(msg.sender, address(council), council.FEE());
        q.caseId = council.openCase(id, q.client, q.freelancer, msg.sender, reason);
        emit DisputeOpened(id, q.caseId, msg.sender);
    }

    /// @notice 8. Only the council. 1: pay the milestone, 2: refund the client and end, 0: no ruling, resume.
    function resolveDispute(uint256 id, uint8 outcome) external {
        require(msg.sender == address(council), "Only the council");
        Quest storage q = _quest(id);
        require(q.status == Status.Disputed, "Not in dispute");
        q.status = Status.Active;
        emit DisputeResolved(id, outcome);
        if (outcome == 1) {
            _pay(q, id);
        } else if (outcome == 2) {
            uint256 refund = q.remaining;
            q.remaining = 0;
            q.status = Status.Cancelled;
            q.reviewDeadline = 0;
            coin.safeTransfer(q.client, refund);
            emit QuestCancelled(id, refund);
        } else if (q.reviewDeadline != 0) {
            // No ruling: give a fresh review period so a stale deadline cannot pay out immediately.
            q.reviewDeadline = uint64(block.timestamp) + reviewPeriod;
        }
    }

    function getQuest(uint256 id) external view returns (Quest memory) {
        return _quest(id);
    }

    function _pay(Quest storage q, uint256 id) private {
        uint256 index = q.current;
        uint256 amount = q.amounts[index];
        q.current = index + 1;
        q.remaining -= amount;
        q.reviewDeadline = 0;
        delete q.work;
        if (q.current == q.amounts.length) q.status = Status.Completed;
        coin.safeTransfer(q.freelancer, amount);
        emit MilestonePaid(id, index, amount);
    }

    function _quest(uint256 id) private view returns (Quest storage q) {
        q = quests[id];
        require(q.client != address(0), "No such quest");
    }
}
