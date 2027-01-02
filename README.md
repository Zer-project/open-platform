# Open Platform Ecosystem

An open-source, modular platform with federated extensions, hybrid deployment, and community governance.

> **Status: pre-alpha, repository foundation (FE-001) plus architecture decision records (FE-002).**
> There is no application, API, database, or plugin runtime yet. This repository currently contains the
> monorepo toolchain, one small shared package, automated checks that enforce module boundaries, and
> architecture decision records with SQL evidence.
> Nothing here is ready to run in production, and no platform feature should be assumed to exist.

## What exists today

| Path                       | Purpose                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `packages/shared/errors`   | `@open-platform/errors`: stable error codes, `AppError`, and the standard error envelope.  |
| `tests/integration`        | Cross-package tests: module boundary enforcement, and ADR structure/index/evidence checks. |
| `docs/architecture/adr`    | Architecture decision records, index, template, and repeatable PostgreSQL probes.          |
| `eslint.config.js`         | Shared lint rules, including module boundary enforcement.                                  |
| `tsconfig.base.json`       | Strict TypeScript baseline inherited by every package.                                     |
| `turbo.json`               | Turborepo task graph (`build`, `typecheck`, `lint`, `test`).                               |
| `.github/workflows/ci.yml` | CI definition. See "Known limitations": it has not yet been run on GitHub.                 |

Directories described in the architecture blueprint (`apps/`, `plugins/`, `workers/`, `database/`, ...) are
created by later milestones, when they have real content.

## Prerequisites

- **Node.js 26.15.1** (Node 26 LTS). The exact version is in [`.nvmrc`](.nvmrc); `engines` accepts `>=26.15.1 <27`.
- **pnpm 12.31.0**. The exact version is the `packageManager` field in [`package.json`](package.json).

## Commands

```sh
pnpm install --frozen-lockfile   # install exactly what pnpm-lock.yaml records
pnpm run format:check            # Prettier
pnpm run lint                    # ESLint (typed) in every package, plus the root config
pnpm run typecheck               # tsc --noEmit in every package
pnpm run test                    # Vitest in every package
pnpm run build                   # tsc build of every package
pnpm run check                   # all of the above, in order
```

Turborepo caches task results in `.turbo/`. To disable its anonymous telemetry, set
`TURBO_TELEMETRY_DISABLED=1`.

## Module boundaries

Boundaries are enforced by ESLint (`eslint.config.js`), not by convention:

- `import-x/no-relative-packages`: a package cannot import another package through a relative path.
- `import-x/no-extraneous-dependencies`: a package may import only what its own `package.json` declares.
  Dev dependencies are allowed in tests and tooling files only.
- `import-x/no-cycle`: no import cycles.
- `no-restricted-imports` (`@open-platform/*/*`): workspace packages are consumed only through their public
  entry point. If a package ever needs a documented subpath export, the rule gets an explicit exception in
  the same change.

[`tests/integration/boundaries`](tests/integration/boundaries) lints deliberately broken fixtures against the
real root config and fails if any rule stops firing.

Because packages are resolved through their built `dist/`, run `pnpm run build` before linting a single
package in isolation. Turborepo does this automatically for the root scripts.

## Known limitations

- CI (`.github/workflows/ci.yml`) is written and its YAML parses, but it has **not been executed on GitHub**.
  Treat it as unverified until the first run is green.
- `engines` is enforced at install time (`engineStrict` in `pnpm-workspace.yaml`): `pnpm install` fails on a
  Node.js or pnpm outside the supported range. pnpm does not check `engines` on `pnpm run`, so scripts can
  still be started on a wrong Node.js version in an already-installed checkout.
- Dependency audit policy: CI fails on **high and critical** advisories only. Moderate and low are printed
  for information and do not block. This is deliberate for the alpha and must be revisited before v1.0.
- Error codes: the platform codes are a closed set in `@open-platform/errors`; domain modules declare their
  own codes. Uniqueness of domain codes across modules is a naming convention (module-name prefix), not
  enforced by tooling yet. `@open-platform/errors` does not map error codes to HTTP statuses; that belongs
  to the API layer.
- ADR-001, ADR-004, ADR-005 and ADR-007 are **Accepted** (2026-12-31) as design decisions, but nothing they
  describe is implemented. Their PostgreSQL probes ran on a non-Docker PostgreSQL 17.12 build, not the official
  `postgres:17` image (re-running on it is an M3 acceptance item); see [`docs/architecture/adr/evidence`](docs/architecture/adr/evidence/README.md).
- `.github/dependabot.yml` is prepared for weekly version updates but has not been observed running.
  GitHub does not create Dependabot alerts or security updates for pnpm 11/12 dependencies, so Dependabot
  is not a vulnerability gate here: `pnpm audit` in CI is the only one (see `SECURITY.md`).
- `GOVERNANCE.md`, `CODE_OF_CONDUCT.md`, and Changesets are not written yet. ADR-002 (module boundaries) and
  ADR-003 (identity) are **Accepted** (2027-01-02) as design decisions, but nothing they describe is
  implemented; ADR-006 is deferred (see the ADR index).

### GitHub settings (not configurable from this repository)

- Reported enabled by the Project Owner on 2026-12-31 (not verifiable from this repository): Private
  Vulnerability Reporting, dependency graph, Dependabot alerts and security updates, and branch protection
  on `main` (pull request and CI required, deletions restricted, force-push blocked). Note that Dependabot
  alerts and security updates do not cover pnpm 11/12 dependencies (see above).
- Still open: secret scanning and push protection (may depend on the account plan).

## License

[Apache License 2.0](LICENSE).
