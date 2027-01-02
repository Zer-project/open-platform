/**
 * Structural validation for Architecture Decision Records (docs/architecture/adr).
 *
 * Pure functions: they take text and return a list of problems, so the tests can prove the
 * validator fails on defective input as well as passes on the real documents.
 */

export const STATUSES = ['Proposed', 'Accepted', 'Superseded'] as const;
export type AdrStatus = (typeof STATUSES)[number];

export const REQUIRED_SECTIONS = [
  'Context',
  'Problem',
  'Options',
  'Decision',
  'Consequences',
  'Migration considerations',
  'Verification',
] as const;

export const FILE_PATTERN = /^adr-(\d{3})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/** Probe ids look like `RLS-03` or `C01-02`; ADRs cite them as evidence. */
const PROBE_ID_PATTERN =
  /\b(?:C01|ROLE|GUC|RLS|AUD|ORG|MEM|LIM|REC|START|INV|VER|CAT|INS|FK|UNI|PWD)-\d{2}\b/g;

export interface ParsedAdr {
  readonly file: string;
  readonly number: string | undefined;
  readonly title: string | undefined;
  readonly metadata: ReadonlyMap<string, string>;
  readonly sectionNames: readonly string[];
  readonly sections: ReadonlyMap<string, string>;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export function parseAdr(file: string, text: string): ParsedAdr {
  const lines = text.split('\n');
  const heading = /^# ADR-(\d{3}): (.+)$/.exec(lines[0] ?? '');

  const metadata = new Map<string, string>();
  const sectionNames: string[] = [];
  const sections = new Map<string, string>();
  let current: string | undefined;
  let buffer: string[] = [];

  const flush = (): void => {
    if (current !== undefined) {
      sections.set(current, buffer.join('\n'));
    }
    buffer = [];
  };

  for (const line of lines.slice(1)) {
    const sectionMatch = /^## (.+)$/.exec(line);
    if (sectionMatch?.[1] !== undefined) {
      flush();
      current = sectionMatch[1].trim();
      sectionNames.push(current);
      continue;
    }
    if (current === undefined) {
      const metaMatch = /^- ([A-Za-z]+): (.*)$/.exec(line);
      if (metaMatch?.[1] !== undefined && metaMatch[2] !== undefined) {
        metadata.set(metaMatch[1], metaMatch[2].trim());
      }
    } else {
      buffer.push(line);
    }
  }
  flush();

  return {
    file,
    number: heading?.[1],
    title: heading?.[2]?.trim(),
    metadata,
    sectionNames,
    sections,
  };
}

/** Text of the Decision section before its first `###` subsection (open questions live below). */
function decisionItems(adr: ParsedAdr): string[] {
  const decision = adr.sections.get('Decision') ?? '';
  const head = decision.split(/^### /m)[0] ?? '';
  return head.split('\n').filter((line) => /^\d+\. /.test(line));
}

export function validateAdr(file: string, text: string): string[] {
  const problems: string[] = [];
  const adr = parseAdr(file, text);
  const fileMatch = FILE_PATTERN.exec(file);

  if (fileMatch === null) {
    problems.push(`${file}: file name must match adr-NNN-kebab-case-title.md`);
  }
  if (adr.number === undefined || adr.title === undefined) {
    problems.push(`${file}: first line must be "# ADR-NNN: Title"`);
  } else if (fileMatch?.[1] !== undefined && fileMatch[1] !== adr.number) {
    problems.push(`${file}: heading number ADR-${adr.number} does not match the file name`);
  }

  const status = adr.metadata.get('Status');
  if (status === undefined || !(STATUSES as readonly string[]).includes(status)) {
    problems.push(`${file}: Status must be one of ${STATUSES.join(', ')} (got "${status ?? ''}")`);
  }

  const date = adr.metadata.get('Date');
  if (date === undefined || !isIsoDate(date)) {
    problems.push(`${file}: Date must be a valid YYYY-MM-DD date (got "${date ?? ''}")`);
  }

  for (const key of ['Gate', 'Evidence']) {
    if ((adr.metadata.get(key) ?? '') === '') {
      problems.push(`${file}: metadata "${key}" is required`);
    }
  }

  const accepted = adr.metadata.get('Accepted');
  if (status === 'Accepted') {
    if (accepted === undefined || !isIsoDate(accepted)) {
      problems.push(`${file}: an Accepted ADR needs "- Accepted: YYYY-MM-DD"`);
    } else if (date !== undefined && isIsoDate(date) && accepted < date) {
      problems.push(`${file}: Accepted date ${accepted} is earlier than Date ${date}`);
    }
  } else if (accepted !== undefined) {
    problems.push(`${file}: only an Accepted ADR may have an "Accepted" date`);
  }

  const present = adr.sectionNames.filter((name) =>
    (REQUIRED_SECTIONS as readonly string[]).includes(name),
  );
  if (present.join('|') !== REQUIRED_SECTIONS.join('|')) {
    problems.push(
      `${file}: required sections, in order, are: ${REQUIRED_SECTIONS.join(', ')} (found: ${present.join(', ')})`,
    );
  }

  const items = decisionItems(adr);
  if (items.length === 0) {
    problems.push(`${file}: the Decision section needs numbered decision items`);
  }
  for (const item of items) {
    if (!/`\[(?:OWNER|PROPOSED-DETAIL)\]`/.test(item)) {
      problems.push(
        `${file}: decision item lacks an [OWNER] or [PROPOSED-DETAIL] tag: ${item.slice(0, 60)}`,
      );
    }
  }

  if (!/negative tests/i.test(adr.sections.get('Verification') ?? '')) {
    problems.push(
      `${file}: Verification must list the negative tests the implementing milestone adds`,
    );
  }

  return problems;
}

/** Every probe id cited in the ADR must have a recorded PASS line in the results. */
export function validateEvidenceRefs(
  file: string,
  text: string,
  recordedResults: string,
): string[] {
  const cited = new Set(text.match(PROBE_ID_PATTERN) ?? []);
  const problems: string[] = [];
  for (const id of [...cited].sort()) {
    if (!new RegExp(`^PROBE ${id} PASS `, 'm').test(recordedResults)) {
      problems.push(`${file}: cites probe ${id}, which has no recorded PASS result`);
    }
  }
  return problems;
}

export interface IndexRow {
  readonly number: string;
  readonly file: string;
  readonly title: string;
  readonly status: string;
}

export function parseIndexRows(indexText: string): IndexRow[] {
  const rows: IndexRow[] = [];
  for (const line of indexText.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    const link = /^\[ADR-(\d{3})\]\(([^)]+)\)$/.exec(cells[1] ?? '');
    if (link?.[1] !== undefined && link[2] !== undefined) {
      rows.push({ number: link[1], file: link[2], title: cells[2] ?? '', status: cells[3] ?? '' });
    }
  }
  return rows;
}

/** The index must list exactly the ADR files, with the title and status each file declares. */
export function validateIndex(indexText: string, adrs: readonly ParsedAdr[]): string[] {
  const problems: string[] = [];
  const rows = parseIndexRows(indexText);

  for (const adr of adrs) {
    const row = rows.find((candidate) => candidate.file === adr.file);
    if (row === undefined) {
      problems.push(`index: ${adr.file} is not listed`);
      continue;
    }
    if (row.title !== adr.title) {
      problems.push(
        `index: title of ${adr.file} is "${row.title}", file says "${adr.title ?? ''}"`,
      );
    }
    if (row.status !== adr.metadata.get('Status')) {
      problems.push(
        `index: status of ${adr.file} is "${row.status}", file says "${adr.metadata.get('Status') ?? ''}"`,
      );
    }
  }
  for (const row of rows) {
    if (!adrs.some((adr) => adr.file === row.file)) {
      problems.push(`index: lists ${row.file}, which does not exist`);
    }
  }
  return problems;
}

/** Relative Markdown link targets (anchors stripped), excluding absolute URLs and pure anchors. */
export function relativeLinks(text: string): string[] {
  const targets: string[] = [];
  for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = match[1]?.split('#')[0];
    if (target !== undefined && target !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      targets.push(target);
    }
  }
  return targets;
}

