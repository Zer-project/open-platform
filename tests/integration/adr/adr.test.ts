import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  FILE_PATTERN,
  REQUIRED_SECTIONS,
  parseAdr,
  parseIndexRows,
  relativeLinks,
  validateAdr,
  validateEvidenceRefs,
  validateIndex,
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
