import os, json, urllib.request, urllib.error

CF = os.environ["Cloudflare"]
ACCT = "3ca03e1959072c8f8f9246d3cd1ba5ad"


def call(method, path, body=None):
    req = urllib.request.Request(
        "https://api.cloudflare.com/client/v4" + path,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
    )
    req.add_header("Authorization", "Bearer " + CF)
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            d = json.loads(r.read().decode())
            return r.status, d.get("success"), d.get("result") if d.get("success") else d.get("errors")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:400]


st, ok, res = call("POST", "/accounts/%s/d1/database" % ACCT, {"name": "nyan-shop"})
print("create:", st, ok, res if not ok else (res.get("name"), res.get("uuid")))
if not ok:
    raise SystemExit(1)
DB = res["uuid"]
open("/tmp/nyan_d1_id.txt", "w").write(DB)

schema = """
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  sort INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  cat TEXT NOT NULL DEFAULT 'floral',
  cat_label TEXT NOT NULL DEFAULT 'Floral',
  price INTEGER NOT NULL,
  size TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  longevity TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  img TEXT NOT NULL DEFAULT '',
  stock INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  order_no TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'new',
  pay TEXT NOT NULL DEFAULT 'Cash on Delivery',
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  region TEXT NOT NULL,
  address TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]',
  subtotal INTEGER NOT NULL DEFAULT 0,
  delivery INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  telegram_sent INTEGER NOT NULL DEFAULT 0,
  stock_returned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders (created_at);

CREATE TABLE IF NOT EXISTS admin_login (
  ip TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS order_rate (
  ip TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);
"""
st, ok, res = call("POST", "/accounts/%s/d1/database/%s/query" % (ACCT, DB), {"sql": schema})
print("schema:", st, ok, res if not ok else "ok")

products = [
    ("p1", 1, "Lune", "floral", "Floral", 45000, "50 ml", "Eau de Parfum", "6–8 hours", "White Musk · Jasmine · Soft Amber", "A soft, powdery glow for everyday wear. Lune opens with airy white flowers, then settles into warm musk and a trace of amber — calm, clean and quietly memorable.", "assets/p1.jpg", 10),
    ("p2", 2, "Elorea GIT", "floral", "Floral", 62000, "50 ml", "Eau de Parfum", "7–9 hours", "Peony · Rose · Sandalwood", "A full bouquet of pink peony and rose carried on creamy sandalwood. Romantic and bright at first, then smooth and elegant for the rest of the day.", "assets/p2.jpg", 10),
    ("p3", 3, "Golden Bloom", "floral", "Floral", 85000, "50 ml", "Extrait de Parfum", "10–12 hours", "White Floral · Honey · Vanilla", "A jewel-like bottle for a jewel-like scent. Rich white florals melt into golden honey and soft vanilla — sweet, luxurious and long-lasting for special evenings.", "assets/p3.jpg", 10),
    ("p4", 4, "Maison Oud Set", "gift", "Gift Set", 190000, "4 × 35 ml", "Gift Set", "8–12 hours", "Oud · Saffron · Rose · Amber", "Four signature scents in one gift box: smoky Oud, warm Saffron, velvet Rose and golden Amber. A ready-to-give set for someone who loves to change their mood with a scent.", "assets/p4.jpg", 5),
    ("p5", 5, "Froid Tranchant", "fresh", "Fresh", 98000, "100 ml", "Eau de Parfum", "8–10 hours", "Bergamot · Sea Salt · Vetiver", "Cool, crisp and sharp like winter air. Bright bergamot and sea salt sparkle over dry vetiver — a clean, confident scent for hot days and busy offices.", "assets/p5.jpg", 8),
    ("p6", 6, "Emerald Royale", "woody", "Woody", 115000, "75 ml", "Extrait de Parfum", "12+ hours", "Oud · Patchouli · Green Amber", "Our deepest scent. Dark oud and earthy patchouli are wrapped in green amber for a bold, regal trail. One or two sprays are enough for the whole day.", "assets/p6.jpg", 6),
]
sql = "INSERT OR IGNORE INTO products (id,sort,name,cat,cat_label,price,size,type,longevity,notes,description,img,stock) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
for p in products:
    st, ok, res = call("POST", "/accounts/%s/d1/database/%s/query" % (ACCT, DB), {"sql": sql, "params": list(p)})
    if not (st == 200 and ok):
        print("seed fail", p[0], res)

st, ok, res = call("POST", "/accounts/%s/d1/database/%s/query" % (ACCT, DB), {"sql": "SELECT id,name,price,stock FROM products ORDER BY sort"})
print("rows:", [tuple(r.values()) for r in res[0]["results"]] if ok else res)
