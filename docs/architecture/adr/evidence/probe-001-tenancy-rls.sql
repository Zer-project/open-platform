-- Probe 001 — evidence for ADR-001 (tenancy, database roles, Row-Level Security).
--
-- SCRATCH INSTANCES ONLY. This script DROPS and recreates the database
-- op_probe_001 and the roles op_probe_migrator, op_probe_app, op_probe_bypass
-- and op_probe_app_member. It must be run by a superuser (see README.md).
--
-- The probe roles stand in for the roles proposed by ADR-001:
--   op_probe_migrator  -> op_migrator  (owner of the schema, runs migrations)
--   op_probe_app       -> op_app       (runtime role used by the API)
-- Table and column names are illustrative; they are not the v0.1.0 schema.

\set ON_ERROR_STOP on
\set QUIET on
\pset pager off
SET client_min_messages = notice;
\set su :USER

-- ---------------------------------------------------------------------------
-- 0. Fresh cluster objects
-- ---------------------------------------------------------------------------
\c postgres :su
-- Both probes share role names, so every probe database must be gone first.
DROP DATABASE IF EXISTS op_probe_001 WITH (FORCE);
DROP DATABASE IF EXISTS op_probe_004 WITH (FORCE);
DROP ROLE IF EXISTS op_probe_app_member;
DROP ROLE IF EXISTS op_probe_app;
DROP ROLE IF EXISTS op_probe_bypass;
DROP ROLE IF EXISTS op_probe_migrator;

CREATE ROLE op_probe_migrator LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE op_probe_app      LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
CREATE ROLE op_probe_bypass   LOGIN NOSUPERUSER BYPASSRLS;
-- A role that is a MEMBER of the owner role: models a mis-granted app role.
CREATE ROLE op_probe_app_member LOGIN NOSUPERUSER NOBYPASSRLS;
GRANT op_probe_migrator TO op_probe_app_member;

CREATE DATABASE op_probe_001 OWNER op_probe_migrator;
REVOKE ALL ON DATABASE op_probe_001 FROM PUBLIC;
GRANT CONNECT ON DATABASE op_probe_001 TO op_probe_app, op_probe_bypass, op_probe_app_member;

\c op_probe_001 :su
DO $$ BEGIN RAISE NOTICE 'SERVER %', version(); END $$;
\ir _helpers.sql

-- Startup check proposed by ADR-001 (run by the app role against itself).
CREATE FUNCTION probe.role_violations() RETURNS text[]
LANGUAGE sql STABLE AS $f$
  SELECT array_remove(ARRAY[
    CASE WHEN r.rolsuper       THEN 'rolsuper'       END,
    CASE WHEN r.rolbypassrls   THEN 'rolbypassrls'   END,
    CASE WHEN r.rolcreaterole  THEN 'rolcreaterole'  END,
    CASE WHEN r.rolcreatedb    THEN 'rolcreatedb'    END,
    CASE WHEN r.rolreplication THEN 'rolreplication' END,
    CASE WHEN EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
         THEN 'has_role_memberships' END,
    CASE WHEN EXISTS (
           SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE c.relowner = r.oid AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
         THEN 'owns_objects' END
  ], NULL)
  FROM pg_roles r WHERE r.rolname = current_user
$f$;

-- Tenant-table invariant proposed by ADR-001: every table with an
-- organization_id column must have RLS enabled, FORCEd, and >= 1 policy.
CREATE FUNCTION probe.tenant_table_violations() RETURNS text[]
LANGUAGE sql STABLE AS $f$
  SELECT coalesce(array_agg(format('%I.%I', n.nspname, c.relname) ORDER BY n.nspname, c.relname), '{}')
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'organization_id'
                     AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relkind IN ('r', 'p')
    AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity
             AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))
$f$;

-- ---------------------------------------------------------------------------
-- 1. Schema, owned by the migrator role
-- ---------------------------------------------------------------------------
\c op_probe_001 op_probe_migrator
CREATE SCHEMA core;
GRANT USAGE ON SCHEMA core TO op_probe_app, op_probe_bypass, op_probe_app_member;

-- Tenant context accessors. NULLIF is deliberate: after a transaction-local
-- set_config() the setting reads back as '' (not NULL) and '' cannot be cast
-- to uuid (see GUC-02 / GUC-03).
CREATE FUNCTION core.current_org_id() RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $f$;
CREATE FUNCTION core.current_user_id() RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $f$;

-- Global tables (no RLS): identity data is not tenant-owned.
CREATE TABLE core.users (
  id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE
);

