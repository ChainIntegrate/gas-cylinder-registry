"use strict";
// The cylinders' deposits (admin/src/deposits.js, docs/deposits.md): the periods each plan bills, from
// fictional documents.

const { expect } = require("chai");
const D = require("../admin/src/deposits");
const S = require("../shared");

const CUST = "0x" + "aa".repeat(20);
const PLANT = "0x" + "cc".repeat(20);
const at = (y, m, d) => Math.floor(new Date(y, m - 1, d, 10, 0).getTime() / 1000); // local time, as the page
const tok = (n) => "0x" + String(n).padStart(64, "0");
const line = (n, movement, extra = {}) => ({ tokenId: tok(n), serial: `AR-${n}`, gas: "argon", movement, condition: "full", ...extra });
let block = 0;
const doc = (date, kind, counterparty, lines) => ({ block: ++block, document: { kind, number: kind === "stock_count" ? undefined : `N${block}`, date, counterparty, lines } });
const deliver = (date, ...ns) => doc(date, "delivery_note", CUST, ns.map((n) => line(n, "delivery")));
const collect = (date, ...ns) => doc(date, "delivery_note", CUST, ns.map((n) => line(n, "collection")));
const data = (deposit, docs, extra = {}) => ({
  cps: [{ id: CUST, type: "customer", name: "Officina Demo", emails: [], deposit, ...extra }, { id: PLANT, type: "refill", name: "Centro Ricarica Nord", emails: [] }],
  cyls: [],
  docs,
});
const keys = (ps) => ps.map((p) => `${p.kind} ${p.from}${p.serials.length ? " " + p.serials.join(",") : ""}`);

