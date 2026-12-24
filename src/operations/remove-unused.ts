/**
 * Remove unused code operation handler
 */

import { basename, dirname, join } from 'node:path';
import type { DeclarationStatement, NamedExports } from 'typescript';
import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type {
  TSCombinedCodeFix,
  TSDiagnostic,
  TSReferencesResponse,
  TSTextChange,
} from '../language-servers/typescript/tsserver-types.js';
import { formatValidationError } from '../utils/validation-error.js';
import { bullets } from './shared/bullets.js';
import { readCompilerOptions } from './shared/compiler-options.js';
import type { EditApplicator } from './shared/edit-applicator.js';
import {
  type FileDiscovery,
  findNearestTsconfigDirectory,
} from './shared/file-discovery.js';
import type { FileOperations } from './shared/file-operations.js';
import { closeGaps, lineEdits } from './shared/line-diff.js';
import {
  describeKept,
  type KeptDeclaration,
  keepSideEffects,
} from './shared/side-effect-guard.js';
import { positionOf } from './shared/text-offsets.js';
import { declaredNames } from './shared/top-level-names.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';
import { loadCompiler } from './shared/typescript-compiler.js';

// Declared but never read (6133) or never used (6196), and an import
// declaration none of whose names are used (6192)
const UNUSED_CODES = new Set([6133, 6192, 6196]);

// TypeScript splits its unused-identifier fixes by the diagnostic behind each
// edit: the first family skips every import except a namespace import beside
// a used default one, and the second takes exactly the imports the first
// skips. Both are computed from the same text and their edits are applied
// without reconciling overlaps, so no import may be edited by both - nor by
// organizeImports, which rewrites every import in the file
const FIX_IDS = ['unusedIdentifier_delete', 'unusedIdentifier_deleteImports'];

const MAX_ROUNDS = 10;

export const removeUnusedSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  preview: z.boolean().optional(),
});

