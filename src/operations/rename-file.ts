/**
 * Rename file operation handler (in-place rename)
 */

import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import type { RefactorResult } from '../language-servers/typescript/tsserver-client.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { FileDiscovery } from './shared/file-discovery.js';
import { describeOldNames, type FileMover } from './shared/file-mover.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';

const renameFileSchema = z.object({
  sourcePath: z.string().min(1, 'Source path cannot be empty'),
  name: z.string().min(1, 'Name cannot be empty'),
  preview: z.boolean().optional(),
});

export class RenameFileOperation {
  constructor(
    private guard: TSServerGuard,
    private discovery: FileDiscovery,
    private helper: FileMover,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = renameFileSchema.parse(input);
      const sourcePath = resolve(validated.sourcePath);
      const directory = dirname(sourcePath);
      const destinationPath = join(directory, validated.name);

      const guardResult = await this.guard.ensureReady();
      if (guardResult) return guardResult;

      const projectStatus =
        await this.discovery.discoverRelatedFiles(sourcePath);
      const result = await this.helper.performMove(
        sourcePath,
        destinationPath,
        validated.preview,
      );

      const warningMessage = this.discovery.buildWarningMessage(
        projectStatus,
        'import updates',
      );

      const oldNames =
        result.success && !validated.preview
          ? await describeOldNames([
              { source: sourcePath, destination: destinationPath },
            ])
          : '';

      return {
        ...result,
        message: result.message + oldNames + warningMessage,
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Rename file failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure source file exists and new name is valid
  2. Check that no other file exists with the new name
  3. Verify the directory is writable`,
        filesChanged: [],
      };
    }
  }
}
