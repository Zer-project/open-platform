-- Shared assertion helpers for the ADR probes. Included with \ir by each probe.
-- Every assertion reports one line:  PROBE <id> PASS|FAIL - <description>
-- Helpers run with the caller's privileges (no SECURITY DEFINER), so a probe
-- executed as op_probe_app is subject to exactly the privileges and RLS
-- policies that the application role would be.

CREATE SCHEMA probe;
GRANT USAGE ON SCHEMA probe TO PUBLIC;

CREATE FUNCTION probe.check(id text, ok boolean, descr text) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  RAISE NOTICE 'PROBE % % - %', id, CASE WHEN coalesce(ok, false) THEN 'PASS' ELSE 'FAIL' END, descr;
END
$f$;

-- Run a query returning one bigint and compare with the expected value.
CREATE FUNCTION probe.expect_int(id text, stmt text, expected bigint, descr text) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE got bigint;
BEGIN
  EXECUTE stmt INTO got;
  PERFORM probe.check(id, got = expected,
    descr || ' (expected ' || expected || ', got ' || coalesce(got::text, 'NULL') || ')');
EXCEPTION WHEN OTHERS THEN
  PERFORM probe.check(id, false, descr || ' (unexpected error ' || SQLSTATE || ': ' || SQLERRM || ')');
END
$f$;

-- Run a DML statement and compare the affected row count.
CREATE FUNCTION probe.expect_rows(id text, stmt text, expected bigint, descr text) RETURNS void
LANGUAGE plpgsql AS $f$
DECLARE n bigint;
BEGIN
  EXECUTE stmt;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM probe.check(id, n = expected,
    descr || ' (expected ' || expected || ' rows, got ' || n || ')');
EXCEPTION WHEN OTHERS THEN
  PERFORM probe.check(id, false, descr || ' (unexpected error ' || SQLSTATE || ': ' || SQLERRM || ')');
END
$f$;

-- Run a statement that must fail with the given SQLSTATE.
CREATE FUNCTION probe.expect_error(id text, stmt text, expected_state text, descr text) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE stmt;
  PERFORM probe.check(id, false, descr || ' (no error raised)');
EXCEPTION WHEN OTHERS THEN
  PERFORM probe.check(id, SQLSTATE = expected_state,
    descr || ' (expected ' || expected_state || ', got ' || SQLSTATE || ': ' || SQLERRM || ')');
END
$f$;

-- Run a statement that must succeed.
CREATE FUNCTION probe.expect_ok(id text, stmt text, descr text) RETURNS void
LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE stmt;
  PERFORM probe.check(id, true, descr);
EXCEPTION WHEN OTHERS THEN
  PERFORM probe.check(id, false, descr || ' (unexpected error ' || SQLSTATE || ': ' || SQLERRM || ')');
END
$f$;
