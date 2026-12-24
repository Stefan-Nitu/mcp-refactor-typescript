import type { BindingElement, Node } from 'typescript';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type {
  TSRenameLoc,
  TSRenameResponse,
  TSTextChange,
} from '../../language-servers/typescript/tsserver-types.js';
import type { Place } from './find-declaration.js';
import { nodeAt } from './text-offsets.js';
import { loadCompiler, type TypeScriptModule } from './typescript-compiler.js';

interface RenameEdits {
  info: TSRenameResponse['info'];
  files: Array<{ file: string; changes: TSTextChange[] }>;
}

/** A property and a variable in one, such as { user }, as aliases spell it out */
const isShortForm = ({ prefixText, suffixText }: TSRenameLoc): boolean =>
  prefixText?.endsWith(': ') === true || suffixText?.startsWith(': ') === true;

const keyOf = ({ start }: TSRenameLoc) => `${start.line}:${start.offset}`;

/**
 * What a rename changes in each file. tsserver can compute it in two ways, and
 * neither is right by itself:
 * - Without aliases it gives both halves of { user } the new name, also when
 *   only the variable or only the property has it.
 * - With aliases it writes { user: account }, but `export { account as user }`
 *   too, and does not reach the files that import from there.
 * So this takes every place from the first, and the short forms from the second.
 */
export async function findRenameEdits(
  tsServer: TypeScriptServer,
  at: Place,
  name: string,
  readText: (file: string) => Promise<string>,
): Promise<RenameEdits | null> {
  const ask = async (withAliases: boolean, place = at) => {
    await tsServer.sendRequest('configure', {
      preferences: { providePrefixAndSuffixTextForRename: withAliases },
    });
    return tsServer.sendRequest<TSRenameResponse>('rename', {
      ...place,
      findInComments: false,
      findInStrings: false,
    });
  };
  const aliased = await ask(true);
  const plain = await ask(false);
  if (!plain?.locs) return null;

  const locsWithAliases = new Map(
    aliased?.locs?.map(({ file, locs }) => [
      file,
      new Map(locs.map((loc) => [keyOf(loc), loc])),
    ]),
  );
  const change = ({ start, end }: TSRenameLoc, newText = name) => ({
    start,
    end,
    newText,
  });
  const spellOut = ({ prefixText = '', suffixText = '' }: TSRenameLoc) =>
    `${prefixText}${name}${suffixText}`;

  // Asked for one half of a short form, such as a variable from { name } = user
  const target = locsWithAliases.get(at.file)?.get(`${at.line}:${at.offset}`);
  if (aliased && target && isShortForm(target)) {
    return {
      info: aliased.info,
      files: aliased.locs.map(({ file, locs }) => ({
        file,
        changes: locs.map((loc) => change(loc, spellOut(loc))),
      })),
    };
  }

  const ts = await loadCompiler();
  const files: RenameEdits['files'] = [];
  for (const { file, locs } of plain.locs) {
    const known = locsWithAliases.get(file) ?? new Map<string, TSRenameLoc>();
    const changes = new Map(
      locs.map((loc) => {
        const withAlias = known.get(keyOf(loc));
        return [
          keyOf(loc),
          change(
            loc,
            withAlias && isShortForm(withAlias) ? spellOut(withAlias) : name,
          ),
        ];
      }),
    );
    // Behind a re-export only the first way gives places, and where a property
    // leaves its short form it also gives uses of the variable
    const needsLook = locs.some((loc) => {
      const withAlias = known.get(keyOf(loc));
      return !withAlias || withAlias.suffixText?.startsWith(': ');
    });
    if (needsLook) {
      const sourceFile = ts.createSourceFile(
        file,
        await readText(file),
        ts.ScriptTarget.Latest,
        true,
      );
      const places = locs.map((loc) => ({
        loc,
        node: nodeAt(ts, sourceFile, loc.start),
      }));
      // The variable has the new name when its declaration or import is among
      // the places; or else the property has, as in a mock
      const isVariable = places.some(
        ({ node: { parent } }) =>
          ts.isImportSpecifier(parent) ||
          ts.isVariableDeclaration(parent) ||
          ts.isFunctionDeclaration(parent),
      );
      for (const { loc, node } of places) {
        const { parent } = node;
        const old = node.getText();
        if (
          ts.isShorthandPropertyAssignment(parent) &&
          !known.has(keyOf(loc))
        ) {
          changes.set(
            keyOf(loc),
            change(loc, isVariable ? `${old}: ${name}` : `${name}: ${old}`),
          );
        }
        if (!isShortBinding(ts, node)) continue;

        const scope = scopeOf(ts, parent);
        if (
          ts.getCombinedModifierFlags(parent as BindingElement) &
          ts.ModifierFlags.Export
        ) {
          // Its importers get the new name too, so the variable has to. Without
          // aliases some of its uses in this file are missing
          const variable = await ask(true, { file, ...loc.start });
          const own = variable?.locs.find((found) => found.file === file);
          for (const use of own?.locs ?? []) {
            changes.set(
              keyOf(use),
              change(use, isShortForm(use) ? spellOut(use) : name),
            );
          }
          changes.set(keyOf(loc), change(loc));
          continue;
        }

        // The property leaves the short form, so the variable keeps its name
        changes.set(keyOf(loc), change(loc, `${name}: ${old}`));
        for (const other of places) {
          if (isUse(ts, other.node) && isInside(other.node, scope)) {
            changes.delete(keyOf(other.loc));
          }
        }
      }
    }
    files.push({ file, changes: [...changes.values()] });
  }
  return { info: plain.info, files };
}

const isShortBinding = (ts: TypeScriptModule, { parent }: Node): boolean =>
  ts.isBindingElement(parent) &&
  !parent.propertyName &&
  ts.isObjectBindingPattern(parent.parent);

/** The part of the file in which a destructured variable can be used */
const scopeOf = (ts: TypeScriptModule, binding: Node): Node | undefined =>
  ts.findAncestor(
    binding,
    (node) =>
      ts.isSourceFile(node) ||
      ts.isBlock(node) ||
      ts.isModuleBlock(node) ||
      ts.isCaseBlock(node) ||
      ts.isCatchClause(node) ||
      ts.isFunctionLike(node) ||
      ts.isIterationStatement(node, false),
  );

const isInside = (node: Node, scope: Node | undefined): boolean =>
  scope !== undefined && scope.pos <= node.pos && node.end <= scope.end;

/** Whether a name stands for a variable, rather than being that of a property */
function isUse(ts: TypeScriptModule, node: Node): boolean {
  const { parent } = node;
  const { name, propertyName } = parent as Partial<BindingElement>;
  // As in the types users.getUser and import('./users').getUser
  const isInType =
    (ts.isQualifiedName(parent) && parent.right === node) ||
    ts.isImportTypeNode(parent);
  return name !== node && propertyName !== node && !isInType;
}
