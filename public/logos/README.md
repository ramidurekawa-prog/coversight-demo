# Logos on Connect your POS

`components/screens/brand-mark.jsx` shows a logo beside each connection only when its file is here and listed in
`BRAND_LOGOS`. Without a file the card shows a plain tile with the product's initials.

In the folder now:

- `square.svg`: from simple-icons (CC0 collection).
- `oracle.svg`: from gilbarbara/logos (CC0 collection). Used for Micros (Oracle Simphony).
- `toast.png`, `clover.png`, `7shifts.png`, `aloha.png`, `homebase.png`, `sling.png`, `fourth.png` (HotSchedules): supplied by Ramidu, 2026-12-18.

To add one, save the company's official logo here (their rules apply: these are their trademarks, shown only to name
the product a card connects to) and add a line to `BRAND_LOGOS`.
