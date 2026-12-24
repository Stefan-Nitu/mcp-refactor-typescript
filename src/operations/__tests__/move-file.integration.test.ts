import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { MoveFileOperation } from '../move-file.js';
import { createMoveFileOperation } from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();

let testServer: TypeScriptServer | null = null;
let operation: MoveFileOperation | null = null;

describe('moveFile', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createMoveFileOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should move file and update imports', async () => {
    // Arrange
    const utilsPath = join(testDir, 'src', 'utils.ts');
    const mainPath = join(testDir, 'src', 'main.ts');
    const newUtilsPath = join(testDir, 'src', 'helpers', 'utils.ts');

    await writeFile(
      utilsPath,
      'export function helper() { return 42; }',
      'utf-8',
    );
    await writeFile(
      mainPath,
      `import { helper } from './utils.js';\nconsole.error(helper());`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      sourcePath: utilsPath,
      destinationPath: newUtilsPath,
    });

    // Assert
    expect(response.success).toBe(true);

    // File should be moved
    expect(existsSync(newUtilsPath)).toBe(true);
    expect(existsSync(utilsPath)).toBe(false);

    // Import should be updated
    const mainContent = await readFile(mainPath, 'utf-8');
    expect(mainContent).toContain('./helpers/utils.js');
    expect(mainContent).not.toContain('./utils.js');
  });

  it('should handle moving file to different directory', async () => {
    // Arrange
    const componentPath = join(testDir, 'src', 'Component.tsx');
    const indexPath = join(testDir, 'src', 'index.ts');
    const newComponentPath = join(
      testDir,
      'src',
      'components',
      'Component.tsx',
    );

    await writeFile(
      componentPath,
      'export const Component = () => <div>Hello</div>;',
      'utf-8',
    );
    await writeFile(
      indexPath,
      `import { Component } from './Component.js';\nexport { Component };`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      sourcePath: componentPath,
      destinationPath: newComponentPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(existsSync(newComponentPath)).toBe(true);

    const indexContent = await readFile(indexPath, 'utf-8');
    expect(indexContent).toContain('./components/Component.js');
  });

  it('should move file even when no imports need updating', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'standalone.ts');
    const newFilePath = join(testDir, 'src', 'utils', 'standalone.ts');

    await writeFile(filePath, 'export const value = 42;', 'utf-8');

    // Act
    const response = await operation!.execute({
      sourcePath: filePath,
      destinationPath: newFilePath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(existsSync(newFilePath)).toBe(true);
    expect(existsSync(filePath)).toBe(false);
  });

  it('should work with relative file paths', async () => {
    // Arrange
    const absoluteSourcePath = join(testDir, 'src', 'relative-source.ts');
    const absoluteDestPath = join(
      testDir,
      'src',
      'helpers',
      'relative-dest.ts',
    );
    const mainPath = join(testDir, 'src', 'main.ts');

    await writeFile(
      absoluteSourcePath,
      'export function relFunc() { return 42; }',
      'utf-8',
    );
    await writeFile(
      mainPath,
      `import { relFunc } from './relative-source.js';\nconsole.error(relFunc());`,
      'utf-8',
    );

    const relativeSourcePath = absoluteSourcePath.replace(
      `${process.cwd()}/`,
      '',
    );
    const relativeDestPath = absoluteDestPath.replace(`${process.cwd()}/`, '');

    // Act
    const response = await operation!.execute({
      sourcePath: relativeSourcePath,
      destinationPath: relativeDestPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(existsSync(absoluteDestPath)).toBe(true);
    expect(existsSync(absoluteSourcePath)).toBe(false);

    const mainContent = await readFile(mainPath, 'utf-8');
    expect(mainContent).toContain('./helpers/relative-dest.js');
    expect(mainContent).not.toContain('./relative-source.js');
  });

  it('should work with absolute file paths', async () => {
    // Arrange
    const absoluteSourcePath = join(testDir, 'src', 'absolute-source.ts');
    const absoluteDestPath = join(
      testDir,
      'src',
      'helpers',
      'absolute-dest.ts',
    );
    const mainPath = join(testDir, 'src', 'main.ts');

    await writeFile(
      absoluteSourcePath,
      'export function absFunc() { return 42; }',
      'utf-8',
    );
    await writeFile(
      mainPath,
      `import { absFunc } from './absolute-source.js';\nconsole.error(absFunc());`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      sourcePath: absoluteSourcePath,
      destinationPath: absoluteDestPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(existsSync(absoluteDestPath)).toBe(true);
    expect(existsSync(absoluteSourcePath)).toBe(false);

    const mainContent = await readFile(mainPath, 'utf-8');
    expect(mainContent).toContain('./helpers/absolute-dest.js');
    expect(mainContent).not.toContain('./absolute-source.js');
  });

  it('should update mock paths in test files when moving', async () => {
    // Arrange
    const apiPath = join(testDir, 'src', 'api.ts');
    const testPath = join(testDir, 'src', 'api.test.ts');
    const newApiPath = join(testDir, 'src', 'services', 'api.ts');

    const apiContent = `export async function fetchData() {
  return { data: 'test' };
}`;

    const testContent = `import { describe, it, expect, vi } from 'bun:test';
import { fetchData } from './api.js';

vi.mock('./api.js');

describe('api', () => {
  it('should fetch data', async () => {
    const result = await fetchData();
    expect(result.data).toBe('test');
  });
});`;

    await writeFile(apiPath, apiContent, 'utf-8');
    await writeFile(testPath, testContent, 'utf-8');

    // Act
    const response = await operation!.execute({
      sourcePath: apiPath,
      destinationPath: newApiPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(existsSync(newApiPath)).toBe(true);

    const testFileContent = await readFile(testPath, 'utf-8');
    expect(testFileContent).toContain(
      "import { fetchData } from './services/api.js';",
    );
    expect(testFileContent).toContain("vi.mock('./services/api.js');");
    expect(testFileContent).not.toContain("vi.mock('./api.js');");
  });

  it('should find a test outside tsconfig.json that imports the folder of an index', async () => {
    // Arrange - nothing in the test says index
    const indexPath = join(testDir, 'src', 'services', 'index.ts');
    const testPath = join(testDir, 'test', 'services.test.ts');
    await mkdir(dirname(indexPath), { recursive: true });
    await mkdir(dirname(testPath), { recursive: true });
    await writeFile(indexPath, 'export const send = 1;\n', 'utf-8');
    await writeFile(
      join(testDir, 'src', 'main.ts'),
      "import { send } from './services/index.js';\nsend;\n",
      'utf-8',
    );
    await writeFile(
      testPath,
      "import { send } from '../src/services/';\nsend;\n",
      'utf-8',
    );

    // Act
    const { filesChanged } = await operation!.execute({
      sourcePath: indexPath,
      destinationPath: join(testDir, 'src', 'api', 'index.ts'),
    });

    // Assert
    expect(filesChanged.map(({ path }) => path)).toContain(testPath);
    expect(await readFile(testPath, 'utf-8')).toContain('../src/api');
  });

  it('should handle consecutive moves of the same file', async () => {
    // Arrange
    const dataPath = join(testDir, 'src', 'data.ts');
    const mainPath = join(testDir, 'src', 'main.ts');

    await writeFile(
      dataPath,
      'export function getData() { return [1,2,3]; }',
      'utf-8',
    );
    await writeFile(
      mainPath,
      `import { getData } from './data.js';\nconsole.log(getData());`,
      'utf-8',
    );

    // Act - First move
    const firstMove = await operation!.execute({
      sourcePath: dataPath,
      destinationPath: join(testDir, 'src', 'services', 'data.ts'),
    });

    // Assert first move worked
    expect(firstMove.success).toBe(true);
    let mainContent = await readFile(mainPath, 'utf-8');
    expect(mainContent).toContain('./services/data.js');

    // Act - Second consecutive move
    const secondMove = await operation!.execute({
      sourcePath: join(testDir, 'src', 'services', 'data.ts'),
      destinationPath: join(testDir, 'src', 'utils', 'data.ts'),
    });

    // Assert second move should also update imports
    expect(secondMove.success).toBe(true);
    mainContent = await readFile(mainPath, 'utf-8');
    expect(mainContent).toContain('./utils/data.js');
    expect(mainContent).not.toContain('./services/data.js');
    expect(existsSync(join(testDir, 'src', 'utils', 'data.ts'))).toBe(true);
  });

  it('should report success when the moved file has imports of its own', async () => {
    // Arrange
    const coreDir = join(testDir, 'src', 'core');
    await mkdir(coreDir, { recursive: true });

    const rulePath = join(coreDir, 'rule.ts');
    const resultPath = join(coreDir, 'result.ts');
    const destinationPath = join(coreDir, 'rules', 'rule.ts');

    await writeFile(
      resultPath,
      'export interface Result { ok: boolean; }',
      'utf-8',
    );
    await writeFile(
      rulePath,
      `import type { Result } from './result.js';
export const rule = (): Result => ({ ok: true });`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      sourcePath: rulePath,
      destinationPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).not.toContain('ENOENT');
    expect(existsSync(destinationPath)).toBe(true);
    expect(existsSync(rulePath)).toBe(false);
    expect(await readFile(destinationPath, 'utf-8')).toContain(
      "from '../result.js'",
    );
  });

  for (const preview of [false, true]) {
    it(`should refuse a destination that already exists and change nothing (preview: ${preview})`, async () => {
      // Arrange
      const sourcePath = join(testDir, 'src', 'utils.ts');
      const takenPath = join(testDir, 'src', 'helpers', 'utils.ts');
      const mainPath = join(testDir, 'src', 'main.ts');
      const files = {
        [sourcePath]: 'export const moved = 1;\n',
        [takenPath]: 'export const kept = 2;\n',
        [mainPath]: "import { moved } from './utils.js';\nvoid moved;\n",
      };
      await mkdir(dirname(takenPath), { recursive: true });
      for (const [path, content] of Object.entries(files)) {
        await writeFile(path, content, 'utf-8');
      }

      // Act
      const response = await operation!.execute({
        sourcePath,
        destinationPath: takenPath,
        preview,
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain(
        `${takenPath}: the destination already exists`,
      );
      for (const [path, content] of Object.entries(files)) {
        expect(await readFile(path, 'utf-8')).toBe(content);
      }
    });
  }

  it.each([
    ['the first tsserver', async () => {}],
    [
      'the one after a restart',
      async (server: TypeScriptServer) => {
        await server.stop();
        await server.start(testDir);
      },
    ],
  ])(
    'should keep the .ts extension in a test that tsconfig.json leaves out, with %s',
    async (_, prepare) => {
      // Arrange
      const sourcePath = join(testDir, 'src', 'plan.ts');
      const testPath = join(testDir, 'tests', 'plan.test.ts');
      await mkdir(join(testDir, 'tests'), { recursive: true });
      await writeFile(sourcePath, 'export function plan() {}\n', 'utf-8');
      await writeFile(
        testPath,
        "import { plan } from '../src/plan.ts';\nplan();\n",
        'utf-8',
      );

      await prepare(testServer!);

      // Act
      const response = await operation!.execute({
        sourcePath,
        destinationPath: join(testDir, 'src', 'lib', 'plan.ts'),
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(testPath, 'utf-8')).toBe(
        "import { plan } from '../src/lib/plan.ts';\nplan();\n",
      );
    },
  );

  it('should explain the missing parameter instead of dumping raw Zod output', async () => {
    // Act
    const response = await operation!.execute({ sourcePath: '/tmp/a.ts' });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('Invalid input');
    expect(response.message).not.toContain('invalid_type');
  });
});
