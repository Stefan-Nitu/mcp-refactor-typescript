import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { TSTextChange } from '../../language-servers/typescript/tsserver-types.js';
import { MoveToFileOperation } from '../move-to-file.js';
import { EditApplicator } from '../shared/edit-applicator.js';
import { FileDiscovery } from '../shared/file-discovery.js';
import { FileOperations } from '../shared/file-operations.js';
import { FormatConfigurator } from '../shared/format-configurator.js';
import { IndentationDetector } from '../shared/indentation-detector.js';
import { ModuleSpecifierPreference } from '../shared/module-specifier-preference.js';
import {
  createFindReferencesOperation,
  createMoveToFileOperation,
} from '../shared/operation-factory.js';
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

  it('should write imports with the quotes of the strings in a source without imports', async () => {
    // Arrange - TypeScript goes by the first import, and has none to go by
    const sourcePath = join(testDir, 'src', 'labels.ts');
    const destPath = join(testDir, 'src', 'format.ts');
    await writeFile(
      sourcePath,
      `const prefix = 'item';

export function label(id: number) {
  return prefix + id;
}

export const first = label(1);
`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: sourcePath,
      line: 3,
      text: 'label',
      destinationPath: destPath,
      includeHelpers: false,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(await readFile(sourcePath, 'utf-8')).toContain(
      "import { label } from './format.js';",
    );
    expect(await readFile(destPath, 'utf-8')).toContain(
      "import { prefix } from './labels.js';",
    );
  });

  it('should write imports with the quotes of the importers when the source has no strings', async () => {
    // Arrange
    const sourcePath = join(testDir, 'src', 'types.ts');
    const importerPath = join(testDir, 'src', 'server.ts');
    await writeFile(
      sourcePath,
      'export interface Config {\n  port: number;\n}\n',
      'utf-8',
    );
    await writeFile(
      importerPath,
      "import type { Config } from './types.js';\nexport const config: Config = { port: 1 };\n",
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: sourcePath,
      line: 1,
      text: 'Config',
      destinationPath: join(testDir, 'src', 'settings.ts'),
    });

    // Assert
    expect(response.success).toBe(true);
    expect(await readFile(importerPath, 'utf-8')).toBe(
      "import type { Config } from './settings.js';\nexport const config: Config = { port: 1 };\n",
    );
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

  it('should update an importer by what the move before it wrote there', async () => {
    // Arrange - late to hear of a write, as in the test above
    await testServer!.sendRequest('configure', {
      watchOptions: { watchFile: 'FixedPollingInterval' },
    });
    const sourcePath = join(testDir, 'src', 'units.ts');
    const importerPath = join(testDir, 'src', 'report.ts');
    await writeFile(
      sourcePath,
      `export const meter = 1;
export const mile = 1609;
export const yard = 0.9;
`,
      'utf-8',
    );
    await writeFile(
      importerPath,
      `import { meter, mile, yard } from './units.js';

console.log(meter, mile, yard);
`,
      'utf-8',
    );

    // Act
    for (const text of ['meter', 'mile']) {
      const response = await operation!.execute({
        filePath: sourcePath,
        line: 1,
        text,
        destinationPath: join(testDir, 'src', `${text}.ts`),
      });
      expect(response.success).toBe(true);
    }

    // Assert
    const imports = (await readFile(importerPath, 'utf-8')).replaceAll(
      '"',
      "'",
    );
    expect(imports).toBe(`import { yard } from './units.js';
import { mile } from './mile.js';
import { meter } from './meter.js';

console.log(meter, mile, yard);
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

  it.each([
    ['an empty file', ''],
    ['a file with only a comment', '// Settings\n'],
  ])('should move code into %s', async (_, existing) => {
    // Arrange
    const sourcePath = join(testDir, 'src', 'utils.ts');
    const destPath = join(testDir, 'src', 'config.ts');
    const moved = `export function move() {
  return 'moved';
}
`;
    await writeFile(sourcePath, `${moved}\nexport const last = 1;\n`, 'utf-8');
    await writeFile(destPath, existing, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath: sourcePath,
      line: 1,
      text: 'move',
      destinationPath: destPath,
    });

    // Assert - the blank line above it comes from TypeScript
    expect(response.success).toBe(true);
    expect(await readFile(destPath, 'utf-8')).toBe(`${existing}\n${moved}`);
  });

  describe('spacing', () => {
    const move = 'export function move() {\n  return dep;\n}\n';
    const stays = 'export const stays = 1;\n';
    const imported = "import { dep } from './dep.js';\n\n";

    it.each([
      ['a helper', `const dep = 1;\n${stays}\n${move}`, 'const dep = 1;\n\n'],
      ['an import', `${imported}${move}\n${stays}`, imported],
      ['an import, last', `${imported}${stays}\n${move}`, imported],
      [
        'a comment and an import',
        `${imported}${stays}\n/** Doc */\n${move}`,
        `${imported}/** Doc */\n`,
      ],
      ['a comment', `${stays}\n/** Doc */\n${move}`, '/** Doc */\n'],
      [
        'an empty block',
        `const dep = () => {};\n${stays}\n${move}`,
        'const dep = () => {};\n\n',
      ],
      [
        'a comment of the file',
        `// Copyright\n\n${imported}${move}\n${stays}`,
        imported,
      ],
    ])(
      'should be right in a new file, for code with %s',
      async (_, source, above) => {
        // Arrange
        const sourcePath = join(testDir, 'src', 'origin.ts');
        const destinationPath = join(testDir, 'src', 'moved.ts');
        await writeFile(
          join(testDir, 'src', 'dep.ts'),
          'export const dep = 1;\n',
          'utf-8',
        );
        await writeFile(sourcePath, source, 'utf-8');

        // Act
        await operation!.execute({
          filePath: sourcePath,
          text: 'move',
          destinationPath,
        });

        // Assert
        expect(await readFile(destinationPath, 'utf-8')).toBe(
          `${above}${move}`,
        );
      },
    );
  });

  it('should take along what only the moved code uses, unless told not to', async () => {
    // Arrange
    const sourcePath = join(testDir, 'src', 'origin.ts');
    const source =
      "const LIMIT = 1;\n\nexport function move() {\n  return LIMIT;\n}\n\nexport const stays = 'a';\n";
    const moveTo = async (name: string, options: object) => {
      await writeFile(sourcePath, source, 'utf-8');
      const destinationPath = join(testDir, 'src', name);
      const { message } = await operation!.execute({
        filePath: sourcePath,
        text: 'move',
        destinationPath,
        ...options,
      });
      return { message, text: await readFile(destinationPath, 'utf-8') };
    };

    // Act
    const byDefault = await moveTo('a.ts', {});
    const without = await moveTo('b.ts', { includeHelpers: false });

    // Assert
    expect(byDefault.message).toContain('along with LIMIT');
    expect(byDefault.text).toStartWith('const LIMIT = 1;\n\nexport function');
    expect(without.message).not.toContain('along with');
    expect(without.text).toStartWith(
      "import { LIMIT } from './origin.js';\n\nexport function",
    );
  });

  describe('includeHelpers', () => {
    const sourcePath = join(testDir, 'src', 'utils.ts');
    const destPath = join(testDir, 'src', 'config.ts');

    /** Moves the function `text` out of a utils.ts with this content */
    async function moveFrom(
      source: string,
      text: string,
      options: Record<string, unknown> = {},
    ) {
      await writeFile(sourcePath, source, 'utf-8');
      const lines = source.split('\n');
      return operation!.execute({
        filePath: sourcePath,
        line: lines.findIndex((line) => line.includes(`function ${text}`)) + 1,
        text,
        destinationPath: destPath,
        includeHelpers: true,
        ...options,
      });
    }

    it('should take along what only the moved code uses', async () => {
      // Act - parseConfig uses DEFAULTS, and both use Config
      const response = await moveFrom(
        `export interface Config {
  port: number;
}

const DEFAULTS: Config = { port: 3000 };

export function parseConfig(source: string): Config {
  return { ...DEFAULTS, ...JSON.parse(source) };
}

export const slug = 1;
`,
        'parseConfig',
      );

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain(
        'along with Config and DEFAULTS, which nothing else uses',
      );
      expect(await readFile(sourcePath, 'utf-8')).toBe(
        'export const slug = 1;\n',
      );
      expect(await readFile(destPath, 'utf-8')).toBe(
        `export interface Config {
  port: number;
}

const DEFAULTS: Config = { port: 3000 };

export function parseConfig(source: string): Config {
  return { ...DEFAULTS, ...JSON.parse(source) };
}
`,
      );
    });

    it.each([
      ['a new file', ''],
      ['an existing file', 'export const host = 1;\n'],
    ])(
      'should keep the spacing between declarations that move to %s',
      async (_, existing) => {
        // Arrange - TypeScript drops most of these blank lines, and adds one
        // after the comment behind LIMIT
        const moved = `export interface Config {
  port: number;
}

const DEFAULTS: Config = { port: 3000 };


// Both are for slow networks
const LIMIT = 30; // in seconds
const RETRIES = 2;

/** Fails on invalid JSON */
export function parseConfig(source: string): Config;
export function parseConfig(source: null): undefined;
export function parseConfig(source: string | null) {
  if (source === null) return undefined;
  return { ...DEFAULTS, timeout: LIMIT * RETRIES, ...JSON.parse(source) };
}
`;
        if (existing) await writeFile(destPath, existing, 'utf-8');

        // Act
        const response = await moveFrom(
          `${moved}\nexport const last = 1;\n`,
          'parseConfig',
        );

        // Assert
        expect(response.success).toBe(true);
        expect(await readFile(destPath, 'utf-8')).toBe(existing + moved);
      },
    );

    it('should leave the code between the helpers where it is', async () => {
      // Arrange
      const source = `/** Read at startup */
export interface Config {
  port: number;
}

export function slugify(title: string) {
  return title + separator;
}

const DEFAULTS: Config = { port: 3000 }; // see the docs

const separator = '-';

export function parseConfig(source: string): Config {
  return { ...DEFAULTS, ...JSON.parse(source) };
}

export const last = 1;
`;

      // Act
      const response = await moveFrom(source, 'parseConfig');

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(sourcePath, 'utf-8')).toBe(
        `export function slugify(title: string) {
  return title + separator;
}

const separator = '-';

export const last = 1;
`,
      );
      const moved = await readFile(destPath, 'utf-8');
      expect(moved).toStartWith('/** Read at startup */\nexport interface');
      expect(moved).toContain('{ port: 3000 }; // see the docs');
      expect(moved).toContain('export function parseConfig');
      expect(moved).not.toContain('separator');

      // Each edit in the reply is about text that is at that line of the file
      const { edits } = response.filesChanged.find(
        (change) => change.path === sourcePath,
      )!;
      for (const { line, column, old } of edits) {
        const from = source
          .split('\n')
          .slice(line - 1)
          .join('\n');
        expect(from.slice(column! - 1)).toStartWith(old);
      }
    });

    it('should leave a helper that the rest of the file uses', async () => {
      // Act - title uses join and indent; slug uses join, and join separator
      const response = await moveFrom(
        `const separator = '-';

const indent = '  ';

function join(parts: string[]) {
  return parts.join(separator);
}

export function title(text: string) {
  return join([indent, text]);
}

export const slug = join(['a', 'b']);
`,
        'title',
      );

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('along with indent, which');
      expect(await readFile(sourcePath, 'utf-8')).toBe(
        `const separator = '-';

export function join(parts: string[]) {
  return parts.join(separator);
}

export const slug = join(['a', 'b']);
`,
      );
      const moved = await readFile(destPath, 'utf-8');
      expect(moved).toContain("import { join } from './utils.js';");
      expect(moved).toContain("const indent = '  ';");
    });

    it('should leave comments that a blank line separates from a helper', async () => {
      // Act
      const response = await moveFrom(
        `/* Copyright Acme */

// ---- Types ----

/** Read at startup */
interface Config {
  port: number;
}

// ---- Parsing ----

/** Fails on invalid JSON */
export function parseConfig(source: string): Config {
  return JSON.parse(source);
}
`,
        'parseConfig',
      );

      // Assert
      expect(response.success).toBe(true);
      expect((await readFile(sourcePath, 'utf-8')).trimEnd()).toBe(
        `/* Copyright Acme */

// ---- Types ----

// ---- Parsing ----`,
      );
      const moved = await readFile(destPath, 'utf-8');
      expect(moved).toStartWith('/** Read at startup */\ninterface Config');
      expect(moved).toContain('/** Fails on invalid JSON */\nexport function');
      expect(moved).not.toContain('----');
    });

    it('should name a new file after the symbol, not after a helper', async () => {
      // Act
      const response = await moveFrom(
        `interface Config {
  port: number;
}

export function parseConfig(source: string): Config {
  return JSON.parse(source);
}
`,
        'parseConfig',
        { destinationPath: undefined },
      );

      // Assert
      expect(response.success).toBe(true);
      expect(response.filesChanged.map((change) => change.file)).toContain(
        'parseConfig.ts',
      );
    });

    it('should move a type that shares the name of the symbol with it', async () => {
      // Arrange
      const importerPath = join(testDir, 'src', 'logger.ts');
      await writeFile(
        importerPath,
        "import { Level } from './utils.js';\nexport const level: Level = Level.info;\n",
        'utf-8',
      );

      // Act
      const response = await moveFrom(
        `// function Level
export const Level = { info: 'info', error: 'error' } as const;

export type Level = (typeof Level)[keyof typeof Level];

export const last = 1;
`,
        'Level',
        { line: 2 },
      );

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).not.toContain('along with');
      expect(await readFile(sourcePath, 'utf-8')).toBe(
        'export const last = 1;\n',
      );
      const moved = await readFile(destPath, 'utf-8');
      expect(moved).toContain('export const Level =');
      expect(moved).toContain('export type Level =');
    });

    it('should take along helpers that use each other', async () => {
      // Act
      const response = await moveFrom(
        `function isEven(n: number): boolean {
  return n === 0 || isOdd(n - 1);
}

function isOdd(n: number): boolean {
  return n !== 0 && isEven(n - 1);
}

export function parity(n: number) {
  return isEven(n) ? 'even' : 'odd';
}

export const last = 1;
`,
        'parity',
      );

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('along with isEven and isOdd, which');
      expect(await readFile(sourcePath, 'utf-8')).toBe(
        'export const last = 1;\n',
      );
    });
  });

  describe('uses that TypeScript overlooks', () => {
    /** Both files after the function `move`, or `text`, left the first */
    async function afterMoving(
      source: string,
      text = 'move',
      extension = 'ts',
    ) {
      const sourcePath = join(testDir, 'src', `utils.${extension}`);
      const destinationPath = join(testDir, 'src', `config.${extension}`);
      await writeFile(
        join(testDir, 'src', 'port.ts'),
        'export const port = 1;\n',
        'utf-8',
      );
      await writeFile(sourcePath, source, 'utf-8');

      const response = await operation!.execute({
        filePath: sourcePath,
        line: source.split('\n').findIndex((line) => line.includes(text)) + 1,
        text,
        destinationPath,
      });
      expect(response.success).toBe(true);

      return {
        source: await readFile(sourcePath, 'utf-8'),
        destination: await readFile(destinationPath, 'utf-8'),
      };
    }

    it('should import the symbol back when the rest uses it only as { move }', async () => {
      const { source, destination } = await afterMoving(`function move() {
  return 'moved';
}

export const api = { move };
`);

      expect(source).toBe(`import { move } from './config.js';

export const api = { move };
`);
      expect(destination).toBe(`export function move() {
  return 'moved';
}
`);
    });

    it('should import what the moved code uses only as { limit, port }', async () => {
      const { source, destination } =
        await afterMoving(`import { port } from './port.js';

const limit = 1;

export function move() {
  return { limit, port };
}

export const last = limit;
`);

      expect(source.trimStart()).toBe(`export const limit = 1;

export const last = limit;
`);
      expect(destination).toContain("import { limit } from './utils.js';");
      expect(destination).toContain("import { port } from './port.js';");
      expect(destination).toEndWith(`export function move() {
  return { limit, port };
}
`);
    });

    it('should keep an import that the rest uses only as { port }', async () => {
      const { source } = await afterMoving(`import { port } from './port.js';

export function move() {
  return port;
}

export const api = { port };
`);

      expect(source).toBe(`import { port } from './port.js';

export const api = { port };
`);
    });

    it('should not take a local variable for a constant of the file', async () => {
      const { source, destination } = await afterMoving(`const port = 'a';

export function move() {
  const port = 'b';
  return { port };
}

export const last = port;
`);

      expect(source).toBe(`const port = 'a';

export const last = port;
`);
      expect(destination).not.toContain('import');
    });

    it('should import what the moved code uses from a destructuring that stays', async () => {
      const { source, destination } =
        await afterMoving(`const { x: { a = 1 }, y: [b, ...others] } = { x: { a: 1 }, y: [2, 3] };

export function move() {
  return [a, others, 'moved'];
}

export const last = [a, b, others];
`);

      expect(
        source,
      ).toBe(`export const { x: { a = 1 }, y: [b, ...others] } = { x: { a: 1 }, y: [2, 3] };

export const last = [a, b, others];
`);
      expect(destination).toContain("import { a, others } from './utils.js';");
    });

    it.each([
      ['large', 'const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n'],
      ['small', ''],
    ])(
      'should not add semicolons to a %s file without any',
      async (_, statements) => {
        await writeFile(
          join(testDir, 'src', 'config.ts'),
          'export function host() {}\n',
          'utf-8',
        );

        const { destination } =
          await afterMoving(`import { port } from './port.js'

export function move() {
  return { port }
}

${statements}export const last = 1
`);

        expect(destination).toEndWith(`
export function host() {}
export function move() {
  return { port }
}
`);
      },
    );

    it('should keep exporting a symbol that the file has in an export list', async () => {
      const { source, destination } = await afterMoving(`function move() {
  return 'moved';
}

const last = 1;

export { last, move };
`);

      expect(source).toBe(`import { move } from './config.js';

const last = 1;

export { last, move };
`);
      expect(destination).toBe(`export function move() {
  return 'moved';
}
`);
    });

    it.each(['module.exports = { last, move };', 'exports.move = move;'])(
      'should export the symbol from its new CommonJS file: %s',
      async (exported) => {
        const { source, destination } = await afterMoving(
          `function move() {
  return 'moved';
}

const last = 1;

${exported}
`,
          'move',
          'js',
        );

        expect(source).toMatch(
          /^const \{ move \} = require\('\.\/config(\.js)?'\);/,
        );
        expect(source).toEndWith(`const last = 1;\n\n${exported}\n`);
        expect(destination).toBe(`function move() {
  return 'moved';
}
exports.move = move;
`);
      },
    );

    it('should keep exporting a type that the file has in an export list', async () => {
      const { source, destination } = await afterMoving(
        `interface Config {
  name: 'config';
}

const last = 1;

export { type Config, last };
`,
        'Config',
      );

      expect(source).toMatch(
        /^import (type )?\{ Config \} from '.\/config.js';/,
      );
      expect(source).toContain('export { type Config, last };');
      expect(destination).toStartWith('export interface Config {');
    });
  });

  describe('files in another project', () => {
    /** Writes files given by their path in the workspace, removed after the test */
    async function writeFiles(files: Record<string, string>): Promise<void> {
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(testDir, path)), { recursive: true });
        await writeFile(join(testDir, path), content, 'utf-8');
      }
    }

    const read = (path: string) => readFile(join(testDir, path), 'utf-8');

    const move = (text: string, destination: string) =>
      operation!.execute({
        filePath: join(testDir, 'src', 'utils.ts'),
        line: 3,
        text,
        destinationPath: join(testDir, destination),
      });

    const utils = `import { port } from './port.js';

export function parseConfig() {
  return port;
}
`;

    beforeEach(() => writeFiles({ 'src/port.ts': 'export const port = 1;\n' }));

    afterEach(async () => {
      for (const folder of ['tests', 'scripts', 'packages']) {
        await rm(join(testDir, folder), { recursive: true, force: true });
      }
    });

    it('should update the tests and scripts that tsconfig.json leaves out', async () => {
      // Arrange
      await writeFiles({
        'src/utils.ts': utils,
        'src/index.ts':
          "import { parseConfig } from './utils.js';\nparseConfig();\n",
        'tests/startup.test.ts':
          "import { parseConfig } from '../src/utils.js';\nparseConfig();\n",
        'scripts/backfill.ts':
          "import { parseConfig } from '../src/utils.js';\nparseConfig();\n",
      });

      // Act
      const response = await move('parseConfig', 'src/config.ts');

      // Assert
      expect(response.success).toBe(true);
      expect(await read('src/index.ts')).toBe(
        "import { parseConfig } from './config.js';\nparseConfig();\n",
      );
      for (const path of ['tests/startup.test.ts', 'scripts/backfill.ts']) {
        expect(await read(path)).toBe(
          "import { parseConfig } from '../src/config.js';\nparseConfig();\n",
        );
        expect(response.filesChanged.map((change) => change.path)).toContain(
          join(testDir, path),
        );
      }
    });

    it('should update them when the destination already exists', async () => {
      // Arrange - the test's own project does not hold the destination
      await writeFiles({
        'src/utils.ts': utils,
        'src/config.ts': 'export const host = 1;\n',
        'tests/startup.test.ts':
          "import { parseConfig } from '../src/utils.js';\nparseConfig();\n",
      });

      // Act
      const response = await move('parseConfig', 'src/config.ts');

      // Assert
      expect(response.success).toBe(true);
      expect(await read('tests/startup.test.ts')).toBe(
        "import { parseConfig } from '../src/config.js';\nparseConfig();\n",
      );
      expect(
        await read('src/config.ts'),
      ).toBe(`import { port } from './port.js';

export const host = 1;
export function parseConfig() {
  return port;
}
`);
    });

    it('should update the other tests when the symbol moves out of a test helper', async () => {
      // Arrange
      await writeFiles({
        'tests/helpers.ts': 'export function signIn() {}\n',
        'tests/login.test.ts':
          "import { signIn } from './helpers.js';\nsignIn();\n",
        'tests/logout.test.ts':
          "import { signIn } from './helpers.js';\nsignIn();\n",
      });

      // Act
      const response = await operation!.execute({
        filePath: join(testDir, 'tests/helpers.ts'),
        line: 1,
        text: 'signIn',
        destinationPath: join(testDir, 'tests/session.ts'),
      });

      // Assert
      expect(response.success).toBe(true);
      for (const path of ['tests/login.test.ts', 'tests/logout.test.ts']) {
        expect(await read(path)).toBe(
          "import { signIn } from './session.js';\nsignIn();\n",
        );
      }
    });

    it('should move the symbol when a test imports it by a path tsserver cannot resolve', async () => {
      // Arrange
      const test = "import { parseConfig } from '@/utils';\nparseConfig();\n";
      await writeFiles({
        'src/utils.ts': utils,
        'tests/startup.test.ts': test,
      });

      // Act
      const response = await move('parseConfig', 'src/config.ts');

      // Assert
      expect(response.success).toBe(true);
      expect(await read('src/config.ts')).toContain('function parseConfig');
      expect(await read('tests/startup.test.ts')).toBe(test);
    });

    it('should warn that files may be missing when the search for them timed out', async () => {
      // Arrange
      class SlowDiscovery extends FileDiscovery {
        async discoverRelatedFiles(filePath: string | string[]) {
          const status = await super.discoverRelatedFiles(filePath);
          return { ...status, didScanTimeout: true };
        }
      }
      await writeFiles({ 'src/utils.ts': utils });
      operation = new MoveToFileOperation(
        testServer!,
        new FileOperations(),
        new TextPositionConverter(),
        new EditApplicator(),
        new FormatConfigurator(testServer!, new IndentationDetector()),
        new TSServerGuard(testServer!),
        new ModuleSpecifierPreference(testServer!),
        new SlowDiscovery(testServer!),
      );

      // Act
      const response = await move('parseConfig', 'src/config.ts');

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).toContain('Imports might be incomplete');
    });

    it('should leave a helper that only a test outside tsconfig.json uses too', async () => {
      // Arrange
      await writeFiles({
        'src/utils.ts': `export const DEFAULTS = { port: 1 };

export function parseConfig() {
  return DEFAULTS;
}
`,
        'tests/startup.test.ts':
          "import { DEFAULTS, parseConfig } from '../src/utils.js';\nparseConfig() === DEFAULTS;\n",
      });

      // Act
      const response = await operation!.execute({
        filePath: join(testDir, 'src/utils.ts'),
        line: 3,
        text: 'parseConfig',
        destinationPath: join(testDir, 'src/config.ts'),
        includeHelpers: true,
      });

      // Assert
      expect(response.success).toBe(true);
      expect(response.message).not.toContain('along with');
      expect(await read('src/utils.ts')).toBe(
        'export const DEFAULTS = { port: 1 };\n\n',
      );
      expect(await read('tests/startup.test.ts')).toBe(
        "import { DEFAULTS } from '../src/utils.js';\nimport { parseConfig } from '../src/config.js';\nparseConfig() === DEFAULTS;\n",
      );
    });

    // skills/refactoring-typescript/SKILL.md tells agents to reach other packages this way
    it('should update another package after find_references on its import', async () => {
      // Arrange
      const usages = ['page.ts', '../test/page.test.ts'].map((name) =>
        join('packages/web/src', name),
      );
      await writeFiles({
        'packages/core/src/store.ts': 'export function load() {}\n',
        ...Object.fromEntries(
          usages.map((path) => [
            path,
            "import { load } from '../../core/src/store.js';\nload();\n",
          ]),
        ),
      });
      for (const name of ['core', 'web']) {
        await copyFile(
          join(testDir, 'tsconfig.json'),
          join(testDir, 'packages', name, 'tsconfig.json'),
        );
      }
      await createFindReferencesOperation(testServer!).execute({
        filePath: join(testDir, usages[0]),
        line: 1,
        text: 'load',
      });

      // Act
      const response = await operation!.execute({
        filePath: join(testDir, 'packages/core/src/store.ts'),
        line: 1,
        text: 'load',
        destinationPath: join(testDir, 'packages/core/src/loader.ts'),
      });

      // Assert
      expect(response.success).toBe(true);
      for (const path of usages) {
        expect(await read(path)).toMatch(
          /^import \{ load \} from ['"]\.\.\/\.\.\/core\/src\/loader\.js['"];\nload\(\);\n$/,
        );
      }
    });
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

      // The operation applies the edits of the source once to see what moved,
      // then those of each file, so this fails on the second file
      const fileOps = new RecordingFileOperations();
      const failingMove = new MoveToFileOperation(
        testServer!,
        fileOps,
        new TextPositionConverter(),
        new FailingEditApplicator(3),
        new FormatConfigurator(testServer!, new IndentationDetector()),
        new TSServerGuard(testServer!),
        new ModuleSpecifierPreference(testServer!),
        new FileDiscovery(testServer!),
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
