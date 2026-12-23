#!/usr/bin/env node
"use strict";
// The GasTrace operator page in Chromium against a local chain: ChainIntegrate's wallet (simulated through
// EIP-6963, the factory's owner) creates a register for a supplier's account, without its data key: no
// password and no recovery code here, the supplier makes them at the first sign-in (review X-02).
//
//   npx hardhat node &
//   node scripts/operator-demo.js [screenshots-dir]

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");
const { ethers } = require("ethers");
const O = require("./lib/owner");
const S = require("../shared");

const RPC = process.env.RPC || "http://127.0.0.1:8545";
const SHOTS = process.argv[2] || null;

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".ico": "image/x-icon" };
  const server = http.createServer((req, res) => {
    const file = path.join(dir, req.url === "/" ? "index.html" : req.url.split("?")[0]);
    if (!file.startsWith(dir) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
}

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC);
  const accounts = await provider.send("eth_accounts", []);
  const ci = await provider.getSigner(accounts[0]);
  const { chainId } = await provider.getNetwork();
  const f = await O.deployFactory(ci, 2);

  // The supplier's account (answers as a Universal Profile).
  const { abi, bytecode } = require("../artifacts/contracts/test/MockContractAccount.sol/MockContractAccount.json");
  const account = await new ethers.ContractFactory(abi, bytecode, ci).deploy(ethers.Wallet.createRandom().address);
  await account.waitForDeployment();
  const supplier = await account.getAddress();

  // The page reads through the relayer's proxy (/gcr/rpc), as in production.
  const { createRelayer } = require("../relayer/relay");
  const allowedOrigins = []; // the page's origin, once its server runs
  const relayerServer = createRelayer({
    provider,
    wallet: await provider.getSigner(accounts[1]),
    config: { chainId: Number(chainId), factory: f.address, rpc: RPC, allowedOrigins, alertsFile: path.join(os.tmpdir(), `gcr-alerts-${process.pid}.json`), limits: { rpcPerIpPerMinute: 100000 } },
    logger: () => {},
  }).server;
  await new Promise((res) => relayerServer.listen(0, "127.0.0.1", res));
  const relayerUrl = `http://127.0.0.1:${relayerServer.address().port}`;

  const cfg = path.join(os.tmpdir(), `gcr-operator-config-${process.pid}.json`);
  fs.writeFileSync(cfg, JSON.stringify({ rpc: `${relayerUrl}/gcr/rpc`, chainId: Number(chainId), relayer: relayerUrl, factory: f.address, factoryBlock: f.block }));
  execFileSync("node", [path.join(__dirname, "build-admin.js")], { env: { ...process.env, GCR_ADMIN_CONFIG: cfg }, stdio: "inherit" });
  const web = await serve(path.join(__dirname, "..", "admin", "www"));
  const url = `http://127.0.0.1:${web.address().port}/operator.html`;
  allowedOrigins.push(new URL(url).origin);

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, locale: "it-IT" });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // ChainIntegrate's wallet: EIP-6963, the factory's owner; the ChainIntegrate Account extension is announced
  // too and must be left out (it never signs ChainIntegrate's administration).
  await page.exposeFunction("__wallet", async (method, params) => {
    if (method === "eth_requestAccounts") return [accounts[0]];
    if (method === "eth_chainId") return "0x" + Number(chainId).toString(16);
    if (method === "personal_sign") return ci.signMessage(ethers.getBytes(params[0]));
    if (method === "eth_sendTransaction") {
      const tx = await ci.sendTransaction({ to: params[0].to, data: params[0].data });
      return tx.hash;
    }
    throw new Error("method " + method);
  });
  await page.addInitScript(() => {
    const announce = (info, provider) => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info, provider } }));
    const wallet = { request: ({ method, params }) => window.__wallet(method, params || []) };
    const clients = { request: () => Promise.reject(new Error("the clients' extension must not be used here")) };
    window.addEventListener("eip6963:requestProvider", () => {
      announce({ uuid: "u1", name: "Universal Profiles", icon: "data:,", rdns: "io.lukso.up" }, wallet);
      announce({ uuid: "u2", name: "ChainIntegrate Account", icon: "data:,", rdns: "it.chainintegrate.account" }, clients);
    });
  });

  let n = 0;
  const shot = async (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, `operator-${String(++n).padStart(2, "0")}-${name}.png`), fullPage: true });
  const click = (name) => page.getByRole("button", { name, exact: true }).first().click();
  const see = async (text) => {
    try {
      await page.getByText(text, { exact: false }).first().waitFor({ timeout: 30000 });
    } catch (e) {
      console.log("PAGE:", await page.locator("#app").innerText(), "\nERRORS:", errors);
      throw e;
    }
  };

  await page.goto(url);
  await see("Collega il wallet della UP di ChainIntegrate");
  await shot("connect");
  await click("Collega il wallet della UP di ChainIntegrate");
  await see("proprietario della Factory");
  await see("Nessun registro.");

  // A non-profile owner is refused; the page asks no password and shows no recovery code.
  await page.getByLabel("Nome dell'azienda (nome della collezione)").fill("Argonia Gas Tecnici");
  await page.getByLabel("Sigla (maiuscole, 3-8 caratteri)").fill("argcyl");
  await page.getByLabel("Account ChainIntegrate del fornitore (indirizzo 0x…)").fill(accounts[1]);
  const noSecrets = (await page.locator("input[type=password]").count()) === 0;
  await click("Crea il registro");
  await see("non è una Universal Profile");
  await page.getByLabel("Account ChainIntegrate del fornitore (indirizzo 0x…)").fill(supplier);
  await shot("form");
  await click("Crea il registro");
  await see("Registro creato.");
  await shot("created");
  const pageText = await page.locator("main").innerText();

  // The last step: the supplier's e-mail for the handover alerts, signed in the wallet; the register's status.
  await see("Ultimo passo: la mail per gli avvisi di cessione");
  const beforeAlerts = await page.locator("table.registers > tbody").innerText();
  await page.getByLabel("Mail (separate da virgola, al massimo 5)").first().fill("ufficio@example.com");
  await click("Salva avvisi");
  await see("Avvisi di cessione impostati.");
  await shot("alerts");
  const afterAlerts = await page.locator("table.registers > tbody").innerText();

  // The relayer (0.3.6): its address, balance and activity; a register's line opens its activity.
  const relayerText = await page.locator(".relayer").innerText();
  await page.locator("table.registers button.linkish").first().click();
  await see("Attività di Argonia Gas Tecnici");
  const registerDetail = await page.locator("tr.detail").innerText();
  await shot("relayer");

  // The register: the factory's, owned by the supplier, without its data key yet.
  const address = (await page.locator(".result a.mono").first().innerText()).trim();
  const ctx = await O.context({ provider, registry: address });
  const reg = new ethers.Contract(address, O.REGISTRY_ABI, provider);
  const checks = [
    ["register made by the factory", await new ethers.Contract(f.address, O.FACTORY_ABI, provider).isRegistry(address)],
    ["owned by the supplier's account", (await reg.owner()) === supplier],
    ["symbol upper case", Buffer.from((await reg.getData(ethers.id("LSP4TokenSymbol"))).slice(2), "hex").toString() === "ARGCYL"],
    ["no password asked, no recovery code shown", noSecrets && !/CODICE DI RECUPERO/.test(pageText)],
    ["created without its data key (the supplier makes it)", !(await O.hasDataKey(ctx))],
    ["listed on the page", (await page.locator("main").innerText()).includes("Argonia Gas Tecnici")],
    ["the register's status lists what is left: alerts, the first sign-in, a phone", /avvisi di cessione da impostare/.test(beforeAlerts) && /primo accesso del fornitore/.test(beforeAlerts) && /nessun telefono/.test(beforeAlerts)],
    ["handover alerts set from the page, signed by the factory's owner", /Avvisi a u\*\*\*@example\.com/.test(afterAlerts) && !/avvisi di cessione da impostare/.test(afterAlerts)],
    ["the relayer's address, balance and activity; a register's activity on its line (0.3.6)", /Indirizzo: 0x[0-9a-fA-F]{40}/.test(relayerText) && /LYX/.test(relayerText) && /Attività degli ultimi 30 giorni/.test(relayerText) && /Solo i conteggi/.test(registerDetail)],
    ["no page errors", errors.length === 0],
  ];
  let ok = true;
  for (const [name, pass] of checks) {
    console.log(`${pass ? "ok  " : "FAIL"} ${name}`);
    ok = ok && pass;
  }
  if (!ok) console.log("errors:", errors);
  await browser.close();
  web.close();
  fs.unlinkSync(cfg);
  execFileSync("node", [path.join(__dirname, "build-admin.js")], { stdio: "ignore" });
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
