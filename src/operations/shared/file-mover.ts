/**
 * Helper for performing file moves with TypeScript import updates
 */

import { lstatSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../../language-servers/typescript/tsserver-client.js';
import type { TSFileEdit } from '../../language-servers/typescript/tsserver-types.js';
import { logger } from '../../utils/logger.js';
import { EditApplicator } from './edit-applicator.js';
import { FileDiscovery } from './file-discovery.js';
import { FileOperations } from './file-operations.js';
import { describeMentions } from './mentions.js';
import { mocksAsImports } from './mock-copy.js';
import { importNames, moduleName } from './module-names.js';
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

/**
 * Says where the repository still has the old names of moved files. One that
 * kept its name is looked for with as many folders as the new path does not end
 * with, and an `index` not at all: it is imported by its folder, and most
 * folders have one. Neither is one that is still in its folder, with another
 * extension.
 */
export async function describeOldNames(
  moves: Array<{ source: string; destination: string }>,
): Promise<string> {
  const names = moves.flatMap(({ source, destination }) => {
    const name = moduleName(source);
    if (name === 'index') return [];
    const endOf = (path: string, folders: number) =>
      [...dirname(path).split(sep).slice(-folders), moduleName(path)].join('/');
    if (name !== moduleName(destination)) return [name];
    if (dirname(source) === dirname(destination)) return [];
    let folders = 1;
    while (endOf(source, folders) === endOf(destination, folders)) folders++;
    return [endOf(source, folders)];
  });
  return names.length > 0
    ? describeMentions(names, dirname(moves[0].destination))
    : '';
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

    const mentioning = await this.discovery.filesMentioning(sourcePath);
    await this.openMocksAsImports(sourcePath, mentioning);

    const edits =
      (await this.tsServer.sendRequest<TSFileEdit[]>('getEditsForFileRename', {
        oldFilePath: sourcePath,
        newFilePath: destinationPath,
      })) ?? [];

    // Listed with no edits of its own, so that its mock paths are updated below
    for (const fileName of mentioning) {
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

      await this.fileOps.move(sourcePath, destinationPath);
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

      // tsserver can have updated the same path, but then with the extension of
      // the other imports instead of its own. Both edits would corrupt it
      const otherChanges = fileEdit.textChanges.filter(
        ({ start }) =>
          !mockUpdates.some(
            ({ line, column }) =>
              start.line === line && start.offset === column,
          ),
      );
      const mockChanges = mockUpdates.map(
        ({ line, column, old, new: path }) => ({
          start: { line, offset: column },
          end: { line, offset: column + old.length },
          newText: path,
        }),
      );

      const sortedChanges = this.editApplicator.sortEdits([
        ...otherChanges,
        ...mockChanges,
      ]);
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

    await this.fileOps.move(sourcePath, destinationPath);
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
   * Lets tsserver update the mock paths as well. The next sync sends it the
   * files as they are on disk again.
   */
  private async openMocksAsImports(
    sourcePath: string,
    mentioning: string[],
  ): Promise<void> {
    const names = importNames(sourcePath);
    const copies: Array<{ file: string; fileContent: string }> = [];
    for (const file of [sourcePath, ...mentioning]) {
      const text = (await this.fileOps.readLines(file)).join('\n');
      const copy = mocksAsImports(
        text,
        file === sourcePath ? undefined : names,
      );
      if (copy !== text) copies.push({ file, fileContent: copy });
    }
    if (copies.length > 0) this.tsServer.openWithContent(copies);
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
      await this.tsServer.openAll([
        destinationPath,
        ...edits
          .map((fileEdit) => fileEdit.fileName)
          .filter((fileName) => fileName !== sourcePath),
      ]);
    } catch (error) {
      logger.debug(
        { sourcePath, destinationPath, error },
        'Failed to sync moved file in tsserver',
      );
    }
  }
}
