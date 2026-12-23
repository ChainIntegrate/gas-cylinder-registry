"use strict";
// Importing customers from a file (0.3.4): the CSV a management software exports, read in the browser
// only. Plain functions, no interface (tested in Node): the page shows the preview and writes the new
// customers in batches, one signature each.
//
// What is kept of each row: the name, the e-mail addresses and the customer's code. Nothing else (address,
// phone, VAT number, balance, notes) leaves the file: GasTrace does not need it.

const { validateCounterparty } = require("../../shared/schema");

// Column names, compared without case, spaces, "_" and "-". The first match wins.
const COLUMNS = {
  name: ["denominazione", "ragionesociale", "nome", "cliente", "name", "company"],
  code: ["codice", "codicecliente", "cod", "code", "customercode", "id"],
  email: ["email", "mail", "posta", "emailaddress", "indirizzoemail"],
};
const EMAIL = /^[^\s@<>,;"()\\]+@[^\s@<>,;"()\\]+\.[^\s@<>,;"()\\]+$/;
const MAX_EMAILS = 5;
const MAX_NAME = 120;
const MAX_CODE = 20;

/** The file's text: UTF-8 when it is valid UTF-8, else Windows-1252 (what Italian management software writes). */
function decode(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(u8);
  } catch {
    text = new TextDecoder("windows-1252").decode(u8);
  }
  return text.replace(/^\uFEFF/, "");
}

/** CSV rows, with quoted fields (line breaks and the separator inside quotes, "" for a quote). */
function parseCsv(text, sep) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

/** The separator of the header line: ";" (Italian exports), else "," or a tab. */
function separator(text) {
  const first = text.split(/\r?\n/, 1)[0];
  const count = (c) => first.split(c).length - 1;
  return [";", ",", "\t"].sort((a, b) => count(b) - count(a))[0];
}

const norm = (s) => String(s).toLowerCase().replace(/[\s_\-.]/g, "");

function findColumns(header) {
  const h = header.map(norm);
  const out = {};
  for (const [what, names] of Object.entries(COLUMNS)) {
    const i = names.map(norm).map((n) => h.indexOf(n)).find((x) => x >= 0);
    if (i !== undefined) out[what] = i;
  }
  return out;
}

/**
 * Reads a customers' file against the register's counterparties. Returns
 * { columns, rows: [{ line, name, code?, emails, droppedEmails: [..], status, reason? }], counts }
 * where status is "new", "present" (its code is already in the register, or its name is a customer's
 * entered without a code),
 * "duplicate" (the same code earlier in the file) or "invalid" (no name). Only "new" rows are written.
 * Throws { code: "NO_NAME_COLUMN" } when no column holds the names.
 */
function readCustomers(bytes, existing = []) {
  const text = decode(bytes);
  const table = parseCsv(text, separator(text));
  if (!table.length) throw Object.assign(new Error("empty file"), { code: "EMPTY" });
  const columns = findColumns(table[0]);
  if (columns.name === undefined) throw Object.assign(new Error("no column with the names"), { code: "NO_NAME_COLUMN" });
  const byCode = new Set(existing.filter((c) => c.code).map((c) => c.code.toLowerCase()));
  const byName = new Set(existing.filter((c) => !c.code).map((c) => c.name.trim().toLowerCase()));
  const inFile = new Set();
  const rows = [];
  table.slice(1).forEach((r, i) => {
    const cell = (k) => (columns[k] === undefined ? "" : String(r[columns[k]] || "").replace(/\s+/g, " ").trim());
    const row = { line: i + 2, name: cell("name").slice(0, MAX_NAME), emails: [], droppedEmails: [] };
    const code = cell("code").slice(0, MAX_CODE);
    if (code) row.code = code;
    for (const e of cell("email").split(/[;,\s]+/).filter(Boolean)) {
      const a = e.toLowerCase();
      if (!EMAIL.test(a) || a.length > 254) row.droppedEmails.push(e);
      else if (!row.emails.includes(a)) {
        if (row.emails.length < MAX_EMAILS) row.emails.push(a);
        else row.droppedEmails.push(e);
      }
    }
    if (!row.name) row.status = "invalid";
    else if (code && inFile.has(code.toLowerCase())) row.status = "duplicate";
    // Already there: the same code, or the same name of a customer entered by hand without a code (its
    // code can be added by editing it), so that an import never makes a second entry of it.
    else if ((code && byCode.has(code.toLowerCase())) || byName.has(row.name.toLowerCase())) row.status = "present";
    else {
      row.status = "new";
      // A value the register accepts, or the row is not written.
      try {
        validateCounterparty({ v: 1, type: "customer", name: row.name, code: row.code, emails: row.emails });
      } catch (e) {
        row.status = "invalid";
        row.reason = e.message;
      }
    }
    if (code) inFile.add(code.toLowerCase());
    rows.push(row);
  });
  const counts = { new: 0, present: 0, duplicate: 0, invalid: 0, droppedEmails: 0 };
  for (const r of rows) {
    counts[r.status]++;
    counts.droppedEmails += r.droppedEmails.length;
  }
  return { columns: Object.keys(columns), rows, counts };
}

/** The new rows in batches of `size`, as counterparties to write. */
function batches(rows, size) {
  const list = rows.filter((r) => r.status === "new").map((r) => ({ type: "customer", name: r.name, emails: r.emails, ...(r.code ? { code: r.code } : {}) }));
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

module.exports = { decode, parseCsv, readCustomers, batches };
