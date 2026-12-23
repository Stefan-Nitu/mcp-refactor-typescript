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
import type { InferReturnTypeOperation } from '../infer-return-type.js';
import { createInferReturnTypeOperation } from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();

let testServer: TypeScriptServer | null = null;
let operation: InferReturnTypeOperation | null = null;

describe('inferReturnType', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createInferReturnTypeOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should infer return type for simple function', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'simple.ts');
    await writeFile(
      filePath,
      `function add(a: number, b: number) {
  return a + b;
}`,
      'utf-8',
    );

    // Act - Select function name
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'add',
    });

    // Assert
    expect(response.success).toBe(true);
    const content = await readFile(filePath, 'utf-8');
    expect(content).toMatch(/function add\(a: number, b: number\): number/);
  });

  it('should infer complex return type', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'complex.ts');
    await writeFile(
      filePath,
      `function getUser() {
  return {
    name: "John",
    age: 30,
    active: true
  };
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'getUser',
    });

    // Assert
    expect(response.success).toBe(true);
    const content = await readFile(filePath, 'utf-8');
    expect(content).toContain(': {');
    expect(content).toMatch(/name:|age:|active:/);
  });

  it('should do every function in the file when no line and text are given', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'whole-file.ts');
    await writeFile(
      filePath,
      `export function total(prices: number[]) {
  return prices.reduce((sum, price) => sum + price, 0);
}

export const first = (prices: number[]) => prices[0];

const twice = price => price * 2;

export const typed: (price: number) => number = (price) => price;

export function done(): void {}

export class Cart {
  constructor(private prices: number[]) {}

  isEmpty() {
    return this.prices.length === 0;
  }
}
`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({ filePath });
    const again = await operation!.execute({ filePath });

    // Assert - callbacks, and what has a type already, stay as they are
    expect(response.message).toBe(
      'Added the return type of 4 functions: total, first, twice, isEmpty',
    );
    expect(
      await readFile(filePath, 'utf-8'),
    ).toBe(`export function total(prices: number[]): number {
  return prices.reduce((sum, price) => sum + price, 0);
}

export const first = (prices: number[]): number => prices[0];

const twice = (price): number => price * 2;

export const typed: (price: number) => number = (price) => price;

export function done(): void {}

export class Cart {
  constructor(private prices: number[]) {}

  isEmpty(): boolean {
    return this.prices.length === 0;
  }
}
`);
    expect(again.success).toBe(true);
    expect(again.message).toBe('No function without a return type');
    expect(again.filesChanged).toEqual([]);
  });

  it('should return error when already has return type', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'typed.ts');
    await writeFile(
      filePath,
      `function divide(a: number, b: number): number {
  return a / b;
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'divide',
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('Cannot infer return type');
  });

  it('should work with relative file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'relative-test.ts');
    await writeFile(
      absolutePath,
      `export function test() {
  return 42;
}`,
      'utf-8',
    );

    const relativePath = absolutePath.replace(`${process.cwd()}/`, '');

    // Act
    const response = await operation!.execute({
      filePath: relativePath,
      line: 1,
      text: 'test',
    });

    // Assert - May not be available, but should not crash with "undefined"
    expect(response.message).not.toContain('undefined');
    expect(response).toBeDefined();
  });

  it('should work with absolute file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'absolute-test.ts');
    await writeFile(
      absolutePath,
      `export function test() {
  return 99;
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: absolutePath,
      line: 1,
      text: 'test',
    });

    // Assert - May not be available, but should not crash with "undefined"
    expect(response.message).not.toContain('undefined');
    expect(response).toBeDefined();
  });
});
