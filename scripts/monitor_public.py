"""Read-only production checks; no user account, credentials or study writes."""
import hashlib
import json
import time
import urllib.error
import urllib.request

PAGES = "https://yanagibackgammon.github.io/position-drill/"
ORIGIN = "https://yanagibackgammon.github.io"
API = "https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev"

def get(url, method="GET", headers=None, expected=200, body=None):
    request = urllib.request.Request(url, method=method, data=body,
                                     headers={"User-Agent": "PositionDrillHealth/1", "Cache-Control": "no-cache", **(headers or {})})
    try:
        response = urllib.request.urlopen(request, timeout=25)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        if response.status != expected:
            raise RuntimeError(f"{url}: expected {expected}, got {response.status}")
        return response.read(2_000_001), response.headers

def monitor():
    raw, _ = get(PAGES + "release.json")
    release = json.loads(raw)
    page, _ = get(PAGES)
    for asset, digest in release["assets"].items():
        if asset not in {"app.js", "styles.css"}:
            raise RuntimeError("Unknown asset")
        content, _ = get(PAGES + asset + "?v=" + digest[:16])
        if hashlib.sha256(content).hexdigest() != digest or (asset + "?v=" + digest[:16]).encode() not in page:
            raise RuntimeError(f"Mixed Pages deployment: {asset}")
    policy, _ = get(PAGES + "privacy.html")
    get(PAGES + "terms.html")
    # Accept the immediately preceding release during the Pages rollout.
    if b'href="privacy.html"' not in page:
        raise RuntimeError("Missing privacy link")
    if b'id="terms"' not in policy and b'href="terms.html"' not in page:
        raise RuntimeError("Missing terms of use")
    health = json.loads(get(API + "/health")[0])
    db = json.loads(get(API + "/health/db")[0])
    if health.get("apiVersion") != release["apiVersion"] or db.get("schema") != release["schema"] or db.get("status") != "ok":
        raise RuntimeError("Incompatible Worker or D1 schema")
    required = set(release["requiredFeatures"])
    if not required <= set(health.get("features", [])) or not required <= set(db.get("features", [])):
        raise RuntimeError("Worker features do not match Pages")
    return release

def check_once():
    # Check unauthenticated route isolation as well as read-only public health.
    release = monitor()
    _, cors = get(API + "/v1/sync", "OPTIONS", {"Origin": ORIGIN, "Access-Control-Request-Method": "POST"}, expected=204)
    if cors.get("Access-Control-Allow-Origin") != ORIGIN:
        raise RuntimeError("Unexpected CORS response")
    get(API + "/v1/session", headers={"Origin": ORIGIN}, expected=401)
    get(API + "/v1/session", headers={"Origin": "https://example.invalid"}, expected=403)
    print("Production health OK: Pages " + release["revision"] + "; Worker and D1 schema compatible")

if __name__ == "__main__":
    for attempt in range(3):
        try:
            check_once()
            break
        except Exception as error:
            print(f"Read-only health check {attempt+1}/3: {error}", flush=True)
            if attempt == 2:
                raise
            time.sleep(30)
