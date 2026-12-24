import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { bullets } from './bullets.js';

const execFileAsync = promisify(execFile);

const MAX_LISTED = 10;
const MAX_LENGTH = 150;

/**
 * Says where the git repository still has names that a rename or move has
 * changed: in docs and config, in other packages of a monorepo, and wherever
 * else tsserver does not look. Outside a repository it says nothing. `known` has
 * the files to leave out, and lines of files as path:line.
 */
export async function describeMentions(
  names: string[],
  folder: string,
  known: string[] = [],
): Promise<string> {
  if (names.length === 0) return '';
  const output = await execFileAsync(
    'git',
    [
      ...['-C', folder, 'grep', '--untracked', '-nIwFz'],
      ...names.flatMap((name) => ['-e', name]),
      ...['--', ':/'],
    ],
    { maxBuffer: 50 * 1024 * 1024, timeout: 5000 },
  ).then(
    ({ stdout }) => stdout,
    // What git grep exits with when nothing matches
    ({ code }) => (code === 1 ? '' : null),
  );
  if (output === null) return '';

  const lines = output.split('\n').flatMap((found) => {
    const [path, line, ...text] = found.split('\0');
    const file = resolve(folder, path);
    const place = `${file}:${line}`;
    if (!line || known.includes(file) || known.includes(place)) return [];
    return [`${place}: ${shorten(text.join('').trim())}`];
  });
  const label =
    names.length > MAX_LISTED
      ? `any of these ${names.length} names`
      : new Intl.ListFormat('en', { type: 'disjunction' }).format(
          names.map((name) => `"${name}"`),
        );
  const unchanged =
    'TypeScript does not link them to it, so the name stays there';
  if (lines.length === 0) {
    return `\n\nNothing else in the repository has ${label}.`;
  }
  if (lines.length > MAX_LISTED) {
    return `\n\n${lines.length} other lines in the repository have ${label}, too many to list. ${unchanged}.`;
  }
  return `\n\nThe repository also has ${label} in these lines. ${unchanged}:\n${bullets(lines)}`;
}

function shorten(text: string): string {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}
