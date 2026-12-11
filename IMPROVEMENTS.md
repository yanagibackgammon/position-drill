# POSITION DRILL improvement checklist

Scope: the agreed 50 items; preserve the existing visual design and study data, retire the guide, and avoid adding accounts or paid dependencies. Implementation is incremental and each stage must pass the deployment checks. "Implemented" means code committed, not a measured production result.

| No. | Item | Status |
|---:|---|---|
| 01 | Compact question index | Implemented; production build 1,673,307 bytes (previous index 7,836,923 bytes); deployment succeeded |
| 02 | Shared strings and compact encoding | Implemented; round-trip tests |
| 03 | Analysis chunk sizing | Implemented (12, source-ordered); performance tuning pending measurement |
| 04 | IndexedDB dataset cache | Implemented (single index snapshot); browser verification pending |
| 05 | Board preload priority | Implemented; browser measurement pending |
| 06 | Connection-aware preload | Implemented; unit tests |
| 07 | Analysis preloading | Implemented (one speculative chunk) |
| 08 | Redundant requests | Manifest and shared requests; real-browser warm index-request check added |
| 09 | Memory use | Bounded caches retained; profiling pending |
| 10 | DOM updates | Partially improved; profiling pending |
| 11 | CSS/JS transfer size | Gzip transfer budgets and metrics for JS, CSS and compact index enforced before upload |
| 12 | Large dataset stress testing | Real-browser 50,000-row compact decoder stress test added; larger full UI stress pending |
| 13 | Preserve answer on identical data refresh | Implemented; browser tests pending |
| 14 | Preserve current selection | Implemented for unchanged question; further verification pending |
| 15 | Network recovery | Bounded retry, online recovery and last-known-good analysis; browser tests pending |
| 16 | Async race prevention | Question epochs and judge guard implemented; browser tests pending |
| 17 | Mixed-version protection | Existing version checks and immutable chunk validation; browser tests pending |
| 18 | Corrupt cache recovery | Compact decoder, chunk validation, fallback and tests; browser tests pending |
| 19 | Study history durability | Atomic progress/daily transaction, merged backup and validated counters; browser tests pending |
| 20 | Multi-tab study history | IndexedDB transaction + Web Locks + storage events; simulated concurrent test; browser tests pending |
| 21 | Storage quota handling | Explicit write result, fallback store and exceptional warning; browser tests pending |
| 22 | Offline behavior | Cached index plus bounded recent analysis backup; uncached boards still require network; browser tests pending |
| 23 | JavaScript modules | Build-time source split into ten JS fragments plus entry point; shared scope intentionally retained |
| 24 | Python modules | Separated board rendering, dataset encoding and frontend assembly; build entry retained |
| 25 | CSS organization | Base CSS and three sort sections split without changing cascade order |
| 26 | Common processing | Shared total aggregation and centralized frontend assembly |
| 27 | Dead code | Removed unused synchronous answer writer and empty unload handler; legacy schema fallbacks retained |
| 28 | Generated files | Source fragments excluded from Pages artifact; compatibility JSON retained; further output reduction pending |
| 29 | Constants | Centralized frontend assembly manifest, network/storage timeouts and path patterns |
| 30 | Naming | Documented historical Review/task naming; broader rename audit pending |
| 31 | Internal docs | Updated architecture, build commands, storage ownership and module responsibilities |
| 32 | XG/XGP parsing | Full production audit: 1,245 source files parsed, 2,826 recorded moves replayed exactly; no structural errors |
| 33 | Duplicate position detection | Production audit: 2 duplicate XGP sources skipped; 1 repeated historical question identity retained intentionally |
| 34 | Position classification | Colour-reversal and Take/Pass classification regression added; heuristic classification retained |
| 35 | Cube rules | Existing legality checks plus cube state, Crawford, candidate shape, score/cube orientation audit |
| 36 | Equity/rates/PIP consistency | Production audit: 25,806 candidate boards checked; no probability or PIP review notes |
| 37 | Board and answer consistency | Production audit: 34,864 unique SVGs checked and 4,529 compact rows reconstructed; passed |
| 38 | Invalid data detection | Production audit: 0 structural errors, 1 repeated identity review note; deployment succeeded |
| 39 | PC/mobile interaction | Native zoom and swipe guards; desktop/mobile Chromium smoke test added |
| 40 | Accessibility | Focus indicators, live status, board description, button semantics and reduced-motion support; full audit pending |
| 41 | Keyboard | Keyboard shortcuts, selector arrows, focus restoration, Escape handling; regression tests added |
| 42 | English terminology | Visible backgammon terminology preserved; concise English metadata, expanded statistic tooltips and error messages |
| 43 | SEO/OGP | Canonical URL, description, Open Graph, Twitter summary metadata and no-JS fallback implemented |
| 44 | Incremental build | Incremental content-keyed SVG render cache; full parsing and integrity audit retained; warm build measurements pending |
| 45 | Actions efficiency | Node 24 cache action, scoped permissions, bounded jobs, reused decision enumeration; workflow timing pending |
| 46 | Regression coverage | Added cache, public allowlist, release budgets and browser regression gates |
| 47 | Real-browser tests | Pinned Playwright Chromium desktop and mobile tests, three decision modes and concurrent tab persistence; first CI run pending |
| 48 | Performance measurement | Cold/warm/check/skip/stress local timings and regression budgets in CI; first measured result pending |
| 49 | Security/public data | Public file allowlist, content hashes, no external runtime requests test, least privilege and pinned CI-only dependency; existing source names retained |
| 50 | Deployment checks/recovery | Build/quality/release/browser gates before Pages upload, scoped deploy job and previous successful release retained on failure |
