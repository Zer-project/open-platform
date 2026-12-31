# ADR-001: Tenancy, database roles and Row-Level Security

- Status: Accepted
- Date: 2026-12-31
- Accepted: 2026-12-31
- Gate: must be Accepted before M2 (Backend Infrastructure) writes any database service or role, and before any M3 migration
- Evidence: [probe-001](evidence/probe-001-tenancy-rls.sql), recorded in [results](evidence/results/pg-17.12-probe-001.out.txt)

Decision lines are tagged `[OWNER]` (decided by the Project Owner on 2026-12-30 or in the FE-002 scope decisions) or `[PROPOSED-DETAIL]` (proposed here; binding only once this ADR is Accepted).

## Context

The blueprint requires tenant isolation and PostgreSQL Row-Level Security (RLS) as an additional protection layer. Its Docker Compose template connects the application as `POSTGRES_USER: platform`. The official PostgreSQL image creates that user as a **superuser**, and superusers bypass RLS entirely (audit finding C-01). Table owners also bypass RLS unless the table is `FORCE`d.

Probe results on PostgreSQL 17.12 confirm the three bypass paths: a superuser reads every tenant without any context (`C01-01`), a role with `BYPASSRLS` does the same (`C01-02`), and a table owner reads everything on a non-FORCEd table (`C01-03`) but not on a FORCEd one (`C01-04`).

## Problem

Decide, before any database code exists:

1. Which database roles exist, and what each may do.
2. How the active tenant reaches PostgreSQL, safely, through a connection pool.
3. What RLS policies look like, including tables that are not tenant-owned.
4. What the application and CI check so that a misconfiguration fails loudly.
5. Which PostgreSQL major version is the baseline.

## Options

### Database roles

