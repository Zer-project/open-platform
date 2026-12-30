import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

/**
 * Proves that the module boundary rules in the root eslint.config.js actually fire.
 *
 * Each fixture under ./fixtures is real code that is ignored by normal linting. Here it is
 * linted with `ignore: false` against the real root config, so a rule that is misconfigured,
 * removed, or silently unable to resolve imports makes these tests fail.
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fixturesDir = path.join(repoRoot, 'tests/integration/boundaries/fixtures');

const eslint = new ESLint({ cwd: repoRoot, ignore: false });

async function lintFixture(relativePath: string): Promise<ESLint.LintResult['messages']> {
  const results = await eslint.lintFiles([path.join(fixturesDir, relativePath)]);
  expect(results).toHaveLength(1);
  const [result] = results;
  return result?.messages ?? [];
}

function ruleIds(messages: ESLint.LintResult['messages']): string[] {
  return messages.map((message) => message.ruleId ?? '(no rule)');
}

describe('module boundary enforcement', () => {
  it('accepts a consumer that uses the public entry point of a declared dependency', async () => {
    const messages = await lintFixture('valid-consumer/src/index.ts');

    expect(messages).toEqual([]);
  });

  it('rejects a relative import that reaches into another package', async () => {
    const messages = await lintFixture('violation-relative/src/index.ts');

    expect(messages.filter((message) => message.fatal)).toEqual([]);
    expect(ruleIds(messages)).toContain('import-x/no-relative-packages');
  });

  it('rejects a deep import into a workspace package', async () => {
    const messages = await lintFixture('violation-deep/src/index.ts');

    expect(messages.filter((message) => message.fatal)).toEqual([]);
    expect(ruleIds(messages)).toContain('no-restricted-imports');
  });

  it('rejects an import of a dependency the package does not declare', async () => {
    const messages = await lintFixture('violation-extraneous/src/index.ts');

    expect(messages.filter((message) => message.fatal)).toEqual([]);
    expect(ruleIds(messages)).toContain('import-x/no-extraneous-dependencies');
  });

  it('rejects an import cycle', async () => {
    const messages = await lintFixture('cycle/src/a.ts');

    expect(messages.filter((message) => message.fatal)).toEqual([]);
    expect(ruleIds(messages)).toContain('import-x/no-cycle');
  });
});
