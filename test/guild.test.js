const assert = require("node:assert/strict");
const hre = require("hardhat");
const { ethers, network } = hre;

const G = (n) => ethers.parseEther(String(n));
const wait = async (s) => { await network.provider.send("evm_increaseTime", [s]); await network.provider.send("evm_mine"); };
const REVIEW = 600, EVIDENCE = 60, COMMIT = 60, REVEAL = 60;
const FREELANCER_WINS = 1, CLIENT_WINS = 2, NONE = 0;

async function fails(promise, text) {
  await assert.rejects(promise, (e) => String(e.message).includes(text) || !console.log("GOT:", String(e.message).slice(0, 300)) && false, `expected "${text}"`);
}

async function hall() {
  const [client, freelancer, j1, j2, j3, stranger] = await ethers.getSigners();
  const coin = await (await ethers.getContractFactory("GuildCoin")).deploy();
  const escrow = await (await ethers.getContractFactory("GuildEscrow")).deploy(coin.target, REVIEW, EVIDENCE, COMMIT, REVEAL);
  const council = await ethers.getContractAt("GuildCouncil", await escrow.council());
  const receipts = await ethers.getContractAt("QuestReceipt", await escrow.receipts());
  for (const s of [client, freelancer, j1, j2, j3]) await coin.connect(s).faucet();
  await coin.connect(client).approve(escrow.target, G(500));
  await coin.connect(freelancer).approve(escrow.target, G(100));
  const seat = async () => {
    for (const j of [j1, j2, j3]) {
      await coin.connect(j).approve(council.target, G(100));
      await council.connect(j).join();
    }
  };
  return { client, freelancer, j1, j2, j3, stranger, coin, escrow, council, receipts, seat };
}

async function activeQuest(h) {
  await h.escrow.connect(h.client).createQuest(h.freelancer.address, "Forge a logo", [G(100), G(200)]);
  await h.escrow.connect(h.freelancer).acceptQuest(1);
  await h.escrow.connect(h.freelancer).submitWork(1, "https://example.test/logo");
}

async function vote(h, juror, choice, reveal = true) {
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const sealed = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "address", "uint8", "bytes32"], [1, juror.address, choice, salt]));
  return { commit: () => h.council.connect(juror).commitVote(1, sealed), reveal: () => h.council.connect(juror).revealVote(1, choice, salt), salt };
}

async function runCase(h, choices) {
  await h.seat();
  await activeQuest(h);
  await h.escrow.connect(h.client).openDispute(1, "Logo does not match the brief");
  await wait(EVIDENCE);
  const votes = [];
  for (const [i, juror] of [h.j1, h.j2, h.j3].entries()) {
    if (choices[i] === null) continue;
    const v = await vote(h, juror, choices[i]);
    await v.commit();
    votes.push(v);
  }
  await wait(COMMIT);
  for (const v of votes) await v.reveal();
  await wait(REVEAL);
  await h.council.finalize(1);
}

