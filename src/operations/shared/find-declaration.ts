import { readFile } from 'node:fs/promises';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import { nodeAt, type Position } from './text-offsets.js';
import { loadCompiler } from './typescript-compiler.js';

export interface Place extends Position {
  file: string;
}

/**
 * Where the name at a position is declared. What TypeScript renames depends on
 * the place it is asked for: at a use of the variable in
 * `const { user } = props` it takes the property along, and at the import of a
 * function it does not reach the mocks. So every rename starts from here.
 */
export async function findDeclaration(
  tsServer: TypeScriptServer,
  from: Place,
): Promise<Place> {
  const ts = await loadCompiler();
  const nodeOf = async ({ file, line, offset }: Place) =>
    nodeAt(
      ts,
      ts.createSourceFile(
        file,
        await readFile(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      ),
      { line, offset },
    );

  let place = from;
  let node = await nodeOf(place);
  // A use leads to the import first, and that to the declaration
  for (let step = 0; step < 5 && ts.isIdentifier(node); step++) {
    const { parent } = node;
    // TypeScript takes the property for the declaration of this variable
    if (ts.isBindingElement(parent) && parent.name === node) break;

    if (place !== from) await tsServer.openFile(place.file);
    const definitions =
      (await tsServer.sendRequest<Array<{ file: string; start: Position }>>(
        'definition',
        { file: place.file, line: place.line, offset: place.offset },
      )) ?? [];
    // For a short form in an object, the variable comes before the property
    if (definitions.length !== 1 && !ts.isShorthandPropertyAssignment(parent)) {
      break;
    }
    const [definition] = definitions;
    if (!definition || /\.d\.[cm]?ts$/.test(definition.file)) break;

    const next = { file: definition.file, ...definition.start };
    const declared = await nodeOf(next);
    if (declared.getText() !== node.getText()) break;
    // Asked for the property of { user }, which TypeScript takes for the variable
    if (ts.isShorthandPropertyAssignment(declared.parent)) break;
    place = next;
    node = declared;
  }
  return place;
}
