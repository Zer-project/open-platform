-- Probe 004 — evidence for ADR-004 (plugin catalog, installation, constraints).
--
-- SCRATCH INSTANCES ONLY. This script DROPS and recreates the database
-- op_probe_004 and the roles op_probe_migrator and op_probe_app. It must be
-- run by a superuser (see README.md).
--
-- Table and column names are illustrative of the constraint PATTERNS that
-- ADR-004 mandates; they are not the v0.1.0 schema, which is defined in M8.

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
DROP ROLE IF EXISTS op_probe_app;
DROP ROLE IF EXISTS op_probe_migrator;
CREATE ROLE op_probe_migrator LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE op_probe_app      LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
CREATE DATABASE op_probe_004 OWNER op_probe_migrator;
REVOKE ALL ON DATABASE op_probe_004 FROM PUBLIC;
GRANT CONNECT ON DATABASE op_probe_004 TO op_probe_app;

\c op_probe_004 :su
DO $$ BEGIN RAISE NOTICE 'SERVER %', version(); END $$;
\ir _helpers.sql

-- Invariant proposed by ADR-004: a foreign key between two tenant-owned tables
-- (both have organization_id) must include organization_id in its columns.
CREATE FUNCTION probe.tenant_fk_violations() RETURNS text[]
LANGUAGE sql STABLE AS $f$
  SELECT coalesce(array_agg(con.conrelid::regclass::text || '.' || con.conname ORDER BY con.conrelid::regclass::text, con.conname), '{}')
  FROM pg_constraint con
  WHERE con.contype = 'f'
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = con.conrelid  AND a.attname = 'organization_id' AND a.attnum > 0 AND NOT a.attisdropped)
    AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = con.confrelid AND a.attname = 'organization_id' AND a.attnum > 0 AND NOT a.attisdropped)
    AND NOT EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = con.conrelid AND a.attname = 'organization_id' AND a.attnum = ANY (con.conkey))
$f$;

-- ---------------------------------------------------------------------------
-- 1. Schema (owner: migrator)
-- ---------------------------------------------------------------------------
\c op_probe_004 op_probe_migrator
CREATE SCHEMA core;
GRANT USAGE ON SCHEMA core TO op_probe_app;

CREATE FUNCTION core.current_org_id() RETURNS uuid LANGUAGE sql STABLE AS
  $f$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $f$;

CREATE TABLE core.organizations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);

-- Global catalog: not tenant-owned, no organization_id, no RLS.
CREATE TABLE core.plugins (
  id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE
);
CREATE TABLE core.plugin_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plugin_id       uuid NOT NULL REFERENCES core.plugins (id),
  version         text NOT NULL,
  manifest        jsonb NOT NULL,
  artifact_digest text NOT NULL CHECK (artifact_digest ~ '^sha256:[0-9a-f]{64}$'),
  yanked_at       timestamptz,
  UNIQUE (plugin_id, version),
  UNIQUE (id, plugin_id)                        -- target of the composite FK below
);

-- Versions are immutable. The only permitted change is yanking, once.
CREATE FUNCTION core.plugin_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'plugin_versions rows cannot be deleted' USING ERRCODE = '23000';
  END IF;
  IF (OLD.id, OLD.plugin_id, OLD.version, OLD.manifest, OLD.artifact_digest)
     IS DISTINCT FROM (NEW.id, NEW.plugin_id, NEW.version, NEW.manifest, NEW.artifact_digest) THEN
    RAISE EXCEPTION 'plugin_versions rows are immutable' USING ERRCODE = '23000';
  END IF;
  IF OLD.yanked_at IS NOT NULL AND NEW.yanked_at IS DISTINCT FROM OLD.yanked_at THEN
    RAISE EXCEPTION 'a yanked version cannot be restored or re-yanked' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END
$f$;
CREATE TRIGGER plugin_versions_guard BEFORE UPDATE OR DELETE ON core.plugin_versions
  FOR EACH ROW EXECUTE FUNCTION core.plugin_versions_guard();

-- Tenant-owned installation.
CREATE TABLE core.plugin_installations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL REFERENCES core.organizations (id),
  plugin_id         uuid NOT NULL,
  plugin_version_id uuid NOT NULL,
  state             text NOT NULL DEFAULT 'installed'
                    CHECK (state IN ('installed', 'enabled', 'disabled')),
  UNIQUE (organization_id, plugin_id),          -- one installation per plugin per tenant
  UNIQUE (id, organization_id),                 -- target of the tenant composite FKs
  FOREIGN KEY (plugin_version_id, plugin_id) REFERENCES core.plugin_versions (id, plugin_id)
);