-- Tenant root.
CREATE TABLE core.organizations (
  id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);

CREATE TABLE core.memberships (
  organization_id uuid NOT NULL REFERENCES core.organizations (id),
  user_id         uuid NOT NULL REFERENCES core.users (id),
  role            text NOT NULL,
  PRIMARY KEY (organization_id, user_id)
);

CREATE TABLE core.projects (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES core.organizations (id),
  name            text NOT NULL
);

-- No foreign key on organization_id: audit history must survive organization
-- deletion and must never be removed by a cascade.
CREATE TABLE core.audit_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  action          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Deliberately wrong tables, used to demonstrate failure modes.
CREATE TABLE core.projects_naive (          -- policy casts '' to uuid
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL
);
CREATE TABLE core.projects_noforce (        -- RLS enabled but not FORCEd
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL
);
CREATE TABLE core.unprotected_tenant (      -- tenant column, no RLS at all
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL
);
CREATE TABLE core.rec_a (id uuid PRIMARY KEY, b_id uuid);   -- mutually recursive policies
CREATE TABLE core.rec_b (id uuid PRIMARY KEY, a_id uuid);

-- Row-Level Security
ALTER TABLE core.projects      ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.projects      FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON core.projects
  USING      (organization_id = core.current_org_id())
  WITH CHECK (organization_id = core.current_org_id());

ALTER TABLE core.audit_logs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.audit_logs    FORCE  ROW LEVEL SECURITY;
CREATE POLICY audit_select ON core.audit_logs FOR SELECT
  USING (organization_id = core.current_org_id());
CREATE POLICY audit_insert ON core.audit_logs FOR INSERT
  WITH CHECK (organization_id = core.current_org_id());

-- memberships: a user may READ their own rows from any organization (needed
-- by /me); every WRITE is limited to the active organization. The policy
-- never references organizations, so no policy cycle is possible.
ALTER TABLE core.memberships   ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.memberships   FORCE  ROW LEVEL SECURITY;
CREATE POLICY mem_select ON core.memberships FOR SELECT
  USING (organization_id = core.current_org_id() OR user_id = core.current_user_id());
CREATE POLICY mem_insert ON core.memberships FOR INSERT
  WITH CHECK (organization_id = core.current_org_id());
CREATE POLICY mem_update ON core.memberships FOR UPDATE
  USING (organization_id = core.current_org_id())
  WITH CHECK (organization_id = core.current_org_id());
CREATE POLICY mem_delete ON core.memberships FOR DELETE
  USING (organization_id = core.current_org_id());

-- organizations: visible when active, or when the context user is a member.
-- The subquery reads memberships under memberships' own policy, which does
-- not reference organizations (no cycle). An organization can only be
-- created while the active organization equals its own id.
ALTER TABLE core.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.organizations FORCE  ROW LEVEL SECURITY;
CREATE POLICY org_select ON core.organizations FOR SELECT
  USING (id = core.current_org_id()
         OR id IN (SELECT m.organization_id FROM core.memberships m
                   WHERE m.user_id = core.current_user_id()));
CREATE POLICY org_insert ON core.organizations FOR INSERT
  WITH CHECK (id = core.current_org_id());

ALTER TABLE core.projects_naive ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.projects_naive FORCE  ROW LEVEL SECURITY;
CREATE POLICY naive ON core.projects_naive
  USING (organization_id = current_setting('app.org_id', true)::uuid);

ALTER TABLE core.projects_noforce ENABLE ROW LEVEL SECURITY;     -- no FORCE
CREATE POLICY tenant_isolation ON core.projects_noforce
  USING (organization_id = core.current_org_id());

ALTER TABLE core.rec_a ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.rec_b ENABLE ROW LEVEL SECURITY;
CREATE POLICY ra ON core.rec_a USING (EXISTS (SELECT 1 FROM core.rec_b b WHERE b.id = rec_a.b_id));
CREATE POLICY rb ON core.rec_b USING (EXISTS (SELECT 1 FROM core.rec_a a WHERE a.id = rec_b.a_id));

-- Grants for the runtime role: DML only, no DDL, no ownership.
GRANT SELECT                          ON core.users, core.rec_a, core.rec_b, core.projects_naive TO op_probe_app;
GRANT SELECT, INSERT, UPDATE, DELETE  ON core.projects, core.memberships TO op_probe_app;
GRANT SELECT, INSERT                  ON core.organizations TO op_probe_app;
GRANT SELECT, INSERT                  ON core.audit_logs    TO op_probe_app;   -- append-only
GRANT SELECT ON core.projects, core.projects_noforce TO op_probe_bypass;
GRANT SELECT ON core.projects TO op_probe_app_member;

