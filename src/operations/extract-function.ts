/**
 * Extract function operation handler
 */

import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type {
  TSRefactorAction,
  TSRefactorEditInfo,
  TSRefactorInfo,
  TSTextChange,
} from '../language-servers/typescript/tsserver-types.js';
import { formatValidationError } from '../utils/validation-error.js';
import { isAssignedAround } from './shared/assignments.js';
import {
  type EditApplicator,
  keepEmptyBraces,
} from './shared/edit-applicator.js';
import type { FileOperations } from './shared/file-operations.js';
import type { FormatConfigurator } from './shared/format-configurator.js';
import { offsetOf } from './shared/text-offsets.js';
import type { TextPositionConverter } from './shared/text-position-converter.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';
import { loadCompiler } from './shared/typescript-compiler.js';

export const extractFunctionSchema = z
  .object({
    filePath: z.string().min(1, 'File path cannot be empty'),
    line: z
      .number()
      .int()
      .positive('Line must be a positive integer')
      .optional(),
    endLine: z
      .number()
      .int()
      .positive('End line must be a positive integer')
      .optional(),
    text: z.string().min(1, 'Text cannot be empty').optional(),
    name: z.string().optional(),
    preview: z.boolean().optional(),
  })
  .refine(({ line, endLine, text }) => text || (line && endLine), {
    error: 'Pass text, or line and endLine for a block of lines',
  });

/** What TypeScript calls the refactoring that extracts functions and constants */
const EXTRACT_SYMBOL = 'Extract Symbol';

/** The code to extract, as tsserver takes it */
interface Range extends Record<string, unknown> {
  file: string;
  startLine: number;
  startOffset: number;
  endLine: number;
  endOffset: number;
}

