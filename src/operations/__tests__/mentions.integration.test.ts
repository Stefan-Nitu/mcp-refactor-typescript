/**
 * Tests for what renames and moves say about the old name where they left it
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
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { Operation } from '../../registry.js';
import {
  createBatchMoveFilesOperation,
  createMoveFileOperation,
  createMoveToFileOperation,
  createRefactorModuleOperation,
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
const path = (name: string) => join(testDir, name);

describe('the old name after a rename or move', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
  });
  afterEach(async () => {
    await cleanupTestCase(server);
    await rm(path('docs.md'), { force: true });
  });

  async function files(contents: Record<string, string>): Promise<void> {
    for (const [name, content] of Object.entries(contents)) {
      await mkdir(dirname(path(name)), { recursive: true });
      await writeFile(path(name), content, 'utf-8');
    }
  }

  async function messageOf(
    create: (server: TypeScriptServer) => Operation,
    input: Record<string, unknown>,
  ): Promise<string> {
    const result = await create(server!).execute(input);
    expect(result.success).toBe(true);
    return result.message;
  }

  const users = 'export const getUser = (id: string) => ({ id });\n';
  const rename = {
    filePath: path('src/users.ts'),
    line: 1,
    text: 'getUser',
    name: 'fetchUser',
  };

  it('should be listed where a rename left it', async () => {
    // Arrange
    await files({ 'src/users.ts': users, 'docs.md': 'Use getUser().\n' });

    // Act
    const message = await messageOf(createRenameOperation, rename);

    // Assert
    expect(message).toContain('The repository also has "getUser" in these');
    expect(message).toContain(`  • ${path('docs.md')}:1: Use getUser().`);
  });

  it('should be reported gone when nothing else has it', async () => {
    // Arrange
    await files({ 'src/users.ts': users });

    // Act
    const message = await messageOf(createRenameOperation, rename);

    // Assert
    expect(message).toBe(
      'Renamed to "fetchUser"\n\nNothing else in the repository has "getUser".',
    );
  });

  it('should be left out for a name that only its own file can use', async () => {
    // Arrange
    await files({
      'src/users.ts': 'const local = 1;\nexport const user = local;\n',
      'docs.md': 'A local thing.\n',
    });

    // Act
    const message = await messageOf(createRenameOperation, {
      ...rename,
      text: 'local',
    });

    // Assert
    expect(message).toBe('Renamed to "fetchUser"');
  });

  it('should be left out of a preview', async () => {
    // Arrange
    await files({ 'src/users.ts': users, 'docs.md': 'Use getUser().\n' });

    // Act
    const message = await messageOf(createRenameOperation, {
      ...rename,
      preview: true,
    });

    // Assert
    expect(message).not.toContain('repository');
  });

  it('should be the name of a renamed file, without the extension', async () => {
    // Arrange
    await files({ 'src/mailer.ts': users, 'docs.md': 'The mailer sends.\n' });

    // Act
    const message = await messageOf(createRenameFileOperation, {
      sourcePath: path('src/mailer.ts'),
      name: 'email.ts',
    });

    // Assert
    expect(message).toContain('also has "mailer" in these lines');
    expect(message).toContain(`${path('docs.md')}:1: The mailer sends.`);
  });

  it('should be the old folder and name of a moved file', async () => {
    // Arrange - the name itself is still right
    await files({
      'src/mailer.ts': users,
      'src/main.ts': "import { getUser } from './mailer.js';\ngetUser('1');\n",
      'docs.md': 'The mailer is in src/mailer.ts.\n',
    });

    // Act
    const message = await messageOf(createMoveFileOperation, {
      sourcePath: path('src/mailer.ts'),
      destinationPath: path('src/email/mailer.ts'),
    });

    // Assert
    expect(message).toContain('also has "src/mailer" in these lines');
    expect(message).toContain(`${path('docs.md')}:1: `);
    expect(message).not.toContain('main.ts');
  });

  it('should not be found in the new path of a moved file', async () => {
    // Arrange - both are in a folder called hooks
    await files({
      'src/hooks/user.ts': users,
      'src/app.ts':
        "import { getUser } from './hooks/user.js';\ngetUser('1');\n",
      'docs.md': 'See src/hooks/user.ts.\n',
    });

    // Act
    const message = await messageOf(createMoveFileOperation, {
      sourcePath: path('src/hooks/user.ts'),
      destinationPath: path('src/account/hooks/user.ts'),
    });

    // Assert
    expect(message).toEndWith(
      `The repository also has "src/hooks/user" in these lines. TypeScript does not link them to it, so the name stays there:\n  • ${path('docs.md')}:1: See src/hooks/user.ts.`,
    );
  });

  it('should be left out when a file keeps its folder and its name', async () => {
    // Arrange - only the extension changes, or nothing at all
    await files({ 'src/mailer.js': users, 'src/stays.ts': users });

    // Act
    const renamed = await messageOf(createRenameFileOperation, {
      sourcePath: path('src/mailer.js'),
      name: 'mailer.ts',
    });
    const moved = await messageOf(createBatchMoveFilesOperation, {
      files: [path('src/stays.ts')],
      targetFolder: path('src'),
    });

    // Assert
    expect(renamed).not.toContain('repository');
    expect(moved).not.toContain('repository');
  });

  it('should be left out for the index of a folder', async () => {
    // Arrange
    await files({ 'src/users/index.ts': users, 'docs.md': 'The index.\n' });

    // Act
    const message = await messageOf(createMoveFileOperation, {
      sourcePath: path('src/users/index.ts'),
      destinationPath: path('src/people/index.ts'),
    });

    // Assert
    expect(message).not.toContain('repository');
  });

  it('should be every old path of a batch', async () => {
    // Arrange
    await files({
      'src/a.ts': 'export const a = 1;\n',
      'src/b.ts': 'export const b = 1;\n',
      'docs.md': 'See src/b.ts.\n',
    });

    // Act
    const message = await messageOf(createBatchMoveFilesOperation, {
      files: [path('src/a.ts'), path('src/b.ts')],
      targetFolder: path('src/lib'),
    });

    // Assert
    expect(message).toContain('also has "src/a" or "src/b" in these lines');
    expect(message).toContain(`${path('docs.md')}:1: See src/b.ts.`);
  });

  it('should be the moved symbol, in the files that did not change', async () => {
    // Arrange
    await files({
      'src/users.ts': `${users}export const other = 1;\n`,
      'src/main.ts': "import { getUser } from './users.js';\ngetUser('1');\n",
      'docs.md': 'getUser is in users.ts.\n',
    });

    // Act
    const message = await messageOf(createMoveToFileOperation, {
      filePath: path('src/users.ts'),
      line: 1,
      text: 'getUser',
      destinationPath: path('src/get-user.ts'),
    });

    // Assert
    expect(message).toContain('also has "getUser" in these lines');
    expect(message).toContain(`${path('docs.md')}:1: `);
    expect(message).not.toContain('main.ts');
    expect(message).not.toContain('get-user.ts:');
  });

  it('should not be the moved symbol where a file still imports it correctly', async () => {
    // Arrange - app.ts gets it through index.ts, which follows the move
    await files({
      'src/users.ts': `${users}export const other = 1;\n`,
      'src/index.ts': "export * from './users.js';\n",
      'src/app.ts': "import { getUser } from './index.js';\ngetUser('1');\n",
      'docs.md': 'Use getUser().\n',
    });

    // Act
    const message = await messageOf(createMoveToFileOperation, {
      filePath: path('src/users.ts'),
      text: 'getUser',
      destinationPath: path('src/fetch.ts'),
    });

    // Assert
    expect(message).toEndWith(
      `so the name stays there:\n  • ${path('docs.md')}:1: Use getUser().`,
    );
  });

  it('should be passed on by refactor_module', async () => {
    // Arrange
    await files({ 'src/users.ts': users, 'docs.md': 'See src/users.ts.\n' });

    // Act
    const message = await messageOf(createRefactorModuleOperation, {
      sourcePath: path('src/users.ts'),
      destinationPath: path('src/data/users.ts'),
    });

    // Assert
    expect(message).toContain(`${path('docs.md')}:1: See src/users.ts.`);
  });
});