// ---------------------------------------------------------------------------------------------
// ADR-003 structured content (identity: password hashing and sessions)
// ---------------------------------------------------------------------------------------------

const FENCE = '`'.repeat(3);

export const PASSWORD_IMPLEMENTATIONS = ['node-builtin', 'npm-argon2'] as const;
export const SAME_SITE_VALUES = ['Lax', 'Strict'] as const;
export const CSRF_MODES = ['token', 'origin-check'] as const;
export const CORS_MODES = ['same-origin-only', 'allowlist'] as const;

export const REQUIRED_KNOWN_LIMITATIONS = [
  'KL-TOKENS',
  'KL-OIDC',
  'KL-ENUM',
  'KL-MFA',
  'KL-RATELIMIT',
  'KL-REGISTRATION',
] as const;

export const REQUIRED_NEGATIVE_TESTS = [
  'NT-LOGIN-WRONG-PASSWORD',
  'NT-SESSION-EXPIRED',
  'NT-SESSION-REVOKED',
  'NT-CSRF',
  'NT-RATE-LIMIT',
  'NT-ENUM-LOGIN',
  'NT-COOKIE-ATTRS',
  'NT-LOG-REDACTION',
  'NT-MALFORMED-HASH',
  'NT-NO-SYNC-HASH',
] as const;

