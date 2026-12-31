#!/usr/bin/env bash
# Runs the ADR SQL probes against a SCRATCH PostgreSQL instance and prints one
# line per assertion. Exit status: 0 = every assertion passed, 1 = at least
# one FAIL (or no PASS lines at all), 2 = psql itself failed.
#
# The probes DROP and recreate databases op_probe_* and roles op_probe_*.
# Never point this at a shared or production instance.
#
# Connection is taken from the standard libpq environment (PGHOST, PGPORT,
# PGUSER, ...). The connecting role must be a superuser. Local trust
# authentication is assumed; the probes do not handle passwords.
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
probes=(probe-001-tenancy-rls.sql probe-004-plugin-catalog.sql)
status=0

for probe in "${probes[@]}"; do
  echo "=== ${probe}"
  if ! raw="$(psql -X -q -v ON_ERROR_STOP=1 -d postgres -f "${dir}/${probe}" 2>&1)"; then
    echo "${raw}" >&2
    echo "psql failed while running ${probe}" >&2
    exit 2
  fi
  lines="$(printf '%s\n' "${raw}" | sed -n 's/^.*NOTICE:  \(\(PROBE\|SERVER\) .*\)$/\1/p')"
  printf '%s\n' "${lines}"
  pass="$(printf '%s\n' "${lines}" | grep -c '^PROBE .* PASS ' || true)"
  fail="$(printf '%s\n' "${lines}" | grep -c '^PROBE .* FAIL ' || true)"
  echo "--- ${probe}: ${pass} passed, ${fail} failed"
  if [ "${fail}" -gt 0 ] || [ "${pass}" -eq 0 ]; then
    status=1
  fi
done
exit "${status}"
