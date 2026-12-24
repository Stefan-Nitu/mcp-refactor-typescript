import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { TSDiagnostic } from '../../language-servers/typescript/tsserver-types.js';
import type { Operation } from '../../registry.js';
import { logger } from '../../utils/logger.js';
import { bullets } from './bullets.js';
import { findNearestTsconfigDirectory } from './file-discovery.js';
import type { FileOperations } from './file-operations.js';
import { loadCompiler } from './typescript-compiler.js';
import { filesOfProject } from './unused-code.js';

interface FoundError {
  file: string;
  error: TSDiagnostic;
}

const isTypeScript = (file: string) => /\.[cm]?tsx?$/.test(file);

/** Says which type errors an operation caused, which otherwise takes a run of tsc */
export class TypeCheck {
  private readonly maxFiles: number;
  private readonly maxTime: number;
  /** The files that were not open before the check */
  private opened: string[] = [];

  /**
   * A project with more than `files` files only has the changed ones checked:
   * all 217 of one took 5 seconds. `time` is in milliseconds, and includes what
   * tsserver needs to load the project again: 14 seconds after a change to
   * 1,000 files.
   */
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    { files = 100, time = 5000 }: { files?: number; time?: number } = {},
  ) {
    this.maxFiles = files;
    this.maxTime = time;
  }

  after(operation: Operation): Operation {
    return {
      execute: async (input) => {
        this.fileOps.changed.clear();
        const result = await operation.execute(input);
        const touched = [...this.fileOps.changed.keys()].filter(isTypeScript);
        if (!result.success || touched.length === 0) return result;

        try {
          const report = await this.report(touched);
          return { ...result, message: `${result.message}\n\n${report}` };
        } catch (error) {
          // The files are written, so the operation is a success all the same
          logger.warn({ err: error }, 'Type check failed');
          return result;
        } finally {
          // Every operation stats the files that are open, and one that does a
          // whole folder has closed them for that reason
          if (this.opened.length > 0) this.tsServer.closeAll(this.opened);
          this.opened = [];
        }
      },
    };
  }

  private async report(touched: string[]): Promise<string> {
    const deadline = Date.now() + this.maxTime;
    // Those that are left: a cleanup also deletes files
    const changed = touched.filter((file) => existsSync(file));
    const others = await before(deadline, this.load(changed, touched[0]));
    if (!others) {
      return 'Type check: skipped, as the project takes too long to load after this change.';
    }
    if (changed.length + others.length === 0) {
      return `Type check: skipped, as the project has more than ${this.maxFiles} files.`;
    }

    const { errors, count } = await this.check(
      [...changed, ...others],
      deadline,
    );
    const where = describeFiles(count, changed.length, others.length);
    if (errors.length === 0) return `Type check: no errors in ${where}.`;

    const old =
      changed.length > this.maxFiles
        ? null
        : await this.errorsBefore([
            ...new Set([
              ...changed.slice(0, count),
              ...errors.map(({ file }) => file),
            ]),
          ]);
    if (!old) {
      return `Type check: ${plural(errors.length, 'error')} in ${where}, which may have been there before:\n${list(errors)}`;
    }

    const added = withoutKnown(errors, old);
    const known = errors.length - added.length;
    const knownNote =
      known > 0 ? `${known} ${known === 1 ? 'was' : 'were'} there before.` : '';
    return added.length === 0
      ? `Type check: no new errors in ${where}. ${knownNote}`
      : `Type check: ${plural(added.length, 'new error')} in ${where}:\n${list(added)}${knownNote && `\n${knownNote}`}`;
  }

  /**
   * Sends tsserver the changes, and returns the other files to check with them.
   * When all that changed is gone, tsserver can only be asked for the project of
   * a file that was next to it.
   */
  private async load(changed: string[], touched: string): Promise<string[]> {
    const open = changed.length > 0 ? changed : await neighbourOf(touched);
    this.opened = open.filter((file) => !this.tsServer.isOpen(file));
    await this.tsServer.openAll(open);
    // Files that did not change can be open as a copy for the operation
    await this.tsServer.syncOpenFiles();
    return this.othersInProject(open, changed);
  }

  private async othersInProject(
    open: string[],
    changed: string[],
  ): Promise<string[]> {
    for (const file of open) {
      const project = await this.tsServer.sendRequest<{
        configFileName: string;
        fileNames?: string[];
      }>('projectInfo', { file, needFileNameList: true });
      // A test that tsconfig.json leaves out is in a project of its own
      if (!project?.configFileName.endsWith('.json')) continue;

      const others = (project.fileNames ?? []).filter(
        (name) =>
          isTypeScript(name) &&
          !name.endsWith('.d.ts') &&
          !name.includes('/node_modules/') &&
          !changed.includes(name),
      );
      return changed.length + others.length > this.maxFiles ? [] : others;
    }
    return [];
  }

  /** Checks as many files as the time allows, but always the first */
  private async check(
    files: string[],
    deadline: number,
  ): Promise<{ errors: FoundError[]; count: number }> {
    const errors: FoundError[] = [];
    let count = 0;
    for (const file of files) {
      if (count > 0 && Date.now() >= deadline) break;
      for (const command of [
        'syntacticDiagnosticsSync',
        'semanticDiagnosticsSync',
      ]) {
        const found = await this.tsServer.sendRequest<TSDiagnostic[]>(command, {
          file,
          includeLinePosition: true,
        });
        errors.push(...(found ?? []).map((error) => ({ file, error })));
      }
      count++;
    }
    return { errors, count };
  }

  /**
   * The errors that `files` had before the operation, or null when the time is
   * up, or tsserver cannot tell. Only since TypeScript 5.6 does an import
   * resolve to a file that is open but no longer on disk, because it was moved
   * or deleted. And a deleted file with global names, which no import leads to,
   * does not become a part of the project again.
   */
  private async errorsBefore(files: string[]): Promise<FoundError[] | null> {
    const { changed } = this.fileOps;
    const old = [...changed.values()].filter((file) => file !== null);
    if (old.some(({ path }) => !existsSync(path))) {
      const status = await this.tsServer.sendRequest<{ version: string }>(
        'status',
      );
      const [major, minor] = (status?.version ?? '').split('.').map(Number);
      if (!(major > 5 || (major === 5 && minor >= 6))) return null;
    }

    const ts = await loadCompiler();
    for (const [path, file] of changed) {
      if (!file || existsSync(path)) continue;
      const { Latest } = ts.ScriptTarget;
      if (!ts.isExternalModule(ts.createSourceFile(path, file.text, Latest))) {
        return null;
      }
    }

    // The next operation sends what is on disk again before it starts
    this.tsServer.openWithContent(
      old.map(({ path, text }) => ({ file: path, fileContent: text })),
    );
    const paths = files
      .filter((file) => changed.get(file) !== null)
      .map((file) => changed.get(file)?.path ?? file);
    const { errors, count } = await this.check(
      paths,
      Date.now() + this.maxTime,
    );
    return count === paths.length ? errors : null;
  }
}