/** The `key: value` lines of a fenced block whose info string is `name`, or undefined. */
export function fencedKeyValues(text: string, name: string): Map<string, string> | undefined {
  const match = new RegExp(`^${FENCE}${name}\n([\\s\\S]*?)\n${FENCE}$`, 'm').exec(text);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const values = new Map<string, string>();
  for (const line of match[1].split('\n')) {
    const pair = /^([a-z_]+): (.*)$/.exec(line);
    if (pair?.[1] !== undefined && pair[2] !== undefined) {
      values.set(pair[1], pair[2].trim());
    }
  }
  return values;
}

const PHC_EXAMPLE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/;

/**
 * The `password-storage` block must match what the probe recorded, and the built-in
 * implementation is allowed only when the recorded stability observation says Stable.
 */
export function validatePasswordStorage(
  file: string,
  text: string,
  recordedResults: string,
): string[] {
  const block = fencedKeyValues(text, 'password-storage');
  if (block === undefined) {
    return [`${file}: missing a "password-storage" block`];
  }
  const problems: string[] = [];
  const get = (key: string): string => block.get(key) ?? '';

  if (get('algorithm') !== 'argon2id') {
    problems.push(`${file}: password-storage algorithm must be argon2id`);
  }
  if (get('encoding') !== 'phc') {
    problems.push(`${file}: password-storage encoding must be phc`);
  }
  if (get('hashing_api') !== 'async') {
    problems.push(
      `${file}: password-storage hashing_api must be async (no sync hashing in server code)`,
    );
  }
  const implementation = get('implementation');
  if (!(PASSWORD_IMPLEMENTATIONS as readonly string[]).includes(implementation)) {
    problems.push(
      `${file}: password-storage implementation must be one of ${PASSWORD_IMPLEMENTATIONS.join(', ')}`,
    );
  }

  const params =
    /^OBSERVATION PARAMS memory_kib=(\d+) passes=(\d+) parallelism=(\d+) tag_length=\d+$/m.exec(
      recordedResults,
    );
  if (params?.[1] === undefined || params[2] === undefined || params[3] === undefined) {
    problems.push(`${file}: the recorded results have no "OBSERVATION PARAMS" line`);
  } else {
    const recorded = { memory_kib: params[1], passes: params[2], parallelism: params[3] };
    for (const [key, value] of Object.entries(recorded)) {
      if (get(key) !== value) {
        problems.push(
          `${file}: password-storage ${key} is "${get(key)}" but the probe recorded ${value}`,
        );
      }
    }
    const example = PHC_EXAMPLE.exec(get('example'));
    if (example === null) {
      problems.push(`${file}: password-storage example is not an Argon2id PHC string`);
    } else if (
      example[1] !== recorded.memory_kib ||
      example[2] !== recorded.passes ||
      example[3] !== recorded.parallelism
    ) {
      problems.push(`${file}: password-storage example parameters differ from the recorded ones`);
    }
  }

  const stability =
    /^OBSERVATION STABILITY .*source=(\S+) .*retrieved=(\S+) .*effective=(\S+)$/m.exec(
      recordedResults,
    );
  if (stability?.[1] === undefined || stability[2] === undefined || stability[3] === undefined) {
    problems.push(
      `${file}: the recorded results have no "OBSERVATION STABILITY" line with source, retrieved and effective`,
    );
  } else if (implementation === 'node-builtin' && stability[3] !== 'Stable') {
    problems.push(
      `${file}: node-builtin is allowed only when the recorded stability is Stable (got ${stability[3]})`,
    );
  }

  return problems;
}

