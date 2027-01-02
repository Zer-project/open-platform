/**
 * Validation of the ADR-002 module matrix (docs/architecture/adr/adr-002-module-matrix.json) and of
 * its consistency with the tables in ADR-002.
 *
 * Pure functions: they take text or parsed data and return a list of problems, so the tests can
 * prove that the validator fails on defective input as well as passes on the real files. No
 * dependency beyond the standard library: the JSON is checked with hand-written guards.
 */

export const MODULE_STATUSES = ['mvp', 'planned'] as const;
export const MODULE_KINDS = ['app', 'core'] as const;

/** Every table the v0.1.0 schema is expected to contain (ADR-001, ADR-004, ADR-002 item 6). */
export const TABLE_UNIVERSE = [
  'users',
  'user_sessions',
  'organizations',
  'memberships',
  'projects',
  'plugins',
  'plugin_versions',
  'plugin_installations',
  'plugin_permission_grants',
  'plugin_configs',
  'audit_logs',
] as const;

const AUTHORIZATION_FORBIDDEN_EXTERNAL = ['drizzle-orm', 'pg', 'postgres', 'fastify'] as const;

export interface MatrixModule {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly kind: string;
  readonly package: string | null;
  readonly package_name: string | null;
  readonly milestone: string | null;
  readonly responsibility: string;
  readonly tables: readonly string[];
  readonly depends_on: readonly string[];
  readonly forbidden_dependents: readonly string[];
  readonly forbidden_external: readonly string[];
}

export interface MatrixInfrastructure {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly package: string;
  readonly package_name: string;
  readonly milestone: string;
  readonly depends_on: readonly string[];
}