describe("cylinder deposits", function () {
  it("monthly: each calendar month the cylinder was there, even for a day", function () {
    const d = data({ plan: "monthly", price: 3 }, [
      deliver(at(2027, 3, 3), 1), collect(at(2027, 3, 25), 1), // case 1: March
      deliver(at(2027, 3, 20), 2), collect(at(2027, 4, 10), 2), // case 2: March and April
      deliver(at(2027, 3, 5), 3), collect(at(2027, 9, 20), 3), // case 3: March to September
    ]);
    const ps = D.periods(d, "2027-12-31");
    expect(ps.filter((p) => p.serials[0] === "AR-1").map((p) => p.from)).to.deep.equal(["2027-03-01"]);
    expect(ps.filter((p) => p.serials[0] === "AR-2").map((p) => p.from)).to.deep.equal(["2027-03-01", "2027-04-01"]);
    expect(ps.filter((p) => p.serials[0] === "AR-3")).to.have.length(7);
    expect(ps.every((p) => p.amount === 3 && p.kind === "month")).to.equal(true);
    // Still there: every month up to today, the current one included.
    const still = D.periods(data({ plan: "monthly", price: 3 }, [deliver(at(2027, 11, 28), 4)]), "2028-01-02");
    expect(still.map((p) => p.from)).to.deep.equal(["2027-11-01", "2027-12-01", "2028-01-01"]);
  });

  it("yearly from delivery: a whole year at each delivery, even when it comes back earlier", function () {
    const d = data({ plan: "yearly", price: 40 }, [deliver(at(2027, 3, 3), 1), collect(at(2027, 3, 25), 1), deliver(at(2027, 6, 1), 1)]);
    const ps = D.periods(d, "2028-12-31");
    expect(ps.map((p) => [p.from, p.to])).to.deep.equal([["2027-03-03", "2028-03-02"], ["2027-06-01", "2028-05-31"]]);
    expect(ps.every((p) => p.amount === 40)).to.equal(true);
  });

  it("packs of 3: tied to their serials, a year from the first delivery, renewed while one of them is there", function () {
    // docs/deposits.md's example.
    const d = data({ plan: "packs3", price: 90, pack16Price: 300 }, [
      deliver(at(2027, 1, 10), 1),
      deliver(at(2027, 3, 5), 2, 3),
      deliver(at(2027, 6, 20), 4),
      collect(at(2027, 7, 1), 2),
      deliver(at(2027, 8, 2), 5),
    ]);
    const ps = D.periods(d, "2028-12-31");
    // A (1, 2, 3) from 10 January, renewed in 2028 (1 and 3 are there); B (4, 5) from 20 June, renewed too.
    expect(keys(ps)).to.deep.equal(["pack 2027-01-10 AR-1,AR-2,AR-3", "pack 2027-06-20 AR-4,AR-5", "pack 2028-01-10 AR-1,AR-2,AR-3", "pack 2028-06-20 AR-4,AR-5"]);
    expect(ps.every((p) => p.amount === 90)).to.equal(true);
    // None of A's cylinders there at its anniversary: A ends.
    const ended = D.periods(data({ plan: "packs3", price: 90 }, [deliver(at(2027, 1, 10), 1, 2, 3), collect(at(2027, 12, 1), 1, 2, 3)]), "2028-12-31");
    expect(keys(ended)).to.deep.equal(["pack 2027-01-10 AR-1,AR-2,AR-3"]);
  });

  it("a Pack 16 is a single deposit at its own price; the unlimited contract bills a fee a year", function () {
    const p16 = { tokenId: tok(9), serial: "P16-1", ...S.gasFields("pack16"), movement: "delivery", condition: "full" };
    const d = data({ plan: "packs3", price: 90, pack16Price: 300 }, [doc(at(2027, 2, 1), "delivery_note", CUST, [p16, line(1, "delivery")])]);
    const ps = D.periods(d, "2027-12-31");
    expect(ps.map((p) => [p.kind, p.serials.join(","), p.amount])).to.deep.equal([["pack", "AR-1", 90], ["year", "P16-1", 300]]);
    expect(ps[1].gas).to.equal("pack16");
    const u = D.periods(data({ plan: "unlimited", price: 1200, since: "2026-05-15" }, [deliver(at(2027, 2, 1), 1, 2, 3, 4)]), "2027-12-31");
    expect(u.map((p) => [p.kind, p.from, p.amount])).to.deep.equal([["contract", "2026-05-15", 1200], ["contract", "2027-05-15", 1200]]);
    expect(D.periods(data({ plan: "exempt" }, [deliver(at(2027, 2, 1), 1)]), "2027-12-31")).to.deep.equal([]);
  });

  it("a cylinder found by a stock count at the customer: its periods from the count, flagged", function () {
    const ps = D.periods(data({ plan: "yearly", price: 40 }, [doc(at(2027, 1, 5), "stock_count", CUST, [line(1, "stock_count")])]), "2027-06-30");
    expect(ps.map((p) => [p.from, p.counted])).to.deep.equal([["2027-01-05", true]]);
  });

  it("invoiced: periods starting by the customer's mark, each with the invoice that covered it; undo", function () {
    const docs = [deliver(at(2027, 1, 10), 1)];
    let billing = D.markInvoiced(undefined, "2027-01-31", "F 1", at(2027, 2, 1));
    billing = D.markInvoiced(billing, "2027-02-28", "F 7", at(2027, 3, 1));
    const ps = D.periods(data({ plan: "monthly", price: 3 }, docs, { billing }), "2027-03-15");
    expect(ps.map((p) => [p.from, p.invoiced, p.number])).to.deep.equal([["2027-01-01", true, "F 1"], ["2027-02-01", true, "F 7"], ["2027-03-01", false, null]]);
    const m = D.month(data({ plan: "monthly", price: 3 }, docs, { billing }), "2027-03", "2027-03-15");
    expect(m[0]).to.include({ dueTotal: 3, invoicedTo: "2027-02-28", number: "F 7" });
    // The mark kept in the customer's entry, and undone back to the previous one.
    const cp = S.validateCounterparty({ v: 1, type: "customer", name: "Officina Demo", emails: [], deposit: { plan: "monthly", price: 3 }, billing });
    expect(cp.billing.history).to.have.length(1);
    expect(D.undoMark(cp.billing)).to.deep.equal({ to: "2027-01-31", number: "F 1", at: at(2027, 2, 1), history: [] });
    expect(D.undoMark(D.undoMark(cp.billing))).to.equal(undefined);
  });

  it("a custom range: what is due up to its end, and every period in it, invoiced or not (0.3.6)", function () {
    const docs = [deliver(at(2027, 1, 10), 1)];
    const billing = D.markInvoiced(undefined, "2027-01-31", "F 1", at(2027, 2, 1));
    const r = D.range(data({ plan: "monthly", price: 3 }, docs, { billing }), "2027-01-01", "2027-03-31", "2027-06-30")[0];
    expect(r.due.map((p) => p.from)).to.deep.equal(["2027-02-01", "2027-03-01"]);
    expect(r.listed.map((p) => [p.from, p.invoiced])).to.deep.equal([["2027-01-01", true], ["2027-02-01", false], ["2027-03-01", false]]);
    // A range after the invoiced months: those not listed; the earlier ones still due are.
    const later = D.range(data({ plan: "monthly", price: 3 }, docs, { billing }), "2027-03-01", "2027-03-31", "2027-06-30")[0];
    expect(later.listed.map((p) => p.from)).to.deep.equal(["2027-02-01", "2027-03-01"]);
  });

  it("validates the plans", function () {
    expect(S.validateDeposit({ plan: "yearly", price: "40.555" })).to.deep.equal({ plan: "yearly", price: 40.56 });
    expect(() => S.validateDeposit({ plan: "unlimited", price: 10 })).to.throw(/deposit.since/);
    expect(() => S.validateDeposit({ plan: "weekly" })).to.throw();
    expect(S.validateDeposit({ plan: "exempt", price: 5 })).to.deep.equal({ plan: "exempt" });
    expect(S.validateInfo({ v: 1, serial: "P-1", ...S.gasFields("pack16"), owner: "supplier", registeredAt: at(2027, 1, 1) })).to.include({ gas: "other", pack: 16 });
    expect(S.gasKey({ gas: "other", pack: 16 })).to.equal("pack16");
    // In the e-mail a Pack 16 is named as such.
    const mail = S.validateMail({ v: 2, to: ["demo@example.com"], lang: "it", company: "Argonia Gas Tecnici", who: "Officina Demo", kind: "delivery_note", number: "DDT 1", date: at(2027, 1, 1), lines: [{ serial: "P16-1", gas: "pack16", movement: "delivery", condition: "full" }] });
    expect(S.renderMail(mail).text).to.include("P16-1  Pack 16  Consegna");
  });
});
