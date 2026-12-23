/**
 * TypeScript's move only updates `import` statements, so re-exports and
 * dynamic imports of the moved symbol went on naming the old file, and the
 * call reported success.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import { createMoveToFileOperation } from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();
let testServer: TypeScriptServer | null = null;

const read = (path: string) => readFile(join(testDir, path), 'utf-8');

async function writeFiles(files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(testDir, path)), { recursive: true });
    await writeFile(join(testDir, path), content, 'utf-8');
  }
}

/** Moves parseConfig, on the first line of src/utils.ts, to src/config.ts */
const move = (options: Record<string, unknown> = {}) =>
  createMoveToFileOperation(testServer!).execute({
    filePath: join(testDir, 'src/utils.ts'),
    line: 1,
    text: 'parseConfig',
    destinationPath: join(testDir, 'src/config.ts'),
    ...options,
  });

function typeErrors(paths: string[]): string[] {
  const { config } = ts.readConfigFile(
    join(testDir, 'tsconfig.json'),
    ts.sys.readFile,
  );
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, testDir);
  const program = ts.createProgram(
    paths.map((path) => join(testDir, path)),
    { ...options, noEmit: true, types: [] },
  );
  return ts
    .getPreEmitDiagnostics(program)
    .map(({ messageText }) =>
      ts.flattenDiagnosticMessageText(messageText, ' '),
    );
}

const utils = `export function parseConfig() { return { port: 1 }; }
export const slug = 'a';
`;

describe('moveToFile with re-exports and dynamic imports', () => {
  beforeAll(() =>
    setupTestWorkspace(testDir, {
      strict: true,
      paths: { '@/*': ['./src/*'] },
    }),
  );
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
  });

  afterEach(async () => {
    await cleanupTestCase(testServer);
    await rm(join(testDir, 'tests'), { recursive: true, force: true });
  });

  it('should leave a project that uses each of them without type errors', async () => {
    // Arrange
    const files = {
      'package.json': '{ "type": "module" }',
      'src/utils.ts': utils,
      'src/named.ts': "export { slug, parseConfig } from './utils.js';\n",
      'src/star.ts': "export * from './utils.js';\n",
      'src/alias.ts': "export { parseConfig as parse } from '@/utils.js';\n",
      'src/lazy.ts':
        "export const port = async () => (await import('./utils.js')).parseConfig().port;\n",
      'src/types.ts':
        "export type Parse = typeof import('./utils.js').parseConfig;\n",
      'src/main.ts': `import { parse } from './alias.js';
import { parseConfig } from './named.js';
import { parseConfig as fromStar } from './star.js';
import type { Parse } from './types.js';
export const all: Parse[] = [parse, parseConfig, fromStar];
`,
      'tests/startup.test.ts': `const { slug, parseConfig } = await import('../src/utils.js');
export const started = [slug, parseConfig().port];
`,
    };
    const paths = Object.keys(files).filter((path) => path.endsWith('.ts'));
    await writeFiles(files);
    expect(typeErrors(paths)).toEqual([]);

    // Act
    const response = await move();

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).not.toContain('Warning');
    expect(typeErrors([...paths, 'src/config.ts'])).toEqual([]);
    expect(await read('src/named.ts')).toBe(
      "export { slug } from './utils.js';\nexport { parseConfig } from './config.js';\n",
    );
    expect(await read('src/star.ts')).toBe(
      "export * from './utils.js';\nexport { parseConfig } from './config.js';\n",
    );
    expect(await read('src/alias.ts')).toBe(
      "export { parseConfig as parse } from '@/config.js';\n",
    );
    expect(await read('tests/startup.test.ts')).toStartWith(
      "const { slug } = await import('../src/utils.js');\nconst { parseConfig } = await import('../src/config.js');\n",
    );
    expect(response.filesChanged.map(({ path }) => path)).toContain(
      join(testDir, 'src/named.ts'),
    );
  });

  it('should update a file that also imports the symbol', async () => {
    // Arrange
    await writeFiles({
      'src/utils.ts': utils,
      'src/index.ts':
        "import { parseConfig } from './utils.js';\nexport { parseConfig, slug } from './utils.js';\nparseConfig();\n",
    });

    // Act
    const response = await move();

    // Assert
    expect(response.success).toBe(true);
    expect(await read('src/index.ts')).toBe(
      "import { parseConfig } from './config.js';\nexport { slug } from './utils.js';\nexport { parseConfig } from './config.js';\nparseConfig();\n",
    );
  });

  it('should follow the symbol to a file that TypeScript names', async () => {
    // Arrange
    await writeFiles({
      'src/utils.ts': utils,
      'src/index.ts': "export { parseConfig } from './utils.js';\n",
    });

    // Act
    const response = await move({ destinationPath: undefined });

    // Assert
    expect(response.success).toBe(true);
    expect(await read('src/index.ts')).toBe(
      "export { parseConfig } from './parseConfig.js';\n",
    );
  });

  it('should go on exporting the helpers that moved along', async () => {
    // Arrange - nothing names Config, but the package exports it
    await writeFiles({
      'src/utils.ts': `export function parseConfig(): Config { return {}; }
export interface Config {}
export const slug = 'a';
`,
      'src/index.ts': "export * from './utils.js';\n",
    });

    // Act
    const response = await move({ includeHelpers: true });

    // Assert
    expect(response.message).toContain('along with Config');
    expect(await read('src/index.ts')).toBe(
      "export * from './utils.js';\nexport { parseConfig, type Config } from './config.js';\n",
    );
  });

  for (const preview of [false, true]) {
    it(`should name the lines it cannot follow (preview: ${preview})`, async () => {
      // Arrange
      const code =
        "const utils = await import('./utils.js');\nutils.parseConfig();\nutils.slug;\n";
      await writeFiles({ 'src/utils.ts': utils, 'src/lazy.ts': code });

      // Act
      const response = await move({ preview });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain(
        `${join(testDir, 'src/lazy.ts')}:1: const utils = await import('./utils.js');`,
      );
      expect(await read('src/lazy.ts')).toBe(code);
    });
  }
});
