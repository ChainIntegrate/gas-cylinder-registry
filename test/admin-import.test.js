"use strict";
// Importing customers from a management software's CSV (admin/src/import.js, 0.3.4), with fictional rows
// in the same shape as an Italian export: semicolons, Windows-1252, addresses on several lines in quotes.

const { expect } = require("chai");
const { ethers } = require("hardhat");
const I = require("../admin/src/import");
const O = require("../scripts/lib/owner");
const S = require("../shared");

const HEADER = "Tipo;Codice;Denominazione;Indirizzo_completo;Telefono_Fax;E_mail;Invio_documenti_in_e_mail;Partita_IVA_Cod_fiscale;Note;Allegati;Recapito_fatture_elettroniche;Saldo";
const ROWS = [
  'Azienda;00001;Officina Demo Srl;"Via Roma 1\r\n25100 Brescia (BS)";030 000000;ufficio@officina-demo.example;false;IT00000000001;;;0000000;0,00',
  'Azienda;00002;Carpenteria Àlfa & Figli;"Via Verdi 2\r\n24100 Bergamo (BG)";;amministrazione@alfa.example, tecnico@alfa.example;true;;;;;10,50',
  "Privato;00003;Mario Esempio;Via Corta 3;;non-un-indirizzo;false;;;;;0,00",
  'P.A.;00004;Comune di Esempio;"Piazza 4\r\n00100 Roma (RM)";;;false;;;;;0,00',
  "Azienda;00002;Doppio Codice Srl;Via 5;;;false;;;;;0,00",
  "Azienda;00006;;Via senza nome;;;false;;;;;0,00",
  "Azienda;00007;Già Registrata Spa;Via 7;;;false;;;;;0,00",
];
// The file as a management software writes it: Windows-1252, CRLF.
const latin1 = (s) => Uint8Array.from([...s].map((c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63)));
const FILE = latin1([HEADER, ...ROWS].join("\r\n") + "\r\n");

describe("admin import of customers", function () {
  this.timeout(120000);

  it("reads a management software's export: names, codes and e-mails only", function () {
    const existing = [
      { id: "0x" + "11".repeat(20), type: "customer", name: "Già Registrata Spa", code: "00007", emails: [] },
      { id: "0x" + "22".repeat(20), type: "customer", name: "comune di esempio", emails: [] }, // entered by hand, no code
    ];
    const r = I.readCustomers(FILE, existing);
    expect(r.columns).to.deep.equal(["name", "code", "email"]);
    expect(r.counts).to.deep.equal({ new: 3, present: 2, duplicate: 1, invalid: 1, droppedEmails: 1 });
    const byCode = Object.fromEntries(r.rows.filter((x) => x.status === "new").map((x) => [x.code, x]));
    expect(byCode["00001"]).to.include({ name: "Officina Demo Srl", line: 2 });
    expect(byCode["00001"].emails).to.deep.equal(["ufficio@officina-demo.example"]);
    // Windows-1252 read as such; two addresses in one cell; an invalid one left out, the row kept.
    expect(byCode["00002"].name).to.equal("Carpenteria Àlfa & Figli");
    expect(byCode["00002"].emails).to.deep.equal(["amministrazione@alfa.example", "tecnico@alfa.example"]);
    expect(byCode["00003"].emails).to.deep.equal([]);
    expect(byCode["00003"].droppedEmails).to.deep.equal(["non-un-indirizzo"]);
    expect(r.rows.find((x) => x.code === "00004").status).to.equal("present");
    // Nothing else of the file is kept.
    for (const x of r.rows) expect(Object.keys(x).sort()).to.satisfy((k) => k.every((f) => ["line", "name", "code", "emails", "droppedEmails", "status", "reason"].includes(f)));
    expect(JSON.stringify(r.rows)).to.not.match(/Brescia|IT00000000001|030 000000|10,50/);
    expect(r.rows.find((x) => x.code === "00002" && x.status === "duplicate").name).to.equal("Doppio Codice Srl");
    expect(r.rows.find((x) => x.code === "00006").status).to.equal("invalid");
  });

  it("reads UTF-8 with commas too, and refuses a file with no names", function () {
    const utf8 = new TextEncoder().encode("Nome,Codice,Email\nBottega Ünica,A1,info@bottega.example\n");
    const r = I.readCustomers(utf8, []);
    expect(r.rows[0]).to.include({ name: "Bottega Ünica", code: "A1", status: "new" });
    expect(() => I.readCustomers(new TextEncoder().encode("Codice;Email\n1;a@b.it\n"), [])).to.throw().with.property("code", "NO_NAME_COLUMN");
  });

  it("writes the new customers in batches, one signature each, with their codes", async function () {
    const [ci] = await ethers.getSigners();
    const owner = ethers.Wallet.createRandom().connect(ethers.provider);
    await ci.sendTransaction({ to: owner.address, value: ethers.parseEther("1") });
    const f = await O.deployFactory(ci, 2);
    const factory = new ethers.Contract(f.address, O.FACTORY_ABI, ci);
    const reg = await O.createRegistry({ factory, prepared: await O.prepareRegistry({ factory }), owner: owner.address, name: "Argonia Gas Tecnici cylinders", symbol: "ARGCYL" });
    const ctx = await O.context({ provider: ethers.provider, registry: reg.address, owner, submit: O.directSubmitter(ci), fromBlock: reg.block });
    await O.initializeKeys(ctx, await O.prepareKeys(reg.address, "le bombole di argon tornano vuote", "it"));
    const { keys } = await O.unlockWithPassword(ctx, "le bombole di argon tornano vuote");

    // 65 rows: three batches of 30, 30 and 5.
    const many = latin1([HEADER, ...Array.from({ length: 65 }, (_, i) => `Azienda;${String(100 + i)};Cliente Demo ${i};Via ${i};;c${i}@demo.example;false;;;;;0,00`)].join("\r\n"));
    const r = I.readCustomers(many, await O.listCounterparties(ctx, keys));
    const batches = I.batches(r.rows, O.IMPORT_BATCH);
    expect(batches.map((b) => b.length)).to.deep.equal([30, 30, 5]);
    const before = await ethers.provider.getBlockNumber();
    for (const b of batches) await O.addCounterparties(ctx, keys, b);
    expect((await ethers.provider.getBlockNumber()) - before).to.equal(3); // one transaction per batch

    const list = await O.listCounterparties(ctx, keys);
    expect(list).to.have.length(65);
    expect(list.find((c) => c.code === "142")).to.include({ name: "Cliente Demo 42", type: "customer" });
    expect(list.find((c) => c.code === "142").emails).to.deep.equal(["c42@demo.example"]);
    // The same file again: everything is already there.
    expect(I.readCustomers(many, list).counts).to.include({ new: 0, present: 65 });
    // A batch too large is refused before anything is signed.
    let refused = null;
    await O.addCounterparties(ctx, keys, Array.from({ length: 31 }, (_, i) => ({ type: "customer", name: `X${i}`, emails: [] }))).catch((e) => (refused = e));
    expect(refused && refused.message).to.match(/1 to 30/);
    // An edit keeps the code.
    const c = list.find((x) => x.code === "142");
    await O.updateCounterparty(ctx, keys, c.id, { name: "Cliente Demo 42 bis" }, c.raw);
    expect((await O.listCounterparties(ctx, keys)).find((x) => x.id === c.id)).to.include({ name: "Cliente Demo 42 bis", code: "142" });
    expect(() => S.validateCounterparty({ v: 1, type: "customer", name: "A", code: "x".repeat(21), emails: [] })).to.throw(/longer than 20/);
  });
});
