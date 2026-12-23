/**
 * Grouped MCP tools with optimized descriptions
 * v2.0 - Replaces 14 individual tools with 4 grouped tools
 */

import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { RefactorResult } from '../language-servers/typescript/tsserver-client.js';
import { OperationName } from '../operation-name.js';
import type { OperationRegistry } from '../registry.js';
import { Telemetry } from '../utils/telemetry.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { ToolInputSchema } from './tool-input-shape.js';

interface GroupedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: ToolInputSchema;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
  };
  operations: string[];
  execute: (
    args: Record<string, unknown>,
    registry: OperationRegistry,
  ) => Promise<RefactorResult>;
}

// Every operation shares one tsserver and edits files, and fix_all hands
// tsserver text that is not on disk while it works: a call running alongside
// computed its edits from that text. The MCP SDK runs calls as they arrive,
// and clients do issue several at once
let previousCall: Promise<unknown> = Promise.resolve();

/** Runs `run` once the call before it has finished, however it finished */
function afterPreviousCall<T>(run: () => Promise<T>): Promise<T> {
  const call = previousCall.then(run);
  previousCall = call.catch(() => undefined);
  return call;
}

/**
 * MCP registration only carries the schema's raw shape, so cross-field rules
 * declared with `.refine()` never run at the protocol boundary. Applying the
 * whole schema here is what turns "which parameter?" into an answer.
 */
async function runOperation(
  tool: GroupedTool,
  args: Record<string, unknown>,
  registry: OperationRegistry,
): Promise<RefactorResult> {
  const operationName = args.operation as string | undefined;
  const telemetry = new Telemetry();
  telemetry.start();
  telemetry.logToolCall(tool.name, operationName);

  try {
    // Before the registry lookup, so an out-of-enum operation is explained
    // rather than thrown as "Operation not found: undefined"
    const parsed = tool.inputSchema.safeParse(args);
    if (!parsed.success) {
      telemetry.logError(tool.name, operationName, parsed.error);
      return formatValidationError(parsed.error);
    }

    const operation = registry.getOperation(args.operation as OperationName);
    if (!operation) {
      throw new Error(`Operation not found: ${args.operation as string}`);
    }

    // Raw args, not parsed.data: every operation re-parses with its own schema,
    // so this pass is validation only and must not strip fields from it
    const result = await afterPreviousCall(() => operation.execute(args));

    // Operations report failure by returning it, not by throwing
    if (result.success) {
      telemetry.logSuccess(
        tool.name,
        operationName,
        result.filesChanged?.length || 0,
      );
    } else {
      telemetry.logFailure(tool.name, operationName);
    }
    return result;
  } catch (error) {
    telemetry.logError(tool.name, operationName, error as Error);
    throw error;
  }
}

/**
 * Operations resolve a relative path against the server's own working
 * directory - wherever the MCP client launched it - which need not be the
 * checkout the client is working in: from a git worktree, a relative path
 * edited the main checkout and reported success.
 */
const absolutePath = z.string().refine(isAbsolute, {
  error: () =>
    `Must be an absolute path. A relative path would resolve against the server's own working directory (${process.cwd()}), which may be a different checkout than the one you are working in.`,
});

// File Operations Tool
export const fileOperationsTool: GroupedTool = {
  name: 'file_operations',
  title: 'File Operations',
  description: `Rename/move TypeScript files and update the imports that point at them, also in tests and scripts that tsconfig.json leaves out.

vs Edit/Bash: They break imports. This also updates re-exports, dynamic imports and relative vi.mock/jest.mock paths.

Not updated: other packages in a monorepo, mock paths that go through an alias or a folder's index, and the mock paths inside a file moved to another folder. Search for those afterwards.

Use when: Renaming/moving TS/JS files. Always use this, not mv/Edit.`,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
  },
  operations: [
    OperationName.RENAME_FILE,
    OperationName.MOVE_FILE,
    OperationName.BATCH_MOVE_FILES,
  ],
  inputSchema: z
    .object({
      operation: z.enum([
        OperationName.RENAME_FILE,
        OperationName.MOVE_FILE,
        OperationName.BATCH_MOVE_FILES,
      ]),
      sourcePath: absolutePath
        .optional()
        .describe(
          'Absolute path of the file to act on. Required for rename_file and move_file.',
        ),
      name: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Required for rename_file: the new bare filename, e.g. "usages.ts" - not a path. To move a file into another directory, use move_file with destinationPath.',
        ),
      destinationPath: absolutePath
        .optional()
        .describe(
          'Required for move_file: the full new absolute path of the file, including its filename.',
        ),
      files: z
        .array(absolutePath)
        .optional()
        .describe(
          'Required for batch_move_files: absolute paths of the files to move.',
        ),
      targetFolder: absolutePath
        .optional()
        .describe(
          'Required for batch_move_files: absolute path of the directory the files are moved into.',
        ),
      preview: z
        .boolean()
        .optional()
        .describe('Report the edits that would be made without writing them.'),
    })
    .superRefine((data, ctx) => {
      const missing = (parameter: string) =>
        ctx.addIssue({
          code: 'custom',
          message: `${parameter} is required for ${data.operation}`,
        });

      if (data.operation === OperationName.RENAME_FILE) {
        if (!data.sourcePath) return missing('sourcePath');
        if (!data.name) return missing('name');
      }
      if (data.operation === OperationName.MOVE_FILE) {
        if (!data.sourcePath) return missing('sourcePath');
        if (!data.destinationPath) return missing('destinationPath');
      }
      if (data.operation === OperationName.BATCH_MOVE_FILES) {
        if (!data.files) return missing('files');
        if (!data.targetFolder) return missing('targetFolder');
      }
    }),
  async execute(args, registry) {
    return runOperation(fileOperationsTool, args, registry);
  },
};

