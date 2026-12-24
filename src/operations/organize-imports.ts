/**
 * Organize imports operation handler
 */

import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type { TSOrganizeImportsResponse } from '../language-servers/typescript/tsserver-types.js';
import { formatValidationError } from '../utils/validation-error.js';
import {
  type EditApplicator,
  keepEmptyBraces,
} from './shared/edit-applicator.js';
import type { FileOperations } from './shared/file-operations.js';
import type { FormatConfigurator } from './shared/format-configurator.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';

export const organizeImportsSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  preview: z.boolean().optional(),
});

export class OrganizeImportsOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private editApplicator: EditApplicator,
    private formatConfigurator: FormatConfigurator,
    private tsServerGuard: TSServerGuard,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = organizeImportsSchema.parse(input);
      const filePath = this.fileOps.resolvePath(validated.filePath);

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      await this.tsServer.openFile(filePath);

      const originalLines = await this.fileOps.readLines(filePath);
      await this.formatConfigurator.configureForFile(filePath, originalLines);

      const result = await this.tsServer.sendRequest<
        TSOrganizeImportsResponse[]
      >('organizeImports', {
        scope: {
          type: 'file',
          args: { file: filePath },
        },
      });

      const sortedChanges = this.editApplicator.sortEdits(
        keepEmptyBraces(
          originalLines.join('\n'),
          result?.[0]?.textChanges ?? [],
        ),
      );
      const updatedLines = this.editApplicator.applyEdits(
        originalLines,
        sortedChanges,
      );

      // tsserver also takes out imports that are in order, and puts them back
      if (updatedLines.join('\n') === originalLines.join('\n')) {
        return {
          success: true,
          message: 'No import changes needed',
          filesChanged: [],
        };
      }

      const fileChanges = this.editApplicator.buildFileChanges(
        originalLines,
        sortedChanges,
        filePath,
      );

      if (validated.preview) {
        return {
          success: true,
          message: 'Preview: Would organize imports',
          filesChanged: [fileChanges],
          preview: {
            filesAffected: 1,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      await this.fileOps.writeLines(filePath, updatedLines);

      return {
        success: true,
        message: 'Organized imports',
        filesChanged: [fileChanges],
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Organize imports failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure the file exists and has valid import statements
  2. Check that all imported modules can be resolved
  3. Verify TypeScript configuration is correct`,
        filesChanged: [],
      };
    }
  }
}
