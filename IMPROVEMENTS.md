# POSITION DRILL improvement checklist

Scope: the agreed 50 items; preserve the existing visual design and study data, retire the guide, and avoid adding accounts or paid dependencies. Implementation is incremental and each stage must pass the deployment checks. "Implemented" means code committed, not a measured production result.

| No. | Item | Status |
|---:|---|---|
| 01 | Compact question index | Implemented; production build 1,673,307 bytes (previous index 7,836,923 bytes); deployment succeeded |
| 02 | Shared strings and compact encoding | Implemented; round-trip tests |
| 03 | Analysis chunk sizing | 12-row chunks retained: #391 local CHECK 37 ms; no tuning indicated |
| 04 | IndexedDB dataset cache | #391 real Chromium warm start reused IndexedDB; zero index network requests |
| 05 | Board preload priority | #391 board display 162 ms cold, 70 ms warm, 38 ms skip (local Chromium) |
| 06 | Connection-aware preload | Implemented; unit tests |
| 07 | Analysis preloading | Implemented (one speculative chunk) |
| 08 | Redundant requests | #391 warm index network requests = 0; no external runtime requests |
| 09 | Memory use | Bounded caches; heap diagnostics and 50k stress added; expanded run #392 interrupted by route-handler test race |
| 10 | DOM updates | Avoid redundant count DOM writes; #391 local CHECK 37 ms, SKIP 38 ms; stress filtering test added |
| 11 | CSS/JS transfer size | #391 gzip: JS 27,210 B; CSS 7,324 B; index 501,637 B; within budgets |
| 12 | Large dataset stress testing | #391 50,000-row decoder 54 ms; full filter/sort/record count stress added, first run pending |
| 13 | Preserve answer on identical data refresh | Real-browser simulated manifest update while answer visible added; first run pending |
| 14 | Preserve current selection | Preserve selection and adopt refreshed metadata for identical question; browser test added |
| 15 | Network recovery | Real-browser blocked analysis/retry and offline read tests added; first run pending |
| 16 | Async race prevention | Fixed #392 route-handler race by completing held request before removing intercept; re-test pending |
| 17 | Mixed-version protection | Real-browser manifest/index mismatch test added; first run pending |
| 18 | Corrupt cache recovery | Reload on invalid index/chunk plus real-browser corrupt IndexedDB index test added; first run pending |
| 19 | Study history durability | #391 browser answer and reload persistence passed; quota simulation added |
| 20 | Multi-tab study history | #391 concurrent actual tabs both retained their answers |
| 21 | Storage quota handling | Browser dual-store quota/permission denial simulation added; first run pending |
| 22 | Offline behavior | Browser offline cached index/analysis test added; no guarantee of fresh offline navigation or uncached SVGs |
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
| 39 | PC/mobile interaction | #391 desktop/mobile Chromium interactions and horizontal overflow checks passed; actual devices not tested |
| 40 | Accessibility | Added board text equivalent with dice, cube ownership and score; fixed focus capture before disabling judge button; screen-reader audit not certified |
| 41 | Keyboard | #391 keyboard PIP and Escape verified; selectors and shortcut dispatch unit tested |
| 42 | English terminology | Visible backgammon terminology preserved; concise English metadata, expanded statistic tooltips and error messages |
| 43 | SEO/OGP | Canonical URL, description, Open Graph, Twitter summary metadata and no-JS fallback implemented |
| 44 | Incremental build | #392 warm render cache 34,864 hits, 0 misses; all data and integrity gates passed |
| 45 | Actions efficiency | #392 cache restored successfully; warm data/board build ~27 seconds vs #391 cold ~32 seconds (different runs, not controlled benchmark) |
| 46 | Regression coverage | #392 syntax/unit/data/release gates passed; repaired browser-test routing race |
| 47 | Real-browser tests | #391 Chromium smoke passed; #392 recovery route-handler race repaired; Firefox and WebKit basic smoke added |
| 48 | Performance measurement | #391 local timings recorded; expanded #392 run failed in test harness, no new timing claim |
| 49 | Security/public data | #391 allowlist/hash/size and external request checks passed; public source names retained |
| 50 | Deployment checks/recovery | #392 browser gate prevented deployment; #391 remains published; corrected test and expanded engine coverage pending |
