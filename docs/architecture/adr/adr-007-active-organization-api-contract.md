# ADR-007: Active organization and tenant source in the API contract

- Status: Accepted
- Date: 2026-12-31
- Accepted: 2026-12-31
- Gate: must be Accepted before M5 (first organization-scoped route)
- Evidence: none for the contract itself; the database side is covered by [ADR-001](adr-001-tenancy-database-roles-rls.md) (`LIM-01` shows why server-side verification is required)

Decision lines are tagged `[OWNER]` (decided by the Project Owner on 2026-12-30 or in the FE-002 scope decisions) or `[PROPOSED-DETAIL]` (proposed here; binding only once this ADR is Accepted).

## Context

A user may belong to several organizations, but the blueprint's `GET /projects` and `POST /projects` do not say which organization they act on (audit finding C-03); the OpenAPI example for `GET /projects` also declares no security. An implementation would either guess the organization or trust a client-supplied identifier.

The Project Owner decided that multi-organization users select the active organization with an `X-Organization-Id` header, and that operations convenient for a CLI are addressed by path. The FE-002 decisions refined this into the rule "a single tenant source per route".

## Problem

Define where each route obtains its organization, what the server verifies, and how that verified value reaches the database, so that no route trusts an unverified tenant identifier and no route has two competing sources.

## Options

- **S1. Single declared source per route (`path`, `header`, or `none`).** No conflict rules, an exhaustive test is possible. Chosen `[OWNER]`.
- **S2. Accept both header and path on every route, with a conflict rule.** Doubles the authorization test surface and opens "header and path disagree" cases. Rejected.
- **S3. Header only.** Awkward for CLI, caches, and logs. Rejected.
- **S4. Path only.** Forces the web client to rebuild every URL on organization switch. Rejected by the Owner in favour of S1.
- **S5. Default organization from a token claim or server-side session.** Stale after membership revocation or token lifetime, ambiguous for multi-organization users. Rejected.

## Decision

1. `[OWNER]` Every route declares exactly one tenant source:
   - **resource-scoped routes** (e.g. `/api/v1/organizations/{organizationId}/projects`): the **path** is the source;
   - **context-scoped routes** (e.g. a project list for the current organization): the **`X-Organization-Id` header** is the source;
   - `[PROPOSED-DETAIL]` **routes with no organization** declare `none`: health, authentication, the catalog, and `/me` (see item 8).
2. `[OWNER]` **A route that does not declare its tenant source fails a test.** `[PROPOSED-DETAIL]` Mechanism: each OpenAPI operation carries `x-tenant-source: path | header | none`, each Fastify route registers the same value in its route config, and a test enumerates the registered routes and the OpenAPI document and fails on any route that lacks a declaration, or whose two declarations differ, or whose declared source does not match its path (a `{organizationId}` path parameter requires `path`; `header` requires the header parameter component).
3. `[PROPOSED-DETAIL]` On a `path` route the header is never read; a client-sent `X-Organization-Id` is ignored. On a `header` route the path is never consulted for an organization. There is no precedence rule because there is never a second source.
4. `[PROPOSED-DETAIL]` On every request to a `path` or `header` route the server verifies that the authenticated user has an active membership in the named organization, with no cross-request caching in v0.1.0, so revocation applies to the next request. The result is a `VerifiedTenant` value that only the resolver can produce.
5. `[PROPOSED-DETAIL]` The database context ([ADR-001](adr-001-tenancy-database-roles-rls.md) item 6) is derived only from the `VerifiedTenant`, never from the raw header or path value.
6. `[PROPOSED-DETAIL]` Error behaviour, using the existing error codes:

   | Situation                                                 | Status | Code                                 |
   | --------------------------------------------------------- | ------ | ------------------------------------ |
   | Not authenticated                                         | 401    | `UNAUTHENTICATED`                    |
   | `header` route without the header, or malformed UUID      | 400    | `VALIDATION_FAILED`                  |
   | Well-formed id, organization missing or user not a member | 404    | `NOT_FOUND` (identical body in both) |
   | Member, but role lacks the permission                     | 403    | `FORBIDDEN`                          |

   Returning the same 404 for "does not exist" and "not a member" avoids leaking which organizations exist.

