import type { TSTextChange } from '../../language-servers/typescript/tsserver-types.js';

interface FileEdit {
  line: number;
  column?: number;
  old: string;
  new: string;
}

interface FileChanges {
  file: string;
  path: string;
  edits: FileEdit[];
}

/**
 * tsserver can put the end of a file that ends in a line break past that break
 * on the last line. Here that is the start of the empty line after it, unless
 * there is none: to a file without statements, it adds code one past the end.
 */
function toIndexes(
  lines: string[],
  { line, offset }: TSTextChange['start'],
): [line: number, column: number] {
  return line < lines.length && offset > lines[line - 1].length + 1
    ? [line, 0]
    : [line - 1, offset - 1];
}

/**
 * TypeScript writes an empty block or list as { }, also where the code has {}.
 * Code that has both keeps what TypeScript makes of it.
 */
export function keepEmptyBraces(
  source: string,
  changes: TSTextChange[],
): TSTextChange[] {
  if (source.includes('{ }')) return changes;
  return changes.map((change) => ({
    ...change,
    newText: change.newText.replaceAll('{ }', '{}'),
  }));
}

export class EditApplicator {
  sortEdits(changes: TSTextChange[]): TSTextChange[] {
    return changes
      .map((change, index) => ({ change, index }))
      .sort((a, b) => {
        if (b.change.start.line !== a.change.start.line) {
          return b.change.start.line - a.change.start.line;
        }
        if (b.change.start.offset !== a.change.start.offset) {
          return b.change.start.offset - a.change.start.offset;
        }
        // Same start: the wider edit goes first, so an insertion anchored at
        // that point is not swallowed by the range removed from under it.
        // move_to_file relies on this - it adds the import for the departing
        // symbol at the very position it deletes the declaration from.
        if (b.change.end.line !== a.change.end.line) {
          return b.change.end.line - a.change.end.line;
        }
        if (b.change.end.offset !== a.change.end.offset) {
          return b.change.end.offset - a.change.end.offset;
        }
        // Identical range: each insertion pushes the previous one along, so
        // applying them backwards is what leaves them in the order given
        return b.index - a.index;
      })
      .map(({ change }) => change);
  }

  applyEdits(lines: string[], changes: TSTextChange[]): string[] {
    const result = [...lines];

    for (const change of changes) {
      const [startLine, startOffset] = toIndexes(lines, change.start);
      const [endLine, endOffset] = toIndexes(lines, change.end);

      if (startLine === endLine) {
        result[startLine] =
          result[startLine].substring(0, startOffset) +
          change.newText +
          result[startLine].substring(endOffset);
      } else {
        const before = result[startLine].substring(0, startOffset);
        const after = result[endLine].substring(endOffset);
        result.splice(
          startLine,
          endLine - startLine + 1,
          before + change.newText + after,
        );
      }
    }

    return result;
  }

  buildFileChanges(
    originalLines: string[],
    changes: TSTextChange[],
    filePath: string,
  ): FileChanges {
    const edits: FileEdit[] = [];

    for (const change of changes) {
      const [startLine, startOffset] = toIndexes(originalLines, change.start);
      const [endLine, endOffset] = toIndexes(originalLines, change.end);

      const oldText =
        startLine === endLine
          ? originalLines[startLine].substring(startOffset, endOffset)
          : this.extractMultiLineText(
              originalLines,
              startLine,
              startOffset,
              endLine,
              endOffset,
            );

      edits.push({
        line: startLine + 1,
        column: startOffset + 1,
        old: oldText,
        new: change.newText,
      });
    }

    return {
      file: filePath.split('/').pop() || filePath,
      path: filePath,
      edits,
    };
  }

  private extractMultiLineText(
    lines: string[],
    startLine: number,
    startOffset: number,
    endLine: number,
    endOffset: number,
  ): string {
    const parts: string[] = [];

    for (let i = startLine; i <= endLine; i++) {
      if (i === startLine) {
        parts.push(lines[i].substring(startOffset));
      } else if (i === endLine) {
        parts.push(lines[i].substring(0, endOffset));
      } else {
        parts.push(lines[i]);
      }
    }

    return parts.join('\n');
  }
}
