import { resolve } from 'node:path';
import type { SourceFile, Statement } from 'typescript';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { TSFileEdit } from '../../language-servers/typescript/tsserver-types.js';
import { findHelpers } from './helper-finder.js';
import { findOverlookedUses, flatten } from './overlooked-uses.js';
import { type Position, positionOf, statementAt } from './text-offsets.js';
import { declaredNames } from './top-level-names.js';
import { loadCompiler, type TypeScriptModule } from './typescript-compiler.js';

export interface MoveCopy {
  text: string;
  /** What moves, in `text` */
  range: Record<'startLine' | 'startOffset' | 'endLine' | 'endOffset', number>;
  /** The names of the helpers that move along, in the order they are declared */
  helpers: string[];
  /** Turns the edits for the copy into edits of the files on disk */
  restore(edits: TSFileEdit[]): TSFileEdit[];
}

/**
 * Prepares a copy of the source for tsserver to compute a move on, or returns
 * nothing when it can take the file as it is.
 *
 * TypeScript moves one range of a file. So in the copy, all that moves is
 * blanked out in place and repeated at the end, where it is one range, and
 * everything that stays keeps its position. The copy also spells out the uses
 * that TypeScript overlooks.
 */
export async function copyForMove(
  tsServer: TypeScriptServer,
  filePath: string,
  text: string,
  position: Position,
  includeHelpers: boolean,
): Promise<MoveCopy | undefined> {
  // Our own TypeScript rather than the project's is enough: it looks at the
  // syntax and the scopes of this one file
  const ts = await loadCompiler();
  const file = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const selected = statementAt(file, position);
  if (!selected) return undefined;

  const names = declaredNames(ts, selected).map((name) => name.text);
  const symbol = file.statements.filter(
    (statement) =>
      statement === selected ||
      // Overloads. By itself, TypeScript leaves a type that shares the name
      ((includeHelpers || ts.isFunctionDeclaration(selected)) &&
        declaredNames(ts, statement).some(({ text }) => names.includes(text))),
  );
  const helpers = includeHelpers
    ? await findHelpers(ts, tsServer, filePath, file, symbol)
    : new Set<Statement>();

  const moving = new Set([...symbol, ...helpers]);
  const { byMoved, byRest, patterns, exportNames } = findOverlookedUses(
    ts,
    file,
    moving,
  );
  const isOverlooking = [
    byMoved,
    byRest.values,
    byRest.types,
    patterns,
    exportNames,
  ].some((uses) => uses.length > 0);
  if (!isOverlooking && (!includeHelpers || moving.size === 1)) {
    return undefined;
  }

  const parts = file.statements
    .filter((statement) => moving.has(statement))
    .map((statement) => partOf(ts, file, statement, includeHelpers));

  let rest = text;
  const replace = (start: number, replacement: string): void => {
    rest =
      rest.slice(0, start) +
      replacement +
      rest.slice(start + replacement.length);
  };
  for (const pattern of patterns) {
    replace(pattern.getStart(), flatten(ts, pattern));
  }
  for (const name of exportNames) {
    replace(name.getStart(), '_'.repeat(name.getText().length));
  }
  for (const { start, end } of parts) {
    replace(start, text.slice(start, end).replace(/\S/g, ' '));
  }

  // Neither has a semicolon, or TypeScript can take the file for one that uses
  // them. The first also keeps a comment that stays from being taken for one of
  // the first part
  const usedByRest = `if ([${byRest.values}]${byRest.types.length > 0 ? ` as [${byRest.types}]` : ''}) {}`;
  const usedByMoved =
    byMoved.length > 0 ? `void [${byMoved.join(', ')}]` : undefined;

  const before = `${rest}\n${usedByRest}\n`;
  // TypeScript drops some blank lines between the parts and adds others, but it
  // keeps comments. So one above each part says how many line breaks go there
  const block = parts.map(({ start, end }, index) => {
    const part = text.slice(start, end);
    if (index === 0) return part;
    const above = text.slice(0, start);
    const space = above.slice(above.trimEnd().length);
    const lineBreaks = Math.max(1, space.split('\n').length - 1);
    return `//<gap ${lineBreaks}>\n${part}`;
  });
  const copy =
    before + [...block, ...(usedByMoved ? [usedByMoved] : [])].join('\n');
  const start = positionOf(copy, before.length);
  const end = positionOf(copy, copy.length);

  return {
    text: copy,
    range: {
      startLine: start.line,
      startOffset: start.offset,
      endLine: end.line,
      endOffset: end.offset,
    },
    helpers: file.statements
      .filter((statement) => helpers.has(statement))
      .flatMap((statement) => declaredNames(ts, statement))
      .map((name) => name.text),
    restore: (edits) => {
      let isClean = !usedByMoved;
      const restored = edits.map((edit) => {
        if (resolve(edit.fileName) !== filePath) {
          return {
            ...edit,
            textChanges: edit.textChanges.map((change) => {
              const newText = fillGaps(change.newText);
              const [before, after] = usedByMoved
                ? splitAtLast(newText, usedByMoved)
                : [newText];
              if (after === undefined) return { ...change, newText };
              isClean = true;
              return {
                ...change,
                newText: before + after.replace(/^;?(\r?\n)?/, ''),
              };
            }),
          };
        }
        return {
          ...edit,
          textChanges: [
            ...edit.textChanges.filter(
              (change) => change.start.line < start.line,
            ),
            ...parts.map(({ start, end }) => ({
              start: positionOf(text, start),
              end: positionOf(text, end + text.slice(end).search(/\S|$/)),
              newText: '',
            })),
          ],
        };
      });
      if (!isClean) {
        throw new Error('TypeScript printed the moved code in an unknown way');
      }
      return restored;
    },
  };
}

/** Turns the comments between the parts back into the space they stand for */
function fillGaps(printed: string): string {
  return printed.replace(
    /\s*\/\/<gap (\d+)>(\r?\n)\s*/g,
    (_, count: string, lineBreak: string) => lineBreak.repeat(Number(count)),
  );
}

function splitAtLast(text: string, separator: string): [string, string?] {
  const at = text.lastIndexOf(separator);
  return at < 0
    ? [text]
    : [text.slice(0, at), text.slice(at + separator.length)];
}

/** Where a statement starts and ends with its comments */
function partOf(
  ts: TypeScriptModule,
  file: SourceFile,
  statement: Statement,
  leavesFileComments: boolean,
): { start: number; end: number } {
  let start = statement.getStart();
  const above = ts.getLeadingCommentRanges(file.text, statement.pos) ?? [];
  for (const comment of above.reverse()) {
    // Behind a blank line it is the file's, such as a copyright notice.
    // TypeScript by itself takes that along too
    const between = file.text.slice(comment.end, start);
    if (leavesFileComments && /\n\s*\n/.test(between)) break;
    start = comment.pos;
  }
  const behind = ts.getTrailingCommentRanges(file.text, statement.end);
  return { start, end: behind?.at(-1)?.end ?? statement.end };
}
