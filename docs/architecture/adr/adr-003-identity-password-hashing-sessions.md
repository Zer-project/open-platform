# ADR-003: Identity: password hashing, sessions and request-forgery defence

- Status: Accepted
- Date: 2027-01-01
- Accepted: 2027-01-02
- Gate: must be Accepted before M2 (Backend Infrastructure) fixes CORS, security headers, log redaction and the OpenAPI security scheme, and before M4 (Identity and Authentication) implements any authentication code
- Evidence: [probe-003-password-hashing.mjs](evidence/probe-003-password-hashing.mjs), recorded in [node-26.15.1-probe-003.out.txt](evidence/results/node-26.15.1-probe-003.out.txt) (`PWD-01` to `PWD-08`)

Decision lines are tagged `[OWNER]` (decided by the Project Owner in the FE-002b scope decisions of 2027-01-01) or `[PROPOSED-DETAIL]` (proposed here; binding only once this ADR is Accepted). Table and column names are illustrative; the schema is written in M3 and M4. This ADR depends on [ADR-001](adr-001-tenancy-database-roles-rls.md), [ADR-007](adr-007-active-organization-api-contract.md) and [ADR-002](adr-002-module-boundaries.md).

## Context

v0.1.0 needs registration, login, logout and a session so that later milestones can tell who is calling. The official stack names OIDC and OAuth 2.0; the MVP roadmap (M4) asks instead for local accounts with Argon2id, an opaque session, a cookie, CSRF protection and rate limiting, with an identity-provider interface that is ready for OIDC "without a fake implementation". The Project Owner confirmed that deviation in the FE-002b decisions.

What already exists and constrains this ADR:

- [ADR-001](adr-001-tenancy-database-roles-rls.md): users and sessions are **global** tables (no Row-Level Security), so authentication happens before any tenant context exists. `audit_logs` is append-only for `op_app`.
- [ADR-007](adr-007-active-organization-api-contract.md): the session identifies a **user**, never an organization; a session-derived default organization was rejected. Item 7 states that the `X-Organization-Id` header is not a CSRF defence and that CSRF handling belongs to this ADR.
- [ADR-002](adr-002-module-boundaries.md): `identity` is a module that knows no organizations and depends only on `audit`, `shared-database` and `shared-errors`. Cookies, CSRF and rate limiting are transport concerns of `api-gateway`.
- The platform error codes already include `UNAUTHENTICATED`, `FORBIDDEN`, `CONFLICT` and `RATE_LIMITED` (`packages/shared/errors`).

Password hashing runtime facts (evidence in [evidence](evidence/README.md)):

- **CONFIRMED** on the pinned runtime, Node.js v26.15.1: `crypto.argon2` and `crypto.argon2Sync` exist (`PWD-01`), one call with m=19456 KiB, t=2, p=1 returns a 32-byte tag (`PWD-02`), and the RFC 9106 section 5.3 Argon2id test vector is reproduced by both the async and the sync call (`PWD-06`).
- **STRONGLY SUPPORTED, not CONFIRMED**: stability. The Node.js API documentation, read through a page-fetch tool that summarises the page (not read in a browser), shows for `argon2` and `argon2Sync` only "Added in: v24.7.0", with no function-level stability marker and no history entry; the parent module `node:crypto` is marked "Stability: 2 - Stable". The page read was for **v26.14.0**, not v26.15.1: the documentation of the pinned version was not reachable from the implementation sandbox. The observation is recorded in the results file as `OBSERVATION STABILITY`, retrieved 2027-01-01.
- Measured once, not a baseline: one async call took about 28 ms in the sandbox; a sync call blocked the event loop for about its whole duration (`PWD-08`: max timer gap 29.4 ms for a 29.2 ms call), while four concurrent async calls left timers running (max gap 8.2 ms over a 57.6 ms window, 48 ticks).

## Problem

Decide how v0.1.0 stores passwords, carries a session, defends the cookie-based API against request forgery, behaves on login and registration, and what it honestly does not do, so that M2 can fix the HTTP contracts (CORS, headers, logging, OpenAPI) and M4 can implement identity without reopening these choices.