describe("Guild Hall", () => {
  it("faucet has a cooldown", async () => {
    const h = await hall();
    await fails(h.coin.connect(h.client).faucet(), "Come back in an hour");
  });

  it("accepting a quest mints an NFT receipt to both sides with on-chain art", async () => {
    const h = await hall();
    await h.escrow.connect(h.client).createQuest(h.freelancer.address, "Forge a logo", [G(100), G(200)]);
    assert.equal(await h.coin.balanceOf(h.escrow.target), G(300));
    await fails(h.escrow.connect(h.stranger).acceptQuest(1), "Not yours to accept");
    await h.escrow.connect(h.freelancer).acceptQuest(1);
    assert.equal(await h.receipts.ownerOf(1), h.client.address);
    assert.equal(await h.receipts.ownerOf(2), h.freelancer.address);
    const json = JSON.parse(Buffer.from((await h.receipts.tokenURI(1)).split(",")[1], "base64").toString());
    assert.match(json.name, /Quest #1 receipt - Patron copy/);
    assert.match(Buffer.from(json.image.split(",")[1], "base64").toString(), /<svg[\s\S]*GUILD HALL[\s\S]*300 GLD[\s\S]*<\/svg>/);
    await fails(h.receipts.mint(h.stranger.address, 9, G(1), 1, true), "Only the Guild");
  });

  it("pays on approval, or after the review period if the client is silent", async () => {
    const h = await hall();
    await activeQuest(h);
    const start = await h.coin.balanceOf(h.freelancer.address);
    await fails(h.escrow.connect(h.stranger).approveWork(1), "Nothing to approve");
    await h.escrow.connect(h.client).approveWork(1);
    await h.escrow.connect(h.freelancer).submitWork(1, "final files");
    await fails(h.escrow.connect(h.stranger).claimAfterReview(1), "Review still open");
    await wait(REVIEW);
    await h.escrow.connect(h.stranger).claimAfterReview(1);
    assert.equal((await h.coin.balanceOf(h.freelancer.address)) - start, G(300));
    assert.equal((await h.escrow.getQuest(1)).status, 3n);
  });

  it("client can cancel only before acceptance", async () => {
    const h = await hall();
    await h.escrow.connect(h.client).createQuest(h.freelancer.address, "A", [G(50)]);
    await h.escrow.connect(h.client).cancelQuest(1);
    assert.equal(await h.coin.balanceOf(h.client.address), G(1000));
    await h.escrow.connect(h.client).createQuest(h.freelancer.address, "B", [G(50)]);
    await h.escrow.connect(h.freelancer).acceptQuest(2);
    await fails(h.escrow.connect(h.client).cancelQuest(2), "Cannot cancel");
  });

  it("needs three eligible jurors and enforces the time windows", async () => {
    const h = await hall();
    await activeQuest(h);
    await fails(h.escrow.connect(h.client).openDispute(1, "bad"), "Not enough jurors");
    await h.seat();
    await h.escrow.connect(h.client).openDispute(1, "bad");
    const seated = (await h.council.getCase(1)).jurors;
    assert.equal(new Set(seated).size, 3);
    assert.ok(!seated.includes(h.client.address) && !seated.includes(h.freelancer.address));
    await fails(h.escrow.connect(h.client).approveWork(1), "Nothing to approve");
    await h.council.connect(h.freelancer).addEvidence(1, "Here is the signed brief");
    await fails(h.council.connect(h.stranger).addEvidence(1, "hi"), "Only the two parties");
    const v = await vote(h, h.j1, FREELANCER_WINS);
    await fails(v.commit(), "voting not open");
    await wait(EVIDENCE);
    await fails(h.council.connect(h.freelancer).addEvidence(1, "late"), "Evidence is closed");
    await fails(h.council.connect(h.stranger).commitVote(1, ethers.id("x")), "not on this jury");
    await v.commit();
    await fails(v.reveal(), "Not the reveal period");
    await fails(h.council.connect(h.j1).leave(), "Finish your cases first");
    await wait(COMMIT);
    await fails(h.council.connect(h.j1).revealVote(1, CLIENT_WINS, v.salt), "Does not match");
    await v.reveal();
    await fails(h.council.finalize(1), "Still voting");
    await fails(h.escrow.resolveDispute(1, 1), "Only the council");
  });

  it("majority is rewarded, minority is penalised, freelancer is paid", async () => {
    const h = await hall();
    const before = await h.coin.balanceOf(h.freelancer.address);
    await runCase(h, [FREELANCER_WINS, FREELANCER_WINS, CLIENT_WINS]);
    assert.equal((await h.council.getCase(1)).outcome, 1n);
    assert.equal((await h.coin.balanceOf(h.freelancer.address)) - before, G(100));
    // 900 after staking, plus half of fee 30 + penalty 10.
    assert.equal(await h.coin.balanceOf(h.j1.address), G(920));
    assert.equal(await h.coin.balanceOf(h.j2.address), G(920));
    assert.equal(await h.council.stakeOf(h.j3.address), G(90));
    assert.equal((await h.escrow.getQuest(1)).status, 1n);
    await h.coin.connect(h.j3).approve(h.council.target, G(10));
    await h.council.connect(h.j3).join(); // tops the stake back up
    assert.equal(await h.council.stakeOf(h.j3.address), G(100));
    await h.council.connect(h.j3).leave();
  });

  it("client win refunds the rest and ends the quest; no-show loses more", async () => {
    const h = await hall();
    await runCase(h, [CLIENT_WINS, CLIENT_WINS, null]);
    assert.equal((await h.escrow.getQuest(1)).status, 4n);
    assert.equal(await h.coin.balanceOf(h.client.address), G(970)); // all 300 back, 30 fee spent
    assert.equal(await h.council.stakeOf(h.j3.address), G(80));
    assert.equal(await h.coin.balanceOf(h.j1.address), G(925));
  });

  it("without two matching votes nothing moves and the raiser gets the fee back", async () => {
    const h = await hall();
    await runCase(h, [FREELANCER_WINS, CLIENT_WINS, null]);
    const q = await h.escrow.getQuest(1);
    assert.equal((await h.council.getCase(1)).outcome, BigInt(NONE));
    assert.equal(q.status, 1n);
    assert.equal(q.remaining, G(300));
    assert.equal(await h.coin.balanceOf(h.client.address), G(720)); // 700 + fee 30 - back, + 20 no-show penalty
    assert.equal(await h.council.stakeOf(h.j1.address), G(100));
    await fails(h.escrow.claimAfterReview(1), "Review still open");
  });
});
