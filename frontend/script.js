/* Guild Hall front end: plain JavaScript and ethers.js. Every rule is enforced by the contracts; this page only shows state and sends transactions. */
const { ethers, GUILD_ARTIFACTS: ART, GUILD_ADDRESSES: PRESET } = window;
const $ = (s) => document.querySelector(s);
const MAINNETS = [1n, 10n, 56n, 137n, 8453n, 42161n];
const STATUS = ["Waiting to be accepted", "In progress", "In dispute", "Completed", "Cancelled"];
const TIMINGS = { demo: [600, 90, 180, 180], real: [604800, 172800, 86400, 86400] };
let signer, me = "", coin, escrow, council, receipts, busy = false;

// Everything read from the chain is untrusted text.
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const linkify = (t) => (/^https?:\/\/\S+$/i.test(t) ? `<a href="${esc(t)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>` : esc(t));
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const gld = (w) => Number(ethers.formatEther(w)).toLocaleString("en", { maximumFractionDigits: 2 });
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const stored = (k) => localStorage.getItem(k) || "";

let toastTimer;
function toast(text, hold) {
  $("#toast").textContent = text;
  clearTimeout(toastTimer);
  if (!hold) toastTimer = setTimeout(() => ($("#toast").textContent = ""), 6000);
}
/* "could not coalesce error" means the wallet returned an error ethers does not recognise: show the wallet's own words. */
const walletMessage = (e) => e.error?.data?.message || e.error?.message || e.info?.error?.data?.message || e.info?.error?.message;
const reason = (e) => e.reason || e.revert?.args?.[0] || walletMessage(e) || e.shortMessage || e.message || "Something went wrong.";

