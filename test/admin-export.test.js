"use strict";
// The admin page's data download (admin/src/export.js): the CSV files' content, separator and safety.

const { expect } = require("chai");
const E = require("../admin/src/export");
const { T } = require("../admin/src/i18n");

const CUST = "0x" + "11".repeat(20);
const PLANT = "0x" + "22".repeat(20);
const GONE = "0x" + "33".repeat(20);
const at = Date.UTC(2026, 10, 13, 9, 30) / 1000;

const data = {
  cps: [
    { id: CUST, type: "customer", name: "Officina Demo; Nord", emails: ["demo@example.com", "ufficio@example.com"] },
    { id: PLANT, type: "refill", name: "=HYPERLINK(\"x\")", emails: [] },
  ],
  cyls: [
    { info: { serial: "A-001", gas: "argon", capacityL: 50, owner: "supplier", registeredAt: at }, state: { location: { type: "customer", id: CUST }, condition: "full", lifecycle: "active", movement: "delivery", at, test: { last: "2024-03", due: "2034-03" } } },
    { info: { serial: "B-002", gas: "oxygen", owner: GONE, registeredAt: at }, state: null },
  ],
  docs: [
    { document: { kind: "delivery_note", number: "2026/118", date: at + 60, counterparty: CUST, lines: [
      { serial: "A-001", gas: "argon", movement: "delivery", condition: "full" },
      { serial: "C-003", gas: "co2", movement: "collection", condition: "empty", anomaly: "+ risulta altrove" },
    ] }, signer: "0x" + "ab".repeat(20), corrects: "0x" + "0".repeat(64) },
    { unreadable: true },
    { document: { kind: "stock_count", date: at, counterparty: GONE, lines: [{ serial: "B-002", gas: "oxygen", movement: "stock_count", condition: "empty" }] }, signer: "0x" + "cd".repeat(20), corrects: "0x" + "12".repeat(32) },
  ],
};

const rows = (f) => f.text.replace(/^﻿/, "").trim().split("\r\n");

