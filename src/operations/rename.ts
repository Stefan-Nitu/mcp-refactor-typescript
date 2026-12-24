/**
 * Rename operation handler
 */

import { dirname } from 'node:path';
import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { EditApplicator } from './shared/edit-applicator.js';
import type { FileDiscovery } from './shared/file-discovery.js';
import type { FileOperations } from './shared/file-operations.js';
import { describeMentions } from './shared/mentions.js';
import { findRenameEdits } from './shared/rename-edits.js';
import type { TextPositionConverter } from './shared/text-position-converter.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';

export const renameSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  line: z.number().int().positive('Line must be a positive integer').optional(),
  text: z.string().min(1, 'Text cannot be empty'),
  name: z.string().min(1, 'Name cannot be empty'),
  preview: z.boolean().optional(),
});

export class RenameOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private textConverter: TextPositionConverter,
    private editApplicator: EditApplicator,
    private tsServerGuard: TSServerGuard,
    private fileDiscovery: FileDiscovery,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = renameSchema.parse(input);
      const target = await this.fileDiscovery.fileDeclaring(
        this.fileOps.resolvePath(validated.filePath),
        validated.text,
      );
      if (!target.success) {
        return { success: false, message: target.message, filesChanged: [] };
      }
      const absoluteFilePath = target.filePath;

      const lines = await this.fileOps.readLines(absoluteFilePath);
      const positionResult = await this.textConverter.locate(
        absoluteFilePath,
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

      const { startLine: line, startColumn: column } = positionResult;

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      const projectStatus = await this.fileDiscovery.discoverUsers(
        absoluteFilePath,
        { line, offset: column },
        validated.text,
      );

      const rename = await findRenameEdits(
        this.tsServer,
        projectStatus.declaration,
        validated.name,
        async (file) => (await this.fileOps.readLines(file)).join('\n'),
      );

      if (!rename?.info.canRename) {
        const reason =
          rename?.info.localizedErrorMessage ??
          `No symbol found for "${validated.text}"`;
        return {
          success: false,
          message: `Cannot rename: ${reason} at ${absoluteFilePath}:${line}

Try:
  1. Check that the text is a valid identifier
  2. Use find_references to verify the symbol exists
  3. Ensure the file is saved and TypeScript can analyze it`,
          filesChanged: [],
        };
      }

      const filesChanged: RefactorResult['filesChanged'] = [];
      // Every file is read and computed before any is written: writing inside
      // this loop meant a failure part-way through left the symbol renamed in
      // the files already visited and untouched in the rest
      const staged: Array<{ path: string; lines: string[] }> = [];

      for (const { file, changes } of rename.files) {
        const originalLines = await this.fileOps.readLines(file);
        const sortedChanges = this.editApplicator.sortEdits(changes);
        filesChanged.push(
          this.editApplicator.buildFileChanges(
            originalLines,
            sortedChanges,
            file,
          ),
        );
        staged.push({
          path: file,
          lines: this.editApplicator.applyEdits(originalLines, sortedChanges),
        });
      }

      if (!validated.preview) {
        for (const { path, lines } of staged) {
          await this.fileOps.writeLines(path, lines);
        }
      }

      const warningMessage = this.fileDiscovery.buildWarningMessage(
        projectStatus,
        'references',
      );

      if (validated.preview) {
        return {
          success: true,
          message: `Preview: Would rename to "${validated.name}" in ${filesChanged.length} file(s)${warningMessage}`,
          filesChanged,
          preview: {
            filesAffected: filesChanged.length,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      // Other files can only mean this symbol when they can reach it
      const { displayName, kindModifiers = '' } = rename.info;
      const isShared =
        filesChanged.length > 1 || kindModifiers.split(',').includes('export');
      const mentions = isShared
        ? await describeMentions(
            [displayName ?? validated.text],
            dirname(absoluteFilePath),
          )
        : '';

      return {
        success: true,
        message: `Renamed to "${validated.name}"${mentions}${warningMessage}`,
        filesChanged,
        nextActions: [
          'organize_imports - Clean up import statements',
          'fix_all - Fix any type errors from rename',
        ],
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Rename failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure the file exists and is a valid TypeScript file
  2. Check that the TypeScript project is configured correctly
  3. Verify the new name is a valid identifier`,
        filesChanged: [],
      };
    }
  }
}