function showTab(name) {
  document.querySelectorAll("main > section").forEach((s) => (s.hidden = s.id !== name));
  document.querySelectorAll("nav button").forEach((b) => (b.dataset.tab === name ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
}

/* Security: nothing is remembered between visits. Every connection asks MetaMask for permission again
   and then for a signature, so reopening the tab or browser never reconnects silently. */
async function forgetPermission() {
  try {
    await window.ethereum.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
  } catch { /* wallets without this method still have to sign below */ }
}

function lock(message) {
  signer = coin = escrow = council = receipts = undefined;
  me = "";
  $("#who").textContent = "Not connected";
  $("#connect").textContent = "Connect wallet";
  $("#signout").hidden = true;
  $("#balance").textContent = "- GLD";
  $("#seat").textContent = "Connect a wallet.";
  $("#deployed").textContent = "";
  ["#questList", "#caseList", "#scrollList", "#board"].forEach((s) => { $(s).innerHTML = ""; $(s).lastHtml = undefined; });
  if (message) toast(message);
}

let connecting = false;
async function connect() {
  if (!window.ethereum) return toast("Install MetaMask, then reload this page.");
  if (connecting) return;
  connecting = true;
  try {
    lock();
    await forgetPermission();
    const provider = new ethers.BrowserProvider(window.ethereum);
    toast("Step 1 of 2: approve the connection in MetaMask…", true);
    try {
      await provider.send("wallet_requestPermissions", [{ eth_accounts: {} }]);
    } catch (e) {
      if (e.code === 4001 || e.info?.error?.code === 4001 || e.error?.code === 4001) throw e; // you said no
      await provider.send("eth_requestAccounts", []);
    }
    const { chainId } = await provider.getNetwork();
    if (MAINNETS.includes(chainId)) return toast("That is a real-money network. Switch MetaMask to Sepolia.");
    const candidate = await provider.getSigner();
    const address = await candidate.getAddress();
    toast("Step 2 of 2: sign the message to confirm it is you…", true);
    const message = `Guild Hall sign-in\nWallet: ${address}\nSite: ${location.host}\nTime: ${new Date().toISOString()}\n\nSigning is free and moves no coins.`;
    const signature = await candidate.signMessage(message);
    if (!same(ethers.verifyMessage(message, signature), address)) throw new Error("The signature does not match this wallet.");
    signer = candidate;
    me = address;
    $("#who").textContent = `${short(me)} · ${chainId === 11155111n ? "Sepolia" : "chain " + chainId}`;
    $("#connect").textContent = "Switch wallet";
    $("#signout").hidden = false;
    toast("Confirmed. You are signed in.");
    await bind();
  } catch (e) {
    lock(`Not connected: ${reason(e)}`);
  } finally {
    connecting = false;
  }
}

async function bind() {
  const coinAddress = stored("gh.coin") || PRESET.coin;
  const escrowAddress = stored("gh.escrow") || PRESET.escrow;
  coin = escrow = council = receipts = undefined;
  $("#use").coin.value = coinAddress;
  $("#use").escrow.value = escrowAddress;
  if (!signer || !ethers.isAddress(coinAddress) || !ethers.isAddress(escrowAddress)) return toast("Deploy a Guild or enter its addresses on The Hall page.");
  if ((await signer.provider.getCode(escrowAddress)) === "0x") return toast("No Guild at that address on this network.");
  coin = new ethers.Contract(coinAddress, ART.GuildCoin.abi, signer);
  escrow = new ethers.Contract(escrowAddress, ART.GuildEscrow.abi, signer);
  council = new ethers.Contract(await escrow.council(), ART.GuildCouncil.abi, signer);
  receipts = new ethers.Contract(await escrow.receipts(), ART.QuestReceipt.abi, signer);
  $("#deployed").textContent = `Council ${short(council.target)} · Scrolls ${short(receipts.target)}`;
  await refresh();
}

/* One transaction at a time, with plain messages. */
async function run(label, work, after) {
  if (busy) return toast("Wait for the current transaction to finish.", true);
  busy = true;
  document.querySelectorAll("main button").forEach((b) => (b.disabled = true));
  try {
    toast(`${label}: confirm in your wallet…`, true);
    const tx = await work();
    toast(`${label}: waiting for the block…`, true);
    await tx.wait();
    toast(`${label}: done.`);
    after?.();
    await refresh();
  } catch (e) {
    toast(`${label} failed: ${reason(e)}`);
  } finally {
    busy = false;
    document.querySelectorAll("main button").forEach((b) => (b.disabled = false));
  }
}

async function allow(spender, amount) {
  if ((await coin.allowance(me, spender)) >= amount) return;
  toast("First allow the contract to take your coins…", true);
  await (await coin.approve(spender, amount)).wait();
}

async function deploy() {
  if (!signer) return toast("Connect your wallet first.");
  if (busy) return;
  busy = true;
  let step = "GuildCoin (step 1 of 2)";
  try {
    // If step 2 failed last time, keep the coin already deployed instead of paying for it again.
    let c;
    const pending = stored("gh.pendingCoin");
    if (pending && (await signer.provider.getCode(pending)) !== "0x") {
      c = new ethers.Contract(pending, ART.GuildCoin.abi, signer);
    } else {
      toast("Deploying GuildCoin (step 1 of 2): confirm in your wallet…", true);
      c = await new ethers.ContractFactory(ART.GuildCoin.abi, ART.GuildCoin.bytecode, signer).deploy();
      await c.waitForDeployment();
      localStorage.setItem("gh.pendingCoin", c.target);
    }
    step = "GuildEscrow (step 2 of 2)";
    toast("Deploying the Guild (step 2 of 2): confirm in your wallet…", true);
    const e = await new ethers.ContractFactory(ART.GuildEscrow.abi, ART.GuildEscrow.bytecode, signer).deploy(c.target, ...TIMINGS[$("#timings").value]);
    await e.waitForDeployment();
    localStorage.removeItem("gh.pendingCoin");
    localStorage.setItem("gh.coin", c.target);
    localStorage.setItem("gh.escrow", e.target);
    await bind();
    toast("Your Guild is open. Copy both addresses to share them.");
  } catch (err) {
    console.error(err);
    toast(`Deploy failed at ${step}: ${reason(err)}`, true);
  } finally {
    busy = false;
  }
}

async function refresh() {
  if (!coin) return;
  $("#balance").textContent = `${gld(await coin.balanceOf(me))} GLD`;
  await Promise.all([drawQuests(), drawCouncil(), drawScrolls(), drawReputation().catch(() => paint("#board", "<p>The juror record could not be loaded from this network connection.</p>"))]);
}

const button = (act, label, id, cls = "") => `<button class="${cls}" data-act="${act}" data-id="${id}">${label}</button>`;
const when = (seconds) => new Date(Number(seconds) * 1000).toLocaleTimeString();

/* The later of the wall clock and the chain's clock, so a phase never looks earlier than the contract sees it. */
const chainNow = async () => Math.max(Date.now() / 1000, (await signer.provider.getBlock("latest")).timestamp);

async function drawQuests() {
  const count = Number(await escrow.questCount());
  const now = await chainNow();
  const cards = [];
  for (let id = count; id >= 1; id--) {
    const q = await escrow.getQuest(id);
    const patron = same(q.client, me), maker = same(q.freelancer, me);
    if (!patron && !maker) continue;
    const s = Number(q.status), submitted = q.reviewDeadline > 0n, expired = submitted && Date.now() / 1000 >= Number(q.reviewDeadline);
    let actions = "";
    if (s === 0 && maker) actions += button("accept", "Accept quest and seal it", id, "gold");
    if (s === 0 && patron) actions += button("cancel", "Cancel and refund", id);
    if (s === 1 && maker && !submitted) actions += `<label>Work link or note<input id="work-${id}" maxlength="300" placeholder="https://…"></label>` + button("submit", "Submit work", id, "gold");
    if (s === 1 && patron && submitted) actions += button("approve", "Approve and pay", id, "gold");
    if (s === 1 && expired) actions += button("claim", "Release (review time over)", id);
    if (s === 1) actions += `<label>Reason for dispute<input id="why-${id}" maxlength="300" placeholder="What is wrong?"></label>` + button("dispute", "Take to council (30 GLD)", id, "wax");
    cards.push(`<article class="card"><h3>#${id} ${esc(q.title)}</h3>
      <span class="tag ${s === 2 ? "hot" : ""}">${STATUS[s]}</span>
      <p>You are the <strong>${patron ? "patron" : "maker"}</strong>. Locked: <strong>${gld(q.remaining)} GLD</strong></p>
      <ol>${q.amounts.map((a, i) => `<li>${gld(a)} GLD ${i < Number(q.current) ? "· paid" : ""}</li>`).join("")}</ol>
      ${submitted ? `<p class="evidence">Submitted: ${linkify(q.work)}<br>Review ends ${new Date(Number(q.reviewDeadline) * 1000).toLocaleString()}</p>` : ""}
      ${s === 2 ? `<p>See case #${q.caseId} on the Council page.</p>` : ""}
      ${actions}</article>`);
  }
  paint("#questList", cards.join("") || `<article class="card">No quests for this wallet yet.</article>`);
}

/* Do not redraw over a field someone is typing in. */
function paint(selector, html) {
  const box = $(selector);
  if (box.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (box.lastHtml === html) return; // redraw only on change, so cards do not flicker
  box.lastHtml = html;
  const typed = [...box.querySelectorAll("input[id]")].map((i) => [i.id, i.value]);
  box.innerHTML = html;
  typed.forEach(([id, value]) => { const i = document.getElementById(id); if (i) i.value = value; });
}

const voteKey = (id) => `gh.vote.${council.target}.${id}.${me}`.toLowerCase();

async function drawCouncil() {
  const [seated, stake, open, size] = await Promise.all([council.isJuror(me), council.stakeOf(me), council.openCases(me), council.jurorCount()]);
  $("#seat").textContent = `${seated ? `You are seated with ${gld(stake)} GLD staked` : "You are not seated"}. Open cases for you: ${open}. Jurors in the pool: ${size}.`;
  const cards = [];
  const now = await chainNow();
  for (let id = Number(await council.caseCount()); id >= 1; id--) {
    const c = await council.getCase(id);
    const seatNo = c.jurors.findIndex((j) => same(j, me));
    const party = same(c.client, me) || same(c.freelancer, me);
    if (seatNo < 0 && !party) continue;
    const [evidence, quest] = await Promise.all([council.getEvidence(id), escrow.getQuest(c.questId)]);
    const revealed = c.votes.filter((v) => v > 0n).length;
    const phase = c.closed ? "closed" : now < Number(c.evidenceEnd) ? "evidence" : now < Number(c.commitEnd) ? "commit" : now < Number(c.revealEnd) && revealed < 3 ? "reveal" : "finalize";
    const label = { closed: "Closed", evidence: `Evidence until ${when(c.evidenceEnd)}`, commit: `Sealed voting until ${when(c.commitEnd)}`, reveal: `Reveal until ${when(c.revealEnd)}`, finalize: "Ready to close" }[phase];
    let actions = "";
    if (phase === "evidence" && party) actions += `<label>Add evidence (public)<input id="ev-${id}" maxlength="300" placeholder="Link or note"></label>` + button("evidence", "Add evidence", id, "gold");
    if (seatNo >= 0 && phase === "commit") {
      actions += c.commits[seatNo] !== ethers.ZeroHash ? "<p>Your sealed vote is in. Come back to reveal it.</p>"
        : button("vote1", "Seal vote: maker is right", id, "gold") + button("vote2", "Seal vote: patron is right", id, "wax");
    }
    if (seatNo >= 0 && phase === "reveal" && c.commits[seatNo] !== ethers.ZeroHash && c.votes[seatNo] === 0n) {
      actions += stored(voteKey(id)) ? button("reveal", "Reveal my vote", id, "gold") : "<p>Your sealed vote was saved in a different browser. Reveal it there.</p>";
    }
    if (phase === "finalize" || (phase === "reveal" && revealed === 3)) actions += button("finalize", "Close case and settle", id, "gold");
    const result = c.closed ? `<p><strong>Ruling: ${["No majority", "Maker wins", "Patron wins"][Number(c.outcome)]}</strong></p>` : "";
    cards.push(`<article class="card"><h3>Case #${id}: ${esc(quest.title)}</h3><span class="tag ${c.closed ? "" : "hot"}">${label}</span>
      <p>You are ${seatNo >= 0 ? "a juror" : "a party"}. Revealed votes: ${revealed} of 3.</p>
      ${quest.work ? `<p class="evidence">Work submitted: ${linkify(quest.work)}</p>` : ""}
      ${evidence.map((e) => `<div class="evidence"><strong>${same(e.by, c.client) ? "Patron" : "Maker"}:</strong> ${linkify(e.text)}</div>`).join("")}
      ${result}${actions}</article>`);
  }
  paint("#caseList", cards.join("") || `<article class="card">No cases involve this wallet.</article>`);
}

async function drawScrolls() {
  const total = Number(await receipts.totalMinted());
  const cards = [];
  for (let id = total; id >= 1; id--) {
    if (!same(await receipts.ownerOf(id), me)) continue;
    const meta = JSON.parse(atob((await receipts.tokenURI(id)).split(",")[1]));
    if (!meta.image.startsWith("data:image/svg+xml;base64,")) continue;
    cards.push(`<article class="card scroll"><img src="${esc(meta.image)}" alt="${esc(meta.name)}"><p>${esc(meta.name)} · NFT #${id}</p></article>`);
  }
  paint("#scrollList", cards.join("") || `<article class="card">No scrolls yet. One is minted for each side when a quest is accepted.</article>`);
}

/* Juror reputation, rebuilt from the council's public events. Nobody can edit it, including us.
   It records how a juror behaved against the majority, which is not proof of honesty. */
async function drawReputation() {
  const latest = await signer.provider.getBlockNumber();
  const from = same(escrow.target, PRESET.escrow || ethers.ZeroAddress) && PRESET.startBlock ? PRESET.startBlock : Math.max(0, latest - 40000);
  const [opened, rewarded, penalised] = await Promise.all(["CaseOpened", "JurorRewarded", "JurorPenalised"].map((name) => council.queryFilter(name, from)));
  const record = new Map();
  const of = (address) => {
    if (!record.has(address)) record.set(address, { drawn: 0, majority: 0, minority: 0, missed: 0, net: 0n });
    return record.get(address);
  };
  const noShow = await council.NO_SHOW_PENALTY();
  opened.forEach((e) => e.args.jurors.forEach((j) => of(j).drawn++));
  rewarded.forEach((e) => { of(e.args.juror).majority++; of(e.args.juror).net += e.args.amount; });
  penalised.forEach((e) => { const r = of(e.args.juror); e.args.amount >= noShow ? r.missed++ : r.minority++; r.net -= e.args.amount; });
  const title = (r) => (r.missed ? "Absent-minded" : r.majority >= 3 && !r.minority ? "Elder" : r.majority > r.minority ? "Trusted" : "Apprentice");
  const rows = [...record].sort(([, a], [, b]) => b.majority - b.minority - b.missed - (a.majority - a.minority - a.missed));
  paint("#board", rows.length
    ? `<table><thead><tr><th>Juror</th><th>Rank</th><th>Drawn</th><th>With majority</th><th>Against</th><th>Missed</th><th>GLD won or lost</th></tr></thead><tbody>${rows
        .map(([a, r]) => `<tr><td>${short(a)}${same(a, me) ? " (you)" : ""}</td><td><span class="tag">${title(r)}</span></td><td>${r.drawn}</td><td>${r.majority}</td><td>${r.minority}</td><td>${r.missed}</td><td>${r.net > 0n ? "+" : ""}${gld(r.net)}</td></tr>`)
        .join("")}</tbody></table>`
    : "<p>No cases yet. The record fills in after the first ruling.</p>");
}

const value = (id) => ($("#" + id)?.value || "").trim();
async function seal(id, choice) {
  const salt = ethers.hexlify(ethers.randomBytes(32));
  const hash = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "address", "uint8", "bytes32"], [id, me, choice, salt]));
  // Saved before sending: without it the vote cannot be revealed.
  localStorage.setItem(voteKey(id), JSON.stringify({ choice, salt }));
  return run("Seal vote", () => council.commitVote(id, hash));
}

