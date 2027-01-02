import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  TABLE_UNIVERSE,
  validateMatrix,
  validateMatrixAgainstAdr,
  type Matrix,
} from './module-matrix.js';

const adrDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/architecture/adr',
);

interface MutableModule {
  id: string;
  status: string;
  kind: string;
  package: string | null;
  package_name: string | null;
  milestone: string | null;
  tables: string[];
  depends_on: string[];
  forbidden_dependents: string[];
  forbidden_external: string[];
}

interface MutableInfrastructure {
  id: string;
  package: string;
  depends_on: string[];
}

interface MutableMatrix {
  schema_version: number;
  adr: string;
  modules: MutableModule[];
  infrastructure: MutableInfrastructure[];
}

let matrixText = '';
let adrText = '';

beforeAll(async () => {
  matrixText = await readFile(path.join(adrDir, 'adr-002-module-matrix.json'), 'utf8');
  adrText = await readFile(path.join(adrDir, 'adr-002-module-boundaries.md'), 'utf8');
});

const fresh = (): MutableMatrix => JSON.parse(matrixText) as MutableMatrix;

function moduleOf(matrix: MutableMatrix, id: string): MutableModule {
  const found = matrix.modules.find((module) => module.id === id);
  if (found === undefined) {
    throw new Error(`test setup: module ${id} not found`);
  }
  return found;
}

function infrastructureOf(matrix: MutableMatrix, id: string): MutableInfrastructure {
  const found = matrix.infrastructure.find((node) => node.id === id);
  if (found === undefined) {
    throw new Error(`test setup: infrastructure ${id} not found`);
  }
  return found;
}

/** Replace one cell (1-based column after the leading bar) of the table row whose first cell is `id`. */
function editRow(text: string, id: string, column: number, value: string): string {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => line.startsWith(`| \`${id}\``));
  const line = lines[index];
  if (index < 0 || line === undefined) {
    throw new Error(`test setup: no table row for ${id}`);
  }
  const cells = line.split('|');
  cells[column] = ` ${value} `;
  lines[index] = cells.join('|');
  return lines.join('\n');
}

function expectProblem(problems: readonly string[], fragment: string): void {
  expect(problems).toEqual(expect.arrayContaining([expect.stringContaining(fragment)]));
}

describe('ADR-002 module matrix (the real files)', () => {
  it('is valid', () => {
    expect(validateMatrix(fresh())).toEqual([]);
  });

  it('agrees with the tables in ADR-002', () => {
    expect(validateMatrixAgainstAdr(fresh() as unknown as Matrix, adrText)).toEqual([]);
  });

  it('describes exactly ten modules, seven of them mvp', () => {
    const matrix = fresh();

    expect(matrix.modules).toHaveLength(10);
    expect(matrix.modules.filter((module) => module.status === 'mvp')).toHaveLength(7);
  });

  it('assigns every table of the universe to one module', () => {
    const owned = fresh().modules.flatMap((module) => module.tables);

    expect([...owned].sort()).toEqual([...TABLE_UNIVERSE].sort());
  });
});