/** A file that is in the project of a deleted one, if there is any left */
async function neighbourOf(deleted: string): Promise<string[]> {
  const folder = findNearestTsconfigDirectory(dirname(deleted));
  const { files } = folder ? await filesOfProject(folder) : { files: [] };
  return files.filter(isTypeScript).slice(0, 1);
}

/** What a promise gives, or null when the time is up first */
async function before<T>(
  deadline: number,
  work: Promise<T>,
): Promise<T | null> {
  // It goes on without anyone waiting, and may still fail
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeIsUp = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, deadline - Date.now(), null);
  });
  try {
    return await Promise.race([work, timeIsUp]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The errors that are not among the known ones. Moved code takes its errors to
 * another file, and a rename changes the names in their messages.
 */
function withoutKnown(errors: FoundError[], known: FoundError[]): FoundError[] {
  const left = [...known];
  const without = (
    found: FoundError[],
    isSame: (a: FoundError, b: FoundError) => boolean,
  ) =>
    found.filter((candidate) => {
      const index = left.findIndex((old) => isSame(old, candidate));
      if (index >= 0) left.splice(index, 1);
      return index < 0;
    });
  return without(
    without(errors, (a, b) => a.error.message === b.error.message),
    (a, b) => a.file === b.file && a.error.code === b.error.code,
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function describeFiles(count: number, changed: number, others: number): string {
  if (changed === 0) {
    return count === others
      ? `the rest of the project (${plural(others, 'file')})`
      : `${count} of the ${others} files in the project, then the time was up`;
  }
  const all =
    changed === 1 ? 'the changed file' : `the ${changed} changed files`;
  if (count < changed) return `${count} of ${all}, then the time was up`;
  if (others === 0) return all;
  return count === changed + others
    ? `${all} and the rest of the project (${plural(others, 'file')})`
    : `${all} and ${count - changed} of the ${others} others in the project, then the time was up`;
}

function list(errors: FoundError[]): string {
  return bullets(
    errors.map(
      ({ file, error }) =>
        `${file}:${error.startLocation?.line}: ${error.message}`,
    ),
  );
}
