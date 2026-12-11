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
| 08 | Redundant requests | Improved (manifest and shared requests); measure later |
| 09 | Memory use | Bounded caches retained; profiling pending |
| 10 | DOM updates | Partially improved; profiling pending |
| 11 | CSS/JS transfer size | Pending |
| 12 | Large dataset stress testing | Pending |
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
| 32 | XG/XGP parsing | Existing XG/XGP rules retained; full source parse and recorded-move replay audit added; corpus review pending |
| 33 | Duplicate position detection | Existing source deduplication retained; repeated kind/XGID audit (historical occurrences retained) |
| 34 | Position classification | Colour-reversal and Take/Pass classification regression added; heuristic classification retained |
| 35 | Cube rules | Existing legality checks plus cube state, Crawford, candidate shape, score/cube orientation audit |
| 36 | Equity/rates/PIP consistency | Cumulative rates, equity differences and candidate PIP verification added; corpus review pending |
| 37 | Board and answer consistency | Content-hash SVG checks and full compact data round-trip verification added |
| 38 | Invalid data detection | Structural errors block publication; ambiguous source data reported separately for review; no silent deletion |
| 39 | PC/mobile interaction | Pending |
| 40 | Accessibility | Pending |
| 41 | Keyboard | Pending |
| 42 | English terminology | Pending |
| 43 | SEO/OGP | Pending |
| 44 | Incremental build | Pending |
| 45 | Actions efficiency | Pending |
| 46 | Regression coverage | Added quality, classification and full-dataset round-trip tests; broader work pending |
| 47 | Real-browser tests | Pending |
| 48 | Performance measurement | Pending |
| 49 | Security/public data | Pending |
| 50 | Deployment checks/recovery | Pending |