7. `[PROPOSED-DETAIL]` Caching and observability: responses of `path` and `header` routes carry `Cache-Control: private`; `header` routes also carry `Vary: X-Organization-Id`. Logs, traces and audit records use the **verified** organization id only. CORS must allow `X-Organization-Id` (a custom header triggers a preflight). The header is not a CSRF defence; CSRF handling belongs to ADR-003 (identity) and depends on how sessions are carried.
8. `[PROPOSED-DETAIL]` **Deviation from the Owner's example, flagged for explicit decision:** the Owner's message listed `/me` as a context-scoped (header) route. This ADR classifies `/me` as `none`. `/me` returns the user's memberships, which is what the client needs to pick a valid header value; requiring the header there is circular. Organization-specific subresources of `/me` (for example the user's permissions in the active organization) are `header` routes. Merging this PR with that wording accepts the deviation; if the Owner prefers `/me` as `header`, the item is changed before merge.
9. `[PROPOSED-DETAIL]` Dual exposure: a tenant-owned resource collection may be reachable both by path and by header only as two separately declared routes that share one handler definition and the same test matrix. **Default for v0.1.0: path form only.** Header-form aliases (for example a dashboard's project list) are added in M7 or M13 only where the UI needs them. Open question 1 asks the Owner whether to plan any for v0.1.0.
10. `[PROPOSED-DETAIL]` Organizations are addressed by UUID in v0.1.0 (no slugs in paths). There is no server-side "current organization" state and no switch endpoint: the client switches by sending a different header value or following a different path.
11. `[PROPOSED-DETAIL]` OpenAPI: a reusable `OrganizationId` header parameter component and a path parameter schema; every operation has `x-tenant-source` and a `security` requirement (the blueprint's unauthenticated `GET /projects` example is not carried over).

### Open question (for the Owner)

1. Does the Owner want header-form aliases for any resource in v0.1.0, or path form only until the dashboard (M13) shows a need? Recommendation: path form only until M13.

## Consequences

Positive:

- Every route's tenant handling is explicit, reviewable, and test-enforced; a new route cannot ship without declaring it.
- No ambiguity between header and path; one membership check feeds both authorization and the RLS context.

Negative and risks:

- A membership lookup per request. Cost **not measured**; no caching is allowed in v0.1.0 so that revocation is immediate. Measure before adding a cache.
- Declaring the source on every route adds friction by design.
- Two forms for one resource (item 9) double its tests if aliases are added.
- The 404-for-non-member rule makes some client errors harder to diagnose.

## Migration considerations

Greenfield: no routes exist yet. Adding a new tenant source value later is a contract change and needs a new ADR. The blueprint's OpenAPI examples for `/projects` must be rewritten to this contract before M2 publishes any OpenAPI file.

## Verification

- Verified: only the database-side fact that RLS alone does not check membership (`LIM-01`, [ADR-001](adr-001-tenancy-database-roles-rls.md)).
- **Planned, not implemented and NOT VERIFIED:** the route-declaration test, the resolver, the error table, and the caching headers. They land in M2 (declaration test and OpenAPI skeleton) and M5/M6 (resolver, membership, isolation tests).

Negative tests the implementing milestones must add:

- A route registered without `x-tenant-source`, or with a disagreeing declaration, fails the declaration test.
- A `path` route ignores a conflicting `X-Organization-Id`, and a `header` route ignores a conflicting path value.
- A non-member and a non-existent organization receive byte-identical 404 responses.
- A revoked membership is rejected on the very next request.
- A request with a forged organization id never sets a database context for it (checked at the database, not only in the response).
- A malformed or missing header on a `header` route returns 400.
- `Vary` and `Cache-Control` are present on organization-scoped responses.
