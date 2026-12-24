/**
 * Find references operation handler
 */

import { z } from 'zod';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type {
  TSReferenceEntry,
  TSReferencesResponse,
} from '../language-servers/typescript/tsserver-types.js';
import { formatValidationError } from '../utils/validation-error.js';
import type { FileDiscovery } from './shared/file-discovery.js';
import type { FileOperations } from './shared/file-operations.js';
import type { TextPositionConverter } from './shared/text-position-converter.js';
import type { TSServerGuard } from './shared/tsserver-guard.js';

export const findReferencesSchema = z.object({
  filePath: z.string().min(1, 'File path cannot be empty'),
  line: z.number().int().positive('Line must be a positive integer').optional(),
  text: z.string().min(1, 'Text cannot be empty'),
});

export class FindReferencesOperation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations,
    private textConverter: TextPositionConverter,
    private tsServerGuard: TSServerGuard,
    private fileDiscovery: FileDiscovery,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    try {
      const validated = findReferencesSchema.parse(input);
      const target = await this.fileDiscovery.fileDeclaring(
        this.fileOps.resolvePath(validated.filePath),
        validated.text,
      );
      if (!target.success) {
        return { success: false, message: target.message, filesChanged: [] };
      }
      const { filePath } = target;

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

      const guardResult = await this.tsServerGuard.ensureReady();
      if (guardResult) return guardResult;

      await this.fileDiscovery.discoverUsers(
        filePath,
        {
          line: positionResult.startLine,
          offset: positionResult.startColumn,
        },
        validated.text,
      );

      const references = await this.tsServer.sendRequest<TSReferencesResponse>(
        'references',
        {
          file: filePath,
          line: positionResult.startLine,
          offset: positionResult.startColumn,
        },
      );

      if (!references?.refs || references.refs.length === 0) {
        return {
          success: true,
          message: 'No references found',
          filesChanged: [],
        };
      }

      const fileGroups = new Map<string, TSReferenceEntry[]>();

      for (const ref of references.refs) {
        const group = fileGroups.get(ref.file) ?? [];
        if (!fileGroups.has(ref.file)) {
          fileGroups.set(ref.file, group);
        }
        group.push(ref);
      }

      let message = `Found ${references.refs.length} reference(s) in ${fileGroups.size} file(s):\n`;

      for (const [file, refs] of fileGroups) {
        message += `\n${file}:\n`;
        // Not the text of tsserver, which can have a file as a copy
        const text = await this.fileOps.readLines(file);
        for (const ref of refs) {
          message += `  • Line ${ref.start.line}: ${text[ref.start.line - 1].trim()}\n`;
        }
      }

      return {
        success: true,
        message,
        filesChanged: [],
      };
    } catch (error) {
      if (error instanceof z.ZodError) {
        return formatValidationError(error);
      }

      return {
        success: false,
        message: `Find references failed: ${error instanceof Error ? error.message : String(error)}

Try:
  1. Ensure the file exists and is a valid TypeScript file
  2. Check the position points to a valid symbol
  3. Verify TypeScript project is configured correctly`,
        filesChanged: [],
      };
    }
  }
}
