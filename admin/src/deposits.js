"use strict";
// The cylinders' deposits (0.3.6, docs/deposits.md): from the drivers' documents and each customer's plan,
// the periods to invoice, their amounts and how far each customer was invoiced. Plain functions, no
// interface (tested in Node). Dates are local days "YYYY-MM-DD", as the page shows them.

const { gasKey } = require("../../shared/schema");

const ZERO_ID = /^0x0{40}$/;
const pad2 = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const dayOf = (sec) => ymd(new Date(sec * 1000));
const parseDay = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
/** The same day `n` years later (29 February: the 28th). */
function addYears(s, n) {
  const d = parseDay(s);
  const t = new Date(d.getFullYear() + n, d.getMonth(), d.getDate());
  if (t.getMonth() !== d.getMonth()) t.setDate(0);
  return ymd(t);
}
const dayBefore = (s) => {
  const d = parseDay(s);
  d.setDate(d.getDate() - 1);
  return ymd(d);
};
const monthOf = (s) => s.slice(0, 7);
const nextMonth = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`;
};
const lastDayOfMonth = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return ymd(new Date(y, m, 0));
};
const short = (tokenId) => String(tokenId).toLowerCase();

/**
 * Each cylinder's stays at customers, from the documents in date order (corrections move nothing):
 * [{ tokenId, serial, gas, cp, from, to?, counted }]. A delivery opens a stay at the document's customer;
 * a collection, a refill note or a stock count elsewhere closes it (`to`: that day); a stock count at a
 * customer where the cylinder had no stay opens one (`counted`: its delivery came before GasTrace).
 */
function stays(data) {
  const types = Object.fromEntries(data.cps.map((c) => [c.id.toLowerCase(), c.type]));
  const infos = Object.fromEntries((data.cyls || []).map((c) => [c.tokenId, c.info]));
  const docs = data.docs
    .filter((d) => d.document && d.document.kind !== "correction")
    .sort((a, b) => a.document.date - b.document.date || (a.block || 0) - (b.block || 0));
  const open = new Map();
  const out = [];
  const close = (tok, day) => {
    const s = open.get(tok);
    if (s) {
      s.to = day;
      open.delete(tok);
    }
  };
  for (const d of docs) {
    const doc = d.document;
    const day = dayOf(doc.date);
    const cp = (doc.counterparty || "").toLowerCase();
    for (const l of doc.lines) {
      const tok = l.tokenId;
      const start = (counted) => {
        const s = open.get(tok);
        if (s && s.cp === cp) return;
        close(tok, day);
        const info = infos[tok];
        const n = { tokenId: tok, serial: l.serial, gas: info ? gasKey(info) : gasKey(l), cp, from: day, counted };
        open.set(tok, n);
        out.push(n);
      };
      if (l.movement === "delivery") start(false);
      else if (l.movement === "collection" || l.movement === "to_refill" || l.movement === "from_refill") close(tok, day);
      else if (l.movement === "stock_count") {
        if (!cp || ZERO_ID.test(cp) || types[cp] === "refill") close(tok, day);
        else start(true);
      }
    }
  }
  return out;
}

/** Whether a cylinder is at the customer on a day (a stay that began by then and had not ended). */
const presentOn = (list, tokenId, day) => list.some((s) => s.tokenId === tokenId && s.from <= day && (!s.to || s.to > day));

/**
 * The periods to invoice up to `today`, each customer by its plan:
 * [{ cpId, key, kind: "month" | "year" | "pack" | "contract", from, to, serials, gas, counted, amount,
 *    invoiced, number }]. `amount` is null when the customer's price is missing; `invoiced` when the period
 * starts on or before the customer's billing mark (`number`: the invoice of the mark that covers it).
 */
function periods(data, today) {
  const all = stays(data);
  const out = [];
  for (const c of data.cps) {
    const dep = c.deposit;
    if (c.type !== "customer" || !dep || dep.plan === "exempt") continue;
    const cpId = c.id.toLowerCase();
    const mine = all.filter((s) => s.cp === cpId);
    const price = dep.price === undefined ? null : dep.price;
    const p16 = dep.pack16Price === undefined ? null : dep.pack16Price;
    const add = (p) => {
      if (p.from > today) return;
      out.push({ cpId: c.id, counted: false, gas: null, ...p });
    };
    const year = (s, amount) =>
      add({ key: `y:${short(s.tokenId)}:${s.from}`, kind: "year", from: s.from, to: dayBefore(addYears(s.from, 1)), serials: [s.serial], gas: s.gas, counted: s.counted, amount });

    if (dep.plan === "monthly") {
      const seen = new Set();
      for (const s of mine) {
        const last = monthOf(s.to && s.to < today ? s.to : today);
        for (let m = monthOf(s.from); m <= last; m = nextMonth(m)) {
          const key = `m:${short(s.tokenId)}:${m}`;
          if (seen.has(key)) continue;
          seen.add(key);
          add({ key, kind: "month", from: `${m}-01`, to: lastDayOfMonth(m), serials: [s.serial], gas: s.gas, counted: s.counted, amount: s.gas === "pack16" ? p16 : price });
        }
      }
    } else if (dep.plan === "yearly") {
      for (const s of mine) year(s, s.gas === "pack16" ? p16 : price);
    } else if (dep.plan === "packs3") {
      // A Pack 16 is always a single deposit, a year from its delivery.
      for (const s of mine.filter((x) => x.gas === "pack16")) year(s, p16);
      // Packs of three serials: a new serial goes to the last pack while it has room and runs, else opens
      // a new one; a pack renews at its anniversary when one of its cylinders is there.
      const packs = [];
      const billedYears = (p) => {
        const ys = [];
        for (let k = 0; ; k++) {
          const from = addYears(p.start, k);
          if (from > today) break;
          if (k > 0 && !p.members.some((t) => presentOn(mine, t, from))) break;
          ys.push({ from, to: dayBefore(addYears(p.start, k + 1)) });
        }
        return ys;
      };
      const runsOn = (p, day) => billedYears(p).some((y) => y.from <= day && day <= y.to);
      for (const s of mine.filter((x) => x.gas !== "pack16").sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
        if (packs.some((p) => p.members.includes(s.tokenId) && runsOn(p, s.from))) continue;
        const last = packs[packs.length - 1];
        if (last && last.members.length < 3 && !last.members.includes(s.tokenId) && runsOn(last, s.from)) {
          last.members.push(s.tokenId);
          last.serials.push(s.serial);
        } else packs.push({ id: short(s.tokenId), start: s.from, members: [s.tokenId], serials: [s.serial], counted: s.counted });
      }
      for (const p of packs) {
        for (const y of billedYears(p)) add({ key: `p:${p.id}:${y.from}`, kind: "pack", from: y.from, to: y.to, serials: p.serials.slice(), counted: p.counted, amount: price });
      }
    } else if (dep.plan === "unlimited" && dep.since) {
      for (let k = 0; ; k++) {
        const from = addYears(dep.since, k);
        if (from > today) break;
        add({ key: `c:${from}`, kind: "contract", from, to: dayBefore(addYears(dep.since, k + 1)), serials: [], amount: price });
      }
    }
  }
  // Invoiced: the period starts by the customer's mark; the invoice is the oldest mark that covers it.
  const byId = Object.fromEntries(data.cps.map((c) => [c.id, c]));
  for (const p of out) {
    const b = byId[p.cpId].billing;
    p.invoiced = !!(b && p.from <= b.to);
    p.number = null;
    if (p.invoiced) {
      const marks = [b, ...(b.history || [])].filter((m) => p.from <= m.to);
      p.number = marks.length ? marks[marks.length - 1].number || null : null;
    }
  }
  return out.sort((a, b) => (a.cpId < b.cpId ? -1 : a.cpId > b.cpId ? 1 : a.from < b.from ? -1 : a.from > b.from ? 1 : a.key < b.key ? -1 : 1));
}

/**
 * The deposits of a range of days [from, to] for each customer with a plan (0.3.6): `due` what is to
 * invoice up to `to` (earlier periods not invoiced included), `listed` every period starting in the range,
 * invoiced or not, plus the earlier ones still to invoice: what the file lists.
 * Returns [{ cp, due, listed, dueTotal, missingPrice, invoicedTo, number }], customers with something due first.
 */
function range(data, from, to, today) {
  const list = periods(data, today < to ? today : to);
  const out = [];
  for (const c of data.cps) {
    if (c.type !== "customer" || !c.deposit || c.deposit.plan === "exempt") continue;
    const mine = list.filter((p) => p.cpId === c.id);
    const due = mine.filter((p) => !p.invoiced);
    out.push({
      cp: c,
      due,
      listed: mine.filter((p) => p.from >= from || !p.invoiced),
      dueTotal: Math.round(due.reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100,
      missingPrice: due.some((p) => p.amount === null),
      invoicedTo: c.billing ? c.billing.to : null,
      number: c.billing ? c.billing.number || null : null,
    });
  }
  return out.sort((a, b) => (b.due.length > 0) - (a.due.length > 0) || a.cp.name.localeCompare(b.cp.name));
}

/**
 * The deposits of a month for each customer with a plan: what is to invoice up to the month's last day
 * (earlier months not invoiced included) and what was invoiced for it. Returns
 * [{ cp, due: [period], dueTotal, missingPrice, invoicedTo, number }], customers with something due first.
 */
function month(data, ym, today) {
  const end = lastDayOfMonth(ym);
  const list = periods(data, today < end ? today : end);
  const out = [];
  for (const c of data.cps) {
    if (c.type !== "customer" || !c.deposit || c.deposit.plan === "exempt") continue;
    const due = list.filter((p) => p.cpId === c.id && !p.invoiced);
    out.push({
      cp: c,
      due,
      dueTotal: Math.round(due.reduce((a, p) => a + (p.amount || 0), 0) * 100) / 100,
      missingPrice: due.some((p) => p.amount === null),
      invoicedTo: c.billing ? c.billing.to : null,
      number: c.billing ? c.billing.number || null : null,
    });
  }
  return out.sort((a, b) => (b.due.length > 0) - (a.due.length > 0) || a.cp.name.localeCompare(b.cp.name));
}

/** A customer's billing after marking it invoiced to `to` (with the invoice's number). */
function markInvoiced(billing, to, number, at) {
  const history = billing ? [{ to: billing.to, ...(billing.number ? { number: billing.number } : {}), at: billing.at }, ...(billing.history || [])].slice(0, 12) : [];
  return { to, ...(number ? { number } : {}), at, history };
}

/** A customer's billing after undoing its last mark (undefined: never invoiced). */
function undoMark(billing) {
  if (!billing || !billing.history || !billing.history.length) return undefined;
  const [prev, ...rest] = billing.history;
  return { ...prev, history: rest };
}

module.exports = { stays, periods, month, range, markInvoiced, undoMark, addYears, lastDayOfMonth, dayOf };
