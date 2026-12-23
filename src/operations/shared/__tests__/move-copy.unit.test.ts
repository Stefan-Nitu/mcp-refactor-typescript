import { describe, expect, it } from 'bun:test';
import type { TypeScriptServer } from '../../../language-servers/typescript/tsserver-client.js';
import { copyForMove } from '../move-copy.js';

/** Answers `references` with every place the word is at, which is enough here */
function serverFor(file: string, text: string): TypeScriptServer {
  const lines = text.split('\n');
  return {
    sendRequest: async (
      _command: string,
      { line, offset }: { line: number; offset: number },
    ) => {
      const [word] = lines[line - 1].slice(offset - 1).match(/^\w+/)!;
      const refs = lines.flatMap((content, index) =>
        [...content.matchAll(new RegExp(`\\b${word}\\b`, 'g'))].map(
          (match) => ({
            file,
            start: { line: index + 1, offset: match.index + 1 },
          }),
        ),
      );
      return { refs };
    },
  } as unknown as TypeScriptServer;
}

/** The copy for moving the function of this name */
function copyFor(name: string, text: string, includeHelpers: boolean) {
  const line = text
    .split('\n')
    .findIndex((content) => content.includes(`function ${name}`));
  const position = {
    line: line + 1,
    offset: text.split('\n')[line].indexOf(name) + 1,
  };
  return copyForMove(
    serverFor('/a.ts', text),
    '/a.ts',
    text,
    position,
    includeHelpers,
  );
}

describe('copyForMove', () => {
  it('should leave imports to TypeScript, which carries them over itself', async () => {
    // Act
    const copy = await copyFor(
      'read',
      `import path = require('./path');
const fs = require('./fs');
const root = '/tmp';
function read() {
  return fs.read(path.join(root));
}
`,
      true,
    );

    // Assert
    expect(copy?.helpers).toEqual(['root']);
  });

  it('should keep overloads as close to each other as they are', async () => {
    // Arrange
    const moved = `const table = {};

export function pick(key: 'a'): number;
export function pick(key: string): string;
export function pick(key: string) {
  return table[key];
}`;
    const copy = await copyFor(
      'pick',
      `${moved}\n\nexport const last = 1;\n`,
      true,
    );
    const at = { line: 1, offset: 1 };
    const newText = copy!.text
      .split('\n')
      .slice(copy!.range.startLine - 1)
      .join('\n');

    // Act
    const [restored] = copy!.restore([
      {
        fileName: '/config.ts',
        textChanges: [{ start: at, end: at, newText }],
      },
    ]);

    // Assert
    expect(restored.textChanges[0].newText).toBe(moved);
  });

  describe('for uses that TypeScript overlooks', () => {
    const source = `const {
  a = port,
  list: [b],
} = settings;

function move() {
  return { a, b };
}

exports.move = move;
`;

    it('should spell them out without shifting what stays', async () => {
      // Act
      const copy = await copyFor('move', source, false);

      // Assert - edits for the copy are applied to the file, by line and offset
      const lines = copy!.text.split('\n');
      for (const [index, line] of source.split('\n').entries()) {
        expect(lines[index]).toHaveLength(line.length);
      }
      expect(lines.slice(0, 4)).toEqual([
        'const  ',
        '  a       ,',
        '         b  ',
        '  = settings;',
      ]);
      expect(lines[9]).toBe('exports.____ = move;');
      expect(copy!.text).toEndWith(
        '\nfunction move() {\n  return { a, b };\n}\nvoid [a, b]',
      );
    });

    it('should take the extra statement out of the moved code again', async () => {
      // Arrange
      const copy = await copyFor('move', source, false);
      const at = { line: 1, offset: 1 };
      const change = (newText: string) => ({ start: at, end: at, newText });

      // Act
      const [restored] = copy!.restore([
        {
          fileName: '/config.ts',
          textChanges: [change('function move() {}\nvoid [a, b];\n')],
        },
      ]);

      // Assert
      expect(restored.textChanges).toEqual([change('function move() {}\n')]);
    });

    it('should refuse to go on when that statement cannot be found', async () => {
      // Arrange - it would end up in the file
      const copy = await copyFor('move', source, false);

      // Act & Assert
      expect(() =>
        copy!.restore([{ fileName: '/config.ts', textChanges: [] }]),
      ).toThrow('unknown way');
    });
  });
});
