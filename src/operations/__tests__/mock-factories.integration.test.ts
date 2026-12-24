/**
 * Tests for the names in the factory of a mock, which stand in for the exports
 * of the module. TypeScript only sees that when the factory is typed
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
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import {
  createFindReferencesOperation,
  createRenameOperation,
  createTypeCheck,
} from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();
const usersPath = join(testDir, 'src', 'users.ts');

describe('the names in a mock factory', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() =>
    setupTestWorkspace(testDir, {
      module: 'ESNext',
      moduleResolution: 'bundler',
      paths: { '@/*': ['./src/*'] },
      strict: true,
    }),
  );
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
    await write(
      'src/runner.d.ts',
      'declare const vi: any, jest: any, mock: any;\n',
    );
    await write(
      'src/users.ts',
      'export const getUser = (id: string) => ({ id });\nexport const other = 1;\n',
    );
  });
  afterEach(async () => {
    await cleanupTestCase(server);
    await rm(join(testDir, 'tests'), { recursive: true, force: true });
  });

  async function write(name: string, content: string): Promise<void> {
    await mkdir(dirname(join(testDir, name)), { recursive: true });
    await writeFile(join(testDir, name), content, 'utf-8');
  }

  const rename = { filePath: usersPath, text: 'getUser', name: 'fetchUser' };

  it.each([
    [
      'src/a.test.ts',
      "vi.mock('./users', () => ({ getUser: vi.fn(), other: 2 }));",
    ],
    ['src/a.test.ts', "vi.mock('@/users', () => ({ getUser: vi.fn() }));"],
    ['tests/a.test.ts', "jest.mock('../src/users', () => ({ getUser() {} }));"],
    ['tests/a.test.ts', "jest.mock('@/users', () => ({ getUser: 1 }), {});"],
    ['src/a.test.ts', "mock.module('./users', () => ({ getUser: 1 }));"],
    [
      'src/a.test.ts',
      "vi.mock<typeof import('./users')>('./users', () => ({ getUser: vi.fn() }));",
    ],
    [
      'src/a.test.ts',
      "vi.mock('./users', async (original) => ({ ...(await original()), getUser: vi.fn() }));",
    ],
    [
      'src/a.test.ts',
      "vi.mock('./users', () => {\n  return { getUser: vi.fn() };\n});",
    ],
  ])('should be renamed in %s with %s', async (testFile, mock) => {
    // Arrange
    await write(testFile, `${mock}\nexport {};\n`);

    // Act
    const { message } = await createRenameOperation(server!).execute(rename);

    // Assert
    expect(await readFile(join(testDir, testFile), 'utf-8')).toBe(
      `${mock.replace('getUser', 'fetchUser')}\nexport {};\n`,
    );
    expect(message).toContain('Nothing else in the repository has "getUser"');
  });

  it('should be renamed from a file that only imports the name', async () => {
    // Arrange
    const mock = "vi.mock('./users', () => ({ getUser: vi.fn() }));";
    await write('src/a.test.ts', `${mock}\nexport {};\n`);
    await write('src/api.ts', "import { getUser } from './users';\ngetUser;\n");

    // Act
    await createRenameOperation(server!).execute({
      ...rename,
      filePath: join(testDir, 'src/api.ts'),
    });

    // Assert
    expect(await readFile(join(testDir, 'src/a.test.ts'), 'utf-8')).toBe(
      `${mock.replace('getUser', 'fetchUser')}\nexport {};\n`,
    );
  });

  it('should keep the variable that a short form refers to', async () => {
    // Arrange
    await write(
      'src/a.test.ts',
      "const getUser = vi.fn();\nvi.mock('./users', () => ({ getUser }));\ngetUser();\nexport {};\n",
    );

    // Act
    await createRenameOperation(server!).execute(rename);

    // Assert
    expect(await readFile(join(testDir, 'src/a.test.ts'), 'utf-8')).toBe(
      "const getUser = vi.fn();\nvi.mock('./users', () => ({ fetchUser: getUser }));\ngetUser();\nexport {};\n",
    );
  });

  it('should be left alone in the mock of another module', async () => {
    // Arrange - the type check would see what is left of a copy
    await write('src/admins.ts', 'export const getUser = () => 1;\n');
    const mock =
      "vi.mock('./admins', () => ({ getUser: vi.fn() }));\nexport {};\n";
    await write('src/a.test.ts', mock);

    // Act
    const { message } = await createTypeCheck(server!)
      .after(createRenameOperation(server!))
      .execute(rename);

    // Assert
    expect(await readFile(join(testDir, 'src/a.test.ts'), 'utf-8')).toBe(mock);
    expect(message).toContain('Type check: no errors in the changed file');
  });

  it('should be listed by find_references', async () => {
    // Arrange
    await write(
      'src/a.test.ts',
      "vi.mock('./users', () => ({ getUser: vi.fn() }));\nexport {};\n",
    );

    // Act
    const { message } = await createFindReferencesOperation(server!).execute({
      filePath: usersPath,
      text: 'getUser',
    });

    // Assert
    expect(message).toContain('Found 2 reference(s) in 2 file(s)');
    expect(message).toContain(
      "Line 1: vi.mock('./users', () => ({ getUser: vi.fn() }));",
    );
  });
});
