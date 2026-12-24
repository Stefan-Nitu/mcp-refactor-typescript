/**
 * Runs tsr, and saves what it would write instead of writing it. In a process
 * of its own, as tsr can work for a minute and answers nothing in the meantime.
 *
 * Arguments: the file for the changes, the tsconfig.json, the entrypoints
 */

import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { type KeptValue, textForTsr } from './tsr-text.js';

export interface TsrChange {
  path: string;
  /** What is left of the file, or null when all of it goes */
  text: string | null;
  kept: KeptValue[];
}

const [changesFile, configFile, ...entrypoints] = process.argv.slice(2);
const changes: TsrChange[] = [];
const restorers = new Map<string, ReturnType<typeof textForTsr>['restore']>();

// The entry point of tsr exports its types as values, so nothing can load it.
// Its exports map hides the file next to it, which has the function
const entryPoint = createRequire(import.meta.url).resolve('tsr');
const { tsr }: typeof import('tsr') = await import(
  pathToFileURL(join(dirname(entryPoint), 'tsr.js')).href
);

await tsr({
  entrypoints: entrypoints.map((pattern) => new RegExp(pattern)),
  mode: 'write',
  recursive: true,
  configFile,
  system: {
    ...ts.sys,
    readFile: (path, encoding) => {
      const source = ts.sys.readFile(path, encoding);
      if (!source || !/(?<!\.d)\.[cm]?[jt]sx?$/.test(path)) return source;
      const root = process.cwd().replaceAll('\\', '/');
      const { text, restore } = textForTsr(ts, path, source, root);
      restorers.set(path, restore);
      return text;
    },
    writeFile: (path, text) => {
      const restore = restorers.get(path);
      changes.push({ path, ...(restore?.(text) ?? { text, kept: [] }) });
    },
    deleteFile: (path) => {
      changes.push({ path, text: null, kept: [] });
    },
  },
});
writeFileSync(changesFile, JSON.stringify(changes));
