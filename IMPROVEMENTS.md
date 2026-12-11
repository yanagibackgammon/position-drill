# POSITION DRILL improvement checklist

Scope: the agreed 50 items; preserve the existing visual design and study data, retire the guide, and avoid adding accounts or paid dependencies. Implementation is incremental and each stage must pass the deployment checks. "Implemented" means code committed, not a measured production result.

| No. | Item | Status |
|---:|---|---|
| 01 | Compact question index | Verified: #393 compact dataset and full round-trip validation passed; compressed index 510,250 B. |
| 02 | Shared strings and compact encoding | Verified: dictionary encoding and exact round-trip for all 4,529 rows. |
| 03 | Analysis chunk sizing | Accepted: 12-row chunks; #393 local CHECK 83 ms. No further tuning indicated. |
| 04 | IndexedDB dataset cache | Verified: #393 warm IndexedDB startup, zero index requests. |
| 05 | Board preload priority | Verified: #393 cold 191 ms, warm 79 ms, skip 66 ms; local Chromium. |
| 06 | Connection-aware preload | Verified by regression tests: reduced prefetch for slow connections and Save-Data. |
| 07 | Analysis preloading | Accepted: one speculative analysis chunk; bounded cache and browser checks passed. |
| 08 | Redundant requests | Verified: zero warm index requests and no unexpected external requests in #393. |
| 09 | Memory use | Verified within test scope: #393 board cache 12/12, analysis cache 6/16; heap diagnostic 60.3 MB before/after stress; not leak certification. |
| 10 | DOM updates | Accepted: redundant count DOM writes suppressed; #393 UI stress passed. |
| 11 | CSS/JS transfer size | Verified: #393 gzip JS 27,524 B, CSS 7,324 B, index 510,250 B; budgets passed. |
| 12 | Large dataset stress testing | Verified: #393 50k decode 71 ms, filtering/sorting/count updates and 20 cached sorts 163 ms; synthetic data. |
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
| 30 | Naming | Final internal Review predicate naming aligned; historical task/taskOnly/challengeOnly storage and selector keys intentionally preserved; latest regression pending. |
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
| 44 | Incremental build | Verified: #392 and #393 34,864 render cache hits and zero misses; parsing and audits still run. |
| 45 | Actions efficiency | Accepted: cache restore, scoped permissions and job timeouts; #392 warm build ~27 s versus #391 cold ~32 s, not controlled timing. |
| 46 | Regression coverage | Verified: #393 syntax, Python/JS regression, data and browser suites passed. |
| 47 | Real-browser tests | Verified: #393 detailed Chromium plus Firefox/WebKit basic compatibility tests passed. |
| 48 | Performance measurement | Verified: #393 local timing metrics recorded and budgets passed; not public-network latency. |
| 49 | Security/public data | Verified within scope: #393 public allowlist, hashes, size and external request checks passed; public source names intentionally retained per configuration. |
| 50 | Deployment checks/recovery | Verified: #393 all pre-deploy gates passed, previous release preserved on #392 failure; current deployment status to be checked. |

## Final acceptance review

Evidence: workflow #393 (commit 1cc216054945a7ba49e8121c337388e487d8e667), successful build and all three browser-engine suites. The final naming-only cleanup requires its own regression and deployment confirmation. Accepted items are intentionally scoped to this static application; no new feature work is proposed. Remaining limits are physical-device testing, formal accessibility certification, complete offline navigation, and production-network performance measurements. Compatibility JSON and historic keys are intentionally retained; the known repeated XGID is not a structural error. Do not equate these acceptance decisions with guarantees of absence of all bugs.