-- Tenant-owned children: composite FK pins the child to the parent's tenant.
CREATE TABLE core.plugin_permission_grants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  permission      text NOT NULL,
  UNIQUE (installation_id, permission),
  FOREIGN KEY (installation_id, organization_id)
    REFERENCES core.plugin_installations (id, organization_id) ON DELETE CASCADE
);

-- Deliberately naive variant: simple FK on installation_id only.
CREATE TABLE core.plugin_grants_naive (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL REFERENCES core.plugin_installations (id),
  organization_id uuid NOT NULL,
  permission      text NOT NULL
);

CREATE TABLE core.audit_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,                -- no FK: history outlives the installation
  action          text NOT NULL
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plugin_installations', 'plugin_permission_grants', 'plugin_grants_naive'] LOOP
    EXECUTE format('ALTER TABLE core.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE core.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON core.%I USING (organization_id = core.current_org_id()) WITH CHECK (organization_id = core.current_org_id())', t);
  END LOOP;
END $$;
ALTER TABLE core.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.audit_logs FORCE  ROW LEVEL SECURITY;
CREATE POLICY audit_select ON core.audit_logs FOR SELECT USING (organization_id = core.current_org_id());
CREATE POLICY audit_insert ON core.audit_logs FOR INSERT WITH CHECK (organization_id = core.current_org_id());

-- Runtime role: catalog is read-only; tenant tables are DML; audit is append-only.
GRANT SELECT ON core.plugins, core.plugin_versions TO op_probe_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.plugin_installations, core.plugin_permission_grants, core.plugin_grants_naive TO op_probe_app;
GRANT SELECT, INSERT ON core.audit_logs TO op_probe_app;

-- ---------------------------------------------------------------------------
-- 2. Seed. Catalog rows are written by the migrator (platform), never by the app.
--    p1 has v1.0.0 and v1.1.0; p2 has v2.0.0. Org A and org B exist.
--    Org B has p1 v1.0.0 installed (installation iB).
-- ---------------------------------------------------------------------------
INSERT INTO core.organizations (id, name) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Org A'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Org B');
INSERT INTO core.plugins (id, slug) VALUES
  ('a1000000-0000-0000-0000-000000000001', 'p1'),
  ('a2000000-0000-0000-0000-000000000002', 'p2');
INSERT INTO core.plugin_versions (id, plugin_id, version, manifest, artifact_digest) VALUES
  ('b1100000-0000-0000-0000-000000000001', 'a1000000-0000-0000-0000-000000000001', '1.0.0', '{"name":"p1"}',
   'sha256:' || repeat('a', 64)),
  ('b1110000-0000-0000-0000-000000000002', 'a1000000-0000-0000-0000-000000000001', '1.1.0', '{"name":"p1"}',
   'sha256:' || repeat('b', 64)),
  ('b2200000-0000-0000-0000-000000000003', 'a2000000-0000-0000-0000-000000000002', '2.0.0', '{"name":"p2"}',
   'sha256:' || repeat('c', 64));

