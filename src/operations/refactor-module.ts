/**
 * Refactor module operation - combines move_file + organize_imports + fix_all
 */

import { basename, resolve } from 'node:path';
import { z } from 'zod';
import type { RefactorResult } from '../language-servers/typescript/tsserver-client.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { FixAllOperation } from './fix-all.js';
import type { MoveFileOperation } from './move-file.js';
import type { OrganizeImportsOperation } from './organize-imports.js';
import { describeOldNames } from './shared/file-mover.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';

const refactorModuleSchema = z.object({
  sourcePath: z.string().min(1, 'Source path cannot be empty'),
  destinationPath: z.string().min(1, 'Destination path cannot be empty'),
  preview: z.boolean().optional(),
});

export class RefactorModuleOperation {
  constructor(
    private tsServerGuard: TSServerGuard,
    private moveFileOp: MoveFileOperation,
    private organizeImportsOp: OrganizeImportsOperation,
    private fixAllOp: FixAllOperation,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = refactorModuleSchema.parse(input);
      const sourcePath = resolve(validated.sourcePath);
      const destinationPath = resolve(validated.destinationPath);

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      const allFilesChanged: RefactorResult['filesChanged'] = [];
      const steps: string[] = [];

      // Step 1: Move file
      const moveResult = await this.moveFileOp.execute({
        sourcePath,
        destinationPath,
        preview: validated.preview,
      });

      if (!moveResult.success) {
        return moveResult;
      }

      steps.push(`✓ Moved file to ${destinationPath}`);
      allFilesChanged.push(...moveResult.filesChanged);

      if (validated.preview) {
        return {
          success: true,
          message: `Preview: Would refactor module (move + organize + fix)
${steps.join('\n')}
Next steps: organize imports, fix errors`,
          filesChanged: allFilesChanged,
          preview: {
            filesAffected: moveResult.preview?.filesAffected ?? 0,
            estimatedTime: '< 2s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      // The move writes the module's own import updates before renaming it, so
      // it reports them under sourcePath, which no longer exists
      const movedModule = allFilesChanged.find((f) => f.path === sourcePath);
      if (movedModule) {
        movedModule.file = basename(destinationPath);
        movedModule.path = destinationPath;
      }

      // Step 2: Organize imports for all affected files. The move lists only
      // the files it edited, which need not include the module it moved
      const uniqueFiles = [
        ...new Set([destinationPath, ...allFilesChanged.map((f) => f.path)]),
      ];

      for (const file of uniqueFiles) {
        const organizeResult = await this.organizeImportsOp.execute({
          filePath: file,
        });
        if (organizeResult.success && organizeResult.filesChanged.length > 0) {
          steps.push(`✓ Organized imports in ${file.split('/').pop()}`);
          // Add to filesChanged if not already there (based on path)
          for (const changed of organizeResult.filesChanged) {
            if (!allFilesChanged.find((f) => f.path === changed.path)) {
              allFilesChanged.push(changed);
            }
          }
        }
      }

      // Step 3: Fix all errors in affected files
      for (const file of uniqueFiles) {
        const fixResult = await this.fixAllOp.execute({ filePath: file });
        if (fixResult.success && fixResult.filesChanged.length > 0) {
          steps.push(`✓ Fixed errors in ${file.split('/').pop()}`);
          // Add to filesChanged if not already there (based on path)
          for (const changed of fixResult.filesChanged) {
            if (!allFilesChanged.find((f) => f.path === changed.path)) {
              allFilesChanged.push(changed);
            }
          }
        }
      }

      const oldNames = await describeOldNames([
        { source: sourcePath, destination: destinationPath },
      ]);

      return {
        success: true,
        message: `Refactored module successfully:
${steps.join('\n')}${oldNames}`,
        filesChanged: allFilesChanged,
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }
      return {
        success: false,
        message: `Refactor module failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure source file exists
  2. Check destination path is valid
  3. Verify TypeScript project is configured correctly`,
        filesChanged: [],
      };
    }
  }
}
