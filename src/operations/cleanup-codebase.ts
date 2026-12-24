/**
 * Cleanup codebase operation - uses tsr to remove unused exports + organize_imports
 */

import { readdir } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type { TSDiagnostic } from '../language-servers/typescript/tsserver-types.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { OrganizeImportsOperation } from './organize-imports.js';
import { bullets } from './shared/bullets.js';
import { findNearestTsconfigDirectory } from './shared/file-discovery.js';
import type { FileOperations } from './shared/file-operations.js';
import { summarize } from './shared/summary.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';
import {
  describeComputedLoads,
  describeUnusedCode,
  describeUsedByTests,
  editsOf,
  filesOfProject,
  findUnusedCode,
  type UnusedCode,
} from './shared/unused-code.js';

// Files that can start the reachability tsr traces - JavaScript too, under allowJs
const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

/** Files that can import others, although TypeScript cannot read them */
const COMPONENT = /\.(?:astro|html|mdx|svelte|vue)$/;

/**
 * tsr counts every .d.ts file as an entrypoint besides those the patterns
 * match, so patterns that match none of its files raise no error in a project
 * that has one: tsr traces reachability from the declaration files alone, and
 * a real run deletes everything they do not import.
 */
async function checkEntrypoints(
  patterns: string[],
  joined: string,
  directory: string,
): Promise<RefactorResult | null> {
  for (const pattern of patterns) {
    try {
      new RegExp(pattern);
    } catch (error) {
      return {
        success: false,
        message: `entrypoints are regular expressions, and ${JSON.stringify(pattern)} is not: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Write it as a regular expression matched against each file's absolute path, e.g. ["src/main\\\\.ts$"] - not a glob such as src/**/*.ts`,
        filesChanged: [],
      };
    }
  }

  const { files } = await filesOfProject(directory);
  const entrypoint = new RegExp(joined);
  const matched = files.some(
    (file) =>
      SOURCE_EXTENSIONS.has(extname(file)) &&
      !DECLARATION_FILE.test(file) &&
      entrypoint.test(file),
  );
  if (matched) return null;

  return {
    success: false,
    message: `entrypoints match no source file that ${join(directory, 'tsconfig.json')} includes

tsr also counts every .d.ts file as an entrypoint, so with no other it would keep only what those import and delete everything else.

Try:
  1. Write entrypoints as regular expressions matched against each file's absolute path, e.g. ["src/main\\\\.ts$"] - the real path, where the project is reached through a symlink
  2. Check tsconfig.json includes the files they should match`,
    filesChanged: [],
  };
}

/** What execFile rejects with when tsr exits non-zero or cannot start */
interface TsrError {
  code?: number;
  killed?: boolean;
  message: string;
  stdout?: string;
  stderr?: string;
}

/** tsr prints its own errors to stdout, and a crash's trace goes to stderr */
function tsrFailure(error: TsrError): RefactorResult {
  if (error.killed) {
    return {
      success: false,
      message: 'tsr timed out after 60 seconds - project may be too large',
      filesChanged: [],
    };
  }

  const output =
    [error.stdout, error.stderr].filter(Boolean).join('\n').trim() ||
    error.message;

  return {
    success: false,
    message: `tsr failed, and nothing has changed:
${output}

Try:
  1. Write entrypoints as regular expressions matched against each file's absolute path, e.g. ["src/main\\\\.ts$"]
  2. Check tsconfig.json includes the files they should match`,
    filesChanged: [],
  };
}

const cleanupCodebaseSchema = z.object({
  directory: z.string().min(1, 'Directory cannot be empty'),
  entrypoints: z
    .array(z.string())
    .optional()
    .describe(
      'Starting files your app runs from (regex patterns). Examples: ["src/main\\\\.ts$"]. Defaults to main/index/app/server files',
    ),
  deleteUnusedFiles: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'Delete files with no used exports (default: false). When false, only removes unused exports within files.',
    ),
  preview: z.boolean().optional(),
});

