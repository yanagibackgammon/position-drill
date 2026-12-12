# Fixed final improvement scope
Approved 2026-12-12. No.44–50 are deferred. This is the fixed list, not an expandable backlog. Implementation/test coverage does not certify the actual Google/Cloudflare account settings, physical devices or legal rights.

| No. | Item | Implementation / acceptance boundary |
|---:|---|---|
| 1 | Google nonce | Signed claim comparison, single-use proof hashes; legacy one-use fallback during mixed-version transition |
| 2 | Session validity | 30-day expiry, replacement revocation, auth in write batch, tests |
| 3 | Erasure races | Generation isolation, stale-tab guard, SQL transaction and concurrent-race fixture |
| 4 | Fresh erasure auth | Typed confirmation + same-account reauthentication; server rejects nonce-less/stale sessions |
| 5 | Database restore | Cursor anchor and rollback rejection; maintenance gate and erasure-safe manual recovery policy; no independent deletion journal |
| 6 | Mixed-version API | Additive v1 fields, migration tests, legacy nonce/cursor compatibility; reload old pages for deletion |
| 7 | Invalid requests | Bounded JSON, typed keys/anchors, session/origin and rate limit tests |
| 8 | Expired sessions | Indexed expiry, daily bounded cleanup and test |
| 9 | CSP | Conservative static script/object/base/form policy; real GIS compatibility acceptance required |
| 10 | Same-origin boundary | Reviewed and documented; separate-origin migration deferred to preserve URL/storage |
| 11 | JSON backup/restore | Implemented and subsequently removed by owner request on 2026-12-12; no manual user backup/restore UI |
| 12 | Large account | 50k aggregate/4096 pending fixture; 4096-event SQLite pagination and duplicate retry |
| 13 | Event growth | Retention/capacity thresholds and compaction safety policy; no destructive compaction |
| 14 | Time zones | Local 04:00 study-day semantics documented, preserve existing behavior |
| 15 | Legacy import | Stable key mapping, max baseline, duplicate import tests; independent pre-sync counts may undercount |
| 16 | Storage recovery | Durable outbox, corruption validation, rebuild confirmed aggregates if pending valid; recovery instructions |
| 17 | Removed positions | Retain historical keys; total reflects present corpus; storage retains historical records |
| 18 | Health | Six-hour read-only Pages, Worker and D1 check; Cloudflare dashboard metrics owner review |
| 19 | Release compatibility | Asset hashes, revision, API features and schema comparison |
| 20 | Backup / restore | Time Travel and private export runbook, maintenance gate; live recovery drill owner-only |
| 21 | Lockfile | CI-generated npm lock and npm ci |
| 22 | Dependency updates | Dependabot weekly/monthly, scheduled npm audit, review before merge |
| 23 | Actions permissions | Read-only tests/monitor/audit, Pages deploy job scoped write/OIDC, pinned generations |
| 24 | Cloud source organization | Split study, sync, auth and menu fragments |
| 25 | API/DB spec | docs/API.md with routes, migrations, error semantics |
| 26 | README | Current architecture and semantics, remove obsolete rollout history |
| 27 | Deployment recovery | docs/CLOUD-OPERATIONS.md, no automatic data rollback |
| 28 | Performance | Existing cold/warm/check/skip budgets plus final browser diagnostics; live network not certified |
| 29 | Login initialization | Block restored-account answers until account activation; lazy GIS and no startup auth network for guests |
| 30 | Long session | 60-question retained-heap/cache-bound fixture; not a physical-device long-running guarantee |
| 31 | Network failure | Existing recovery suite plus blocked Google/API and quota/retry fixtures |
| 32 | Actual iPhone/Android | Simulated viewports and browser engines covered; physical devices require owner acceptance |
| 33 | Real Google multi-device | Mock two-device integration covered; actual Google account owner acceptance |
| 34 | Accessibility | Axe WCAG A/AA diagnostic + keyboard, labels, viewport tests; no formal certification |
| 35 | Guest during outage | Browser test with Google and API blocked |
| 36 | CSS/unused source | Menu width source unified; legal styles shared; cloud modules separated; no blind CSS deletion |
| 37 | OAuth publishing | Owner must confirm Google console status/branding |
| 38 | OAuth privacy URL | Public page and exact URL documented; owner must register in console |
| 39 | Policy/retention | Updated public text and operator review boundary |
| 40 | Source rights | Owner review required; public source/name disclosure documented; no arbitrary deletion |
| 41 | Terms | Combined with Privacy Policy; old URL redirects |
| 42 | Contact | Verified existing public X and operator website links |
| 43 | Metadata | Canonical, OGP and Twitter description, public release checks |

The only follow-up outside this list is correction of defects found by its tests. No new learning feature, paid plan, domain migration, or production deletion.