const ACTIONS = {
  faucet: () => run("Draw coins", () => coin.faucet()),
  accept: (id) => run("Accept quest", () => escrow.acceptQuest(id), () => { $("#seal").classList.remove("show"); void $("#seal").offsetWidth; $("#seal").classList.add("show"); }),
  cancel: (id) => run("Cancel quest", () => escrow.cancelQuest(id)),
  submit: (id) => (value("work-" + id) ? run("Submit work", () => escrow.submitWork(id, value("work-" + id))) : toast("Add a link or note first.")),
  approve: (id) => run("Approve and pay", () => escrow.approveWork(id)),
  claim: (id) => run("Release payment", () => escrow.claimAfterReview(id)),
  dispute: (id) => {
    const why = value("why-" + id);
    if (!why) return toast("Give a reason for the dispute first.");
    return run("Open dispute", async () => { await allow(escrow.target, await council.FEE()); return escrow.openDispute(id, why); });
  },
  join: () => run("Join the council", async () => { await allow(council.target, await council.STAKE()); return council.join(); }),
  leave: () => run("Leave the council", () => council.leave()),
  evidence: (id) => (value("ev-" + id) ? run("Add evidence", () => council.addEvidence(id, value("ev-" + id))) : toast("Write the evidence first.")),
  vote1: (id) => seal(id, 1),
  vote2: (id) => seal(id, 2),
  reveal: (id) => { const v = JSON.parse(stored(voteKey(id))); return run("Reveal vote", () => council.revealVote(id, v.choice, v.salt)); },
  finalize: (id) => run("Close case", () => council.finalize(id)),
};

