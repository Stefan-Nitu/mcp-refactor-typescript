/**
 * Move to file operation handler
 */

import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type {
  TSFileEdit,
  TSRefactorEditInfo,
  TSRefactorInfo,
  TSReferencesResponse,
} from '../language-servers/typescript/tsserver-types.js';
import { logger } from '../utils/logger.js';
import { formatValidationError } from '../utils/validation-error.js';
import {
  type EditApplicator,
  keepEmptyBraces,
} from './shared/edit-applicator.js';
import type { FileDiscovery } from './shared/file-discovery.js';
import type { FileOperations } from './shared/file-operations.js';
import type { FormatConfigurator } from './shared/format-configurator.js';
import { describeMentions } from './shared/mentions.js';
import type { ModuleSpecifierPreference } from './shared/module-specifier-preference.js';
import { copyForMove } from './shared/move-copy.js';
import {
  followMovedExports,
  type MovedExports,
  movedExports,
} from './shared/moved-export-follower.js';
import { detectQuoteStyle } from './shared/quote-style.js';
import { dropSelfImports } from './shared/self-import-guard.js';
import type { TextPositionConverter } from './shared/text-position-converter.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';

export const moveToFileSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  line: z.number().int().positive('Line must be a positive integer').optional(),
  text: z.string().min(1, 'Text cannot be empty'),
  destinationPath: z.string().optional(),
  includeHelpers: z.boolean().optional(),
  preview: z.boolean().optional(),
});