describe('matrix validator (negative controls)', () => {
  it('M-1 rejects a document that is not an object, a missing field and a wrong type', () => {
    expectProblem(validateMatrix([]), 'must be a JSON object');

    const missing = fresh() as unknown as { modules: Record<string, unknown>[] };
    delete missing.modules[0]?.tables;
    expectProblem(validateMatrix(missing), 'tables is missing or has the wrong type');

    const wrongType = fresh();
    (wrongType.modules[0] as unknown as Record<string, unknown>).depends_on = 'identity';
    expectProblem(validateMatrix(wrongType), 'depends_on is missing or has the wrong type');

    const version = fresh();
    version.schema_version = 2;
    expectProblem(validateMatrix(version), 'schema_version must be 1');
  });

  it('M-2 rejects a duplicate id and an unknown status', () => {
    const duplicate = fresh();
    moduleOf(duplicate, 'audit').id = 'identity';
    expectProblem(validateMatrix(duplicate), 'duplicate id identity');

    const status = fresh();
    moduleOf(status, 'audit').status = 'done';
    expectProblem(validateMatrix(status), 'unknown status "done"');
  });

  it('M-3 rejects a wrong package prefix, a planned module with a package, and a bad milestone', () => {
    const prefix = fresh();
    moduleOf(prefix, 'identity').package = 'packages/shared/identity';
    expectProblem(validateMatrix(prefix), 'identity package must start with packages/core/');

    const planned = fresh();
    moduleOf(planned, 'policy-engine').package = 'packages/core/policy-engine';
    expectProblem(validateMatrix(planned), 'planned module policy-engine must have null');

    const milestone = fresh();
    moduleOf(milestone, 'audit').milestone = 'three';
    expectProblem(validateMatrix(milestone), 'audit milestone must look like M4');

    const infra = fresh();
    infrastructureOf(infra, 'shared-errors').package = 'packages/core/errors';
    expectProblem(validateMatrix(infra), 'shared-errors package must be under');
  });

  it('M-4 rejects an unknown dependency, a self dependency and a cycle', () => {
    const unknown = fresh();
    moduleOf(unknown, 'identity').depends_on.push('nonexistent');
    expectProblem(validateMatrix(unknown), 'depends on unknown id nonexistent');

    const self = fresh();
    moduleOf(self, 'audit').depends_on.push('audit');
    expectProblem(validateMatrix(self), 'audit depends on itself');

    const cycle = fresh();
    infrastructureOf(cycle, 'shared-errors').depends_on.push('shared-database');
    expectProblem(validateMatrix(cycle), 'dependency cycle');

    const forbidden = fresh();
    moduleOf(forbidden, 'audit').forbidden_dependents.push('nonexistent');
    expectProblem(validateMatrix(forbidden), 'forbids unknown dependent nonexistent');
  });

  it('M-5 rejects mvp to planned edges, dependencies on the app, and forbidden dependents', () => {
    const planned = fresh();
    moduleOf(planned, 'registry').depends_on.push('policy-engine');
    expectProblem(
      validateMatrix(planned),
      'mvp module registry depends on planned module policy-engine',
    );

    const app = fresh();
    moduleOf(app, 'audit').depends_on.push('api-gateway');
    expectProblem(validateMatrix(app), 'depends on the application api-gateway');

    const forbidden = fresh();
    moduleOf(forbidden, 'registry').depends_on.push('tenancy');
    expectProblem(validateMatrix(forbidden), 'tenancy forbids registry as a dependent');

    const notForbidden = fresh();
    const policy = moduleOf(notForbidden, 'policy-engine');
    policy.forbidden_dependents = policy.forbidden_dependents.filter((id) => id !== 'identity');
    expectProblem(
      validateMatrix(notForbidden),
      'planned module policy-engine must forbid identity',
    );

    const infra = fresh();
    infrastructureOf(infra, 'shared-errors').depends_on.push('audit');
    expectProblem(validateMatrix(infra), 'infrastructure shared-errors depends on module audit');
  });

  it('M-6 rejects an unowned table, a double owner, an unknown table and a planned owner', () => {
    const unowned = fresh();
    moduleOf(unowned, 'audit').tables = [];
    expectProblem(
      validateMatrix(unowned),
      'table audit_logs must have exactly one owner (found 0)',
    );

    const double = fresh();
    moduleOf(double, 'identity').tables.push('audit_logs');
    expectProblem(validateMatrix(double), 'table audit_logs must have exactly one owner (found 2)');

    const unknown = fresh();
    moduleOf(unknown, 'identity').tables.push('secrets');
    expectProblem(validateMatrix(unknown), 'owns unknown table secrets');

    const plannedOwner = fresh();
    moduleOf(plannedOwner, 'event-dispatcher').tables.push('events');
    expectProblem(
      validateMatrix(plannedOwner),
      'non-mvp module event-dispatcher owns table events',
    );
  });

  it('M-7 rejects an impure authorization, a non-leaf audit and coupled identity and tenancy', () => {
    const database = fresh();
    moduleOf(database, 'authorization').depends_on.push('shared-database');
    expectProblem(validateMatrix(database), 'authorization must not depend on shared-database');

    const external = fresh();
    const authorization = moduleOf(external, 'authorization');
    authorization.forbidden_external = authorization.forbidden_external.filter((id) => id !== 'pg');
    expectProblem(validateMatrix(external), 'authorization must forbid importing pg');

    const audit = fresh();
    moduleOf(audit, 'audit').depends_on.push('identity');
    expectProblem(validateMatrix(audit), 'audit must not depend on module identity');

    const coupled = fresh();
    moduleOf(coupled, 'identity').depends_on.push('tenancy');
    expectProblem(validateMatrix(coupled), 'identity and tenancy must not depend on each other');
  });

  it('M-8 rejects an ADR table that differs from the matrix', () => {
    const matrix = fresh() as unknown as Matrix;

    expectProblem(
      validateMatrixAgainstAdr(matrix, editRow(adrText, 'tenancy', 2, '`planned`')),
      'status of tenancy differs',
    );
    expectProblem(
      validateMatrixAgainstAdr(matrix, editRow(adrText, 'audit', 3, '`packages/core/auditing`')),
      'package of audit differs',
    );
    expectProblem(
      validateMatrixAgainstAdr(matrix, editRow(adrText, 'plugin-manager', 4, '`M11`')),
      'milestone of plugin-manager differs',
    );
    expectProblem(
      validateMatrixAgainstAdr(
        matrix,
        editRow(adrText, 'authorization', 5, '`shared-errors`, `shared-database`'),
      ),
      'dependencies of authorization differ',
    );
    expectProblem(
      validateMatrixAgainstAdr(matrix, editRow(adrText, 'audit', 6, '`audit_events`')),
      'owned tables of audit differ',
    );
    expectProblem(
      validateMatrixAgainstAdr(matrix, adrText.replace(/^\| `policy-engine`.*\n/m, '')),
      'policy-engine is not listed',
    );
    expectProblem(
      validateMatrixAgainstAdr(matrix, `${adrText}\n| \`ghost\` | \`mvp\` | - | - | - | - |\n`),
      'ghost is not in the matrix',
    );
    expectProblem(
      validateMatrixAgainstAdr(matrix, `${adrText}\n| \`audit\` | \`mvp\` | - | - | - | - |\n`),
      'audit is listed twice',
    );
  });
});
