/**
 * Helper for performing file moves with TypeScript import updates
 */

import { lstatSync } from 'node:fs';
import { mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../../language-servers/typescript/tsserver-client.js';
import type { TSFileEdit } from '../../language-servers/typescript/tsserver-types.js';
import { logger } from '../../utils/logger.js';
import { EditApplicator } from './edit-applicator.js';
import { FileDiscovery } from './file-discovery.js';
import { FileOperations } from './file-operations.js';
import { StringLiteralPathUpdater } from './string-literal-path-updater.js';

export function destinationTaken(
  sourcePath: string,
  destinationPath: string,
): RefactorResult {
  return {
    success: false,
    message: `Cannot move ${sourcePath} to ${destinationPath}: the destination already exists. Choose a path that is not taken.`,
    filesChanged: [],
  };
}

/**
 * Asked before every move, because `rename()` overwrites a file without a word.
 * File ids are read as bigints: those of NTFS do not fit in a number, and two
 * files rounded to one id would look like the same file.
 */
function isTaken(sourcePath: string, destinationPath: string): boolean {
  const destination = lstatSync(destinationPath, {
    bigint: true,
    throwIfNoEntry: false,
  });
  if (!destination) return false;

  // On a case-insensitive disk, user.ts itself is found at User.ts
  const source = lstatSync(sourcePath, { bigint: true });
  return destination.ino !== source.ino || destination.dev !== source.dev;
}

export class FileMover {
  constructor(
    private tsServer: TypeScriptServer,
    private fileOps: FileOperations = new FileOperations(),
    private editApplicator: EditApplicator = new EditApplicator(),
    private mockUpdater: StringLiteralPathUpdater = new StringLiteralPathUpdater(),
    private discovery: FileDiscovery = new FileDiscovery(tsServer),
  ) {}

  async performMove(
    sourcePath: string,
    destinationPath: string,
    preview?: boolean,
  ): Promise<RefactorResult> {
    if (isTaken(sourcePath, destinationPath)) {
      return destinationTaken(sourcePath, destinationPath);
    }

    const edits =
      (await this.tsServer.sendRequest<TSFileEdit[]>('getEditsForFileRename', {
        oldFilePath: sourcePath,
        newFilePath: destinationPath,
      })) ?? [];

    // Listed with no edits of its own, so that its mock paths are updated below
    for (const fileName of await this.discovery.filesMentioning(sourcePath)) {
      if (edits.some((edit) => edit.fileName === fileName)) continue;
      const mockUpdates = this.mockUpdater.findMockPathUpdates(
        (await this.fileOps.readLines(fileName)).join('\n'),
        fileName,
        sourcePath,
        destinationPath,
      );
      if (mockUpdates.length > 0) edits.push({ fileName, textChanges: [] });
    }

    if (edits.length === 0) {
      if (preview) {
        return {
          success: true,
          message: `Preview: Would move file (no import updates needed)`,
          filesChanged: [],
          preview: {
            filesAffected: 1,
            estimatedTime: '< 1s',
            command: 'Run again with preview: false to apply changes',
          },
        };
      }

      await this.ensureDirectoryExists(destinationPath);
      await rename(sourcePath, destinationPath);
      await this.syncMovedFile(sourcePath, destinationPath, []);

      return {
        success: true,
        message: 'File moved (no import updates needed)',
        filesChanged: [],
        nextActions: ['find_references - Verify no references were missed'],
      };
    }

    const filesChanged: RefactorResult['filesChanged'] = [];
    const processedFiles = new Set<string>();

    for (const fileEdit of edits) {
      const originalLines = await this.fileOps.readLines(fileEdit.fileName);
      const fileContent = originalLines.join('\n');

      const mockUpdates = this.mockUpdater.findMockPathUpdates(
        fileContent,
        fileEdit.fileName,
        sourcePath,
        destinationPath,
      );

      const allTextChanges = [...fileEdit.textChanges];
      for (const mockUpdate of mockUpdates) {
        const start = {
          line: mockUpdate.line,
          offset: mockUpdate.column,
        };
        // tsserver updates import('./x.js') itself, and a second edit would
        // land on text the first one has already changed
        const alreadyEdited = fileEdit.textChanges.some(
          (change) =>
            change.start.line === start.line &&
            change.start.offset === start.offset,
        );
        if (alreadyEdited) continue;

        const end = {
          line: mockUpdate.line,
          offset: mockUpdate.column + mockUpdate.old.length,
        };

        allTextChanges.push({
          start,
          end,
          newText: mockUpdate.new,
        });
      }

      const sortedChanges = this.editApplicator.sortEdits(allTextChanges);
      const fileChanges = this.editApplicator.buildFileChanges(
        originalLines,
        sortedChanges,
        fileEdit.fileName,
      );
      const updatedLines = this.editApplicator.applyEdits(
        originalLines,
        sortedChanges,
      );

      if (!preview) {
        await this.fileOps.writeLines(fileEdit.fileName, updatedLines);
      }

      filesChanged.push(fileChanges);
      processedFiles.add(fileEdit.fileName);
    }

    if (preview) {
      return {
        success: true,
        message: `Preview: Would move file and update ${filesChanged.length} import(s)`,
        filesChanged,
        preview: {
          filesAffected: filesChanged.length + 1,
          estimatedTime: '< 1s',
          command: 'Run again with preview: false to apply changes',
        },
      };
    }

    await this.ensureDirectoryExists(destinationPath);
    await rename(sourcePath, destinationPath);
    await this.syncMovedFile(sourcePath, destinationPath, edits);

    return {
      success: true,
      message: `Moved file and updated ${filesChanged.length} import(s)`,
      filesChanged,
      nextActions: [
        'organize_imports - Clean up import statements',
        'fix_all - Fix any errors from the move',
      ],
    };
  }

  /**
   * tsserver still serves the in-memory copy opened during discovery, so it has
   * to be told the file left its old path - otherwise the next file in a batch
   * is computed against a project where this move never happened. Best effort:
   * the move is already on disk, a stale server view must not fail it.
   */
  private async syncMovedFile(
    sourcePath: string,
    destinationPath: string,
    edits: TSFileEdit[],
  ): Promise<void> {
    try {
      await this.tsServer.closeFile(sourcePath);
      await this.tsServer.openFile(destinationPath);

      for (const fileEdit of edits) {
        if (fileEdit.fileName === sourcePath) continue;
        await this.tsServer.reloadFile(fileEdit.fileName);
      }
    } catch (error) {
      logger.debug(
        { sourcePath, destinationPath, error },
        'Failed to sync moved file in tsserver',
      );
    }
  }

  private async ensureDirectoryExists(filePath: string): Promise<void> {
    const dir = dirname(filePath);
    await mkdir(dir, { recursive: true });
  }
}
