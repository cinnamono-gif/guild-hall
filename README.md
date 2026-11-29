# Guild Hall

MG3012 Blockchain Technology for Business · Final project · Fall 2026 · Instructor: Dr. Usama Arshad
Group: Manal Imran (24i-5610) · Fatima Kamran (24i-5594)

## Theme
A medieval craft guild. A **patron** (client) posts a **quest**, a **maker** (freelancer) completes it, and a staked **council** settles disputes. Rewards are paid in **GuildCoin (GLD)**, and accepting a quest seals a **scroll**, an NFT receipt.

## Features
- **GuildCoin (ERC-20)** with a faucet and wallet-to-wallet transfer.
- **Quest escrow** with up to ten milestones, review deadline and auto-release.
- **Scroll receipts (ERC-721)** minted to both sides on acceptance; art and details are stored on-chain.
- **Council disputes:** three jurors drawn from stakers, an evidence period, sealed (commit-reveal) voting, time limits, rewards and penalties.
- **Juror reputation board:** each juror's rank, cases, majority and minority votes, missed votes and net GLD, rebuilt from public events so nobody can edit it.
- Wallet connect that asks for permission and a signature every time (nothing is remembered after the tab closes), themed responsive interface, plain-words rules page.

## Contracts (`contracts/`)
| Contract | State-changing functions |
| --- | --- |
| `GuildCoin` | `faucet` (plus standard ERC-20) |
| `GuildEscrow` | `createQuest`, `acceptQuest`, `submitWork`, `approveWork`, `claimAfterReview`, `cancelQuest`, `openDispute`, `resolveDispute` |
| `GuildCouncil` | `join`, `leave`, `openCase`, `addEvidence`, `commitVote`, `revealVote`, `finalize` |
| `QuestReceipt` | `mint` (escrow only, plus standard ERC-721) |

Deploying `GuildEscrow` also creates `QuestReceipt` and `GuildCouncil`. Built on OpenZeppelin 5.

### How the council stays honest
| Rule | Value |
| --- | --- |
| Stake to sit | 100 GLD |
| Dispute fee (paid by whoever raises it) | 30 GLD |
| Vote against the majority | lose 10 GLD |
| Fail to reveal | lose 20 GLD |
| Majority (2 of 3) | shares the fee and penalties |
| No two matching votes | nothing moves; fee returns to the raiser |

Parties are never drawn for their own case. Voting opens only after evidence closes, and votes are sealed so jurors cannot copy each other. Jurors pay their own gas and are rewarded in GLD.

Rulings: **maker wins** pays the current milestone and the quest continues; **patron wins** refunds everything still locked and ends the quest.

## Tools
Solidity 0.8.24, OpenZeppelin 5, Hardhat, ethers.js 6, MetaMask, plain HTML/CSS/JavaScript.

## Run it
```
npm install
npm test          # contract tests
npm run build     # compile and write frontend/contracts.js
npm start         # http://127.0.0.1:5500
```

## Deploy on Sepolia
1. In MetaMask choose Sepolia and the account that will deploy (it needs test ETH).
2. `npm start`, open the page, **Connect wallet**.
3. On **The Hall**, pick *Demo: minutes* or *Real: days*, then **Deploy a new Guild** and confirm both transactions.
4. Copy the two addresses into `frontend/config.js` and into the table below.

Demo timings: review 10 minutes, evidence 90 s, sealed voting 3 minutes, reveal 3 minutes.

| Contract | Sepolia address |
| --- | --- |
| GuildCoin | [`0x4ed0bAbF6f3a9C880f6Cb34C1C9A7D56568b0ceF`](https://sepolia.etherscan.io/address/0x4ed0bAbF6f3a9C880f6Cb34C1C9A7D56568b0ceF) |
| GuildEscrow (main contract) | [`0x366bac137796D17C4874aeF0579333cc5A8a46c7`](https://sepolia.etherscan.io/address/0x366bac137796D17C4874aeF0579333cc5A8a46c7) |
| GuildCouncil | [`0xd9826BF91778c83c5fb08fdD17f911a92b47E749`](https://sepolia.etherscan.io/address/0xd9826BF91778c83c5fb08fdD17f911a92b47E749) |
| QuestReceipt (NFT) | [`0x188c273B73922D5096dfF25b2a59351D8fD5059e`](https://sepolia.etherscan.io/address/0x188c273B73922D5096dfF25b2a59351D8fD5059e) |

GitHub repository: https://github.com/cinnamono-gif/guild-hall

## Demo script (2–3 minutes)
Prepare beforehand: deploy, draw coins for all five wallets, seat three jurors.
1. Patron posts a quest (100, 200 GLD).
2. Maker accepts: the seal stamps; open **My scrolls**.
3. Maker submits a link; patron approves milestone 1.
4. Maker submits again; patron takes it to the council; maker adds evidence.
5. Jurors seal votes, then reveal; close the case and show rewards and penalties.

## Limitations
Not audited; test network only. The contract cannot know who truly deserved to win, so an honest minority juror is still penalised. The jury draw uses block randomness, which validators can influence (a production system would use a verifiable random oracle). One person can use several wallets to take several seats. Evidence and work links are public and permanent. A vote can only be revealed from the browser that sealed it.

Built with AI assistance (Claude Code); the group reviewed it and is responsible for it.
