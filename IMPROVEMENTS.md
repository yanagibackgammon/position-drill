# POSITION DRILL improvement checklist

Scope: the agreed 50 items; preserve the existing visual design and study data, retire the guide, and avoid adding accounts or paid dependencies. Implementation is incremental and each stage must pass the deployment checks. "Implemented" means code committed, not a measured production result.

| No. | Item | Status |
|---:|---|---|
| 01 | Compact question index | Verified: #394 compact index 1,737,616 B (gzip 510,250 B), 91.4% smaller than full 20,300,908 B; all 4,529 rows round-trip exactly. |
| 02 | Shared strings and compact encoding | Verified: dictionary encoding and exact round-trip for all 4,529 rows. |
| 03 | Analysis chunk sizing | Accepted: 12-row chunks; #394 local CHECK 48 ms; no further tuning indicated. |
| 04 | IndexedDB dataset cache | Verified: #393 warm IndexedDB startup, zero index requests. |
| 05 | Board preload priority | Verified: #394 cold 130 ms, warm 62 ms, skip 38 ms; local Chromium. |
| 06 | Connection-aware preload | Verified by regression tests: reduced prefetch for slow connections and Save-Data. |
| 07 | Analysis preloading | Accepted: one speculative analysis chunk; bounded cache and browser checks passed. |
| 08 | Redundant requests | Verified: zero warm index requests and no unexpected external requests in #393. |
| 09 | Memory use | Verified within scope: #394 board cache 12/12, analysis 6/16; heap diagnostic 60.3 MB before/after stress, not leak certification. |
| 10 | DOM updates | Accepted: redundant count DOM writes suppressed; #393 UI stress passed. |
| 11 | CSS/JS transfer size | Verified: #394 gzip JS 27,518 B, CSS 7,324 B, index 510,250 B; budgets passed. |
| 12 | Large dataset stress testing | Verified: #394 50k decode 57 ms; filtering/sorting/count updates and 20 cached sorts 123 ms; synthetic data. |
| 13 | Preserve answer on identical data refresh | Verified: #393 unchanged question answer retained through simulated version update. |
| 14 | Preserve current selection | Verified: #393 selected candidate, question ID and board retained through update. |
| 15 | Network recovery | Verified: #393 analysis transport failure/retry and cached data recovery. |
| 16 | Async race prevention | Verified: #393 delayed stale analysis after kind change did not overwrite current question. |
| 17 | Mixed-version protection | Verified: #393 mismatched manifest/index did not replace active data. |
| 18 | Corrupt cache recovery | Verified: #393 corrupt IndexedDB index recovered; malformed network JSON reload path retained. |
| 19 | Study history durability | Verified: #393 answer persistence, reload and in-session quota-failure retention. |
| 20 | Multi-tab study history | Verified: #393 concurrent browser tabs both retained answers. |
| 21 | Storage quota handling | Verified: #393 simulated dual-store quota denial retained session record and showed warning. |
| 22 | Offline behavior | Accepted: #393 offline read of cached index and analysis passed; uncached assets/full offline navigation not guaranteed. |
| 23 | JavaScript modules | Accepted: ten source fragments assembled into one classic script; regression tests passed. |
| 24 | Python modules | Accepted: board, data, frontend, quality and cache modules separated; full build passed. |
| 25 | CSS organization | Verified: four CSS fragments preserve cascade order; desktop/narrow viewport tests passed. |
| 26 | Common processing | Accepted: shared aggregation and frontend assembly; regression tests passed. |
| 27 | Dead code | Accepted: removed obsolete synchronous writer and unload handler; compatibility paths intentionally retained. |
| 28 | Generated files | Accepted: public allowlist passed; legacy index and full JSON intentionally retained for mixed-version/rollback compatibility, not fetched on normal startup. No further removal justified. |
| 29 | Constants | Accepted: shared constants, patterns, manifest and cache limits documented. |
| 30 | Naming | Verified: internal Review predicate renamed; historic task/taskOnly/challengeOnly keys retained; #394 all regression and browser suites passed. |
| 31 | Internal docs | Accepted: README describes build, source ownership, storage, validation and compatibility. |
| 32 | XG/XGP parsing | Verified: #393 1,245 sources parsed and 2,826 recorded moves replayed directly. |
| 33 | Duplicate position detection | Accepted: #393 two duplicate XGP files skipped; one repeated historical identity intentionally retained. |
| 34 | Position classification | Accepted: colour reversal regression passed; classification is heuristic, not definitive strategic analysis. |
| 35 | Cube rules | Verified: #393 cube validation and existing legality regression passed. |
| 36 | Equity/rates/PIP consistency | Verified: #393 25,806 candidate board PIP checks; no probability/equity integrity errors. |
| 37 | Board and answer consistency | Verified: #393 34,864 unique SVGs and 4,529 compact round-trips passed. |
| 38 | Invalid data detection | Verified: #393 zero structural errors, one known duplicate identity review note. |
| 39 | PC/mobile interaction | Verified within automated scope: #393 desktop/mobile Chromium and Firefox/WebKit narrow viewport checks passed; physical devices not tested. |
| 40 | Accessibility | Accepted within scope: keyboard focus, text equivalents, live status and reduced motion implemented; no formal WCAG/screen-reader certification. |
| 41 | Keyboard | Verified: #393 keyboard and filter Escape checks; selector shortcuts covered by unit tests. |
| 42 | English terminology | Accepted: concise English UI and terminology retained, metadata expanded. |
| 43 | SEO/OGP | Accepted: canonical, description, OGP, title contract and no-JS fallback retained. |
| 44 | Incremental build | Verified: #392–394 warm cache 34,864 hits, zero misses; parsing and audits still run. |
| 45 | Actions efficiency | Accepted: cache restore, scoped permissions and job timeouts; #392 warm build ~27 s versus #391 cold ~32 s, not controlled timing. |
| 46 | Regression coverage | Verified: #394 syntax, 49 Python tests, JS regression, full data and browser suites passed. |
| 47 | Real-browser tests | Verified: #394 detailed Chromium plus Firefox/WebKit compatibility suites passed. |
| 48 | Performance measurement | Verified: #394 local performance metrics recorded and budgets passed; not public-network latency. |
| 49 | Security/public data | Verified within scope: #393 public allowlist, hashes, size and external request checks passed; public source names intentionally retained per configuration. |
| 50 | Deployment checks/recovery | Verified: #394 all release gates and Pages deployment succeeded; #392 failed test gate preserved previous release. |

