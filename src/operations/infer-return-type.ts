import type {
  ArrowFunction,
  FunctionDeclaration,
  FunctionExpression,
  MethodDeclaration,
  Node,
} from 'typescript';
import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type {
  TSFileEdit,
  TSRefactorAction,
  TSRefactorEditInfo,
  TSRefactorInfo,
} from '../language-servers/typescript/tsserver-types.js';
import type { Operation } from '../registry.js';
import { logger } from '../utils/logger.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { EditApplicator } from './shared/edit-applicator.js';
import type { FileOperations } from './shared/file-operations.js';
import { offsetOf, type Position, positionOf } from './shared/text-offsets.js';
import type { TextPositionConverter } from './shared/text-position-converter.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';
import { loadCompiler } from './shared/typescript-compiler.js';

export const inferReturnTypeSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  // Without text, every function in the file
  line: z.number().int().positive('Line must be a positive integer').optional(),
  text: z.string().min(1, 'Text cannot be empty').optional(),
  preview: z.boolean().optional(),
});

/** What TypeScript calls this refactoring, and its only action */
const INFER_RETURN_TYPE = 'Infer function return type';

export class InferReturnTypeOperation implements Operation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private textConverter: TextPositionConverter,
    private editApplicator: EditApplicator,
    private tsServerGuard: TSServerGuard,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = inferReturnTypeSchema.parse(input);
      const { text, preview } = validated;
      const filePath = this.fileOps.resolvePath(validated.filePath);

      const lines = await this.fileOps.readLines(filePath);
      if (text === undefined) {
        return await this.inferForFile(filePath, lines.join('\n'), preview);
      }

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

      const { line, offset: column } = await functionAt(
        filePath,
        lines.join('\n'),
        {
          line: positionResult.startLine,
          offset: positionResult.startColumn,
        },
      );

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      await this.tsServer.openFile(filePath);

      const refactors = (await this.tsServer.sendRequest(
        'getApplicableRefactors',
        {
          file: filePath,
          startLine: line,
          startOffset: column,
          endLine: line,
          endOffset: column,
          triggerReason: 'invoked',
          kind: 'refactor.rewrite.function.returnType',
        },
      )) as TSRefactorInfo[] | null;

      logger.debug({ refactors }, 'Available refactorings');

      if (!refactors || refactors.length === 0) {
        return {
          success: false,
          message: `Cannot infer return type: Not available at ${filePath}:${line}:${column}

Try:
  1. Place cursor on a function name or signature
  2. Ensure the function doesn't already have a return type
  3. Verify TypeScript can infer the return type from the implementation`,
          filesChanged: [],
        };
      }

      const inferRefactor = refactors.find(
        (r) =>
          r.name.toLowerCase().includes('infer') ||
          r.name.toLowerCase().includes('return'),
      );

      if (!inferRefactor) {
        return {
          success: false,
          message: `Infer return type refactor not available at ${filePath}:${line}:${column}

Available refactorings: ${refactors.map((r) => r.name).join(', ')}

Try a different location or use one of the available refactorings`,
          filesChanged: [],
        };
      }

      const inferAction =
        inferRefactor.actions.find(
          (a: TSRefactorAction) =>
            a.description.toLowerCase().includes('infer') ||
            a.description.toLowerCase().includes('return'),
        ) || inferRefactor.actions[0];

      if (!inferAction) {
        return {
          success: false,
          message: `No infer return type action available at ${filePath}:${line}:${column}

Try:
  1. The function might already have an explicit return type
  2. Ensure the function has a return statement
  3. Verify TypeScript can analyze the function body`,
          filesChanged: [],
        };
      }

      const edits = await this.tsServer.sendRequest<TSRefactorEditInfo>(
        'getEditsForRefactor',
        {
          file: filePath,
          startLine: line,
          startOffset: column,
          endLine: line,
          endOffset: column,
          refactor: inferRefactor.name,
          action: inferAction.name,
        },
      );

      if (!edits || !edits.edits || edits.edits.length === 0) {
        return {
          success: false,
          message: `No edits generated for infer return type at ${filePath}:${line}:${column}

Try:
  1. Check that the file is saved and syntactically valid
  2. Ensure TypeScript can analyze the function's return values
  3. Verify the function body is complete and type-checkable`,
          filesChanged: [],
        };
      }

      return await this.apply(
        edits.edits,
        preview
          ? 'Preview: Would infer return type'
          : 'Inferred return type successfully',
        preview,
      );
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      logger.error({ err: error }, 'Infer return type failed');

      return {
        success: false,
        message: `Infer return type failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Check that the file is saved and syntactically valid
  2. Ensure TypeScript can parse the function
  3. Verify the function has a determinable return type`,
        filesChanged: [],
      };
    }
  }

  private async inferForFile(
    filePath: string,
    text: string,
    preview?: boolean,
  ): Promise<RefactorResult> {
    const functions = await functionsWithoutType(filePath, text);
    if (functions.length === 0) {
      return {
        success: true,
        message: 'No function without a return type',
        filesChanged: [],
      };
    }

    const guardResult = await this.tsServerGuard.ensureReady();
    if (guardResult) return guardResult;
    await this.tsServer.openFile(filePath);

    // Each type goes behind the parameters of its own function, so all edits
    // can be computed on the text as it is
    const names: string[] = [];
    const textChanges: TSFileEdit['textChanges'] = [];
    for (const { name, position } of functions) {
      const result = await this.tsServer.sendRequest<TSRefactorEditInfo>(
        'getEditsForRefactor',
        {
          file: filePath,
          startLine: position.line,
          startOffset: position.offset,
          endLine: position.line,
          endOffset: position.offset,
          refactor: INFER_RETURN_TYPE,
          action: INFER_RETURN_TYPE,
        },
      );
      const changes = result?.edits[0]?.textChanges ?? [];
      if (changes.length > 0) names.push(name);
      textChanges.push(...changes);
    }

    if (names.length === 0) {
      return {
        success: false,
        message: `TypeScript infers no return type for any function in ${filePath}

Try:
  1. Check that it is a TypeScript file: JavaScript has no return types
  2. Check that the file is syntactically valid`,
        filesChanged: [],
      };
    }

    return await this.apply(
      [{ fileName: filePath, textChanges }],
      `${preview ? 'Preview: Would add' : 'Added'} the return type of ${names.length} function${names.length === 1 ? '' : 's'}: ${names.join(', ')}`,
      preview,
    );
  }

  private async apply(
    edits: TSFileEdit[],
    message: string,
    preview?: boolean,
  ): Promise<RefactorResult> {
    const filesChanged: RefactorResult['filesChanged'] = [];

    for (const { fileName, textChanges } of edits) {
      const originalLines = await this.fileOps.readLines(fileName);
      const sortedChanges = this.editApplicator.sortEdits(textChanges);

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

    return {
      success: true,
      message,
      filesChanged,
      ...(preview
        ? {
            preview: {
              filesAffected: filesChanged.length,
              estimatedTime: '< 1s',
              command: 'Run again with preview: false to apply changes',
            },
          }
        : {
            nextActions: ['organize_imports - Add any missing type imports'],
          }),
    };
  }
}