export class MoveToFileOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private textConverter: TextPositionConverter,
    private editApplicator: EditApplicator,
    private formatConfigurator: FormatConfigurator,
    private tsServerGuard: TSServerGuard,
    private specifierPreference: ModuleSpecifierPreference,
    private fileDiscovery: FileDiscovery,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = moveToFileSchema.parse(input);
      const { text, destinationPath } = validated;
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

      const { startLine, startColumn, endLine, endColumn } = positionResult;

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      // Every file the move may edit is opened first. tsserver hears late of a
      // change to one it does not have open, and would compute edits for the
      // text from before the previous move
      const discovery = await this.fileDiscovery.discoverRelatedFiles(
        filePath,
        text,
      );

      // Not all of these change: a file can import the symbol through another
      const references = await this.tsServer.sendRequest<TSReferencesResponse>(
        'references',
        { file: filePath, line: startLine, offset: startColumn },
      );
      const selection = {
        file: filePath,
        startLine,
        startOffset: startColumn,
        endLine,
        endOffset: endColumn,
      };
      const resolvedDestination = destinationPath
        ? this.fileOps.resolvePath(destinationPath)
        : await this.nameNewFile(selection);
      const copy = await copyForMove(
        this.tsServer,
        filePath,
        lines.join('\n'),
        { line: startLine, offset: startColumn },
        // An older TypeScript names the new file after the first helper
        validated.includeHelpers ?? resolvedDestination !== undefined,
      );
      const existingDestination =
        resolvedDestination && existsSync(resolvedDestination)
          ? resolvedDestination
          : undefined;
      if (existingDestination) {
        await this.tsServer.openFile(existingDestination);
      }

      const refactors = (await this.tsServer.sendRequest(
        'getApplicableRefactors',
        {
          ...selection,
          ...(resolvedDestination ? { includeInteractiveActions: true } : {}),
        },
      )) as TSRefactorInfo[] | null;

      logger.debug({ refactors }, 'Available refactorings for move');

      if (!refactors || refactors.length === 0) {
        return {
          success: false,
          message: `Cannot move symbol: No refactorings available for "${text}" at ${filePath}:${startLine}

Try:
  1. Select a top-level declaration (function, class, type, interface, const)
  2. Ensure the symbol is exported or a standalone declaration
  3. The selection must cover the full declaration`,
          filesChanged: [],
        };
      }

      const refactorName = resolvedDestination
        ? 'Move to file'
        : 'Move to a new file';
      const moveRefactor = refactors.find((r) => r.name === refactorName);

      logger.info({ actions: moveRefactor?.actions }, 'Available move actions');

      if (!moveRefactor) {
        const available = refactors.map((r) => r.name).join(', ');
        return {
          success: false,
          message: `"${refactorName}" not available for "${text}" at ${filePath}:${startLine}

Available refactorings: ${available}

Tips:
  1. Select a top-level declaration (function, class, type, interface, const)
  2. Ensure the symbol is exported or a standalone declaration
  3. The selection must cover the full declaration`,
          filesChanged: [],
        };
      }

      const moveAction = moveRefactor.actions[0];
      if (!moveAction) {
        return {
          success: false,
          message: 'No move action available',
          filesChanged: [],
        };
      }

      await this.formatConfigurator.configureForFile(
        filePath,
        lines,
        await detectQuoteStyle([
          filePath,
          ...(existingDestination ? [existingDestination] : []),
          ...discovery.relatedFiles,
        ]),
      );

      await this.specifierPreference.configureForFile(filePath);

      const helpersMessage = copy?.helpers.length
        ? `, along with ${new Intl.ListFormat('en').format(copy.helpers)}, which nothing else uses`
        : '';
      if (copy) {
        await this.tsServer.openFileWithContent(filePath, copy.text);
      }

      const request = {
        ...selection,
        ...copy?.range,
        refactor: moveRefactor.name,
        action: moveAction.name,
        ...(resolvedDestination
          ? {
              interactiveRefactorArguments: {
                targetFile: resolvedDestination,
              },
            }
          : {}),
      };
      const edits = await this.tsServer.sendRequest<TSRefactorEditInfo>(
        'getEditsForRefactor',
        request,
      );

      if (!edits || !edits.edits || edits.edits.length === 0) {
        return {
          success: false,
          message: `No edits generated for move operation

This might indicate:
  1. TypeScript LSP encountered an internal error
  2. The selection is invalid or too complex
  3. Try restarting the TypeScript server`,
          filesChanged: [],
        };
      }

      for (const edit of edits.edits) {
        edit.textChanges = keepEmptyBraces(lines.join('\n'), edit.textChanges);
      }

      const fileEdits = await this.addOtherProjects(
        copy ? copy.restore(edits.edits) : edits.edits,
        request,
        await this.fileDiscovery.otherProjectsHolding(
          filePath,
          discovery.relatedFiles,
        ),
        copy?.text ?? lines.join('\n'),
        existingDestination,
      );
      const { unclear, moved } = await this.addReexports(
        fileEdits,
        filePath,
        lines,
        resolvedDestination,
      );
      const compilerOptions =
        await this.specifierPreference.compilerOptions(filePath);
      const filesChanged: RefactorResult['filesChanged'] = [];
      // Every file is read and computed before any is written: writing inside
      // this loop meant a failure part-way through could strip the symbol from
      // its source while the destination was never written
      const staged: Array<{
        path: string;
        lines: string[];
        isNewFile: boolean;
      }> = [];

      for (const fileEdit of fileEdits) {
        if (fileEdit.textChanges.length === 0) continue;

        let isNewFile = false;
        const originalLines = await this.fileOps
          .readLines(fileEdit.fileName)
          .catch(() => {
            isNewFile = true;
            return [''];
          });

        if (isNewFile) {
          const newContent = fileEdit.textChanges
            .map((c) => c.newText)
            .join('');

          staged.push({
            path: fileEdit.fileName,
            lines: newContent.split('\n'),
            isNewFile: true,
          });
          filesChanged.push({
            file: basename(fileEdit.fileName),
            path: fileEdit.fileName,
            edits: [{ line: 1, column: 1, old: '', new: newContent }],
          });
        } else {
          const sortedChanges = this.editApplicator.sortEdits(
            await dropSelfImports(
              fileEdit,
              originalLines.join('\n'),
              compilerOptions,
            ),
          );

          filesChanged.push(
            this.editApplicator.buildFileChanges(
              originalLines,
              sortedChanges,
              fileEdit.fileName,
            ),
          );
          staged.push({
            path: fileEdit.fileName,
            lines: this.editApplicator.applyEdits(originalLines, sortedChanges),
            isNewFile: false,
          });
        }
      }

      if (!validated.preview) {
        for (const { path, lines, isNewFile } of staged) {
          if (isNewFile) {
            await mkdir(dirname(path), { recursive: true });
          }
          await this.fileOps.writeLines(path, lines);
        }
      }

      const unclearMessage = unclear.length
        ? `\n\nWarning: These lines load the old file and may need the moved symbol from the new one. Check them by hand:\n${unclear.map((line) => `  • ${line}`).join('\n')}`
        : '';
      const warningMessage =
        unclearMessage +
        this.fileDiscovery.buildWarningMessage(discovery, 'imports');

      if (validated.preview) {
        return {
          success: true,
          message: `Preview: Would move symbol to ${destinationPath || 'a new file'}${helpersMessage}${warningMessage}`,
          filesChanged,
          preview: {
            filesAffected: filesChanged.length,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      const mentions = moved.has(text)
        ? await describeMentions([text], dirname(filePath), [
            ...filesChanged.map(({ path }) => path),
            ...(references?.refs ?? []).map(
              ({ file, start }) => `${file}:${start.line}`,
            ),
          ])
        : '';

      return {
        success: true,
        message: `Moved symbol to ${destinationPath || 'new file'}${helpersMessage}${mentions}${warningMessage}`,
        filesChanged,
        nextActions: ['organize_imports - Clean up imports in affected files'],
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Move to file failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Check that the file is saved and syntactically valid
  2. Ensure the selected symbol is a top-level declaration
  3. Verify the destination path is valid`,
        filesChanged: [],
      };
    }
  }

  /**
   * The file TypeScript would create for the symbol alone. For a range that
   * starts with a helper, it would take the name of the helper.
   */
  private async nameNewFile(
    selection: Record<string, unknown>,
  ): Promise<string | undefined> {
    const suggestions = await this.tsServer
      .sendRequest<{ newFileName: string }>(
        'getMoveToRefactoringFileSuggestions',
        selection,
      )
      // Unknown to TypeScript before 5.2
      .catch(() => null);
    return suggestions?.newFileName;
  }

  /**
   * A test or script that tsconfig.json leaves out is in a project of its own,
   * and tsserver computes a move within one project. This asks the others for
   * the same move, and adds the files that `edits` does not have yet.
   */
  private async addOtherProjects(
    edits: TSFileEdit[],
    request: { file: string },
    projects: string[],
    sourceText: string,
    existingDestination?: string,
  ): Promise<TSFileEdit[]> {
    if (projects.length > 0 && existingDestination) {
      // A project refuses to move code into a file it does not hold. An import
      // in the source, which they all hold, brings it in; the next sync sends
      // tsserver the source from disk again
      await this.tsServer.openFileWithContent(
        request.file,
        `${sourceText}\nimport ${JSON.stringify(existingDestination)};`,
      );
    }

    const byFile = new Map(edits.map((edit) => [edit.fileName, edit]));
    for (const projectFileName of projects) {
      const result = await this.tsServer.sendRequest<TSRefactorEditInfo>(
        'getEditsForRefactor',
        { ...request, projectFileName },
      );
      for (const edit of result?.edits ?? []) {
        if (!byFile.has(edit.fileName)) byFile.set(edit.fileName, edit);
      }
    }
    return [...byFile.values()];
  }

  /**
   * TypeScript only moves `import` statements along. This adds the re-exports
   * and dynamic imports to `edits`, and returns the lines to check by hand and
   * the exports that moved.
   */
  private async addReexports(
    edits: TSFileEdit[],
    filePath: string,
    lines: string[],
    destination = edits.find(({ fileName }) => !existsSync(fileName))?.fileName,
  ): Promise<{ unclear: string[]; moved: MovedExports }> {
    const editOf = (path: string) =>
      edits.find(({ fileName }) => this.fileOps.resolvePath(fileName) === path);
    const linesAfter = this.editApplicator.applyEdits(
      lines,
      this.editApplicator.sortEdits(editOf(filePath)?.textChanges ?? []),
    );
    const moved = await movedExports(
      filePath,
      lines.join('\n'),
      linesAfter.join('\n'),
    );
    if (!destination || moved.size === 0) return { unclear: [], moved };

    // Renaming the file would change every path that leads to it, so tsserver
    // finds them all here, with what each becomes
    const paths = await this.tsServer.sendRequest<TSFileEdit[]>(
      'getEditsForFileRename',
      { oldFilePath: filePath, newFilePath: destination },
    );

    const unclear: string[] = [];
    for (const { fileName, textChanges } of paths ?? []) {
      const path = this.fileOps.resolvePath(fileName);
      const isMoving =
        path === filePath || path === this.fileOps.resolvePath(destination);
      // tsconfig.json is there too when it lists the file
      if (isMoving || path.endsWith('.json')) continue;

      const fileLines = await this.fileOps.readLines(path);
      const found = await followMovedExports(
        path,
        fileLines.join('\n'),
        textChanges,
        moved,
      );
      if (found.textChanges.length > 0) {
        const edit = editOf(path);
        if (edit) edit.textChanges.push(...found.textChanges);
        else edits.push({ fileName, textChanges: found.textChanges });
      }
      for (const line of found.unclear) {
        unclear.push(`${path}:${line}: ${fileLines[line - 1].trim()}`);
      }
    }
    return { unclear, moved };
  }
}
