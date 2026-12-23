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
import type { TSTextChange } from '../../language-servers/typescript/tsserver-types.js';
import { MoveToFileOperation } from '../move-to-file.js';
import { EditApplicator } from '../shared/edit-applicator.js';
import { FileOperations } from '../shared/file-operations.js';
import { FormatConfigurator } from '../shared/format-configurator.js';
import { IndentationDetector } from '../shared/indentation-detector.js';
import { ModuleSpecifierPreference } from '../shared/module-specifier-preference.js';
import { createMoveToFileOperation } from '../shared/operation-factory.js';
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
let operation: MoveToFileOperation | null = null;

describe('moveToFile', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createMoveToFileOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should move exported function to a new file', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'utils.ts');
    const code = `export function greet(name: string) {
  return \`Hello, \${name}!\`;
}

export function farewell(name: string) {
  return \`Goodbye, \${name}!\`;
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'greet',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged!.length).toBeGreaterThan(0);
  });

  it('should move exported interface to a new file', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'types.ts');
    const code = `export interface User {
  name: string;
  age: number;
}

export interface Product {
  id: string;
  price: number;
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'User',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged!.length).toBeGreaterThan(0);
  });

  it('should move function to a specific target file', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'source.ts');
    const destPath = join(testDir, 'src', 'target.ts');
    const code = `export function helper() {
  return 42;
}

export function main() {
  return helper();
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'helper',
      destinationPath: destPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged!.length).toBeGreaterThan(0);

    const sourceContent = await readFile(filePath, 'utf-8');
    expect(sourceContent).not.toContain('function helper');

    const targetContent = await readFile(destPath, 'utf-8');
    expect(targetContent).toContain('function helper');
  });

  it('should move to specific destination and update source', async () => {
    // Arrange
    const libPath = join(testDir, 'src', 'lib.ts');
    const destPath = join(testDir, 'src', 'moved.ts');

    await writeFile(
      libPath,
      `export function compute(x: number) {
  return x * 2;
}

export function transform(x: number) {
  return x + 1;
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: libPath,
      line: 1,
      text: 'compute',
      destinationPath: destPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged!.length).toBeGreaterThanOrEqual(2);

    const sourceContent = await readFile(libPath, 'utf-8');
    expect(sourceContent).not.toContain('function compute');
    expect(sourceContent).toContain('function transform');

    const destContent = await readFile(destPath, 'utf-8');
    expect(destContent).toContain('function compute');
  });

  it('should return error when text is not found', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'nomove.ts');
    const code = `export function outer() {
  const x = 42;
  return x;
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'nonExistentSymbol',
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('not found');
  });

  it('should support preview mode', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'preview.ts');
    const code = `export function previewFunc() {
  return 'preview';
}

export function otherFunc() {
  return 'other';
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'previewFunc',
      preview: true,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Preview');
    expect(response.preview).toBeDefined();
    expect(response.preview!.filesAffected).toBeGreaterThan(0);

    const content = await readFile(filePath, 'utf-8');
    expect(content).toContain('export function previewFunc');
  });

  it('should move exported type alias to a new file', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'typealias.ts');
    const code = `export type Result<T> = {
  success: boolean;
  data: T;
};

export function wrap<T>(data: T): Result<T> {
  return { success: true, data };
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'Result',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged!.length).toBeGreaterThan(0);
  });

  it('should work with relative file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'relative-test.ts');
    await writeFile(
      absolutePath,
      `export function relFunc() {
  return 'rel';
}

export function otherRelFunc() {
  return 'other';
}`,
      'utf-8',
    );

    const relativePath = absolutePath.replace(`${process.cwd()}/`, '');

    // Act
    const response = await operation!.execute({
      filePath: relativePath,
      line: 1,
      text: 'relFunc',
    });

    // Assert
    expect(response.message).not.toContain('undefined');
    expect(response).toBeDefined();
  });

  it('should work with absolute file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'absolute-test.ts');
    await writeFile(
      absolutePath,
      `export function absFunc() {
  return 'abs';
}

