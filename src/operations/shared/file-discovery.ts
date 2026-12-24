import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import { logger } from '../../utils/logger.js';
import { readCompilerOptions } from './compiler-options.js';
import { findDeclaration, type Place } from './find-declaration.js';
import { withTypedMocks } from './mock-copy.js';
import { importNames, moduleName } from './module-names.js';
import { isExported, isPrivateName } from './private-names.js';
import { type Position, positionOf } from './text-offsets.js';
import { declaredNames } from './top-level-names.js';
import { loadCompiler } from './typescript-compiler.js';

interface ProjectStatus {
  isFullyLoaded: boolean;
  didScanTimeout: boolean;
}

interface Discovery extends ProjectStatus {
  /** The files opened because they import the given ones, or may */
  relatedFiles: string[];
}

export function wholeWord(text: string): RegExp {
  const escaped = text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  return new RegExp(
    `(?<![\\p{ID_Continue}$])${escaped}(?![\\p{ID_Continue}$])`,
    'u',
  );
}

/**
 * Matches any text that imports `file`. A folder's index can be imported
 * without being named, so every text matches it.
 */
function importOf(file: string): RegExp {
  const name = moduleName(file);
  return name === 'index' ? /^/ : wholeWord(name);
}

export function findNearestTsconfigDirectory(directory: string): string | null {
  let current = directory;
  while (!existsSync(join(current, 'tsconfig.json'))) {
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return current;
}

/**
 * The folder to search for importers of `file`. One that tsconfig.json leaves
 * out is in a project that tsserver calls `/dev/null/inferredProject1*`.
 */
function folderToSearch(file: string, configFileName: string): string | null {
  return configFileName.endsWith('.json')
    ? dirname(configFileName)
    : findNearestTsconfigDirectory(dirname(file));
}

export class FileDiscovery {
  private lastScanTimedOut = false;

  constructor(private tsServer: TypeScriptServer) {}

  async discoverRelatedFiles(
    filePath: string | string[],
    symbol?: string,
  ): Promise<Discovery> {
    const files = Array.isArray(filePath) ? filePath : [filePath];

    for (const file of files) {
      await this.tsServer.openFile(file);
    }

    let relatedFiles: string[] = [];
    try {
      relatedFiles = await this.discoverAndOpenImportingFiles(files, symbol);
    } catch {
      // Continue if file discovery fails - warnings will inform the user
    }

    return {
      isFullyLoaded: this.tsServer.isProjectLoaded(),
      didScanTimeout: this.lastScanTimedOut,
      relatedFiles,
    };
  }

  /**
   * Discovers the files that can use the symbol at a position, also in a mock.
   * For one that only its own file can use, these are none. Also returns where
   * the symbol is declared.
   */
  async discoverUsers(
    file: string,
    position: Position,
    symbol: string,
  ): Promise<Discovery & { declaration: Place }> {
    await this.tsServer.openFile(file);
    const declaration = await findDeclaration(this.tsServer, {
      file,
      ...position,
    });
    const text = await readFile(declaration.file, 'utf8');
    if (
      await isPrivateName(this.tsServer, declaration.file, text, declaration)
    ) {
      return {
        isFullyLoaded: this.tsServer.isProjectLoaded(),
        didScanTimeout: false,
        relatedFiles: [],
        declaration,
      };
    }

    const discovery = await this.discoverRelatedFiles(
      [...new Set([declaration.file, file])],
      symbol,
    );
    await this.openMocksOf(declaration.file, symbol);
    return { ...discovery, declaration };
  }

  /**
   * The file that declares `name` at its top level, for a caller who does not
   * know it and gives the folder of the project. An export goes before a name
   * that only its own file can use. The path of a file comes back as it is.
   */
  async fileDeclaring(
    path: string,
    name: string,
  ): Promise<
    { success: true; filePath: string } | { success: false; message: string }
  > {
    const isFolder = await stat(path).then(
      (found) => found.isDirectory(),
      () => false,
    );
    if (!isFolder) return { success: true, filePath: path };

    const ts = await loadCompiler();
    const found: Array<{ file: string; line: number; isExported: boolean }> =
      [];
    const files = await this.scanTypeScriptFiles(path, Infinity);
    for (const file of await this.matching(files, [wholeWord(name)])) {
      const text = await readFile(file, 'utf8');
      const sourceFile = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      for (const statement of sourceFile.statements) {
        const declared = declaredNames(ts, statement).find(
          (identifier) => identifier.text === name,
        );
        if (!declared) continue;
        found.push({
          file,
          line: positionOf(text, declared.getStart()).line,
          isExported: isExported(ts, sourceFile, declared),
        });
        break;
      }
    }

    const exported = found.filter(({ isExported }) => isExported);
    const candidates = exported.length > 0 ? exported : found;
    if (candidates.length === 1) {
      return { success: true, filePath: candidates[0].file };
    }
    return {
      success: false,
      message:
        candidates.length === 0
          ? `No file in ${path} declares "${name}" at its top level. Pass the file it is in as filePath.`
          : `Several files in ${path} declare "${name}":\n${candidates
              .map(({ file, line }) => `  • ${file}:${line}`)
              .join('\n')}\n\nPass the one you mean as filePath.`,
    };
  }

  /** Finds what tsserver cannot: a file that mocks `file` without importing it */
  async filesMentioning(file: string): Promise<string[]> {
    const files = await this.filesAround(file);
    return this.matching(
      files.filter((found) => found !== file),
      [importOf(file)],
    );
  }

  /**
   * Opens the files whose mocks have `symbol` as a copy in which tsserver sees
   * whether it is the one that `file` exports. The next sync sends it the files
   * as they are on disk again.
   */
  private async openMocksOf(file: string, symbol: string): Promise<void> {
    const mentioning = await this.matching(await this.filesAround(file), [
      wholeWord(symbol),
    ]);
    const copies: Array<{ file: string; fileContent: string }> = [];
    for (const found of mentioning) {
      const text = await readFile(found, 'utf8');
      const copy = withTypedMocks(text, importNames(file));
      if (copy !== text) copies.push({ file: found, fileContent: copy });
    }
    if (copies.length > 0) this.tsServer.openWithContent(copies);
  }

  /** All of them: whoever names a folder does not expect a part of it */
  async sourceFilesIn(folder: string): Promise<string[]> {
    return (await this.scanTypeScriptFiles(folder, Infinity)).sort();
  }

  /** The source files under the folder of the tsconfig.json for `file` */
  private async filesAround(file: string): Promise<string[]> {
    const projectInfo = await this.tsServer.sendRequest<{
      configFileName: string;
    }>('projectInfo', { file, needFileNameList: false });
    const folder =
      projectInfo?.configFileName &&
      folderToSearch(file, projectInfo.configFileName);
    return folder ? this.scanTypeScriptFiles(folder) : [];
  }

  /**
   * The projects of `files` that hold `target`, besides its own. tsserver
   * computes a move within one project, so each has to be asked for its files.
   */
  async otherProjectsHolding(
    target: string,
    files: string[],
  ): Promise<string[]> {
    const projectOf = (file: string, needFileNameList: boolean) =>
      this.tsServer.sendRequest<{
        configFileName: string;
        fileNames?: string[];
      }>('projectInfo', { file, needFileNameList });

    const ownFiles = new Set((await projectOf(target, true))?.fileNames);
    const seen = new Set<string>();
    const holding: string[] = [];
    for (const file of files) {
      if (ownFiles.has(file)) continue;
      const name = (await projectOf(file, false))?.configFileName;
      if (!name || seen.has(name)) continue;
      seen.add(name);

      // Asked only once per project: the list can hold thousands of names
      const held = (await projectOf(file, true))?.fileNames;
      if (held?.includes(target)) holding.push(name);
    }
    return holding;
  }

  private async matching(
    files: string[],
    mentions: RegExp[],
  ): Promise<string[]> {
    const matches: string[] = [];
    for (const file of files) {
      const text = await readFile(file, 'utf8').catch(() => '');
      if (mentions.some((mention) => mention.test(text))) matches.push(file);
    }
    return matches;
  }

  private async waitForFileIndexing(
    filePath: string,
    maxAttempts = 30,
  ): Promise<{ refs: Array<{ file: string }> } | null> {
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const refs = await this.tsServer.sendRequest<{
          refs: Array<{ file: string }>;
        }>('fileReferences', { file: filePath });

        if (refs !== null) {
          logger.debug(
            {
              attempt: i + 1,
              refsCount: refs.refs?.length || 0,
              file: filePath,
            },
            'File indexed',
          );
          return refs;
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return null;
  }

  private async scanTypeScriptFiles(
    dir: string,
    timeoutMs = 5000,
  ): Promise<string[]> {
    const files: string[] = [];
    const startTime = Date.now();
    let timedOut = false;

    const scan = async (currentDir: string): Promise<void> => {
      if (Date.now() - startTime > timeoutMs) {
        timedOut = true;
        logger.debug(
          { elapsed: Date.now() - startTime, filesFound: files.length },
          'Filesystem scan timeout',
        );
        return;
      }

      try {
        const entries = await readdir(currentDir, { withFileTypes: true });

        for (const entry of entries) {
          if (Date.now() - startTime > timeoutMs) {
            timedOut = true;
            break;
          }

          const fullPath = join(currentDir, entry.name);

          if (entry.isDirectory()) {
            if (
              entry.name === 'node_modules' ||
              entry.name.startsWith('.') ||
              entry.name === 'dist'
            ) {
              continue;
            }
            await scan(fullPath);
          } else if (
            entry.isFile() &&
            /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) &&
            !entry.name.endsWith('.d.ts')
          ) {
            files.push(fullPath);
          }
        }
      } catch (error) {
        logger.debug({ dir: currentDir, error }, 'Failed to scan directory');
      }
    };

    await scan(dir);
    this.lastScanTimedOut = timedOut;

    if (timedOut) {
      logger.debug(
        { filesFound: files.length, elapsed: Date.now() - startTime },
        'Filesystem scan incomplete (timeout)',
      );
    } else {
      logger.debug(
        { filesFound: files.length, elapsed: Date.now() - startTime },
        'Filesystem scan complete',
      );
    }

    return files;
  }

  private async discoverAndOpenImportingFiles(
    files: string[],
    symbol?: string,
  ): Promise<string[]> {
    const importingFiles = new Set<string>();
    const scannedFolders = new Set<string>();
    // Any text matches the import of an index. But who uses a symbol names it
    const mentions = files
      .filter((file) => !symbol || moduleName(file) !== 'index')
      .map(importOf);
    if (symbol) mentions.push(wholeWord(symbol));

    for (const file of files) {
      const refs = await this.waitForFileIndexing(file);

      if (refs?.refs?.length) {
        logger.debug(
          { file, importersCount: refs.refs.length },
          'Found files that reference this file',
        );
        refs.refs.forEach((ref) => {
          if (ref.file !== file) {
            importingFiles.add(ref.file);
          }
        });
      }

      // tsserver only reports importers it has loaded, so the tests and scripts
      // that tsconfig.json leaves out have to be found on disk
      const projectInfo = await this.tsServer.sendRequest<{
        configFileName: string;
        fileNames?: string[];
      }>('projectInfo', {
        file,
        needFileNameList: true,
      });

      const folder =
        projectInfo?.configFileName &&
        folderToSearch(file, projectInfo.configFileName);
      if (!folder || scannedFolders.has(folder)) continue;
      scannedFolders.add(folder);
      // Only the aliases: with all options of a NodeNext project, the imports in
      // its tests would end in .ts instead of .js
      const { baseUrl, paths, pathsBasePath } = await readCompilerOptions(
        projectInfo.configFileName.endsWith('.json')
          ? projectInfo.configFileName
          : join(folder, 'tsconfig.json'),
      );
      this.tsServer.configureInferredProjects({
        baseUrl,
        paths,
        pathsBasePath,
      });

      const knownFiles = new Set(projectInfo.fileNames || []);
      const unknownFiles = (await this.scanTypeScriptFiles(folder)).filter(
        (found) => !knownFiles.has(found) && !files.includes(found),
      );
      // Loading a file into tsserver costs far more than reading it: opening
      // all 2,000 tests of a large project made a rename take 18 seconds
      for (const found of await this.matching(unknownFiles, mentions)) {
        importingFiles.add(found);
      }
    }

    logger.debug({ count: importingFiles.size }, 'Opening importing files');
    await this.tsServer.openAll([...importingFiles]);

    return [...importingFiles];
  }

  buildWarningMessage(status: ProjectStatus, context: string): string {
    let warningMessage = '';

    if (!status.isFullyLoaded) {
      warningMessage += `\n\nWarning: TypeScript is still indexing the project. Some ${context} may have been missed.`;
    }

    if (status.didScanTimeout) {
      warningMessage += `\n\nWarning: File discovery timed out. Some files may not have been scanned. ${this.capitalize(context)} might be incomplete.`;
    }

    if (warningMessage) {
      warningMessage +=
        ' If results seem incomplete, try running the operation again.';
    }

    return warningMessage;
  }

  private capitalize(str: string): string {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }
}
