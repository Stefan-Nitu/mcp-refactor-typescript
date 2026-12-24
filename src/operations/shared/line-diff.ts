import type { RefactorResult } from '../../language-servers/typescript/tsserver-client.js';

type Edits = RefactorResult['filesChanged'][number]['edits'];

/** Whole lines with their line breaks, so that each edit can be read by itself */
const linesOf = (text: string): string[] =>
  text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** More lines against lines than this take too long, and too much memory */
const MAX_PAIRS = 4_000_000;

/**
 * The edits that turn `before` into `after`, for a change of which only the
 * result is known. They come last one first, like the edits of tsserver.
 */
export function lineEdits(before: string, after: string): Edits {
  return editsBetween(linesOf(before), linesOf(after), 1);
}

function editsBetween(old: string[], now: string[], firstLine: number): Edits {
  let start = 0;
  while (start < old.length && old[start] === now[start]) start++;
  let tail = 0;
  while (
    tail < Math.min(old.length, now.length) - start &&
    old[old.length - 1 - tail] === now[now.length - 1 - tail]
  ) {
    tail++;
  }
  const a = old.slice(start, old.length - tail);
  const b = now.slice(start, now.length - tail);
  const line = firstLine + start;

  if (a.length * b.length > MAX_PAIRS) {
    const split = commonLine(a, b);
    if (!split) return [{ line, column: 1, old: a.join(''), new: b.join('') }];
    const [i, j] = split;
    return [
      ...editsBetween(a.slice(i), b.slice(j), line + i),
      ...editsBetween(a.slice(0, i), b.slice(0, j), line),
    ];
  }

  // How many lines a and b have in common from i and j on
  const common = Array.from(
    { length: a.length + 1 },
    () => new Uint32Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] =
        a[i] === b[j]
          ? common[i + 1][j + 1] + 1
          : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }

  const edits: Edits = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const [fromOld, fromNew] = [i, j];
    while (
      (i < a.length || j < b.length) &&
      !(i < a.length && j < b.length && a[i] === b[j])
    ) {
      if (
        j >= b.length ||
        (i < a.length && common[i + 1][j] >= common[i][j + 1])
      ) {
        i++;
      } else {
        j++;
      }
    }
    edits.unshift({
      line: line + fromOld,
      column: 1,
      old: a.slice(fromOld, i).join(''),
      new: b.slice(fromNew, j).join(''),
    });
  }
  return edits;
}

/** Where both have a line that is in each only once, near the middle of a */
function commonLine(a: string[], b: string[]): [number, number] | undefined {
  const placesOf = (lines: string[]) => {
    const places = new Map<string, number>();
    lines.forEach((line, index) => {
      places.set(line, places.has(line) ? -1 : index);
    });
    return places;
  };
  const inB = placesOf(b);
  const fromMiddle = (index: number) => Math.abs(index - a.length / 2);
  let found: [number, number] | undefined;
  for (const [line, i] of placesOf(a)) {
    const j = inB.get(line) ?? -1;
    if (i < 0 || j < 0) continue;
    if (!found || fromMiddle(i) < fromMiddle(found[0])) found = [i, j];
  }
  return found;
}

/**
 * Closes the gaps in `after` where it lacks lines of `before`. Removed code had
 * blank lines above and below it, and leaves both behind.
 */
export function closeGaps(before: string, after: string): string {
  const lines = linesOf(after);
  // The lines that follow removed code now. Only blank ones next to them are
  // taken out, so that no code can get lost here
  const gone: number[] = [];
  let shift = 0;
  for (const edit of lineEdits(before, after).reverse()) {
    const added = linesOf(edit.new).length;
    if (added === 0) gone.push(edit.line - 1 + shift);
    shift += added - linesOf(edit.old).length;
  }

  const kept: string[] = [];
  for (let i = 0; i <= lines.length; i++) {
    let end = i;
    while (end < lines.length && lines[end].trim() === '') end++;
    const here = gone.filter((line) => line >= i && line <= end);
    const isAtEdge =
      i === 0 ||
      end === lines.length ||
      /[{([]\s*$/.test(lines[i - 1]) ||
      /^\s*[})\]]/.test(lines[end]);
    let blank = end - i;
    if (here.length > 0) {
      blank = isAtEdge ? 0 : Math.max(here[0] - i, end - here[here.length - 1]);
    }
    kept.push(...lines.slice(i, i + blank), ...lines.slice(end, end + 1));
    i = end;
  }
  return kept.join('');
}
