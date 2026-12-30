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
2. **"Decent ခွဲ ဝယ်လို့ရတယ်"** — owner wrote this for later. Meaning not clear yet. Ask owner before building.
   - Guess: discount / can buy separately (split payment or split order). Need owner to explain.
