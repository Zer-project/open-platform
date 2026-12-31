# ADR-004: Plugin catalog, installation and cross-tenant constraints

- Status: Accepted
- Date: 2026-12-31
- Accepted: 2026-12-31
- Gate: must be Accepted before M8 (Plugin Registry) writes any plugin table
- Evidence: [probe-004](evidence/probe-004-plugin-catalog.sql), recorded in [results](evidence/results/pg-17.12-probe-004.out.txt)

Decision lines are tagged `[OWNER]` (decided by the Project Owner on 2026-12-30) or `[PROPOSED-DETAIL]` (proposed here; binding only once this ADR is Accepted). Table and column names below are illustrative of the constraint patterns; the actual schema is defined in M8. This ADR depends on [ADR-001](adr-001-tenancy-database-roles-rls.md).

## Context

The blueprint's data model makes plugins organization-owned, gives `plugin_versions` no `organization_id`, and lets `plugin_installations` reference a version with a plain foreign key. The audit (finding C-02) showed that organization A could install a version owned by organization B even with RLS enabled, that B then could not delete it because of A's foreign key, and that two versions of one plugin could be installed at once.

The root cause is that PostgreSQL foreign-key checks bypass RLS. Probe `FK-01` reproduces this on PostgreSQL 17.12: with a simple FK plus RLS, org A attaches a grant to org B's installation. `FK-06` reproduces the coupling: org B cannot delete its own installation while that stray row exists.

## Problem

Decide how plugin data is split between platform-owned and tenant-owned tables, which constraints the database must enforce so a tenant cannot reference another tenant's rows, and which installation states exist.

## Options

### Ownership model

- **A. Plugins and versions are tenant-owned (blueprint).** Reintroduces C-02 and makes sharing a first-party plugin across tenants a copy operation. Rejected.
- **B. Global catalog (`plugins`, `plugin_versions`), tenant-owned installation, grants and configuration.** Chosen.

### Cross-tenant reference control

- **X1. RLS only.** Does not stop FK references across tenants (`FK-01`). Rejected.
- **X2. Composite foreign keys only.** Prevents the cross-tenant reference (`FK-02`) but relies on every writer supplying the right `organization_id`; RLS `WITH CHECK` closes that (`FK-03`). Insufficient alone.
- **X3. Composite foreign keys and RLS.** Chosen.
- **X4. Triggers that validate ownership.** More code, harder to review, nothing gained over X3. Rejected.

### Catalog immutability

- **I1. Mutable versions.** A published manifest or digest could change under installations. Rejected.
- **I2. Immutable versions with one permitted change, yanking.** Chosen.

## Decision

1. `[OWNER]` Cross-tenant plugin installation must be prevented at the database level by constraints, not only in application code. `[PROPOSED-DETAIL]` The mechanism is X3: composite foreign keys **and** RLS.
2. `[PROPOSED-DETAIL]` The catalog is global. `plugins` and `plugin_versions` have no `organization_id` and no RLS. In v0.1.0 only the platform writes to them, through migrations or seeds run as `op_migrator`; `op_app` has `SELECT` only (`CAT-01` to `CAT-04`). How first-party catalog entries are seeded is decided in M8.
3. `[PROPOSED-DETAIL]` `plugin_versions` rows are immutable. A trigger rejects any change except setting `yanked_at` once, and rejects `DELETE` (`VER-01` to `VER-03`, `VER-06`, `VER-07`). `artifact_digest` has a `CHECK` for the form `sha256:<64 lowercase hex>` (`VER-04`). `(plugin_id, version)` is unique (`VER-05`).
4. `[PROPOSED-DETAIL]` `plugin_installations` is tenant-owned with FORCE RLS ([ADR-001](adr-001-tenancy-database-roles-rls.md)) and:
   - `UNIQUE (organization_id, plugin_id)`: one installation of a plugin per organization (`INS-04`);
   - `UNIQUE (id, organization_id)`: the target for tenant-pinned child foreign keys;
   - `FOREIGN KEY (plugin_version_id, plugin_id) REFERENCES plugin_versions (id, plugin_id)`: the version must belong to that plugin (`INS-05`), which needs `UNIQUE (id, plugin_id)` on versions;
   - `state` with a `CHECK` over the allowed values (`INS-06`).
5. `[PROPOSED-DETAIL]` Tenant-owned children (`plugin_permission_grants`, `plugin_configs`) reference their installation with `FOREIGN KEY (installation_id, organization_id) REFERENCES plugin_installations (id, organization_id) ON DELETE CASCADE` and have FORCE RLS (`FK-02`, `FK-03`, `FK-05`, `UNI-03`). Configuration must not store secrets.
6. `[PROPOSED-DETAIL]` **Rule:** every foreign key from one tenant-owned table to another tenant-owned table must include `organization_id` and reference a `UNIQUE (id, organization_id)`. Foreign keys to the tenant root `organizations` and to global tables are exempt. M3 adds a CI test using `probe.tenant_fk_violations()` (`INV-03`, `INV-04`).
7. `[PROPOSED-DETAIL]` A composite FK does not become an existence oracle: a foreign tenant's installation id and a non-existent id produce the same error (`FK-04`). The API must not turn them into different responses.
8. `[PROPOSED-DETAIL]` Installation states are `installed`, `enabled` and `disabled` (the state set is enforced by `CHECK`, the transitions by the service layer):

   | From        | To          | Condition                                                                      |
   | ----------- | ----------- | ------------------------------------------------------------------------------ |
   | (none)      | `installed` | install a non-yanked version from the catalog                                  |
   | `installed` | `enabled`   | every permission the manifest declares has been granted; version is not yanked |
   | `enabled`   | `disabled`  | tenant action                                                                  |
   | `disabled`  | `enabled`   | tenant action; same grant and yank conditions                                  |
   | any         | (deleted)   | uninstall: deletes the installation; audit rows remain                         |

   The database does not enforce transitions (`INS-09` shows `enabled -> installed` is accepted); the service layer and its tests own the state machine. Update and monitoring are deferred.

   **`suspended` is not part of v0.1.0.** The audit's design had a fourth state, `suspended`, entered by a platform operator. v0.1.0 has no platform-operator actor and no API or documented path that could reach it, so it is left out (YAGNI). It is **reserved, not reachable in v0.1.0**: introducing it needs a new ADR that defines the operator actor, who may enter and leave the state, and its audit record, plus a migration that widens the `CHECK`. That migration is small (`ALTER TABLE ... DROP CONSTRAINT`, `ADD CONSTRAINT` on a table that is small at that point), so omitting the value now costs little later.

