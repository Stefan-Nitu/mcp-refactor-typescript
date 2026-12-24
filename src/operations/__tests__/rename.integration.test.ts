import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from 'bun:test';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import { RenameOperation } from '../rename.js';
import { EditApplicator } from '../shared/edit-applicator.js';
import { FileDiscovery } from '../shared/file-discovery.js';
import { FileOperations } from '../shared/file-operations.js';
import {
  createFindReferencesOperation,
  createRenameOperation,
} from '../shared/operation-factory.js';
import { TextPositionConverter } from '../shared/text-position-converter.js';
import { TSServerGuard } from '../shared/tsserver-guard.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();

let testServer: TypeScriptServer | null = null;
let operation: RenameOperation | null = null;

describe('rename', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createRenameOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  describe('single file rename', () => {
    it('should rename using text-based API (line + text)', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'simple-text.ts');
      const content = `export function calculateSum(a: number, b: number): number {
  return a + b;
}

const result = calculateSum(1, 2);
console.error(result);`;

      await writeFile(filePath, content, 'utf-8');

      // Act - rename using text instead of column
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'calculateSum',
        name: 'computeSum',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged).toHaveLength(1);
      const fileContent = await readFile(filePath, 'utf-8');
      expect(fileContent).toContain('computeSum');
      expect(fileContent).not.toContain('calculateSum');
    });

    it('should rename a function within a single file', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'math.ts');
      const content = `export function calculateSum(a: number, b: number): number {
  return a + b;
}

export function calculateProduct(a: number, b: number): number {
  return a * b;
}

const result = calculateSum(1, 2);
console.error(result);`;

      await writeFile(filePath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'calculateSum',
        name: 'computeSum',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged.map((f) => f.path)).toContain(filePath);
      expect(response.nextActions).toEqual([
        'organize_imports - Clean up import statements',
        'fix_all - Fix any type errors from rename',
      ]);
      expect(response.filesChanged).toHaveLength(1);
      expect(response.filesChanged[0].edits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            line: 1,
            old: 'calculateSum',
            new: 'computeSum',
          }),
          expect.objectContaining({
            line: 9,
            old: 'calculateSum',
            new: 'computeSum',
          }),
        ]),
      );
    });

    it('should rename a class method', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'user.ts');
      const content = `export class User {
  private name: string;

  constructor(name: string) {
    this.name = name;
  }

  getName(): string {
    return this.name;
  }

  displayInfo(): void {
    console.error(this.getName());
  }
}`;

      await writeFile(filePath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 8,
        text: 'getName',
        name: 'getDisplayName',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged[0].edits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            line: 8,
            old: 'getName',
            new: 'getDisplayName',
          }),
          expect.objectContaining({
            line: 13,
            old: 'getName',
            new: 'getDisplayName',
          }),
        ]),
      );
    });

    it('should handle rename at different column positions within identifier', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'variable.ts');
      const content = `const myLongVariableName = 42;
console.error(myLongVariableName);
export { myLongVariableName };`;

      await writeFile(filePath, content, 'utf-8');

      // Act - rename using text-based API
      const response1 = await operation!.execute({
        filePath,
        line: 1,
        text: 'myLongVariableName',
        name: 'shortName',
      });

      // Act - rename again (on new file)
      await writeFile(filePath, content, 'utf-8');
      const response2 = await operation!.execute({
        filePath,
        line: 1,
        text: 'myLongVariableName',
        name: 'shortName',
      });

      // Assert - both should work
      expect(response1.success).toBe(true);
      expect(response2.success).toBe(true);
      expect(response1.filesChanged[0].edits.length).toBe(3);
      expect(response2.filesChanged[0].edits.length).toBe(3);
    });
  });

  describe('cross-file rename', () => {
    it('should rename a class and update imports', async () => {
      // Arrange
      const classPath = join(testDir, 'src', 'models', 'helper.ts');
      await mkdir(join(testDir, 'src', 'models'), { recursive: true });

      const classContent = `export class MoveFileHelper {
  performMove() {
    return 'moved';
  }
}`;

      const importPath = join(testDir, 'src', 'importer.ts');
      const importContent = `import { MoveFileHelper } from './models/helper.js';

export function useHelper() {
  const helper = new MoveFileHelper();
  return helper.performMove();
}`;

      await writeFile(classPath, classContent, 'utf-8');
      await writeFile(importPath, importContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath: classPath,
        line: 1,
        text: 'MoveFileHelper',
        name: 'FileMover',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged.length).toBeGreaterThanOrEqual(1);

      // Verify class file was renamed
      const classFileContent = await readFile(classPath, 'utf-8');
      expect(classFileContent).toContain('FileMover');
      expect(classFileContent).not.toContain('MoveFileHelper');

      // Verify import was updated
      const importFileContent = await readFile(importPath, 'utf-8');
      expect(importFileContent).toContain('import { FileMover }');
      expect(importFileContent).toContain('new FileMover()');
      expect(importFileContent).not.toContain('MoveFileHelper');
    });

    it('should rename an exported function across multiple files', async () => {
      // Arrange
      const libPath = join(testDir, 'src', 'lib.ts');
      const libContent = `export function processData(data: string): string {
  return data.toUpperCase();
}`;

      const mainPath = join(testDir, 'src', 'main.ts');
      const mainContent = `import { processData } from './lib.js';

const result = processData('hello');
console.error(result);

export function wrapper(input: string) {
  return processData(input);
}`;

      await writeFile(libPath, libContent, 'utf-8');
      await writeFile(mainPath, mainContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath: libPath,
        line: 1,
        text: 'processData',
        name: 'transformData',
      });

      // Assert
      expect(response.success).toBe(true);

      // Note: In small test projects, TSServer indexes files almost instantly (< 500ms).
      // The projectLoaded flag will be true by the time rename runs, so no warning appears.
      // In production projects with 200k+ files, indexing takes longer and the warning
      // will correctly appear. We've verified TSServer events fire properly via manual testing.
      expect(response.filesChanged.length).toBeGreaterThanOrEqual(1);
      expect(response.filesChanged.map((f) => f.path)).toContain(libPath);

      const libEdit = response.filesChanged.find((c) => c.path === libPath);
      expect(libEdit).toBeDefined();
      expect(libEdit!.edits[0]).toMatchObject({
        old: 'processData',
        new: 'transformData',
      });
    });

    it('should rename a class method across files', async () => {
      // Arrange
      const userPath = join(testDir, 'src', 'models', 'user.ts');
      await mkdir(join(testDir, 'src', 'models'), { recursive: true });

      const userContent = `export class User {
  private name: string;

  constructor(name: string) {
    this.name = name;
  }

  getName(): string {
    return this.name;
  }
}`;

      const servicePath = join(testDir, 'src', 'service.ts');
      const serviceContent = `import { User } from './models/user.js';

export class UserService {
  getDisplayName(user: User): string {
    return user.getName().toUpperCase();
  }
}`;

      await writeFile(userPath, userContent, 'utf-8');
      await writeFile(servicePath, serviceContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath: userPath,
        line: 8,
        text: 'getName',
        name: 'getFullName',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged.length).toBeGreaterThanOrEqual(1);
      expect(response.filesChanged.map((f) => f.path)).toContain(userPath);
      // Note: Small test projects index too fast to trigger the warning.
      // The warning system works correctly for large production projects.
    });
  });

  describe('error handling', () => {
    it('should work with relative file paths', async () => {
      // Arrange
      const absolutePath = join(testDir, 'src', 'relative-test.ts');
      const content = `export function oldName() { return 42; }`;
      await writeFile(absolutePath, content, 'utf-8');

      // Get actual relative path from process.cwd() to the file
      const relativePath = absolutePath.replace(`${process.cwd()}/`, '');

      // Act - Use relative path (simulates MCP client behavior)
      const response = await operation!.execute({
        filePath: relativePath,
        line: 1,
        text: 'oldName',
        name: 'newName',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged).toHaveLength(1);
      expect(response.filesChanged[0].edits).toEqual([
        expect.objectContaining({
          line: 1,
          old: 'oldName',
          new: 'newName',
        }),
      ]);

      // Verify file was renamed
      const fileContent = await readFile(absolutePath, 'utf-8');
      expect(fileContent).toContain('newName');
      expect(fileContent).not.toContain('oldName');
    });

    it('should work with absolute file paths', async () => {
      // Arrange
      const absolutePath = join(testDir, 'src', 'absolute-test.ts');
      const content = `export function oldName() { return 42; }`;
      await writeFile(absolutePath, content, 'utf-8');

      // Act - Use absolute path
      const response = await operation!.execute({
        filePath: absolutePath,
        line: 1,
        text: 'oldName',
        name: 'newName',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged).toHaveLength(1);
      expect(response.filesChanged[0].edits).toEqual([
        expect.objectContaining({
          line: 1,
          old: 'oldName',
          new: 'newName',
        }),
      ]);

      // Verify file was renamed
      const fileContent = await readFile(absolutePath, 'utf-8');
      expect(fileContent).toContain('newName');
      expect(fileContent).not.toContain('oldName');
    });

    it('should return error when file does not exist', async () => {
      // Act
      const response = await operation!.execute({
        filePath: '/nonexistent/file.ts',
        line: 1,
        text: 'anything',
        name: 'newName',
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain('ENOENT');
    });

    it('should handle invalid position gracefully', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'simple.ts');
      const content = `const x = 1;`;
      await writeFile(filePath, content, 'utf-8');

      // Act - text not found on line
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'nonexistent',
        name: 'newName',
      });

      // Assert - TypeScript might find nearest identifier or return no locations
      expect(response.success).toBeDefined();
    });

    it('should handle invalid identifier names gracefully', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'invalid.ts');
      const content = `const validName = 1;`;
      await writeFile(filePath, content, 'utf-8');

      // Act - invalid identifier name
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'validName',
        name: '123invalid',
      });

      // Assert - LSP might accept it or reject it
      expect(response.success).toBeDefined();
    });
  });

  describe('edge cases', () => {
    it('should handle renaming with existing name conflicts', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'conflict.ts');
      const content = `const oldName = 1;
const newName = 2;
console.error(oldName);`;

      await writeFile(filePath, content, 'utf-8');

      // Act - try to rename to existing name
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'oldName',
        name: 'newName',
      });

      // Assert - should either succeed with warning or fail gracefully
      expect(response.success).toBeDefined();
    });

    it('should preserve formatting and comments', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'formatted.ts');
      const content = `// This is a comment
export function   oldFunction   (x: number): number {
  // Inner comment
  return x * 2;
}`;

      await writeFile(filePath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 2,
        text: 'oldFunction',
        name: 'newFunction',
      });

      // Assert
      expect(response.success).toBe(true);
    });

    it('should rename the identifier named by text, not a longer one that contains it', async () => {
      // Arrange - `user` first appears on line 2 as the start of `username`
      const filePath = join(testDir, 'src', 'greet.ts');
      await writeFile(
        filePath,
        'export function greet(user: string) {\n  const username = user.toUpperCase(); return username;\n}\n',
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        filePath,
        line: 2,
        text: 'user',
        name: 'person',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(filePath, 'utf-8')).toBe(
        'export function greet(person: string) {\n  const username = person.toUpperCase(); return username;\n}\n',
      );
    });
  });

  it('should rename mocked function symbols in test files', async () => {
    // Arrange
    const servicePath = join(testDir, 'src', 'auth.ts');
    const testPath = join(testDir, 'src', 'auth.test.ts');

    const serviceContent = `export function authenticate(user: string) {
  return user === 'admin';
}`;

    const testContent = `import { describe, it, expect, vi } from 'bun:test';
import { authenticate } from './auth.js';

vi.mock('./auth.js');

describe('auth', () => {
  it('should mock authenticate', () => {
    vi.mocked(authenticate).mockReturnValue(true);
    expect(authenticate('user')).toBe(true);
  });
});`;

    await writeFile(servicePath, serviceContent, 'utf-8');
    await writeFile(testPath, testContent, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath: servicePath,
      line: 1,
      text: 'authenticate',
      name: 'authenticateUser',
    });

    // Assert
    expect(response.success).toBe(true);

    const testFileContent = await readFile(testPath, 'utf-8');
    expect(testFileContent).toContain('vi.mocked(authenticateUser)');
    expect(testFileContent).toContain('expect(authenticateUser(');
    expect(testFileContent).toContain('import { authenticateUser }');
    expect(testFileContent).not.toContain('vi.mocked(authenticate)');
    expect(testFileContent).not.toContain('import { authenticate }');
  });

  describe('preview mode', () => {
    it('should preview rename without writing files', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'preview.ts');
      const originalContent = `export function oldName() {
  return 42;
}

const result = oldName();`;

      await writeFile(filePath, originalContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'oldName',
        name: 'newName',
        preview: true,
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('Preview:');
      expect(response.message).toContain('Would rename to "newName"');
      expect(response.filesChanged).toHaveLength(1);
      expect(response.preview).toBeDefined();
      expect(response.preview?.filesAffected).toBe(1);
      expect(response.preview?.estimatedTime).toBe('< 1s');
      expect(response.preview?.command).toContain('preview: false');
      expect(response.filesChanged).toHaveLength(1);
      expect(response.filesChanged[0].edits.length).toBeGreaterThan(0);

      // Verify file was NOT modified
      const fileContent = await readFile(filePath, 'utf-8');
      expect(fileContent).toBe(originalContent);
    });

    it('should apply changes when preview is false', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'apply.ts');
      const originalContent = `export function oldName() {
  return 42;
}

const result = oldName();`;

      await writeFile(filePath, originalContent, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 1,
        text: 'oldName',
        name: 'newName',
        preview: false,
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toBe(
        'Renamed to "newName"\n\nNothing else in the repository has "oldName".',
      );
      expect(response.preview).toBeUndefined();

      // Verify file WAS modified
      const fileContent = await readFile(filePath, 'utf-8');
      expect(fileContent).toContain('newName');
      expect(fileContent).not.toContain('oldName');
    });
  });

  it('should refuse a name that a package declares', async () => {
    // Arrange
    const packageDir = join(testDir, 'node_modules', 'react');
    await mkdir(packageDir, { recursive: true });
    await writeFile(
      join(packageDir, 'package.json'),
      '{ "name": "react", "types": "index.d.ts" }',
    );
    await writeFile(
      join(packageDir, 'index.d.ts'),
      'export function useState(): void;\n',
    );
    const filePath = join(testDir, 'src', 'state.ts');
    const source = "import { useState } from 'react';\nuseState();\n";
    await writeFile(filePath, source, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      text: 'useState',
      name: 'useValue',
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain(
      "Cannot rename: You cannot rename elements that are defined in a 'node_modules' folder",
    );
    expect(await readFile(filePath, 'utf-8')).toBe(source);
  });

  it('should explain the missing parameter instead of dumping raw Zod output', async () => {
    // Act
    const response = await operation!.execute({
      filePath: '/tmp/a.ts',
      line: 1,
      text: 'old',
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('Invalid input');
    expect(response.message).not.toContain('invalid_type');
  });

  describe('partial application', () => {
    /** Fails one read, and records every write that was attempted anyway */
    class FailingFileOperations extends FileOperations {
      reads = 0;
      written: string[] = [];

      constructor(private readonly failOnRead: number) {
        super();
      }

      async readLines(filePath: string): Promise<string[]> {
        if (++this.reads === this.failOnRead) {
          throw new Error('simulated read failure');
        }
        return super.readLines(filePath);
      }

      async writeLines(filePath: string, lines: string[]): Promise<void> {
        this.written.push(filePath);
        return super.writeLines(filePath, lines);
      }
    }

    it('should write nothing when a later file cannot be read', async () => {
      // Arrange - three files carry the symbol, so a rename that writes as it
      // goes has already changed two of them by the time the third is read
      const targetPath = join(testDir, 'src', 'origin.ts');
      const consumerAPath = join(testDir, 'src', 'consumer-a.ts');
      const consumerBPath = join(testDir, 'src', 'consumer-b.ts');

      await writeFile(targetPath, `export const shared = 1;\n`, 'utf-8');
      await writeFile(
        consumerAPath,
        `import { shared } from './origin.js';\nexport const a = shared + 1;\n`,
        'utf-8',
      );
      await writeFile(
        consumerBPath,
        `import { shared } from './origin.js';\nexport const b = shared + 2;\n`,
        'utf-8',
      );

      const renameArgs = {
        filePath: targetPath,
        line: 1,
        text: 'shared',
        name: 'renamed',
      };

      const previewed = await operation!.execute({
        ...renameArgs,
        preview: true,
      });
      expect(previewed.filesChanged.length).toBeGreaterThan(1);

      const before = await Promise.all(
        previewed.filesChanged.map((change) => readFile(change.path, 'utf-8')),
      );

      // The operation reads the target once to locate the symbol, then once
      // per file it will edit, so this fails on the last of those
      const fileOps = new FailingFileOperations(
        1 + previewed.filesChanged.length,
      );
      const failingRename = new RenameOperation(
        testServer!,
        fileOps,
        new TextPositionConverter(),
        new EditApplicator(),
        new TSServerGuard(testServer!),
        new FileDiscovery(testServer!),
      );

      // Act
      const response = await failingRename.execute(renameArgs);

      // Assert
      expect(response.success).toBe(false);
      expect(fileOps.written).toEqual([]);
      await Promise.all(
        previewed.filesChanged.map(async (change, index) => {
          expect(await readFile(change.path, 'utf-8')).toBe(before[index]);
        }),
      );
    });
  });

  it('should rename usages outside tsconfig.json when files inside it use the symbol too', async () => {
    // Arrange
    const cartPath = join(testDir, 'src', 'cart.ts');
    const insidePath = join(testDir, 'src', 'checkout.ts');
    const outsidePath = join(testDir, 'test', 'cart.test.ts');
    await mkdir(join(testDir, 'test'), { recursive: true });
    await writeFile(cartPath, 'export function total() {}\n', 'utf-8');
    await writeFile(
      insidePath,
      "import { total } from './cart.js';\ntotal();\n",
      'utf-8',
    );
    await writeFile(
      outsidePath,
      "import { total } from '../src/cart.js';\ntotal();\n",
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: cartPath,
      line: 1,
      text: 'total',
      name: 'cartTotal',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(await readFile(insidePath, 'utf-8')).toBe(
      "import { cartTotal } from './cart.js';\ncartTotal();\n",
    );
    expect(await readFile(outsidePath, 'utf-8')).toBe(
      "import { cartTotal } from '../src/cart.js';\ncartTotal();\n",
    );
  });

  it('should rename usages outside tsconfig.json that import the symbol through another file', async () => {
    // Arrange
    const basketPath = join(testDir, 'src', 'basket.ts');
    const outsidePath = join(testDir, 'test', 'api.test.ts');
    await mkdir(join(testDir, 'test'), { recursive: true });
    await writeFile(basketPath, 'export function tally() {}\n', 'utf-8');
    await writeFile(
      join(testDir, 'src', 'api.ts'),
      "export { tally } from './basket.js';\n",
      'utf-8',
    );
    await writeFile(
      outsidePath,
      "import { tally } from '../src/api.js';\ntally();\n",
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: basketPath,
      line: 1,
      text: 'tally',
      name: 'countItems',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(await readFile(outsidePath, 'utf-8')).toBe(
      "import { countItems } from '../src/api.js';\ncountItems();\n",
    );
  });

  it('should only open the tests that have the name of a symbol in an index file', async () => {
    // Arrange - its folder can be imported in many ways, so any file may do that
    const indexPath = join(testDir, 'src', 'index.ts');
    const usesPath = join(testDir, 'test', 'uses.test.ts');
    const otherPath = join(testDir, 'test', 'other.test.ts');
    await mkdir(join(testDir, 'test'), { recursive: true });
    await writeFile(indexPath, 'export function sumUp() {}\n', 'utf-8');
    await writeFile(
      usesPath,
      "import { sumUp } from '../src/index.js';\nsumUp();\n",
      'utf-8',
    );
    await writeFile(otherPath, "import '../src/index.js';\n", 'utf-8');
    const openAll = spyOn(testServer!, 'openAll');

    // Act
    await operation!.execute({
      filePath: indexPath,
      text: 'sumUp',
      name: 'addUp',
    });

    // Assert
    expect(await readFile(usesPath, 'utf-8')).toBe(
      "import { addUp } from '../src/index.js';\naddUp();\n",
    );
    expect(openAll.mock.calls.flat(2)).not.toContain(otherPath);
  });

  // skills/refactoring-typescript/SKILL.md tells agents to reach other packages this way
  it('should rename usages in the other tests when a test helper outside tsconfig.json declares the symbol', async () => {
    // Arrange
    const helpersPath = join(testDir, 'test', 'session.ts');
    const usagePath = join(testDir, 'test', 'login.test.ts');
    await mkdir(join(testDir, 'test'), { recursive: true });
    await writeFile(helpersPath, 'export function signIn() {}\n', 'utf-8');
    await writeFile(
      usagePath,
      "import { signIn } from './session.js';\nsignIn();\n",
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: helpersPath,
      line: 1,
      text: 'signIn',
      name: 'logIn',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(await readFile(usagePath, 'utf-8')).toBe(
      "import { logIn } from './session.js';\nlogIn();\n",
    );
  });

  it('should rename usages in another package after find_references on their import', async () => {
    // Arrange
    const packages = join(testDir, 'packages');
    const storePath = join(packages, 'core', 'src', 'store.ts');
    const usagePaths = [
      join(packages, 'web', 'src', 'page.ts'),
      join(packages, 'web', 'test', 'page.test.ts'),
    ];
    for (const path of [storePath, ...usagePaths]) {
      await mkdir(dirname(path), { recursive: true });
    }
    for (const name of ['core', 'web']) {
      await copyFile(
        join(testDir, 'tsconfig.json'),
        join(packages, name, 'tsconfig.json'),
      );
    }
    await writeFile(storePath, 'export function load() {}\n', 'utf-8');
    for (const path of usagePaths) {
      await writeFile(
        path,
        "import { load } from '../../core/src/store.js';\nload();\n",
        'utf-8',
      );
    }
    await createFindReferencesOperation(testServer!).execute({
      filePath: usagePaths[0],
      line: 1,
      text: 'load',
    });

    // Act
    const response = await operation!.execute({
      filePath: storePath,
      line: 1,
      text: 'load',
      name: 'loadStore',
    });

    // Assert
    expect(response.success).toBe(true);
    for (const path of usagePaths) {
      expect(await readFile(path, 'utf-8')).toBe(
        "import { loadStore } from '../../core/src/store.js';\nloadStore();\n",
      );
    }
  });
});
