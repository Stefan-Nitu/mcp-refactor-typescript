import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompilerOptions } from 'typescript';
import { dropSelfImports } from '../self-import-guard.js';

const start = { line: 1, offset: 1 };

describe('dropSelfImports', () => {
  let workspace: string;
  let configPath: string;

  /** What is left of `newText` once it is added to config.ts */
  async function addToConfig(
    newText: string,
    {
      config = 'export interface Config {}\n',
      options = {},
    }: { config?: string; options?: CompilerOptions } = {},
  ): Promise<string[]> {
    await writeFile(configPath, config, 'utf-8');
    const changes = await dropSelfImports(
      {
        fileName: configPath,
        textChanges: [{ start, end: start, newText }],
      },
      config,
      options,
    );
    return changes.map((change) => change.newText);
  }

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'self-import-'));
    configPath = join(workspace, 'config.ts');
    await writeFile(
      join(workspace, 'utils.ts'),
      'export interface Config {}\nexport const DEFAULTS = {};\n',
      'utf-8',
    );
  });

  afterEach(() => rm(workspace, { recursive: true, force: true }));

  it('should drop a change that only imports what the file declares', async () => {
    expect(
      await addToConfig("import type { Config } from './config';\n\n"),
    ).toEqual([]);
  });

  it('should keep the other imports of the same change', async () => {
    expect(
      await addToConfig(
        "import { Config } from './config';\nimport { DEFAULTS } from './utils';\n\n",
      ),
    ).toEqual(["import { DEFAULTS } from './utils';\n\n"]);
  });

  it('should recognise the file behind a path alias', async () => {
    expect(
      await addToConfig("import { Config } from 'config';\n\n", {
        options: { paths: { config: [configPath] } },
      }),
    ).toEqual([]);
  });

  it('should drop an import of a constant the file declares', async () => {
    // TypeScript 5.2 imports those as well
    expect(
      await addToConfig("import { Config, DEFAULTS } from './config';\n\n", {
        config: 'export interface Config {}\nexport const DEFAULTS = {};\n',
      }),
    ).toEqual([]);
  });

  it('should drop the default import of an interface the file declares', async () => {
    expect(
      await addToConfig("import Config from './config';\n\n", {
        config: 'export default interface Config {}\n',
      }),
    ).toEqual([]);
  });

  it('should keep a type of the same name that comes from another file', async () => {
    // Dropping it would make the moved code use a different type
    const newText = "import { Config } from './utils';\n\n";

    expect(await addToConfig(newText)).toEqual([newText]);
  });

  it('should keep a self-import under a name the file does not declare', async () => {
    // Valid, and the moved code uses that name
    const newText = "import { Config as Settings } from './config';\n\n";

    expect(await addToConfig(newText)).toEqual([newText]);
  });

  it('should leave a change without imports alone', async () => {
    // Arrange - a deletion has no text either
    const deletion = { start, end: { line: 2, offset: 1 }, newText: '' };

    // Act
    const changes = await dropSelfImports(
      { fileName: configPath, textChanges: [deletion] },
      'export interface Config {}\n',
      {},
    );

    // Assert
    expect(changes).toEqual([deletion]);
  });
});
