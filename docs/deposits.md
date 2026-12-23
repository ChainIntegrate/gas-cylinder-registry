# Cylinder deposits (design, to confirm)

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
| **Packs of 3** | packs of up to 3 cylinders at the customer at the same time; a pack runs one year from the delivery of the cylinder that opened it (the 1st, 4th, 7th… present at once), billed in full when it opens; at its end it renews if the cylinders then at the customer are more than the other packs still running cover | per pack per year |
| **Contract, unlimited** | one fee a year from the contract's date, whatever the number of cylinders | per year |
| **Exempt** | nothing | |

Amounts are without VAT (the management software adds it).

Example of packs: 10 January cylinder 1 (pack A, to 9 January next year); 5 March cylinders 2 and 3
(covered by A); 20 June cylinder 4, four at once (pack B, to 19 June next year); on 10 January next year A
renews if more than 3 cylinders are there (what B covers), else it ends.

## Where it is kept

- The plan, its price and the contract's date: in the customer's entry (encrypted, like its name and
  e-mails), edited from the admin page.
- How far each period was invoiced, with the invoice's number: encrypted entries of the register, per
  customer and year, written by the owner from the admin page ("Mark as invoiced", one confirmation for
  many periods). Commercial data, not special categories; kept permanently like the documents (an
  accounting record is kept ten years anyway): to check with the privacy adviser.

## The admin page

A **Deposits** tab: for a chosen period (a month, by default the current one), each customer's billable
periods (cylinder, gas, period, amount, invoiced or not), the totals, the CSV to invoice from the
management software, and "Mark as invoiced" (with the invoice's number) on the chosen rows.

## Still to settle

- The current spreadsheet's columns, to import today's situation (the cylinders already at the customers
  with their original delivery date and how far they were invoiced): without it the periods start from the
  first GasTrace document.
- Whether a customer's price can differ by gas.
