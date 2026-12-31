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
  /\b(?:C01|ROLE|GUC|RLS|AUD|ORG|MEM|LIM|REC|START|INV|VER|CAT|INS|FK|UNI)-\d{2}\b/g;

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