## Final acceptance review — 2026-12-11

**Closed: 50/50 items within the agreed scope. Maintenance mode.**

Release baseline: [workflow #394](https://github.com/yanagibackgammon/position-drill/actions/runs/48732311817), commit `7edfec30f56e0da8a1a83787dc778ed1075fbd8d`. Both build and Pages deploy completed successfully. The final Review naming cleanup passed all regression tests. The earlier #393 results recorded in the table remain valid historical evidence.

| Final release metric | #394 |
|---|---:|
| Source files parsed | 1,245 |
| Published positions | 4,529 |
| Candidate boards checked | 25,806 |
| Unique SVGs checked / cache hits | 34,864 / 34,864 |
| Structural errors | 0 |
| Known repeated-identity review notes | 1 |
| Full JSON / compact index (bytes) | 20,300,908 / 1,737,616 |
| Cold / warm board display (local Chromium) | 130 / 62 ms |
| CHECK / SKIP (local Chromium) | 48 / 38 ms |
| 50k decode / filter-sort-count stress | 57 / 123 ms |
| Warm index requests | 0 |

Accepted items are intentionally scoped to this static application. Compatibility JSON, historic storage keys and one known repeated XGID are intentionally retained. Remaining limits: physical-device testing, formal accessibility certification, complete offline navigation, comprehensive memory-leak certification, and public-network performance measurements. Closure is not a guarantee of the absence of all defects.

## Maintenance policy

- Preserve the established UI, question semantics and existing study history. Do not introduce unsolicited feature or architectural work.
- Add or update shareable XG/XGP files under `positions/`; the existing main-push and daily scheduled workflow builds and verifies the site.
- For a failed workflow, inspect the first failing gate and fix the underlying cause; keep the last successful release online. Never bypass tests just to publish.
- Keep historical storage keys and compatibility data unless a separately justified, tested migration is approved.
- Compare each release's local CI performance metrics and data-quality counts to the baseline, accounting for corpus growth and runner variability. Investigate unexpected changes or reproducible regressions.
- Treat structural data errors, missing assets, persistence regressions, and failed cross-engine smoke tests as release blockers. Review known duplicate-identity notes separately.
- Reopen an improvement item only if an observed defect, material regression, new requirement or dependency/security issue warrants it.

Maintenance change (2026-12-11): source folder renamed to `positions/`. The source-relative paths, stable position identities and browser storage keys are unchanged. A one-time full before/after dataset comparison guards publication; Git upload dates exclude this directory-only move.
