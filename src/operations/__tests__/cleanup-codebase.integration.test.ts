import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { existsSync, realpathSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { CleanupCodebaseOperation } from '../cleanup-codebase.js';
import {
  createCleanupCodebaseOperation,
  createTypeCheck,
} from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

describe('cleanupCodebase', () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let testDir: string;

  beforeAll(() => {
    testDir = createTestDir();
    return setupTestWorkspace(testDir);
  });

  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should cleanup multiple TypeScript files', async () => {
    // Arrange
    const file1Path = join(testDir, 'src', 'file1.ts');
    const file2Path = join(testDir, 'src', 'file2.ts');

    // Use unsorted imports that can be organized
    await writeFile(
      file1Path,
      `import { c, a, b } from './utils.js';

const x = a + b + c;
console.error(x);`,
      'utf-8',
    );

    await writeFile(
      file2Path,
      `import { b, a, c } from './utils.js';

const result = a + b + c;
console.error(result);`,
      'utf-8',
    );

    await writeFile(
      join(testDir, 'src', 'utils.ts'),
      `export const a = 1;
export const b = 2;
export const c = 3;`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: join(testDir, 'src'),
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Cleanup completed');
    expect(response.message).toContain('Processed');

    // Verify file1 imports were organized (alphabetically sorted)
    const file1Content = await readFile(file1Path, 'utf-8');
    // Should be sorted: a, b, c instead of c, a, b
    const file1FirstLine = file1Content.split('\n')[0];
    expect(file1FirstLine).toContain('{ a, b, c }');

    // Verify file2 imports were organized
    const file2Content = await readFile(file2Path, 'utf-8');
    const file2FirstLine = file2Content.split('\n')[0];
    expect(file2FirstLine).toContain('{ a, b, c }');
  });

  it('should support preview mode', async () => {
    // Arrange
    const file1Path = join(testDir, 'src', 'file1.ts');
    const originalContent = `import { c, a, b } from './utils.js';

const x = a + b + c;
console.error(x);`;

    await writeFile(file1Path, originalContent, 'utf-8');
    await writeFile(
      join(testDir, 'src', 'utils.ts'),
      `export const a = 1;
export const b = 2;
export const c = 3;`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: join(testDir, 'src'),
      preview: true,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Preview:');
    expect(response.message).toContain('cleanup');
    expect(response.preview).toBeDefined();
    expect(response.preview?.filesAffected).toBeGreaterThan(0);
    expect(response.preview?.command).toContain('preview: false');

    // Verify file was NOT modified
    const fileContent = await readFile(file1Path, 'utf-8');
    expect(fileContent).toBe(originalContent);
  });

  it('should return error when directory is empty', async () => {
    // Arrange
    const emptyDir = join(testDir, 'empty');
    await mkdir(emptyDir, { recursive: true });

    // Act
    const response = await operation!.execute({
      directory: emptyDir,
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('No TypeScript files found');
  });

  it('should remove unused exports', async () => {
    // Arrange
    const mainPath = join(testDir, 'src', 'main.ts');
    const utilsPath = join(testDir, 'src', 'utils.ts');

    await writeFile(
      mainPath,
      `import { usedFunc } from './utils.js';
console.log(usedFunc());`,
      'utf-8',
    );

    await writeFile(
      utilsPath,
      `export function usedFunc() {
  return 42;
}

export function unusedFunc() {
  return 100;
}`,
      'utf-8',
    );

    await writeFile(
      join(testDir, 'package.json'),
      JSON.stringify({
        name: 'test',
        type: 'module',
      }),
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: testDir,
      entrypoints: ['main\\.ts$'],
      deleteUnusedFiles: true,
    });

    // Assert
    expect(response.success).toBe(true);

    // Verify unusedFunc was removed
    const utilsContent = await readFile(utilsPath, 'utf-8');
    expect(utilsContent).toContain('usedFunc');
    expect(utilsContent).not.toContain('unusedFunc');
  });

  it('should skip node_modules directory', async () => {
    // Arrange
    const srcDir = join(testDir, 'src');
    const nodeModulesDir = join(srcDir, 'node_modules');
    await mkdir(nodeModulesDir, { recursive: true });

    await writeFile(
      join(srcDir, 'file.ts'),
      `const x = 1;
console.error(x);`,
      'utf-8',
    );

    await writeFile(
      join(nodeModulesDir, 'library.ts'),
      `const y = 2;
console.error(y);`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: srcDir,
    });

    // Assert
    expect(response.success).toBe(true);
    // Should only process 1 file (not the one in node_modules)
    expect(response.message).toContain('Processed 1 TypeScript file');
  });

  it('should only report files that actually changed', async () => {
    // Arrange
    const file1Path = join(testDir, 'src', 'clean-file.ts');
    const file2Path = join(testDir, 'src', 'needs-cleanup.ts');

    // File with already-organized imports (no changes needed)
    await writeFile(
      file1Path,
      `import { a, b, c } from './utils.js';

const x = a + b + c;
console.error(x);`,
      'utf-8',
    );

    // File with unsorted imports (needs organizing)
    await writeFile(
      file2Path,
      `import { c, b, a } from './utils.js';

const y = a + b + c;
console.error(y);`,
      'utf-8',
    );

    await writeFile(
      join(testDir, 'src', 'utils.ts'),
      `export const a = 1;
export const b = 2;
export const c = 3;`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: join(testDir, 'src'),
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(Array.isArray(response.filesChanged)).toBe(true);

    // filesChanged should be array of objects with path and edits
    expect(response.filesChanged.length).toBe(1);

    const changedFile = response.filesChanged[0];
    expect(changedFile).toHaveProperty('path');
    expect(changedFile).toHaveProperty('edits');
    expect(changedFile.path).toBe(file2Path);
    expect(Array.isArray(changedFile.edits)).toBe(true);
    expect(changedFile.edits.length).toBeGreaterThan(0);

    // file1 should NOT be in filesChanged (was already clean)
    expect(response.filesChanged.every((f) => f.path !== file1Path)).toBe(true);
  });

  it('should work with relative directory path', async () => {
    // Arrange
    const srcDir = join(testDir, 'src');
    const file1Path = join(srcDir, 'rel-file1.ts');

    await writeFile(
      file1Path,
      `import { c, a, b } from './utils.js';

const x = a + b + c;
console.error(x);`,
      'utf-8',
    );

    await writeFile(
      join(srcDir, 'utils.ts'),
      `export const a = 1;
export const b = 2;
export const c = 3;`,
      'utf-8',
    );

    const relativeSrcDir = srcDir.replace(`${process.cwd()}/`, '');

    // Act
    const response = await operation!.execute({
      directory: relativeSrcDir,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Cleanup completed');

    const file1Content = await readFile(file1Path, 'utf-8');
    const file1FirstLine = file1Content.split('\n')[0];
    expect(file1FirstLine).toContain('{ a, b, c }');
  });

  it('should work with absolute directory path', async () => {
    // Arrange
    const srcDir = join(testDir, 'src');
    const file1Path = join(srcDir, 'abs-file1.ts');

    await writeFile(
      file1Path,
      `import { c, a, b } from './utils.js';

const x = a + b + c;
console.error(x);`,
      'utf-8',
    );

    await writeFile(
      join(srcDir, 'utils.ts'),
      `export const a = 1;
export const b = 2;
export const c = 3;`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: srcDir,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Cleanup completed');

    const file1Content = await readFile(file1Path, 'utf-8');
    const file1FirstLine = file1Content.split('\n')[0];
    expect(file1FirstLine).toContain('{ a, b, c }');
  });

  it('should return summary for large codebases (>20 files)', async () => {
    // Arrange
    const largeDir = join(testDir, 'large');
    await mkdir(largeDir, { recursive: true });

    // Create 25 files with unsorted imports
    for (let i = 1; i <= 25; i++) {
      const filePath = join(largeDir, `file${i}.ts`);
      await writeFile(
        filePath,
        `import { z, b, a } from './utils.js';

const value${i} = a + b;
console.error(value${i}, z);`,
        'utf-8',
      );
    }

    await writeFile(
      join(largeDir, 'utils.ts'),
      `export const a = 1;
export const b = 2;
export const z = 3;`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: largeDir,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Cleanup completed');
    expect(response.message).toContain('summary'); // Should mention it's a summary

    // Should return simplified edits for large operations
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged.length).toBeLessThanOrEqual(20);

    // Verify files were actually modified
    const file1Content = await readFile(join(largeDir, 'file1.ts'), 'utf-8');
    expect(file1Content).toContain('{ a, b, z }'); // Should be sorted
  });

  it('should not execute shell commands smuggled in an entrypoint pattern', async () => {
    // Arrange - src gets a tsconfig.json of its own, as tsr only runs from a
    // directory that has one and the pattern must reach tsr to prove anything
    const markerPath = join(testDir, 'injected.txt');
    await writeFile(join(testDir, 'src', 'tsconfig.json'), '{}', 'utf-8');
    await writeFile(
      join(testDir, 'src', 'main.ts'),
      `export const main = 1;\n`,
      'utf-8',
    );

    // Act - a lone quote closes the quoting around an interpolated pattern,
    // leaving whatever follows it to the shell as its own command
    await operation!.execute({
      directory: join(testDir, 'src'),
      deleteUnusedFiles: true,
      entrypoints: [`main\\.ts$'; touch '${markerPath}'; echo '`],
    });

    // Assert
    expect(existsSync(markerPath)).toBe(false);
  });
});

/**
 * tsr reads its compiler options from the tsconfig.json in the directory it
 * runs in, and cleanup ran it in `directory`. Pointed at a subfolder such as
 * src, it fell back to default compiler options without a word, lost the
 * project's `paths` alias, and deleted a file that is imported through it.
 */
describe('cleanupCodebase deleteUnusedFiles without a tsconfig.json in directory', () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let projectRoot: string;
  let srcDir: string;

  const utilSource = `export const used = 1;\nexport const unused = 2;\n`;

  beforeAll(() => {
    projectRoot = createTestDir();
    srcDir = join(projectRoot, 'src');
    return setupTestWorkspace(projectRoot, {
      strict: true,
      paths: { '@/*': ['./src/*'] },
    });
  });

  afterAll(() => cleanupTestWorkspace(projectRoot));

  beforeEach(async () => {
    testServer = await setupTestCase(projectRoot, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  /** util.ts is reachable only through the alias, orphan.ts not at all */
  async function writeAliasedSources(): Promise<void> {
    await writeFile(
      join(srcDir, 'main.ts'),
      `import { used } from '@/util.js';\nconsole.error(used);\n`,
      'utf-8',
    );
    await writeFile(join(srcDir, 'util.ts'), utilSource, 'utf-8');
    await writeFile(
      join(srcDir, 'orphan.ts'),
      `export const nobodyImportsMe = 3;\n`,
      'utf-8',
    );
  }

  it('should refuse a preview from a subfolder and name the project root', async () => {
    // Arrange
    await writeAliasedSources();

    // Act
    const response = await operation!.execute({
      directory: srcDir,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('project root');
    expect(response.message.match(/Nearest: (.+)$/m)?.[1]).toBe(projectRoot);
  });

  it('should delete nothing when run from a subfolder', async () => {
    // Arrange
    await writeAliasedSources();

    // Act
    const response = await operation!.execute({
      directory: srcDir,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    });

    // Assert
    expect(existsSync(join(srcDir, 'util.ts'))).toBe(true);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(true);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
    expect(response.success).toBe(false);
  });

  it('should say none was found when no directory above has a tsconfig.json', async () => {
    // Arrange - the system temp directory sits outside any TypeScript project
    const looseDir = await mkdtemp(join(tmpdir(), 'cleanup-no-tsconfig-'));
    await writeFile(
      join(looseDir, 'main.ts'),
      `export const main = 1;\n`,
      'utf-8',
    );

    try {
      // Act
      const response = await operation!.execute({
        directory: looseDir,
        deleteUnusedFiles: true,
        entrypoints: ['main\\.ts$'],
        preview: true,
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain('No tsconfig.json found above');
    } finally {
      await rm(looseDir, { recursive: true, force: true });
    }
  });
});

/**
 * tsr exits 1 when it rejects its arguments, and in check mode also when it
 * finds code to remove. Cleanup took every exit 1 for the second, so
 * entrypoints that match no file previewed as changes to make, and a real run
 * reported removing unused code it never looked at. Cleanup now turns such
 * entrypoints away itself, before tsr runs.
 */
describe('cleanupCodebase entrypoints that match no file tsconfig.json includes', () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let projectRoot: string;
  let mainPath: string;

  const mainSource = `import { b, a } from './util.js';\nimport { seeded } from '../scripts/seed.js';\nconsole.error(a, b, seeded);\n`;

  beforeAll(() => {
    projectRoot = createTestDir();
    mainPath = join(projectRoot, 'src', 'main.ts');
    return setupTestWorkspace(projectRoot);
  });

  afterAll(() => cleanupTestWorkspace(projectRoot));

  beforeEach(async () => {
    testServer = await setupTestCase(projectRoot, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  /**
   * main.ts imports out of order, so an organize sweep would rewrite it.
   * scripts/seed.ts lies outside tsconfig.json's include; main.ts imports it,
   * which puts it in the program but not among the files tsr takes
   * entrypoints from.
   */
  async function writeSources(): Promise<void> {
    await writeFile(mainPath, mainSource, 'utf-8');
    await mkdir(join(projectRoot, 'scripts'), { recursive: true });
    await writeFile(
      join(projectRoot, 'scripts', 'seed.ts'),
      `export const seeded = true;\n`,
      'utf-8',
    );
    await writeFile(
      join(projectRoot, 'src', 'util.ts'),
      `export const a = 1;\nexport const b = 2;\nexport const unused = 3;\n`,
      'utf-8',
    );
  }

  it('should fail a preview and say what entrypoints are matched against', async () => {
    // Arrange
    await writeSources();

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['scripts/seed\\.ts$'],
      preview: true,
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('match no source file');
    expect(response.message).toContain(
      "regular expressions matched against each file's absolute path",
    );
  });

  it('should fail a real run without changing any file', async () => {
    // Arrange
    await writeSources();

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['scripts/seed\\.ts$'],
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('match no source file');
    expect(await readFile(mainPath, 'utf-8')).toBe(mainSource);
  });
});

/**
 * The organize sweep skipped only node_modules and dot-directories, so run
 * from a project root it also rewrote the imports of the build output in
 * dist.
 */
describe('cleanupCodebase build output', () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let projectRoot: string;

  beforeAll(() => {
    projectRoot = createTestDir();
    return setupTestWorkspace(projectRoot);
  });

  afterAll(() => cleanupTestWorkspace(projectRoot));

  beforeEach(async () => {
    testServer = await setupTestCase(projectRoot, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should leave dist untouched while organizing src', async () => {
    // Arrange
    const distDir = join(projectRoot, 'dist');
    const declarationPath = join(distDir, 'main.d.ts');
    const declarationSource = `import { b, a } from './util.js';\nexport declare const pair: [typeof a, typeof b];\n`;
    const mainPath = join(projectRoot, 'src', 'main.ts');

    await mkdir(distDir, { recursive: true });
    await writeFile(
      join(distDir, 'util.d.ts'),
      `export declare const a: number;\nexport declare const b: number;\n`,
      'utf-8',
    );
    await writeFile(declarationPath, declarationSource, 'utf-8');
    await writeFile(
      join(projectRoot, 'src', 'util.ts'),
      `export const a = 1;\nexport const b = 2;\n`,
      'utf-8',
    );
    await writeFile(
      mainPath,
      `import { b, a } from './util.js';\nexport const pair = [a, b];\n`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({ directory: projectRoot });

    // Assert
    expect(response.success).toBe(true);
    expect(await readFile(declarationPath, 'utf-8')).toBe(declarationSource);
    expect(await readFile(mainPath, 'utf-8')).toContain(
      `import { a, b } from './util.js';`,
    );
  });
});

/**
 * Entrypoints went to tsr unchecked. One starting with `-` was read as a tsr
 * option, so `--write=…` turned a preview into a write. One matching none of
 * the files tsr loads - including a file tsconfig.json leaves out, or a path
 * through a symlink, where tsr names files by their real path - left tsr only
 * the project's .d.ts files, which it always counts as entrypoints, and a
 * real run deleted everything they do not import. One that was not a regular
 * expression crashed tsr, and cleanup reported success.
 */
describe('cleanupCodebase unchecked entrypoints', () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let projectRoot: string;
  let srcDir: string;

  const utilSource = `export const used = 1;\nexport const unused = 2;\n`;

  beforeAll(() => {
    projectRoot = createTestDir();
    srcDir = join(projectRoot, 'src');
    return setupTestWorkspace(projectRoot);
  });

  afterAll(() => cleanupTestWorkspace(projectRoot));

  beforeEach(async () => {
    testServer = await setupTestCase(projectRoot, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(async () => {
    await cleanupTestCase(testServer);
    // Only src/ is emptied before each test
    for (const path of ['tests', 'scripts', 'package.json']) {
      await rm(join(projectRoot, path), { recursive: true, force: true });
    }
  });

  /** Traced from main.ts, orphan.ts and the export `unused` are removable */
  async function writeSources(dir = srcDir): Promise<void> {
    await writeFile(
      join(dir, 'main.ts'),
      `import { used } from './util.js';\nconsole.error(used);\n`,
      'utf-8',
    );
    await writeFile(join(dir, 'util.ts'), utilSource, 'utf-8');
    await writeFile(
      join(dir, 'orphan.ts'),
      `export const nobodyImportsMe = 3;\n`,
      'utf-8',
    );
  }

  it('should not let an entrypoint turn a preview into a write', async () => {
    // Arrange - the second pattern matches main.ts, which gets the list past
    // the check that entrypoints match a source file
    await writeSources();

    // Act
    await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['--write=main\\.ts$', 'main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(true);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
  });

  it('should refuse entrypoints that match no source file, deleting nothing', async () => {
    // Arrange - tsr counts env.d.ts as an entrypoint whatever the patterns say
    await writeSources();
    await writeFile(
      join(srcDir, 'env.d.ts'),
      `declare const buildTime: string;\n`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/index\\.ts$'],
    });

    // Assert
    expect(existsSync(join(srcDir, 'main.ts'))).toBe(true);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(true);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
    expect(response.success).toBe(false);
    expect(response.message).toContain('match no source file');
  });

  it('should name an entrypoint that is not a regular expression', async () => {
    // Arrange
    await writeSources();

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$', 'src/**/*.ts'],
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('"src/**/*.ts" is not');
  });

  it('should refuse entrypoints that match only a file tsconfig.json leaves out, deleting nothing', async () => {
    // Arrange - scripts/seed.ts is a source file in the directory but not in
    // the project, and tsr counts env.d.ts as an entrypoint regardless
    await writeSources();
    await writeFile(
      join(srcDir, 'env.d.ts'),
      `declare const buildTime: string;\n`,
      'utf-8',
    );
    await mkdir(join(projectRoot, 'scripts'), { recursive: true });
    await writeFile(
      join(projectRoot, 'scripts', 'seed.ts'),
      `console.error('seeded');\n`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['scripts/seed\\.ts$'],
    });

    // Assert
    expect(existsSync(join(srcDir, 'main.ts'))).toBe(true);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(true);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
    expect(response.success).toBe(false);
  });

  it('should refuse entrypoints that match only a file imported from outside the include, deleting nothing', async () => {
    // Arrange - the import puts scripts/seed.ts in the program, but tsr takes
    // entrypoints only from the files tsconfig.json includes
    await writeSources();
    const mainSource = `import { used } from './util.js';\nimport { seeded } from '../scripts/seed.js';\nconsole.error(used, seeded);\n`;
    await writeFile(join(srcDir, 'main.ts'), mainSource, 'utf-8');
    await writeFile(
      join(srcDir, 'env.d.ts'),
      `declare const buildTime: string;\n`,
      'utf-8',
    );
    await mkdir(join(projectRoot, 'scripts'), { recursive: true });
    await writeFile(
      join(projectRoot, 'scripts', 'seed.ts'),
      `export const seeded = true;\n`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['scripts/seed\\.ts$'],
    });

    // Assert
    expect(existsSync(join(srcDir, 'main.ts'))).toBe(true);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(true);
    expect(await readFile(join(srcDir, 'main.ts'), 'utf-8')).toBe(mainSource);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
    expect(response.success).toBe(false);
  });

  it('should keep what tests and scripts outside tsconfig.json use', async () => {
    // Arrange - tsconfig.json includes src alone. A test uses the export
    // unused, and a script orphan.ts; no entrypoint matches either of them
    await writeSources();
    await writeFile(join(srcDir, 'dead.ts'), 'export const dead = 4;\n');
    const testFile = join(projectRoot, 'tests', 'util.test.ts');
    const script = join(projectRoot, 'scripts', 'report.mjs');
    const uses = new Map([
      [testFile, `import { unused } from '../src/util.js';\nunused;\n`],
      [script, `import { nobodyImportsMe } from '../src/orphan.js';\n`],
    ]);
    for (const [path, source] of uses) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, source, 'utf-8');
    }
    const options = {
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    };

    // Act
    const preview = await operation!.execute({ ...options, preview: true });
    const response = await operation!.execute(options);

    // Assert
    expect(preview.message).toContain('src/dead.ts');
    expect(preview.message).toContain('delete 1 file');
    expect(preview.message).not.toMatch(/orphan|unused'|tsconfig/);
    expect(response.success).toBe(true);
    expect(existsSync(join(srcDir, 'dead.ts'))).toBe(false);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(true);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
    expect(await readFile(testFile, 'utf-8')).toBe(uses.get(testFile)!);
    expect(await readFile(script, 'utf-8')).toBe(uses.get(script)!);
  });

  it('should keep what a tool loads by its name, or by a path in a config', async () => {
    // Arrange - tsconfig.json includes everything, and nothing imports these.
    // The word types in package.json is no path
    const root = join(srcDir, 'app');
    const loaded = 'export const loaded = 1;\n';
    const kept = {
      'drizzle.config.mts': loaded,
      'vitest.config.ts': `export default {
  globalSetup: './src/nested/global',
  setupFiles: ['./vitest.setup.ts'],
};
`,
      'vitest.setup.ts': loaded,
      'src/__mocks__/util.ts': loaded,
      'src/button.stories.tsx': loaded,
      'src/ci.ts': loaded,
      'src/deploy.ts': loaded,
      'src/nested/global.ts': loaded,
      'src/seed.ts': loaded,
      'src/sum.bench.ts': loaded,
      'src/sum.cy.ts': loaded,
      'src/sum.test-d.ts': loaded,
    };
    const files = {
      ...kept,
      'package.json': JSON.stringify({
        types: 'index.d.ts',
        scripts: { seed: 'tsx src/seed.ts --fresh' },
      }),
      '.github/workflows/ci.yml': 'steps:\n  - run: bun ./src/ci.ts\n',
      'deploy.sh': 'bun src/deploy.ts --all\n',
      'tsconfig.json': '{}',
      'types.ts': loaded,
    };
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source, 'utf-8');
    }
    await writeSources(join(root, 'src'));
    const options = {
      directory: root,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    };

    // Act
    const preview = await operation!.execute({ ...options, preview: true });
    const response = await operation!.execute(options);

    // Assert
    const deleted = '2 files:\n  • types.ts\n  • src/orphan.ts\n\n';
    expect(preview.message).toContain(`Would delete ${deleted}`);
    expect(preview.message).toContain('Traced from 13 files: ');
    expect(response.message).toContain(`Deleted ${deleted}`);
    for (const [path, source] of Object.entries(kept)) {
      expect(await readFile(join(root, path), 'utf-8')).toBe(source);
    }
  });

  it.each(['./dist/cli.js', './dist/src/cli.js'])(
    'should keep the source of a command that package.json has as %s',
    async (app) => {
      // Arrange
      await setupTestWorkspace(projectRoot, { outDir: 'dist' });
      await writeSources();
      await writeFile(join(srcDir, 'cli.ts'), 'export const loaded = 1;\n');
      await writeFile(
        join(projectRoot, 'package.json'),
        JSON.stringify({ bin: { app } }),
      );

      // Act
      const { message } = await operation!.execute({
        directory: projectRoot,
        deleteUnusedFiles: true,
        entrypoints: ['src/main\\.ts$'],
        preview: true,
      });
      await setupTestWorkspace(projectRoot);

      // Assert
      expect(message).toContain('Would delete 1 file:\n  • src/orphan.ts\n\n');
      expect(message).toContain(
        'Traced from 2 files: src/cli.ts and src/main.ts',
      );
    },
  );

  it('should keep a value that comes from a call, and what the call uses', async () => {
    // Arrange
    await writeFile(
      join(srcDir, 'main.ts'),
      "import { app, Bus, start } from './app.js';\nstart(app, Bus);\n",
    );
    const source = `const express = () => ({ listen: (port: number) => port });
export const app = express();
export const PORT = Number('3000');
export const server = app.listen(1);
const local = app.listen(PORT);

export function start(...args: unknown[]) {
  const inner = app.listen(2);
}

export class Bus {
  private timer = app.listen(4);
  private plain = 1;
  #hidden = app.listen(5);
  open = app.listen(8);
}

export const gone = 5;
const goneToo = () => app.listen(6);
export default app.listen(7);
`;
    await writeFile(join(srcDir, 'app.ts'), source, 'utf-8');
    const options = {
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    };

    // Act
    const preview = await operation!.execute({ ...options, preview: true });
    const response = await operation!.execute(options);

    // Assert
    expect(await readFile(join(srcDir, 'app.ts'), 'utf-8')).toBe(
      source
        .replace('export const PORT', 'const PORT')
        .replace('  private plain = 1;\n', '')
        .replace('export const gone = 5;\n', '')
        .replace('const goneToo = () => app.listen(6);\n', ''),
    );
    const kept = `6 unused values, as the call they come from may be needed:
  • src/app.ts:4: server
  • src/app.ts:5: local
  • src/app.ts:8: inner
  • src/app.ts:12: timer
  • src/app.ts:14: #hidden
  • src/app.ts:20: default
`;
    expect(preview.message).toContain(`Would keep ${kept}`);
    expect(response.message).toContain(`Kept ${kept}`);
    expect(response.message).toContain(
      'Took the export keyword from 1 name that only its own file uses:\n  • src/app.ts:3: PORT\n',
    );
    expect(response.message).toContain(
      'Removed 1 unused export:\n  • src/app.ts:18: gone\n',
    );
  });

  it('should still remove what such a value is in when nothing uses that', async () => {
    // Arrange - a file that nobody imports, and a function that nobody calls
    await writeSources();
    await writeFile(
      join(srcDir, 'orphan.ts'),
      'export const started = Date.now();\nexport default Date.now();\n',
    );
    await writeFile(
      join(srcDir, 'util.ts'),
      'export const used = 1;\nexport function never() {\n  const now = Date.now();\n}\n',
    );

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    });

    // Assert
    expect(message).toContain('Deleted 1 file:\n  • src/orphan.ts\n');
    expect(message).not.toContain('Kept');
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(
      'export const used = 1;\n',
    );
  });

  it('should keep what is loaded in another way than by an import', async () => {
    // Arrange - only-dead.ts is loaded as well, by a file that nothing loads
    await setupTestWorkspace(projectRoot, { paths: { '@/*': ['./src/*'] } });
    const main = `import equals = require('./equals.js');
export const worker = new Worker(new URL('./worker.ts', import.meta.url));
export function show(user: import('./user.js').User) {}
export const lazy = require('./lazy');
export const aliased = require('@/aliased');
export const path = require.resolve(\`./resolved\`);
export const template = import(\`./template\`);
spawn('bun', ['src/spawned.ts']);
fork(join(__dirname, 'jobs', 'forked.js'));
$\`bun src/shell.ts --all\`;
export const data = 'src/only-data.ts';
export const routes = [{ file: './route.tsx' }];
equals;
`;
    const loaded = 'export const loaded = 1;\n';
    const kept = {
      'src/main.ts': main,
      'src/equals.ts': 'const equals = 1;\nexport = equals;\n',
      'src/worker.ts': loaded,
      'src/user.ts': 'export interface User {}\n',
      'src/lazy.ts': loaded,
      'src/aliased.ts': loaded,
      'src/resolved.ts': loaded,
      'src/template.ts': loaded,
      'src/spawned.ts': loaded,
      'src/jobs/forked.ts': loaded,
      'src/shell.ts': loaded,
      'src/route.tsx': loaded,
      'src/for-script.ts': loaded,
      'scripts/run.cjs': "require('../src/for-script');\n",
    };
    const files = {
      ...kept,
      'src/dead.ts': "export const dead = require('./only-dead');\n",
      'src/only-dead.ts': loaded,
      'src/only-data.ts': loaded,
      'src/mocked.ts': loaded,
      'src/main.test.ts': "vi.mock('./mocked.js');\nexport {};\n",
    };
    for (const [path, source] of Object.entries(files)) {
      await mkdir(dirname(join(projectRoot, path)), { recursive: true });
      await writeFile(join(projectRoot, path), source, 'utf-8');
    }

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    });

    await setupTestWorkspace(projectRoot);

    // Assert
    expect(message).toContain('Deleted 4 files:\n');
    for (const name of ['dead', 'only-dead', 'only-data', 'mocked']) {
      expect(existsSync(join(srcDir, `${name}.ts`))).toBe(false);
    }
    for (const [path, source] of Object.entries(kept)) {
      expect(await readFile(join(projectRoot, path), 'utf-8')).toBe(source);
    }
  });

  it.each([
    ['App.vue', "<script setup>\nimport { a } from './a';\n</script>\n"],
    ['App.svelte', '<script lang="ts">\n  import { a } from "@/a";\n</script>'],
    [
      'App.astro',
      "---\nconst { a } = await import('./a.js');\n---\n<p>it's</p>",
    ],
    ['index.html', '<script type="module" src="/src/a.ts"></script>\n'],
  ])('should keep what %s imports', async (name, component) => {
    // Arrange
    await setupTestWorkspace(projectRoot, { paths: { '@/*': ['./src/*'] } });
    await writeSources();
    await writeFile(join(srcDir, 'a.ts'), 'export const a = 1;\n', 'utf-8');
    await writeFile(join(srcDir, name), component, 'utf-8');

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });
    await setupTestWorkspace(projectRoot);

    // Assert
    expect(message).toContain('Would delete 1 file:\n  • src/orphan.ts\n');
    expect(message).toContain('Traced from 1 file: src/main.ts\n');
  });

  it('should name an unused default export, and look for no other name', async () => {
    // Arrange
    await writeSources();
    await writeFile(
      join(srcDir, 'util.ts'),
      'export const used = 1;\nexport default 5;\n',
    );
    await rm(join(srcDir, 'orphan.ts'));

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    });

    // Assert
    expect(message).toContain(
      'Removed 1 unused export:\n  • src/util.ts:2: default\n',
    );
    expect(message).not.toContain('repository has');
  });

  it('should take more files outside tsconfig.json than fit in a command', async () => {
    // Arrange - their paths add up to 3 MB
    await writeSources();
    const folder = join(
      projectRoot,
      'scripts',
      ...Array(3).fill('x'.repeat(200)),
    );
    await mkdir(folder, { recursive: true });
    await Promise.all(
      Array.from({ length: 4000 }, (_, index) =>
        writeFile(join(folder, `${index}.mjs`), ''),
      ),
    );

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(message).toContain('Would delete 1 file:\n  • src/orphan.ts\n');
    expect(message).toContain('Traced from 4001 files: ');
  });

  it('should preview what is left when only tests are named', async () => {
    // Arrange
    await writeSources();
    await writeFile(join(srcDir, 'util.test.ts'), "import './util.js';\n");

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['\\.test\\.ts$'],
      preview: true,
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toContain('Would delete 2 files:');
  });

  it('should say what a real run removed', async () => {
    // Arrange
    await writeSources();
    const options = {
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    };

    // Act
    const response = await operation!.execute(options);
    const again = await operation!.execute(options);

    // Assert
    expect(response.message).toContain('Deleted 1 file:\n  • src/orphan.ts');
    expect(response.message).toContain(
      'Removed 1 unused export:\n  • src/util.ts:2: unused',
    );
    expect(response.message).not.toContain('tsconfig');
    expect(again.message).toContain('Found no unused exports or files');
  });

  it('should list the exact edits, and only make them in a real run', async () => {
    // Arrange
    await writeSources();
    const options = {
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    };

    // Act
    const preview = await operation!.execute({ ...options, preview: true });
    const textAfterPreview = await readFile(join(srcDir, 'util.ts'), 'utf-8');
    const response = await operation!.execute(options);

    // Assert
    expect(textAfterPreview).toBe(utilSource);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(false);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(
      'export const used = 1;\n',
    );
    for (const { filesChanged } of [preview, response]) {
      expect(filesChanged).toEqual([
        {
          file: 'orphan.ts',
          path: join(srcDir, 'orphan.ts'),
          edits: [
            {
              line: 1,
              column: 1,
              old: 'export const nobodyImportsMe = 3;\n',
              new: '',
            },
          ],
        },
        {
          file: 'util.ts',
          path: join(srcDir, 'util.ts'),
          edits: [
            {
              line: 2,
              column: 1,
              old: 'export const unused = 2;\n',
              new: '',
            },
          ],
        },
      ]);
    }
  });

  it('should tell code that goes from code that only loses the export', async () => {
    // Arrange - main.ts uses load(), which uses the type and limit
    await writeFile(
      join(srcDir, 'main.ts'),
      "import { load } from './load.js';\nload();\n",
      'utf-8',
    );
    await writeFile(
      join(srcDir, 'load.ts'),
      `export interface Options {
  size: number;
}

export const limit: Options = { size: 1 };

export const load = () => limit;

export const gone = 1;
`,
      'utf-8',
    );

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      preview: true,
    });

    // Assert
    expect(message).toContain(
      'Would remove 1 unused export:\n  • src/load.ts:9: gone\n',
    );
    expect(message).toContain(
      'Would take the export keyword from 2 names that only their own file uses:\n  • src/load.ts:1: Options\n  • src/load.ts:5: limit\n',
    );
  });

  it('should say where it started, and what else has the names that go', async () => {
    // Arrange
    await writeSources();
    await writeFile(join(projectRoot, 'docs.md'), 'Set unused to 2.\n');
    await mkdir(join(projectRoot, 'scripts'), { recursive: true });
    await writeFile(join(projectRoot, 'scripts', 'run.mjs'), 'export {};\n');
    const options = {
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    };

    // Act
    const mentioned = await operation!.execute(options);
    await rm(join(projectRoot, 'docs.md'));
    const free = await operation!.execute(options);

    // Assert
    expect(mentioned.message).toContain(
      'Traced from 2 files: src/main.ts and scripts/run.mjs',
    );
    expect(mentioned.message).toContain(
      `  • ${join(projectRoot, 'docs.md')}:1: Set unused to 2.`,
    );
    expect(free.message).toContain(
      'Nothing else in the repository has "orphan", "nobodyImportsMe", or "unused".',
    );
  });

  it('should name what is unused inside a file, which it leaves', async () => {
    // Arrange
    await writeFile(
      join(srcDir, 'main.ts'),
      "const spare = 1;\nexport const main = () => 'main';\n",
      'utf-8',
    );
    const options = { directory: projectRoot, deleteUnusedFiles: true };

    // Act
    const found = await operation!.execute({ ...options, preview: true });
    await writeFile(join(srcDir, 'main.ts'), 'export const main = 1;\n');
    const clean = await operation!.execute({ ...options, preview: true });

    // Assert
    expect(found.message).toContain(
      "Unused inside its file, which remove_unused takes out:\n  • src/main.ts:1: 'spare' is declared but its value is never read.",
    );
    expect(clean.message).toContain(
      'Nothing is unused inside the files either: no variables, parameters or imports.',
    );
  });

  it('should name what is unused inside a file as an error as well', async () => {
    // Arrange - with this option TypeScript reports it in another way
    await setupTestWorkspace(projectRoot, { noUnusedLocals: true });
    await writeSources();
    await writeFile(
      join(srcDir, 'main.ts'),
      "import { used } from './util.js';\nconst lost = 1;\nused;\n",
    );

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });
    await setupTestWorkspace(projectRoot);

    // Assert
    expect(message).toContain("  • src/main.ts:2: 'lost' is declared but");
  });

  it('should name what only tests use, which it leaves', async () => {
    // Arrange - a script uses unused, so not only tests do. Nothing uses gone,
    // and tsconfig.json leaves out the test that uses outside
    await writeSources();
    await writeFile(
      join(srcDir, 'util.ts'),
      `${utilSource}
export function checked() {}
export const gone = 3;
export const outside = 4;
export const mocked = 5;
export const started = Date.now();
const local = Date.now();
`,
      'utf-8',
    );
    await writeFile(join(srcDir, 'fixture.ts'), 'export const fixture = 1;\n');
    await writeFile(
      join(srcDir, 'util.test.ts'),
      "import { checked } from './util.js';\nimport './fixture.js';\nchecked();\n",
      'utf-8',
    );
    for (const [path, source] of [
      [
        'src/__mocks__/fixture.ts',
        "import { mocked } from '../util.js';\nmocked;\n",
      ],
      [
        'tests/util.test.ts',
        "import { outside, started } from '../src/util.js';\n[outside, started];\n",
      ],
      [
        'scripts/run.mjs',
        "import { unused } from '../src/util.js';\nunused;\n",
      ],
    ]) {
      await mkdir(dirname(join(projectRoot, path)), { recursive: true });
      await writeFile(join(projectRoot, path), source, 'utf-8');
    }

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(message).toContain('Would delete 1 file:\n  • src/orphan.ts\n');
    expect(message).toContain('  • src/util.ts:5: gone\n');
    expect(message).toContain(`Only tests use these, so they stay:
  • src/fixture.ts
  • src/util.ts:4: checked
  • src/util.ts:6: outside
  • src/util.ts:7: mocked
  • src/util.ts:8: started

`);
  });

  it('should say when nothing is there for tests alone', async () => {
    // Arrange
    await writeSources();

    // Act
    const { message } = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      preview: true,
    });

    // Assert
    expect(message).toContain('Nothing is used by tests alone.');
  });

  it('should warn about code that is loaded by a path it cannot follow', async () => {
    // Arrange
    await writeSources();
    const loader = `export const load = (name: string) =>
  import(\`./\${name}.js\`);
export const all = () => import.meta.glob('./*.ts');
export const plain = () => import('./util.js');
`;
    await writeFile(join(srcDir, 'app.ts'), loader, 'utf-8');
    const options = { directory: projectRoot, deleteUnusedFiles: true };

    // Act
    const warned = await operation!.execute({ ...options, preview: true });
    await writeFile(join(srcDir, 'app.ts'), "import('./util.js');\n", 'utf-8');
    const clean = await operation!.execute({ ...options, preview: true });

    // Assert
    expect(warned.message).toContain(
      `Warning: These lines load files by a path that is only known when they run, so what they load can look unused:
  • src/app.ts:2: import(\`./\${name}.js\`);
  • src/app.ts:3: export const all = () => import.meta.glob('./*.ts');

`,
    );
    expect(clean.message).toContain(
      'No file is loaded by a path that is only known when it runs.',
    );
  });

  it('should be followed by a type check of the files that are left', async () => {
    // Arrange
    await writeSources();

    // Act
    const { message } = await createTypeCheck(testServer!)
      .after(operation!)
      .execute({
        directory: projectRoot,
        deleteUnusedFiles: true,
        entrypoints: ['src/main\\.ts$'],
      });

    // Assert
    expect(message).toContain(
      'Type check: no errors in the changed file and the rest of the project (1 file).',
    );
  });

  it('should give the total when it shortens the list', async () => {
    // Arrange - with orphan.ts, 25 in all
    await writeSources();
    for (let i = 1; i <= 24; i++) {
      await writeFile(join(srcDir, `dead${i}.ts`), `export const x = ${i};\n`);
    }

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(response.message).toContain('Would delete 25 files:\n  • src/');
    expect(response.message).toContain('\n  • 5 more\n');
  });

  it('should say where a preview without entrypoints starts', async () => {
    // Arrange
    await writeSources();
    const options = { directory: projectRoot, deleteUnusedFiles: true };

    // Act
    const response = await operation!.execute({ ...options, preview: true });
    const named = await operation!.execute({
      ...options,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(response.message).toContain('src/orphan.ts');
    expect(response.message).toContain('main, index, app and server files');
    expect(named.message).not.toContain('app and server files');
  });

  it('should keep a test that no entrypoint matches, and what it uses', async () => {
    // Arrange - tsconfig.json includes this test, and nothing imports it
    await writeSources();
    const testFile = join(srcDir, 'util.test.ts');
    await writeFile(
      testFile,
      `import { unused } from './util.js';\nunused;\n`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
    });

    // Assert
    expect(response.success).toBe(true);
    expect(existsSync(testFile)).toBe(true);
    expect(await readFile(join(srcDir, 'util.ts'), 'utf-8')).toBe(utilSource);
    expect(existsSync(join(srcDir, 'orphan.ts'))).toBe(false);
  });

  it('should refuse entrypoints that match no file when the project has a test, deleting nothing', async () => {
    // Arrange - traced from the test alone, main.ts would be unused
    await writeSources();
    await writeFile(join(srcDir, 'util.test.ts'), `console.error(1);\n`);

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/index\\.ts$'],
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('match no source file');
    expect(existsSync(join(srcDir, 'main.ts'))).toBe(true);
  });

  // Where tmpdir() is already a real path, as on Linux, there is no second
  // spelling to test
  it.skipIf(realpathSync(tmpdir()) === tmpdir())(
    'should refuse a pattern spelling the project through a symlink, deleting nothing',
    async () => {
      // Arrange - macOS's tmpdir() is under /var, a link to /private/var, and
      // tsr names each file by the real path of the directory it runs in
      const linkedRoot = await mkdtemp(join(tmpdir(), 'cleanup-linked-'));
      const linkedSrc = join(linkedRoot, 'src');

      try {
        await setupTestWorkspace(linkedRoot);
        await mkdir(linkedSrc);
        await writeSources(linkedSrc);
        await writeFile(
          join(linkedSrc, 'env.d.ts'),
          `declare const buildTime: string;\n`,
          'utf-8',
        );
        const mainPattern = join(linkedSrc, 'main.ts').replace(
          /[.*+?^${}()|[\]\\]/g,
          '\\$&',
        );

        // Act
        const response = await operation!.execute({
          directory: linkedRoot,
          deleteUnusedFiles: true,
          entrypoints: [`^${mainPattern}$`],
        });

        // Assert
        expect(existsSync(join(linkedSrc, 'main.ts'))).toBe(true);
        expect(existsSync(join(linkedSrc, 'orphan.ts'))).toBe(true);
        expect(await readFile(join(linkedSrc, 'util.ts'), 'utf-8')).toBe(
          utilSource,
        );
        expect(response.success).toBe(false);
      } finally {
        await rm(linkedRoot, { recursive: true, force: true });
      }
    },
  );
});

