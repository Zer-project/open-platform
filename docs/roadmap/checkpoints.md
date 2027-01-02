# Roadmap checkpoints

Dated or milestone-triggered actions that are easy to forget because nothing fails until someone looks. Each checkpoint has an ID, a trigger, the action, and the source that created it. `Outcome` stays `PENDING` until the action is done and reported; this file records intent, not results.

| ID   | Trigger                                                      | Outcome |
| ---- | ------------------------------------------------------------ | ------- |
| CP-1 | Planning of M6 and M7; hard bound M15                        | PENDING |
| CP-2 | M3, when Docker Compose and the database service are written | PENDING |
| CP-3 | `typescript-eslint` declares support for TypeScript 7        | PENDING |
| CP-4 | M3 planning                                                  | PENDING |

## CP-1: Decide whether ADR-006 (Event Dispatcher and transactional outbox) is needed

- **Trigger:** the first milestone that needs a domain-event consumer. Evaluate at M6 to M7 planning. Hard bound: M15.
- **Action:** record the evaluation in the milestone planning document. If a milestone needs a domain-event consumer, write ADR-006 before that milestone starts. If none does by M15, the Project Owner decides whether to write ADR-006 or drop the item from v0.1.0. CloudEvents and the outbox stay in the official technology stack as deferred, not removed. Audit must never depend on events.
- **Source:** [ADR-002](../architecture/adr/adr-002-module-boundaries.md) item 10; audit findings K-07 and M-03; Owner decision FE-002b D-3 (2027-01-01).

## CP-2: Re-run the database probes on the official `postgres:17` image

- **Trigger:** M3, when Compose and the database service exist.
- **Action:** run `docs/architecture/adr/evidence/run-probes.sh` against the official `postgres:17` Docker image and record the output next to the existing results. The recorded results so far come from a non-Docker PostgreSQL 17.12 build.
- **Source:** [ADR-001](../architecture/adr/adr-001-tenancy-database-roles-rls.md) Verification (M3 acceptance item); Owner decision FE-002 review.

## CP-3: Remove the TypeScript semver-major ignore in Dependabot

- **Trigger:** a `typescript-eslint` release that declares support for TypeScript 7.
- **Action:** remove the `typescript` semver-major ignore entry from `.github/dependabot.yml` so that the upgrade can be proposed, then evaluate it like any major upgrade.
- **Source:** `.github/dependabot.yml`; Owner decision of 2026-12-31 (FE-002 acceptance).

## CP-4: ADR-008 (audit scope and nullable organization) Accepted before M3

- **Trigger:** M3 (Database Foundation) planning.
- **Action:** confirm that ADR-008 is Accepted on main, with a recorded SQL probe for a nullable `audit_logs.organization_id` plus the `scope` field and its `CHECK` constraint (platform rows invisible to tenant paths; insert path and negative tests defined). M3 does not write `audit_logs` until this is confirmed. If ADR-008 is not Accepted, the `audit_logs` work and the M4 authentication audit are blocked, not skipped.
- **Source:** [ADR-003](../architecture/adr/adr-003-identity-password-hashing-sessions.md) resolution direction; Owner decision FE-002b review (2027-01-02).