-- The owner is not subject to RLS on the non-FORCE table: seed it directly.
INSERT INTO core.projects_noforce (organization_id) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');

-- ---------------------------------------------------------------------------
-- 2. Seed data (as superuser, which bypasses RLS)
--    org A: projects pA1, pA2; org B: project pB1
--    u1 is a member of A and B; u2 is a member of B only
-- ---------------------------------------------------------------------------
\c op_probe_001 :su
INSERT INTO core.organizations (id, name) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Org A'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Org B');
INSERT INTO core.users (id, email) VALUES
  ('11111111-1111-1111-1111-111111111111', 'u1@example.test'),
  ('22222222-2222-2222-2222-222222222222', 'u2@example.test');
INSERT INTO core.memberships (organization_id, user_id, role) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', 'owner'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '11111111-1111-1111-1111-111111111111', 'member'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', '22222222-2222-2222-2222-222222222222', 'owner');
INSERT INTO core.projects (organization_id, name) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'pA1'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'pA2'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'pB1');
INSERT INTO core.audit_logs (organization_id, action) VALUES
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'seed.b');
INSERT INTO core.projects_naive (organization_id) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
INSERT INTO core.unprotected_tenant (organization_id) VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
INSERT INTO core.rec_a (id, b_id) VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b');
INSERT INTO core.rec_b (id, a_id) VALUES ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000a');

-- ---------------------------------------------------------------------------
-- 3. C-01: who bypasses RLS?  (superuser, BYPASSRLS, non-FORCEd owner)
-- ---------------------------------------------------------------------------
SELECT probe.expect_int('C01-01', 'SELECT count(*) FROM core.projects', 3,
  'superuser reads all tenants without any tenant context (RLS bypassed)');

\c op_probe_001 op_probe_bypass
SELECT probe.expect_int('C01-02', 'SELECT count(*) FROM core.projects', 3,
  'role with BYPASSRLS reads all tenants without tenant context');

\c op_probe_001 op_probe_migrator
SELECT probe.expect_int('C01-03', 'SELECT count(*) FROM core.projects_noforce', 2,
  'table owner bypasses RLS when the table is not FORCEd');
SELECT probe.expect_int('C01-04', 'SELECT count(*) FROM core.projects', 0,
  'table owner is subject to RLS when the table is FORCEd (no context => 0 rows)');

-- ---------------------------------------------------------------------------
-- 4. Runtime role: attributes, privileges, tenant isolation
-- ---------------------------------------------------------------------------
\c op_probe_001 op_probe_app
SELECT probe.check('ROLE-01', probe.role_violations() = '{}',
  'startup check reports no violations for the runtime role (got ' || probe.role_violations()::text || ')');
SELECT probe.check('ROLE-02',
  NOT has_schema_privilege(current_user, 'core', 'CREATE') AND NOT has_schema_privilege(current_user, 'public', 'CREATE'),
  'runtime role cannot create objects in schema core or public');
SELECT probe.expect_error('ROLE-03', 'CREATE TABLE core.evil (id int)', '42501',
  'runtime role cannot run DDL');
SELECT probe.expect_error('ROLE-04', 'ALTER TABLE core.projects DISABLE ROW LEVEL SECURITY', '42501',
  'runtime role cannot disable RLS (not the table owner)');
SELECT probe.expect_error('ROLE-05', 'SET ROLE op_probe_migrator', '42501',
  'runtime role cannot SET ROLE to the owner role');

-- GUC-01 must run before any tenant context was ever set on this connection.
SELECT probe.check('GUC-01', current_setting('app.org_id', true) IS NULL,
  'in a fresh session the unset tenant setting reads as NULL');
SELECT probe.expect_int('RLS-01', 'SELECT count(*) FROM core.projects', 0,
  'no tenant context => no rows visible');

BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
SELECT probe.expect_int('RLS-02', 'SELECT count(*) FROM core.projects', 2,
  'context = org A => only org A projects are visible');
SELECT probe.expect_int('RLS-03', $$SELECT count(*) FROM core.projects WHERE organization_id <> 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'$$, 0,
  'context = org A => no foreign-tenant row is ever returned');
SELECT probe.expect_error('RLS-04',
  $$INSERT INTO core.projects (organization_id, name) VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'x')$$, '42501',
  'cross-tenant INSERT is rejected by WITH CHECK');
