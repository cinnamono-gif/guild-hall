// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IGuildEscrow {
    function resolveDispute(uint256 questId, uint8 outcome) external;
}

/// @title GuildCouncil, a staked jury for quest disputes
/// @notice Three jurors are drawn from stakers. Evidence closes before voting opens, votes are sealed
///         (commit) then opened (reveal), and each stage has a time limit.
///         The majority shares the dispute fee and the stake taken from the others.
/// @dev Limits to state honestly: the draw uses block randomness (validators can influence it), one person
///      can stake from several wallets, and a minority vote is penalised even if it was the honest one.
contract GuildCouncil {
    using SafeERC20 for IERC20;

    uint8 public constant SPLIT_NONE = 0;       // no majority: nothing moves, quest resumes
    uint8 public constant FOR_FREELANCER = 1;
    uint8 public constant FOR_CLIENT = 2;

    uint256 public constant STAKE = 100 ether;
    uint256 public constant FEE = 30 ether;
    uint256 public constant MINORITY_PENALTY = 10 ether;
    uint256 public constant NO_SHOW_PENALTY = 20 ether;
    uint256 private constant PANEL = 3;
    uint256 private constant MAX_POOL = 100;

    struct Case {
        uint256 questId;
        address client;
        address freelancer;
        address raiser;
        address[3] jurors;
        bytes32[3] commits;
        uint8[3] votes;          // 0 = not revealed
        uint64 evidenceEnd;
        uint64 commitEnd;
        uint64 revealEnd;
        bool closed;
        uint8 outcome;
    }

    struct Evidence {
        address by;
        string text;
    }

    IERC20 public immutable coin;
    address public immutable escrow;
    uint64 public immutable evidencePeriod;
    uint64 public immutable commitPeriod;
    uint64 public immutable revealPeriod;

    uint256 public caseCount;
    mapping(uint256 => Case) private cases;
    mapping(uint256 => Evidence[]) private evidence;
    mapping(address => uint256) public stakeOf;
    mapping(address => uint256) public openCases;
    address[] private pool;
    mapping(address => uint256) private poolIndex; // 1-based

    event JurorJoined(address indexed juror, uint256 stake);
    event JurorLeft(address indexed juror, uint256 returned);
    event CaseOpened(uint256 indexed caseId, uint256 indexed questId, address[3] jurors);
    event EvidenceAdded(uint256 indexed caseId, address indexed by, string text);
    event VoteCommitted(uint256 indexed caseId, address indexed juror);
    event VoteRevealed(uint256 indexed caseId, address indexed juror, uint8 vote);
    event JurorPenalised(uint256 indexed caseId, address indexed juror, uint256 amount);
    event JurorRewarded(uint256 indexed caseId, address indexed juror, uint256 amount);
    event CaseClosed(uint256 indexed caseId, uint8 outcome);

    constructor(IERC20 _coin, uint64 _evidence, uint64 _commit, uint64 _reveal) {
        coin = _coin;
        escrow = msg.sender;
        evidencePeriod = _evidence;
        commitPeriod = _commit;
        revealPeriod = _reveal;
    }

    /// @notice Stake (or top up to) the juror amount and enter the draw.
    function join() external {
        uint256 need = STAKE - (stakeOf[msg.sender] > STAKE ? STAKE : stakeOf[msg.sender]);
        if (poolIndex[msg.sender] == 0) {
            require(pool.length < MAX_POOL, "Council is full");
            pool.push(msg.sender);
            poolIndex[msg.sender] = pool.length;
        } else {
            require(need > 0, "Already seated");
        }
        stakeOf[msg.sender] += need;
        coin.safeTransferFrom(msg.sender, address(this), need);
        emit JurorJoined(msg.sender, stakeOf[msg.sender]);
    }

    function leave() external {
        require(poolIndex[msg.sender] != 0, "Not a juror");
        require(openCases[msg.sender] == 0, "Finish your cases first");
        uint256 i = poolIndex[msg.sender] - 1;
        address last = pool[pool.length - 1];
        pool[i] = last;
        poolIndex[last] = i + 1;
        pool.pop();
        poolIndex[msg.sender] = 0;
        uint256 amount = stakeOf[msg.sender];
        stakeOf[msg.sender] = 0;
        coin.safeTransfer(msg.sender, amount);
        emit JurorLeft(msg.sender, amount);
    }

    /// @notice Called by the escrow, which has already sent FEE here.
    function openCase(uint256 questId, address client, address freelancer, address raiser, string calldata reason)
        external
        returns (uint256 id)
    {
        require(msg.sender == escrow, "Only the Guild");
        address[] memory eligible = new address[](pool.length);
        uint256 n;
        for (uint256 i; i < pool.length; ++i) {
            address p = pool[i];
            if (p != client && p != freelancer && stakeOf[p] >= STAKE) eligible[n++] = p;
        }
        require(n >= PANEL, "Not enough jurors");

        id = ++caseCount;
        Case storage c = cases[id];
        c.questId = questId;
        c.client = client;
        c.freelancer = freelancer;
        c.raiser = raiser;
        c.evidenceEnd = uint64(block.timestamp) + evidencePeriod;
        c.commitEnd = c.evidenceEnd + commitPeriod;
        c.revealEnd = c.commitEnd + revealPeriod;
        for (uint256 i; i < PANEL; ++i) {
            // Partial Fisher-Yates: pick without repeats.
            uint256 j = i + uint256(keccak256(abi.encode(block.prevrandao, block.timestamp, id, i))) % (n - i);
            (eligible[i], eligible[j]) = (eligible[j], eligible[i]);
            c.jurors[i] = eligible[i];
            openCases[eligible[i]] += 1;
        }
        evidence[id].push(Evidence(raiser, reason));
        emit CaseOpened(id, questId, c.jurors);
        emit EvidenceAdded(id, raiser, reason);
    }

    /// @notice Both sides can add evidence (a short note or link). It is public.
    function addEvidence(uint256 id, string calldata text) external {
        Case storage c = _case(id);
        require(msg.sender == c.client || msg.sender == c.freelancer, "Only the two parties");
        require(block.timestamp < c.evidenceEnd && !c.closed, "Evidence is closed");
        require(bytes(text).length > 0 && bytes(text).length <= 300 && evidence[id].length < 11, "Evidence too long or too many");
        evidence[id].push(Evidence(msg.sender, text));
        emit EvidenceAdded(id, msg.sender, text);
    }

    /// @param sealedVote keccak256(abi.encode(caseId, juror, vote, salt))
    function commitVote(uint256 id, bytes32 sealedVote) external {
        Case storage c = _case(id);
        uint256 i = _seat(c, msg.sender);
        require(block.timestamp >= c.evidenceEnd, "Read the evidence first: voting not open");
        require(block.timestamp < c.commitEnd && !c.closed, "Voting is closed");
        require(c.commits[i] == 0 && sealedVote != 0, "Already voted");
        c.commits[i] = sealedVote;
        emit VoteCommitted(id, msg.sender);
    }

    function revealVote(uint256 id, uint8 vote, bytes32 salt) external {
        Case storage c = _case(id);
        uint256 i = _seat(c, msg.sender);
        require(block.timestamp >= c.commitEnd && block.timestamp < c.revealEnd && !c.closed, "Not the reveal period");
        require(c.votes[i] == 0, "Already revealed");
        require(vote == FOR_FREELANCER || vote == FOR_CLIENT, "Invalid vote");
        require(c.commits[i] == keccak256(abi.encode(id, msg.sender, vote, salt)), "Does not match your sealed vote");
        c.votes[i] = vote;
        emit VoteRevealed(id, msg.sender, vote);
    }

    /// @notice Anyone may close a case after the reveal period, or sooner once all three have revealed.
    function finalize(uint256 id) external {
        Case storage c = _case(id);
        require(!c.closed, "Already closed");
        require(block.timestamp >= c.revealEnd || (c.votes[0] != 0 && c.votes[1] != 0 && c.votes[2] != 0), "Still voting");
        c.closed = true;

        uint256 forFreelancer;
        uint256 forClient;
        for (uint256 i; i < PANEL; ++i) {
            if (c.votes[i] == FOR_FREELANCER) forFreelancer++;
            else if (c.votes[i] == FOR_CLIENT) forClient++;
        }
        // A ruling needs at least two matching votes.
        uint8 outcome = forFreelancer >= 2 ? FOR_FREELANCER : forClient >= 2 ? FOR_CLIENT : SPLIT_NONE;
        c.outcome = outcome;

        uint256 pot;
        uint256 winners = outcome == FOR_FREELANCER ? forFreelancer : outcome == FOR_CLIENT ? forClient : 0;
        for (uint256 i; i < PANEL; ++i) {
            address juror = c.jurors[i];
            openCases[juror] -= 1;
            uint256 penalty = c.votes[i] == 0 ? NO_SHOW_PENALTY : (outcome != SPLIT_NONE && c.votes[i] != outcome ? MINORITY_PENALTY : 0);
            if (penalty > stakeOf[juror]) penalty = stakeOf[juror];
            if (penalty > 0) {
                stakeOf[juror] -= penalty;
                pot += penalty;
                emit JurorPenalised(id, juror, penalty);
            }
        }

        uint256 refund;
        if (winners == 0) {
            refund = FEE + pot; // no ruling: the person who raised it gets the fee and penalties
        } else {
            uint256 share = (FEE + pot) / winners;
            refund = FEE + pot - share * winners; // rounding dust
            for (uint256 i; i < PANEL; ++i) {
                if (c.votes[i] == outcome) {
                    coin.safeTransfer(c.jurors[i], share);
                    emit JurorRewarded(id, c.jurors[i], share);
                }
            }
        }
        if (refund > 0) coin.safeTransfer(c.raiser, refund);
        emit CaseClosed(id, outcome);
        IGuildEscrow(escrow).resolveDispute(c.questId, outcome);
    }

    function getCase(uint256 id) external view returns (Case memory) {
        return _case(id);
    }

    function getEvidence(uint256 id) external view returns (Evidence[] memory) {
        return evidence[id];
    }

    function jurorCount() external view returns (uint256) {
        return pool.length;
    }

    function isJuror(address who) external view returns (bool) {
        return poolIndex[who] != 0;
    }

    function _case(uint256 id) private view returns (Case storage c) {
        c = cases[id];
        require(c.client != address(0), "No such case");
    }

    function _seat(Case storage c, address who) private view returns (uint256) {
        for (uint256 i; i < PANEL; ++i) if (c.jurors[i] == who) return i;
        revert("You are not on this jury");
    }
}
