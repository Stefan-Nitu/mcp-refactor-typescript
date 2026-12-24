/**
 * Tests that a name which only its own file can use is not looked for in others.
 * Loading 2,000 tests that happen to have the same word took 16 seconds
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
import { join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import {
  createFindReferencesOperation,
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
const filePath = join(testDir, 'src', 'a.ts');
const testPath = join(testDir, 'tests', 'a.test.ts');

describe('the files loaded for a name', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
    await mkdir(join(testDir, 'tests'), { recursive: true });
    await writeFile(testPath, 'const word = 1;\nexport {};\n', 'utf-8');
  });
  afterEach(async () => {
    await cleanupTestCase(server);
    await rm(join(testDir, 'tests'), { recursive: true, force: true });
  });

  it.each([
    [
      'a local variable',
      'export function f() {\n  const word = 1;\n  return word;\n}\n',
      2,
    ],
    [
      'a use of one',
      'export function f() {\n  const word = 1;\n  return word;\n}\n',
      3,
    ],
    ['a parameter', 'export const f = (word: number) => word;\n', 1],
    [
      'a constant of the file',
      'const word = 1;\nexport const f = () => word;\n',
      1,
    ],
    ['a type of the file', 'type word = 1;\nexport const f: word = 1;\n', 1],
  ])(
    'should not include others that have the word for %s',
    async (_, source, line) => {
      // Arrange
      await writeFile(filePath, source, 'utf-8');

      // Act
      const found = await createFindReferencesOperation(server!).execute({
        filePath,
        line,
        text: 'word',
      });
      const renamed = await createRenameOperation(server!).execute({
        filePath,
        line,
        text: 'word',
        name: 'other',
      });

      // Assert
      expect(found.message).toContain('Found 2 reference(s) in 1 file(s)');
      expect(renamed.filesChanged).toHaveLength(1);
      expect([...server!['openFiles'].keys()]).toEqual([filePath]);
    },
  );

  it.each([
    ['an exported constant', 'export const word = 1;\n'],
    ['one in an export list', 'const word = 1;\nexport { word };\n'],
    [
      'one that is exported by another name',
      'const word = 1;\nexport { word as x };\n',
    ],
    ['a default export', 'function word() {}\nexport default word;\n'],
    ['a property', 'export interface A {\n  word: number;\n}\n'],
    ['a method', 'export class A {\n  word() {}\n}\n'],
    ['a global of a script', 'const word = 1;\n'],
    ['a name from another file', "import { word } from './b.js';\nword;\n"],
    ['a CommonJS export', 'const word = 1;\nmodule.exports = { word };\n'],
  ])('should include others that have the word for %s', async (_, source) => {
    // Arrange
    await writeFile(filePath, source, 'utf-8');
    await writeFile(join(testDir, 'src', 'b.ts'), 'export const word = 1;\n');

    // Act
    await createFindReferencesOperation(server!).execute({
      filePath,
      text: 'word',
    });

    // Assert
    expect([...server!['openFiles'].keys()]).toContain(testPath);
  });
});
