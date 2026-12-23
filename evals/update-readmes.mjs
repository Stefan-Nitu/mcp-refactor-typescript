/**
 * Puts the results of the last eval run in the READMEs, if it was a full one:
 * every case, with and without the server. run.sh calls this.
 */

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

/** For the main README: the requests that reach into other files */
const highlights = ['rename-file', 'rename-symbol', 'move-symbol'];

const lastRun = readdirSync('evals/cases/results').sort().at(-1);
const { cases, partial, startedAt, suite } = JSON.parse(
  readFileSync(`evals/cases/results/${lastRun}/aggregate-result.json`, 'utf-8'),
);
const folders = readdirSync('evals/cases', { withFileTypes: true }).filter(
  (entry) => entry.isDirectory() && entry.name !== 'results',
);

if (
  partial ||
  suite.ablation !== 'with-without' ||
  cases.length < folders.length
) {
  console.log('Not a full run, so the READMEs stay as they are.');
  process.exit();
}

const average = (runs, key) =>
  runs.reduce((sum, run) => sum + run[key], 0) / runs.length;

const cell = (runs) =>
  [
    `${Math.round(average(runs, 'turns'))} steps`,
    `${Math.round(average(runs, 'durationSeconds'))} s`,
    `$${average(runs, 'costUsd').toFixed(2)}`,
  ].join(', ');

const passed = (arm) => {
  const runs = cases.flatMap(({ arms }) => arms[arm]);
  return `${runs.filter(({ score }) => score === 1).length} of ${runs.length}`;
};

const results = (shown) =>
  [
    '| Request | With the server | Without it |',
    '|---|---|---|',
    ...shown.map(
      ({ promptMarkdown, arms }) =>
        `| ${promptMarkdown} | ${cell(arms.with)} | ${cell(arms.without)} |`,
    ),
    '',
    `Averages of ${cases[0].runsPerCase} runs with \`${suite.modelOverride}\` on ${startedAt.slice(0, 10)}. Of the runs for all ${cases.length} requests, ${passed('with')} passed with the server and ${passed('without')} without it.`,
    '',
  ].join('\n');

const update = (path, shown) => {
  const text = readFileSync(path, 'utf-8');
  const old = /(?<=<!-- evals:start.*-->\n)[^]*(?=<!-- evals:end -->)/;
  // A function, because the results have dollar signs
  writeFileSync(
    path,
    text.replace(old, () => results(shown)),
  );
  console.log(`Updated ${path}`);
};

update(
  'README.md',
  highlights.flatMap((name) => cases.filter((c) => c.name === name)),
);
update('evals/README.md', cases);
