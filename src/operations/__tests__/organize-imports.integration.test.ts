import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { OrganizeImportsOperation } from '../organize-imports.js';
import { createOrganizeImportsOperation } from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();

let testServer: TypeScriptServer | null = null;
let operation: OrganizeImportsOperation | null = null;

describe('organizeImports', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createOrganizeImportsOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should organize and sort imports', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'messy.ts');
    const messyCode = `import { z } from 'unused';
import { c, a, b } from '../utils.js';
import { readFile } from 'fs/promises';

console.error(a, b, c);
`;

    await writeFile(filePath, messyCode, 'utf-8');

    // Act
    const response = await operation!.execute({ filePath });

    // Assert
    if (!response.success) {
      console.error('[TEST] Organize imports failed:', response.message);
    }
    expect(response.success).toBe(true);
    expect(response.filesChanged.length).toBeGreaterThan(0);
    expect(response.filesChanged[0].path).toBe(filePath);
    expect(response.filesChanged[0].edits.length).toBeGreaterThan(0);

    // Check that file was modified
    const organized = await readFile(filePath, 'utf-8');
    expect(organized).toContain('utils.js');
  });

  it('should report no change when the imports are in order already', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'ordered.ts');
    const code = `import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const read = (name: string) => readFile(join('.', name));
`;
    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({ filePath });

    // Assert
    expect(response.message).toBe('No import changes needed');
    expect(response.filesChanged).toEqual([]);
    expect(await readFile(filePath, 'utf-8')).toBe(code);
  });

  it('should leave an empty export as it is written', async () => {
    // Arrange - TypeScript would write export { };
    const filePath = join(testDir, 'src', 'script.ts');
    await writeFile(filePath, 'console.error(1);\nexport {};\n', 'utf-8');

    // Act
    const { message } = await operation!.execute({ filePath });

    // Assert
    expect(message).toBe('No import changes needed');
  });

  it('should organize imports even when none are used', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'unused.ts');
    const code = `import { readFile } from 'fs/promises';
import { something } from '../helpers.js';

console.error('hello');
`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({ filePath });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toBe('Organized imports');
  });

  it('should work with relative file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'relative-test.ts');
    await writeFile(
      absolutePath,
      `import { z } from 'unused';
import { c, a, b } from 'used';
export const x: a = null as any;`,
      'utf-8',
    );

    const relativePath = absolutePath.replace(`${process.cwd()}/`, '');

    // Act
    const response = await operation!.execute({
      filePath: relativePath,
    });

    // Assert
    expect(response.success).toBe(true);
  });

  it('should work with absolute file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'absolute-test.ts');
    await writeFile(
      absolutePath,
      `import { z } from 'unused';
import { c, a, b } from 'used';
export const x: a = null as any;`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: absolutePath,
    });

    // Assert
    expect(response.success).toBe(true);
  });

  it('should preserve 2-space indentation in multiline imports', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'indentation-test.ts');
    const codeWithMultilineImport = `import type {
  SomeLongTypeName,
  AnotherLongTypeName,
  YetAnotherType
} from '../utils.js';
import { readFile } from 'fs/promises';

export const x: SomeLongTypeName = null as any;
export const y: AnotherLongTypeName = null as any;
export const z: YetAnotherType = null as any;
`;

    await writeFile(filePath, codeWithMultilineImport, 'utf-8');

    // Act
    const response = await operation!.execute({ filePath });

    // Assert
    expect(response.success).toBe(true);
    const organized = await readFile(filePath, 'utf-8');

    // Should NOT have 4-space indentation
    expect(organized).not.toContain('    SomeLongTypeName');
    expect(organized).not.toContain('    AnotherLongTypeName');
    expect(organized).not.toContain('    YetAnotherType');

    // Should have 2-space indentation
    expect(organized).toContain('  SomeLongTypeName');
    expect(organized).toContain('  AnotherLongTypeName');
    expect(organized).toContain('  YetAnotherType');
  });

  it('should explain the missing parameter instead of dumping raw Zod output', async () => {
    // Act
    const response = await operation!.execute({});

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('Invalid input');
    expect(response.message).not.toContain('invalid_type');
  });
});
