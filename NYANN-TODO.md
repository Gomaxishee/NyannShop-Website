# Nyan Perfumerie — မှတ်စု (Saved notes)

## လက်ရှိ (Done)
- Happy New Year Sale (Sale price) — commit `49cab21`.
  - Products table has `sale_price`. Original `price` never changes.
  - `settings` table: `promo_title` = "Happy New Year Sale", `promo_ends` = "" (empty = runs until ended by hand).
  - Sale runs now: 10% off all 7 products.
  - Admin → Products tab → Promotion card: change title / end date, or "End sale now".
  - When sale ends, site shows original price and original layout again.

## Admin login + UI (Dec 31, 2026)
- Google sign-in was dropped (Google Console is banned in the owner's country). Admin page is back to the normal password login (`ADMIN_PASSWORD` secret on the Worker, `x-admin-pass` header). Worker code = commit `7a49c21` version (no Google code, no Google in CSP).
- Admin page has a brand-new dark jade/gold UI: left sidebar (brand, Orders/Products/Delivery, Reload, Lock, shop links), centered password sign-in card, stat cards, order cards, product cards, zone cards, mobile layout.
- Deployed Dec 31, 2026 (deployment `6c03c01ebd32453cba167a744938d4d7`). Live check: `/admin` shows the password form, no Google button.
- Old Google code stays in git history (`c92cc73`). D1 key `admin_session_secret` was never created.

## Security (Dec 31, 2026)
- Worker မှာ security headers ထည့်ပြီး deploy လုပ်ပြီး: CSP, X-Content-Type-Options, Referrer-Policy, X-Frame-Options, HSTS.
  - Site ရဲ့ HTML / CSS / JS / images အားလုံးမှာ headers ပါတယ်. `deploy_shop.py` မှာ `run_worker_first: True` ထည့်ထားတယ် (worker က static files ကို ဖြတ်မှ headers ရမယ်).
  - Worker က static file ရဲ့ content-type ကို file name ကနေ ပြန်ထည့်ပေးတယ်.
- `/api/order` rate limit: IP တစ်ခုက 10 မိနစ်အတွင်း 5 ခုသာ. ပိုလျှင် 429 `rate_limited` + `retryAfterMin`. D1 table `order_rate`.
- ကျန်သေးတာ (owner ကိုယ်တိုင် Cloudflare dashboard မှာ): WAF ဖွင့်, Cloudflare rate limit rule (dashboard).

## နောက်လုပ်ရန် (Next)
1. **Bundle %** — e.g. buy 2 get X% off. Not built yet.
   - Needs: admin setting for bundle qty + %, server-side calculation, "Discount" line in calculator + invoice.
2. **Decant ("Decent") — 10ml / 30ml ခွဲရောင်း** — owner confirmed meaning. Start tomorrow.
   - Meaning: full-size bottles can also be sold as decants (split) — 10ml and 30ml.
   - Page changes needed: buttons and options on the page so the customer can pick 10ml or 30ml.
   - To decide before building: price for each size per product, stock handling (1 full bottle = how many decants), bottle/decant stock, admin inputs for decant sizes and prices.