/**
 * A real run took any exit 1 from tsr for success, but tsr --write exits 0
 * whenever it succeeds, so a run it could not finish reported unused code
 * removed. A preview in which tsr found nothing to remove still said it would
 * make changes, and listed tsr's "✔ all good!" as one. And tsr colours its
 * output when CI or FORCE_COLOR is set, which cleanup quoted escape codes and
 * all.
 */
describe("cleanupCodebase reading tsr's result", () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let projectRoot: string;
  let srcDir: string;

  beforeAll(() => {
    projectRoot = createTestDir();
    srcDir = join(projectRoot, 'src');
    return setupTestWorkspace(projectRoot);
  });

  afterAll(() => cleanupTestWorkspace(projectRoot));

  beforeEach(async () => {
    testServer = await setupTestCase(projectRoot, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  /** Traced from main.ts, orphan.ts and the export `unused` are removable */
  async function writeSources(): Promise<void> {
    await writeFile(
      join(srcDir, 'main.ts'),
      `import { used } from './util.js';\nconsole.error(used);\n`,
      'utf-8',
    );
    await writeFile(
      join(srcDir, 'util.ts'),
      `export const used = 1;\nexport const unused = 2;\n`,
      'utf-8',
    );
    await writeFile(
      join(srcDir, 'orphan.ts'),
      `export const nobodyImportsMe = 3;\n`,
      'utf-8',
    );
  }

  // root writes through file modes, so tsr would finish there
  it.skipIf(process.getuid?.() === 0)(
    'should report a real run tsr could not finish as a failure',
    async () => {
      // Arrange - tsr has to rewrite util.ts to drop `unused`, and may not
      await writeSources();
      await chmod(join(srcDir, 'util.ts'), 0o444);

      // Act
      const response = await operation!.execute({
        directory: projectRoot,
        deleteUnusedFiles: true,
        entrypoints: ['src/main\\.ts$'],
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain('EACCES');
    },
  );

  it("should quote a preview's findings as plain text when colours are forced", async () => {
    // Arrange - CI sets CI instead, which turns tsr's colours on just the same
    await writeSources();
    const forceColor = process.env.FORCE_COLOR;
    process.env.FORCE_COLOR = '1';

    try {
      // Act
      const response = await operation!.execute({
        directory: projectRoot,
        deleteUnusedFiles: true,
        entrypoints: ['src/main\\.ts$'],
        preview: true,
      });

      // Assert
      expect(response.message).not.toContain('\u001b[');
      expect(response.success).toBe(true);
      expect(response.message).toContain('  • src/orphan.ts');
    } finally {
      if (forceColor === undefined) delete process.env.FORCE_COLOR;
      else process.env.FORCE_COLOR = forceColor;
    }
  });

  it('should say a preview found nothing to remove when tsr finds nothing', async () => {
    // Arrange - traced from main.ts, every file and export is in use
    await writeFile(
      join(srcDir, 'main.ts'),
      `import { used } from './util.js';\nconsole.error(used);\n`,
      'utf-8',
    );
    await writeFile(
      join(srcDir, 'util.ts'),
      `export const used = 1;\n`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      directory: projectRoot,
      deleteUnusedFiles: true,
      entrypoints: ['src/main\\.ts$'],
      preview: true,
    });

    // Assert
    expect(response.message).not.toContain('would make changes');
    expect(response.success).toBe(true);
    expect(response.message).toContain('No unused exports or files found!');
  });
});

/**
 * The sweep left every file it organized open in tsserver, and each operation
 * re-syncs the open files - a stat apiece - before its first request, so a
 * sweep's cost grew with the square of the files it covered, and every later
 * call paid for all of them.
 */
describe('cleanupCodebase open files', () => {
  let operation: CleanupCodebaseOperation | null = null;
  let testServer: TypeScriptServer | null = null;
  let projectRoot: string;

  beforeAll(() => {
    projectRoot = createTestDir();
    return setupTestWorkspace(projectRoot);
  });

  afterAll(() => cleanupTestWorkspace(projectRoot));

  beforeEach(async () => {
    testServer = await setupTestCase(projectRoot, TypeScriptServer);
    operation = createCleanupCodebaseOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should leave no file open after a sweep', async () => {
    // Arrange
    const srcDir = join(projectRoot, 'src');
    await writeFile(
      join(srcDir, 'shared.ts'),
      `export const x = 1;\nexport const y = 2;\n`,
      'utf-8',
    );
    for (const name of ['a', 'b', 'c', 'd']) {
      await writeFile(
        join(srcDir, `${name}.ts`),
        `import { y, x } from './shared.js';\nexport const ${name} = x + y;\n`,
        'utf-8',
      );
    }

    // Act
    const response = await operation!.execute({ directory: projectRoot });

    // Assert
    expect(response.message).toContain('Organized imports in 4 file(s)');
    expect(testServer!['openFiles'].size).toBe(0);
  });
});
