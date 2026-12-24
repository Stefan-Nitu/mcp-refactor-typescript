import type { RefactorResult } from '../../language-servers/typescript/tsserver-client.js';

/** Leaves out the edits when there are too many for one answer */
export function summarize(
  filesChanged: RefactorResult['filesChanged'],
): RefactorResult['filesChanged'] {
  const size = filesChanged
    .flatMap(({ edits }) => edits)
    .reduce((sum, edit) => sum + edit.old.length + edit.new.length, 0);
  if (filesChanged.length <= 20 && size <= 20_000) return filesChanged;
  return filesChanged.slice(0, 20).map(({ file, path }) => ({
    file,
    path,
    edits: [{ line: 1, old: '', new: '(details omitted)' }],
  }));
}
