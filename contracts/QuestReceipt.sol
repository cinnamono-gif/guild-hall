// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";

/// @title QuestReceipt, a sealed scroll minted when a quest is accepted
/// @notice The picture and details live fully on-chain. Only the escrow that deployed it can mint.
contract QuestReceipt is ERC721 {
    using Strings for uint256;

    struct Scroll {
        uint256 questId;
        uint256 reward;
        uint256 milestones;
        bool patronCopy;
    }

    address public immutable escrow;
    uint256 public totalMinted;
    mapping(uint256 => Scroll) public scrolls;

    constructor() ERC721("Guild Quest Receipt", "GQR") {
        escrow = msg.sender;
    }

    function mint(address to, uint256 questId, uint256 reward, uint256 milestones, bool patronCopy) external {
        require(msg.sender == escrow, "Only the Guild");
        uint256 tokenId = ++totalMinted;
        scrolls[tokenId] = Scroll(questId, reward, milestones, patronCopy);
        // _mint, not _safeMint: no callback into the receiver while a quest is being accepted.
        _mint(to, tokenId);
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        Scroll memory s = scrolls[tokenId];
        string memory role = s.patronCopy ? "Patron copy" : "Maker copy";
        string memory quest = string.concat("Quest #", s.questId.toString());
        string memory reward = string.concat((s.reward / 1 ether).toString(), " GLD");
        string memory json = string.concat(
            '{"name":"', quest, " receipt - ", role, '","description":"Minted when the quest was accepted.",',
            '"attributes":[{"trait_type":"Reward","value":"', reward, '"},{"trait_type":"Role","value":"', role, '"}],',
            '"image":"data:image/svg+xml;base64,', Base64.encode(bytes(_svg(quest, reward, s.milestones, role))), '"}'
        );
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function _svg(string memory quest, string memory reward, uint256 milestones, string memory role)
        private
        pure
        returns (string memory)
    {
        string memory frame = string.concat(
            '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="400" viewBox="0 0 320 400">',
            '<rect width="320" height="400" rx="18" fill="#f3e4bd"/>',
            '<rect x="14" y="14" width="292" height="372" rx="10" fill="none" stroke="#7a4b1f" stroke-width="3"/>',
            '<g font-family="Georgia,serif" text-anchor="middle" fill="#3d2410">',
            '<text x="160" y="68" font-size="26">GUILD HALL</text><text x="160" y="96" font-size="14">Sealed quest receipt</text>'
        );
        return string.concat(
            frame,
            '<text x="160" y="160" font-size="30">', quest, '</text><text x="160" y="200" font-size="22">', reward, "</text>",
            '<text x="160" y="232" font-size="14">', milestones.toString(), " milestone(s) - ", role, "</text></g>",
            '<circle cx="160" cy="316" r="42" fill="#8e1f1f"/>',
            '<text x="160" y="326" font-size="28" font-family="Georgia,serif" text-anchor="middle" fill="#f3e4bd">G</text></svg>'
        );
    }
}