- **R1. One role that owns the schema and serves requests (the blueprint's Compose).** RLS is inert for a superuser; for a non-superuser owner it can be switched off with `ALTER TABLE ... DISABLE ROW LEVEL SECURITY`. Rejected.
- **R2. Owner role with `FORCE ROW LEVEL SECURITY`, same role at runtime.** Policies apply, but an application compromise can still drop FORCE or disable RLS because the runtime role owns the tables. Rejected.
- **R3. Separate `op_migrator` (owner) and `op_app` (runtime, non-owner, no bypass).** The runtime role cannot alter policies (`ROLE-04`), cannot run DDL (`ROLE-03`), and cannot switch to the owner (`ROLE-05`). Chosen.
- **R4. R3 plus further roles (read-only reporting, platform operator, workers).** Not needed for v0.1.0. Any additional role needs its own decision and tests.

### Tenant context transport

- **C1. Transaction-local setting, `set_config('app.org_id', $1, true)`, at the start of every request transaction.** The value is discarded with the transaction (`GUC-07`). Chosen.
- **C2. Session-level `SET`.** The value survives into the next transaction on a pooled connection (`GUC-05`). Rejected.
- **C3. One database role per tenant.** Role and connection explosion, no benefit over C1 for the MVP. Rejected.
- **C4. Schema or database per tenant.** Stronger isolation, much higher migration and operational cost. Not needed for the MVP; remains an option for a future isolation tier.

### Policy expression

- **P1. `organization_id = current_setting('app.org_id', true)::uuid`.** After the first transaction-local set on a connection the setting reads back as `''`, not `NULL` (`GUC-02`), and the cast raises `22P02` (`GUC-03`). Rejected.
- **P2. `NULLIF(current_setting('app.org_id', true), '')::uuid`.** Unset or empty context returns zero rows without raising (`GUC-04`, `RLS-01`). Chosen.

### PostgreSQL version

- **V1. PostgreSQL 17.** Matches the blueprint and the pinned Compose image; every feature this ADR relies on (RLS, FORCE RLS, per-command policies, `gen_random_uuid()`) is present. Chosen `[OWNER]`.
- **V2. PostgreSQL 18.** The audit listed 18 only as "newest version"; there is no feature or RLS fix this design depends on, and the 18 image changes the data-volume layout (`/var/lib/postgresql`). A future option. **A major-version bump is its own ADR, not part of this one.**

## Decision

1. `[OWNER]` The application's runtime database user is never a superuser and never has `BYPASSRLS`.
2. `[OWNER]` PostgreSQL 17 is the baseline for the MVP, for local development, and for the CI service container. Moving to another major version requires a separate ADR.
3. `[PROPOSED-DETAIL]` Two login roles:
   - `op_migrator` owns every schema object and is the only role used to run migrations. The runtime process never receives its credentials.
   - `op_app` is the runtime role: `NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION`, a member of **no** role, owns **no** object, has no `CREATE` on any schema, and holds explicit per-table `GRANT`s only.
4. `[PROPOSED-DETAIL]` Table classes:
   - **Global** (no RLS): identity tables such as users and sessions, and the plugin catalog ([ADR-004](adr-004-plugin-catalog-installation.md)).
   - **Tenant root**: `organizations`, RLS on `id`.
   - **Tenant-owned**: every other table carries `organization_id uuid NOT NULL`.
5. `[PROPOSED-DETAIL]` Every tenant-owned table and the tenant root has `ENABLE` **and** `FORCE ROW LEVEL SECURITY` and at least one policy. Policies state both `USING` and `WITH CHECK` explicitly and use the NULLIF-guarded accessor (P2).
6. `[PROPOSED-DETAIL]` Tenant context:
   - Settings are `app.org_id` (active organization) and `app.user_id` (acting user, for user-scoped reads such as `/me`).
   - They are set only with `set_config(..., true)` inside the request's transaction, by one transaction wrapper. Session-level settings are forbidden.
   - Values come only from the verified result of [ADR-007](adr-007-active-organization-api-contract.md), never from raw client input.
   - The repository layer should obtain its database handle only from that wrapper, so that code cannot issue tenant queries outside a context. The type-level design is left to M2/M3.
7. `[PROPOSED-DETAIL]` `memberships`: SELECT is allowed for rows of the active organization **or** rows of the acting user (so `/me` can list the user's organizations); INSERT, UPDATE and DELETE are limited to the active organization. `organizations`: SELECT when the id is active or the acting user is a member; INSERT only while the active organization equals the new id, so the application generates the id, sets it as the context, and inserts the organization and its first membership in one transaction. Policies on one table must not reference a table whose policy references it back (`REC-01` shows PostgreSQL rejects the cycle).
8. `[PROPOSED-DETAIL]` `audit_logs` is append-only for `op_app`: `GRANT SELECT, INSERT` only, with INSERT and SELECT policies on `organization_id`. `organization_id` has no foreign key so history survives organization deletion and no cascade can remove it. `UPDATE`, `DELETE` and `TRUNCATE` are denied (`AUD-03` to `AUD-05`).
9. `[PROPOSED-DETAIL]` Startup check: the API process queries its own role at boot and **refuses to start** if the role has any of `rolsuper`, `rolbypassrls`, `rolcreaterole`, `rolcreatedb`, `rolreplication`, any role membership, or owns any object. The query is `probe.role_violations()` in the probe file (`ROLE-01`, `START-01` to `START-05`). Role membership is forbidden outright because a member of the owner role can `SET ROLE`, drop FORCE, and read all tenants (`START-02`).
10. `[PROPOSED-DETAIL]` CI invariant (M3 integration test against real PostgreSQL 17): every table with an `organization_id` column has RLS enabled, FORCEd, and at least one policy (`probe.tenant_table_violations()`, `INV-01`, `INV-02`), with `organizations` checked through an explicit allowlist because it has no such column. Policy completeness per command is covered by the tenant-isolation tests below, not by this query.
11. `[PROPOSED-DETAIL]` No PostgreSQL extension is required. `gen_random_uuid()` is built in (audit L-04); password hashing (Argon2id) happens in the application.
12. `[PROPOSED-DETAIL]` Stated limitation: RLS isolates by the **context organization**, not by membership. If the application sets a context for a user who is not a member, the database allows it (`LIM-01`). Membership verification on every request is the application's job ([ADR-007](adr-007-active-organization-api-contract.md)); RLS is the second layer, not a replacement.

## Consequences

Positive:

- RLS is active for the runtime role by construction, and a misconfigured role fails startup instead of silently disabling the second layer.
- A leaked or forgotten tenant context fails closed (zero rows), not open.
- Transaction-local context is compatible with transaction-mode connection poolers.

Negative and risks:

- Every tenant query must run inside the transaction wrapper; code that bypasses it sees no data, which is safe but is a development-time trap.
- Tests that touch tenant tables need a real PostgreSQL 17; RLS cannot be mocked.
- One `set_config` per transaction and one membership lookup per request are added cost. **Not measured**; measure in M5/M6 before optimizing.
- Platform-operator or cross-tenant administrative queries have no sanctioned path in v0.1.0. They need a separate role and ADR if ever required. Anyone connecting as a database superuser still bypasses RLS; that is an operational control, not something this design removes.
- Background workers must follow the same rule: a job carries a verified organization id and runs its database work through the same wrapper. Worker design is out of scope here.
- Bootstrap: roles must be created once by a superuser (for Compose, an init script in M14). Default privileges (`ALTER DEFAULT PRIVILEGES FOR ROLE op_migrator ...`) so that new tables are not silently inaccessible or over-granted are **not probed**; M3 must test them.

## Migration considerations

Greenfield: no database exists yet, so no data migration. Because the roles and FORCE RLS are in place from the first migration, nothing has to be retrofitted. A later move to another PostgreSQL major version, to schema-per-tenant, or to additional roles needs its own ADR and a migration plan. The blueprint's Compose template (`POSTGRES_USER: platform` as the app user) must not be copied into M2/M14 as written.

## Verification

Verified (PostgreSQL 17.12, 48 assertions, 0 failures; negative controls confirmed the probes can fail):

| Claim                                               | Probe ids                              |
| --------------------------------------------------- | -------------------------------------- |
| Superuser, BYPASSRLS and non-FORCE owner bypass RLS | C01-01 to C01-04                       |
| Runtime role cannot DDL, disable RLS, or SET ROLE   | ROLE-01 to ROLE-05, RLS-09             |
| Cross-tenant read, insert, update, delete blocked   | RLS-01 to RLS-08                       |
| Empty context reads `''`; naive cast raises         | GUC-01 to GUC-04                       |
| Session setting leaks, local setting does not       | GUC-05 to GUC-07                       |
| Audit append-only                                   | AUD-01 to AUD-06                       |
| Organization creation and membership reads          | ORG-01 to ORG-03, MEM-01 to MEM-05     |
| Documented limitation: no membership check in RLS   | LIM-01                                 |
| Policy cycles are rejected                          | REC-01                                 |
| Startup check and tenant-table invariant queries    | START-01 to START-05, INV-01 to INV-02 |

NOT VERIFIED:

- The probes ran on a non-Docker PostgreSQL 17.12 build, not the official `postgres:17` image. Re-running `evidence/run-probes.sh` against the official `postgres:17` image is scheduled as an M3 acceptance item, when Compose is written (Owner decision, FE-002 review). Until then this ADR is design plus probes on a compatible build; **ADR-001 is not implemented.**
- Default privileges, role bootstrap, Compose wiring, pooler behaviour, and the performance cost of context and policies.
- Behaviour on PostgreSQL minor versions other than 17.12.
- Everything in the Decision that is implementation (wrapper, startup check code, CI test): **planned, not implemented**.

Negative tests the implementing milestones (M2/M3, M5/M6) must add:

- Runtime role with `BYPASSRLS`, superuser, a role membership, or table ownership makes the API refuse to start.
- Cross-tenant SELECT, INSERT, UPDATE, DELETE return no rows or errors for every tenant table.
- A tenant query issued without the wrapper returns nothing.
- Context set in one transaction is absent in the next, on the same pooled connection.
- `audit_logs` UPDATE, DELETE and TRUNCATE fail for `op_app`.
- The tenant-table invariant fails when a tenant table lacks FORCE or a policy.
- Membership revocation takes effect on the next request.