SELECT probe.expect_rows('RLS-05',
  $$UPDATE core.projects SET name = 'hijack' WHERE organization_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$, 0,
  'cross-tenant UPDATE affects 0 rows');
SELECT probe.expect_error('RLS-06',
  $$UPDATE core.projects SET organization_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' WHERE name = 'pA1'$$, '42501',
  'moving a row to another tenant is rejected by WITH CHECK');
SELECT probe.expect_rows('RLS-07',
  $$DELETE FROM core.projects WHERE organization_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'$$, 0,
  'cross-tenant DELETE affects 0 rows');
SELECT probe.expect_ok('RLS-08',
  $$INSERT INTO core.projects (organization_id, name) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'pA3')$$,
  'same-tenant INSERT succeeds');
ROLLBACK;

-- row_security = off must not become a bypass for the runtime role.
BEGIN;
SET LOCAL row_security = off;
SELECT probe.expect_error('RLS-09', 'SELECT count(*) FROM core.projects', '42501',
  'SET row_security = off makes the query fail instead of bypassing RLS');
ROLLBACK;

-- Transaction-local context: reads back as '' after the transaction ends.
BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
COMMIT;
SELECT probe.check('GUC-02', current_setting('app.org_id', true) = '',
  'after a transaction-local set_config the setting reads back as the empty string, not NULL');
