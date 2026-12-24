import type { Node } from 'typescript';
import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type {
  TSRefactorAction,
  TSRefactorEditInfo,
  TSRefactorInfo,
  TSRenameLoc,
  TSRenameResponse,
} from '../language-servers/typescript/tsserver-types.js';
import type { Operation } from '../registry.js';
import { logger } from '../utils/logger.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { RefactoringProcessor } from './refactoring-processor.js';
import { bullets } from './shared/bullets.js';
import type { EditApplicator } from './shared/edit-applicator.js';
import { wholeWord } from './shared/file-discovery.js';
import type { FileOperations } from './shared/file-operations.js';
import type { FormatConfigurator } from './shared/format-configurator.js';
import { type Position, statementAt } from './shared/text-offsets.js';
import type { TextPositionConverter } from './shared/text-position-converter.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';
import { loadCompiler } from './shared/typescript-compiler.js';

const extractConstantSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  line: z.number().int().positive('Line must be a positive integer').optional(),
  text: z.string().min(1, 'Text cannot be empty'),
  name: z.string().optional(),
  preview: z.boolean().optional(),
});

export class ExtractConstantOperation implements Operation {
  constructor(
    private tsServer: TypeScriptServer,
    private processor: RefactoringProcessor,
    private fileOps: FileOperations,
    private textConverter: TextPositionConverter,
    private editApplicator: EditApplicator,
    private formatConfigurator: FormatConfigurator,
    private tsServerGuard: TSServerGuard,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = extractConstantSchema.parse(input);
      const { name: constantName } = validated;
      const filePath = this.fileOps.resolvePath(validated.filePath);

      const lines = await this.fileOps.readLines(filePath);
      const positionResult = await this.textConverter.locate(
        filePath,
        lines,
        validated,
      );

      if (!positionResult.success) {
        return {
          success: false,
          message: positionResult.message,
          filesChanged: [],
        };
      }

      const startLine = positionResult.startLine;
      const startColumn = positionResult.startColumn;
      const endLine = positionResult.endLine;
      const endColumn = positionResult.endColumn;

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      await this.tsServer.openFile(filePath);

      const refactors = (await this.tsServer.sendRequest(
        'getApplicableRefactors',
        {
          file: filePath,
          startLine,
          startOffset: startColumn,
          endLine,
          endOffset: endColumn,
          triggerReason: 'invoked',
          kind: 'refactor.extract.constant',
        },
      )) as TSRefactorInfo[] | null;

      logger.debug({ refactors }, 'Available refactorings');

      if (!refactors || refactors.length === 0) {
        return {
          success: false,
          message: `Cannot extract constant: No extractable value at ${filePath}:${startLine}:${startColumn}

Try:
  1. Select a literal value (number, string, or boolean)
  2. Select a simple expression that can be made constant
  3. Ensure the selection is syntactically valid`,
          filesChanged: [],
        };
      }

      const extractRefactor = refactors.find(
        (r) => r.name === 'Extract Symbol' || r.name === 'Extract to constant',
      );

      if (!extractRefactor) {
        return {
          success: false,
          message: `Extract constant not available at ${filePath}:${startLine}:${startColumn}

Available refactorings: ${refactors.map((r) => r.name).join(', ')}

Try a different selection or use one of the available refactorings`,
          filesChanged: [],
        };
      }

      logger.info(
        { actions: extractRefactor.actions },
        'Available extract actions',
      );

      const text = validated.text;
      const wholeFile =
        (await isPlainValue(text)) &&
        !(await runsBeforeConstant(filePath, lines.join('\n'), {
          line: startLine,
          offset: startColumn,
        })) &&
        extractRefactor.actions.find(({ description }) =>
          description.endsWith('in module scope'),
        );
      const constantAction =
        wholeFile ||
        extractRefactor.actions.find(
          (a: TSRefactorAction) =>
            a.name.startsWith('constant_scope_') ||
            a.description?.toLowerCase().includes('constant') ||
            a.description?.toLowerCase().includes('enclosing'),
        );

      if (!constantAction) {
        const actionDetails = extractRefactor.actions
          .map((a: TSRefactorAction) => `${a.name} (${a.description})`)
          .join(', ');
        return {
          success: false,
          message: `No constant action available at ${filePath}:${startLine}:${startColumn}

Try:
  1. Place cursor on a variable or constant declaration
  2. Ensure the value is eligible for extraction
  3. Available actions: ${actionDetails}`,
          filesChanged: [],
        };
      }

      await this.formatConfigurator.configureForFile(filePath, lines);

      const edits = await this.tsServer.sendRequest<TSRefactorEditInfo>(
        'getEditsForRefactor',
        {
          file: filePath,
          startLine,
          startOffset: startColumn,
          endLine,
          endOffset: endColumn,
          refactor: extractRefactor.name,
          action: constantAction.name,
        },
      );

      if (!edits || !edits.edits || edits.edits.length === 0) {
        return {
          success: false,
          message: `No edits generated for extract constant at ${filePath}:${startLine}:${startColumn}

Try:
  1. Check that the file is saved and syntactically valid
  2. Ensure TypeScript can parse the selected value
  3. Verify the selection is a valid expression`,
          filesChanged: [],
        };
      }

      const filesChanged: RefactorResult['filesChanged'] = [];
      let generatedConstantName: string | null = null;
      let constantDeclarationLine: number | null = null;
      let constantColumn: number | null = null;

      // Apply edits - TSServer now respects our formatOptions from configure()
      for (const fileEdit of edits.edits) {
        const originalLines = await this.fileOps.readLines(fileEdit.fileName);
        const sortedChanges = this.editApplicator.sortEdits(
          // TypeScript puts it right on top of the function, and indents it
          // when the line above has braces, as an import does
          wholeFile
            ? fileEdit.textChanges.map((change) => ({
                ...change,
                newText: change.newText.replace(/^[ \t]*(const .*\n)$/, '$1\n'),
              }))
            : fileEdit.textChanges,
        );

        const fileChanges = this.editApplicator.buildFileChanges(
          originalLines,
          sortedChanges,
          fileEdit.fileName,
        );
        const updatedLines = this.editApplicator.applyEdits(
          originalLines,
          sortedChanges,
        );

        if (!validated.preview) {
          await this.fileOps.writeLines(fileEdit.fileName, updatedLines);
        }

        filesChanged.push(fileChanges);

        if (!generatedConstantName && fileEdit.fileName === filePath) {
          const declaration = this.processor.findDeclaration(sortedChanges);
          if (declaration) {
            generatedConstantName = declaration.name;
            constantDeclarationLine = declaration.line;
            constantColumn = declaration.column;
          }
        }
      }

      // Return preview if requested
      if (validated.preview) {
        return {
          success: true,
          message: `Preview: Would extract constant${constantName ? ` "${constantName}"` : ''}`,
          filesChanged,
          preview: {
            filesAffected: filesChanged.length,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      if (
        constantName &&
        generatedConstantName &&
        generatedConstantName !== constantName &&
        constantDeclarationLine &&
        constantColumn
      ) {
        await this.tsServer.openFile(filePath);

        const renameResult = (await this.tsServer.sendRequest('rename', {
          file: filePath,
          line: constantDeclarationLine,
          offset: constantColumn,
          findInComments: false,
          findInStrings: false,
        })) as TSRenameResponse | null;

        if (renameResult?.locs) {
          for (const fileLoc of renameResult.locs) {
            const originalLines = await this.fileOps.readLines(fileLoc.file);

            const renamedChanges = fileLoc.locs.map((loc: TSRenameLoc) => ({
              start: loc.start,
              end: loc.end,
              newText: constantName,
            }));

            const sortedChanges = this.editApplicator.sortEdits(renamedChanges);
            const updatedLines = this.editApplicator.applyEdits(
              originalLines,
              sortedChanges,
            );

            await this.fileOps.writeLines(fileLoc.file, updatedLines);

            this.processor.updateFilesChangedAfterRename(
              filesChanged,
              generatedConstantName,
              constantName,
              fileLoc.file,
            );
          }
        }
      }

      const others = wholeFile ? await this.otherUses(filePath, text) : '';

      return {
        success: true,
        message: `Extracted constant${constantName ? ` "${constantName}"` : ''}${others}`,
        filesChanged,
        nextActions: ['organize_imports - Clean up imports if needed'],
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Extract constant failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Check that the file is saved and syntactically valid
  2. Ensure TypeScript can parse the selected value
  3. Verify the selection is a complete expression or literal`,
        filesChanged: [],
      };
    }
  }

  /** The same value elsewhere can mean something else, so it stays as it is */
  private async otherUses(filePath: string, text: string): Promise<string> {
    const lines = await this.fileOps.readLines(filePath);
    const uses = lines.flatMap((line, index) => {
      const isUse =
        this.textConverter.findTextPosition(lines, index + 1, text).success &&
        !/^const [\w$]+ = /.test(line);
      return isUse ? [`${filePath}:${index + 1}: ${line.trim()}`] : [];
    });
    if (uses.length === 0) return '';
    return uses.length > 10
      ? `\n\n${text} is also on ${uses.length} other lines of the file, which are unchanged.`
      : `\n\n${text} is also here, and unchanged:\n${bullets(uses)}`;
  }
}

/**
 * Whether a constant with this value can be at the top of the file. A name in it
 * might not be declared there yet, and an array, an object or a regular
 * expression would be shared by all calls instead of new in each.
 */
async function isPlainValue(text: string): Promise<boolean> {
  const ts = await loadCompiler();
  const { statements } = ts.createSourceFile(
    'value.ts',
    `(${text})`,
    ts.ScriptTarget.Latest,
    true,
  );
  const isPlain = (node: Node): boolean => {
    if (ts.isParenthesizedExpression(node)) return isPlain(node.expression);
    if (ts.isPrefixUnaryExpression(node)) return isPlain(node.operand);
    if (ts.isBinaryExpression(node)) {
      return isPlain(node.left) && isPlain(node.right);
    }
    return (
      ts.isNumericLiteral(node) ||
      ts.isBigIntLiteral(node) ||
      ts.isStringLiteralLike(node) ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword
    );
  };
  const [statement] = statements;
  return (
    statements.length === 1 &&
    ts.isExpressionStatement(statement) &&
    isPlain(statement.expression)
  );
}

/**
 * Whether the function at a position may run before a constant right above it
 * has its value: a function declaration can be called further up in the file,
 * while the file loads. What it says is on the safe side, as it only looks for
 * the names of the functions in that code.
 */
async function runsBeforeConstant(
  file: string,
  text: string,
  position: Position,
): Promise<boolean> {
  const ts = await loadCompiler();
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const { statements } = sourceFile;
  const around = statementAt(sourceFile, position);
  if (!around || !ts.isFunctionDeclaration(around)) return false;

  const functions = statements.flatMap((statement) =>
    ts.isFunctionDeclaration(statement) && statement.name
      ? [wholeWord(statement.name.text)]
      : [],
  );
  return statements
    .slice(0, statements.indexOf(around))
    .some(
      (statement) =>
        !ts.isFunctionDeclaration(statement) &&
        !ts.isExportDeclaration(statement) &&
        functions.some((name) => name.test(statement.getText())),
    );
}
