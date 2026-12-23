# Cylinder deposits (0.3.6)

What it replaces: the spreadsheet where the office writes, for each delivered cylinder, its gas, serial
and delivery date, and how far its deposit has been invoiced. GasTrace already holds the cylinders, the
deliveries and the collections (the drivers' documents); what it adds is each customer's deposit plan and
price, the periods worked out from the movements, their amounts, and how far each was invoiced.

"Invoiced" means an invoice was issued (in the management software), not that it was paid: payments stay
in the management software.

## The plans (one per customer, with the customer's own price)

What is counted is the single cylinder, by its serial (barcode), never "positions": a full cylinder left
in exchange for an empty one is a new delivery of another cylinder.

| Plan | What is billed | Price |
|---|---|---|
| **Monthly** | each calendar month in which the cylinder was at the customer, even for a day (delivered 20 March, collected 10 April: March and April) | per cylinder per month |
| **Yearly from delivery** | each delivery of a cylinder opens one year from its delivery date, billed in full even if it comes back earlier; the same serial delivered again opens a new year | per cylinder per year |
| **Packs of 3** | a pack is tied to the serials of its cylinders: it opens with the delivery of a serial not yet in a pack of the customer, and takes the next two new serials delivered to that customer; it runs one year from the delivery of its first cylinder, billed in full when it opens. A cylinder returned does not free its place: the pack is paid for its three serials, and the same serial delivered again stays in it. At the end of its year it renews if one of its cylinders is at the customer, else it ends | per pack per year |
| **Contract, unlimited** | one fee a year from the contract's date, whatever the number of cylinders | per year |
| **Exempt** | nothing | |

Amounts are without VAT (the management software adds it).

Example of packs: 10 January cylinder 1 (pack A, to 9 January next year); 5 March cylinders 2 and 3 (in
A); 20 June cylinder 4 (pack B, to 19 June next year); 1 July cylinder 2 collected, 2 August cylinder 5
delivered (in B, not in A's free place); on 10 January next year A renews if cylinder 1 or 3 is there.

**Pack 16** (a bundle of 16 cylinders, one piece with one barcode): recorded as if it were a gas
("Pack 16" in place of argon, oxygen…), with the same plan as the customer's cylinders and its own,
higher price. Stored as the gas `other` with `pack: 16` in the cylinder's information, so that earlier
apps still read it (as "other gas").

## Where it is kept

- The plan, its prices and the contract's date: in the customer's entry (`deposit`, encrypted like its
  name and e-mails; `shared/schema.js` validateDeposit), edited from the admin page.
- How far it was invoiced: also in the customer's entry (`billing`: `{ to, number?, at, history }`): every
  period starting on or before `to` is invoiced; `history` keeps the 12 earlier marks, so a mark can be
  undone. In the customer's entry, not in an entry of its own, because ChainIntegrate Account's extension
  confirms only the register's known entries (an entry of a new kind would need its update). "Mark as
  invoiced" writes up to 30 customers with one confirmation (`updateCounterparties`). Commercial data,
  not special categories; kept permanently like the documents (an accounting record is kept ten years
  anyway): to check with the privacy adviser.
- The periods are worked out in the page, from the drivers' documents (`admin/src/deposits.js`): each
  cylinder's stays at customers (a delivery opens one, a collection, a refill or a stock count elsewhere
  closes it; a stock count at a customer opens one for a cylinder delivered before GasTrace, flagged).

## The admin page

A **Deposits** tab: for a chosen period (a month, by default the current one), each customer's billable
periods (cylinder, gas, period, amount, invoiced or not), the totals, the CSV to invoice from the
management software, and "Mark as invoiced" (with the invoice's number) on the chosen rows.

## Still open

- No import of the current spreadsheet (decided 2026-12-23: an import is hard to check once in): GasTrace
  runs beside it from its start, and a cylinder already at a customer counts from its first stock count
  there (flagged "from a stock count").
- A customer's price is the same whatever the gas; a Pack 16 has the customer's own Pack 16 price and is
  always a single deposit (per month with the monthly plan, per year with the others; covered by the
  unlimited contract).
- A document recorded late (a phone offline) with a date before a customer's mark counts as invoiced.
