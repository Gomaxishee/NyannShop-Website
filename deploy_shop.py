import os, json, hashlib, base64, urllib.request, urllib.error, mimetypes, uuid

TOKEN = os.environ["Cloudflare"]
ACCT = "3ca03e1959072c8f8f9246d3cd1ba5ad"
SCRIPT = "nyannhub-homepage"
ROOT = "nyan-shop-cloudflare"
API = "https://api.cloudflare.com/client/v4"
SKIP = {"worker.js", "sites-manifest.json"}

def api(method, path, body=None, content_type="application/json", token=None):
    req = urllib.request.Request(API + path, data=body, method=method)
    req.add_header("Authorization", "Bearer " + (token or TOKEN))
    if body is not None:
        req.add_header("Content-Type", content_type)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()

def multipart(fields, files):
    # fields: list of (name, value str); files: list of (name, filename, content_type, bytes)
    boundary = "----nyan" + uuid.uuid4().hex
    out = []
    for name, val in fields:
        out.append(("--" + boundary).encode())
        out.append(('Content-Disposition: form-data; name="%s"' % name).encode())
        out.append(b"")
        out.append(val.encode() if isinstance(val, str) else val)
    for name, filename, ctype, data in files:
        out.append(("--" + boundary).encode())
        out.append(('Content-Disposition: form-data; name="%s"; filename="%s"' % (name, filename)).encode())
        out.append(("Content-Type: " + ctype).encode())
        out.append(b"")
        out.append(data)
    out.append(("--" + boundary + "--").encode())
    out.append(b"")
    return b"\r\n".join(out), "multipart/form-data; boundary=" + boundary

# 1. manifest
files = {}
for dirpath, _, names in os.walk(ROOT):
    for n in names:
        full = os.path.join(dirpath, n)
        rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
        if rel in SKIP:
            continue
        with open(full, "rb") as f:
            data = f.read()
        key = "/" + rel
        ext = "." + rel.rsplit(".", 1)[-1] if "." in rel else ""
        b64 = base64.b64encode(data).decode()
        h = hashlib.sha256((b64 + ext).encode()).hexdigest()[:32]
        files[key] = {"hash": h, "size": len(data), "b64": b64, "ct": mimetypes.guess_type(full)[0] or "application/octet-stream"}

manifest = {k: {"hash": v["hash"], "size": v["size"]} for k, v in files.items()}
print("files:", len(manifest))

status, res = api("POST", "/accounts/%s/workers/scripts/%s/assets-upload-session" % (ACCT, SCRIPT), json.dumps({"manifest": manifest}).encode())
print("session:", status, str(res)[:300])
if status != 200:
    raise SystemExit("upload session failed")
result = res["result"]
jwt = result["jwt"]
buckets = result["buckets"]
by_hash = {v["hash"]: v for v in files.values()}

completion = jwt
for i, bucket in enumerate(buckets):
    fields = [(h, by_hash[h]["b64"]) for h in bucket]
    body, ctype = multipart(fields, [])
    status, res = api("POST", "/accounts/%s/workers/assets/upload?base64=true" % ACCT, body, ctype, token=jwt)
    print("bucket", i, status)
    if isinstance(res, dict) and res.get("result"):
        completion = res["result"].get("jwt", completion)
    elif status not in (200, 201, 202):
        print(str(res)[:500])
        raise SystemExit("bucket upload failed")

# 2. upload worker + assets
metadata = {
    "main_module": "worker.js",
    "assets": {"jwt": completion, "config": {"html_handling": "auto-trailing-slash", "not_found_handling": "none", "run_worker_first": True}},
    "bindings": [
        {"name": "ASSETS", "type": "assets"},
        {"name": "DB", "type": "d1", "id": "92e65b88-3f51-4337-84c0-faa19692009b"},
    ],
    "compatibility_date": "2026-12-26",
}
with open(os.path.join(ROOT, "worker.js"), "rb") as f:
    worker_src = f.read()
body, ctype = multipart(
    [("metadata", json.dumps(metadata))],
    [("worker.js", "worker.js", "application/javascript+module", worker_src)],
)
status, res = api("PUT", "/accounts/%s/workers/scripts/%s" % (ACCT, SCRIPT), body, ctype)
print("deploy:", status, str(res)[:400])
if status != 200:
    raise SystemExit("deploy failed")
print("DONE")
