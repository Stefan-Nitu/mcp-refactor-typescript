import { execFile } from 'node:child_process';
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { DeclarationStatement, Node } from 'typescript';
import type { RefactorResult } from '../../language-servers/typescript/tsserver-client.js';
import { bullets } from './bullets.js';
import { lineEdits } from './line-diff.js';
import { describeMentions } from './mentions.js';
import { moduleName } from './module-names.js';
import { movedExports } from './moved-export-follower.js';
import { positionOf } from './text-offsets.js';
import { declaredNames } from './top-level-names.js';
import type { TsrChange, TsrEntrypoints } from './tsr-runner.js';
import type { KeptValue } from './tsr-text.js';
import { loadCompiler } from './typescript-compiler.js';

const execFileAsync = promisify(execFile);

// The tests run it from src, where it is a .ts file
const RUNNER = fileURLToPath(
  new URL(`./tsr-runner${extname(import.meta.url)}`, import.meta.url),
);

/** Tests, and what helps them, by their path in the project */
const IS_TEST =
  /\/(?:__tests__|__mocks__|tests?|e2e)\/|\.(?:test|test-d|spec|bench|cy)\.[cm]?[jt]sx?$/;

const SOURCE_ENDING = /(?:\.d)?\.[cm]?[jt]sx?$/;

/** What a project is built, tested or started with */
const CONFIG =
  /^(?:package\.json|Dockerfile|Makefile|Procfile)$|\.(?:config\.[cm]?[jt]s|sh|toml|ya?ml)$/;

/** With a folder or the ending of a source file, as a mere word is no path */
const PATH = /(?:[\w@.-]+\/)+[\w@.-]+|[\w@.-]+\.[cm]?[jt]sx?\b/g;

export interface UnusedCode {
  changes: Array<{ path: string; before: string; after: string | null }>;
  /** The files that everything else was traced from */
  entrypoints: string[];
  kept: Array<KeptValue & { path: string }>;
}

/**
 * The root files tsconfig.json defines, listed as tsr lists them: not the files
 * they import, read through ts.sys from the directory tsr runs in - the real
 * one, which spells every name the way tsr matches it. The TypeScript tsr
 * imports is this package's own, so the config is read by the same parser,
 * loaded only once a cleanup is set to delete files
 */
export async function filesOfProject(
  directory: string,
): Promise<{ root: string; files: string[]; outDir?: string }> {
  const ts = await loadCompiler();
  const root = await realpath(directory);
  const { config } = ts.readConfigFile(
    join(root, 'tsconfig.json'),
    ts.sys.readFile,
  );
  const { fileNames, options } = ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    root,
  );
  return { root, files: fileNames, outDir: options.outDir };
}

/**
 * The files that package.json, a config, a shell script or a workflow names by
 * their path, compiled or not. Something else than an import loads them, so tsr
 * would count them as unused.
 */
