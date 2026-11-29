// Writes frontend/contracts.js (ABIs and bytecode) and copies ethers, so the page needs no build step or CDN.
const fs = require("node:fs");
const path = require("node:path");

const out = {};
for (const name of ["GuildCoin", "GuildEscrow", "GuildCouncil", "QuestReceipt"]) {
  const artifact = require(`./artifacts/contracts/${name}.sol/${name}.json`);
  out[name] = { abi: artifact.abi, bytecode: artifact.bytecode };
}
fs.writeFileSync(path.join(__dirname, "frontend/contracts.js"), "window.GUILD_ARTIFACTS = " + JSON.stringify(out) + ";\n");
fs.copyFileSync(require.resolve("ethers").replace(/lib\.commonjs.*$/, "dist/ethers.umd.min.js"), path.join(__dirname, "frontend/ethers.umd.min.js"));
console.log("wrote frontend/contracts.js and frontend/ethers.umd.min.js");
