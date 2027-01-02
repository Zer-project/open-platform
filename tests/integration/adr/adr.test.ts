import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  FILE_PATTERN,
  REQUIRED_SECTIONS,
  parseAdr,
  parseIndexRows,
  relativeLinks,
  validateAdr,
  validateCookieAndCsrf,
  validateEvidenceRefs,
  validateIdentityAdr,
  validateIndex,
  validateKnownLimitations,
  validateNegativeTestIds,
  validatePasswordStorage,
} from './validate.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const adrDir = path.join(repoRoot, 'docs/architecture/adr');
const resultsDir = path.join(adrDir, 'evidence/results');

async function readText(...segments: string[]): Promise<string> {
  return readFile(path.join(...segments), 'utf8');
}

async function loadAdrFiles(): Promise<string[]> {
  const entries = await readdir(adrDir);
  return entries.filter((name) => /^adr-.*\.md$/.test(name)).sort();
}

async function loadRecordedResults(): Promise<string> {
  const names = (await readdir(resultsDir)).filter((name) => name.endsWith('.out.txt')).sort();
  const texts = await Promise.all(names.map((name) => readText(resultsDir, name)));
  return texts.join('\n');
}

const VALID_ADR = `# ADR-123: Example

- Status: Proposed
- Date: 2026-12-31
- Gate: before M99
- Evidence: none

## Context

## Problem

## Options

## Decision

1. \`[OWNER]\` Something decided.

## Consequences

## Migration considerations

## Verification

Negative tests: none yet.
`;