// Code Quality Tool
export const codeQualityTool: GroupedTool = {
  name: 'code_quality',
  title: 'Code Quality',
  description: `Fix the TypeScript errors that have a quick fix + organize imports + remove unused code in one file.

vs Manual: Compiler-verified, preserves side-effects, finds hidden issues. An error without a quick fix, such as a wrong type, stays, and the result lists it.

Use when: After refactoring or before commits. Use proactively.`,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
  },
  operations: [
    OperationName.ORGANIZE_IMPORTS,
    OperationName.FIX_ALL,
    OperationName.REMOVE_UNUSED,
  ],
  inputSchema: z.object({
    operation: z.enum([
      OperationName.ORGANIZE_IMPORTS,
      OperationName.FIX_ALL,
      OperationName.REMOVE_UNUSED,
    ]),
    filePath: absolutePath.describe('Absolute path of the file to act on.'),
    preview: z.boolean().optional(),
  }),
  async execute(args, registry) {
    return runOperation(codeQualityTool, args, registry);
  },
};

// Refactoring Tool
export const refactoringTool: GroupedTool = {
  name: 'refactoring',
  title: 'Refactoring',
  description: `Rename symbols, extract functions, constants or variables, move symbols to files (auto-updates imports), or write out inferred return types: of one function, or without line and text of every function in the file at once.

vs Edit: under the folder of tsconfig.json, rename updates every reference (imports, JSDoc, dynamic imports) and move_to_file every import and re-export, also in tests and scripts that tsconfig.json leaves out.

Not updated: other packages in a monorepo. Search for those afterwards. move_to_file names the lines it could not follow in its message.

Left behind by move_to_file unless you pass includeHelpers: true: the types, constants and functions that only the moved code uses.

Use when: Renaming, extracting, or moving symbols between files, or adding return types. Always use this.`,
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
  },
  operations: [
    OperationName.RENAME,
    OperationName.EXTRACT_FUNCTION,
    OperationName.EXTRACT_CONSTANT,
    OperationName.EXTRACT_VARIABLE,
    OperationName.MOVE_TO_FILE,
    OperationName.INFER_RETURN_TYPE,
  ],
  inputSchema: z
    .object({
      operation: z.enum([
        OperationName.RENAME,
        OperationName.EXTRACT_FUNCTION,
        OperationName.EXTRACT_CONSTANT,
        OperationName.EXTRACT_VARIABLE,
        OperationName.MOVE_TO_FILE,
        OperationName.INFER_RETURN_TYPE,
      ]),
      filePath: absolutePath.describe('Absolute path of the file to act on.'),
      line: z
        .number()
        .int()
        .positive('Line must be a positive integer')
        .optional()
        .describe(
          '1-based line the text is on. Required, as is text, except that infer_return_type without both adds the return type of every function in the file.',
        ),
      text: z
        .string()
        .min(1, 'Text cannot be empty')
        .optional()
        .describe(
          'Exact text to act on, within one line: the name of the symbol, or the expression to extract. The first whole-word match on the line is used. A block of several lines cannot be extracted: edit it by hand. For infer_return_type on an arrow function, pass its parameter list, e.g. "(id: string)" or "()", not its name.',
        ),
      name: z
        .string()
        .optional()
        .describe(
          'Required for rename: the new symbol name. Optional for extract_function, extract_constant and extract_variable, which generate a name when omitted.',
        ),
      destinationPath: absolutePath
        .optional()
        .describe(
          'Required for move_to_file: absolute path of the file to move the symbol into. Created if it does not exist; omit to move into a new file named after the symbol.',
        ),
      includeHelpers: z
        .boolean()
        .optional()
        .describe(
          'For move_to_file: also move the types, constants and functions in the file that only the moved code uses. Without it they stay, exported where needed, and the new file imports them from the old one.',
        ),
      preview: z
        .boolean()
        .optional()
        .describe('Report the edits that would be made without writing them.'),
    })
    .refine(
      (data) => {
        if (data.operation === OperationName.RENAME) return !!data.name;
        return true;
      },
      {
        message: `name is required for ${OperationName.RENAME} operation`,
      },
    )
    .superRefine(({ operation, line, text }, ctx) => {
      const isWholeFile =
        operation === OperationName.INFER_RETURN_TYPE &&
        line === undefined &&
        text === undefined;
      if (isWholeFile) return;
      for (const [field, value] of Object.entries({ line, text })) {
        if (value !== undefined) continue;
        ctx.addIssue({
          code: 'custom',
          message: `${field} is required for ${operation} operation`,
        });
      }
    }),
  async execute(args, registry) {
    return runOperation(refactoringTool, args, registry);
  },
};

