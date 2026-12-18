# Logos on Connect your POS

`components/screens/brand-mark.jsx` shows a logo beside each connection only when its file is here and listed in
`BRAND_LOGOS`. Without a file the card shows a plain tile with the product's initials.

In the folder now:

- `square.svg`: from simple-icons (CC0 collection).
- `oracle.svg`: from gilbarbara/logos (CC0 collection). Used for Micros (Oracle Simphony).

To add one, download the official logo from the company's brand or press page (their rules apply: these are their
trademarks, shown only to name the product a card connects to), save it as below, and add a line to `BRAND_LOGOS`:

| File | For |
|---|---|
| `toast.svg` | Toast (API, nightly export) |
| `clover.svg` | Clover |
| `7shifts.svg` | 7shifts |
| `homebase.svg` | Homebase |
| `sling.svg` | Toast Scheduling (Sling) |
| `fourth.svg` | HotSchedules (Fourth) |
| `aloha.svg` | Aloha (NCR Voyix) |
