# ADR evidence

Repeatable SQL probes that back the PostgreSQL behaviour claimed in the ADRs.
Each assertion prints one line, `PROBE <id> PASS|FAIL - <description>`, so a
result can be checked by `grep` instead of by eye.

| File                             | Backs    | Assertions |
| -------------------------------- | -------- | ---------- |
| `probe-001-tenancy-rls.sql`      | ADR-001  | 48         |
| `probe-004-plugin-catalog.sql`   | ADR-004  | 33         |
| `probe-003-password-hashing.mjs` | ADR-003  | 8          |
| `_helpers.sql`                   | (shared) | -          |
| `run-probes.sh`                  | runner   | -          |
| `results/*.out.txt`              | recorded | -          |

## Run

The probes **drop and recreate** the databases `op_probe_001` / `op_probe_004`
and the roles `op_probe_*`. Use a throw-away PostgreSQL instance and a
superuser with local trust authentication. Never run them against a shared or
production server.

```sh
# Example with Docker (NOT VERIFIED in the environment that produced the
# recorded results; the recorded run used a non-Docker PostgreSQL 17.12 build).
docker run --rm -d --name op-probe -e POSTGRES_HOST_AUTH_METHOD=trust -p 54417:5432 postgres:17
PGHOST=localhost PGPORT=54417 PGUSER=postgres ./run-probes.sh
docker stop op-probe
```

Requirements: `psql` and `bash`. The recorded run used a `psql` 16.16 client against a 17.12 server; other client versions are untested. Exit status:
`0` all assertions passed, `1` at least one failed, `2` psql itself failed.

## Recorded results

`results/pg-17.12-*.out.txt` were produced by `run-probes.sh` against
PostgreSQL **17.12** (the `@embedded-postgres/linux-x64` 17.12.0-beta.19
binaries, started as a scratch cluster, client `psql` 16.16). This is **not**
the official `postgres:17` Docker image. Re-running on that image is scheduled
as an M3 acceptance item (when Compose is written) and is the open verification step recorded in the ADRs.

## Password hashing probe (Node.js, not PostgreSQL)

`probe-003-password-hashing.mjs` backs [ADR-003](../adr-003-identity-password-hashing-sessions.md). It needs
no database: run `node docs/architecture/adr/evidence/probe-003-password-hashing.mjs` under the pinned
Node.js (see `.nvmrc`; exit status `0` all passed, `1` at least one failed). The recorded output,
`results/node-26.15.1-probe-003.out.txt`, was produced on Node.js v26.15.1 in the implementation
sandbox. Its limits:

- It is an offline script and tests a reference PHC encoder, not production code (that is written in M4).
  It uses `crypto.argon2Sync` only as a reference value and to show event-loop blocking in `PWD-08`;
  server code must never call it (ADR-003 item 3).
- The `OBSERVATION TIMING` and `OBSERVATION EVENT_LOOP` lines are one-off observations from one machine,
  not performance baselines.
- The `OBSERVATION STABILITY` line is a **manual** observation of the Node.js documentation (v26.14.0,
  retrieved 2027-01-01), not computed by the script; the pinned runtime is v26.15.1.
- Negative controls: during authoring, mutated copies (wrong test vector, each single-parameter rehash
  comparison removed, decoder bounds removed, the async run replaced by sync calls) were each detected by the
  matching assertion. Those copies are not kept in the repository.

## What the probes are, and are not

- They are evidence of PostgreSQL behaviour: privileges, RLS, constraints.
- Table and column names are illustrative of the patterns the ADRs mandate;
  they are not the v0.1.0 schema (defined in M3 and M8).
- Probes marked `LIMITATION` or `HOLE` assert behaviour the ADRs deliberately
  work around or document; a PASS there means "the behaviour is as the ADR
  states", not "the behaviour is desirable".
- Negative controls: during authoring, each key mechanism was removed from a
  copy of the probe (FORCE RLS, the NULLIF guard, the composite FK, the
  immutability trigger, privilege grants) and the matching assertions failed.
  Those mutated copies are not kept in the repository.
- They do not test the application, the pool, performance, or Compose.