// Workspace Tool
export const workspaceTool: GroupedTool = {
  name: 'workspace',
  title: 'Workspace',
  description: `Find references (type-aware) | Find or delete dead code | Move+organize+fix | Restart tsserver.

vs grep: Follows a symbol that a re-export renames, and skips comments, strings and other symbols with the same name. Does not search other packages in a monorepo. ⚠️ Can DELETE.

Use when: Before renaming/refactoring. Use find_references first to see impact. To find the dead code of a project, do not read its files first: start with cleanup_codebase, deleteUnusedFiles and preview: true. It follows every import, also those of tests and scripts, lists the unused exports and files, and changes nothing.`,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true, // cleanup_codebase can delete files
  },
  operations: [
    OperationName.FIND_REFERENCES,
    OperationName.REFACTOR_MODULE,
    OperationName.CLEANUP_CODEBASE,
    OperationName.RESTART_TSSERVER,
  ],
  inputSchema: z
    .object({
      operation: z.enum([
        OperationName.FIND_REFERENCES,
        OperationName.REFACTOR_MODULE,
        OperationName.CLEANUP_CODEBASE,
        OperationName.RESTART_TSSERVER,
      ]),
      filePath: absolutePath
        .optional()
        .describe(
          'Required for find_references: absolute path of the file holding the symbol.',
        ),
      line: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Required for find_references: 1-based line the symbol appears on.',
        ),
      text: z
        .string()
        .min(1)
        .optional()
        .describe('Required for find_references: the symbol to look up.'),
      sourcePath: absolutePath
        .optional()
        .describe(
          'Required for refactor_module: absolute path of the module to move.',
        ),
      destinationPath: absolutePath
        .optional()
        .describe(
          'Required for refactor_module: the absolute path to move it to.',
        ),
      directory: absolutePath
        .optional()
        .describe(
          'Required for cleanup_codebase: absolute path of the directory to sweep. With deleteUnusedFiles, it must be the project root - the directory containing tsconfig.json.',
        ),
      deleteUnusedFiles: z
        .boolean()
        .optional()
        .describe(
          'cleanup_codebase only: DELETES files it judges unreachable. Requires entrypoints, which decide what counts as reachable, and directory set to the project root - the directory containing tsconfig.json. With preview: true it only lists them, and the unused exports.',
        ),
      entrypoints: z
        .array(z.string())
        .optional()
        .describe(
          'Required by cleanup_codebase when deleteUnusedFiles is true, except in a preview, which without it starts from main, index, app and server files. Regex patterns for the files reachability is traced from, e.g. ["src/main\\\\.ts$"]. Tests, and files that tsconfig.json leaves out, count without a pattern.',
        ),
      preview: z
        .boolean()
        .optional()
        .describe(
          'Report the changes that would be made without applying them.',
        ),
    })
    .superRefine((data, ctx) => {
      const missing = (parameter: string) =>
        ctx.addIssue({
          code: 'custom',
          message: `${parameter} is required for ${data.operation}`,
        });

      if (data.operation === OperationName.FIND_REFERENCES) {
        if (!data.filePath) return missing('filePath');
        if (data.line === undefined) return missing('line');
        if (!data.text) return missing('text');
      }
      if (data.operation === OperationName.REFACTOR_MODULE) {
        if (!data.sourcePath) return missing('sourcePath');
        if (!data.destinationPath) return missing('destinationPath');
      }
      if (data.operation === OperationName.CLEANUP_CODEBASE) {
        if (!data.directory) return missing('directory');
        if (data.deleteUnusedFiles && !data.preview && !data.entrypoints)
          return ctx.addIssue({
            code: 'custom',
            message: `entrypoints is required when deleteUnusedFiles: true to prevent accidental deletion. Specify your app's entry points like ["src/main\\\\.ts$"] or use defaults at your own risk.`,
          });
      }
    }),
  async execute(args, registry) {
    return runOperation(workspaceTool, args, registry);
  },
};

export const groupedTools: GroupedTool[] = [
  fileOperationsTool,
  codeQualityTool,
  refactoringTool,
  workspaceTool,
];
