# ADR-002: Module boundaries and the module matrix

- Status: Accepted
- Date: 2027-01-01
- Accepted: 2027-01-02
- Gate: must be Accepted before M2 (Backend Infrastructure) writes any API server code or creates any `packages/core/*` package, and before M3 (Database Foundation)
- Evidence: [adr-002-module-matrix.json](adr-002-module-matrix.json), checked by `tests/integration/adr/module-matrix.test.ts`; the import-boundary lint rules are proven by the fixtures in `tests/integration/boundaries/`. No database probe is needed: this ADR makes no PostgreSQL behaviour claim.

Decision lines are tagged `[OWNER]` (decided by the Project Owner in the FE-002b scope decisions of 2027-01-01) or `[PROPOSED-DETAIL]` (proposed here; binding only once this ADR is Accepted). Owner approval of the scope is not approval of this text: the dependency edges in [Dependency direction](#dependency-direction) are `[PROPOSED-DETAIL]` and are the part that needs the closest review.

## Context

The official Project Instructions (section 4) list nine core modules: API Gateway, Identity Service, Authorization, Resource Registry, Plugin Manager, Workflow Engine, Policy Engine, Event Dispatcher, Audit Service. They give responsibilities only in one line each; they do not say which module owns which table, which module may call which, or where organizations and memberships live.

Audit finding M-02 records the gap: Workflow and Policy Engine are in the core although workflow automation is a later priority, and no module owns organizations and memberships, which would leave an empty module on one side and scattered responsibility on the other. Audit finding M-03 adds that the outbox and event consumers must not be built hastily and that audit must not depend on events. Owner decision K-07 defers Workflow, Policy Engine and the outbox.

Accepted ADRs already assume an ownership picture without stating it: [ADR-001](adr-001-tenancy-database-roles-rls.md) treats users and sessions as global tables and `organizations` as the tenant root; [ADR-004](adr-004-plugin-catalog-installation.md) needs the Plugin Manager to read "version yanked" from the catalog; [ADR-007](adr-007-active-organization-api-contract.md) has a `VerifiedTenant` value that only the tenant resolver may produce.

Current repository state (CONFIRMED at main `8b9a549`): the only workspace package is `packages/shared/errors`. FE-001 enforces import boundaries by lint (no relative cross-package imports, no undeclared dependencies, no import cycles, no deep `@open-platform/*/*` imports), proven by fixtures.

## Problem

Fix, before any module code exists: the set of modules, what each owns, the direction in which they may depend on each other, who writes which table, and how the rules are enforced, so that M2 to M10 are built inside stable boundaries and a later service extraction stays possible without a rewrite.

## Options

- **B1. Keep the official nine modules and put organizations and memberships inside Identity.** Fewer packages. Identity would then authenticate users and also own tenants, so the session code (global tables) and the tenant code (RLS tables) would share one module with two data classes. Rejected: it couples two lifecycles and reproduces the scattered responsibility of M-02.
- **B2. Keep the nine modules and put organizations and memberships inside Authorization.** Authorization would then need database access, and it is the module that benefits most from being pure. Rejected.
- **B3. Add a tenancy module (ten modules).** Organizations and memberships have one owner; Authorization stays pure; Identity stays tenant-unaware. Chosen `[OWNER]`.
- **B4. Create all ten packages plus the deferred ones now, as stubs.** The deferred engines would be code without users (K-07). Rejected `[OWNER]`.
- **B5. Split into separate deployable services.** No requirement justifies the operational cost (Project Instructions, architectural principles 1 and 2). Rejected.
- **B6. Enforce boundaries by convention only.** Rejected: FE-001 already enforces part of it mechanically, and the rest can be checked by a small test on the matrix.

## Decision

1. `[OWNER]` The platform has **ten** modules: the official nine plus `tenancy`, which owns organizations and memberships. **This ADR amends the official nine-module list** (Project Instructions section 4). The rationale is audit finding M-02: no official module owned organizations and memberships. Once this ADR is Accepted, the Project Owner updates the Project Instructions module list; the AI does not edit that document.
2. `[OWNER]` Workflow Engine, Policy Engine and Event Dispatcher are **deferred**. They have no package, no stub, no table and no milestone in v0.1.0. Their intended boundary and dependency direction are recorded in the matrix with status `planned` so that a later ADR activates them against a known shape. They are not removed from the platform.
3. `[OWNER]` Packages are created **in the milestone that implements them**, not in advance. This ADR creates no `packages/core/*` directory. The milestone of each module is in the matrix.
4. `[PROPOSED-DETAIL]` Layout: `api-gateway` is the application `apps/api`. Every other module is a pnpm package at `packages/core/<name>` named `@open-platform/<name>`. A module exposes its API only through its package entry point; deep imports into it are already forbidden by lint. Infrastructure packages under `packages/shared/*` and `packages/contracts/*` are **not modules**: they are leaves that provide types, errors, logging, the database wrapper and contracts, and they must not depend on any module.
5. `[PROPOSED-DETAIL]` Dependency direction: `api-gateway` depends on modules; modules depend on infrastructure and, where the matrix lists it, on one other module; nothing depends on `api-gateway`; the graph is acyclic. The matrix is the authority, and [Dependency direction](#dependency-direction) gives the reason for every edge.
6. `[PROPOSED-DETAIL]` Data ownership:
   - Each table is owned by exactly one `mvp` module (matrix field `tables`). Only the owner writes to its tables.
   - Another module reads an owner's data only through the owner's public API, never by querying its tables. Example: the Plugin Manager obtains `version_yanked` from a Registry batch query, not by joining `plugin_versions`.
   - Cross-module foreign keys exist in SQL only and point at the owner's key. A module's Drizzle schema does not import another module's table definitions.
   - Migrations are central in `database/migrations/`. Ownership is logical: `users` and `organizations` are created by M3 migrations but are owned by `identity` (M4) and `tenancy` (M5).
   - Catalog writes (`plugins`, `plugin_versions`) are performed only by `op_migrator` through migrations or seeds ([ADR-004](adr-004-plugin-catalog-installation.md) item 2); no runtime code path writes them.
7. `[PROPOSED-DETAIL]` Tenant context: the `VerifiedTenant` type and the transaction wrapper that sets `app.org_id` and `app.user_id` ([ADR-001](adr-001-tenancy-database-roles-rls.md) item 6, [ADR-007](adr-007-active-organization-api-contract.md)) live in `packages/shared/database` (M3), which is infrastructure. The constructor of `VerifiedTenant` may be imported only by the tenant-context plugin of `apps/api` (lint restriction, added in M6). `tenancy` provides membership verification and returns the caller's role; `authorization` decides what that role may do; `api-gateway` composes the two and builds `VerifiedTenant`. No module other than `api-gateway` constructs it. This placement avoids a dependency cycle between `tenancy`, `authorization` and the database wrapper.
8. `[PROPOSED-DETAIL]` Audit independence: `audit` depends on no other core module and on no event mechanism (audit finding M-03). Modules write audit records by calling the audit writer directly, passing the caller's transaction so the audit row and the change commit or roll back together. Authentication events have no organization: the resolution direction (one scope-aware `audit_logs`, governed by ADR-008, to be Accepted before M3) is recorded in [ADR-003](adr-003-identity-password-hashing-sessions.md). ADR-002 only requires that `audit` stays a leaf and keeps a single writer API.
9. `[OWNER]` Deferred actors: there is no platform operator role and no operator CLI scripts in v0.1.0 (audit K-06 deferred). Anything that would need such an actor has no v0.1.0 path: catalog writes are pinned to `op_migrator`; instance-level registration control is a configuration flag, decided in ADR-003, not a role.
10. `[OWNER]` ADR-006 (Event Dispatcher and transactional outbox) stays deferred. Its trigger is **the first milestone that needs a domain-event consumer**. The evaluation is recorded in the milestone planning document at M6 to M7, with a hard bound of M15: if no milestone has needed it by then, the Owner decides at M15 whether to write ADR-006 or drop the item from v0.1.0. CloudEvents and the outbox remain in the official technology stack as deferred, not removed. The checkpoint is CP-1 in [checkpoints](../../roadmap/checkpoints.md).
11. `[PROPOSED-DETAIL]` Enforcement labels: every rule is labelled `LINT` (an existing, fixture-proven lint rule), `MATRIX-TEST` (checked by the matrix validator against the JSON) or `NOT-YET-ENFORCED` (stated here, with the milestone that adds the check). A rule labelled `NOT-YET-ENFORCED` is a convention until that milestone is accepted; it must not be described as enforced.
12. `[PROPOSED-DETAIL]` Change control: once this ADR is Accepted, a **structural** change to the matrix (adding or removing a module, changing status, a dependency edge, a forbidden list or table ownership) requires a new ADR that supersedes this one. Informational fields (`name`, `responsibility`, and milestone corrections that only restate an accepted milestone plan) may be corrected by a docs-only pull request. The matrix validator and the ADR table below must change in the same pull request.

### Module matrix

`mvp` modules are implemented in v0.1.0; `planned` modules are not. The JSON file is machine-checked; the tables below are checked against it (ids, status, package, milestone, dependencies and owned tables must be equal). The infrastructure table lists the leaf packages that modules may use.

| Module             | Status    | Package                        | Milestone | Depends on                                                                                                                                           | Owns tables                                                          |
| ------------------ | --------- | ------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `api-gateway`      | `mvp`     | `apps/api`                     | `M2`      | `identity`, `tenancy`, `authorization`, `registry`, `plugin-manager`, `audit`, `shared-errors`, `shared-logging`, `shared-database`, `contracts-api` | -                                                                    |
| `identity`         | `mvp`     | `packages/core/identity`       | `M4`      | `audit`, `shared-database`, `shared-errors`                                                                                                          | `users`, `user_sessions`                                             |
| `tenancy`          | `mvp`     | `packages/core/tenancy`        | `M5`      | `audit`, `shared-database`, `shared-errors`                                                                                                          | `organizations`, `memberships`                                       |
| `authorization`    | `mvp`     | `packages/core/authorization`  | `M6`      | `shared-errors`                                                                                                                                      | -                                                                    |
| `registry`         | `mvp`     | `packages/core/registry`       | `M7`      | `audit`, `shared-database`, `shared-errors`                                                                                                          | `projects`, `plugins`, `plugin_versions`                             |
| `plugin-manager`   | `mvp`     | `packages/core/plugin-manager` | `M10`     | `registry`, `audit`, `shared-database`, `shared-errors`, `contracts-plugin-spec`                                                                     | `plugin_installations`, `plugin_permission_grants`, `plugin_configs` |
| `audit`            | `mvp`     | `packages/core/audit`          | `M3`      | `shared-database`, `shared-errors`                                                                                                                   | `audit_logs`                                                         |
| `workflow-engine`  | `planned` | -                              | -         | `event-dispatcher`, `policy-engine`, `shared-database`, `shared-errors`                                                                              | -                                                                    |
| `policy-engine`    | `planned` | -                              | -         | `shared-errors`                                                                                                                                      | -                                                                    |
| `event-dispatcher` | `planned` | -                              | -         | `shared-database`, `shared-errors`                                                                                                                   | -                                                                    |

| Infrastructure          | Status | Package                          | Milestone | Depends on      | Owns tables |
| ----------------------- | ------ | -------------------------------- | --------- | --------------- | ----------- |
| `shared-errors`         | `mvp`  | `packages/shared/errors`         | `M1`      | -               | -           |
| `shared-logging`        | `mvp`  | `packages/shared/logging`        | `M2`      | -               | -           |
| `shared-database`       | `mvp`  | `packages/shared/database`       | `M3`      | `shared-errors` | -           |
| `contracts-api`         | `mvp`  | `packages/contracts/api`         | `M2`      | -               | -           |
| `contracts-plugin-spec` | `mvp`  | `packages/contracts/plugin-spec` | `M9`      | -               | -           |

`shared-errors` exists today (FE-001). The other package paths and names are proposals that take effect when the owning milestone creates them; the milestone numbers follow the MVP roadmap of the audit report (section E) and the milestone references already used by the Accepted ADR-001, ADR-004, ADR-005 and ADR-007. `registry` is created in M7 (projects) and gains the catalog tables in M8.

### Dependency direction

This subsection is the part of the ADR that most needs Owner review. Every edge is `[PROPOSED-DETAIL]`.

```text
apps/api (api-gateway)                      composition root; nothing depends on it
   |
   +--> identity      tenancy      authorization(pure)      registry <-- plugin-manager
   |        |             |                                     |             |
   |        +-------------+--------------------+----------------+-------------+
   |                                           v
   |                                         audit (leaf among modules)
   v
shared-errors   shared-logging   shared-database   contracts-api   contracts-plugin-spec
(infrastructure leaves; depend on no module)
```

Reasons, edge by edge:

- **`api-gateway` -> all modules.** It is the composition root: it is the only place that knows both the HTTP layer and every module, wires ports to implementations, resolves the tenant, and builds `VerifiedTenant`. Nothing may depend on it, so a module can never reach back into HTTP.
- **`identity`, `tenancy`, `registry`, `plugin-manager` -> `audit`.** Every state-changing operation of these modules is audit-relevant (Project Instructions section 6). They call the audit writer in the caller's transaction. `audit` does not call them back.
- **`identity` and `tenancy` do not depend on each other.** Identity authenticates a request to a user id and knows no organization. Tenancy takes that user id from the gateway and verifies membership. Membership of a user in an organization is looked up by `tenancy` by user id only; it does not call into `identity`. This keeps the session tables (global) and the tenant tables (RLS) in separate modules.
- **`authorization` -> `shared-errors` only.** It is a pure function from (role, action, resource) to allow or deny. It has no `shared-database` edge and must not import `drizzle-orm`, `pg`, `postgres` or `fastify`. Purity makes the permission matrix testable without a database, and it prevents a permission decision from silently depending on data that Row-Level Security would hide. It is consumed only by `api-gateway`: the gateway passes it the role that `tenancy` returned.
- **`plugin-manager` -> `registry`.** Installation needs catalog facts (version exists, `version_yanked`, declared permissions). It reads them through the Registry's public batch API, so it never queries `plugin_versions`.
- **`plugin-manager` -> `contracts-plugin-spec`.** The manifest is untrusted input ([ADR-005](adr-005-plugin-runtime-mvp-metadata-only.md) item 6); the strict schema lives in the contract package (M9) so that the SDK can reuse it (M11).
- **`registry` does not depend on `contracts-plugin-spec`** in v0.1.0: catalog rows are written only by the platform through migrations or seeds, so `registry` never parses a manifest at runtime. If a runtime publish path is added later, that is a structural change and needs its own ADR.
- **`audit` -> infrastructure only.** A leaf among modules, so the audit trail cannot be broken by a failure or a cycle in any business module, and it does not depend on events (M-03).
- **Planned modules.** `workflow-engine` would orchestrate through `event-dispatcher` and `policy-engine`; `policy-engine` would be pure like `authorization`; `event-dispatcher` would own the outbox and depend on `shared-database`. No `mvp` module may depend on a `planned` module, and only `api-gateway` may be wired to one, by port, when it is activated. Their `forbidden_dependents` list every `mvp` module except `api-gateway`.

Forbidden external imports (matrix field `forbidden_external`): `authorization` must not import `drizzle-orm`, `pg`, `postgres` or `fastify`; every other module must not import `fastify` (HTTP belongs to `api-gateway`).

Alternatives considered for the gateway edges: (a) the gateway reaches `audit` only through the other modules (rejected: the gateway itself audits authentication failures and authorization denials, which no domain module sees); (b) `authorization` depends on `tenancy` to fetch the role itself (rejected: it would make the pure module impure and create the cycle with the database wrapper described in item 7).

### Enforcement

| Rule | Statement                                                                                    | Label            | Where it is, or lands                                                                             |
| ---- | -------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------- |
| R1   | No relative import across packages                                                           | LINT             | `import-x/no-relative-packages`; fixture `violation-relative`                                     |
| R2   | No import of an undeclared package                                                           | LINT             | `import-x/no-extraneous-dependencies`; fixture `violation-extraneous`                             |
| R3   | No import cycles                                                                             | LINT             | `import-x/no-cycle`; fixture `cycle`                                                              |
| R4   | No deep imports into another package                                                         | LINT             | `no-restricted-imports` on `@open-platform/*/*`; fixture `violation-deep`                         |
| R5   | The matrix is well formed, acyclic, and consistent with this ADR                             | MATRIX-TEST      | `tests/integration/adr/module-matrix.test.ts` (checks M-1 to M-8)                                 |
| R6   | Every table is owned by exactly one `mvp` module; no planned module owns a table             | MATRIX-TEST      | same test, against a hard-coded 11-table universe                                                 |
| R7   | A package's declared `@open-platform/*` dependencies are a subset of its matrix `depends_on` | NOT-YET-ENFORCED | added in M2 with the second workspace package; the JSON already carries `package_name` for it     |
| R8   | `forbidden_external` imports per package                                                     | NOT-YET-ENFORCED | per-package `no-restricted-imports` configuration, added when each package is created (M2 to M10) |
| R9   | A database table that is not in the matrix fails CI                                          | NOT-YET-ENFORCED | M3 integration test against PostgreSQL 17                                                         |
| R10  | Only the tenant-context plugin of `apps/api` imports the `VerifiedTenant` constructor        | NOT-YET-ENFORCED | lint restriction, M6                                                                              |

### Open questions

1. Should modules log through `shared-logging` directly? The matrix gives that edge only to `api-gateway` (logging of requests and authentication patterns happens at the transport layer). Recommendation: keep it so until a module has a logging need that cannot be met by returning a result to the gateway. Adding an edge later is a structural change.

## Consequences

- Ten modules instead of nine; the Project Instructions list needs a one-line update by the Owner after acceptance.
- Module boundaries are mostly enforced by machinery that already exists (R1 to R4). R7 to R10 are conventions until M2, M3 and M6; until then a reviewer, not a tool, catches a wrong edge.
- The matrix is one more file to keep in step with the code. The matrix test and the ADR table equality check make drift visible in CI, but only for the fields they check (structure and table ownership, not behaviour).
- Keeping `authorization` pure means the gateway does the wiring of tenancy, authorization and tenant context. That makes `apps/api` the place where most cross-module integration tests belong, and a mistake there is the most likely way to break tenant isolation. The tenant-isolation tests of ADR-001 and ADR-007 are the control.
- Deferred modules are documented but cost nothing to build; activating one is a deliberate ADR, not a drift.
- The `VerifiedTenant` placement in infrastructure relies on a lint restriction that does not exist until M6. Until then the type is a convention. **NOT VERIFIED.**

## Migration considerations

Greenfield: no module code exists besides `packages/shared/errors`, so nothing is migrated. Later service extraction stays possible because a module talks to others only through package entry points and owns its tables, so the SQL foreign keys and the composition in `apps/api` are the only seams to replace. Changing a structural fact later needs a superseding ADR; moving a table between modules also needs a data-ownership migration plan.

## Verification

Checked mechanically on every `pnpm test` once this change is merged: the matrix validator accepts the JSON and the ADR tables and rejects mutated copies (negative controls in `module-matrix.test.ts`). The gate results for this change are reported in the pull request, not claimed here.

Existing evidence reused: the four boundary lint rules have passing and failing fixtures in `tests/integration/boundaries/` (FE-001).

NOT VERIFIED: rules R7 to R10, the `VerifiedTenant` restriction, the milestone numbers beyond their use in existing ADRs, and every runtime behaviour of the modules, none of which exist.

Negative tests the implementing milestones must add:

- M2: a package that declares a dependency not listed in its matrix `depends_on` fails the matrix-versus-`package.json` check (R7).
- M2 to M10: for each package, an import of one of its `forbidden_external` modules fails lint (R8), for example `authorization` importing `drizzle-orm`.
- M3: a table present in the database but absent from the matrix fails CI (R9).
- M6: importing the `VerifiedTenant` constructor anywhere except the tenant-context plugin fails lint (R10), with a fixture proving the rule fires.
- Any milestone: a dependency from an `mvp` module to a `planned` module fails the matrix test.