async function filesNamedInConfigs({
  root,
  files,
  outDir,
}: Awaited<ReturnType<typeof filesOfProject>>): Promise<string[]> {
  const inProject = (path: string) =>
    relative(root, path).split(sep).join('/').replace(SOURCE_ENDING, '');
  const workflows = join('.github', 'workflows');
  const configs = [
    ...(await readdir(root)),
    ...(await readdir(join(root, workflows)).catch(() => [])).map((name) =>
      join(workflows, name),
    ),
  ].filter((name) => CONFIG.test(name) && name !== 'pnpm-lock.yaml');
  const texts = await Promise.all(
    configs.map((name) => readFile(join(root, name), 'utf8')),
  );
  const named = new Set(
    texts.flatMap((text) =>
      (text.match(PATH) ?? []).map((path) => inProject(join(root, path))),
    ),
  );
  return files.filter((file) => {
    const path = inProject(file);
    // tsc leaves the folder out that all the source files are in
    const compiled = outDir
      ? [path, path.replace(/^[^/]+\//, '')].map((source) =>
          inProject(join(outDir, source)),
        )
      : [];
    return [path, ...compiled].some((name) => named.has(name));
  });
}

/**
 * Has tsr find the code that nothing uses. It looks only at the files
 * tsconfig.json includes, so what just a test or a script outside it uses would
 * count as unused. It gets a config of its own that lists those too, each as an
 * entrypoint, which tsr never changes. So is each file that a config names.
 */
export async function findUnusedCode(
  directory: string,
  entrypoints: string,
  sources: string[],
  components: string[],
  withoutTests = false,
): Promise<UnusedCode> {
  const project = await filesOfProject(directory);
  const { root, files: included } = project;
  const isLookedAt = (file: string) =>
    !withoutTests ||
    !IS_TEST.test(`/${relative(root, file).split(sep).join('/')}`);
  const files = included.filter(isLookedAt);
  const outside = sources
    .map((file) => join(root, relative(directory, file)).split(sep).join('/'))
    .filter((file) => !included.includes(file) && isLookedAt(file));
  const loaded = new Set([...outside, ...(await filesNamedInConfigs(project))]);
  const folder = await mkdtemp(join(tmpdir(), 'cleanup-codebase-'));

  try {
    const configFile = join(folder, 'tsconfig.json');
    const changesFile = join(folder, 'changes.json');
    const entrypointsFile = join(folder, 'entrypoints.json');
    const importsFile = join(folder, 'components.ts').split(sep).join('/');
    const started: TsrEntrypoints = {
      pattern: entrypoints,
      files: [...loaded, importsFile],
    };
    await writeFile(entrypointsFile, JSON.stringify(started));
    await writeFile(
      importsFile,
      await importsOfComponents(components, directory, root),
    );
    await writeFile(
      configFile,
      JSON.stringify({
        extends: join(root, 'tsconfig.json'),
        files: [...files, ...outside, importsFile],
        include: [],
      }),
    );
    await execFileAsync(
      process.execPath,
      [RUNNER, changesFile, configFile, entrypointsFile],
      {
        cwd: directory,
        // tsr colours its output under CI or FORCE_COLOR, and the escape codes
        // would end up in the message that quotes it after a failure
        env: { ...process.env, NO_COLOR: '1' },
        maxBuffer: 10 * 1024 * 1024,
        // The run without the tests only adds to a preview, so it must not slow
        // the other one down until that runs out of time
        timeout: withoutTests ? 20000 : 60000,
      },
    );

    const found: TsrChange[] = JSON.parse(await readFile(changesFile, 'utf8'));
    const changes = await Promise.all(
      found.map(async ({ path, text }) => ({
        path: join(directory, relative(root, path)),
        before: await readFile(path, 'utf8'),
        after: text,
      })),
    );
    const isEntrypoint = new RegExp(entrypoints);
    return {
      kept: found.flatMap(({ path, kept }) =>
        kept.map((value) => ({
          ...value,
          path: join(directory, relative(root, path)),
        })),
      ),
      // tsr also writes a file in which it found nothing to change
      changes: changes.filter(({ before, after }) => before !== after),
      entrypoints: [...files, ...outside]
        .filter((file) => isEntrypoint.test(file) || loaded.has(file))
        .map((file) => join(directory, relative(root, file))),
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * A module with the imports of files such as App.vue, which tsr cannot read. A
 * path that starts with a slash, as in index.html, is one in the project.
 */
async function importsOfComponents(
  components: string[],
  directory: string,
  root: string,
): Promise<string> {
  const imports = await Promise.all(
    components.map(async (file) => {
      const text = await readFile(file, 'utf8');
      const folder = dirname(join(root, relative(directory, file)));
      return Array.from(
        text.matchAll(
          /\b(?:from|import|require|src)\s*[(=]?\s*(['"])([^'"\n]+)\1/g,
        ),
        ([, , path]) => {
          if (path.startsWith('.')) return join(folder, path);
          return path.startsWith('/') ? join(root, path) : path;
        },
      );
    }),
  );
  return imports
    .flat()
    .map((path) => `import(${JSON.stringify(path.split(sep).join('/'))});\n`)
    .join('');
}

export function editsOf({
  changes,
}: UnusedCode): RefactorResult['filesChanged'] {
  return changes.map(({ path, before, after }) => ({
    file: basename(path),
    path,
    edits: lineEdits(before, after ?? ''),
  }));
}

/** Lists what goes, where that was traced from, and what else has its names */
export async function describeUnusedCode(
  { changes, entrypoints, kept }: UnusedCode,
  directory: string,
  preview: boolean,
): Promise<string> {
  const inProject = (path: string) =>
    relative(directory, path).split(sep).join('/');
  const deleted = changes.filter(({ after }) => after === null);
  const names = deleted.map(({ path }) => moduleName(path));
  const removed: string[] = [];
  const unexported: string[] = [];

  for (const { path, before, after } of changes) {
    const exported = await movedExports(path, before, after ?? '');
    const lines = await topLevelNames(path, before);
    const left = await topLevelNames(path, after ?? '');
    for (const name of exported.keys()) {
      if (left.has(name)) {
        unexported.push(`${inProject(path)}:${lines.get(name)}: ${name}`);
        continue;
      }
      names.push(name);
      if (after === null) continue;
      removed.push(`${inProject(path)}:${lines.get(name) ?? 1}: ${name}`);
    }
  }

  const section = (
    would: string,
    did: string,
    what: string,
    items: string[],
  ) =>
    items.length > 0
      ? `${preview ? would : did} ${what}:\n${bullets(items)}\n\n`
      : '';
  const count = (n: number, noun: string) =>
    `${n} ${noun}${n === 1 ? '' : 's'}`;
  const started = entrypoints.map(inProject);
  const shown = started.slice(0, 10);
  if (started.length > 10) shown.push(`${started.length - 10} more`);

  return (
    section(
      'Would delete',
      'Deleted',
      count(deleted.length, 'file'),
      deleted.map(({ path }) => inProject(path)),
    ) +
    section(
      'Would remove',
      'Removed',
      count(removed.length, 'unused export'),
      removed,
    ) +
    section(
      'Would take the export keyword from',
      'Took the export keyword from',
      `${count(unexported.length, 'name')} that only ${unexported.length === 1 ? 'its' : 'their'} own file uses`,
      unexported,
    ) +
    section(
      'Would keep',
      'Kept',
      `${count(kept.length, 'unused value')}, as the call ${kept.length === 1 ? 'it comes' : 'they come'} from may be needed`,
      kept.map(({ path, line, name }) => `${inProject(path)}:${line}: ${name}`),
    ) +
    `Traced from ${count(started.length, 'file')}: ${new Intl.ListFormat('en').format(shown)}` +
    (await describeMentions(
      [...new Set(names)].filter(
        (name) => !['default', 'index'].includes(name),
      ),
      directory,
      changes.map(({ path }) => path),
    ))
  );
}

/** Lists what would be unused as well, if it were not for the tests */
export async function describeUsedByTests(
  unused: UnusedCode,
  withoutTests: UnusedCode,
  directory: string,
): Promise<string> {
  const known = new Map(unused.changes.map((change) => [change.path, change]));
  const found: string[] = [];
  for (const { path, before, after } of withoutTests.changes) {
    const change = known.get(path);
    if (change?.after === null) continue;
    const place = relative(directory, path).split(sep).join('/');
    if (after === null) {
      found.push(place);
      continue;
    }
    const lines = await topLevelNames(path, before);
    const left = await topLevelNames(path, after);
    const kept = change ? await topLevelNames(path, change.after ?? '') : lines;
    for (const name of (await movedExports(path, before, after)).keys()) {
      if (left.has(name) || !kept.has(name)) continue;
      found.push(`${place}:${lines.get(name)}: ${name}`);
    }
  }
  const isKeptAnyway = ({ path, name }: UnusedCode['kept'][number]) =>
    unused.kept.some((value) => value.path === path && value.name === name);
  for (const value of withoutTests.kept) {
    if (isKeptAnyway(value)) continue;
    const place = relative(directory, value.path).split(sep).join('/');
    found.push(`${place}:${value.line}: ${value.name}`);
  }
  return found.length > 0
    ? `Only tests use these, so they stay:\n${bullets(found)}`
    : 'Nothing is used by tests alone.';
}

/**
 * Warns about what no tracing can follow: a file that import() or require()
 * loads by a computed path, or by a pattern, looks unused.
 */
export async function describeComputedLoads(
  directory: string,
  sources: string[],
): Promise<string> {
  const ts = await loadCompiler();
  const found: string[] = [];
  for (const path of sources) {
    const text = await readFile(path, 'utf8');
    if (!/\b(?:import|require)\b[^;'"]*\(/.test(text)) continue;
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const visit = (node: Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText();
        const [target] = node.arguments;
        const isComputed =
          /^(?:import|require)$/.test(callee) &&
          target &&
          !ts.isStringLiteralLike(target);
        if (
          isComputed ||
          /^(?:import\.meta\.glob|require\.context)/.test(callee)
        ) {
          const { line } = positionOf(text, node.getStart());
          found.push(
            `${relative(directory, path)}:${line}: ${text.split('\n')[line - 1].trim()}`,
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found.length > 0
    ? `Warning: These lines load files by a path that is only known when they run, so what they load can look unused:\n${bullets(found)}`
    : 'No file is loaded by a path that is only known when it runs.';
}

async function topLevelNames(
  path: string,
  text: string,
): Promise<Map<string, number>> {
  const ts = await loadCompiler();
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  return new Map(
    file.statements.flatMap((statement) => {
      const lineOf = (node: Node) => positionOf(text, node.getStart()).line;
      const names = declaredNames(ts, statement).map(
        (name): [string, number] => [name.text, lineOf(name)],
      );
      const isDefault =
        ts.isExportAssignment(statement) ||
        ts.getCombinedModifierFlags(statement as DeclarationStatement) &
          ts.ModifierFlags.Default;
      if (isDefault) names.push(['default', lineOf(statement)]);
      return names;
    }),
  );
}
