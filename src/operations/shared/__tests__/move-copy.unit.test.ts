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
    const overloads = `export function pick(key: 'a'): number;
export function pick(key: string): string;
export function pick(key: string) {
  return table[key];
}`;

    // Act
    const copy = await copyFor(
      'pick',
      `const table = {};\n\n${overloads}\n\nexport const last = 1;\n`,
      true,
    );

    // Assert
    expect(copy?.text).toEndWith(`const table = {};\n\n${overloads}`);
  });
});