export class ExtractFunctionOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private textConverter: TextPositionConverter,
    private editApplicator: EditApplicator,
    private formatConfigurator: FormatConfigurator,
    private tsServerGuard: TSServerGuard,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = extractFunctionSchema.parse(input);
      const { name, preview } = validated;
      const filePath = this.fileOps.resolvePath(validated.filePath);

      const lines = await this.fileOps.readLines(filePath);
      const selected = await this.textConverter.locate(
        filePath,
        lines,
        validated,
      );
      if (!selected.success) {
        return { success: false, message: selected.message, filesChanged: [] };
      }

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      await this.tsServer.openFile(filePath);

      const range: Range = {
        file: filePath,
        startLine: selected.startLine,
        startOffset: selected.startColumn,
        endLine: selected.endLine,
        endOffset: selected.endColumn,
      };
      const action = await this.chooseAction(range);
      if (typeof action === 'string') {
        return {
          success: false,
          message: `Cannot extract function at ${filePath}:${range.startLine}: ${action}

Try:
  1. Select a whole expression, or the first and last line of whole statements
  2. Try selecting a larger or smaller code block`,
          filesChanged: [],
        };
      }

      await this.formatConfigurator.configureForFile(filePath, lines);

      const edits = await this.tsServer.sendRequest<TSRefactorEditInfo>(
        'getEditsForRefactor',
        { ...range, refactor: EXTRACT_SYMBOL, action: action.name },
      );

      if (!edits || !edits.edits || edits.edits.length === 0) {
        return {
          success: false,
          message: `No edits generated for extract function

This might indicate:
  1. TypeScript LSP encountered an internal error
  2. The selection is invalid or too complex
  3. Try restarting the TypeScript server`,
          filesChanged: [],
        };
      }

      const filesChanged: RefactorResult['filesChanged'] = [];
      for (const { fileName, textChanges } of edits.edits) {
        const originalLines = await this.fileOps.readLines(fileName);
        const named = name
          ? this.giveName(name, originalLines, textChanges, edits)
          : textChanges;
        const source = originalLines.join('\n');
        const sortedChanges = this.editApplicator.sortEdits(
          keepEmptyBraces(source, await preferConst(range, source, named)),
        );

        filesChanged.push(
          this.editApplicator.buildFileChanges(
            originalLines,
            sortedChanges,
            fileName,
          ),
        );
        if (!preview) {
          await this.fileOps.writeLines(
            fileName,
            this.editApplicator.applyEdits(originalLines, sortedChanges),
          );
        }
      }

      if (preview) {
        return {
          success: true,
          message: `Preview: Would extract function${name ? ` "${name}"` : ''}`,
          filesChanged,
          preview: {
            filesAffected: filesChanged.length,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      return {
        success: true,
        message: 'Extracted function',
        filesChanged,
        nextActions: [
          'organize_imports - Clean up imports if needed',
          'infer_return_type - Add explicit return type to the extracted function',
        ],
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Extract function failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Check that the file is saved and syntactically valid
  2. Ensure TypeScript can parse the selected code
  3. Verify the selection doesn't span multiple scopes incorrectly`,
        filesChanged: [],
      };
    }
  }

  /**
   * The action that extracts to the widest scope, or why there is none. In an
   * inner function, `this` is no longer the object it was, which TypeScript
   * does not take into account.
   */
  private async chooseAction(range: Range): Promise<TSRefactorAction | string> {
    const actions = (await this.extractions(range)).filter(({ name }) =>
      name.startsWith('function_scope'),
    );
    const outside = [/^Extract to function in/, /^Extract to method in/]
      .map((scope) =>
        actions.find(({ description }) => scope.test(description)),
      )
      .find(Boolean);
    if (outside) return outside;

    if (actions.length === 0) return this.reasonAgainst(range);
    const lines = await this.fileOps.readLines(range.file);
    const usesThis = lines
      .slice(range.startLine - 1, range.endLine)
      .some((line) => /\bthis\b/.test(line));
    return usesThis
      ? 'TypeScript only offers an inner function, in which `this` would be something else.'
      : actions[0];
  }

  private async extractions(range: Range): Promise<TSRefactorAction[]> {
    const refactors = await this.tsServer.sendRequest<TSRefactorInfo[]>(
      'getApplicableRefactors',
      range,
    );
    return (refactors ?? [])
      .filter(({ name }) => name === EXTRACT_SYMBOL)
      .flatMap(({ actions }) => actions);
  }

  /** TypeScript only gives a reason when asked, and then for every refactoring */
  private async reasonAgainst(range: Range): Promise<string> {
    const askForReasons = (provideRefactorNotApplicableReason: boolean) =>
      this.tsServer.sendRequest('configure', {
        preferences: { provideRefactorNotApplicableReason },
      });

    await askForReasons(true);
    const actions = await this.extractions(range);
    await askForReasons(false);
    return (
      actions.find(({ notApplicableReason }) => notApplicableReason)
        ?.notApplicableReason ?? 'There is no code to extract.'
    );
  }

  /**
   * Replaces the name that TypeScript made up, which the file did not have.
   * Where it is in the result comes along with the edits.
   */
  private giveName(
    name: string,
    lines: string[],
    changes: TSTextChange[],
    { renameLocation }: TSRefactorEditInfo,
  ): TSTextChange[] {
    if (!renameLocation) return changes;
    const { line, offset } = renameLocation;
    const generated = this.editApplicator
      .applyEdits(lines, this.editApplicator.sortEdits(changes))
      .join('\n')
      .split('\n')
      [line - 1].slice(offset - 1)
      .match(/^\w+/)?.[0];
    return changes.map((change) => ({
      ...change,
      newText: change.newText.replace(
        new RegExp(`\\b${generated}\\b`, 'g'),
        () => name,
      ),
    }));
  }
}

/**
 * TypeScript keeps the `let` of a variable that only the extracted code
 * assigned. The call that replaces that code is all that gives it a value now.
 */
async function preferConst(
  { file, startLine, startOffset, endLine, endOffset }: Range,
  text: string,
  changes: TSTextChange[],
): Promise<TSTextChange[]> {
  const ts = await loadCompiler();
  const range: [number, number] = [
    offsetOf(text, { line: startLine, offset: startOffset }),
    offsetOf(text, { line: endLine, offset: endOffset }),
  ];
  return changes.map((change) => {
    const [, declared = ''] =
      change.newText.match(/^let (\{[^}]*\}|[\w$]+)(?:: [^;\n]*?)? = /) ?? [];
    const names = declared.match(/[\w$]+/g) ?? [];
    const isConstant =
      names.length > 0 &&
      !names.some((name) => isAssignedAround(ts, file, text, range, name));
    return isConstant
      ? { ...change, newText: change.newText.replace('let', 'const') }
      : change;
  });
}