describe('ADR documents', () => {
  it('every ADR file is structurally valid', async () => {
    const files = await loadAdrFiles();
    expect(files.length).toBeGreaterThan(0);

    const problems: string[] = [];
    for (const file of files) {
      problems.push(...validateAdr(file, await readText(adrDir, file)));
    }

    expect(problems).toEqual([]);
  });

  it('has unique ADR numbers', async () => {
    const files = await loadAdrFiles();
    const numbers = files.map((file) => FILE_PATTERN.exec(file)?.[1]);

    expect(numbers.every((number) => number !== undefined)).toBe(true);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it('keeps the index in sync with the files', async () => {
    const files = await loadAdrFiles();
    const adrs = await Promise.all(
      files.map(async (file) => parseAdr(file, await readText(adrDir, file))),
    );

    expect(validateIndex(await readText(adrDir, 'README.md'), adrs)).toEqual([]);
  });

  it('only cites probes that have a recorded PASS result', async () => {
    const recorded = await loadRecordedResults();
    const problems: string[] = [];
    for (const file of await loadAdrFiles()) {
      problems.push(...validateEvidenceRefs(file, await readText(adrDir, file), recorded));
    }

    expect(problems).toEqual([]);
  });

  it('has no recorded probe failure', async () => {
    const recorded = await loadRecordedResults();

    expect(recorded).toMatch(/^PROBE .* PASS /m);
    expect(recorded).not.toMatch(/^PROBE .* FAIL /m);
  });

  it('links only to files that exist', async () => {
    const markdownFiles = [
      'README.md',
      'TEMPLATE.md',
      'evidence/README.md',
      '../../roadmap/checkpoints.md',
      ...(await loadAdrFiles()),
    ];
    const missing: string[] = [];
    for (const file of markdownFiles) {
      const text = await readText(adrDir, file);
      for (const target of relativeLinks(text)) {
        const resolved = path.resolve(path.dirname(path.join(adrDir, file)), target);
        try {
          await access(resolved);
        } catch {
          missing.push(`${file} -> ${target}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('records checkpoints CP-1 to CP-4 with trigger, action and source', async () => {
    const text = await readText(repoRoot, 'docs/roadmap/checkpoints.md');
    const sections = text.split(/^## /m).filter((section) => /^CP-\d/.test(section));

    expect(sections.map((section) => section.slice(0, 4))).toEqual([
      'CP-1',
      'CP-2',
      'CP-3',
      'CP-4',
    ]);
    for (const section of sections) {
      expect(section).toMatch(/\*\*Trigger:\*\*/);
      expect(section).toMatch(/\*\*Action:\*\*/);
      expect(section).toMatch(/\*\*Source:\*\*/);
    }
  });

  it('ADR-003 carries the structured content its decisions depend on', async () => {
    const file = (await loadAdrFiles()).find((name) => name.startsWith('adr-003-'));

    expect(file).toBeDefined();
    expect(
      validateIdentityAdr(
        file ?? '',
        await readText(adrDir, file ?? ''),
        await loadRecordedResults(),
      ),
    ).toEqual([]);
  });

  it('keeps the template aligned with the required sections', async () => {
    const template = await readText(adrDir, 'TEMPLATE.md');
    const names = parseAdr('TEMPLATE.md', template.replace('# ADR-NNN', '# ADR-000')).sectionNames;

    expect(names).toEqual([...REQUIRED_SECTIONS]);
  });
});

describe('ADR validator (negative controls)', () => {
  it('accepts a well-formed ADR', () => {
    expect(validateAdr('adr-123-example.md', VALID_ADR)).toEqual([]);
  });

  it('rejects an Accepted ADR without an accepted date', () => {
    const text = VALID_ADR.replace('Status: Proposed', 'Status: Accepted');

    expect(validateAdr('adr-123-example.md', text)).toEqual([
      expect.stringContaining('needs "- Accepted: YYYY-MM-DD"'),
    ]);
  });

  it('accepts an Accepted ADR that has a date, and rejects a date on a Proposed ADR', () => {
    const accepted = VALID_ADR.replace('Status: Proposed', 'Status: Accepted').replace(
      '- Gate:',
      '- Accepted: 2027-01-02\n- Gate:',
    );
    const proposedWithDate = VALID_ADR.replace('- Gate:', '- Accepted: 2027-01-02\n- Gate:');

    expect(validateAdr('adr-123-example.md', accepted)).toEqual([]);
    expect(validateAdr('adr-123-example.md', proposedWithDate)).toEqual([
      expect.stringContaining('only an Accepted ADR'),
    ]);
  });

  it('rejects an unknown status, a bad date and a mismatched file name', () => {
    const text = VALID_ADR.replace('Status: Proposed', 'Status: Maybe').replace(
      '2026-12-31',
      '2026-13-45',
    );
    const problems = validateAdr('adr-124-example.md', text);

    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Status must be one of'),
        expect.stringContaining('Date must be a valid'),
        expect.stringContaining('does not match the file name'),
      ]),
    );
  });

  it('rejects a missing or misordered required section', () => {
    const missing = VALID_ADR.replace('## Problem\n\n', '');
    const swapped = VALID_ADR.replace('## Context', '## Options').replace(
      '## Options\n\n## Decision',
      '## Context\n\n## Decision',
    );

    expect(validateAdr('adr-123-example.md', missing)).toEqual([
      expect.stringContaining('required sections'),
    ]);
    expect(validateAdr('adr-123-example.md', swapped)).toEqual([
      expect.stringContaining('required sections'),
    ]);
  });

  it('rejects an untagged decision item', () => {
    const text = VALID_ADR.replace('1. `[OWNER]` Something decided.', '1. Something decided.');

    expect(validateAdr('adr-123-example.md', text)).toEqual([
      expect.stringContaining('lacks an [OWNER] or [PROPOSED-DETAIL] tag'),
    ]);
  });

  it('rejects a Verification section without negative tests', () => {
    const text = VALID_ADR.replace('Negative tests: none yet.', 'All good.');

    expect(validateAdr('adr-123-example.md', text)).toEqual([
      expect.stringContaining('negative tests'),
    ]);
  });

  it('detects an index that is out of sync', () => {
    const adr = parseAdr('adr-123-example.md', VALID_ADR);
    const index = '| [ADR-123](adr-123-example.md) | Wrong title | Accepted | before M99 |';

    expect(parseIndexRows(index)).toHaveLength(1);
    expect(validateIndex(index, [adr])).toEqual([
      expect.stringContaining('title of adr-123-example.md'),
      expect.stringContaining('status of adr-123-example.md'),
    ]);
    expect(validateIndex('', [adr])).toEqual([expect.stringContaining('is not listed')]);
    expect(validateIndex(index, [])).toEqual([expect.stringContaining('does not exist')]);
  });

  it('detects a cited probe without a recorded PASS', () => {
    const recorded = 'PROBE RLS-01 PASS - ok\nPROBE RLS-02 FAIL - broken';

    expect(validateEvidenceRefs('a.md', 'see RLS-01', recorded)).toEqual([]);
    expect(validateEvidenceRefs('a.md', 'see RLS-02 and RLS-99', recorded)).toEqual([
      expect.stringContaining('RLS-02'),
      expect.stringContaining('RLS-99'),
    ]);
  });
});

describe('ADR-003 validators (negative controls)', () => {
  let adr = '';
  let recorded = '';

  beforeAll(async () => {
    const file = (await loadAdrFiles()).find((name) => name.startsWith('adr-003-')) ?? '';
    adr = await readText(adrDir, file);
    recorded = await loadRecordedResults();
  });

  /** Replace `from` by `to`; a missing `from` is a broken test, not a passing one. */
  function mutate(text: string, from: string, to: string): string {
    if (!text.includes(from)) {
      throw new Error(`test setup: "${from}" not found`);
    }
    return text.replace(from, to);
  }

  const problemsOf = (problems: readonly string[], fragment: string): void => {
    expect(problems).toEqual(expect.arrayContaining([expect.stringContaining(fragment)]));
  };

  it('accepts the real ADR-003', () => {
    expect(validateIdentityAdr('adr-003-x.md', adr, recorded)).toEqual([]);
  });

  it('EXT-1 treats a PWD probe id as evidence that needs a recorded PASS', () => {
    expect(validateEvidenceRefs('a.md', 'see PWD-01', 'PROBE PWD-01 PASS - ok')).toEqual([]);
    expect(validateEvidenceRefs('a.md', 'see PWD-99', 'PROBE PWD-01 PASS - ok')).toEqual([
      expect.stringContaining('PWD-99'),
    ]);
  });

  it('EXT-2 rejects a password-storage block that is missing, wrong, or disagrees with the probe', () => {
    problemsOf(
      validatePasswordStorage('a.md', 'nothing', recorded),
      'missing a "password-storage" block',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'algorithm: argon2id', 'algorithm: argon2i'),
        recorded,
      ),
      'algorithm must be argon2id',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'hashing_api: async', 'hashing_api: sync'),
        recorded,
      ),
      'hashing_api must be async',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'memory_kib: 19456', 'memory_kib: 4096'),
        recorded,
      ),
      'memory_kib is "4096" but the probe recorded 19456',
    );
    problemsOf(
      validatePasswordStorage('a.md', mutate(adr, 'encoding: phc', 'encoding: bcrypt'), recorded),
      'encoding must be phc',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'implementation: node-builtin', 'implementation: homemade'),
        recorded,
      ),
      'implementation must be one of',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'example: $argon2id$v=19$m=19456', 'example: $argon2id$v=19$m=4096'),
        recorded,
      ),
      'example parameters differ',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'example: $argon2id', 'example: $bcrypt'),
        recorded,
      ),
      'example is not an Argon2id PHC string',
    );
  });

  it('EXT-3 allows the built-in implementation only when the recorded stability is Stable', () => {
    const experimental = mutate(recorded, 'effective=Stable', 'effective=Experimental');

    problemsOf(validatePasswordStorage('a.md', adr, experimental), 'node-builtin is allowed only');
    expect(
      validatePasswordStorage(
        'a.md',
        mutate(adr, 'implementation: node-builtin', 'implementation: npm-argon2'),
        experimental,
      ),
    ).toEqual([]);
    problemsOf(
      validatePasswordStorage(
        'a.md',
        adr,
        mutate(recorded, 'OBSERVATION STABILITY', 'OBSERVATION NOTHING'),
      ),
      'no "OBSERVATION STABILITY" line',
    );
    problemsOf(
      validatePasswordStorage(
        'a.md',
        adr,
        mutate(recorded, 'OBSERVATION PARAMS', 'OBSERVATION NOPARAMS'),
      ),
      'no "OBSERVATION PARAMS" line',
    );
  });

  it('EXT-4 rejects a cookie-and-csrf block with a disallowed choice or no rationale', () => {
    problemsOf(validateCookieAndCsrf('a.md', 'nothing'), 'missing a "cookie-and-csrf" block');
    problemsOf(
      validateCookieAndCsrf('a.md', mutate(adr, 'same_site: Strict', 'same_site: None')),
      'same_site must be one of',
    );
    problemsOf(
      validateCookieAndCsrf('a.md', mutate(adr, 'secure: true', 'secure: false')),
      'secure must be true',
    );
    problemsOf(
      validateCookieAndCsrf('a.md', mutate(adr, 'http_only: true', 'http_only: false')),
      'http_only must be true',
    );
    problemsOf(
      validateCookieAndCsrf('a.md', mutate(adr, 'csrf: origin-check', 'csrf: none')),
      'csrf must be one of',
    );
    problemsOf(
      validateCookieAndCsrf('a.md', mutate(adr, 'cors: same-origin-only', 'cors: wildcard')),
      'cors must be one of',
    );
    problemsOf(
      validateCookieAndCsrf('a.md', adr.replace(/^csrf_rationale: .*$/m, 'csrf_rationale: ')),
      'csrf_rationale is required',
    );
    expect(
      validateCookieAndCsrf(
        'a.md',
        mutate(adr, 'csrf: origin-check', 'csrf: token').replace(
          /^csrf_rationale: .*$/m,
          'csrf_rationale: ',
        ),
      ),
    ).toEqual([]);
  });

  it('EXT-5 rejects a Known limitations section that lacks a required limitation', () => {
    problemsOf(
      validateKnownLimitations('a.md', 'nothing'),
      'missing a "Known limitations" section',
    );
    for (const id of [
      'KL-TOKENS',
      'KL-OIDC',
      'KL-ENUM',
      'KL-MFA',
      'KL-RATELIMIT',
      'KL-REGISTRATION',
    ]) {
      const start = adr.indexOf('## Known limitations');
      const end = adr.indexOf('## Consequences');
      const section = adr.slice(start, end).replaceAll(id, 'KL-REMOVED');
      problemsOf(
        validateKnownLimitations('a.md', adr.slice(0, start) + section + adr.slice(end)),
        `does not mention ${id}`,
      );
    }
    problemsOf(
      validateKnownLimitations(
        'a.md',
        mutate(adr, 'REGISTRATION_ENABLED=false', 'REGISTRATION_ENABLED=true'),
      ),
      'must tell public deployments to set REGISTRATION_ENABLED=false',
    );
  });

  it('EXT-6 rejects a Verification section that lacks a required negative test', () => {
    for (const id of [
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
    ]) {
      const start = adr.indexOf('## Verification');
      const mutated = adr.slice(0, start) + adr.slice(start).replaceAll(`${id}\``, 'REMOVED`');
      problemsOf(validateNegativeTestIds('a.md', mutated), `Verification does not list ${id}`);
    }
  });
});
