# Contributing

Open Platform is pre-alpha and has a single maintainer. Contributions are welcome, but expect the
architecture to be decided through the documented process below rather than in a pull request.

By submitting a contribution you agree that it is licensed under the [Apache License 2.0](LICENSE), as
described in section 5 of that license.

## Before you start

- Read [`README.md`](README.md) (current state, commands, known limitations) and the architecture decision
  records in [`docs/architecture/adr/`](docs/architecture/adr/README.md).
- For anything that changes architecture, a public contract, or security behaviour, open an issue first and
  describe the problem. Such changes need an ADR, written and accepted **before** the implementation pull
  request (see below).
- For a vulnerability, do not open an issue: follow [`SECURITY.md`](SECURITY.md).

## Setup

You need Node.js 26.15.1 and pnpm 12.31.0 (see `.nvmrc` and the `packageManager` field).

```sh
pnpm install --frozen-lockfile
pnpm run check   # format:check, lint, typecheck, test, build
```

The same steps run in CI. A pull request is not ready while `pnpm run check` fails.

## Pull requests

- Branch from `main`; one logical change per pull request; keep unrelated refactoring out.
- Commit messages use conventional-commit style (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), in English,
  and reference the work item when there is one (for example `FE-002`).
- Do not claim in a commit message or PR description that CI passed or that someone else verified the change
  unless that is already true.
- Add or update tests with the change. Security-sensitive changes (authentication, authorization, tenant
  isolation, anything plugin-related) must include **negative** tests, not only the success path.
- Update documentation when behaviour, contracts, or commands change.
- Do not commit secrets, credentials, or generated artifacts (`dist/`, `.turbo/`, `node_modules/`).

## Architecture decisions

- Decisions are recorded as ADRs: `docs/architecture/adr/adr-NNN-title.md`, from `TEMPLATE.md`.
- An ADR is merged as `Proposed`. It becomes `Accepted` through a separate docs-only status-flip pull
  request that the maintainer requests after accepting the ADR; only the merged flip counts. An ADR is
  never in the same pull request as the code it governs.
- Claims about PostgreSQL behaviour must point to a probe in `docs/architecture/adr/evidence/` or be marked
  NOT VERIFIED. `tests/integration/adr/` validates ADR structure, the index, and probe references.
- Changing an Accepted decision means writing a new ADR that supersedes it.
- Larger proposals that span several decisions can start as an RFC issue; the RFC process is not formalised
  yet.

## Code conventions

- TypeScript in strict mode; avoid `any`; validate all external input; handle errors explicitly.
- Packages depend on each other only through public entry points. The module boundary rules are enforced by
  ESLint and covered by `tests/integration/boundaries`.
- New runtime dependencies need a reason: check necessity, licence, maintenance status, and known
  vulnerabilities before adding one.
- Never execute untrusted plugin code in the main Node.js process.

## Governance

`GOVERNANCE.md`, `CODE_OF_CONDUCT.md`, and Changesets are planned but not written yet. Until then, the
maintainer makes final decisions, documented through ADRs.
