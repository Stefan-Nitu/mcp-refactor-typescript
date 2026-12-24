/**
 * Lets an operation on one file take a folder, to do every source file in it
 */

import { stat } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import type {
  RefactorResult,
  TypeScriptServer,
} from '../language-servers/typescript/tsserver-client.js';
import type { Operation } from '../registry.js';
import { bullets } from './shared/bullets.js';
import type { FileDiscovery } from './shared/file-discovery.js';
import { summarize } from './shared/summary.js';

/** What the operations say about a file in which there was nothing to do */
const NOTHING_TO_DO = new Set([
  'No import changes needed',
  'No fixes needed',
  'No unused code found',
]);

export class EveryFileOperation implements Operation {
  constructor(
    private tsServer: TypeScriptServer,
    private fileDiscovery: FileDiscovery,
    private operation: Operation,
    /** For a call with a single file */
    private single: Operation,
  ) {}

  async execute(input: Record<string, unknown>): Promise<RefactorResult> {
    const folder = resolve(String(input.filePath));
    const isFolder =
      typeof input.filePath === 'string' &&
      (await stat(folder).then(
        (found) => found.isDirectory(),
        () => false,
      ));
    if (!isFolder) return this.single.execute(input);

    const files = await this.fileDiscovery.sourceFilesIn(folder);
    if (files.length === 0) {
      return {
        success: false,
        message: `No TypeScript or JavaScript file in ${folder}`,
        filesChanged: [],
      };
    }

    const filesChanged: RefactorResult['filesChanged'] = [];
    const notes: string[] = [];
    let changed = 0;
    let failed = 0;
    for (const filePath of files) {
      const result = await this.operation.execute({ ...input, filePath });
      // Every operation stats the files that are open, so leaving them open
      // would make this take longer with the square of their number
      await this.tsServer.closeFile(filePath);

      if (!result.success) failed++;
      if (result.filesChanged.length > 0) changed++;
      filesChanged.push(...result.filesChanged);
      if (!NOTHING_TO_DO.has(result.message)) {
        notes.push(
          `${relative(folder, filePath)}: ${result.message.replace(/\n+/g, '\n    ')}`,
        );
      }
    }

    const { preview } = input;
    return {
      success: failed < files.length,
      message: `${preview ? 'Preview: Would change' : 'Changed'} ${changed} of the ${files.length} files in ${folder}${notes.length > 0 ? `:\n${bullets(notes, 50)}` : ''}`,
      filesChanged: summarize(filesChanged),
      ...(preview
        ? {
            preview: {
              filesAffected: changed,
              estimatedTime: '< 1s',
              command: 'Run again with preview: false to apply changes',
            },
          }
        : {}),
    };
  }
}
