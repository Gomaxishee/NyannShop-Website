# Nyan Perfumerie — မှတ်စု (Saved notes)

## လက်ရှိ (Done)
- Happy New Year Sale (Sale price) — commit `49cab21`.
  - Products table has `sale_price`. Original `price` never changes.
  - `settings` table: `promo_title` = "Happy New Year Sale", `promo_ends` = "" (empty = runs until ended by hand).
  - Sale runs now: 10% off all 7 products.
  - Admin → Products tab → Promotion card: change title / end date, or "End sale now".
  - When sale ends, site shows original price and original layout again.

## Admin Google login (Dec 31, 2026) — code ready, waiting for owner
- Admin page: password box removed. It now uses "Sign in with Google" (Google Identity Services).
- Worker env vars needed (Cloudflare dashboard, Worker `nyannhub-homepage` → Settings → Variables and Secrets):
  - `GOOGLE_CLIENT_ID` — OAuth Web client id (ends with `.apps.googleusercontent.com`).
  - `ADMIN_EMAIL` — the only Gmail allowed to sign in.
- Session token: HMAC signed, 12 hours, stored in browser sessionStorage (`x-admin-session` header). Signing secret is made automatically and kept in D1 `settings` key `admin_session_secret`.
- New API routes: `GET /api/admin/config`, `POST /api/admin/session`. Old `x-admin-pass` header and `ADMIN_PASSWORD` env are no longer used (can delete the secret in Cloudflare later).
- CSP now allows `https://accounts.google.com` (script, style, img, connect, frame).
- No-access screen: when a Google account that is not `ADMIN_EMAIL` signs in, the page shows a full-screen "Checking access... / Your account does not have access to the admin area." screen with a "Use another Google account" button.
- Admin UI restyle (Dec 31, 2026): new look for `admin.html` — jade/gold brand header, centered sign-in card, pill tabs, stat cards, order cards, product cards, zone cards, focus rings, mobile layout. All ids, data attributes and API calls are the same; logic unchanged. Checked with a local mock (not live yet).
- Not deployed yet. Next: owner adds the two env vars in Cloudflare, then run `python3 deploy_shop.py`, test Google sign-in on `/admin.html`, re-zip, commit, push.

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
