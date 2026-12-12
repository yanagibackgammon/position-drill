# Position Drill API v1
Public origin: https://yanagibackgammon.github.io. Worker: https://position-drill-sync.nobusukeyanagi-backgammon.workers.dev. Private endpoints require the exact allowed Origin and bearer authentication where specified; CORS alone is not authentication. Responses are no-store; inputs are bounded to 96 KiB; event batches max 32; pages max 256. No raw Google credentials, bearer tokens, email addresses or names in D1 or application logs.

| Method and path | Contract |
|---|---|
| GET /health | Public version and supported features, no DB access |
| GET /health/db | Public read-only schema status, no user data |
| POST /v1/session | Google ID token credential and random signed nonce; verified RS256 issuer/audience/expiry/subject, one-time proof; returns token/userId/expiresAt/generation/authenticatedAt/nonceVerified |
| GET /v1/session | Verify current bearer and account generation |
| DELETE /v1/session | Revoke current session only |
| POST /v1/sync | Bearer; cursor, anchor, generation, events; returns accepted IDs, contiguous events, cursor, previousAnchor and hasMore |
| DELETE /v1/account | Fresh nonce-verified session (within 300 seconds), erases account history and sessions atomically |

A signed nonce is compared with the initiating browser's nonce and its proof hash is consumed in the same transaction as session creation. Legacy nonce-less credentials are accepted once per credential hash for mixed-version compatibility and cannot authorize deletion. After real OAuth acceptance tests the owner may enable REQUIRE_NONCE=true to require a reload of old clients. App session tokens are random 256-bit values, hashed in storage, expire after 30 days, and are retained in browser sessionStorage only. Session replacement revokes the previous token best effort.

D1 migrations:
- 0001: sessions and immutable study_events (user_id + seq primary key; unique user_id + event_id; conflict trigger).
- 0002: account_generations (legacy for existing users; UUID for new accounts). Deletion removes generation and sessions; subsequent sign-in receives a new one.
- 0003: authentication timestamp, nonce flag, credential_uses (proof hash and short expiry), expiry indexes. Scheduled cleanup is bounded.

Events: answer (positionKey, day, one correct or wrong); legacy-progress (absolute baseline per stable key, empty day); legacy-daily (absolute baseline per study day, empty positionKey). UUID event IDs are immutable. Repeated payloads are idempotent; conflicting IDs roll back. Baselines combine by component-wise maximum, confirmed answer increments are added. Account views derive from D1 history plus local pending events; cursor advances and outbox removal are atomic in IndexedDB. A supplied anchor must match the event at the request cursor; impossible or divergent cursor produces 409 without accepting writes. Legacy clients without anchors are permitted when their cursor exists.

401 requires sign-in; 409 generation change requires reauthentication, cursor_diverged pauses sync and preserves local history; 428 requires fresh erasure auth; 426 requires reload if nonce mandatory; 429 provides Retry-After; 503 is transient/maintenance. Invalid JSON, shapes, dates, key types, overlong payloads are rejected. All queries are parameterized, account scoped. Sync validates the session inside the write transaction to prevent a concurrent erase or sign-out from resurrecting records. Rate limits are approximate per Cloudflare location. This is not a competitive ranking service; users submit their own counts.