document.addEventListener("click", (event) => {
  const b = event.target.closest("button");
  if (!b) return;
  if (b.dataset.tab) return showTab(b.dataset.tab);
  if (b.dataset.act === "deploy") return deploy();
  if (b.dataset.act) {
    if (!coin) return toast("Connect your wallet and set the Guild addresses first.");
    ACTIONS[b.dataset.act](Number(b.dataset.id));
  }
});
$("#connect").addEventListener("click", () => connect().catch((e) => toast(reason(e))));
$("#use").addEventListener("submit", (e) => {
  e.preventDefault();
  const { coin: c, escrow: g } = e.target;
  if (!ethers.isAddress(c.value.trim()) || !ethers.isAddress(g.value.trim())) return toast("Both must be valid 0x addresses.");
  localStorage.setItem("gh.coin", c.value.trim());
  localStorage.setItem("gh.escrow", g.value.trim());
  bind().catch((err) => toast(reason(err)));
});
$("#send").addEventListener("submit", (e) => {
  e.preventDefault();
  const to = e.target.to.value.trim(), amount = e.target.amount.value.trim();
  if (!coin) return toast("Connect your wallet first.");
  if (!ethers.isAddress(to) || !/^\d+(\.\d+)?$/.test(amount)) return toast("Enter a wallet address and a number.");
  run("Send coins", () => coin.transfer(to, ethers.parseEther(amount)), () => e.target.reset());
});
$("#post").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!coin) return toast("Connect your wallet first.");
  const f = e.target;
  const parts = f.amounts.value.split(",").map((p) => p.trim()).filter(Boolean);
  if (!ethers.isAddress(f.freelancer.value.trim())) return toast("Enter the freelancer's wallet address.");
  if (!parts.length || parts.length > 10 || !parts.every((p) => /^\d+(\.\d+)?$/.test(p) && Number(p) > 0)) return toast("Enter 1 to 10 positive numbers, separated by commas.");
  const amounts = parts.map((p) => ethers.parseEther(p));
  const total = amounts.reduce((a, b) => a + b, 0n);
  run("Post quest", async () => { await allow(escrow.target, total); return escrow.createQuest(f.freelancer.value.trim(), f.title.value.trim(), amounts); }, () => f.reset());
});

$("#signout").addEventListener("click", async () => { await forgetPermission(); lock("Signed out."); });
window.ethereum?.on?.("accountsChanged", (accounts) => {
  if (me && !(accounts?.[0] && same(accounts[0], me))) lock("Wallet changed. Click Connect wallet to confirm the new one.");
});
// A reopened tab or browser starts signed out, and any earlier site permission is withdrawn.
if (window.ethereum) forgetPermission();
window.ethereum?.on?.("chainChanged", () => location.reload());
setInterval(() => { if (!busy && !document.hidden) refresh().catch(() => {}); }, 10000);
showTab("hall");
