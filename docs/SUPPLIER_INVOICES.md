# Supplier invoices, the easy way in

An owner snaps a photo, adds a file, forwards the supplier's email, says it or types it. Coversight fills in
the supplier, items, prices, fees and total. The owner gives it a look and saves it. Then every invoice is
there to open: what it cost, who sent it, every line, how each price moved, and the original.

Where: **Supplier prices**, "Your invoices". The same thing opens in a side panel from **Data**, Invoices.

## How one gets in

| Way in | What happens | Needs |
| --- | --- | --- |
| Photo or PDF | Shrunk in the browser, the original kept (`raw_payloads`, source `bill`), read by Claude after the reply has gone | `ANTHROPIC_API_KEY`. Without it the picture sits beside blank lines to type |
| CSV or Excel | One draft per invoice number, read from its columns (`lib/data/bill-files.js`) | nothing |
| Forwarded email | Lands at the room's own address; PDFs and photos are read as above, spreadsheets as above, an email with no file is read from its words | the email settings below, and `ANTHROPIC_API_KEY` for PDFs and photos |
| Say it, type it | The same check screen, with what was said filled in | nothing |

Every one becomes a **draft** in the room's inbox (`snapshots`, kind `bills.inbox`; no migration). Nothing is
saved until a person says so.

Today has the same thing in one tap (`SnapInvoice`): "Snap an invoice" opens the camera, and the invoices panel
opens right there. It also says how many are waiting to be checked.

On Supplier prices it is two parts (Ramidu, 2026-12-22): **1 Add an invoice** (every way in, and what is waiting
to be checked) and **2 Your invoices and stock** (what was spent, each supplier, every invoice, and On the shelf now).
A saved invoice adds what it bought to the shelf figure (`arrivals()` in `lib/data/stock-now.js`): only lines dated
after the last count, in the unit the count uses, and never twice when the delivery was also checked at the door.

## How the check reads

It reads like an invoice, not a form. What needs an answer comes first, one question each ("Is this your
Butter, unsalted?" Yes / No; "The quantity is smudged." It's right / Change it). Everything read clearly is a
plain row, and tapping a row, or Change, opens the boxes for that part only. "That's fine" only ever clears a
look; something missing still has to be filled in before Save.

## What the check looks at (`checkBill()` in `lib/data/bills.js`)

- **Has to be filled in:** supplier, date, and each line's item, quantity and price. A credit memo cannot be saved as a purchase.
- **Worth a look:** the lines and fees do not come to the printed total; quantity times price is not the printed amount; the
  reader said a line was hard to read; a printed name that is probably an item already on file ("Is this your Butter,
  unsalted?"); a price 40% or more away from last time; an invoice already saved.
- **Good to know:** a price that moved, and what that costs on this invoice.

With nothing to fill in and nothing to look at, saving is one tap, and several can be saved at once. A name matched once
is remembered for that supplier.

## Where it goes

A saved invoice is ordinary `invoices` rows that carry `invoice`, `invoice_total` and `fees`, so history, undo, export and
Supplier prices need nothing new. An invoice joins the ones already in; the same supplier and number again takes the place
of its first copy. A plain price list still replaces the earlier price list and never touches a saved invoice. The latest
2,000 lines are kept in use; older ones stay in `std_invoice_lines`.

Prices are compared over 28 days against the 28 before, on the same item, supplier and unit. A case is never compared with
a pound.

## Switching on email

1. In Resend, add a domain or subdomain for receiving (for example `in.` + the site's domain) and set its MX record.
2. Add a webhook for `email.received` to `https://<site>/api/bills/mail`.
3. In Vercel, set `INBOUND_MAIL_DOMAIN` (that domain), `RESEND_WEBHOOK_SECRET` (the webhook's signing secret) and
   `RESEND_API_KEY` (it must be allowed to read received email).

Until all three are set the screen says "Coming soon". Each restaurant then makes its own address. Gmail's forwarding code
shows up in the same panel.

Safety: the webhook must be signed and recent; the address carries a random 12-character secret and can be changed; files are
fetched only from Resend; links in an email are never followed; one email is filed once; 120 an hour per room; a sender whose
domain check failed is marked; and an email can only ever add a draft.

## Not yet tried for real

A real supplier's photo with a live key, and a real email through Resend. The tests stand in for both.
