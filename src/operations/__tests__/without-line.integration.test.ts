/**
 * Tests for calls that leave out the line, or have one from before an edit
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
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import {
  createExtractConstantOperation,
  createExtractFunctionOperation,
  createExtractVariableOperation,
  createFindReferencesOperation,
  createInferReturnTypeOperation,
  createMoveToFileOperation,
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
const filePath = join(testDir, 'src', 'money.ts');

describe('a call without a line', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
    await writeFile(
      filePath,
      `// Prices
export const toCents = (amount: number) => Math.round(amount * 100);

export function withTax(price: number) {
  return toCents(price * 1.2);
}

export const labels = {
  short: (price: number) => String(price),
};
`,
      'utf-8',
    );
  });
  afterEach(() => cleanupTestCase(server));

  it.each([
    ['rename', createRenameOperation, 'toCents', 'inCents'],
    ['extract_function', createExtractFunctionOperation, 'price * 1.2', 'tax'],
    ['extract_constant', createExtractConstantOperation, '1.2', 'TAX'],
    ['extract_variable', createExtractVariableOperation, '1.2', 'TAX'],
  ])('should be enough for %s', async (_, create, text, name) => {
    // Act
    const result = await create(server!).execute({ filePath, text, name });

    // Assert
    expect(result.message).not.toContain('Try');
    expect(result.success).toBe(true);
    expect(await readFile(filePath, 'utf-8')).toContain(name);
  });

  it('should be enough for find_references', async () => {
    // Act
    const result = await createFindReferencesOperation(server!).execute({
      filePath,
      text: 'toCents',
    });

    // Assert
    expect(result.message).toContain('Found 2 reference(s)');
  });

  it('should be enough for move_to_file', async () => {
    // Act
    const result = await createMoveToFileOperation(server!).execute({
      filePath,
      text: 'withTax',
      destinationPath: join(testDir, 'src', 'tax.ts'),
    });

    // Assert
    expect(result.success).toBe(true);
    expect(await readFile(join(testDir, 'src', 'tax.ts'), 'utf-8')).toContain(
      'export function withTax',
    );
  });

  it.each([
    ['the name of a function', 'withTax', '(price: number) {', 'number'],
    ['the name of a constant', 'toCents', '(amount: number) =>', 'number'],
    ['the name of a property', 'short', '(price: number) =>', 'string'],
    ['a parameter list', '(amount: number)', '(amount: number) =>', 'number'],
  ])(
    'should be enough for infer_return_type, with %s',
    async (_, text, signature, type) => {
      // Arrange - only the function asked for changes
      const before = await readFile(filePath, 'utf-8');
      const [parameters, rest] = signature.split(/(?<=\)) /);
      const expected = before.replace(
        signature,
        `${parameters}: ${type} ${rest}`,
      );

      // Act
      const result = await createInferReturnTypeOperation(server!).execute({
        filePath,
        text,
      });

      // Assert
      expect(result.success).toBe(true);
      expect(await readFile(filePath, 'utf-8')).toBe(expected);
    },
  );

  it('should work with the line from before an edit', async () => {
    // Arrange
    const rename = createRenameOperation(server!);

    // Act - withTax is on line 4
    const result = await rename.execute({
      filePath,
      line: 2,
      text: 'withTax',
      name: 'addTax',
    });

    // Assert
    expect(result.success).toBe(true);
    expect(await readFile(filePath, 'utf-8')).toContain('function addTax(');
  });

  it('should ask for the line when there are several', async () => {
    // Act
    const result = await createRenameOperation(server!).execute({
      filePath,
      text: 'price',
      name: 'amount',
    });

    // Assert
    expect(result.success).toBe(false);
    expect(result.message).toBe(
      `"price" is declared on lines 4 and 9 of ${filePath}. Pass the line of the one you mean.`,
    );
  });
});

describe('a call with the folder of the project instead of a file', () => {
  let server: TypeScriptServer | null = null;
  const src = (name: string) => join(testDir, 'src', name);

  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
    await writeFile(
      src('users.ts'),
      'export const getUser = (id: string) => ({ id });\n',
      'utf-8',
    );
    await writeFile(
      src('main.ts'),
      "import { getUser } from './users.js';\ngetUser('1');\n",
      'utf-8',
    );
    // Not exported, so nobody means this one
    await writeFile(
      src('mock.ts'),
      'const getUser = () => 1;\ngetUser();\nexport {};\n',
      'utf-8',
    );
  });
  afterEach(() => cleanupTestCase(server));

  it('should be enough for rename', async () => {
    // Act
    const result = await createRenameOperation(server!).execute({
      filePath: testDir,
      text: 'getUser',
      name: 'fetchUser',
    });

    // Assert
    expect(result.success).toBe(true);
    expect(await readFile(src('users.ts'), 'utf-8')).toContain('fetchUser =');
    expect(await readFile(src('main.ts'), 'utf-8')).toContain("fetchUser('1')");
    expect(await readFile(src('mock.ts'), 'utf-8')).not.toContain('fetchUser');
  });

  it('should be enough for find_references', async () => {
    // Act
    const result = await createFindReferencesOperation(server!).execute({
      filePath: testDir,
      text: 'getUser',
    });

    // Assert
    expect(result.message).toContain('Found 3 reference(s) in 2 file(s)');
  });

  it('should list the files when several export the name', async () => {
    // Arrange
    await writeFile(
      src('admins.ts'),
      'const limit = 1;\nexport function getUser() {\n  return limit;\n}\n',
      'utf-8',
    );

    // Act
    const result = await createRenameOperation(server!).execute({
      filePath: testDir,
      text: 'getUser',
      name: 'fetchUser',
    });

    // Assert
    expect(result.success).toBe(false);
    expect(result.message).toBe(`Several files in ${testDir} declare "getUser":
  • ${src('admins.ts')}:2
  • ${src('users.ts')}:1

Pass the one you mean as filePath.`);
  });

  it.each(['export { getUser };', 'export default getUser;'])(
    'should list a file that exports the name with %s as well',
    async (statement) => {
      // Arrange
      await writeFile(
        src('admins.ts'),
        `function getUser() {}\n${statement}\n`,
        'utf-8',
      );

      // Act
      const { success, message } = await createRenameOperation(server!).execute(
        { filePath: testDir, text: 'getUser', name: 'fetchUser' },
      );

      // Assert
      expect(success).toBe(false);
      expect(message).toContain(`  • ${src('admins.ts')}:1\n`);
    },
  );

  it('should say when no file declares the name', async () => {
    // Act
    const result = await createFindReferencesOperation(server!).execute({
      filePath: testDir,
      text: 'id',
    });

    // Assert
    expect(result.success).toBe(false);
    expect(result.message).toBe(
      `No file in ${testDir} declares "id" at its top level. Pass the file it is in as filePath.`,
    );
  });
});