export interface Matrix {
  readonly schema_version: number;
  readonly adr: string;
  readonly modules: readonly MatrixModule[];
  readonly infrastructure: readonly MatrixInfrastructure[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function shapeProblems(value: unknown): string[] {
  if (!isRecord(value)) {
    return ['matrix: the document must be a JSON object'];
  }
  const problems: string[] = [];
  if (value.schema_version !== 1) {
    problems.push('matrix: schema_version must be 1');
  }
  if (value.adr !== 'ADR-002') {
    problems.push('matrix: adr must be "ADR-002"');
  }

  const checkList = (
    key: 'modules' | 'infrastructure',
    fields: Readonly<Record<string, (field: unknown) => boolean>>,
  ): void => {
    const list = value[key];
    if (!Array.isArray(list)) {
      problems.push(`matrix: ${key} must be an array`);
      return;
    }
    list.forEach((entry: unknown, index) => {
      if (!isRecord(entry)) {
        problems.push(`matrix: ${key}[${String(index)}] must be an object`);
        return;
      }
      const label = typeof entry.id === 'string' ? entry.id : `${key}[${String(index)}]`;
      for (const [field, check] of Object.entries(fields)) {
        if (!check(entry[field])) {
          problems.push(`matrix: ${label}.${field} is missing or has the wrong type`);
        }
      }
    });
  };

  const isString = (field: unknown): boolean => typeof field === 'string' && field !== '';
  checkList('modules', {
    id: isString,
    name: isString,
    status: isString,
    kind: isString,
    package: isStringOrNull,
    package_name: isStringOrNull,
    milestone: isStringOrNull,
    responsibility: isString,
    tables: isStringArray,
    depends_on: isStringArray,
    forbidden_dependents: isStringArray,
    forbidden_external: isStringArray,
  });
  checkList('infrastructure', {
    id: isString,
    name: isString,
    status: isString,
    package: isString,
    package_name: isString,
    milestone: isString,
    depends_on: isStringArray,
  });
  return problems;
}

function findCycle(edges: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];

  const visit = (id: string): string[] | undefined => {
    if (state.get(id) === 'done') {
      return undefined;
    }
    if (state.get(id) === 'visiting') {
      return [...stack.slice(stack.indexOf(id)), id];
    }
    state.set(id, 'visiting');
    stack.push(id);
    for (const next of edges.get(id) ?? []) {
      const cycle = visit(next);
      if (cycle !== undefined) {
        return cycle;
      }
    }
    stack.pop();
    state.set(id, 'done');
    return undefined;
  };

  for (const id of edges.keys()) {
    const cycle = visit(id);
    if (cycle !== undefined) {
      return cycle;
    }
  }
  return undefined;
}

/** Validates the parsed matrix (checks M-1 to M-7). Returns the problems found. */
export function validateMatrix(value: unknown): string[] {
  const shape = shapeProblems(value);
  if (shape.length > 0) {
    return shape;
  }
  const matrix = value as Matrix;
  const problems: string[] = [];
  const statuses: readonly string[] = MODULE_STATUSES;
  const kinds: readonly string[] = MODULE_KINDS;

  // M-2: unique ids, known statuses.
  const nodes = [...matrix.modules, ...matrix.infrastructure];
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) {
      problems.push(`matrix: duplicate id ${node.id}`);
    }
    ids.add(node.id);
    if (!statuses.includes(node.status)) {
      problems.push(`matrix: ${node.id} has unknown status "${node.status}"`);
    }
  }
  const moduleIds = new Set(matrix.modules.map((module) => module.id));
  const moduleById = new Map(matrix.modules.map((module) => [module.id, module]));

  // M-3: package path, package name and milestone agree with kind and status.
  const seenPackages = new Set<string>();
  const seenNames = new Set<string>();
  for (const module of matrix.modules) {
    if (!kinds.includes(module.kind)) {
      problems.push(`matrix: ${module.id} has unknown kind "${module.kind}"`);
    }
    if (module.status === 'planned') {
      if (module.package !== null || module.package_name !== null || module.milestone !== null) {
        problems.push(
          `matrix: planned module ${module.id} must have null package, name and milestone`,
        );
      }
      continue;
    }
    const prefix = module.kind === 'app' ? 'apps/' : 'packages/core/';
    if (module.package?.startsWith(prefix) !== true) {
      problems.push(`matrix: ${module.id} package must start with ${prefix}`);
    }
    if (module.package_name?.startsWith('@open-platform/') !== true) {
      problems.push(`matrix: ${module.id} package_name must start with @open-platform/`);
    }
    if (module.milestone === null || !/^M\d+$/.test(module.milestone)) {
      problems.push(`matrix: ${module.id} milestone must look like M4`);
    }
  }
  for (const infra of matrix.infrastructure) {
    if (
      !infra.package.startsWith('packages/shared/') &&
      !infra.package.startsWith('packages/contracts/')
    ) {
      problems.push(
        `matrix: ${infra.id} package must be under packages/shared/ or packages/contracts/`,
      );
    }
    if (!infra.package_name.startsWith('@open-platform/')) {
      problems.push(`matrix: ${infra.id} package_name must start with @open-platform/`);
    }
    if (!/^M\d+$/.test(infra.milestone)) {
      problems.push(`matrix: ${infra.id} milestone must look like M4`);
    }
  }
  for (const node of nodes) {
    if (node.package !== null) {
      if (seenPackages.has(node.package)) {
        problems.push(`matrix: package path ${node.package} is used twice`);
      }
      seenPackages.add(node.package);
    }
    if (node.package_name !== null) {
      if (seenNames.has(node.package_name)) {
        problems.push(`matrix: package name ${node.package_name} is used twice`);
      }
      seenNames.add(node.package_name);
    }
  }

  // M-4: every referenced id exists, nothing depends on itself, and the graph is acyclic.
  for (const node of nodes) {
    for (const dependency of node.depends_on) {
      if (!ids.has(dependency)) {
        problems.push(`matrix: ${node.id} depends on unknown id ${dependency}`);
      }
      if (dependency === node.id) {
        problems.push(`matrix: ${node.id} depends on itself`);
      }
    }
  }
  for (const module of matrix.modules) {
    for (const forbidden of module.forbidden_dependents) {
      if (!moduleIds.has(forbidden)) {
        problems.push(`matrix: ${module.id} forbids unknown dependent ${forbidden}`);
      }
    }
  }
  const cycle = findCycle(new Map(nodes.map((node) => [node.id, node.depends_on])));
  if (cycle !== undefined) {
    problems.push(`matrix: dependency cycle ${cycle.join(' -> ')}`);
  }

  // M-5: direction rules.
  for (const module of matrix.modules) {
    for (const dependency of module.depends_on) {
      const target = moduleById.get(dependency);
      if (target === undefined) {
        continue;
      }
      if (module.status === 'mvp' && target.status === 'planned') {
        problems.push(`matrix: mvp module ${module.id} depends on planned module ${target.id}`);
      }
      if (target.kind === 'app') {
        problems.push(`matrix: ${module.id} depends on the application ${target.id}`);
      }
      if (target.forbidden_dependents.includes(module.id)) {
        problems.push(
          `matrix: ${target.id} forbids ${module.id} as a dependent, but it depends on it`,
        );
      }
    }
    if (module.status === 'planned') {
      for (const mvp of matrix.modules) {
        if (
          mvp.status === 'mvp' &&
          mvp.kind === 'core' &&
          !module.forbidden_dependents.includes(mvp.id)
        ) {
          problems.push(`matrix: planned module ${module.id} must forbid ${mvp.id} as a dependent`);
        }
      }
    }
  }
  for (const infra of matrix.infrastructure) {
    for (const dependency of infra.depends_on) {
      if (moduleIds.has(dependency)) {
        problems.push(`matrix: infrastructure ${infra.id} depends on module ${dependency}`);
      }
    }
  }

  // M-6: table ownership over a fixed universe.
  const universe: readonly string[] = TABLE_UNIVERSE;
  const owners = new Map<string, string[]>();
  for (const module of matrix.modules) {
    for (const table of module.tables) {
      if (!universe.includes(table)) {
        problems.push(`matrix: ${module.id} owns unknown table ${table}`);
      }
      if (module.status !== 'mvp') {
        problems.push(`matrix: non-mvp module ${module.id} owns table ${table}`);
      }
      owners.set(table, [...(owners.get(table) ?? []), module.id]);
    }
  }
  for (const table of universe) {
    const owning = owners.get(table) ?? [];
    if (owning.length !== 1) {
      problems.push(
        `matrix: table ${table} must have exactly one owner (found ${String(owning.length)})`,
      );
    }
  }

  // M-7: explicit rules.
  const authorization = moduleById.get('authorization');
  if (authorization === undefined) {
    problems.push('matrix: module authorization is missing');
  } else {
    if (authorization.depends_on.includes('shared-database')) {
      problems.push('matrix: authorization must not depend on shared-database');
    }
    for (const external of AUTHORIZATION_FORBIDDEN_EXTERNAL) {
      if (!authorization.forbidden_external.includes(external)) {
        problems.push(`matrix: authorization must forbid importing ${external}`);
      }
    }
  }
  const audit = moduleById.get('audit');
  if (audit === undefined) {
    problems.push('matrix: module audit is missing');
  } else {
    for (const dependency of audit.depends_on) {
      if (moduleIds.has(dependency)) {
        problems.push(`matrix: audit must not depend on module ${dependency}`);
      }
    }
  }
  const identity = moduleById.get('identity');
  const tenancy = moduleById.get('tenancy');
  if (identity === undefined || tenancy === undefined) {
    problems.push('matrix: modules identity and tenancy must both exist');
  } else if (identity.depends_on.includes('tenancy') || tenancy.depends_on.includes('identity')) {
    problems.push('matrix: identity and tenancy must not depend on each other');
  }

  return problems;
}

