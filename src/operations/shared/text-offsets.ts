import type { SourceFile, Statement } from 'typescript';
import type { TSTextChange } from '../../language-servers/typescript/tsserver-types.js';

/** A line and an offset in it, both from 1, as tsserver gives them */
export type Position = TSTextChange['start'];

const offsetOf = (text: string, { line, offset }: Position): number =>
  text
    .split('\n')
    .slice(0, line - 1)
    .reduce((sum, { length }) => sum + length + 1, offset - 1);

export const positionOf = (text: string, offset: number): Position => {
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length, offset: lines[lines.length - 1].length + 1 };
};

/** The top-level statement at a position, with the comments above it */
export const statementAt = (
  file: SourceFile,
  position: Position,
): Statement | undefined => {
  const at = offsetOf(file.text, position);
  return file.statements.find(({ pos, end }) => pos <= at && at < end);
};
