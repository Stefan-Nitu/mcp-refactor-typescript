import { describe, expect, it } from 'bun:test';
import { EditApplicator } from '../edit-applicator.js';
import { closeGaps, lineEdits } from '../line-diff.js';

/** Applies the edits, to check that they lead to the new text */
function apply(before: string, edits: ReturnType<typeof lineEdits>): string {
  const applicator = new EditApplicator();
  const changes = edits.map(({ line, old, new: newText }) => {
    const lines = old.split('\n');
    return {
      start: { line, offset: 1 },
      end: {
        line: line + lines.length - 1,
        offset: lines[lines.length - 1].length + 1,
      },
      newText,
    };
  });
  return applicator
    .applyEdits(before.split('\n'), applicator.sortEdits(changes))
    .join('\n');
}

describe('lineEdits', () => {
  it.each([
    [
      'a removed declaration',
      'const a = 1;\n\nfunction b() {\n  return 1;\n}\n\nconst c = 1;\n',
      'const a = 1;\n\nconst c = 1;\n',
      [{ line: 3, old: 'function b() {\n  return 1;\n}\n\n', new: '' }],
    ],
    [
      'a changed line',
      'export const a = 1;\nconst b = 2;\n',
      'const a = 1;\nconst b = 2;\n',
      [{ line: 1, old: 'export const a = 1;\n', new: 'const a = 1;\n' }],
    ],
    [
      'changes far apart',
      'x\n1\n2\n3\ny\n',
      '1\n2\n3\n',
      [
        { line: 5, old: 'y\n', new: '' },
        { line: 1, old: 'x\n', new: '' },
      ],
    ],
    [
      'an end without a line break',
      'const a = 1;\nconst b = 2;',
      'const a = 1;\n',
      [{ line: 2, old: 'const b = 2;', new: '' }],
    ],
    ['no change', 'a\nb\n', 'a\nb\n', []],
    ['everything', 'a\nb\n', '', [{ line: 1, old: 'a\nb\n', new: '' }]],
  ])('should give %s', (_, before, after, expected) => {
    // Act
    const edits = lineEdits(before, after);

    // Assert - last one first, as the operations report them
    expect(edits).toEqual(expected.map((edit) => ({ ...edit, column: 1 })));
    expect(apply(before, edits)).toBe(after);
  });
});

describe('closeGaps', () => {
  it.each([
    ['between code', 'a\n\nX\n\nb\n', 'a\n\nb\n'],
    ['with a larger gap on one side', 'a\n\n\nX\n\nb\n', 'a\n\n\nb\n'],
    ['with code right above', 'a\nX\n\nb\n', 'a\n\nb\n'],
    ['at the start', 'X\n\na\n', 'a\n'],
    ['at the end', 'a\n\nX\n', 'a\n'],
    ['at the start of a block', 'f() {\n  X\n\n  a\n}\n', 'f() {\n  a\n}\n'],
    ['at the end of a block', 'f() {\n  a\n\n  X\n}\n', 'f() {\n  a\n}\n'],
    ['twice in a row', 'a\n\nX\n\nX\n\nb\n', 'a\n\nb\n'],
    ['next to a changed line', 'a, X\n\nX\n\nb\n', 'a\n\nb\n'],
    ['far from another gap', 'a\n\n\nb\n\nX\n\nc\n', 'a\n\n\nb\n\nc\n'],
  ])('should close the gap of code removed %s', (_, before, expected) => {
    // Arrange - without the lines, but with all blank ones
    const after = before.replace(/, X/g, '').replace(/^ *X\n/gm, '');

    // Act & Assert
    expect(closeGaps(before, after)).toBe(expected);
  });

  it('should keep every line of code when a changed line equals the next', () => {
    // Arrange
    const before = 'f(x)\nf()\nf(1)\n\nX\n';
    const after = 'f()\nf()\nf(1)\n\n';

    // Act & Assert
    expect(closeGaps(before, after)).toBe('f()\nf()\nf(1)\n');
  });
});