export class RemoveUnusedOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private editApplicator: EditApplicator,
    private tsServerGuard: TSServerGuard,
    /** For a call with one file, which also hears what this means for others */
    private fileDiscovery?: FileDiscovery,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = removeUnusedSchema.parse(input);
      const filePath = this.fileOps.resolvePath(validated.filePath);

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      await this.tsServer.openFile(filePath);

      const before = (await this.fileOps.readLines(filePath)).join('\n');
      const exportsNote = await this.describeExports(filePath, before);
      let after = before;
      let count = 0;
      const kept: KeptDeclaration[] = [];
      // What is left can have been used by the removed code alone
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const found = (await this.reportsUnusedCode(filePath))
          ? await this.unusedCode(filePath)
          : [];
        if (found.length === 0) break;

        const result = await keepSideEffects(filePath, after, found);
        const known = new Set(kept.map(({ name }) => name));
        const lines = after.split('\n');
        for (const declaration of result.kept) {
          if (known.has(declaration.name)) continue;
          // The line it has in the file, which an earlier round has moved
          const line =
            round === 0
              ? declaration.line
              : before.split('\n').indexOf(lines[declaration.line - 1]) + 1;
          kept.push({ ...declaration, line });
        }
        if (result.changes.length === 0) break;

        count += result.changes.length;
        after = this.editApplicator
          .applyEdits(
            after.split('\n'),
            this.editApplicator.sortEdits(result.changes),
          )
          .join('\n');
        await this.tsServer.openFileWithContent(filePath, after);
      }

      const keptNote = describeKept(kept, validated.preview === true);
      if (count === 0) {
        return {
          success: true,
          message:
            (kept.length > 0
              ? `No unused code to remove${keptNote}`
              : 'No unused code found') + exportsNote,
          filesChanged: [],
        };
      }

      after = closeGaps(before, after);
      const importsNote = await this.describeImports(filePath, before, after);
      const notes = keptNote + importsNote + exportsNote;
      const filesChanged = [
        {
          file: basename(filePath),
          path: filePath,
          edits: lineEdits(before, after),
        },
      ];

      if (validated.preview) {
        return {
          success: true,
          message: `Preview: Would remove ${count} unused declaration(s)${notes}`,
          filesChanged,
          preview: {
            filesAffected: 1,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      await this.fileOps.writeLines(filePath, after.split('\n'));

      return {
        success: true,
        message: `Removed ${count} unused declaration(s)${notes}`,
        filesChanged,
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Remove unused failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure the file exists and is a valid TypeScript file
  2. Check that TypeScript can compile the file`,
        filesChanged: [],
      };
    }
  }

  /** Whether a module was still loaded for an import that nothing used */
  private async describeImports(
    filePath: string,
    before: string,
    after: string,
  ): Promise<string> {
    if (!this.fileDiscovery) return '';
    const left = await importedModules(filePath, after);
    const gone = (await importedModules(filePath, before)).filter(
      (module) => !left.includes(module),
    );
    if (gone.length === 0) return '';

    const folder = findNearestTsconfigDirectory(dirname(filePath));
    const { verbatimModuleSyntax } = folder
      ? await readCompilerOptions(join(folder, 'tsconfig.json'))
      : {};
    const wasLoaded = verbatimModuleSyntax || !/\.[cm]?tsx?$/.test(filePath);
    const [it, was, does] =
      gone.length === 1 ? ['it', 'was', 'does'] : ['them', 'were', 'do'];
    const they = gone.length === 1 ? 'it' : 'they';
    return `\n\nNo longer imported: ${new Intl.ListFormat('en').format(gone)}. ${
      wasLoaded
        ? `Until now ${they} ${was} still loaded, so check that nothing relies on what ${they} ${does} then.`
        : `TypeScript left ${it} out of the compiled code already, as nothing used ${it}.`
    }`;
  }

  private async describeExports(
    filePath: string,
    text: string,
  ): Promise<string> {
    if (!this.fileDiscovery) return '';
    const ts = await loadCompiler();
    const { statements } = ts.createSourceFile(
      filePath,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const exported = statements.flatMap((statement) => {
      if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
        // Asked for at this word, tsserver knows who imports it
        const start = statement.getStart();
        return [{ name: 'default', at: text.indexOf('default', start) }];
      }
      const isDeclared =
        ts.getCombinedModifierFlags(statement as DeclarationStatement) &
        ts.ModifierFlags.Export;
      const isList =
        ts.isExportDeclaration(statement) &&
        !statement.moduleSpecifier &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause);
      const names = isList
        ? (statement.exportClause as NamedExports).elements.map(
            ({ name }) => name,
          )
        : isDeclared
          ? declaredNames(ts, statement)
          : [];
      return names.map((name) => ({ name: name.text, at: name.getStart() }));
    });
    if (exported.length === 0) return '';

    await this.fileDiscovery.discoverRelatedFiles(filePath);
    const unused: string[] = [];
    for (const { name, at } of exported) {
      const { line, offset } = positionOf(text, at);
      const found = await this.tsServer.sendRequest<TSReferencesResponse>(
        'references',
        { file: filePath, line, offset },
      );
      if (found?.refs.every(({ file }) => file === filePath)) {
        unused.push(`Line ${line}: ${name}`);
      }
    }
    return unused.length > 0
      ? `\n\nNo other file uses these exports, which stay:\n${bullets(unused)}`
      : '\n\nEvery export declared here is used by another file.';
  }

  private async unusedCode(filePath: string): Promise<TSTextChange[]> {
    const changes: TSTextChange[] = [];
    for (const fixId of FIX_IDS) {
      const combinedFix = await this.tsServer.sendRequest<TSCombinedCodeFix>(
        'getCombinedCodeFix',
        {
          scope: {
            type: 'file',
            args: { file: filePath },
          },
          fixId,
        },
      );

      for (const fileEdit of combinedFix?.changes ?? []) {
        if (fileEdit.fileName === filePath) {
          changes.push(...fileEdit.textChanges);
        }
      }
    }
    return changes;
  }

  /**
   * TypeScript reports unused code as suggestions, except where noUnusedLocals
   * or noUnusedParameters makes it an error - and then it is reported among
   * the semantic diagnostics instead, and the suggestions leave it out
   */
  private async reportsUnusedCode(filePath: string): Promise<boolean> {
    for (const command of [
      'suggestionDiagnosticsSync',
      'semanticDiagnosticsSync',
    ]) {
      const diagnostics = await this.tsServer.sendRequest<TSDiagnostic[]>(
        command,
        {
          file: filePath,
          includeLinePosition: true,
        },
      );

      if (diagnostics?.some(({ code }) => UNUSED_CODES.has(code))) {
        return true;
      }
    }

    return false;
  }
}

/** What a file imports for its values. An import of types is never loaded */
async function importedModules(
  filePath: string,
  text: string,
): Promise<string[]> {
  const ts = await loadCompiler();
  const { statements } = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  return statements.flatMap((statement) =>
    ts.isImportDeclaration(statement) &&
    !statement.importClause?.isTypeOnly &&
    ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : [],
  );
}