export function otherAbsFunc() {
  return 'other';
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: absolutePath,
      line: 1,
      text: 'absFunc',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged!.length).toBeGreaterThan(0);
  });

  it('should include edit details in JSON response', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'json-detail.ts');
    const destPath = join(testDir, 'src', 'json-dest.ts');
    await writeFile(
      filePath,
      `export function detailFunc() {
  return 'detail';
}

export function keepFunc() {
  return 'keep';
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'detailFunc',
      destinationPath: destPath,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged!.length).toBeGreaterThanOrEqual(2);

    const destFileChange = response.filesChanged!.find(
      (fc) => fc.path === destPath,
    );
    expect(destFileChange).toBeDefined();
    expect(destFileChange!.edits.length).toBeGreaterThan(0);

    const sourceFileChange = response.filesChanged!.find(
      (fc) => fc.path === filePath,
    );
    expect(sourceFileChange).toBeDefined();
    expect(sourceFileChange!.edits.length).toBeGreaterThan(0);
  });

  it('should move a symbol whose body contains non-ASCII characters', async () => {
    // Arrange - the edits response carries this source back verbatim, so the
    // reply is longer in bytes than in UTF-16 units
    const filePath = join(testDir, 'src', 'unicode.ts');
    const destPath = join(testDir, 'src', 'unicode-dest.ts');
    const code = `export function renderStatus(ok: boolean) {
  return ok ? '✅ passed — all good' : '❌ failed';
}

export function keepMe() {
  return 'kept';
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'renderStatus',
      destinationPath: destPath,
    });

    // Assert
    expect(response.message).not.toContain('timed out');
    expect(response.success).toBe(true);

    const destContent = await readFile(destPath, 'utf-8');
    expect(destContent).toContain('✅ passed — all good');
  }, 60000);

  it('should import the moved symbol back when the source still calls it', async () => {
    // Arrange
    const sourcePath = join(testDir, 'src', 'caller.ts');
    const destPath = join(testDir, 'src', 'callee.ts');
    const code = `export function moved() {
  return 'moved';
}

export function caller() {
  return moved();
}`;

    await writeFile(sourcePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath: sourcePath,
      line: 1,
      text: 'moved',
      destinationPath: destPath,
    });

    // Assert - without the import the source no longer compiles
    expect(response.success).toBe(true);

    const sourceContent = await readFile(sourcePath, 'utf-8');
    expect(sourceContent).toMatch(/import \{ moved \} from ['"]\.\/callee/);
    expect(sourceContent).toContain('return moved();');
    expect(sourceContent).not.toContain("return 'moved';");
  });

  it('should not make the destination import a type it already declares', async () => {
    // Arrange
    const sourcePath = join(testDir, 'src', 'utils.ts');
    const destPath = join(testDir, 'src', 'config.ts');
    await writeFile(
      sourcePath,
      `export interface Config {
  port: number;
}

const DEFAULTS: Config = { port: 3000 };

export function parseConfig(source: string): Config {
  return { ...DEFAULTS, ...JSON.parse(source) };
}
`,
      'utf-8',
    );

    // Act - DEFAULTS uses Config, which is in the destination by then
    for (const text of ['Config', 'DEFAULTS']) {
      const lines = (await readFile(sourcePath, 'utf-8')).split('\n');
      const response = await operation!.execute({
        filePath: sourcePath,
        line: lines.findIndex((line) => line.includes(text)) + 1,
        text,
        destinationPath: destPath,
      });
      expect(response.success).toBe(true);
    }

    // Assert
    expect(await readFile(destPath, 'utf-8')).toBe(`export interface Config {
  port: number;
}
export const DEFAULTS: Config = { port: 3000 };
`);
  });

  it('should place a symbol by what the move before it wrote to the destination', async () => {
    // Arrange - tsserver watches the files it does not have open, and on a busy
    // machine hears of a write only after the next move. Polling makes it late
    // every time
    await testServer!.sendRequest('configure', {
      watchOptions: { watchFile: 'FixedPollingInterval' },
    });
    const sourcePath = join(testDir, 'src', 'shapes.ts');
    const destPath = join(testDir, 'src', 'geometry.ts');
    await writeFile(
      sourcePath,
      `export const first = 1;
export const second = 2;
export const third = 3;
`,
      'utf-8',
    );

    // Act
    for (const text of ['first', 'second', 'third']) {
      const response = await operation!.execute({
        filePath: sourcePath,
        line: 1,
        text,
        destinationPath: destPath,
      });
      expect(response.success).toBe(true);
    }

    // Assert
    expect(await readFile(destPath, 'utf-8')).toBe(`export const first = 1;
export const second = 2;
export const third = 3;
`);
  });

  it('should write the moved declaration with the source indentation', async () => {
    // Arrange - two-space body, declaration flush against the left margin
    const sourcePath = join(testDir, 'src', 'indent-source.ts');
    const destPath = join(testDir, 'src', 'indent-dest.ts');
    const code = `export function moved() {
  const value = 1;
  return value;
}

export function stays() {
  return 'stays';
}`;

    await writeFile(sourcePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath: sourcePath,
      line: 1,
      text: 'moved',
      destinationPath: destPath,
    });

    // Assert
    expect(response.success).toBe(true);

    const destContent = await readFile(destPath, 'utf-8');
    expect(destContent).toMatch(/^export function moved/m);
    expect(destContent).toContain('  const value = 1;');
    expect(destContent).not.toContain('    const value = 1;');
  });

  it('should handle only the selected symbol in a multi-export file', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'multi.ts');
    const destPath = join(testDir, 'src', 'single.ts');
    const code = `export function alpha() { return 'a'; }

export function beta() { return 'b'; }

export function gamma() { return 'c'; }`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 3,
      text: 'beta',
      destinationPath: destPath,
    });

    // Assert
    expect(response.success).toBe(true);

    const sourceContent = await readFile(filePath, 'utf-8');
    expect(sourceContent).toContain('alpha');
    expect(sourceContent).toContain('gamma');
    expect(sourceContent).not.toContain('function beta');

    const targetContent = await readFile(destPath, 'utf-8');
    expect(targetContent).toContain('function beta');
  });

  describe('partial application', () => {
    /** Records every write that was attempted */
    class RecordingFileOperations extends FileOperations {
      written: string[] = [];

      async writeLines(filePath: string, lines: string[]): Promise<void> {
        this.written.push(filePath);
        return super.writeLines(filePath, lines);
      }
    }

    /**
     * Stands in for tsserver handing back positions that no longer match the
     * file on disk, which is what makes applying an edit throw part-way
     */
    class FailingEditApplicator extends EditApplicator {
      calls = 0;

      constructor(private readonly failOnCall: number) {
        super();
      }

      applyEdits(lines: string[], changes: TSTextChange[]): string[] {
        if (++this.calls === this.failOnCall) {
          throw new Error('simulated edit failure');
        }
        return super.applyEdits(lines, changes);
      }
    }

    it('should write nothing when a later file fails to apply', async () => {
      // Arrange - destination exists, so every edited file takes the branch
      // that applies edits rather than the one that creates a file
      const sourcePath = join(testDir, 'src', 'partial-source.ts');
      const destinationPath = join(testDir, 'src', 'partial-destination.ts');
      const consumerPath = join(testDir, 'src', 'partial-consumer.ts');

      await writeFile(
        sourcePath,
        `export function movable() {\n  return 1;\n}\n\nexport function stays() {\n  return 2;\n}\n`,
        'utf-8',
      );
      await writeFile(destinationPath, `export const existing = 0;\n`, 'utf-8');
      await writeFile(
        consumerPath,
        `import { movable } from './partial-source.js';\nexport const used = movable();\n`,
        'utf-8',
      );

      const moveArgs = {
        filePath: sourcePath,
        line: 1,
        text: 'movable',
        destinationPath,
      };

      const previewed = await operation!.execute({
        ...moveArgs,
        preview: true,
      });
      expect(previewed.filesChanged.length).toBeGreaterThan(1);

      const before = await Promise.all(
        previewed.filesChanged.map((change) => readFile(change.path, 'utf-8')),
      );

      const fileOps = new RecordingFileOperations();
      const failingMove = new MoveToFileOperation(
        testServer!,
        fileOps,
        new TextPositionConverter(),
        new FailingEditApplicator(2),
        new FormatConfigurator(testServer!, new IndentationDetector()),
        new TSServerGuard(testServer!),
        new ModuleSpecifierPreference(testServer!),
      );

      // Act
      const response = await failingMove.execute(moveArgs);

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
});