/**
 * Where to ask for the return type of the function named at a position. For
 * TypeScript, the name of `const f = () => 1` is not part of the function.
 */
async function functionAt(
  filePath: string,
  text: string,
  position: Position,
): Promise<Position> {
  const ts = await loadCompiler();
  const file = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const at = offsetOf(text, position);

  let found = position;
  const visit = (node: Node): void => {
    if (node.pos > at || node.end < at) return;
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isPropertyDeclaration(node)) &&
      node.name.getStart() === at &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer))
    ) {
      found = positionOf(text, node.initializer.getStart());
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

interface NamedFunction {
  name: string;
  node:
    | ArrowFunction
    | FunctionDeclaration
    | FunctionExpression
    | MethodDeclaration;
}

/** The functions and methods at the top level of a file, but not callbacks */
async function functionsWithoutType(
  filePath: string,
  text: string,
): Promise<Array<{ name: string; position: Position }>> {
  const ts = await loadCompiler();
  const file = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );

  return file.statements
    .flatMap((statement): NamedFunction[] => {
      if (ts.isFunctionDeclaration(statement)) {
        return [{ name: statement.name?.text ?? 'default', node: statement }];
      }
      if (ts.isClassDeclaration(statement)) {
        return statement.members
          .filter(ts.isMethodDeclaration)
          .map((node) => ({ name: node.name.getText(), node }));
      }
      if (!ts.isVariableStatement(statement)) return [];
      return statement.declarationList.declarations.flatMap(
        ({ name, type, initializer: node }) =>
          !type &&
          node &&
          (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
            ? [{ name: name.getText(), node }]
            : [],
      );
    })
    .filter(({ node }) => !node.type && node.body)
    .map(({ name, node }) => ({
      name,
      position: positionOf(text, (node.name ?? node).getStart()),
    }));
}
