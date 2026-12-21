"""Verify one Dependabot integration at a time; never run PR code with write access."""
import base64
import json
import os
import re
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

REPO = os.environ.get("GITHUB_REPOSITORY", "yanagibackgammon/position-drill")
API = "https://api.github.com/repos/" + REPO
BOT = "dependabot[bot]"
# Owner-approved backlog only. Future major upgrades require individual review.
MAJORS = {
    2: ("checkout", "v6", "v7", {
        ".github/workflows/dependency-audit.yml", ".github/workflows/deploy.yml",
        ".github/workflows/production-health.yml", ".github/workflows/sync-api.yml"}),
    1: ("setup-python", "v6", "v7", {
        ".github/workflows/deploy.yml", ".github/workflows/production-health.yml"}),
    3: ("cache", "v5", "v6", {".github/workflows/deploy.yml"}),
}
ORDER = {4: 0, 5: 1, 2: 2, 1: 3, 3: 4}
NPM_FILES = {"cloudflare/package.json", "cloudflare/package-lock.json"}
VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
SHA = re.compile(r"^[0-9a-f]{40}$")


def api(path, method="GET", body=None):
    headers = {"Authorization": "Bearer " + os.environ["GH_TOKEN"],
               "Accept": "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28"}
    data = None if body is None else json.dumps(body).encode()
    if data is not None:
        headers["Content-Type"] = "application/json"
    with urlopen(Request(API + path, data=data, headers=headers, method=method), timeout=60) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def contents(path, ref):
    data = api("/contents/" + quote(path, safe="/") + "?" + urlencode({"ref": ref}))
    return base64.b64decode(data["content"]).decode()


def main_sha():
    return api("/git/ref/heads/main")["object"]["sha"]


def npm_update_allowed(before, after):
    # Only exact, existing direct dependency patch/minor upgrades are eligible.
    # Scripts, engines, new dependencies, versions with ranges/prereleases
    # and any other manifest changes require manual review.
    before, after = json.loads(before), json.loads(after)
    changed = False
    for section in ("dependencies", "devDependencies"):
        old = before.pop(section, {})
        new = after.pop(section, {})
        if set(old) != set(new):
            return False
        for name in old:
            if old[name] == new[name]:
                continue
            a, b = VERSION.fullmatch(old[name]), VERSION.fullmatch(new[name])
            if not a or not b:
                return False
            av, bv = tuple(map(int, a.groups())), tuple(map(int, b.groups()))
            if av[0] != bv[0] or bv <= av:
                return False
            # 0.x minor updates can break compatibility.
            if av[0] == 0 and av[1] != bv[1]:
                return False
            changed = True
    return changed and before == after


def inspect(number):
    # GitHub computes mergeability asynchronously; wait briefly for a real result.
    for _ in range(10):
        p = api(f"/pulls/{number}")
        if p["state"] != "open" or p["draft"] or p["user"]["login"] != BOT:
            return None
        if p["base"]["ref"] != "main" or not p["head"]["ref"].startswith("dependabot/"):
            return None
        if p.get("mergeable") is not None:
            break
        time.sleep(2)
    base = main_sha()
    head, candidate = p["head"]["sha"], p.get("merge_commit_sha")
    if not p.get("mergeable") or not candidate or p["base"]["sha"] != base:
        print(f"PR #{number}: merge ref unavailable or conflicted; leave open")
        return None
    if not all(SHA.fullmatch(x) for x in (base, head, candidate)):
        return None
    commit = api("/git/commits/" + candidate)
    if [parent["sha"] for parent in commit["parents"]] != [base, head]:
        print(f"PR #{number}: merge ref is not based on the current main")
        return None
    files = api(f"/pulls/{number}/files?per_page=100")
    paths = {f["filename"] for f in files}
    if len(files) != p["changed_files"] or any(f["status"] != "modified" for f in files):
        return None
    major = ""
    if paths == NPM_FILES:
        if not npm_update_allowed(contents("cloudflare/package.json", base),
                                  contents("cloudflare/package.json", candidate)):
            return None
    elif number in MAJORS:
        action, old, new, expected = MAJORS[number]
        if paths != expected:
            return None
        for path in paths:
            original = contents(path, base)
            updated = contents(path, candidate)
            # Approve only the exact action version replacement already reviewed.
            old_use, new_use = f"uses: actions/{action}@{old}", f"uses: actions/{action}@{new}"
            if not original.count(old_use) or original.replace(old_use, new_use) != updated:
                return None
        major = action
    else:
        print(f"PR #{number}: outside automatic policy; leave for review")
        return None
    return {"number": str(number), "base": base, "head": head,
            "candidate": candidate, "major": major, "tree": commit["tree"]["sha"]}


def select():
    prs = api("/pulls?state=open&base=main&per_page=100")
    for p in sorted(prs, key=lambda item: (ORDER.get(item["number"], 100), item["number"])):
        if p["user"]["login"] != BOT:
            continue
        candidate = inspect(p["number"])
        if candidate:
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                for key in ("number", "base", "head", "candidate", "major"):
                    output.write(f"{key}={candidate[key]}\n")
            print("Selected PR #" + candidate["number"] + " on " + candidate["base"])
            return
    print("No currently eligible dependency updates.")


def dispatch(workflow, inputs=None):
    body = {"ref": "main"}
    if inputs:
        body["inputs"] = inputs
    api(f"/actions/workflows/{workflow}/dispatches", "POST", body)


def wait_success(workflow, sha):
    # GITHUB_TOKEN merges do not start push workflows; explicitly dispatch
    # and require the resulting run for this exact commit to succeed.
    for _ in range(150):
        runs = api(f"/actions/workflows/{workflow}/runs?" + urlencode({
            "head_sha": sha, "event": "workflow_dispatch", "per_page": 10}))["workflow_runs"]
        if runs:
            run = runs[0]
            print(f"{workflow}: {run['html_url']} {run['status']}", flush=True)
            if run["status"] == "completed":
                if run["conclusion"] != "success":
                    raise RuntimeError(workflow + " did not succeed; stopping queue")
                return
        time.sleep(10)
    raise RuntimeError(workflow + " did not finish in time; stopping queue")


def merge():
    number = int(os.environ["PR_NUMBER"])
    checked = inspect(number)
    if not checked or any(checked[k] != os.environ[v] for k, v in (
            ("base", "BASE_SHA"), ("head", "HEAD_SHA"), ("candidate", "CANDIDATE_SHA"))):
        raise RuntimeError("PR or main changed during verification; refusing stale merge")
    result = api(f"/pulls/{number}/merge", "PUT", {
        "sha": checked["head"], "merge_method": "merge",
        "commit_title": f"Merge verified dependency update #{number}"})
    if not result.get("merged"):
        raise RuntimeError("Merge rejected")
    sha = result["sha"]
    if api("/git/commits/" + sha)["tree"]["sha"] != checked["tree"] or main_sha() != sha:
        raise RuntimeError("Merged tree or main differs from verified candidate; stop deployment")
    print(f"Successfully merged #{number} at {sha}", flush=True)
    dispatch("deploy.yml")
    dispatch("sync-api.yml")
    wait_success("deploy.yml", sha)
    wait_success("sync-api.yml", sha)
    remaining = max(1, min(20, int(os.environ.get("REMAINING", "5"))))
    if remaining > 1:
        dispatch("dependency-maintenance.yml", {"remaining": str(remaining - 1)})


if __name__ == "__main__":
    import sys
    {"select": select, "merge": merge}[sys.argv[1]]()
