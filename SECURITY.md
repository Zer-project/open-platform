# Security Policy

## Status

Open Platform is **pre-alpha**. There is no released version and no supported version yet; nothing in
this repository is ready for production use. This policy will gain a supported-versions table when the
first release exists.

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** through GitHub Private Vulnerability Reporting:

<https://github.com/Zer-project/open-platform/security/advisories/new>

Do not open a public issue, pull request, or discussion for a suspected vulnerability.

Include what you can: affected files or components, how to reproduce, the impact you expect, and the commit
you tested. A proof of concept is welcome; please do not run it against systems you do not own.

No response-time commitment is made at this stage: the project has a single maintainer and no release.
Reports are still read and taken seriously.

## Scope

In scope: the code, configuration, CI workflows, and documentation in this repository.

The design places particular weight on tenant isolation, authentication and authorization, and the plugin
ecosystem. Anything that lets one organization read or change another's data is high priority once those
features exist (see `docs/architecture/adr/`). At the moment the repository contains none of them, so most
reports will concern the build and CI configuration or the accuracy of the documented design.

Plugin runtime isolation is **not** a v0.1.0 feature: version 0.1.0 is designed to execute no plugin code
at all ([ADR-005](docs/architecture/adr/adr-005-plugin-runtime-mvp-metadata-only.md), Accepted 2026-12-31).
Permissions are declared, not enforced, until a runtime exists.

## What not to send

Please do not include real credentials, personal data, or secrets in a report. If you find a secret that
was committed by mistake, report it privately and say which credential it is so it can be rotated.

## Dependency vulnerability scanning

`.github/dependabot.yml` is prepared for weekly version updates, but it is **not a vulnerability gate**.
GitHub documents that Dependabot alerts and security updates are not created for dependencies managed with
pnpm 11 or 12, which this repository uses, and how Dependabot handles this repository's lockfile is not yet
observed. The `pnpm audit` step in CI (blocking on high and critical advisories) is the only vulnerability
gate today. Do not read the presence of Dependabot configuration as security coverage.
