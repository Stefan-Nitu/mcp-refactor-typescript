/**
 * Tests for the code_quality operations on a folder instead of a file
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
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import {
  createFixAllOperation,
  createOrganizeImportsOperation,
  createRemoveUnusedOperation,
  forEveryFile,
} from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();
const src = (name: string) => join(testDir, 'src', name);
const read = (name: string) => readFile(src(name), 'utf-8');

describe('forEveryFile', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
    for (const [name, content] of Object.entries({
      'lib.ts': 'export const a = 1;\nexport const b = 2;\n',
      'routes/one.ts':
        "import { b, a } from '../lib.js';\nexport const one = a + b;\n",
      'routes/deep/two.ts':
        "import { b, a } from '../../lib.js';\nexport const two = a;\n",
      'routes/three.ts': 'export const three = 3;\n',
      'other.ts': "import { b, a } from './lib.js';\nexport const o = a + b;\n",
    })) {
      await mkdir(dirname(src(name)), { recursive: true });
      await writeFile(src(name), content, 'utf-8');
    }
  });
  afterEach(() => cleanupTestCase(server));

  it('should do every file in the folder, and no other', async () => {
    // Act
    const result = await forEveryFile(
      server!,
      createOrganizeImportsOperation(server!),
    ).execute({ filePath: src('routes') });

    // Assert
    expect(await read('routes/one.ts')).toContain('import { a, b } from');
    expect(await read('routes/deep/two.ts')).toContain('import { a } from');
    expect(await read('other.ts')).toContain('import { b, a } from');
    expect(result.success).toBe(true);
    expect(result.message).toBe(`Changed 2 of the 3 files in ${src('routes')}:
  • deep/two.ts: Organized imports
  • one.ts: Organized imports`);
    expect(result.filesChanged.map(({ path }) => path)).toEqual([
      src('routes/deep/two.ts'),
      src('routes/one.ts'),
    ]);
    expect(server!['openFiles'].size).toBe(0);
  });

  it('should pass on what is left in a file that did not change', async () => {
    // Arrange
    await writeFile(
      src('routes/three.ts'),
      "export const three: number = 'x';\n",
      'utf-8',
    );

    // Act
    const result = await forEveryFile(
      server!,
      createFixAllOperation(server!),
    ).execute({ filePath: src('routes') });

    // Assert
    expect(result.message).toStartWith('Changed 0 of the 3 files');
    expect(result.message).toContain(
      "  • three.ts: No auto-fixable errors found\n    Errors left in this file:\n      • Line 1: Type 'string' is not assignable to type 'number'.",
    );
    expect(result.message).not.toContain('one.ts');
  });

  it('should leave the files alone in a preview', async () => {
    // Act
    const result = await forEveryFile(
      server!,
      createRemoveUnusedOperation(server!),
    ).execute({ filePath: src('routes'), preview: true });

    // Assert
    expect(result.message).toBe(
      `Preview: Would change 1 of the 3 files in ${src('routes')}:
  • deep/two.ts: Preview: Would remove 1 unused declaration(s)`,
    );
    expect(result.preview?.filesAffected).toBe(1);
    expect(await read('routes/deep/two.ts')).toContain('import { b, a } from');
  });

  it('should leave a call for one file as it is', async () => {
    // Act
    const result = await forEveryFile(
      server!,
      createOrganizeImportsOperation(server!),
    ).execute({ filePath: src('routes/one.ts') });

    // Assert
    expect(result.message).toBe('Organized imports');
  });

  it('should say when the folder has no source file', async () => {
    // Arrange
    await mkdir(src('empty'));

    // Act
    const result = await forEveryFile(
      server!,
      createOrganizeImportsOperation(server!),
    ).execute({ filePath: src('empty') });

    // Assert
    expect(result.success).toBe(false);
    expect(result.message).toBe(
      `No TypeScript or JavaScript file in ${src('empty')}`,
    );
  });
});
