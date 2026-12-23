/**
 * Tests for evals/update-readmes.mjs, which puts the results of the last eval
 * run in the READMEs.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve(__dirname, '../../evals/update-readmes.mjs');
const readme = (results: string) =>
  `# Title\n\n<!-- evals:start -->\n${results}<!-- evals:end -->\n\nThe rest\n`;

const run = (turns: number, durationSeconds: number, costUsd: number) => ({
  turns,
  durationSeconds,
  costUsd,
  score: 1,
});

/** What the runner writes for three cases, as far as the script reads it */
const fullRun = () => ({
  startedAt: '2026-12-23T19:15:00.000Z',
  partial: false,
  suite: { ablation: 'with-without', modelOverride: 'claude-sonnet-5-6' },
  cases: [
    ['comment-typo', 'Fix the typo.', run(4, 9, 0.06), run(5, 7, 0.06)],
    ['move-symbol', 'Move it.', run(9, 35, 0.139), run(17, 48, 0.161)],
    ['rename-file', 'Rename the file.', run(4, 15, 0.08), run(19, 41, 0.13)],
  ].map(([name, promptMarkdown, withServer, without]) => ({
    name,
    promptMarkdown,
    runsPerCase: 2,
    arms: {
      with: [withServer, { ...(withServer as object), turns: 6 }],
      without: [without, without],
    },
  })),
});

describe('evals/update-readmes.mjs', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'eval-results-'));
    for (const name of ['comment-typo', 'move-symbol', 'rename-file']) {
      await mkdir(join(root, 'evals/cases', name), { recursive: true });
    }
    await writeFile(join(root, 'README.md'), readme('old\n'), 'utf-8');
    await writeFile(join(root, 'evals/README.md'), readme('old\n'), 'utf-8');
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  /** Both READMEs after the script has read this result, and an older one */
  async function readmesAfter(result: object) {
    for (const [time, content] of [
      ['2026-12-22T10-00-00-000Z', {}],
      ['2026-12-23T19-15-00-000Z', result],
    ] as const) {
      const folder = join(root, 'evals/cases/results', time);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, 'aggregate-result.json'),
        JSON.stringify(content),
        'utf-8',
      );
    }
    execFileSync('node', [script], { cwd: root });
    return {
      main: await readFile(join(root, 'README.md'), 'utf-8'),
      evals: await readFile(join(root, 'evals/README.md'), 'utf-8'),
    };
  }

  it('should put the averages of a full run in both READMEs', async () => {
    // Act
    const { main, evals } = await readmesAfter(fullRun());

    // Assert - the main one only has the requests that reach into other files
    const footer =
      'Averages of 2 runs with `claude-sonnet-5-6` on 2026-12-23. Of the runs for all 3 requests, 6 of 6 passed with the server and 6 of 6 without it.\n';
    expect(main).toBe(
      readme(`| Request | With the server | Without it |
|---|---|---|
| Rename the file. | 5 steps, 15 s, $0.08 | 19 steps, 41 s, $0.13 |
| Move it. | 8 steps, 35 s, $0.14 | 17 steps, 48 s, $0.16 |

${footer}`),
    );
    expect(evals).toContain(
      '| Fix the typo. | 5 steps, 9 s, $0.06 | 5 steps, 7 s, $0.06 |\n| Move it.',
    );
    expect(evals).toContain(footer);
  });

  it('should count the runs that failed', async () => {
    // Arrange
    const result = fullRun();
    Object.assign(result.cases[0].arms.with[0], { score: 0.5 });

    // Act
    const { main } = await readmesAfter(result);

    // Assert
    expect(main).toContain('5 of 6 passed with the server and 6 of 6 without');
  });

  it.each([
    ['some of the cases', { cases: fullRun().cases.slice(1) }],
    ['only the server', { suite: { ablation: 'none' } }],
    ['a run that stopped early', { partial: true }],
  ])('should leave the READMEs alone after %s', async (_, change) => {
    // Act
    const { main, evals } = await readmesAfter({ ...fullRun(), ...change });

    // Assert
    expect(main).toBe(readme('old\n'));
    expect(evals).toBe(readme('old\n'));
  });
});