-- Seeding tenant rows needs a tenant context because the owner is subject to FORCE RLS.
BEGIN;
SELECT set_config('app.org_id', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', true) AS ctx \gset
INSERT INTO core.plugin_installations (id, organization_id, plugin_id, plugin_version_id) VALUES
  ('1b000000-0000-0000-0000-00000000000b', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
   'a1000000-0000-0000-0000-000000000001', 'b1100000-0000-0000-0000-000000000001');
COMMIT;

-- ---------------------------------------------------------------------------
-- 3. Catalog immutability (platform writer = migrator)
-- ---------------------------------------------------------------------------
SELECT probe.expect_error('VER-01', $$UPDATE core.plugin_versions SET manifest = '{"name":"evil"}' WHERE version = '1.0.0'$$, '23000',
  'a published version''s manifest cannot be changed, even by the owner');
SELECT probe.expect_error('VER-02', $$UPDATE core.plugin_versions SET artifact_digest = 'sha256:' || repeat('f', 64) WHERE version = '1.0.0'$$, '23000',
  'a published version''s artifact digest cannot be changed');
SELECT probe.expect_error('VER-03', 'DELETE FROM core.plugin_versions WHERE version = ''2.0.0''', '23000',
  'a published version cannot be deleted');
SELECT probe.expect_error('VER-04', $$INSERT INTO core.plugin_versions (plugin_id, version, manifest, artifact_digest) VALUES ('a2000000-0000-0000-0000-000000000002', '2.1.0', '{}', 'md5:abc')$$, '23514',
  'a malformed artifact digest is rejected by CHECK');
SELECT probe.expect_error('VER-05', $$INSERT INTO core.plugin_versions (plugin_id, version, manifest, artifact_digest) VALUES ('a2000000-0000-0000-0000-000000000002', '2.0.0', '{}', 'sha256:' || repeat('d', 64))$$, '23505',
  'the same (plugin, version) cannot be published twice');
SELECT probe.expect_rows('VER-06', $$UPDATE core.plugin_versions SET yanked_at = now() WHERE version = '1.1.0'$$, 1,
  'a version can be yanked');
SELECT probe.expect_error('VER-07', $$UPDATE core.plugin_versions SET yanked_at = NULL WHERE version = '1.1.0'$$, '23000',
  'a yanked version cannot be restored');
-- Put the catalog back for the remaining probes (trigger forbids un-yank, so use a fresh row).
INSERT INTO core.plugin_versions (id, plugin_id, version, manifest, artifact_digest) VALUES
  ('b1120000-0000-0000-0000-000000000004', 'a1000000-0000-0000-0000-000000000001', '1.2.0', '{"name":"p1"}', 'sha256:' || repeat('e', 64));

-- ---------------------------------------------------------------------------
-- 4. Runtime role vs catalog
-- ---------------------------------------------------------------------------
\c op_probe_004 op_probe_app
SELECT probe.expect_int('CAT-01', 'SELECT count(*) FROM core.plugin_versions', 4,
  'the catalog is readable without any tenant context (global, not tenant-owned)');
SELECT probe.expect_error('CAT-02', $$INSERT INTO core.plugins (slug) VALUES ('evil')$$, '42501',
  'the runtime role cannot publish plugins');
SELECT probe.expect_error('CAT-03', $$UPDATE core.plugin_versions SET manifest = '{}'$$, '42501',
  'the runtime role cannot modify versions');
SELECT probe.expect_error('CAT-04', 'DELETE FROM core.plugin_versions', '42501',
  'the runtime role cannot delete versions');

-- ---------------------------------------------------------------------------
-- 5. Installation constraints (context = org A)
-- ---------------------------------------------------------------------------
BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
SELECT probe.expect_int('INS-01', 'SELECT count(*) FROM core.plugin_installations', 0,
  'org A cannot see org B''s installation');
SELECT probe.expect_rows('INS-02',
  $$INSERT INTO core.plugin_installations (id, organization_id, plugin_id, plugin_version_id)
    VALUES ('1a000000-0000-0000-0000-00000000000a', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            'a1000000-0000-0000-0000-000000000001', 'b1100000-0000-0000-0000-000000000001')$$, 1,
  'org A can install the same global catalog version that org B already installed (no cross-tenant coupling)');
SELECT probe.expect_int('INS-03', $$SELECT count(*) FROM core.plugin_installations WHERE state = 'installed'$$, 1,
  'a new installation starts in state installed');
SELECT probe.expect_error('INS-04',
  $$INSERT INTO core.plugin_installations (organization_id, plugin_id, plugin_version_id)
    VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'a1000000-0000-0000-0000-000000000001', 'b1110000-0000-0000-0000-000000000002')$$, '23505',
  'a second installation of the same plugin in one organization is rejected (UNIQUE organization_id, plugin_id)');
SELECT probe.expect_error('INS-05',
  $$INSERT INTO core.plugin_installations (organization_id, plugin_id, plugin_version_id)
    VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'a2000000-0000-0000-0000-000000000002', 'b1100000-0000-0000-0000-000000000001')$$, '23503',
  'a version that belongs to a different plugin is rejected (composite FK plugin_version_id, plugin_id)');
SELECT probe.expect_error('INS-06',
  $$INSERT INTO core.plugin_installations (organization_id, plugin_id, plugin_version_id, state)
    VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'a2000000-0000-0000-0000-000000000002', 'b2200000-0000-0000-0000-000000000003', 'running')$$, '23514',
  'an unknown state is rejected by CHECK');
SELECT probe.expect_error('INS-07',
  $$INSERT INTO core.plugin_installations (organization_id, plugin_id, plugin_version_id)
    VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'a2000000-0000-0000-0000-000000000002', 'b2200000-0000-0000-0000-000000000003')$$, '42501',
  'installing on behalf of another organization is rejected by RLS WITH CHECK');
SELECT probe.expect_rows('INS-08', $$UPDATE core.plugin_installations SET state = 'enabled'$$, 1,
  'a state change in the active tenant succeeds');
