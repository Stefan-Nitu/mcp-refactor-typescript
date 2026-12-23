import { describe, expect, it } from 'bun:test';
import { StringLiteralPathUpdater } from '../string-literal-path-updater.js';

describe('StringLiteralPathUpdater', () => {
  const updater = new StringLiteralPathUpdater();

  it('should find mock paths but skip imports', () => {
    const content = `import { foo } from './service.js';

vi.mock('./service.js');

describe('test', () => {
  it('works', () => {
    expect(foo()).toBe(true);
  });
});`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      line: 3,
      old: './service.js',
      new: './api-service.js',
    });
  });

  it('should find jest.mock paths', () => {
    const content = `jest.mock('./service.js');`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0].old).toBe('./service.js');
    expect(updates[0].new).toBe('./api-service.js');
  });

  it('should not update unrelated mock paths', () => {
    const content = `vi.mock('./other-service.js');`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(0);
  });

  it('should update require() paths', () => {
    const content = `const service = require('./service.js');`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0].old).toBe('./service.js');
    expect(updates[0].new).toBe('./api-service.js');
  });

  it('should update dynamic import() paths', () => {
    const content = `const m = await import('./service.js');`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0].old).toBe('./service.js');
    expect(updates[0].new).toBe('./api-service.js');
  });

  it('should update all string literals on same line', () => {
    const content = `vi.mock('./service.js'); const x = require('./service.js');`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(2);
    expect(updates[0].old).toBe('./service.js');
    expect(updates[1].old).toBe('./service.js');
  });

  it('does NOT update strings that contain the path (safe from false positives)', () => {
    const content = `console.error("Failed to load ./service.js");`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(0);
  });

  it('should NOT update import statements (TypeScript server handles those)', () => {
    const content = `import { foo } from './service.js';
export { bar } from './service.js';`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(0);
  });

  it('should update vi.mock but NOT import on same file', () => {
    const content = `import { foo } from './service.js';

vi.mock('./service.js');`;

    const testFilePath = '/project/src/test.ts';
    const oldFilePath = '/project/src/service.ts';
    const newFilePath = '/project/src/api-service.ts';

    const updates = updater.findMockPathUpdates(
      content,
      testFilePath,
      oldFilePath,
      newFilePath,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      line: 3,
      old: './service.js',
      new: './api-service.js',
    });
  });

  describe('paths written without .js', () => {
    const find = (content: string) =>
      updater.findMockPathUpdates(
        content,
        '/project/src/test.ts',
        '/project/src/service.ts',
        '/project/src/api-service.ts',
      );

    it.each([
      ["vi.mock('./service');", './service', './api-service'],
      ["jest.mock('./service.ts');", './service.ts', './api-service.ts'],
      ["mock.module('./service', () => ({}));", './service', './api-service'],
      [
        "await vi.importActual<typeof import('./other')>('./service');",
        './service',
        './api-service',
      ],
    ])(
      'should update %s and keep how it is written',
      (content, old, updated) => {
        expect(find(content)).toMatchObject([{ line: 1, old, new: updated }]);
      },
    );

    it('should update a mock split over several lines', () => {
      const content = `vi.mock(
  './service',
  () => ({}),
);`;

      expect(find(content)).toMatchObject([
        { line: 2, column: 4, old: './service', new: './api-service' },
      ]);
    });

    it.each([
      `const page = <a href="./service">Service</a>;`,
      `const folder = './service';`,
      `navigate('./service');`,
      `vi.mock('./service-worker');`,
    ])('should leave %s alone', (content) => {
      expect(find(content)).toEqual([]);
    });
  });
});