SELECT probe.expect_error('GUC-03', 'SELECT count(*) FROM core.projects_naive', '22P02',
  'a policy that casts the setting directly to uuid raises 22P02 once the setting is ''''');
SELECT probe.expect_int('GUC-04', 'SELECT count(*) FROM core.projects', 0,
  'the NULLIF-guarded policy fails closed (0 rows) instead of raising');

-- Pooled-connection leakage: session-level settings leak, local ones do not.
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false) AS ctx \gset
SELECT probe.expect_int('GUC-05', 'SELECT count(*) FROM core.projects', 2,
  'a SESSION-level setting survives into later transactions on the same connection (leak risk; forbidden by ADR-001)');
DISCARD ALL;
SELECT probe.expect_int('GUC-06', 'SELECT count(*) FROM core.projects', 0,
  'after DISCARD ALL the leaked context is gone (ADR-001 does not rely on this; it uses transaction-local settings only)');
BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
COMMIT;
SELECT probe.expect_int('GUC-07', 'SELECT count(*) FROM core.projects', 0,
  'a transaction-local setting does not leak into the next transaction');

-- audit_logs is append-only for the runtime role.
BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
SELECT probe.expect_ok('AUD-01',
  $$INSERT INTO core.audit_logs (organization_id, action) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'probe.insert')$$,
  'audit INSERT in the active tenant succeeds');
SELECT probe.expect_error('AUD-02',
  $$INSERT INTO core.audit_logs (organization_id, action) VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'probe.forged')$$, '42501',
  'audit INSERT for another tenant is rejected');
SELECT probe.expect_error('AUD-03', $$UPDATE core.audit_logs SET action = 'tampered'$$, '42501',
  'audit UPDATE is denied (no UPDATE privilege)');
SELECT probe.expect_error('AUD-04', 'DELETE FROM core.audit_logs', '42501',
  'audit DELETE is denied (no DELETE privilege)');
SELECT probe.expect_error('AUD-05', 'TRUNCATE core.audit_logs', '42501',
  'audit TRUNCATE is denied (no TRUNCATE privilege)');
SELECT probe.expect_int('AUD-06', 'SELECT count(*) FROM core.audit_logs', 1,
  'audit SELECT shows only the active tenant (the org B seed row is invisible)');
ROLLBACK;

-- Organization creation: the active organization must equal the new id.
BEGIN;
SELECT set_config('app.org_id', 'cccccccc-cccc-cccc-cccc-cccccccccccc', true) AS ctx \gset
SELECT probe.expect_rows('ORG-01',
  $$INSERT INTO core.organizations (id, name) VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'Org C')$$, 1,
  'an organization can be created when the active organization equals its new id');
SELECT probe.expect_error('ORG-02',
  $$INSERT INTO core.organizations (id, name) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'Org D')$$, '42501',
  'an organization cannot be created under a different active organization');
SELECT probe.expect_ok('ORG-03',
  $$INSERT INTO core.memberships (organization_id, user_id, role) VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc', '22222222-2222-2222-2222-222222222222', 'owner')$$,
  'the creator membership can be inserted in the same transaction');
ROLLBACK;

-- /me style reads: user context only (no active organization).
BEGIN;
SELECT set_config('app.user_id', '11111111-1111-1111-1111-111111111111', true) AS ctx \gset
SELECT probe.expect_int('MEM-01', 'SELECT count(*) FROM core.memberships', 2,
  'user context u1 (no active org) sees exactly u1''s own memberships');
SELECT probe.expect_int('MEM-02', 'SELECT count(*) FROM core.organizations', 2,
  'user context u1 sees exactly the organizations u1 belongs to');
SELECT probe.expect_int('MEM-03', 'SELECT count(*) FROM core.projects', 0,
  'user context alone exposes no tenant data');
ROLLBACK;
BEGIN;
SELECT set_config('app.user_id', '22222222-2222-2222-2222-222222222222', true) AS ctx \gset
SELECT probe.expect_int('MEM-04', 'SELECT count(*) FROM core.organizations', 1,
  'user context u2 sees only the organization u2 belongs to');
ROLLBACK;
-- Reads are broader than writes: a membership of another org cannot be removed.
BEGIN;
SELECT set_config('app.user_id', '11111111-1111-1111-1111-111111111111', true) AS ctx \gset
SELECT set_config('app.org_id',  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx2 \gset
SELECT probe.expect_rows('MEM-05',
  $$DELETE FROM core.memberships WHERE organization_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' AND user_id = '11111111-1111-1111-1111-111111111111'$$, 0,
  'own membership in another organization is readable but not deletable from a different active org');
ROLLBACK;

-- Documented limitation: RLS isolates by CONTEXT organization, not by membership.
BEGIN;
SELECT set_config('app.org_id',  'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
SELECT set_config('app.user_id', '22222222-2222-2222-2222-222222222222', true) AS ctx2 \gset
SELECT probe.expect_int('LIM-01', 'SELECT count(*) FROM core.projects', 2,
  'LIMITATION: u2 is NOT a member of org A, yet context org A still exposes org A rows; the API must verify membership before setting the context');
ROLLBACK;

-- Policy recursion: mutually referencing policies are rejected at query time.
SELECT probe.expect_error('REC-01', 'SELECT count(*) FROM core.rec_a', '42P17',
  'mutually referencing policies raise "infinite recursion detected in policy"');

-- ---------------------------------------------------------------------------
-- 5. Startup check: roles that must be rejected
-- ---------------------------------------------------------------------------
\c op_probe_001 op_probe_app_member
SELECT probe.check('START-01', 'has_role_memberships' = ANY (probe.role_violations()),
  'startup check flags a runtime role that is a member of another role (got ' || probe.role_violations()::text || ')');
BEGIN;
SET LOCAL ROLE op_probe_migrator;
ALTER TABLE core.projects NO FORCE ROW LEVEL SECURITY;
SELECT probe.expect_int('START-02', 'SELECT count(*) FROM core.projects', 3,
  'a member of the owner role can SET ROLE, drop FORCE and read all tenants (why memberships are forbidden)');
ROLLBACK;

\c op_probe_001 op_probe_bypass
SELECT probe.check('START-03', 'rolbypassrls' = ANY (probe.role_violations()),
  'startup check flags BYPASSRLS (got ' || probe.role_violations()::text || ')');

\c op_probe_001 op_probe_migrator
SELECT probe.check('START-04', ARRAY['owns_objects'] <@ probe.role_violations(),
  'startup check flags a runtime role that owns tables (got ' || probe.role_violations()::text || ')');

\c op_probe_001 :su
SELECT probe.check('START-05', 'rolsuper' = ANY (probe.role_violations()),
  'startup check flags a superuser (got ' || probe.role_violations()::text || ')');

-- ---------------------------------------------------------------------------
-- 6. Tenant-table invariant
-- ---------------------------------------------------------------------------
SELECT probe.check('INV-01',
  probe.tenant_table_violations() = ARRAY['core.projects_noforce', 'core.unprotected_tenant'],
  'invariant query reports exactly the non-FORCE table and the unprotected tenant table (got ' || probe.tenant_table_violations()::text || ')');

\c op_probe_001 op_probe_migrator
ALTER TABLE core.projects_noforce FORCE ROW LEVEL SECURITY;
ALTER TABLE core.unprotected_tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.unprotected_tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON core.unprotected_tenant
  USING (organization_id = core.current_org_id()) WITH CHECK (organization_id = core.current_org_id());
SELECT probe.check('INV-02', probe.tenant_table_violations() = '{}',
  'invariant query is clean after FORCE RLS and a policy are added (got ' || probe.tenant_table_violations()::text || ')');
