import type { Declaration, Node } from 'typescript';
import { type Position as Place, positionOf } from './text-offsets.js';
import { declaredNames } from './top-level-names.js';
import { loadCompiler } from './typescript-compiler.js';

interface Position {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

/** What a caller points at: `text`, or the lines up to and including `endLine` */
export interface Selection {
  line?: number;
  endLine?: number;
  text?: string;
}

export type PositionResult =
  | ({ success: true } & Position)
  | { success: false; message: string };

// TypeScript names may contain any Unicode letter, so an ASCII class would let
// `x` match inside `Δx`. JavaScript also allows `$`, which ID_Continue omits.
const STARTS_WITH_IDENTIFIER_CHAR = /^[\p{ID_Continue}$]/u;
const ENDS_WITH_IDENTIFIER_CHAR = /[\p{ID_Continue}$]$/u;

export class TextPositionConverter {
  /**
   * Finds a selection. Without a line, or with one the text is not on, as when
   * an earlier edit moved it, the text counts where the file declares it, or
   * else where it is at all, unless that is more than one place.
   */
  async locate(
    filePath: string,
    lines: string[],
    { line, endLine, text = '' }: Selection,
  ): Promise<PositionResult> {
    if (line !== undefined && endLine !== undefined) {
      if (line > endLine || endLine > lines.length) {
        return {
          success: false,
          message: `Cannot select lines ${line} to ${endLine} of ${filePath}, which has ${lines.length} lines.`,
        };
      }
      return {
        success: true,
        startLine: line,
        startColumn: lines[line - 1].search(/\S|$/) + 1,
        endLine,
        endColumn: lines[endLine - 1].trimEnd().length + 1,
      };
    }

    const onLine =
      line === undefined ? null : this.findTextPosition(lines, line, text);
    if (onLine?.success) return onLine;

    const declared = await declarationsOf(filePath, lines.join('\n'), text);
    const places =
      declared.length > 0
        ? declared
        : lines.flatMap((_, index) => {
            const found = this.findTextPosition(lines, index + 1, text);
            return found.success
              ? [{ line: found.startLine, offset: found.startColumn }]
              : [];
          });
    if (places.length === 1) {
      const [place] = places;
      return {
        success: true,
        startLine: place.line,
        startColumn: place.offset,
        endLine: place.line,
        endColumn: place.offset + text.length,
      };
    }

    const reason =
      places.length === 0
        ? `"${text}" is not in ${filePath}.`
        : `"${text}" is ${declared.length > 0 ? 'declared ' : ''}on lines ${new Intl.ListFormat('en').format(places.map((place) => String(place.line)))} of ${filePath}. Pass the line of the one you mean.`;
    return {
      success: false,
      message: onLine ? `${onLine.message}\n\n${reason}` : reason,
    };
  }

  findTextPosition(
    lines: string[],
    line: number,
    text: string,
  ): PositionResult {
    const lineIndex = line - 1;

    if (lineIndex < 0 || lineIndex >= lines.length) {
      return {
        success: false,
        message: `Line ${line} is out of range (file has ${lines.length} lines)`,
      };
    }

    const lineContent = lines[lineIndex];
    let textIndex = lineContent.indexOf(text);

    if (textIndex === -1) {
      return {
        success: false,
        message: `Text "${text}" not found on line ${line}

Line content: ${lineContent}

Try:
  1. Check the text matches exactly (case-sensitive)
  2. Ensure you're on the correct line`,
      };
    }

    while (
      textIndex !== -1 &&
      this.isPartOfLongerIdentifier(lineContent, textIndex, text)
    ) {
      textIndex = lineContent.indexOf(text, textIndex + 1);
    }

    if (textIndex === -1) {
      return {
        success: false,
        message: `Text "${text}" only appears as part of a longer identifier on line ${line}

Line content: ${lineContent}

Try:
  1. Use the whole identifier, not part of it
  2. Ensure you're on the correct line`,
      };
    }

    return {
      success: true,
      startLine: line,
      startColumn: textIndex + 1,
      endLine: line,
      endColumn: textIndex + text.length + 1,
    };
  }

  /**
   * Only an end of `text` that is itself an identifier character can run into
   * a neighbour, so a selection such as `(a, b)` still matches right after `add`
   */
  private isPartOfLongerIdentifier(
    lineContent: string,
    index: number,
    text: string,
  ): boolean {
    const joinsPrevious =
      STARTS_WITH_IDENTIFIER_CHAR.test(text) &&
      ENDS_WITH_IDENTIFIER_CHAR.test(lineContent.slice(0, index));
    const joinsNext =
      ENDS_WITH_IDENTIFIER_CHAR.test(text) &&
      STARTS_WITH_IDENTIFIER_CHAR.test(lineContent.slice(index + text.length));
    return joinsPrevious || joinsNext;
  }
}

/** Where `name` is declared: first at the top level, or else on each line */
async function declarationsOf(
  filePath: string,
  text: string,
  name: string,
): Promise<Place[]> {
  const ts = await loadCompiler();
  const file = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const placeOf = (node: Node) => positionOf(text, node.getStart());

  // Overloads, and a type with the name of a constant, are one symbol
  const atTopLevel = file.statements
    .flatMap((statement) => declaredNames(ts, statement))
    .find((declared) => declared.text === name);
  if (atTopLevel) return [placeOf(atTopLevel)];

  // The name in { user } or export { user } only counts when nothing else has it
  const declared = new Map<number, Place>();
  const mentioned = new Map<number, Place>();
  const visit = (node: Node): void => {
    const isDeclared =
      ts.isIdentifier(node) &&
      node.text === name &&
      // A name that is read, as in a.b, is no declaration
      !ts.isPropertyAccessExpression(node.parent) &&
      ts.getNameOfDeclaration(node.parent as Declaration) === node;
    if (isDeclared) {
      const place = placeOf(node);
      const isMention =
        ts.isObjectLiteralElement(node.parent) ||
        ts.isExportSpecifier(node.parent);
      const places = isMention ? mentioned : declared;
      if (!places.has(place.line)) places.set(place.line, place);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...(declared.size > 0 ? declared : mentioned).values()];
}
