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
import type { ExtractFunctionOperation } from '../extract-function.js';
import { createExtractFunctionOperation } from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();

let testServer: TypeScriptServer | null = null;
let operation: ExtractFunctionOperation | null = null;

describe('extractFunction', () => {
  beforeAll(() => setupTestWorkspace(testDir));
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    testServer = await setupTestCase(testDir, TypeScriptServer);
    operation = createExtractFunctionOperation(testServer);
  });

  afterEach(() => cleanupTestCase(testServer));

  it('should extract selected code into a function', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'calc.ts');
    const code = `function calculate() {
  const x = 10;
  const y = 20;
  const result = x + y;
  return result;
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 4,
      text: 'const result = x + y;',
      name: 'addNumbers',
    });

    // Assert
    expect(response.success).toBe(true);
    expect(response.message).toBe('Extracted function');
  });

  it('should extract with custom function name', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'customname.ts');
    const code = `function main() {
  const x = 1 + 2;
  console.log(x);
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 2,
      text: 'const x = 1 + 2;',
      name: 'addNumbers',
    });

    // Assert
    expect(response.success).toBe(true);
    const content = await readFile(filePath, 'utf-8');
    expect(content).toContain('function addNumbers');
    expect(content).toContain('addNumbers()');
  });

  it('should extract multiple functions with correct custom names', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'multi-funcs.ts');
    await writeFile(
      filePath,
      `function process(x: number, y: number) {
  const sum = x + y;
  const diff = x - y;
  return sum * diff;
}`,
      'utf-8',
    );

    // Act - Extract first function
    const response1 = await operation!.execute({
      filePath,
      line: 2,
      text: 'x + y',
      name: 'addNums',
    });

    // Assert first extraction
    expect(response1.success).toBe(true);
    let content = await readFile(filePath, 'utf-8');
    expect(content).toContain('function addNums');
    expect(content).toContain('addNums(x, y)');

    // Act - Extract second function (line shifts after first extraction)
    const response2 = await operation!.execute({
      filePath,
      line: 3,
      text: 'x - y',
      name: 'subtractNums',
    });

    // Assert both functions have correct names
    expect(response2.success).toBe(true);
    content = await readFile(filePath, 'utf-8');
    expect(content).toContain('function addNums');
    expect(content).toContain('function subtractNums');
    expect(content).toContain('const sum = addNums(x, y)');
    expect(content).toContain('const diff = subtractNums(x, y)');
    expect(content).not.toContain('newFunction');
  });

  it('should include final renamed function name in JSON response', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'json-response.ts');
    const code = `function process(x: number, y: number) {
  const sum = x + y;
  const diff = x - y;
  return sum * diff;
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act - extract with custom function name using text-based API
    const response = await operation!.execute({
      filePath,
      line: 2,
      text: 'x + y',
      name: 'addNumbers',
    });

    // Assert - filesChanged should reflect the final state after rename
    expect(response.success).toBe(true);
    expect(response.filesChanged).toBeDefined();
    expect(response.filesChanged!.length).toBeGreaterThan(0);

    // Find the edit that replaces the extracted code with the function call
    const callSiteEdit = response.filesChanged![0].edits.find(
      (edit) => edit.old === 'x + y',
    );

    expect(callSiteEdit).toBeDefined();
    // Should show the custom name, not the generated name
    expect(callSiteEdit!.new).toContain('addNumbers');
    expect(callSiteEdit!.new).not.toContain('newFunction');
  });

  it('should rename function correctly even when line numbers shift', async () => {
    // Arrange - extract a large block that will cause line number shifts
    const filePath = join(testDir, 'src', 'line-shift.ts');
    const code = `export function calculateTotal(items: any[], customerType: string) {
  let subtotal = 0;
  for (const item of items) {
    subtotal += item.price * item.quantity;
  }

  let discount = 0;
  if (customerType === 'premium') {
    discount = subtotal * 0.15;
  } else if (customerType === 'gold') {
    discount = subtotal * 0.25;
  }

  return subtotal - discount;
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act - extract the discount calculation expression with custom name
    const response = await operation!.execute({
      filePath,
      line: 9,
      text: 'subtotal * 0.15',
      name: 'calculatePremiumDiscount',
    });

    // Assert
    expect(response.success).toBe(true);
    const content = await readFile(filePath, 'utf-8');

    // Function should have the custom name, NOT "newFunction"
    expect(content).toContain('function calculatePremiumDiscount');
    expect(content).not.toContain('function newFunction');

    // Call site should use the custom name
    expect(content).toMatch(/calculatePremiumDiscount\(/);
  });

  it('should handle when extraction is not possible', async () => {
    // Arrange - code that can't be extracted
    const filePath = join(testDir, 'src', 'noextract.ts');
    const code = `const x = 42;`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 1,
      text: 'const',
      name: 'extracted',
    });

    // Assert - should fail gracefully
    expect(response.success).toBe(false);
    expect(response.message).toMatch(
      /Cannot extract function|Extract function not available/,
    );
  });

  it('should work with relative file paths', async () => {
    // Arrange
    const absolutePath = join(testDir, 'src', 'relative-test.ts');
    await writeFile(
      absolutePath,
      `export function main() {
  const result = 1 + 2;
  return result;
}`,
      'utf-8',
    );

    const relativePath = absolutePath.replace(`${process.cwd()}/`, '');

    // Act
    const response = await operation!.execute({
      filePath: relativePath,
      line: 2,
      text: '1 + 2',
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
      `export function main() {
  const result = 3 + 4;
  return result;
}`,
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath: absolutePath,
      line: 2,
      text: '3 + 4',
    });

    // Assert - May not be available, but should not crash with "undefined"
    expect(response.message).not.toContain('undefined');
    expect(response).toBeDefined();
  });

  it('should preserve 2-space indentation in extracted function', async () => {
    // Arrange
    const filePath = join(testDir, 'src', 'indent-test.ts');
    const code = `export class Calculator {
  process(x: number, y: number) {
    const sum = x + y;
    const product = x * y;
    return { sum, product };
  }
}`;

    await writeFile(filePath, code, 'utf-8');

    // Act
    const response = await operation!.execute({
      filePath,
      line: 3,
      text: 'x + y',
      name: 'add',
    });

    // Assert
    expect(response.success).toBe(true);
    const content = await readFile(filePath, 'utf-8');
    const lines = content.split('\n');

    const functionDeclLine = lines.findIndex((l) => l.includes('function add'));
    expect(functionDeclLine).toBeGreaterThan(-1);

    const functionBodyLine = functionDeclLine + 1;
    const bodyLine = lines[functionBodyLine];

    const leadingSpaces = bodyLine.match(/^(\s*)/)?.[1] || '';
    expect(leadingSpaces).toBe('  ');
    expect(bodyLine).toMatch(/^ {2}return x \+ y;/);
  });

  it('should explain the missing parameter instead of dumping raw Zod output', async () => {
    // Act
    const response = await operation!.execute({
      filePath: '/tmp/a.ts',
      line: 1,
    });

    // Assert
    expect(response.success).toBe(false);
    expect(response.message).toContain('Invalid input');
    expect(response.message).not.toContain('invalid_type');
  });

  describe('code that uses this', () => {
    it('should become a method of the class', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'cart.ts');
      const total = (body: string) => `export class Cart {
  items = [1, 2];

  total() {
    ${body}
  }
`;
      await writeFile(
        filePath,
        `${total('return this.items.length * 2;')}}\n`,
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        filePath,
        text: 'this.items.length * 2',
        name: 'double',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(filePath, 'utf-8')).toBe(
        `${total('return this.double();')}
  private double() {
    return this.items.length * 2;
  }
}
`,
      );
    });

    it('should be called with the object it was in', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'literal.ts');
      await writeFile(
        filePath,
        'export const cart = {\n  items: [1],\n  total() {\n    return this.items.length * 2;\n  },\n};\n',
        'utf-8',
      );

      // Act
      const response = await operation!.execute({
        filePath,
        text: 'this.items.length * 2',
        name: 'double',
      });

      // Assert
      expect(response.success).toBe(true);
      const content = await readFile(filePath, 'utf-8');
      expect(content).toContain('    return double.call(this);\n');
      expect(content).toMatch(/^function double\(this: /m);
    });

    it('should stay where it is when only an inner function can take it', async () => {
      // Arrange - outside this method, Row does not exist
      const filePath = join(testDir, 'src', 'local-type.ts');
      const content = `export class Cart {
  items = [1];
  total() {
    type Row = { n: number };
    const rows = this.items.map((n): Row => ({ n }));
    return rows.length;
  }
}
`;
      await writeFile(filePath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 5,
        endLine: 5,
        name: 'rowsOf',
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain('`this` would be something else');
      expect(await readFile(filePath, 'utf-8')).toBe(content);
    });
  });

  it('should have the name asked for in a preview too', async () => {
    // Arrange - an earlier extraction left the name TypeScript makes up
    const filePath = join(testDir, 'src', 'preview.ts');
    await writeFile(
      filePath,
      'function newFunction() {\n  return 1;\n}\nexport const sum = newFunction() + 2;\n',
      'utf-8',
    );

    // Act
    const response = await operation!.execute({
      filePath,
      text: 'newFunction() + 2',
      name: '$sum',
      preview: true,
    });

    // Assert
    const added = response.filesChanged[0].edits.map((edit) => edit.new);
    expect(added.join('')).toContain('function $sum()');
    expect(added.join('')).toContain('return newFunction() + 2;');
    expect(added.join('')).not.toContain('newFunction_1');
  });

  describe('a block of lines', () => {
    const block = (body: string) => `export function checkout(
  items: number[],
  tier: string,
): number {
  const subtotal = items.reduce((sum, item) => sum + item, 0);
${body}
  return subtotal - discount;
}
`;
    const discount = `  let discount = 0;
  if (tier === 'gold') {
    discount = subtotal * 0.1;
  } else if (subtotal > 200) {
    discount = subtotal * 0.05;
  }`;

    it('should become a function with what it uses and gives back', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'checkout.ts');
      await writeFile(filePath, block(discount), 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 6,
        endLine: 11,
        name: 'discountFor',
      });

      // Assert
      expect(response.success).toBe(true);
      expect(await readFile(filePath, 'utf-8')).toBe(
        `${block('  const discount = discountFor(tier, subtotal);')}
function discountFor(tier: string, subtotal: number) {
${discount}
  return discount;
}
`,
      );
    });

    it.each([
      [
        'one that is assigned later',
        '  let sum = 0;\n  sum += xs.length;',
        '  sum += 1;\n  return sum;',
        '  let sum = count(xs);',
      ],
      [
        'several, when nothing assigns them',
        '  let a = 0;\n  let b = 0;\n  a += xs.length;\n  b -= xs.length;',
        '  return a * b;',
        '  const { a, b } = count(xs);',
      ],
      [
        'several, when something assigns one of them',
        '  let a = 0;\n  let b = 0;\n  a += xs.length;\n  b -= xs.length;',
        '  a++;\n  return a * b;',
        '  let { a, b } = count(xs);',
      ],
    ])('should declare %s', async (_, body, rest, expected) => {
      // Arrange
      const filePath = join(testDir, 'src', 'count.ts');
      const file = (code: string) =>
        `export function f(xs: number[]) {\n${code}\n${rest}\n}\n`;
      await writeFile(filePath, file(body), 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 2,
        endLine: 1 + body.split('\n').length,
        name: 'count',
      });

      // Assert - and report what it wrote
      expect(await readFile(filePath, 'utf-8')).toStartWith(file(expected));
      expect(
        response.filesChanged[0].edits.some((edit) =>
          edit.new.startsWith(expected.trim()),
        ),
      ).toBe(true);
    });

    it.each(['{}', '{ }'])(
      'should keep an empty block as %s',
      async (block) => {
        // Arrange
        const filePath = join(testDir, 'src', 'empty.ts');
        await writeFile(
          filePath,
          `export function run(jobs: Array<() => void>) {\n  jobs.push(() => ${block});\n}\n`,
          'utf-8',
        );

        // Act
        await operation!.execute({
          filePath,
          line: 2,
          endLine: 2,
          name: 'add',
        });

        // Assert
        expect(await readFile(filePath, 'utf-8')).toContain(
          `\n  jobs.push(() => ${block});\n`,
        );
      },
    );

    it('should say why TypeScript cannot extract it', async () => {
      // Arrange
      const filePath = join(testDir, 'src', 'early.ts');
      const content = block(
        "  if (tier === 'none') return 0;\n  const discount = 1;",
      );
      await writeFile(filePath, content, 'utf-8');

      // Act
      const response = await operation!.execute({
        filePath,
        line: 6,
        endLine: 7,
        name: 'discountFor',
      });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain(
        'Cannot extract range containing conditional return statement.',
      );
      expect(await readFile(filePath, 'utf-8')).toBe(content);
    });

    it('should need either the text or both lines', async () => {
      // Act
      const response = await operation!.execute({ filePath: '/a.ts', line: 6 });

      // Assert
      expect(response.success).toBe(false);
      expect(response.message).toContain(
        'Pass text, or line and endLine for a block of lines',
      );
    });
  });
});