## Options

Password hashing implementation:

- **H1. Built-in `node:crypto` `argon2` (async), behind a `PasswordHasher` port.** No native addon, no install script, no new dependency. We own the PHC encoding and the rehash logic. Chosen, subject to the stability rule in item 5.
- **H2. npm `argon2` (native addon).** Mature API with encoding and rehash helpers; adds a native build or prebuilt-binary supply-chain surface. Registry metadata only was looked at (version 0.45.3, MIT, modified 2026-12-12); **not reviewed** in depth. Fallback if H1 is not allowed by the stability rule.
- **H3. `@node-rs/argon2`.** Similar trade-off (prebuilt binaries). Registry metadata only (2.2.2, MIT, modified 2026-10-06); not reviewed.
- **H4. scrypt (built-in).** Stable and dependency-free, but the official stack and the roadmap name Argon2id. Rejected.
- **H5. bcrypt.** Not memory-hard and truncates input at 72 bytes. Rejected.

Session model:

- **S1. Opaque random token, server-side session row.** Revocable at once, simple, fits a global table. Chosen.
- **S2. Signed stateless token (JWT) in a cookie.** Cannot be revoked before expiry without a server-side list, so it gives up what S1 gives for free. Rejected.
- **S3. Encrypted cookie session (framework plugin).** Same revocation problem plus key management. Rejected.

Request-forgery defence:

- **C1. `SameSite=Strict` cookie plus exact `Origin` verification, no token.** Chosen with the rationale and revisit triggers in item 13.
- **C2. Synchronizer token.** Stronger against some same-site attacks; needs token issue, storage and a client that sends it. Kept as the documented alternative if a revisit trigger fires.
- **C3. Double-submit cookie.** Weaker than C2 when a sibling subdomain can set cookies. Rejected.

Other choices: `SameSite=Lax` instead of `Strict` (considered in item 13); API tokens for CLI and scripts (deferred, item 2); allow-listed CORS instead of same-origin only (item 13).

## Decision