/** Text of the ADR-002 row cells: `key` tokens in backticks, with `-` meaning empty. */
function backticked(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

/**
 * Check M-8: the module and infrastructure tables in ADR-002 (rows that start with a backticked
 * id and a backticked status) equal the JSON: same ids, status, package, milestone, dependencies
 * and owned tables. Call only with a matrix that already passed `validateMatrix`.
 */
export function validateMatrixAgainstAdr(matrix: Matrix, adrText: string): string[] {
  const problems: string[] = [];
  const rows = new Map<string, string[]>();

  for (const line of adrText.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    const id = /^`([a-z][a-z-]*)`$/.exec(cells[1] ?? '')?.[1];
    const status = /^`(mvp|planned)`$/.exec(cells[2] ?? '')?.[1];
    if (id === undefined || status === undefined) {
      continue;
    }
    if (rows.has(id)) {
      problems.push(`ADR-002 table: ${id} is listed twice`);
    }
    rows.set(id, cells.slice(1));
  }

  const nodes: readonly (MatrixModule | MatrixInfrastructure)[] = [
    ...matrix.modules,
    ...matrix.infrastructure,
  ];
  for (const node of nodes) {
    const cells = rows.get(node.id);
    if (cells === undefined) {
      problems.push(`ADR-002 table: ${node.id} is not listed`);
      continue;
    }
    const [, status = '', packageCell = '', milestoneCell = '', dependsCell = '', tablesCell = ''] =
      cells;
    const tables = 'tables' in node ? node.tables : [];
    if (backticked(status)[0] !== node.status) {
      problems.push(`ADR-002 table: status of ${node.id} differs from the matrix`);
    }
    if ((backticked(packageCell)[0] ?? null) !== node.package) {
      problems.push(`ADR-002 table: package of ${node.id} differs from the matrix`);
    }
    if ((backticked(milestoneCell)[0] ?? null) !== node.milestone) {
      problems.push(`ADR-002 table: milestone of ${node.id} differs from the matrix`);
    }
    if (!sameSet(backticked(dependsCell), node.depends_on)) {
      problems.push(`ADR-002 table: dependencies of ${node.id} differ from the matrix`);
    }
    if (!sameSet(backticked(tablesCell), tables)) {
      problems.push(`ADR-002 table: owned tables of ${node.id} differ from the matrix`);
    }
  }
  for (const id of rows.keys()) {
    if (!nodes.some((node) => node.id === id)) {
      problems.push(`ADR-002 table: ${id} is not in the matrix`);
    }
  }
  return problems;
}
