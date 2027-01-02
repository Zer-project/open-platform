# Architecture Decision Records

Architecturally significant decisions are recorded here as ADRs. The format
follows the Project Instructions: Context, Problem, Options, Decision,
Consequences, Migration considerations, plus a Verification section.

## Rules

- Files are named `adr-NNN-kebab-case-title.md`; numbers are never reused.
- Use [`TEMPLATE.md`](TEMPLATE.md). Every ADR has a metadata list at the top:
  `Status`, `Date`, `Gate`, `Evidence`; an Accepted ADR also has `Accepted`.
- Statuses: `Proposed`, `Accepted`, `Superseded`.
- **Accepted means: on `main` with `Status: Accepted` and an `Accepted: YYYY-MM-DD` line.**
  ADRs are merged as `Proposed`. After the Project Owner reports acceptance of the pull request, the
  author sends a docs-only status-flip patch (Proposed to Accepted, with the date), which goes through
  the normal pull-request, CI and merge flow, including branch protection. Until that flip is merged the
  ADR is `Proposed` and does not satisfy a milestone gate.
- An ADR is never in the same pull request as the code it governs.
- Decisions are tagged `[OWNER]` or `[PROPOSED-DETAIL]` so each line is
  traceable to who decided it.
- Behavioural claims about PostgreSQL must point to a probe in
  [`evidence/`](evidence/) or say NOT VERIFIED.
- Changing an Accepted decision requires a new ADR that supersedes it.

`tests/integration/adr/` checks the structure, the index below, and the
Accepted rule on every `pnpm test`.

## Index

| ADR                                                      | Title                                                            | Status   | Gate       |
| -------------------------------------------------------- | ---------------------------------------------------------------- | -------- | ---------- |
| [ADR-001](adr-001-tenancy-database-roles-rls.md)         | Tenancy, database roles and Row-Level Security                   | Accepted | before M2  |
| [ADR-002](adr-002-module-boundaries.md)                  | Module boundaries and the module matrix                          | Accepted | before M2  |
| [ADR-003](adr-003-identity-password-hashing-sessions.md) | Identity: password hashing, sessions and request-forgery defence | Accepted | before M2  |
| [ADR-004](adr-004-plugin-catalog-installation.md)        | Plugin catalog, installation and cross-tenant constraints        | Accepted | before M8  |
| [ADR-005](adr-005-plugin-runtime-mvp-metadata-only.md)   | Plugin runtime for v0.1.0 is metadata-only                       | Accepted | before M10 |
| [ADR-007](adr-007-active-organization-api-contract.md)   | Active organization and tenant source in the API contract        | Accepted | before M5  |

## Not yet written (planned)

| ADR     | Topic                                                    | Planned in / needed before                                                                                                      |
| ------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ADR-006 | Event Dispatcher / transactional outbox (deferred, K-07) | First milestone that needs a domain-event consumer: evaluate at M6 to M7, hard bound M15 ([CP-1](../../roadmap/checkpoints.md)) |