describe("admin page: data download", function () {
  it("makes four CSV files in Italian, with ';' and a byte order mark", function () {
    const f = E.exportFiles(data, T.it, "it", "2026-11-13");
    expect(Object.keys(f)).to.deep.equal(["cylinders", "movements", "documents", "customers"]);
    expect(f.cylinders.name).to.equal("gastrace-bombole-2026-11-13.csv");
    expect(f.cylinders.text.startsWith("﻿Codice;Gas;Litri;")).to.equal(true);
    const c = rows(f.cylinders);
    expect(c).to.have.length(3);
    expect(c[1]).to.match(/^A-001;Argon;50;dell'azienda;"Presso Officina Demo; Nord";Piena;03\/2024;03\/2034;Consegna;2026-11-13 \d\d:30;/);
    expect(c[2]).to.match(/^B-002;Ossigeno;;\(tolto dall'elenco\);;;;;/);
  });

  it("lists every cylinder of every readable document, oldest first", function () {
    const m = rows(E.exportFiles(data, T.it, "it", "d").movements);
    expect(m).to.have.length(4);
    expect(m[1]).to.include("Giacenze;;(tolto dall'elenco);B-002;Ossigeno;Giacenza;Vuota;");
    expect(m[2]).to.include("DDT;2026/118;\"Officina Demo; Nord\";A-001;Argon;Consegna;Piena;");
    expect(m[3]).to.match(/C-003;CO₂;Ritiro;Vuota;'\+ risulta altrove$/);
  });

  it("counts each document's movements, its warnings, corrections and phone", function () {
    const d = rows(E.exportFiles(data, T.it, "it", "d").documents);
    expect(d[0]).to.equal("Data;Documento;Numero;Cliente / centro;Bombole;Consegna;Ritiro;Giacenza;Invio a ricarica;Rientro da ricarica;Segnalazioni;Correzione;Telefono");
    expect(d[1]).to.match(/;Giacenze;;\(tolto dall'elenco\);1;;;1;;;;sì;cdcd cdcd/);
    expect(d[2]).to.match(/;DDT;2026\/118;"Officina Demo; Nord";2;1;1;;;;1;;abab abab/);
  });

  it("never lets a spreadsheet run a typed value as a formula", function () {
    const c = rows(E.exportFiles(data, T.it, "it", "d").customers);
    expect(c[2]).to.equal(`Centro di ricarica;;"'=HYPERLINK(""x"")";;attivo`);
    expect(E.cell("-1")).to.equal("'-1");
    expect(E.cell("@a")).to.equal("'@a");
    expect(E.cell("a\nb")).to.equal('"a\nb"');
  });

  it("keeps the name a document was made with, and lists archived counterparties (review A21)", function () {
    const d2 = JSON.parse(JSON.stringify(data));
    d2.docs[0].document.counterpartyName = "Officina Demo (old name)";
    d2.cps[1].archived = true;
    const f = E.exportFiles(d2, T.it, "it", "d");
    expect(rows(f.movements).filter((r) => r.includes("DDT;"))).to.have.length(2);
    expect(rows(f.movements).every((r) => !r.includes("DDT;") || r.includes("Officina Demo (old name)"))).to.equal(true);
    expect(rows(f.customers)[2]).to.match(/;archiviato$/);
  });

  it("uses ',' and English texts in English", function () {
    const f = E.exportFiles(data, T.en, "en", "2026-11-13");
    expect(f.customers.name).to.equal("gastrace-customers-2026-11-13.csv");
    expect(rows(f.customers)[1]).to.equal('Customer,,"Officina Demo; Nord","demo@example.com, ufficio@example.com",active');
    expect(rows(f.cylinders)[0]).to.match(/^Code,Gas,Litres,/);
  });
});

describe("admin page: stock at a customer on a date (0.3.5)", function () {
  const A = "0x" + "aa".repeat(20);
  const B = "0x" + "bb".repeat(20);
  const R = "0x" + "cc".repeat(20);
  const tok = (n) => "0x" + String(n).padStart(64, "0");
  const day = (d) => Date.UTC(2026, 11, d, 10, 0) / 1000;
  const line = (n, movement, condition = "full") => ({ tokenId: tok(n), serial: `AR-${n}`, gas: "argon", movement, condition });
  const sdata = {
    cps: [
      { id: A, type: "customer", name: "Officina Demo", code: "D-1", emails: [] },
      { id: B, type: "customer", name: "Carpenteria Rossi", emails: [] },
      { id: R, type: "refill", name: "Centro Ricarica Nord", emails: [] },
    ],
    cyls: [1, 2, 3, 4].map((n) => ({ tokenId: tok(n), info: { serial: `AR-${n}`, gas: "argon", owner: n === 4 ? "0x0000000000000000000000000000000000000001" : "supplier" } })),
    docs: [
      // listed newest first, as the page has them: the order comes from the dates
      { block: 40, document: { kind: "delivery_note", number: "DDT 4", date: day(10), counterparty: A, lines: [line(1, "collection", "empty"), line(3, "delivery")] } },
      { block: 30, document: { kind: "correction", date: day(6), lines: [{ ...line(2, "correct"), condition: "defective" }], reason: "x" } },
      { block: 20, document: { kind: "stock_count", date: day(5), counterparty: "0x" + "0".repeat(40), lines: [line(4, "stock_count")] } },
      { block: 10, document: { kind: "delivery_note", number: "DDT 1", date: day(1), counterparty: A, lines: [line(1, "delivery"), line(2, "delivery")] } },
      { block: 15, document: { kind: "delivery_note", number: "DDT 2", date: day(2), counterparty: B, lines: [line(4, "delivery")] } },
      { block: 25, document: { kind: "refill_note", number: "R 1", date: day(3), counterparty: R, lines: [line(3, "to_refill", "empty")] } },
      { block: 12, document: { kind: "stock_count", date: day(1) + 3600, counterparty: A, lines: [line(2, "stock_count", "empty")] } },
      { unreadable: true, block: 50 },
    ],
  };
  const end = (d) => Date.UTC(2026, 11, d, 23, 59, 59) / 1000;

  it("rebuilds where each cylinder was at the end of a day, from the documents in date order", function () {
    expect(E.stockAt(sdata, A, end(1)).rows.map((r) => r.serial)).to.deep.equal(["AR-1", "AR-2"]);
    expect(E.stockAt(sdata, A, end(9)).rows.map((r) => r.serial)).to.deep.equal(["AR-1", "AR-2"]); // a correction moves nothing
    expect(E.stockAt(sdata, A, end(10)).rows.map((r) => r.serial)).to.deep.equal(["AR-2", "AR-3"]); // AR-1 collected, AR-3 delivered
    expect(E.stockAt(sdata, B, end(4)).rows.map((r) => r.serial)).to.deep.equal(["AR-4"]);
    expect(E.stockAt(sdata, B, end(5)).rows).to.deep.equal([]); // counted at the depot on day 5
    const all = E.stockAt(sdata, null, end(2));
    expect(all.rows.map((r) => [r.cpId, r.serial])).to.deep.equal([[A, "AR-1"], [A, "AR-2"], [B, "AR-4"]]);
    expect(all.skipped).to.equal(1);
    expect(E.stockAt(sdata, A, end(1)).rows[0]).to.include({ condition: "full", since: day(1), owner: "supplier" });
    // Counted where it already was: the condition found, still there since it was delivered.
    expect(E.stockAt(sdata, A, end(1)).rows[1]).to.include({ serial: "AR-2", condition: "empty", since: day(1) });
  });

  it("makes the CSV: the customer, its code, each cylinder and since when", function () {
    const f = E.stockAtFile(sdata, T.it, "it", A, "2026-12-10", end(10), (o) => (o === "supplier" ? "dell'azienda" : "di un cliente"));
    expect(f.name).to.equal("gastrace-giacenze-officina-demo-2026-12-10.csv");
    expect(f.count).to.equal(2);
    const r = rows(f);
    expect(r[0]).to.equal("Cliente / centro;Codice cliente;Codice;Gas;Proprietà;Condizione;Presso il cliente dal;Documento");
    expect(r[1]).to.match(/^Officina Demo;D-1;AR-2;Argon;dell'azienda;Vuota;2026-12-01 \d\d:00;DDT 1$/);
    expect(E.stockAtFile(sdata, T.en, "en", null, "2026-12-02", end(2), () => "").name).to.equal("gastrace-stock-all-customers-2026-12-02.csv");
  });
});
