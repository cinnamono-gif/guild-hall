// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title GuildCoin (GLD), the native token of the Guild Hall
/// @notice Practice token for a test network. Anyone can draw some from the faucet once an hour.
contract GuildCoin is ERC20 {
    uint256 public constant FAUCET_AMOUNT = 1_000 ether;
    uint256 public constant FAUCET_COOLDOWN = 1 hours;
    mapping(address => uint256) public lastDraw;

    constructor() ERC20("GuildCoin", "GLD") {}

    function faucet() external {
        require(lastDraw[msg.sender] == 0 || block.timestamp >= lastDraw[msg.sender] + FAUCET_COOLDOWN, "Come back in an hour");
        lastDraw[msg.sender] = block.timestamp;
        _mint(msg.sender, FAUCET_AMOUNT);
    }
}
