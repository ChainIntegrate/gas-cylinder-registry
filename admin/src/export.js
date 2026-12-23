"use strict";
// The register's data as CSV files for the owner: cylinders, movements (one row per cylinder in each
// document), documents and customers. Plain functions, no interface: the page builds a file from them and
// the tests check them. Texts come from the page's language (i18n.js), with that language's separator:
// ";" in Italian, as Excel expects with Italian settings, "," in English. UTF-8 with a byte order mark,
// so Excel shows accented letters right.

const { OTHER_OWNER, gasKey } = require("../../shared/schema");

const ZERO32 = "0x" + "0".repeat(64);

/**
 * A cell as text. A value starting with = + - @ (or a tab or carriage return) gets a leading apostrophe,
 * so a spreadsheet never runs it as a formula: names, codes and warnings are typed by people.
 */
function cell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The CSV text: a header row, then the rows; CRLF line ends, with the byte order mark. */
function toCsv(header, rows, sep) {
  return "﻿" + [header, ...rows].map((r) => r.map(cell).join(sep)).join("\r\n") + "\r\n";
}

/** A date and time as the spreadsheets read it, in the computer's time zone: 2026-11-13 15:04. */
function dateTime(sec) {
  if (!sec) return "";
  const d = new Date(sec * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * The four files: { cylinders, movements, documents, customers }, each { name, text }.
 * `data` is the page's data ({ cps, cyls, docs }); `tx` the texts of the page's language; `day` the date
 * in the file names (YYYY-MM-DD).
 */
function exportFiles(data, tx, lang, day) {
  const e = tx.export;
  const sep = lang === "en" ? "," : ";";
  const names = Object.fromEntries(data.cps.map((c) => [c.id, c.name]));
  const cpName = (id) => names[id] || e.removed;
  const where = (s) => {
    if (!s) return "";
    if (s.lifecycle === "retired") return tx.retired;
    if (s.location.type === "depot") return tx.locations.depot;
    return tx.locations[s.location.type](cpName(s.location.id));
  };
  const month = (ym) => (ym ? `${ym.slice(5, 7)}/${ym.slice(0, 4)}` : "");
  const testCells = (t) => (!t ? ["", ""] : t.unreadable ? [tx.testUnreadable, tx.testUnreadable] : [month(t.last), month(t.due)]);
  const docNumber = (d) => (d.number ? String(d.number).replace(/^DDT\s*/i, "") : ""); // as the page shows it
  const file = (key, header, rows) => ({ name: `gastrace-${e.files[key]}-${day}.csv`, text: toCsv(header, rows, sep) });
  const readable = data.docs.filter((d) => d.document);

  return {
    cylinders: file(
      "cylinders",
      [tx.serial, tx.gas, e.capacity, tx.ownedBy, tx.where, tx.condition, tx.testLast, tx.testDue, tx.lastMovement, e.lastMovementDate, tx.registeredOn],
      data.cyls.map((c) => [
        c.info.serial,
        tx.gases[gasKey(c.info)],
        c.info.capacityL || "",
        c.info.owner === "supplier" ? tx.supplier : c.info.owner === OTHER_OWNER ? tx.otherOwner : cpName(c.info.owner),
        where(c.state),
        c.state ? tx.conditions[c.state.condition] : "",
        ...testCells(c.state && c.state.test),
        c.state ? tx.movements[c.state.movement] : "",
        c.state ? dateTime(c.state.at) : "",
        dateTime(c.info.registeredAt),
      ])
    ),
    movements: file(
      "movements",
      [tx.date, e.document, tx.number, tx.counterparty, tx.serial, tx.gas, e.movement, tx.condition, e.warning],
      readable
        .slice()
        .reverse()
        .flatMap((d) =>
          d.document.lines.map((l) => [
            dateTime(d.document.date),
            tx.docKinds[d.document.kind],
            docNumber(d.document),
            d.document.kind === "correction" ? d.document.reason : d.document.counterpartyName || cpName(d.document.counterparty),
            l.serial,
            tx.gases[gasKey(l)],
            tx.movements[l.movement],
            tx.conditions[l.condition],
            l.anomaly || "",
          ])
        )
    ),
    documents: file(
      "documents",
      [tx.date, e.document, tx.number, tx.counterparty, e.cylinders, ...e.movementColumns.map((m) => tx.movements[m]), e.warnings, e.correction, e.phone],
      readable
        .slice()
        .reverse()
        .map((d) => {
          const doc = d.document;
          const n = (m) => doc.lines.filter((l) => l.movement === m).length || "";
          return [
            dateTime(doc.date),
            tx.docKinds[doc.kind],
            docNumber(doc),
            doc.kind === "correction" ? doc.reason : doc.counterpartyName || cpName(doc.counterparty),
            doc.lines.length,
            ...e.movementColumns.map(n),
            doc.lines.filter((l) => l.anomaly).length || "",
            d.corrects && d.corrects !== ZERO32 ? e.yes : "",
            d.signer ? d.signer.slice(2).match(/.{1,4}/g).join(" ") : "",
          ];
        })
    ),
    customers: file(
      "customers",
      [e.type, e.code, tx.name, e.emails, e.status],
      data.cps.map((c) => [c.type === "customer" ? e.customer : e.refill, c.code || "", c.name, c.emails.join(", "), c.archived ? e.archived : e.active])
    ),
  };
}

/**
 * The cylinders at a customer (or at every customer) at the end of a day (0.3.5): each cylinder's place
 * rebuilt from the documents dated up to then, in their order (date, then block): a delivery leaves it at
 * the document's customer, a collection or a return from refill at the depot, a refill note at the plant,
 * a stock count where it was counted (the depot with the zero id). Corrections move nothing.
 * `cpId`: a customer's id, or null for every customer. `until`: Unix time (seconds), the end of the day.
 * Returns { rows: [{ cpId, serial, gas, owner, condition, since, document }], skipped } where `skipped`
 * counts the documents that could not be read (their movements are missing from the answer).
 */
function stockAt(data, cpId, until) {
  const types = Object.fromEntries(data.cps.map((c) => [c.id, c.type]));
  const info = Object.fromEntries(data.cyls.map((c) => [c.tokenId, c.info]));
  const docs = data.docs
    .filter((d) => d.document && d.document.kind !== "correction" && d.document.date <= until)
    .sort((a, b) => a.document.date - b.document.date || a.block - b.block);
  const skipped = data.docs.filter((d) => !d.document).length; // their date is unknown: reported, whatever it was
  const at = new Map(); // tokenId -> { place, condition, since, document, serial, gas }
  for (const d of docs) {
    const doc = d.document;
    const cp = (doc.counterparty || "").toLowerCase();
    for (const l of doc.lines) {
      let place;
      if (l.movement === "delivery") place = { type: "customer", id: cp };
      else if (l.movement === "collection" || l.movement === "from_refill") place = { type: "depot" };
      else if (l.movement === "to_refill") place = { type: "refill", id: cp };
      else if (l.movement === "stock_count") place = !cp || /^0x0{40}$/.test(cp) ? { type: "depot" } : { type: types[cp] === "refill" ? "refill" : "customer", id: cp };
      else {
        const prev = at.get(l.tokenId);
        if (prev) prev.condition = l.condition; // a defect or a retirement where it is
        continue;
      }
      // Counted where it already was: still there since it arrived.
      const prev = at.get(l.tokenId);
      const same = prev && prev.place.type === place.type && prev.place.id === place.id;
      at.set(l.tokenId, { place, condition: l.condition, since: same ? prev.since : doc.date, document: same ? prev.document : doc, serial: l.serial, gas: gasKey(l) });
    }
  }
  const rows = [];
  for (const [tokenId, s] of at) {
    if (s.place.type !== "customer" || (cpId && s.place.id !== cpId.toLowerCase())) continue;
    const i = info[tokenId];
    rows.push({ cpId: s.place.id, serial: s.serial, gas: s.gas, owner: i ? i.owner : null, condition: s.condition, since: s.since, document: s.document });
  }
  rows.sort((a, b) => a.cpId.localeCompare(b.cpId) || a.serial.localeCompare(b.serial));
  return { rows, skipped };
}

/** stockAt as a CSV file: { name, text }. `day` YYYY-MM-DD, `cpName` for the file name. */
function stockAtFile(data, tx, lang, cpId, day, until, ownerText) {
  const e = tx.export;
  const sep = lang === "en" ? "," : ";";
  const byId = Object.fromEntries(data.cps.map((c) => [c.id, c]));
  const { rows } = stockAt(data, cpId, until);
  const label = (d) => (d.kind === "stock_count" ? e.stockCountDoc : d.number || "");
  const text = toCsv(
    [tx.counterparty, e.customerCode, tx.serial, tx.gas, tx.ownedBy, tx.condition, e.since, e.document],
    rows.map((r) => {
      const c = byId[r.cpId];
      return [c ? c.name : e.removed, c && c.code ? c.code : "", r.serial, tx.gases[r.gas] || r.gas, ownerText(r.owner), tx.conditions[r.condition] || r.condition, dateTime(r.since), label(r.document)];
    }),
    sep
  );
  const who = cpId && byId[cpId] ? byId[cpId].name : e.allCustomers;
  const slug = who.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return { name: `gastrace-${e.files.stockAt}-${slug}-${day}.csv`, text, count: rows.length };
}

module.exports = { exportFiles, stockAt, stockAtFile, toCsv, cell, dateTime };
