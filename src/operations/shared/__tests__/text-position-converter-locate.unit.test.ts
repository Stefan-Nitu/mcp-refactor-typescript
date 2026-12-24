import { describe, expect, it } from 'bun:test';
import { TextPositionConverter } from '../text-position-converter.js';

const lines = `import { getUser } from './users.js';

export function load(id: string): string;
export function load(id: number): string;
export function load(id: string | number): string {
  const result = getUser(String(id));
  return \`\${result.name} \${0.1}\`;
}

export class Store {
  size = 1;
  clear() {
    const result = this.size;
    this.size = 0;
    return result;
  }
}

export const total = (store: Store) => {
  store.clear();
  load('1');
  return store.size * 0.2 + 0.2;
};`.split('\n');

/** The selected text, after the position it starts at, or why there is none */
async function select(selection: {
  line?: number;
  endLine?: number;
  text?: string;
}): Promise<string> {
  const found = await new TextPositionConverter().locate(
    '/a.ts',
    lines,
    selection,
  );
  if (!found.success) return found.message;

  const { startLine, startColumn, endLine, endColumn } = found;
  const selected = lines.slice(startLine - 1, endLine);
  selected.push(selected.pop()!.slice(0, endColumn - 1));
  selected[0] = selected[0].slice(startColumn - 1);
  return `${startLine}:${startColumn} ${selected.join('\n')}`;
}

describe('TextPositionConverter.locate', () => {
  describe('without a line', () => {
    it.each([
      ['a declaration at the top level', 'total', '19:14 total'],
      ['the first of several overloads', 'load', '3:17 load'],
      ['a member of a class', 'clear', '12:3 clear'],
      ['a parameter', 'store', '19:23 store'],
      ['an import', 'getUser', '1:10 getUser'],
      ['text that is on one line', '0.2', '22:23 0.2'],
    ])('should find %s', async (_, text, expected) => {
      // Act & Assert
      expect(await select({ text })).toBe(expected);
    });

    it('should take the declaration, not an earlier use on its line', async () => {
      // Act
      const found = await new TextPositionConverter().locate(
        '/a.ts',
        ['log(() => size); const size = 1;'],
        { text: 'size' },
      );

      // Assert
      expect(found).toMatchObject({ startLine: 1, startColumn: 24 });
    });

    it.each([
      ['a name that is declared twice', 'result', 'declared on lines 6 and 13'],
      ['text on several lines', 'this.size', 'on lines 13 and 14'],
    ])('should ask for the line of %s', async (_, text, expected) => {
      // Act & Assert
      expect(await select({ text })).toBe(
        `"${text}" is ${expected} of /a.ts. Pass the line of the one you mean.`,
      );
    });

    it('should say when the text is not in the file', async () => {
      // Act & Assert
      expect(await select({ text: 'gone' })).toBe('"gone" is not in /a.ts.');
    });
  });

  describe('with a line', () => {
    it('should take the text on that line', async () => {
      // Act & Assert - it is declared on another one
      expect(await select({ line: 20, text: 'store' })).toBe('20:3 store');
    });

    it.each([12, 900])(
      'should look elsewhere when it is not on line %d',
      async (line) => {
        // Act & Assert
        expect(await select({ line, text: 'total' })).toBe('19:14 total');
      },
    );

    it('should say where else it is when that is several places', async () => {
      // Act
      const message = await select({ line: 2, text: 'result' });

      // Assert
      expect(message).toStartWith('Text "result" not found on line 2');
      expect(message).toEndWith(
        '"result" is declared on lines 6 and 13 of /a.ts. Pass the line of the one you mean.',
      );
    });
  });

  describe('with an end line', () => {
    it('should take the whole lines, without the space around them', async () => {
      // Act & Assert
      expect(await select({ line: 13, endLine: 14 })).toBe(
        '13:5 const result = this.size;\n    this.size = 0;',
      );
    });

    it.each([
      [14, 13],
      [22, 60],
    ])('should refuse lines %d to %d', async (line, endLine) => {
      // Act & Assert
      expect(await select({ line, endLine })).toBe(
        `Cannot select lines ${line} to ${endLine} of /a.ts, which has 23 lines.`,
      );
    });
  });
});
