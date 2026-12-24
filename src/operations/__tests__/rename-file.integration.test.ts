import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { RenameFileOperation } from '../rename-file.js';
import { createRenameFileOperation } from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();

let testServer: TypeScriptServer | null = null;
let operation: RenameFileOperation | null = null;

describe('rename-file', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createRenameFileOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  describe('basic file rename', () => {
    it('should rename file in same directory and update imports', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'old-name.ts');
      const newPath = join(testDir, 'src', 'new-name.ts');

      const exportContent = `export function helper() {
  return 'helper';
}`;

      const importerPath = join(testDir, 'src', 'importer.ts');
      const importerContent = `import { helper } from './old-name.js';

export function useHelper() {
  return helper();
}`;

      await writeFile(oldPath, exportContent, 'utf-8');
      await writeFile(importerPath, importerContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'new-name.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged.length).toBeGreaterThanOrEqual(1);

      const importerFileContent = await readFile(importerPath, 'utf-8');
      expect(importerFileContent).toContain('./new-name.js');
      expect(importerFileContent).not.toContain('./old-name.js');

      const newFileContent = await readFile(newPath, 'utf-8');
      expect(newFileContent).toContain('helper');
    });

    it('should handle file with multiple importers', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'utils.ts');
      const newPath = join(testDir, 'src', 'utilities.ts');

      const utilsContent = `export const VERSION = '1.0.0';
export function getVersion() { return VERSION; }`;

      const importer1Path = join(testDir, 'src', 'main.ts');
      const importer1Content = `import { VERSION } from './utils.js';
console.error(VERSION);`;

      const importer2Path = join(testDir, 'src', 'config.ts');
      const importer2Content = `import { getVersion } from './utils.js';
export const version = getVersion();`;

      await writeFile(oldPath, utilsContent, 'utf-8');
      await writeFile(importer1Path, importer1Content, 'utf-8');
      await writeFile(importer2Path, importer2Content, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'utilities.ts',
      });

      // Assert
      expect(response.success).toBe(true);

      const importer1FileContent = await readFile(importer1Path, 'utf-8');
      expect(importer1FileContent).toContain('./utilities.js');

      const importer2FileContent = await readFile(importer2Path, 'utf-8');
      expect(importer2FileContent).toContain('./utilities.js');

      const newFileContent = await readFile(newPath, 'utf-8');
      expect(newFileContent).toContain('VERSION');
    });
  });

  describe('preview mode', () => {
    it('should preview rename without actually renaming', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'preview-test.ts');
      const originalContent = `export const TEST = 'test';`;

      await writeFile(oldPath, originalContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'preview-renamed.ts',
        preview: true,
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('Preview:');
      expect(response.preview).toBeDefined();

      const fileStillExists = await readFile(oldPath, 'utf-8')
        .then(() => true)
        .catch(() => false);
      expect(fileStillExists).toBe(true);

      const content = await readFile(oldPath, 'utf-8');
      expect(content).toBe(originalContent);
    });
  });

  describe('path handling', () => {
    it('should handle relative paths', async () => {
      // Arrange
      const absolutePath = join(testDir, 'src', 'relative-test.ts');
      const content = `export const VALUE = 42;`;
      await writeFile(absolutePath, content, 'utf-8');

      const relativePath = absolutePath.replace(`${process.cwd()}/`, '');

      // Act
      const response = await operation!.execute({
        sourcePath: relativePath,
        name: 'relative-renamed.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('moved');
    });

    it('should handle absolute paths', async () => {
      // Arrange
      const absolutePath = join(testDir, 'src', 'absolute-test.ts');
      const content = `export const VALUE = 42;`;
      await writeFile(absolutePath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: absolutePath,
        name: 'absolute-renamed.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('moved');
    });
  });

  describe('error handling', () => {
    it('should return error when source file does not exist', async () => {
      // Act
      const response = await operation!.execute({
        sourcePath: '/nonexistent/file.ts',
        name: 'renamed.ts',
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain('Rename file failed');
    });

    it('should refuse a name that is already taken and change nothing', async () => {
      // Arrange
      const sourcePath = join(testDir, 'src', 'draft.ts');
      const takenPath = join(testDir, 'src', 'final.ts');
      await writeFile(sourcePath, 'export const draft = 1;\n', 'utf-8');
      await writeFile(takenPath, 'export const final = 2;\n', 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath,
        name: 'final.ts',
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain(
        `${takenPath}: the destination already exists`,
      );
      expect(await readFile(sourcePath, 'utf-8')).toContain('draft = 1');
      expect(await readFile(takenPath, 'utf-8')).toContain('final = 2');
    });

    it('should explain the missing parameter instead of dumping raw Zod output', async () => {
      // Arrange - destinationPath is the natural guess, but rename_file takes a
      // bare `name`
      const input = {
        sourcePath: join(testDir, 'src', 'anything.ts'),
        destinationPath: join(testDir, 'src', 'other', 'anything.ts'),
      };

      // Act
      const response = await operation!.execute(input);

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).not.toContain('invalid_type');
      expect(response.message).not.toContain('"path"');
      expect(response.message).toContain('Invalid input');
      expect(response.message).toContain('name');
    });
  });

  describe('folder imports', () => {
    // NodeNext does not let an ES module import a folder
    beforeAll(() =>
      setupTestWorkspace(testDir, {
        module: 'ESNext',
        moduleResolution: 'Bundler',
      }),
    );
    afterAll(() => setupTestWorkspace(testDir));

    it('should update a folder import outside tsconfig.json when its index file is renamed', async () => {
      // Arrange
      const indexPath = join(testDir, 'src', 'widgets', 'index.ts');
      const outsidePath = join(testDir, 'test', 'button.test.ts');
      await mkdir(join(testDir, 'src', 'widgets'), { recursive: true });
      await mkdir(join(testDir, 'test'), { recursive: true });
      await writeFile(indexPath, 'export const button = 1;\n', 'utf-8');
      await writeFile(
        join(testDir, 'src', 'page.ts'),
        "import { button } from './widgets';\nconsole.error(button);\n",
        'utf-8',
      );
      await writeFile(
        outsidePath,
        "import { button } from '../src/widgets';\nconsole.error(button);\n",
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        sourcePath: indexPath,
        name: 'main.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(outsidePath, 'utf-8')).toBe(
        "import { button } from '../src/widgets/main';\nconsole.error(button);\n",
      );
    });
  });

  describe('edge cases', () => {
    it('should update mock paths in test files', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'service.ts');
      const testFilePath = join(testDir, 'src', 'service.test.ts');

      const serviceContent = `export function doWork() {
  return 'work';
}`;

      const testContent = `import { describe, it, expect, vi } from 'bun:test';
import { doWork } from './service.js';

vi.mock('./service.js');

describe('service', () => {
  it('should work', () => {
    expect(doWork()).toBe('work');
  });
});`;

      await writeFile(oldPath, serviceContent, 'utf-8');
      await writeFile(testFilePath, testContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'app-service.ts',
      });

      // Assert
      expect(response.success).toBe(true);

      const testFileContent = await readFile(testFilePath, 'utf-8');
      expect(testFileContent).toContain(
        "import { doWork } from './app-service.js';",
      );
      expect(testFileContent).toContain("vi.mock('./app-service.js');");
      expect(testFileContent).not.toContain("vi.mock('./service.js');");
    });

    it('should update imports outside tsconfig.json when files inside it import the file too', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'mailer.ts');
      const outsidePath = join(testDir, 'test', 'mailer.test.ts');
      await mkdir(join(testDir, 'test'), { recursive: true });
      await writeFile(oldPath, 'export function send() {}\n', 'utf-8');
      await writeFile(
        join(testDir, 'src', 'signup.ts'),
        "import { send } from './mailer.js';\nsend();\n",
        'utf-8',
      );
      await writeFile(
        outsidePath,
        "import { send } from '../src/mailer.js';\nsend();\n",
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'email.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(outsidePath, 'utf-8')).toBe(
        "import { send } from '../src/email.js';\nsend();\n",
      );
    });

    it('should update mock paths in files that never import the module', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'gateway.ts');
      const insidePath = join(testDir, 'src', 'orders.test.ts');
      const outsidePath = join(testDir, 'test', 'orders.test.ts');
      await mkdir(join(testDir, 'test'), { recursive: true });
      await writeFile(oldPath, 'export function pay() {}\n', 'utf-8');
      await writeFile(
        join(testDir, 'src', 'orders.ts'),
        "import { pay } from './gateway.js';\npay();\n",
        'utf-8',
      );
      await writeFile(
        insidePath,
        "import './orders.js';\nvi.mock('./gateway.js', () => ({}));\n",
        'utf-8',
      );
      await writeFile(
        outsidePath,
        "import '../src/orders.js';\nvi.mock('../src/gateway', () => ({}));\n",
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'payments.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(insidePath, 'utf-8')).toBe(
        "import './orders.js';\nvi.mock('./payments.js', () => ({}));\n",
      );
      expect(await readFile(outsidePath, 'utf-8')).toBe(
        "import '../src/orders.js';\nvi.mock('../src/payments', () => ({}));\n",
      );
      expect(response.filesChanged.map((f) => f.path)).toEqual(
        expect.arrayContaining([insidePath, outsidePath]),
      );
    });

    it('should update the other tests when a test helper outside tsconfig.json is renamed', async () => {
      // Arrange
      const oldPath = join(testDir, 'test', 'session.ts');
      const importerPath = join(testDir, 'test', 'login.test.ts');
      const mockerPath = join(testDir, 'test', 'logout.test.ts');
      await mkdir(join(testDir, 'test'), { recursive: true });
      await writeFile(oldPath, 'export function signIn() {}\n', 'utf-8');
      await writeFile(
        importerPath,
        "import { signIn } from './session.js';\nsignIn();\n",
        'utf-8',
      );
      await writeFile(
        mockerPath,
        "vi.mock('./session.js', () => ({}));\n",
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'account.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(importerPath, 'utf-8')).toBe(
        "import { signIn } from './account.js';\nsignIn();\n",
      );
      expect(await readFile(mockerPath, 'utf-8')).toBe(
        "vi.mock('./account.js', () => ({}));\n",
      );
    });

    it('should update a dynamic import once when the new name has another length', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'tax.ts');
      const importerPath = join(testDir, 'src', 'lazy.ts');
      await writeFile(oldPath, 'export const rate = 1;\n', 'utf-8');
      await writeFile(
        importerPath,
        "async function load() {\n  return await import('./tax.js');\n}\n",
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'tax-rates.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(importerPath, 'utf-8')).toBe(
        "async function load() {\n  return await import('./tax-rates.js');\n}\n",
      );
    });

    it('should handle renaming file with exports but no importers', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'no-importers.ts');
      const content = `export function unused() { return 'unused'; }`;
      await writeFile(oldPath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'no-importers-renamed.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('moved');
      expect(response.filesChanged).toEqual([]);
    });

    // On a case-insensitive disk the new name already finds the old file
    it('should change only the case of a file name', async () => {
      // Arrange
      const sourcePath = join(testDir, 'src', 'user.ts');
      await writeFile(sourcePath, 'export const user = 1;\n', 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath,
        name: 'User.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readdir(join(testDir, 'src'))).toEqual(['User.ts']);
    });

    it('should preserve file extension in newName', async () => {
      // Arrange
      const oldPath = join(testDir, 'src', 'with-ext.ts');
      const newPath = join(testDir, 'src', 'renamed-with-ext.ts');
      const content = `export const FOO = 'foo';`;
      await writeFile(oldPath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        sourcePath: oldPath,
        name: 'renamed-with-ext.ts',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('moved');

      const fileExists = await readFile(newPath, 'utf-8')
        .then(() => true)
        .catch(() => false);
      expect(fileExists).toBe(true);
    });
  });
});
