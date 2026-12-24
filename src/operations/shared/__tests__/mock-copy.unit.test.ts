import { describe, expect, it } from 'bun:test';
import { mocksAsImports, withTypedMocks } from '../mock-copy.js';

describe('mocksAsImports', () => {
  it.each([
    ["vi.mock('./x');", " import('./x');"],
    ["jest.requireActual('./x');", "            import('./x');"],
    ["require.resolve('./x')", "         import('./x')"],
    ["vi.mock(\n  './x',\n)", " import(\n  './x',\n)"],
    [
      "vi.mock<typeof import('./x')>('./x')",
      " import<typeof import('./x')>('./x')",
    ],
  ])('should turn %s into an import of the same length', (text, expected) => {
    // Act
    const copy = mocksAsImports(text);

    // Assert
    expect(copy).toBe(expected);
    expect(copy).toHaveLength(text.length);
  });

  it.each([
    "vi.fn('./x')",
    'vi.mock(import("./x"))',
    'vi.useFakeTimers()',
    "mailer.mock('./x')",
  ])('should leave %s alone', (text) => {
    // Act & Assert
    expect(mocksAsImports(text)).toBe(text);
  });

  // Each file with a changed copy is loaded into tsserver, which takes far
  // longer than reading it
  it('should only change the mocks of the modules asked for', () => {
    // Act
    const copy = mocksAsImports("vi.mock('./a.js'); vi.mock('@/b');", ['b']);

    // Assert
    expect(copy).toBe("vi.mock('./a.js');  import('@/b');");
  });
});

describe('withTypedMocks', () => {
  const mock = "vi.mock('./users', () => ({ getUser: 1 }));\n";

  it('should only add behind the text, and keep every position in it', () => {
    // Act
    const copy = withTypedMocks(mock, ['users']);

    // Assert
    expect(copy).toStartWith("_0_____('./users', () => ({ getUser: 1 }));\n");
    expect(copy.slice(mock.length)).toContain('typeof import("./users")');
  });

  // Each file with a changed copy is loaded into tsserver
  it.each([
    ['another module', mock, ['orders']],
    ['no factory', "vi.unmock('./users');\n", ['users']],
    ['no mock', "getUser('./users');\n", ['users']],
  ])('should leave a file with %s as it is', (_, text, names) => {
    // Act & Assert
    expect(withTypedMocks(text, names)).toBe(text);
  });
});