1. `[OWNER]` v0.1.0 authenticates users with **local email and password** (Argon2id) behind an identity-provider port, so that OIDC can be added later. The official stack's OIDC and OAuth 2.0 requirement is **deferred** for v0.1.0; this is a recorded deviation (KL-OIDC). No placeholder or fake OIDC implementation is written.
2. `[OWNER]` The **session cookie is the only credential** in v0.1.0. There are no API tokens, personal access tokens or bearer authentication. Access from a CLI or script needs its own ADR (KL-TOKENS).
3. `[OWNER]` **Password hashing uses the asynchronous API only** (`crypto.argon2` async, or npm `argon2` async if item 5 falls back). `crypto.argon2Sync`, or any synchronous hash or verify call, **must not** be used in server runtime code (`apps/api` and `packages/core/*`): it blocks the Node.js event loop for the whole call (about 29 ms in the recorded `PWD-08` run) and is a denial-of-service vector under concurrent logins. A synchronous call is acceptable only in offline scripts, including the probe. Enforcement is **NOT-YET-ENFORCED** until M4 adds a lint restriction on `argon2Sync` in server code with a fixture proving it fires (`NT-NO-SYNC-HASH`).
4. `[PROPOSED-DETAIL]` Algorithm and parameters: Argon2id, memory 19456 KiB (19 MiB), passes 2, parallelism 1, 32-byte tag, 16-byte random salt from the CSPRNG. This meets the M4 minimum of the roadmap (19 MiB, 2 passes, parallelism 1). Raising the parameters later is a configuration change plus rehash on login (item 6), not a migration.
5. `[PROPOSED-DETAIL]` Implementation: the built-in `node:crypto` `argon2` (async) behind a `PasswordHasher` port owned by `identity`. The rule (Owner decision) is that only a **Stable** (2) API may be used; an API with stability 0 or 1.x counts as Experimental and is not allowed. Why the built-in, beyond the rule: (a) per the documentation read, it is effectively Stable; (b) it adds no native addon, install script or dependency to the supply chain; (c) it reproduces the RFC 9106 test vector on the pinned runtime (`PWD-06`); (d) the stored format is standard PHC (item 6), so replacing the implementation later is a swap behind the port plus rehash on login, not a data migration. Costs and risks: we write and maintain the PHC encoder and decoder (a reference version is tested in the probe, `PWD-04`, `PWD-05`, `PWD-07`; production code is rewritten in M4); the function has no per-function stability marker, so "effectively Stable" is an interpretation of the parent module's marker, read from the v26.14.0 page; interoperability with the npm implementation is **not verified**. **If the function is found to be Experimental, or if the Owner reads the documentation differently, the npm `argon2` implementation is used instead**, and this item is amended by a superseding ADR.
6. `[PROPOSED-DETAIL]` Stored format: a PHC string, `$argon2id$v=19$m=<KiB>,t=<passes>,p=<parallelism>$<salt>$<hash>`, base64 without padding, in one text column of `users`. The parameters travel with the hash. After a **successful** verification, if the stored parameters differ from the current target, the password is rehashed with the submitted password and the row updated with a compare-and-set on the old hash value, so a concurrent login or password change is never overwritten (M4, `NT-REHASH-CAS`). The decoder is strict: exact pattern, `v=19` only, no leading zeros, canonical base64, and bounds on every field (memory at most 262144 KiB, passes at most 10, parallelism at most 4, salt 8 to 64 bytes, tag 16 to 64 bytes, total length at most 512). Anything else is a failed verification, never an exception and never an allocation sized by stored data (`PWD-05`, `NT-MALFORMED-HASH`). Tag comparison uses `timingSafeEqual`. No pepper or secret is used in v0.1.0.
7. `[PROPOSED-DETAIL]` Password policy: 12 to 128 characters, normalised with Unicode NFKC before hashing, no composition rules, no password hints. Screening against breached-password lists is **not** done (KL-BREACHED). The upper bound keeps hashing work bounded.
8. `[PROPOSED-DETAIL]` Hashing concurrency: `identity` admits a bounded number of concurrent hash operations, with a bounded wait queue; beyond it the request fails fast with `RATE_LIMITED`. Hashing runs on the libuv thread pool, whose default size (4) is shared with file-system and DNS work; that sharing is **not probed**. The concurrency limit, queue size and any `UV_THREADPOOL_SIZE` change are set in M4 from a measurement. **Not measured here.**
9. `[PROPOSED-DETAIL]` Login behaviour: unknown email, wrong password and an unreadable stored hash all return `401 UNAUTHENTICATED` with the same body. For an unknown email the server still performs a dummy asynchronous verification against a fixed valid hash, so that the response time does not reveal whether the account exists. Timing equality is **NOT VERIFIED**; M4 measures it (`NT-ENUM-LOGIN`).
10. `[OWNER]` **Registration with an existing email returns an accurate `409 CONFLICT`.** Email enumeration through registration is accepted as a known limitation (KL-ENUM), reduced by rate limiting and pattern logging (items 14 and 16), and revisited when email verification arrives (K-08). The roadmap criterion that failure messages must not reveal whether an email exists is therefore applied to **login and logout**, not to registration.
11. `[PROPOSED-DETAIL]` Email: validated as a syntactically valid address of at most 254 characters, trimmed and lowercased, and stored in that normalised form under a unique index, so uniqueness ignores case without a PostgreSQL extension ([ADR-001](adr-001-tenancy-database-roles-rls.md) item 11). No deliverability check.
12. `[PROPOSED-DETAIL]` Sessions: an opaque 256-bit random token from the CSPRNG, carried as base64url in the cookie. The database stores only the **SHA-256 hash** of the token in the global `user_sessions` table (unique index on the hash; foreign key to `users` with `ON DELETE CASCADE`; columns for creation, last seen, absolute expiry and revocation), so a read of the table does not yield usable sessions; a fast hash is sufficient because the token is 256 random bits. Defaults, to be confirmed in M4: idle timeout 8 hours, absolute lifetime 7 days, `last_seen_at` updated at most once per minute. Login always creates a new session. Logout revokes the row and clears the cookie. Registration signs the user in (this changes when email verification is added). Session lookup runs without tenant context.
13. `[PROPOSED-DETAIL]` Cookie, request forgery and CORS, as recorded in the `cookie-and-csrf` block below:
    - **Cookie:** `HttpOnly`, `Secure` always, `SameSite=Strict`, `Path=/`, no `Domain`, name prefixed `__Host-`. There is no configuration switch that disables `Secure`.
    - **Why Strict rather than Lax:** the single-page app and the API are served from the same site, and fetches made by the page are same-site, so Strict works. The cost is that the cookie is not sent on a top-level navigation arriving from another site (for example a link in an email), so the first page load after such a link appears logged out until the app makes its next request. A later OIDC flow may need a separate short-lived Lax cookie for its callback.
    - **Request forgery, `origin-check`, no token in v0.1.0:** on every unsafe method (`POST`, `PUT`, `PATCH`, `DELETE`), including login and registration (which also covers login CSRF), the server requires an `Origin` header that equals exactly one entry of the configured allow-list; a missing `Origin` is rejected; when `Sec-Fetch-Site` is present it must be `same-origin`; a request body must be `application/json`; no route changes state on `GET`, `HEAD` or `OPTIONS`. A failure returns `403 FORBIDDEN`, and the body does not say which check failed.
    - **Why no token:** `SameSite=Strict` is the primary control and the origin checks are a second, independent layer; both rely on browser behaviour that is documented but **NOT VERIFIED here**. Revisit, and move to a synchronizer token, if any of these becomes true: user-controlled content or a sibling subdomain is served from the same site, a non-browser client must use cookies, or a supported browser is found to omit `Origin` on same-origin unsafe requests.
    - **CORS:** none. No CORS headers are emitted in v0.1.0; the production deployment serves the app and the API from one origin, and development uses a **Vite proxy** (choice (a) of the Owner's CORS question, confirmed 2027-01-02): the browser talks only to the Vite dev server, which forwards API paths to the API server, so every request is same-origin from the browser's point of view and the cookie and `Sec-Fetch-Site` checks behave as in production. The exact `Origin` allow-list of the request-forgery check contains the Vite dev origin (for example `http://localhost:5173`) in the development configuration and the public origin in production; the proxy forwards the browser's `Origin` unchanged, and that forwarding is **NOT VERIFIED** until M2. No allow-listed CORS is used in development. This does not contradict [ADR-007](adr-007-active-organization-api-contract.md) item 7: that item says which header any CORS configuration must allow (`X-Organization-Id`); it does not require CORS to exist. Enabling cross-origin access later is a contract change that needs its own ADR and must re-evaluate this item.
14. `[PROPOSED-DETAIL]` Rate limiting is an **M4 acceptance item** (no generic rate-limit plugin in M2). M4 defines an interface and a single-instance, in-memory implementation in `apps/api` (a transport concern): limits on login, keyed by normalised email and by client IP, and on registration, keyed by client IP; bounded memory (maximum number of keys, entries expire, oldest evicted); a limited request gets `429 RATE_LIMITED` with `Retry-After`; throttling rather than hard account lockout, so an attacker cannot lock a victim out. The client IP comes from the forwarded header only when the proxy setting names the trusted hops; the default is the socket address. Limits are per process and reset on restart (KL-RATELIMIT). Infrastructure-level limiting (reverse proxy or gateway) is a later hardening milestone. The proxy handling is **NOT VERIFIED** until M4.
15. `[OWNER]` Registration can be switched off with the configuration flag **`REGISTRATION_ENABLED`**, default `true`. It is a flag, not a platform-operator role (operator role and operator scripts remain deferred, [ADR-002](adr-002-module-boundaries.md) item 9). When `false`, `POST` to the registration route returns `403` with the domain code `IDENTITY_REGISTRATION_DISABLED`. Because v0.1.0 has no invitation flow and no operator, switching registration off stops all new onboarding; creating the first user on such an instance needs a database operation by the operator. Managed cloud deployments are expected to default to closed registration later; that is a direction note, not something v0.1.0 implements (KL-REGISTRATION).
16. `[PROPOSED-DETAIL]` Authentication events and logs: registration, login success, login failure, logout, registration rejected by the flag, and rate-limit hits are recorded. Operational pattern logs carry only the time, request id, event, outcome code, client IP, a length-capped user agent and the user id when known; they never carry a password, a token, a cookie or `Set-Cookie` value, a stored hash, or the email address. The request logger redacts `Cookie`, `Set-Cookie` and `Authorization` from M2 on (`NT-LOG-REDACTION`). Authentication events are written as audit rows with `scope = 'platform'` and no organization, **once ADR-008 is Accepted**; see [Resolution direction](#resolution-direction-audit-of-authentication-events).
17. `[PROPOSED-DETAIL]` Effect on the M2 contracts: no CORS headers; `Cache-Control: no-store` on authentication responses; HSTS when the deployment is behind TLS; a small request-body limit on authentication routes (value set in M2); an OpenAPI `cookieAuth` security scheme (an API key carried in a cookie); authentication routes declare tenant source `none` and `/me` declares `none` ([ADR-007](adr-007-active-organization-api-contract.md)); status mapping: no or invalid session gives 401, a failed origin check gives 403, a valid session without membership gives the 404 defined by ADR-007.

### Password storage

The parameters of the recorded probe, the implementation choice and the stored format. The example is a hash of the test phrase `correct horse battery staple`, produced by the probe (not a credential).

```password-storage
algorithm: argon2id
memory_kib: 19456
passes: 2
parallelism: 1
tag_length: 32
salt_bytes: 16
encoding: phc
implementation: node-builtin
hashing_api: async
example: $argon2id$v=19$m=19456,t=2,p=1$5O+wlT8v7c9xLwZjjlhsvQ$b37Ih7UvfooWcAiXGlQWLEvhDDPn7v4dUtIQAUrw1tM
```

### Cookie and request-forgery defence

```cookie-and-csrf
cookie_name: __Host-op_session
same_site: Strict
secure: true
http_only: true
csrf: origin-check
csrf_rationale: SameSite=Strict is the primary control and exact Origin plus Sec-Fetch-Site checks on every unsafe method are an independent second layer; revisit if sibling-subdomain or user-controlled same-site content, non-browser cookie clients, or a browser omitting Origin on same-origin unsafe requests appears.
cors: same-origin-only
```

Local testing (`curl` or a REST client): unsafe requests must send the allowed `Origin` header, for example `-H 'Origin: http://localhost:5173'`, plus a JSON content type. A session cookie copied from the browser developer tools is a **credential**: treat it like a password, do not paste it into issues or logs, and revoke it by logging out. Whether the `Secure` cookie works over plain `http://localhost` in every browser is **NOT VERIFIED**; if a browser rejects it, the documented fallback is a local HTTPS development proxy, not disabling `Secure`.

### Resolution direction: audit of authentication events

Authentication events (registration, login, logout, a failed login for an unknown email) happen before, or without, an active organization. The `audit_logs` definition in [ADR-001](adr-001-tenancy-database-roles-rls.md) cannot hold such a row: item 4 makes tenant-owned tables carry `organization_id uuid NOT NULL`, item 8 puts insert and select policies on `organization_id`, and the recorded probe table has `organization_id NOT NULL` with an insert policy `WITH CHECK (organization_id = current_org_id())`. The roadmap requires authentication events to be audited (M4). ADR-001 is Accepted and is **not edited**.

The Project Owner approved the resolution direction on 2027-01-02. It is a direction, not yet a decision record: the decision record is ADR-008.

- **Resolution direction: option (a), a `scope` field with a nullable `organization_id`, governed by ADR-008.**
- `audit_logs.organization_id` becomes nullable and a `scope` field (`'tenant'` or `'platform'`) is added. A `CHECK` constraint enforces `(scope = 'tenant' AND organization_id IS NOT NULL) OR (scope = 'platform' AND organization_id IS NULL)`.
- The select policy stays as it is: a row with a null `organization_id` never matches a tenant query, so platform rows are invisible to tenant code paths.
- ADR-008 will be drafted as FE-002c and must be Accepted **before M3 (Database Foundation)**, because M3 is where `audit_logs` and its policies are first written. Checkpoint CP-4 in [checkpoints](../../roadmap/checkpoints.md) records this.
- Authentication events at M4 write audit rows with `scope = 'platform'` and `organization_id = NULL`.
- M4 authentication audit is **gated by ADR-008 being Accepted**. If ADR-008 is not Accepted when M4 begins, authentication audit is **blocked, not skipped**.

Points ADR-008 has to settle and probe; they are **not decided here**:

- The existing insert policy (`WITH CHECK (organization_id = current_org_id())`) rejects a null `organization_id`, so "the policy stays as it is" holds for visibility (select); how a platform-scope row is allowed to be inserted needs a defined path.
- Negative tests in both directions: tenant code cannot write or read platform rows, and a platform insert cannot carry an organization.
- Append-only grants (`SELECT`, `INSERT` only) stay unchanged.
- Who may read platform-scope rows. There is no operator role in v0.1.0 ([ADR-002](adr-002-module-boundaries.md) item 9), so v0.1.0 has no API reader for them.

### Open questions

1. Session timeouts (8 hours idle, 7 days absolute) and the `last_seen_at` update interval are defaults. Recommendation: accept them for the alpha and review at M4.
2. Password length bounds (12 to 128). Recommendation: keep.

## Known limitations

These are stated so that nobody mistakes v0.1.0 for more than it is.

- **KL-TOKENS:** only a browser session cookie works. There are no API tokens, so a CLI or script cannot authenticate without borrowing a browser cookie, which is a credential (see the local-testing note above). Tokens need their own ADR.
- **KL-OIDC:** no OIDC or OAuth 2.0 login and no external identity provider; the official stack names them. Local accounts only, behind the identity-provider port.
- **KL-ENUM:** registration reveals whether an email address is already registered (`409 CONFLICT`). Mitigated by rate limiting and pattern logging, not removed. Revisited with email verification.
- **KL-MFA:** no multi-factor authentication, no email verification (K-08) and no password reset. A user who forgets the password has no self-service recovery; recovery is an operator database operation.
- **KL-RATELIMIT:** the rate limiter is in-memory and single-instance: its state is lost on restart, not shared between instances, and bounded in size, so a distributed or key-rotating attacker is only slowed. Infrastructure-level limiting comes in a later hardening milestone.
- **KL-REGISTRATION:** registration is **open by default**. Because there is no email verification (K-08), anyone who reaches the instance can create accounts and can test whether an email is registered. **Public-facing deployments should set `REGISTRATION_ENABLED=false`.** The rate limit protecting registration is the in-memory, single-instance one described in KL-RATELIMIT. A future managed cloud is expected to default to closed registration; that is not implemented.
- **KL-BREACHED:** passwords are not checked against breached-password lists.

## Consequences

- One more module-independent choice is fixed before M2: the M2 HTTP layer gets concrete requirements (no CORS, redaction, headers, an OpenAPI security scheme, a small body limit on authentication routes).
- The built-in hash keeps the dependency surface small but makes us the owners of the PHC encoding, the bounds and the rehash logic, which is security-relevant code that needs its own tests (listed below).
- Asynchronous hashing uses the shared thread pool. A burst of logins can delay other pool users; the bounded concurrency in item 8 is the control, and it is **not measured** yet.
- `SameSite=Strict` plus origin checks is a lighter defence than a synchronizer token, and it is only as good as the browser behaviour it relies on. The revisit triggers in item 13 are part of the decision.
- Accepting enumeration on registration and open registration by default are deliberate and listed as limitations; an operator who ignores KL-REGISTRATION on a public instance exposes account creation to anyone.
- Authentication events cannot be audited as the roadmap requires until ADR-008 is Accepted. M4 authentication audit is blocked, not skipped, if ADR-008 is not Accepted when M4 begins. This blocks M3 (which writes `audit_logs`) and M4, not M2.

## Migration considerations

Greenfield: no users, sessions or hashes exist, so nothing is migrated. The PHC format carries its parameters, so raising the cost or changing the implementation needs no data migration, only rehash on next successful login; accounts that never log in keep their old parameters. Replacing sessions with another mechanism, adding API tokens, adding OIDC or enabling CORS each needs its own ADR. Changing the cookie name invalidates all existing sessions (users log in again).

## Verification

What the probe verified, on Node.js v26.15.1, recorded in [node-26.15.1-probe-003.out.txt](evidence/results/node-26.15.1-probe-003.out.txt):

| Claim                                                                               | Probe    |
| ----------------------------------------------------------------------------------- | -------- |
| `crypto.argon2` and `argon2Sync` exist on the pinned runtime                        | `PWD-01` |
| One call with the target parameters returns a 32-byte tag                           | `PWD-02` |
| Same inputs give the same tag; a different password or salt gives a different tag   | `PWD-03` |
| The PHC string has the documented shape; correct and wrong passwords are told apart | `PWD-04` |
| Malformed or out-of-bounds stored hashes are rejected without throwing              | `PWD-05` |
| The RFC 9106 section 5.3 Argon2id test vector matches (async and sync)              | `PWD-06` |
| A hash differing in exactly one parameter verifies and is flagged for rehash        | `PWD-07` |
| A sync call blocks the event loop; concurrent async calls do not                    | `PWD-08` |

Limits of that evidence: the probe is an offline script and tests a reference encoder, not production code; its timing lines are one-off observations, not baselines; the stability observation is manual and comes from the v26.14.0 documentation; the probe ran on one machine and one runtime version. During authoring, mutated copies of the probe (a wrong test vector, each single-parameter rehash comparison removed, the decoder bounds removed, the async run replaced by sync calls) were each detected by the matching assertion; those copies are not kept. One assertion (`PWD-08`) failed on its first run because its tick window counted one tick too many, and one (`PWD-07`) did not detect a removed comparison until it was rewritten to test one parameter at a time; both assertions were corrected, and the recorded output is from the corrected probe.

**NOT VERIFIED:** everything about sessions, cookies, CSRF, CORS, rate limiting, proxy handling, audit and logging (no code exists); browser behaviour of `SameSite=Strict`, `Origin`, `Sec-Fetch-Site` and `__Host-` cookies over `http://localhost`; timing equality of the login paths; hashing throughput and thread-pool contention; interoperability with the npm Argon2 implementations; the stability reading of the function itself.

Negative tests the implementing milestones (M2, M4) must add:

- `NT-LOGIN-WRONG-PASSWORD`: a wrong password returns the uniform `401 UNAUTHENTICATED` and creates no session.
- `NT-SESSION-EXPIRED`: a session past its idle or absolute expiry is rejected.
- `NT-SESSION-REVOKED`: a session used after logout is rejected.
- `NT-CSRF`: an unsafe request with a missing, foreign or malformed `Origin`, a cross-site `Sec-Fetch-Site`, or a non-JSON content type is rejected with `403 FORBIDDEN`, including login and registration.
- `NT-RATE-LIMIT`: repeated login and registration attempts are limited with `429 RATE_LIMITED`, and the limiter's memory stays bounded.
- `NT-ENUM-LOGIN`: unknown email and wrong password give identical status and body, and their response times are measured and compared.
- `NT-COOKIE-ATTRS`: the session cookie is `HttpOnly`, `Secure`, `SameSite=Strict` with the `__Host-` prefix, and no configuration removes `Secure`.
- `NT-LOG-REDACTION`: request logs never contain passwords, tokens, `Cookie`, `Set-Cookie`, stored hashes or email addresses.
- `NT-MALFORMED-HASH`: malformed and out-of-bounds stored hashes fail verification without an exception or an oversized allocation.
- `NT-NO-SYNC-HASH`: a synchronous hash call in server code fails lint (fixture proves the rule fires).
- `NT-REHASH-CAS`: rehash on login does not overwrite a concurrent change of the stored hash.
- `NT-REGISTRATION-DISABLED`: with `REGISTRATION_ENABLED=false`, registration returns `403` with `IDENTITY_REGISTRATION_DISABLED` and creates no user.
