/**
 * Tests for the type check that follows every operation that changes files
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
import { TypeScriptServer } from '../../../language-servers/typescript/tsserver-client.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from '../../__tests__/test-utils.js';
import {
  createCleanupCodebaseOperation,
  createFixAllOperation,
  createInferReturnTypeOperation,
  createMoveFileOperation,
  createMoveToFileOperation,
  createOrganizeImportsOperation,
  createRenameOperation,
  createTypeCheck,
  forEveryFile,
} from '../operation-factory.js';

const testDir = createTestDir();
const src = (name: string) => join(testDir, 'src', name);

describe('TypeCheck', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() => setupTestWorkspace(testDir, { strict: true }));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
  });
  afterEach(async () => {
    await cleanupTestCase(server);
    await rm(join(testDir, 'tests'), { recursive: true, force: true });
  });

  async function files(contents: Record<string, string>): Promise<void> {
    for (const [name, content] of Object.entries(contents)) {
      await mkdir(dirname(src(name)), { recursive: true });
      await writeFile(src(name), content, 'utf-8');
    }
  }

  /** The message of an operation that is followed by the check */
  async function messageOf(
    create: (server: TypeScriptServer) => {
      execute(
        input: Record<string, unknown>,
      ): ReturnType<ReturnType<typeof createRenameOperation>['execute']>;
    },
    input: Record<string, unknown>,
    limits?: { files?: number },
  ): Promise<string> {
    const operation = createTypeCheck(server!, limits).after(create(server!));
    const result = await operation.execute(input);
    expect(result.success).toBe(true);
    return result.message;
  }

  it('should say that nothing in the project has an error', async () => {
    // Arrange
    await files({
      'users.ts': 'export const getUser = (id: string) => ({ id });\n',
      'main.ts':
        "import { getUser } from './users.js';\nexport const user = getUser('1');\n",
      'other.ts': 'export const other = 1;\n',
    });

    // Act
    const message = await messageOf(createRenameOperation, {
      filePath: src('users.ts'),
      line: 1,
      text: 'getUser',
      name: 'fetchUser',
    });

    // Assert
    expect(message).toContain(
      'Type check: no errors in the 2 changed files and the rest of the project (1 file).',
    );
  });

  it('should mean the project of tsconfig.json when a test outside it changes', async () => {
    // Arrange - the test is the only file with an edit, so it comes first
    await files({
      'users.ts': 'export const getUser = (id: string) => ({ id });\n',
      'main.ts': 'export const main = 1;\n',
      '../tests/users.test.ts':
        "import { getUser } from '../src/users.js';\ngetUser('1');\n",
    });

    // Act
    const message = await messageOf(createMoveFileOperation, {
      sourcePath: src('users.ts'),
      destinationPath: src('data/users.ts'),
    });

    // Assert
    expect(message).toContain(
      'Type check: no errors in the 2 changed files and the rest of the project (1 file).',
    );
  });

  it('should list the errors that the operation caused', async () => {
    // Arrange - the new name is taken
    await files({
      'main.ts': 'export const first = 1;\nexport const second = 2;\n',
    });

    // Act
    const message = await messageOf(createRenameOperation, {
      filePath: src('main.ts'),
      line: 1,
      text: 'first',
      name: 'second',
    });

    // Assert
    expect(message).toContain(
      `Type check: 2 new errors in the changed file:
  • ${src('main.ts')}:1: Cannot redeclare block-scoped variable 'second'.
  • ${src('main.ts')}:2: Cannot redeclare block-scoped variable 'second'.`,
    );
  });

  it('should not blame the operation for errors that were there before', async () => {
    // Arrange
    await files({
      'users.ts': 'export const getUser = (id: string) => ({ id });\n',
      'main.ts':
        "import { getUser } from './users.js';\nexport const user: number = getUser('1');\n",
      'other.ts': 'export const other: string = 1;\n',
    });

    // Act
    const message = await messageOf(createRenameOperation, {
      filePath: src('users.ts'),
      line: 1,
      text: 'getUser',
      name: 'fetchUser',
    });

    // Assert
    expect(message).toContain(
      'Type check: no new errors in the 2 changed files and the rest of the project (1 file). 2 were there before.',
    );
  });

  it('should recognise an old error that names the renamed symbol', async () => {
    // Arrange
    await files({
      'main.ts':
        "interface User {\n  id: string;\n}\nexport const user: User = 'x';\n",
    });

    // Act
    const message = await messageOf(createRenameOperation, {
      filePath: src('main.ts'),
      line: 1,
      text: 'User',
      name: 'Account',
    });

    // Assert
    expect(message).toContain(
      'Type check: no new errors in the changed file. 1 was there before.',
    );
  });

  it('should recognise an old error that moved to another file', async () => {
    // Arrange
    await files({
      'utils.ts':
        "export function parse(): number {\n  return 'x';\n}\n\nexport const other = 1;\n",
    });

    // Act
    const message = await messageOf(createMoveToFileOperation, {
      filePath: src('utils.ts'),
      line: 1,
      text: 'parse',
      destinationPath: src('parse.ts'),
    });

    // Assert
    expect(message).toContain(
      'Type check: no new errors in the 2 changed files. 1 was there before.',
    );
  });

  it('should recognise the old errors of a moved file and its importers', async () => {
    // Arrange
    await files({
      'users.ts': 'export const count: number = "x";\n',
      'main.ts':
        "import { count } from './users.js';\nexport const total: string = count;\n",
    });

    // Act
    const message = await messageOf(createMoveFileOperation, {
      sourcePath: src('users.ts'),
      destinationPath: src('data/users.ts'),
    });

    // Assert
    expect(message).toContain(
      'Type check: no new errors in the 2 changed files. 2 were there before.',
    );
  });

  it('should not take the errors it compares with for new content', async () => {
    // Arrange
    await files({ 'main.ts': "export const first: number = 'x';\n" });
    await messageOf(createRenameOperation, {
      filePath: src('main.ts'),
      line: 1,
      text: 'first',
      name: 'second',
    });

    // Act - computed from what tsserver holds after the check
    const message = await messageOf(createRenameOperation, {
      filePath: src('main.ts'),
      line: 1,
      text: 'second',
      name: 'third',
    });

    // Assert
    expect(message).toContain('Renamed to "third"');
    expect(message).toContain('1 was there before.');
  });

  it.each([
    [
      'interface Shared { a: number }\n',
      {},
      `Type check: 1 error in the rest of the project (1 file), which may have been there before:\n  • ${src('main.ts')}:1: Cannot find name 'Shared'.`,
    ],
    [
      'export interface Dead { a: number }\n',
      {},
      'Type check: no new errors in the rest of the project (1 file). 1 was there before.',
    ],
    [
      'export interface Dead { a: number }\n',
      { files: 0 },
      'Type check: skipped, as the project has more than 0 files.',
    ],
  ])(
    'should check the project when files were only deleted, as after %s with %j',
    async (dead, limits, expected) => {
      // Arrange - no import leads to a global type
      await files({
        'main.ts': 'export const shared: Shared = { a: 1 };\n',
        'dead.ts': dead,
      });

      // Act
      const message = await messageOf(
        createCleanupCodebaseOperation,
        {
          directory: testDir,
          deleteUnusedFiles: true,
          entrypoints: ['src/main\\.ts$'],
        },
        limits,
      );

      // Assert
      expect(message).toContain('Deleted 1 file:\n  • src/dead.ts\n');
      expect(message).toEndWith(expected);
    },
  );

  it('should close the files that it opened itself', async () => {
    // Arrange - a whole folder closes each file when it is done with it
    await files({
      'shared.ts': 'export const x = 1;\nexport const y = 2;\n',
      'a.ts': "import { y, x } from './shared.js';\nexport const a = x + y;\n",
    });

    // Act
    const message = await messageOf(
      (server) => forEveryFile(server, createOrganizeImportsOperation(server)),
      { filePath: join(testDir, 'src') },
    );

    // Assert
    expect(message).toContain('Type check: no errors in the changed file');
    expect(server!['openFiles'].size).toBe(0);
  });

  it('should only check the changed files of a large project', async () => {
    // Arrange
    await files({
      'main.ts': 'export const first = 1;\n',
      'a.ts': 'export const a = 1;\n',
      'b.ts': 'export const b = 1;\n',
    });

    // Act
    const message = await messageOf(
      createRenameOperation,
      { filePath: src('main.ts'), line: 1, text: 'first', name: 'second' },
      { files: 2 },
    );

    // Assert
    expect(message).toEndWith('Type check: no errors in the changed file.');
  });

  it.each([
    [
      'a preview',
      createRenameOperation,
      { line: 1, text: 'first', name: 'second', preview: true },
    ],
    ['an operation that changes nothing', createOrganizeImportsOperation, {}],
  ])('should say nothing after %s', async (_, create, input) => {
    // Arrange
    await files({ 'main.ts': 'export const first = 1;\n' });

    // Act
    const message = await messageOf(create, {
      filePath: src('main.ts'),
      ...input,
    });

    // Assert
    expect(message).not.toContain('Type check');
  });

  it('should say nothing about JavaScript, which has no types', async () => {
    // Arrange
    await files({ 'main.js': 'export const first = 1;\n' });

    // Act
    const message = await messageOf(createRenameOperation, {
      filePath: src('main.js'),
      line: 1,
      text: 'first',
      name: 'second',
    });

    // Assert
    expect(message).not.toContain('Type check');
  });

  it('should leave a finished operation a success when the check fails', async () => {
    // Arrange
    await files({ 'main.ts': 'export const first = () => 1;\n' });
    const inner = createInferReturnTypeOperation(server!);
    const stopping = {
      execute: async (input: Record<string, unknown>) => {
        const result = await inner.execute(input);
        await server!.stop();
        return result;
      },
    };

    // Act
    const message = await messageOf(() => stopping, {
      filePath: src('main.ts'),
    });

    // Assert
    expect(message).toBe('Added the return type of 1 function: first');
  });

  it('should count what fix_all could not fix as there before', async () => {
    // Arrange
    await files({
      'money.ts': 'export const price = (cents: number) => cents / 100;\n',
      'main.ts':
        "export const total: string = price(1);\nexport const label: number = 'x';\n",
    });

    // Act
    const message = await messageOf(createFixAllOperation, {
      filePath: src('main.ts'),
    });

    // Assert - the import reveals that total has the wrong type
    expect(message).toContain('Type check: 1 new error in the changed file');
    expect(message).toContain('1 was there before.');
  });
});
