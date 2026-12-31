# ADR-005: Plugin runtime for v0.1.0 is metadata-only

- Status: Accepted
- Date: 2026-12-31
- Accepted: 2026-12-31
- Gate: must be Accepted before M10 (Plugin Lifecycle) and before M11 (SDK) define any contract
- Evidence: none (this ADR constrains scope; it makes no PostgreSQL behavioural claim)

Decision lines are tagged `[OWNER]` (decided by the Project Owner on 2026-12-30) or `[PROPOSED-DETAIL]` (proposed here; binding only once this ADR is Accepted).

## Context

The blueprint contradicts itself on plugin runtime (audit finding C-04). Its section 7.6 requires the example plugin to run in an isolated sandbox, while section 10 places the plugin sandbox, public SDK and web dashboard after the MVP, although section 7 requires the SDK and dashboard. The `PlatformPlugin` interface is an in-process Node.js object (`start()`, `stop()`), while the manifest declares `runtime: wasm`. The Node.js documentation states that `node:wasi` is not a sandbox for untrusted code.

The Project Instructions fix two constraints: untrusted third-party plugin code never runs in the main Node.js process, and WASM/WASI plus external workers is the long-term strategy.

On 2026-12-30 the Project Owner decided that the MVP runtime is a metadata lifecycle only. This replaces the audit's earlier recommendation (a first-party WASM runtime in a separate worker, key decision K-01).

## Problem

Define what "plugin support" means in v0.1.0 so that the SDK, API, UI and documentation promise exactly what the implementation delivers, and so that nothing built now has to be dismantled when a real runtime arrives.

## Options

- **A. First-party WASM plugins in a separate worker (audit K-01).** Delivers a real isolation boundary, but needs a toolchain spike, a worker, a host-function contract and resource limits before the MVP can ship. Not chosen for v0.1.0.
- **B. Metadata-only lifecycle: install, enable, disable, uninstall, manifest validation, permission declaration; no plugin code ever runs.** Chosen `[OWNER]`.
- **C. In-process Node.js plugins, first-party only.** Creates the in-process interface that the long-term strategy forbids and would have to be removed later. Rejected.
- **D. Out-of-process worker without WASM (container or subprocess).** A possible later step; needs its own threat model. Deferred.

## Decision

1. `[OWNER]` In v0.1.0 the platform never executes plugin code. The supported lifecycle is install, activate (enable), disable and uninstall, plus manifest validation and permission declaration.
2. `[PROPOSED-DETAIL]` Meaning of states: `enabled` means "marked active in platform metadata". It does not mean anything is running. API, UI and documentation must not describe it as running, loaded, or sandboxed.
3. `[PROPOSED-DETAIL]` Permissions are **declared, not enforced**. A grant records the tenant's consent to a declared capability; no runtime enforces it because nothing runs. The UI, API descriptions and documentation must say "declared, not yet enforced" wherever permissions appear, and must not use the words "sandbox" or "isolation" for v0.1.0.
4. `[PROPOSED-DETAIL]` API contract change, recorded now: the Installation API has **no `invoke` action**. The blueprint's `PlatformPlugin` in-process interface is not implemented.
5. `[PROPOSED-DETAIL]` No code path in v0.1.0 fetches, loads, or executes a plugin artifact. `artifact_digest` in the catalog ([ADR-004](adr-004-plugin-catalog-installation.md)) is validated as metadata only; verifying artifact bytes starts when artifacts are fetched, which is a runtime-era feature. M10 adds an automated guard: lint rules forbidding `node:vm`, `node:child_process`, `node:worker_threads`, `node:wasi`, `eval`, `new Function` and non-literal dynamic `import()` in the core and API packages, with a negative test fixture proving the rule fires.
6. `[PROPOSED-DETAIL]` Catalog entries are written only by the platform ([ADR-004](adr-004-plugin-catalog-installation.md)), so v0.1.0 installs only first-party manifests. Manifests are still untrusted input: M9 validates them with strict schemas, size limits, and rejection of unknown fields.
7. `[PROPOSED-DETAIL]` Milestone consequences:
   - M11 becomes the TypeScript SDK types, manifest schema and validation helpers, and test helpers. There is no runtime host.
   - M12's example plugin is a manifest plus a lifecycle walkthrough, with no WASM build.
   - Blueprint section 7.6 sandbox criteria, and M11 acceptance cases based on execution (infinite loop, memory exhaustion, crash), are withdrawn for v0.1.0.
   - New acceptance criterion: no v0.1.0 code path executes plugin code (guard in item 5).
8. `[PROPOSED-DETAIL]` The SDK is published as `0.x` and documented as experimental. It is designed without a runtime to learn from, so its contract is expected to change when the runtime ADR is written.
9. `[PROPOSED-DETAIL]` Entry criteria for the runtime era (v0.2), to be fulfilled by a new ADR and not by this one:
   - a threat model for third-party code;
   - a toolchain spike (WASM compilation of TypeScript plugins);
   - a separate worker process with timeouts that terminate the process, memory limits, no WASI at first, and only explicitly granted host capabilities;
   - artifact digest verification, and signature verification before third-party plugins;
   - a stable, versioned SDK contract.

10. `[OWNER]` The v0.1.0 plugin manifest has **no `runtime` field**. The blueprint manifest's `runtime: wasm` is removed: a field that is never acted on would suggest to plugin authors that their code will run. Its absence is unambiguous. M9's strict manifest schema rejects unknown fields, so a manifest that still carries `runtime` is rejected in v0.1.0 instead of being stored as if supported. Re-adding `runtime` in v0.2.0, together with the runtime ADR, is an additive, non-breaking change. FE-002 contains no manifest schema or example manifest, so nothing else in this change needed to drop the field.

## Consequences

Positive:

- No execution attack surface in the MVP; the rule against running untrusted code in the main process holds trivially.
- No in-process plugin interface to dismantle later.
- Scope and schedule of M10 to M12 shrink.

Negative and risks:

- **Product-honesty risk:** granted permissions constrain nothing at runtime. Users could read "permissions" as protection. Mitigation: item 3 wording is mandatory in UI, API and docs and is reviewed in the M16 security review.
- The SDK contract may break when a runtime is introduced (mitigated by item 8).
- A plugin ecosystem without execution proves the lifecycle, registry and tenancy foundations, not plugin isolation. Per the Project Instructions, plugin isolation stays unproven until a runtime exists and is tested.

## Migration considerations

Manifests written against the blueprint's `runtime: wasm` shape must drop the field to be accepted in v0.1.0; no external plugin author is known to exist yet. When the runtime arrives, existing installations remain valid metadata: `enabled` gains execution semantics only through a new ADR. Because no `invoke` endpoint exists, adding one later is an additive API change. A runtime ADR must define how already-`enabled` installations behave on upgrade, since they were enabled without any enforcement.

## Verification

- No database behaviour is claimed, so there is no probe.
- Planned, **not implemented**: the lint guard and its negative fixture (M10), the manifest validation tests (M9), UI and API wording checks (M13, M16).

Negative tests the implementing milestones must add:

- The execution guard rule fails on a fixture that imports `node:vm` or `node:child_process` or calls `eval`.
- The Installation API exposes no `invoke` operation (checked against the OpenAPI document).
- A manifest that contains a `runtime` field, or any other unknown field, is rejected.
- Enabling an installation performs no I/O beyond the database and the audit write.