9. `[PROPOSED-DETAIL]` Uninstall deletes the installation; grants and configuration cascade; `audit_logs` has no foreign key and keeps the history (`UNI-01` to `UNI-04`). Every lifecycle action writes an audit record in the same transaction as the state change.
10. `[PROPOSED-DETAIL]` Installations never couple tenants: org A installing a catalog version does not block org B installing or uninstalling it (`INS-02`, `UNI-05`).

11. `[PROPOSED-DETAIL]` Policy for installations whose plugin version is yanked. This states the direction M8 follows; only the first two bullets must exist in v0.1.0.
    - A yanked version cannot be newly installed, and an installation pinned to a yanked version cannot be enabled (from `installed` or `disabled`).
    - Existing installations are never changed automatically. There is no system actor to perform or audit such a change, and nothing executes ([ADR-005](adr-005-plugin-runtime-mvp-metadata-only.md)), so an `enabled` installation of a yanked version stays `enabled`.
    - The API exposes the condition as a derived value (for example `version_yanked: true`, computed by joining the catalog, not stored on the installation) so the UI can warn. Disable and uninstall are always allowed.
    - There is no in-place version update in v0.1.0 (update is deferred). The way off a yanked version is to uninstall and install a non-yanked version; grants and configuration do not carry over, because uninstall deletes them.
    - Direction for the runtime era: once plugin code can execute, a yanked version that is `enabled` very likely must be disabled automatically. That would be the first system-initiated state change and needs an actor and an audit record, so it is decided by the runtime ADR, not here.

## Consequences

Positive:

- The C-02 coupling and cross-tenant references are structurally impossible, not merely tested.
- Versions are stable references for installations, grants and audit.
- A first-party plugin is one catalog row shared by all tenants.

Negative and risks:

- Composite keys add an extra unique index and slightly longer foreign-key definitions on every tenant child table. Cost **not measured**.
- Enforcement depends on the M3 invariant tests (ADR-001 item 10, this ADR item 6); without them the rule is a convention.
- Catalog writes only via migrations/seeds means adding a plugin to the catalog needs a deploy in v0.1.0. Acceptable for first-party plugins only.
- The database does not guard state transitions; a bug in the service layer can produce an illegal transition (`INS-09`).

## Migration considerations

Greenfield: nothing to migrate. Adding `suspended` (or any state) later is a new ADR plus a `CHECK` migration. If versions must later become writable by a publishing workflow, that is a new ADR defining a separate role for the catalog writer. If the platform later offers project-scoped installations, those references must follow rule 6.

## Verification

Verified (PostgreSQL 17.12, 33 assertions, 0 failures; negative controls confirmed the probes can fail):

| Claim                                                   | Probe ids                      |
| ------------------------------------------------------- | ------------------------------ |
| Simple FK plus RLS leaks across tenants; consequence    | FK-01, FK-06                   |
| Composite FK and RLS block it; no existence oracle      | FK-02 to FK-05                 |
| Catalog is read-only for `op_app`; versions immutable   | CAT-01 to CAT-04, VER-01 to 07 |
| Installation uniqueness, version/plugin FK, state CHECK | INS-01 to INS-08               |
| Documented limitation: transitions not enforced by DB   | INS-09                         |
| Uninstall cascades children, keeps audit                | UNI-01 to UNI-05               |
| Tenant-FK invariant query                               | INV-03, INV-04                 |

NOT VERIFIED:

- Probes ran on a non-Docker PostgreSQL 17.12 build, not the official `postgres:17` image.
- The actual v0.1.0 plugin schema (it does not exist yet), `plugin_configs`, and RLS performance.
- The service-layer state machine: **planned, not implemented**.

Negative tests M8 and M10 must add:

- Org A cannot read, update, delete, or reference org B's installation, grants, or configuration (API and database level).
- Installing a version that belongs to another plugin fails; installing a second version of the same plugin in one organization fails.
- `op_app` cannot write the catalog; a published version cannot be modified or deleted.
- Every illegal transition in the table above is rejected, and no API accepts the state `suspended`.
- A yanked version cannot be installed or enabled; disable and uninstall still work; reading an installation of a yanked version reports `version_yanked`.
- A foreign tenant's installation id and an unknown id are indistinguishable in the API response.
- The tenant-FK invariant test fails when a simple FK between tenant tables is introduced.
