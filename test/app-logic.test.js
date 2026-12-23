"use strict";
// The app's logic against the local chain and the relayer: the demo, step by step.

const { expect } = require("chai");
const { ethers } = require("hardhat");
const { createRelayer } = require("../relayer/relay");
const O = require("../scripts/lib/owner");
const S = require("../shared");
const A = require("../app/src/logic");

class MemoryStorage {
  constructor() {
    this.m = {};
  }
  getItem(k) {
    return k in this.m ? this.m[k] : null;
  }
  setItem(k, v) {
    this.m[k] = String(v);
  }
}

describe("app logic", function () {
  this.timeout(120000);
  const password = "le bombole di argon tornano vuote";
  let ctx, server, base, mails, phone, reg, customerA, customerB, refill, names, types, now;

  const signDigests = (wallet) => async (digests) => digests.map((d) => wallet.signingKey.sign(d).serialized);

  async function scan(code, counterparty, kind) {
    const c = await reg.readCylinder(code);
    const p = A.propose(c, counterparty, kind, names, types, now);
    return { ...c, gas: c.info ? c.info.gas : "argon", ...p };
  }

  async function record({ counterparty, kind, number, lines, mailTo, wallet = phone, registry = reg, outbox = new A.Outbox(new MemoryStorage()) }) {
    const built = await A.buildDocument({ registry, operator: wallet.address, counterparty, kind, number, lines, now });
    const mail = mailTo ? A.buildMail({ lang: "it", company: "Argonia Gas Tecnici", counterparty, kind, number: built.number, lines, now, recipients: mailTo }) : null;
    const item = await A.signDocument({ registry, operator: wallet.address, built, mail, signDigests: signDigests(wallet), meta: { kind, number: built.number } });
    outbox.add(item);
    const sent = await A.sendItem(item, { relayer: base, pollMs: 20, onUpdate: (i) => outbox.update(i) });
    return { built, mail, item: sent, outbox };
  }

  before(async function () {
    const [chainIntegrate, relayerSigner] = await ethers.getSigners();
    const owner = ethers.Wallet.createRandom().connect(ethers.provider);
    phone = ethers.Wallet.createRandom();
    const f = await O.deployFactory(chainIntegrate, 2);
    const factory = new ethers.Contract(f.address, O.FACTORY_ABI, chainIntegrate);
    const prepared = await O.prepareRegistry({ factory });
    const r = await O.createRegistry({ factory, prepared, owner: owner.address, name: "Argonia Gas Tecnici cylinders", symbol: "ARGCYL" });

    mails = [];
    server = createRelayer({
      provider: ethers.provider,
      wallet: relayerSigner,
      config: { chainId: 31337, factory: f.address, limits: { perIpPerMinute: 1000 } },
      sendMail: async (m) => mails.push(m),
      logger: () => {},
    }).server;
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    base = `http://127.0.0.1:${server.address().port}`;

    // The owner tools prepare the demo.
    ctx = await O.context({ provider: ethers.provider, registry: r.address, owner, submit: O.relayerSubmitter(base, ethers.provider), fromBlock: r.block });
    await O.initializeKeys(ctx, await O.prepareKeys(r.address, password, "it"));
    const { keys } = await O.unlockWithPassword(ctx, password);
    await O.writeSettings(ctx, keys, { company: "Argonia Gas Tecnici", emails: ["ufficio@example.com"] });
    await O.addCounterparty(ctx, keys, { type: "customer", name: "Officina Demo", emails: ["demo@example.com"] });
    await O.addCounterparty(ctx, keys, { type: "customer", name: "Cliente Due", emails: [] });
    await O.addCounterparty(ctx, keys, { type: "refill", name: "Centro Ricarica Nord", emails: [] });
    await O.setOperator(ctx, phone.address, true);

    // The phone: setup code, password typed once, data key unwrapped.
    const setup = S.parseSetupCode(S.setupCode(r.address, r.block));
    reg = new A.Registry({ provider: ethers.provider, address: setup.registry, fromBlock: setup.fromBlock });
    expect(await reg.isAuthorized(phone.address)).to.equal(true);
    const dek = await S.unwrapWithPassword(await reg.passwordWrap(), password, reg.address);
    reg.keys = await reg.openKeys(dek);

    const list = await reg.counterparties();
    [customerB, refill, customerA] = [list.find((c) => c.name === "Cliente Due"), list.find((c) => c.type === "refill"), list.find((c) => c.name === "Officina Demo")];
    names = Object.fromEntries(list.map((c) => [c.id, c.name]));
    types = Object.fromEntries(list.map((c) => [c.id, c.type]));
    now = (await ethers.provider.getBlock("latest")).timestamp;
  });

  after(async function () {
    await new Promise((res) => server.close(res));
  });

  it("reads the owner's settings and lists", async function () {
    expect(await reg.settings()).to.deep.equal({ v: 1, company: "Argonia Gas Tecnici", emails: ["ufficio@example.com"] });
    expect([customerA.name, customerB.name, refill.name]).to.deep.equal(["Officina Demo", "Cliente Due", "Centro Ricarica Nord"]);
  });

  it("runs the demo: stock count at the customer, then a delivery note with deliveries and collections", async function () {
    // Stock count: two empty cylinders already at the customer (one more is left out on purpose).
    const counted = [];
    for (const code of ["AR-100", "co2-200"]) {
      const l = await scan(code, customerA, "stock_count");
      expect(l.known).to.equal(false);
      counted.push({ ...l, gas: code.startsWith("AR") ? "argon" : "co2", condition: "empty" });
    }
    const sc = await record({ counterparty: customerA, kind: "stock_count", lines: counted });
    expect(sc.item.done).to.equal(true);

    // The driver arrives: two new full cylinders delivered, the counted ones and the one left out collected.
    const lines = [];
    for (const code of ["AR-300", "AR-301"]) {
      const l = await scan(code, customerA, "delivery_note");
      expect(l).to.include({ known: false, movement: "delivery", condition: "full" });
      lines.push(l);
    }
    for (const code of ["AR-100", "CO2-200"]) {
      const l = await scan(code, customerA, "delivery_note");
      expect(l).to.include({ known: true, movement: "collection", condition: "empty", gas: code.startsWith("AR") ? "argon" : "co2" });
      expect(l.anomaly).to.equal(null);
      lines.push(l);
    }
    const leftOut = await scan("N2-400", customerA, "delivery_note");
    lines.push({ ...leftOut, gas: "nitrogen", movement: "collection", condition: "empty" });

    const settings = await reg.settings();
    const to = [...customerA.emails, ...settings.emails, "extra@example.com"];
    const { item, mail } = await record({ counterparty: customerA, kind: "delivery_note", number: "DDT 2026/118", lines, mailTo: to });
    expect(item.done).to.equal(true);
    expect(item.mail).to.equal("sent");

    // The e-mail, in plain words.
    const sent = mails.at(-1);
    expect(sent.to).to.equal("demo@example.com, ufficio@example.com, extra@example.com");
    expect(sent.subject).to.equal("Argonia Gas Tecnici: DDT 2026/118");
    expect(sent.text).to.include("Consegna: 2 Argon");
    expect(sent.text).to.include("Ritiro: 1 Argon, 1 CO₂, 1 Azoto");
    expect(sent.text).to.include("- AR-300  Argon  Consegna  Piena");
    expect(S.renderMail(mail).text).to.equal(sent.text); // the relayer and "send from the phone" use the same template (G-03)
    for (const word of ["blockchain", "token", "transazione", "LUKSO", "gas fee", "wallet", "0x"]) expect(sent.text).to.not.include(word);

    // Scanning again shows the new states.
    expect((await reg.readCylinder("AR-300")).state.location).to.deep.equal({ type: "customer", id: customerA.id });
    expect((await reg.readCylinder("AR-100")).state).to.deep.include({ location: { type: "depot" }, condition: "empty", movement: "collection" });
    expect((await reg.readCylinder("N2-400")).info.gas).to.equal("nitrogen");
  });

  it("warns when a cylinder does not fit: at another customer, being refilled, owned elsewhere", async function () {
    // AR-300 is at customer A: scanned at customer B it is proposed as a collection, with a warning.
    const l = await scan("AR-300", customerB, "delivery_note");
    expect(l.movement).to.equal("collection");
    expect(l.anomaly).to.deep.equal({ code: "at_other", name: "Officina Demo" });
    expect(A.anomalyText(require("../app/src/i18n").T.it, l.anomaly)).to.equal("Risulta presso Officina Demo");

    // At the depot: a refill note proposes sending it to refill.
    const atDepot = await scan("AR-100", refill, "refill_note");
    expect(atDepot).to.include({ movement: "to_refill", condition: "empty" });
    expect(atDepot.anomaly).to.equal(null);
  });

  it("sends cylinders to refill and back", async function () {
    const out = await record({ counterparty: refill, kind: "refill_note", number: "R-1", lines: [await scan("AR-100", refill, "refill_note")] });
    expect(out.item.done).to.equal(true);
    const back = await scan("AR-100", refill, "refill_note");
    expect(back).to.include({ movement: "from_refill", condition: "full" });
    // While at the refill plant, a delivery warns.
    const atRefill = await scan("AR-100", customerB, "delivery_note");
    expect(atRefill.anomaly).to.deep.equal({ code: "at_refill", name: "Centro Ricarica Nord" });
    await record({ counterparty: refill, kind: "refill_note", number: "R-2", lines: [back] });
    expect((await reg.readCylinder("AR-100")).state).to.deep.include({ location: { type: "depot" }, condition: "full" });
  });

  it("splits a large document into parts, the e-mail with the last one", async function () {
    const lines = [];
    for (let i = 0; i < 30; i++) lines.push(await scan(`BIG-${i}`, customerB, "delivery_note"));
    const { built, item } = await record({ counterparty: customerB, kind: "delivery_note", number: "DDT 2026/200", lines, mailTo: ["ufficio@example.com"] });
    expect(built.parts.length).to.equal(2);
    expect(built.parts[0].payload.mints.length).to.equal(25); // 25 new cylinders per part (50 updates)
    expect(built.parts[1].payload.document).to.not.equal("0x");
    expect(item.done, JSON.stringify({ failed: item.failed, parts: item.parts.map((p) => p.state) })).to.equal(true);
    expect(item.mail).to.equal("sent");
    expect(await reg.contract.isDocumentPartRecorded(built.docId, 1)).to.equal(true);
  });

  it("refuses a document too large before anything is signed (review A04)", async function () {
    const lines = [];
    for (let i = 0; i < 100; i++) lines.push(await scan(`LONG-SERIAL-${String(i).padStart(3, "0")}-${"X".repeat(24)}`, customerB, "delivery_note"));
    let signed = 0;
    let err = null;
    try {
      const built = await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerB, kind: "delivery_note", number: "DDT BIG", lines, now });
      await A.signDocument({ registry: reg, operator: phone.address, built, mail: null, signDigests: async (d) => ((signed += d.length), []), meta: {} });
    } catch (e) {
      err = e;
    }
    expect(err && err.code).to.equal("TOO_LARGE");
    expect(signed).to.equal(0);
    expect(A.errorText).to.be.a("function");
    expect(require("../app/src/i18n").T.it.errors.tooLarge).to.match(/dividilo/);
  });

  it("keeps the app's limits equal to the relayer's and the phone's", function () {
    const { DEFAULT_LIMITS } = require("../relayer/relay");
    for (const k of ["maxMints", "maxUpdates", "maxDocumentBytes"]) expect(A.LIMITS[k], k).to.equal(DEFAULT_LIMITS[k]);
    const java = require("fs").readFileSync(require("path").join(__dirname, "..", "android/app/src/main/java/it/chainintegrate/gascylinders/DeviceKeyPlugin.java"), "utf8");
    expect(A.LIMITS.maxParts + 1).to.equal(Number(/MAX_DIGESTS = (\d+)/.exec(java)[1]));
  });

  it("lets the admin page load everything else when a phone wrote a value that cannot be read (review G-08)", async function () {
    const D = require("../admin/src/data");
    const lines = [await scan("BAD-1", customerB, "delivery_note"), await scan("GOOD-1", customerB, "delivery_note")];
    const built = await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerB, kind: "delivery_note", number: "DDT BAD", lines, now });
    const p = built.parts[0];
    const bad = p.payload.updates.find((u) => u.dataKey === S.INFO_KEY && u.tokenId === lines[0].tokenId);
    bad.newValue = "0x" + "5a".repeat(300); // what a faulty or hostile phone could write
    [p.payload] = S.withManifest([p.payload]);
    p.digest = S.recordDocumentDigest(reg.address, 31337n, phone.address, p.payload, p.validity);
    const item = await A.signDocument({ registry: reg, operator: phone.address, built, mail: null, signDigests: signDigests(phone), meta: {} });
    expect((await A.sendItem(item, { relayer: base, pollMs: 20 })).done).to.equal(true);

    const problems = [];
    const list = await D.cylinders(reg.contract, reg.keys, reg.fromBlock, ethers.provider, problems);
    expect(list.map((c) => c.info.serial)).to.include("GOOD-1");
    expect(list.map((c) => c.info.serial)).to.not.include("BAD-1");
    expect(problems).to.deep.equal([{ what: "cylinder", id: lines[0].tokenId, field: "info" }]);
  });

  it("keeps a document signed offline and sends it later", async function () {
    const outbox = new A.Outbox(new MemoryStorage());
    const lines = [await scan("OFF-1", customerB, "delivery_note")];
    const built = await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerB, kind: "delivery_note", number: "DDT OFF", lines, now });
    const item = await A.signDocument({ registry: reg, operator: phone.address, built, mail: null, signDigests: signDigests(phone), meta: {} });
    outbox.add(item);
    const failing = async () => {
      throw new TypeError("Failed to fetch");
    };
    const r1 = await A.sendItem(item, { relayer: base, fetchFn: failing, onUpdate: (i) => outbox.update(i) });
    expect(r1.offline).to.equal(true);
    expect(outbox.pending()).to.have.length(1);

    const again = outbox.list()[0];
    const r2 = await A.sendItem(again, { relayer: base, pollMs: 20, onUpdate: (i) => outbox.update(i) });
    expect(r2.done).to.equal(true);
    expect(outbox.pending()).to.have.length(0);
  });

  it("finds a document on the network when the relayer forgot it (restarted)", async function () {
    const lines = [await scan("RST-1", customerB, "delivery_note")];
    const built = await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerB, kind: "delivery_note", number: "DDT RST", lines, now });
    const mail = A.buildMail({ lang: "it", company: "Argonia Gas Tecnici", counterparty: customerB, kind: "delivery_note", number: built.number, lines, now, recipients: ["ufficio@example.com"] });
    const item = await A.signDocument({ registry: reg, operator: phone.address, built, mail, signDigests: signDigests(phone), meta: {} });
    // Sent, then the relayer "restarts": every status answer is 404.
    const forgetful = async (url, opts) => (String(url).includes("/gcr/status") ? new Response(JSON.stringify({ error: "unknown transaction" }), { status: 404 }) : fetch(url, opts));
    const outbox = new A.Outbox(new MemoryStorage());
    outbox.add(item);
    const out = await A.sendItem(item, { relayer: base, provider: ethers.provider, fetchFn: forgetful, pollMs: 20, onUpdate: (i) => outbox.update(i) });
    expect(out.done).to.equal(true);
    expect(out.mail).to.equal("unknown");
    // Still in sight, saved and read back, so that the driver can send the e-mail from the phone (review A08).
    const reloaded = new A.Outbox(outbox.storage);
    expect(reloaded.pending().map((i) => [i.id, i.done, i.mail])).to.deep.equal([[item.id, true, "unknown"]]);
  });

  it("keeps a document waiting when the service is busy, and sends it later (review A12)", async function () {
    const lines = [await scan("BUSY-1", customerB, "delivery_note")];
    const built = await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerB, kind: "delivery_note", number: "DDT BUSY", lines, now });
    const item = await A.signDocument({ registry: reg, operator: phone.address, built, mail: null, signDigests: signDigests(phone), meta: {} });
    for (const status of [429, 503]) {
      const busy = async () => new Response(JSON.stringify({ error: "busy" }), { status });
      const r = await A.sendItem(item, { relayer: base, fetchFn: busy });
      expect(r.failed).to.equal(undefined);
      expect(r.waiting).to.equal(status === 429 ? "limit" : "server");
    }
    const r2 = await A.sendItem(item, { relayer: base, pollMs: 20 });
    expect(r2.done).to.equal(true);
    expect(r2.waiting).to.equal(null);
  });

  it("refuses a document built on an old state, and says why in plain words", async function () {
    // Two phones read the same cylinder; the second one sends after the first.
    const other = ethers.Wallet.createRandom();
    await O.setOperator(ctx, other.address, true);
    const l1 = await scan("AR-301", customerA, "delivery_note");
    const l2 = await scan("AR-301", customerA, "delivery_note");
    await record({ counterparty: customerA, kind: "delivery_note", number: "DDT P1", lines: [l1] });
    const { item } = await record({ counterparty: customerA, kind: "delivery_note", number: "DDT P2", lines: [l2], wallet: other });
    expect(item.failed.error).to.equal("StaleValue");
    expect(A.errorText("it", item.failed)).to.equal("Una bombola è cambiata nel frattempo: rifai il documento.");
  });

  it("refuses the same document number twice for the same customer", async function () {
    const { item } = await record({ counterparty: customerA, kind: "delivery_note", number: "DDT 2026/118", lines: [await scan("NEW-9", customerA, "delivery_note")] });
    expect(item.failed.error).to.equal("DocumentPartAlreadyRecorded");
  });

  it("counts the stock at the depot: new cylinders registered there, one recorded at a customer warned (0.3.3)", async function () {
    const depot = { id: A.DEPOT_ID, type: "depot", name: "Deposito", emails: [] };
    const fresh = await scan("HE-900", depot, "stock_count");
    expect(fresh).to.include({ known: false, movement: "stock_count" });
    expect(fresh.anomaly).to.equal(null);
    const atCustomer = await scan("AR-300", depot, "stock_count"); // delivered to Officina Demo above
    expect(atCustomer.anomaly).to.deep.equal({ code: "at_other", name: "Officina Demo" });
    const { item, built } = await record({ counterparty: depot, kind: "stock_count", lines: [{ ...fresh, gas: "helium", condition: "full" }, { ...atCustomer, condition: "full" }] });
    expect(item.done).to.equal(true);
    expect(built.document.counterparty).to.equal(A.DEPOT_ID);
    for (const code of ["HE-900", "AR-300"]) {
      const c = await reg.readCylinder(code);
      expect(c.state.location).to.deep.equal({ type: "depot" });
      expect(c.state.movement).to.equal("stock_count");
    }
    expect((await reg.readCylinder("HE-900")).info).to.include({ gas: "helium", owner: "supplier" });
    // Found at the depot again: no warning.
    expect((await scan("HE-900", depot, "stock_count")).anomaly).to.equal(null);
  });

  it("records a cylinder owned by someone else, not tracked by name, and delivers it anywhere without a warning (0.3.5)", async function () {
    const l = await scan("AR-777", customerB, "delivery_note");
    const { item } = await record({ counterparty: customerB, kind: "delivery_note", number: "DDT OTHER-1", lines: [{ ...l, owner: S.OTHER_OWNER }] });
    expect(item.done).to.equal(true);
    const c = await reg.readCylinder("AR-777");
    expect(c.info.owner).to.equal(S.OTHER_OWNER);
    // Collected from customer B, then delivered to customer A: no "owned by another customer".
    const back = await scan("AR-777", customerB, "delivery_note");
    await record({ counterparty: customerB, kind: "delivery_note", number: "DDT OTHER-2", lines: [back] });
    expect((await scan("AR-777", customerA, "delivery_note")).anomaly).to.equal(null);
    // An earlier reader accepts it as an id: the reserved one, never a counterparty's.
    expect(S.validateInfo({ ...c.info }).owner).to.equal(S.OTHER_OWNER);
  });

  it("tells documents apart by kind and year, stock counts by a random part (review A10)", async function () {
    const lines = [await scan("ID-1", customerA, "delivery_note")];
    const id = async (kind, number, when) => (await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerA, kind, number, lines: kind === "stock_count" ? [{ ...lines[0], movement: "stock_count" }] : lines, now: when })).docId;
    const year = 365 * 24 * 3600;
    expect(await id("delivery_note", "1", now)).to.equal(await id("delivery_note", " 1 ", now + 60)); // the same note
    expect(await id("delivery_note", "1", now)).to.not.equal(await id("delivery_note", "1", now + year)); // next year's 1
    expect(await id("stock_count", "", now)).to.not.equal(await id("stock_count", "", now)); // same second, two phones
  });

  it("registers who owns a new cylinder and its periodic test; a refill plant's cylinders give no warning", async function () {
    const own = await scan("OWN-1", customerA, "delivery_note");
    const test = S.completeTest({ due: "2031-04" }, 10);
    await record({ counterparty: customerA, kind: "delivery_note", number: "DDT OWN", lines: [{ ...own, owner: refill.id, test }] });
    const c = await reg.readCylinder("OWN-1");
    expect(c.info.owner).to.equal(refill.id);
    expect(c.state.test).to.deep.equal({ last: "2021-04", due: "2031-04" });
    // Collected, then delivered to another customer: owned by a refill plant, no warning.
    await record({ counterparty: customerA, kind: "delivery_note", number: "DDT OWN 2", lines: [await scan("OWN-1", customerA, "delivery_note")] });
    const again = await scan("OWN-1", customerB, "delivery_note");
    expect(again.anomaly).to.equal(null);
    expect((await reg.readCylinder("OWN-1")).state.test).to.deep.equal(test); // carried from state to state

    // A customer's own cylinder delivered to another customer: warned.
    const theirs = await scan("OWN-2", customerA, "delivery_note");
    await record({ counterparty: customerA, kind: "delivery_note", number: "DDT OWN 3", lines: [{ ...theirs, owner: customerA.id }] });
    await record({ counterparty: customerA, kind: "delivery_note", number: "DDT OWN 4", lines: [await scan("OWN-2", customerA, "delivery_note")] });
    expect((await scan("OWN-2", customerB, "delivery_note")).anomaly).to.deep.equal({ code: "owned_by_other", name: "Officina Demo" });
  });

  it("warns when delivering a cylinder whose periodic test expired, and updates it when back tested", async function () {
    const l = await scan("TEST-1", refill, "refill_note");
    await record({ counterparty: refill, kind: "refill_note", number: "R-T1", lines: [{ ...l, gas: "argon", test: S.completeTest({ due: "2020-01" }, 10) }] });
    // Back from the refill plant, tested: the new test date.
    const back = await scan("TEST-1", refill, "refill_note");
    expect(back.movement).to.equal("from_refill");
    // Before: delivering it would warn.
    const before = A.propose({ ...(await reg.readCylinder("TEST-1")), state: { ...(await reg.readCylinder("TEST-1")).state, location: { type: "depot" } } }, customerB, "delivery_note", names, types, now);
    expect(before.anomaly).to.deep.equal({ code: "test_expired", name: "01/2020" });
    const newTest = S.completeTest({ last: S.monthOf(now) }, 10);
    const { item, built } = await record({ counterparty: refill, kind: "refill_note", number: "R-T2", lines: [{ ...back, test: newTest, testChanged: true }] });
    expect(item.done).to.equal(true);
    expect(built.document.lines[0].test).to.deep.equal(newTest);
    expect((await reg.readCylinder("TEST-1")).state.test).to.deep.equal(newTest);
    expect((await scan("TEST-1", customerB, "delivery_note")).anomaly).to.equal(null);
    expect(S.renderMail({ ...A.buildMail({ lang: "it", company: "X", counterparty: customerB, kind: "delivery_note", number: "1", lines: [{ ...back, anomaly: before.anomaly }], now, recipients: ["a@b.it"] }) }).text).to.include("Collaudo scaduto (01/2020)");
  });

  it("cancels a document waiting to be sent: it can never be recorded (review G-07)", async function () {
    const lines = [await scan("CANCEL-1", customerB, "delivery_note")];
    const built = await A.buildDocument({ registry: reg, operator: phone.address, counterparty: customerB, kind: "delivery_note", number: "DDT CANCEL", lines, now });
    const item = await A.signDocument({ registry: reg, operator: phone.address, built, mail: null, signDigests: signDigests(phone), meta: {} });
    expect(await A.cancelItem(item, { registry: reg, operator: phone.address, signDigests: signDigests(phone), relayer: base, now })).to.equal(1);
    const r = await A.sendItem(item, { relayer: base, pollMs: 20 });
    expect(r.failed.error).to.equal("NonceAlreadyUsed");
    expect((await reg.readCylinder("CANCEL-1")).known).to.equal(false);
  });

  it("asks for the password again when the owner replaced the data key (review A05)", async function () {
    const { dek } = await O.unlockWithPassword(ctx, password);
    const ownerKeys = (await O.unlockWithPassword(ctx, password)).keys;
    const prepared = await S.replaceDataKey(ownerKeys, dek, "frase nuova dopo un telefono perso", "it");
    await O.applyDataKey(ctx, prepared);
    const e = await reg.openKeys(dek).then(() => null, (x) => x);
    expect(e && e.code).to.equal("KEY_REPLACED");
    // The owner types the new password on the phone: everything reads again, old and new.
    const dek2 = await S.unwrapWithPassword(await reg.passwordWrap(), "frase nuova dopo un telefono perso", reg.address);
    reg.keys = await reg.openKeys(dek2);
    expect((await reg.readCylinder("AR-300")).info.gas).to.equal("argon");
    const { item } = await record({ counterparty: customerB, kind: "delivery_note", number: "DDT EPOCH", lines: [await scan("EPOCH-1", customerB, "delivery_note")] });
    expect(item.done).to.equal(true);
    expect((await reg.readCylinder("EPOCH-1")).known).to.equal(true);
    expect((await reg.counterparties()).length).to.equal(3);
  });

  it("refuses codes that cannot be a label", async function () {
    let err;
    try {
      await reg.readCylinder("#");
    } catch (e) {
      err = e;
    }
    expect(err.message).to.match(/invalid serial/);
  });

  it("tells a newer released app from the current one", async function () {
    expect(A.isNewer("0.2.1", "0.2.0")).to.equal(true);
    expect(A.isNewer("0.10.0", "0.9.9")).to.equal(true);
    expect(A.isNewer("1.0.0", "0.99.99")).to.equal(true);
    expect(A.isNewer("0.2.0", "0.2.0")).to.equal(false);
    expect(A.isNewer("0.1.9", "0.2.0")).to.equal(false);
    const url = "https://github.com/ChainIntegrate/gas-cylinder-registry/releases/download/v0.2.1/gastrace-v0.2.1.apk";
    const answer = (body, ok = true) => async () => ({ ok, json: async () => body });
    expect(await A.newerRelease("https://r.example/", "0.2.0", answer({ app: { version: "0.2.1", url } }))).to.deep.equal({ version: "0.2.1", url });
    expect(await A.newerRelease("https://r.example", "0.2.1", answer({ app: { version: "0.2.1", url } }))).to.equal(null);
    expect(await A.newerRelease("https://r.example", "0.2.0", answer({}))).to.equal(null);
    expect(await A.newerRelease("https://r.example", "0.2.0", answer({ app: { version: "0.2.1", url: "https://evil.example/a.apk" } }))).to.equal(null);
    expect(await A.newerRelease("https://r.example", "0.2.0", answer({}, false))).to.equal(null);
    expect(await A.newerRelease("https://r.example", "0.2.0", async () => { throw new TypeError("Failed to fetch"); })).to.equal(null);
  });
});