export class CleanupCodebaseOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private tsServerGuard: TSServerGuard,
    private organizeImportsOp: OrganizeImportsOperation,
    private fileOps: FileOperations,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = cleanupCodebaseSchema.parse(input);
      const directory = resolve(validated.directory);

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      const found = await this.findSourceFiles(directory);
      const sources = found.filter((file) => !COMPONENT.test(file));
      const components = found.filter((file) => COMPONENT.test(file));
      const tsFiles = sources.filter((file) => /\.tsx?$/.test(file));

      if (tsFiles.length === 0) {
        return {
          success: false,
          message: `No TypeScript files found in ${directory}

Try:
  1. Check the directory path is correct
  2. Ensure directory contains .ts or .tsx files
  3. Verify you have read permissions`,
          filesChanged: [],
        };
      }

      // Passing the nearest tsconfig.json as --project would not rescue a
      // subfolder: tsr resolves the paths inside it against the directory it
      // runs in, so its include globs match nothing
      if (validated.deleteUnusedFiles) {
        const projectRoot = findNearestTsconfigDirectory(directory);
        if (projectRoot !== directory) {
          const nearest = projectRoot
            ? `Nearest: ${projectRoot}`
            : 'No tsconfig.json found above it either.';
          return {
            success: false,
            message: `deleteUnusedFiles needs the project root (the directory containing tsconfig.json), but ${directory} has none. ${nearest}

tsr takes compiler options only from a tsconfig.json in the directory it runs in. Without one it uses the defaults, ignoring paths, moduleResolution and the rest, so files that are still imported can look unused and be deleted.

Try:
  1. Set directory to the project root
  2. Omit deleteUnusedFiles to only organize imports in ${directory}`,
            filesChanged: [],
          };
        }
      }

      const defaultEntrypoints =
        'main\\.tsx?$|index\\.tsx?$|app\\.tsx?$|server\\.tsx?$';
      // Nothing imports these: a test runner, Storybook or a build tool finds
      // them by their name
      const foundByName =
        '/__(?:tests|mocks)__/|\\.(?:test|test-d|spec|bench|cy|stories|config)\\.[cm]?[jt]sx?$';
      const named = validated.entrypoints?.join('|');
      const entrypoints = `${named || defaultEntrypoints}|${foundByName}`;

      if (validated.deleteUnusedFiles) {
        const entrypointFailure = await checkEntrypoints(
          validated.entrypoints ?? [],
          // Without the tests: they would let through patterns with a typo, and
          // all that no test uses would be deleted
          named || entrypoints,
          directory,
        );
        if (entrypointFailure) return entrypointFailure;
      }

      let unused: UnusedCode | null = null;
      let withoutTests: UnusedCode | null = null;
      if (validated.deleteUnusedFiles) {
        try {
          [unused, withoutTests] = await Promise.all([
            findUnusedCode(directory, entrypoints, sources, components),
            // Fails when nothing but a test matches the entrypoints, or when the
            // project is so large that it takes too long
            validated.preview
              ? findUnusedCode(
                  directory,
                  entrypoints,
                  sources,
                  components,
                  true,
                ).catch(() => null)
              : null,
          ]);
        } catch (error) {
          return tsrFailure(error as TsrError);
        }
      }

      if (validated.preview) {
        return {
          success: true,
          message: `Preview: Would cleanup ${tsFiles.length} TypeScript file(s)

${unused ? await this.describePreview(unused, withoutTests, directory, sources, !named) : 'Organize imports only\nTo remove unused exports/files, set deleteUnusedFiles: true'}`,
          filesChanged: unused ? summarize(editsOf(unused)) : [],
          preview: {
            filesAffected: unused?.changes.length ?? tsFiles.length,
            estimatedTime: `< ${Math.max(2, Math.ceil(tsFiles.length / 10))}s`,
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      const steps: string[] = [];
      const filesChanged: RefactorResult['filesChanged'] = [];

      if (unused) {
        try {
          for (const { path, after } of unused.changes) {
            if (after === null) await this.fileOps.remove(path);
            else await this.fileOps.writeLines(path, after.split('\n'));
          }
        } catch (error) {
          return {
            success: false,
            message: `Cleanup stopped half-way, so some files have changed already: ${error instanceof Error ? error.message : String(error)}`,
            filesChanged: [],
          };
        }
        steps.push(
          unused.changes.length + unused.kept.length === 0
            ? 'Found no unused exports or files'
            : await describeUnusedCode(unused, directory, false),
        );
        filesChanged.push(...editsOf(unused));
      } else {
        steps.push('Skipped unused export removal (deleteUnusedFiles: false)');
      }

      const affectedFiles: string[] = [];

      const deleted = new Set(
        unused?.changes.flatMap(({ path, after }) =>
          after === null ? [path] : [],
        ),
      );
      for (const file of tsFiles) {
        if (deleted.has(file)) continue;
        const organizeResult = await this.organizeImportsOp.execute({
          filePath: file,
        });
        // Every operation re-syncs the files left open, a stat apiece, so a
        // sweep that kept them all open grew with the square of its size
        await this.tsServer.closeFile(file);
        if (organizeResult.success && organizeResult.filesChanged.length > 0) {
          affectedFiles.push(file);
          filesChanged.push(...organizeResult.filesChanged);
        }
      }

      if (affectedFiles.length > 0) {
        steps.push(`✓ Organized imports in ${affectedFiles.length} file(s)`);
      }

      const summary = summarize(filesChanged);
      return {
        success: true,
        message: `Cleanup completed successfully:
${steps.join('\n')}

Processed ${tsFiles.length} TypeScript file(s)${summary === filesChanged ? '' : `\n\n⚠️  Showing summary for first ${summary.length} of ${filesChanged.length} affected files to avoid response size limits`}`,
        filesChanged: summary,
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }
      return {
        success: false,
        message: `Cleanup codebase failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure directory exists and is readable
  2. Check TypeScript project is configured
  3. Verify files can be analyzed by TypeScript
  4. Install tsr: npm install tsr`,
        filesChanged: [],
      };
    }
  }

  private async describePreview(
    unused: UnusedCode,
    withoutTests: UnusedCode | null,
    directory: string,
    sources: string[],
    isTracedByDefault: boolean,
  ): Promise<string> {
    const found =
      unused.changes.length + unused.kept.length === 0
        ? 'No unused exports or files found!'
        : `Nothing is changed yet. filesChanged has the code that goes.\n\n${await describeUnusedCode(unused, directory, true)}`;
    const start = isTracedByDefault
      ? '\n\nBy default everything is traced from the main, index, app and server files, and from tests. If the project starts anywhere else, pass that as entrypoints.'
      : '';
    const loads = await describeComputedLoads(directory, sources);
    const inside = await this.describeUnusedInside(unused, directory);
    const tests = withoutTests
      ? `\n\n${await describeUsedByTests(unused, withoutTests, directory)}`
      : '';
    return `${found}${start}\n\n${loads}${tests}${inside}`;
  }

  /**
   * What nothing uses inside the file it is in. tsr only looks at exports, and
   * leaves this alone. Asking tsserver takes as long as a type check does, so
   * only in a project that also gets one as a whole.
   */
  private async describeUnusedInside(
    { changes }: UnusedCode,
    directory: string,
  ): Promise<string> {
    const deleted = changes.filter(({ after }) => after === null);
    const { root, files } = await filesOfProject(directory);
    const left = files
      .map((file) => join(directory, relative(root, file)))
      .filter((file) => !deleted.some(({ path }) => path === file));
    if (left.length === 0 || left.length > 100) return '';

    const found: string[] = [];
    await this.tsServer.openFile(left[0]);
    for (const file of left) {
      // With noUnusedLocals it is among the errors instead
      for (const command of [
        'suggestionDiagnosticsSync',
        'semanticDiagnosticsSync',
      ]) {
        const diagnostics = await this.tsServer.sendRequest<TSDiagnostic[]>(
          command,
          { file, includeLinePosition: true },
        );
        for (const {
          reportsUnnecessary,
          startLocation,
          message,
        } of diagnostics ?? []) {
          if (!reportsUnnecessary) continue;
          found.push(
            `${relative(directory, file)}:${startLocation?.line}: ${message}`,
          );
        }
      }
    }
    await this.tsServer.closeFile(left[0]);
    return found.length > 0
      ? `\n\nUnused inside its file, which remove_unused takes out:\n${bullets(found)}`
      : '\n\nNothing is unused inside the files either: no variables, parameters or imports.';
  }

  private async findSourceFiles(dir: string): Promise<string[]> {
    const files: string[] = [];

    async function scan(directory: string): Promise<void> {
      const entries = await readdir(directory, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = join(directory, entry.name);

        if (entry.isDirectory()) {
          if (
            entry.name === 'node_modules' ||
            entry.name.startsWith('.') ||
            entry.name === 'dist'
          ) {
            continue;
          }
          await scan(fullPath);
        } else if (entry.isFile()) {
          if (
            SOURCE_EXTENSIONS.has(extname(entry.name)) ||
            COMPONENT.test(entry.name)
          ) {
            files.push(fullPath);
          }
        }
      }
    }

    await scan(dir);
    return files;
  }
}