/** The `cookie-and-csrf` block must pick allowed values; origin-check needs a stated rationale. */
export function validateCookieAndCsrf(file: string, text: string): string[] {
  const block = fencedKeyValues(text, 'cookie-and-csrf');
  if (block === undefined) {
    return [`${file}: missing a "cookie-and-csrf" block`];
  }
  const problems: string[] = [];
  const get = (key: string): string => block.get(key) ?? '';

  if (!(SAME_SITE_VALUES as readonly string[]).includes(get('same_site'))) {
    problems.push(
      `${file}: cookie-and-csrf same_site must be one of ${SAME_SITE_VALUES.join(', ')}`,
    );
  }
  if (get('secure') !== 'true') {
    problems.push(`${file}: cookie-and-csrf secure must be true`);
  }
  if (get('http_only') !== 'true') {
    problems.push(`${file}: cookie-and-csrf http_only must be true`);
  }
  if (!(CSRF_MODES as readonly string[]).includes(get('csrf'))) {
    problems.push(`${file}: cookie-and-csrf csrf must be one of ${CSRF_MODES.join(', ')}`);
  }
  if (!(CORS_MODES as readonly string[]).includes(get('cors'))) {
    problems.push(`${file}: cookie-and-csrf cors must be one of ${CORS_MODES.join(', ')}`);
  }
  if (get('csrf') === 'origin-check' && get('csrf_rationale') === '') {
    problems.push(`${file}: cookie-and-csrf csrf_rationale is required when csrf is origin-check`);
  }
  return problems;
}

/** Presence checks only: the `Known limitations` section must name every required limitation. */
export function validateKnownLimitations(file: string, text: string): string[] {
  const section = parseAdr(file, text).sections.get('Known limitations');
  if (section === undefined) {
    return [`${file}: missing a "Known limitations" section`];
  }
  const problems: string[] = [];
  for (const id of REQUIRED_KNOWN_LIMITATIONS) {
    if (!section.includes(id)) {
      problems.push(`${file}: Known limitations does not mention ${id}`);
    }
  }
  const registration = section.split('\n').find((line) => line.includes('KL-REGISTRATION')) ?? '';
  if (!registration.includes('REGISTRATION_ENABLED=false')) {
    problems.push(
      `${file}: KL-REGISTRATION must tell public deployments to set REGISTRATION_ENABLED=false`,
    );
  }
  return problems;
}

/** Presence checks only: Verification must list every required negative-test id. */
export function validateNegativeTestIds(file: string, text: string): string[] {
  const section = parseAdr(file, text).sections.get('Verification') ?? '';
  return REQUIRED_NEGATIVE_TESTS.filter((id) => !section.includes(id)).map(
    (id) => `${file}: Verification does not list ${id}`,
  );
}

export function validateIdentityAdr(file: string, text: string, recordedResults: string): string[] {
  return [
    ...validatePasswordStorage(file, text, recordedResults),
    ...validateCookieAndCsrf(file, text),
    ...validateKnownLimitations(file, text),
    ...validateNegativeTestIds(file, text),
  ];
}
