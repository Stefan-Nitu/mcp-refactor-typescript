/**
 * Tests for the paths in vi.mock() and the like when files move. To tsserver
 * these are plain strings, so it does not update them by itself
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
  createBatchMoveFilesOperation,
  createMoveFileOperation,
  createRenameFileOperation,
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
const path = (name: string) => join(testDir, name);
const read = (name: string) => readFile(path(name), 'utf-8');

describe('mock paths', () => {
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
    await files({
      'src/vi.d.ts':
        'declare const vi: {\n  mock<T>(path: string, factory?: () => Partial<T>): void;\n  importActual<T>(path: string): Promise<T>;\n};\n',
      'src/mailer.ts': 'export const send = (to: string) => to;\n',
      'src/orders.ts':
        "import { send } from './mailer';\nexport const order = () => send('a');\n",
    });
  });
  afterEach(async () => {
    await cleanupTestCase(server);
    await rm(path('tests'), { recursive: true, force: true });
  });

  async function files(contents: Record<string, string>): Promise<void> {
    for (const [name, content] of Object.entries(contents)) {
      await mkdir(dirname(path(name)), { recursive: true });
      await writeFile(path(name), content, 'utf-8');
    }
  }

  it.each(['src/orders.test.ts', 'tests/orders.test.ts'])(
    'should be updated when they go through an alias, in %s',
    async (testFile) => {
      // Arrange
      await files({
        [testFile]:
          "import { order } from '@/orders';\nvi.mock('@/mailer');\norder();\n",
      });

      // Act
      await createRenameFileOperation(server!).execute({
        sourcePath: path('src/mailer.ts'),
        name: 'email.ts',
      });

      // Assert
      expect(await read(testFile)).toBe(
        "import { order } from '@/orders';\nvi.mock('@/email');\norder();\n",
      );
    },
  );

  it('should be updated along with a type argument', async () => {
    // Arrange
    await files({
      'src/orders.test.ts':
        "const actual = await vi.importActual<typeof import('@/mailer')>('@/mailer');\nexport { actual };\n",
    });

    // Act
    await createRenameFileOperation(server!).execute({
      sourcePath: path('src/mailer.ts'),
      name: 'email.ts',
    });

    // Assert
    expect(await read('src/orders.test.ts')).toBe(
      "const actual = await vi.importActual<typeof import('@/email')>('@/email');\nexport { actual };\n",
    );
  });

  it('should be updated when they name the folder of an index', async () => {
    // Arrange
    await files({
      'src/services/index.ts': 'export const run = () => 1;\n',
      'src/run.test.ts': "vi.mock('./services');\nvi.mock('./mailer');\n",
    });

    // Act
    await createMoveFileOperation(server!).execute({
      sourcePath: path('src/services/index.ts'),
      destinationPath: path('src/jobs/index.ts'),
    });

    // Assert
    expect(await read('src/run.test.ts')).toBe(
      "vi.mock('./jobs');\nvi.mock('./mailer');\n",
    );
  });

  it('should be updated in a test that moves to another folder', async () => {
    // Arrange
    await files({
      'src/orders.test.ts':
        "import { order } from './orders';\nvi.mock('./mailer', () => ({}));\nvi.mock('@/mailer');\norder();\n",
    });

    // Act
    await createMoveFileOperation(server!).execute({
      sourcePath: path('src/orders.test.ts'),
      destinationPath: path('src/shop/orders.test.ts'),
    });

    // Assert
    expect(await read('src/shop/orders.test.ts')).toBe(
      "import { order } from '../orders';\nvi.mock('../mailer', () => ({}));\nvi.mock('@/mailer');\norder();\n",
    );
  });

  it('should stay as they are when the test and the mocked file move together', async () => {
    // Arrange
    const content = "vi.mock('./mailer');\nexport {};\n";
    await files({ 'src/mailer.test.ts': content });

    // Act
    await createBatchMoveFilesOperation(server!).execute({
      files: [path('src/mailer.ts'), path('src/mailer.test.ts')],
      targetFolder: path('src/email'),
    });

    // Assert
    expect(await read('src/email/mailer.test.ts')).toBe(content);
  });

  it('should be left alone for another file of the same name', async () => {
    // Arrange - with a type argument, which import() does not take
    const content =
      "vi.mock<{ send: () => void }>('./other/mailer');\nexport {};\n";
    await files({
      'src/other/mailer.ts': 'export const send = () => {};\n',
      'src/other.test.ts': content,
    });

    // Act
    const { message } = await createTypeCheck(server!)
      .after(createRenameFileOperation(server!))
      .execute({ sourcePath: path('src/mailer.ts'), name: 'email.ts' });

    // Assert
    expect(await read('src/other.test.ts')).toBe(content);
    expect(message).toContain('Type check: no errors in the 2 changed files');
  });
});