SELECT probe.expect_rows('INS-09', $$UPDATE core.plugin_installations SET state = 'installed'$$, 1,
  'LIMITATION: the database does not enforce state TRANSITIONS (enabled -> installed is accepted); the service layer and its tests own the state machine');
COMMIT;

-- ---------------------------------------------------------------------------
-- 6. Tenant children: simple FK + RLS leaks, composite FK does not
-- ---------------------------------------------------------------------------
BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
SELECT probe.expect_ok('FK-01',
  $$INSERT INTO core.plugin_grants_naive (installation_id, organization_id, permission)
    VALUES ('1b000000-0000-0000-0000-00000000000b', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'storage.read')$$,
  'HOLE: with a simple FK, org A can attach a grant to org B''s installation; RLS does not stop the FK check');
SELECT probe.expect_error('FK-02',
  $$INSERT INTO core.plugin_permission_grants (installation_id, organization_id, permission)
    VALUES ('1b000000-0000-0000-0000-00000000000b', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'storage.read')$$, '23503',
  'with the composite FK (installation_id, organization_id), the same cross-tenant reference is rejected');
SELECT probe.expect_error('FK-03',
  $$INSERT INTO core.plugin_permission_grants (installation_id, organization_id, permission)
    VALUES ('1b000000-0000-0000-0000-00000000000b', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'storage.read')$$, '42501',
  'writing a child row under another organization''s id is rejected by RLS WITH CHECK');
SELECT probe.expect_error('FK-04',
  $$INSERT INTO core.plugin_permission_grants (installation_id, organization_id, permission)
    VALUES ('99999999-9999-9999-9999-999999999999', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'storage.read')$$, '23503',
  'a non-existent installation id gives the SAME error as another tenant''s id, so the FK is not an existence oracle');
SELECT probe.expect_ok('FK-05',
  $$INSERT INTO core.plugin_permission_grants (installation_id, organization_id, permission)
    VALUES ('1a000000-0000-0000-0000-00000000000a', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'storage.read')$$,
  'a grant on the tenant''s own installation succeeds');

-- Uninstall: delete the installation; grants cascade; audit history remains.
SELECT probe.expect_ok('UNI-01',
  $$INSERT INTO core.audit_logs (organization_id, action) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'plugin.uninstalled')$$,
  'the uninstall audit record is written in the same transaction');
SELECT probe.expect_rows('UNI-02', $$DELETE FROM core.plugin_installations WHERE id = '1a000000-0000-0000-0000-00000000000a'$$, 1,
  'uninstall deletes the installation');
SELECT probe.expect_int('UNI-03', 'SELECT count(*) FROM core.plugin_permission_grants', 0,
  'the installation''s grants are removed by the cascade');
SELECT probe.expect_int('UNI-04', 'SELECT count(*) FROM core.audit_logs', 1,
  'the audit record survives the uninstall (no FK from audit_logs)');
COMMIT;

-- The naive FK also couples tenants: org B cannot uninstall while org A's
-- stray child row references B's installation (the audit's C-02 symptom).
BEGIN;
SELECT set_config('app.org_id', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', true) AS ctx \gset
SELECT probe.expect_error('FK-06', $$DELETE FROM core.plugin_installations$$, '23503',
  'HOLE (consequence): org B cannot delete its own installation because org A''s naive child row references it');
ROLLBACK;

-- Clean up org A's stray row, then org B can uninstall.
BEGIN;
SELECT set_config('app.org_id', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true) AS ctx \gset
DELETE FROM core.plugin_grants_naive;
COMMIT;
BEGIN;
SELECT set_config('app.org_id', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', true) AS ctx \gset
SELECT probe.expect_rows('UNI-05', $$DELETE FROM core.plugin_installations$$, 1,
  'with tenant-pinned FKs only, org B can uninstall regardless of what org A installed from the same catalog version');
ROLLBACK;

-- ---------------------------------------------------------------------------
-- 7. Tenant foreign-key invariant
-- ---------------------------------------------------------------------------
\c op_probe_004 op_probe_migrator
SELECT probe.check('INV-03',
  probe.tenant_fk_violations() = ARRAY['core.plugin_grants_naive.plugin_grants_naive_installation_id_fkey'],
  'FK invariant reports exactly the simple FK between tenant tables (got ' || probe.tenant_fk_violations()::text || ')');
DROP TABLE core.plugin_grants_naive;
SELECT probe.check('INV-04', probe.tenant_fk_violations() = '{}',
  'FK invariant is clean once only composite tenant FKs remain (got ' || probe.tenant_fk_violations()::text || ')');
