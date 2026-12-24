/**
 * Tests for files outside tsconfig.json that import through its path aliases,
 * which tsserver does not apply to them by itself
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
import { join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import {
  createFindReferencesOperation,
  createMoveToFileOperation,
  createRenameFileOperation,
  createRenameOperation,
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
const testPath = join(testDir, 'tests', 'users.test.ts');

describe('a test outside tsconfig.json that imports through an alias', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() =>
    setupTestWorkspace(testDir, {
      module: 'ESNext',
      moduleResolution: 'bundler',
      paths: { '@/*': ['./src/*'] },
    }),
  );
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
    await writeFile(
      usersPath,
      'export const getUser = (id: string) => ({ id });\nexport const other = 1;\n',
      'utf-8',
    );
    await mkdir(join(testDir, 'tests'), { recursive: true });
    await writeFile(
      testPath,
      "import { getUser } from '@/users';\ngetUser('1');\n",
      'utf-8',
    );
  });
  afterEach(async () => {
    await cleanupTestCase(server);
    await rm(join(testDir, 'tests'), { recursive: true, force: true });
  });

  it('should be found by find_references', async () => {
    // Act
    const result = await createFindReferencesOperation(server!).execute({
      filePath: usersPath,
      line: 1,
      text: 'getUser',
    });

    // Assert
    expect(result.message).toContain('Found 3 reference(s) in 2 file(s)');
    expect(result.message).toContain(testPath);
  });

  it('should be updated by rename', async () => {
    // Act
    const result = await createRenameOperation(server!).execute({
      filePath: usersPath,
      line: 1,
      text: 'getUser',
      name: 'fetchUser',
    });

    // Assert
    expect(result.success).toBe(true);
    expect(await readFile(testPath, 'utf-8')).toBe(
      "import { fetchUser } from '@/users';\nfetchUser('1');\n",
    );
  });

  it('should be updated by rename_file', async () => {
    // Act
    const result = await createRenameFileOperation(server!).execute({
      sourcePath: usersPath,
      name: 'people.ts',
    });

    // Assert
    expect(result.success).toBe(true);
    expect(await readFile(testPath, 'utf-8')).toContain("from '@/people'");
  });

  it('should be updated by move_to_file', async () => {
    // Act
    const result = await createMoveToFileOperation(server!).execute({
      filePath: usersPath,
      line: 1,
      text: 'getUser',
      destinationPath: join(testDir, 'src', 'get-user.ts'),
    });

    // Assert
    expect(result.success).toBe(true);
    expect(await readFile(testPath, 'utf-8')).toContain(
      "import { getUser } from '@/get-user';",
    );
  });

  it('should be updated by a second tsserver as well', async () => {
    // Arrange - a restart forgets what the first one was told
    await createFindReferencesOperation(server!).execute({
      filePath: usersPath,
      line: 1,
      text: 'getUser',
    });
    await server!.stop();
    await server!.start(testDir);

    // Act
    await createRenameOperation(server!).execute({
      filePath: usersPath,
      line: 1,
      text: 'getUser',
      name: 'fetchUser',
    });

    // Assert
    expect(await readFile(testPath, 'utf-8')).toContain("fetchUser('1')");
  });
});
