import { describe, expect, it } from 'bun:test';
import { isAssignedAround } from '../assignments.js';
import { loadCompiler } from '../typescript-compiler.js';

const declaration = 'let sum = 0; sum += 1;';

async function isAssigned(rest: string): Promise<boolean> {
  const text = `sum = 5;\nfunction f() {\n${declaration}\n${rest}\n}\n`;
  const start = text.indexOf(declaration);
  return isAssignedAround(
    await loadCompiler(),
    '/a.ts',
    text,
    [start, start + declaration.length],
    'sum',
  );
}

describe('isAssignedAround', () => {
  it.each([
    'sum = 1;',
    'sum ??= 1;',
    'sum--;',
    '++sum;',
    '(sum) = 1;',
    '[sum] = [1];',
    '({ sum } = { sum: 1 });',
    '({ a: [sum] } = { a: [1] });',
    'for (sum of [1]) {}',
    'if (a) { run(() => { sum = 1; }); }',
  ])('should see %s', async (rest) => {
    // Act & Assert
    expect(await isAssigned(rest)).toBe(true);
  });

  it.each([
    'return sum;',
    'return -sum + sum;',
    'sum.total = 1;',
    'sum[0] = 1;',
    'other = sum;',
    'if (sum === 1) {}',
  ])('should not take %s for an assignment', async (rest) => {
    // Act & Assert - nor those in the range and outside the function
    expect(await isAssigned(rest)).toBe(false);
  });
});
