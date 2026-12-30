# Nyan Perfumerie — မှတ်စု (Saved notes)

## လက်ရှိ (Done)
- Happy New Year Sale (Sale price) — commit `49cab21`.
  - Products table has `sale_price`. Original `price` never changes.
  - `settings` table: `promo_title` = "Happy New Year Sale", `promo_ends` = "" (empty = runs until ended by hand).
  - Sale runs now: 10% off all 7 products.
  - Admin → Products tab → Promotion card: change title / end date, or "End sale now".
  - When sale ends, site shows original price and original layout again.

## နောက်လုပ်ရန် (Next)
1. **Bundle %** — e.g. buy 2 get X% off. Not built yet.
   - Needs: admin setting for bundle qty + %, server-side calculation, "Discount" line in calculator + invoice.
2. **Decant ("Decent") — 10ml / 30ml ခွဲရောင်း** — owner confirmed meaning. Start tomorrow.
   - Meaning: full-size bottles can also be sold as decants (split) — 10ml and 30ml.
   - Page changes needed: buttons and options on the page so the customer can pick 10ml or 30ml.
   - To decide before building: price for each size per product, stock handling (1 full bottle = how many decants), bottle/decant stock, admin inputs for decant sizes and prices.
