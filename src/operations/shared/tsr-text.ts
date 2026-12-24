import { posix } from 'node:path';
import type { Node, StringLiteralLike } from 'typescript';
import {
  initializerMayHaveSideEffects,
  mayHaveSideEffects,
} from './side-effect-guard.js';
import { boundNames } from './top-level-names.js';
import type { TypeScriptModule } from './typescript-compiler.js';

/** A value that nothing uses, left because the call it comes from may matter */
export interface KeptValue {
  name: string;
  line: number;
}

/** Calls that run or read a file, or put its path together */
const TAKES_FILE =
  /(?:exec|file|fork|join|load|open|read|resolve|run|spawn|url|worker)\w*$/i;

const SOURCE_PATHS = /[\w@./-]+\.[cm]?[jt]sx?\b/g;

/** One of these calls stands in for a module, and does not load it by itself */
const MOCK_CALL = /^(?:jest|mock|vi|vitest)\b/;

/**
 * What tsr gets to read instead of a file, so that it leaves what it would take
 * for unused:
 * - a value that comes from a call, as `const server = app.listen(3000)` does
 *   more than give a value. It gets a use
 * - a file that is loaded in a way tsr does not follow: with require('./x'),
 *   new URL('./x.ts', import.meta.url), spawn('node', ['src/x.js']) or
 *   import('./x').Type. It gets an import
 *
 * `restore` takes all that out of the text that tsr makes of it, and says which
 * of the values nothing uses.
 */
export function textForTsr(
  ts: TypeScriptModule,
  path: string,
  text: string,
  root: string,
): {
  text: string;
  restore: (changed: string) => { text: string; kept: KeptValue[] };
} {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const insertions: Array<{ start: number; end: number; added: string }> = [];
  const originals = new Map<string, string>();
  const inside: KeptValue[] = [];
  const exported: Array<{ values: KeptValue[]; place: string }> = [];
  const byDefault: Array<{ value: KeptValue; added: string }> = [];
  const loaded = new Set<string>();

  const mark = () => `/*for tsr ${insertions.length}*/`;
  const insert = (start: number, added: string, original = ''): void => {
    insertions.push({ start, end: start + original.length, added });
    originals.set(added, original);
  };
  const valueAt = (node: Node, name: string): KeptValue => ({
    name,
    line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1,
  });

  const visit = (node: Node): void => {
    if (ts.isVariableStatement(node)) {
      const values: KeptValue[] = [];
      for (const declaration of node.declarationList.declarations) {
        const [name] = boundNames(ts, declaration.name);
        if (!name || !initializerMayHaveSideEffects(ts, declaration)) continue;
        insert(node.end, `;void ${name.text}${mark()};`);
        values.push(valueAt(name, name.text));
      }
      const isExported = node.modifiers?.some(
        ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
      );
      if (!isExported) {
        inside.push(...values);
      } else if (values.length > 0) {
        const place = mark();
        insertions.push({
          start: node.getStart(),
          end: node.getStart(),
          added: place,
        });
        exported.push({ values, place });
      }
    } else if (ts.isPropertyDeclaration(node)) {
      const { name } = node;
      const flags = ts.getCombinedModifierFlags(node);
      const isPrivate =
        ts.isPrivateIdentifier(name) ||
        (ts.isIdentifier(name) && flags & ts.ModifierFlags.Private);
      if (isPrivate && initializerMayHaveSideEffects(ts, node)) {
        const modifier = flags & ts.ModifierFlags.Static ? 'static' : '';
        insert(
          node.end,
          `;${modifier}['${name.text}'](){void this.${name.text}${mark()}}`,
        );
        inside.push(valueAt(node, name.text));
      }
    } else if (ts.isExportAssignment(node)) {
      const start = node.getStart();
      const { expression } = node;
      const keywords = text.slice(start, expression.getStart());
      if (
        /^export default\s/.test(keywords) &&
        mayHaveSideEffects(ts, expression)
      ) {
        insert(start, `const exportedByDefault = ${mark()}`, keywords);
        insert(node.end, `;void exportedByDefault${mark()};`);
        const added = `export default exportedByDefault${mark()};`;
        insert(node.end, added);
        byDefault.push({ value: valueAt(node, 'default'), added });
      }
    } else if (ts.isStringLiteralLike(node) && isPathOfFile(ts, node)) {
      loaded.add(node.text);
    }
    for (const found of pathsInCall(ts, node)) {
      // From the root of the project, or from the folder of the file
      loaded.add(posix.join(root, found)).add(`./${found}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const specifier of loaded) {
    insert(text.length, `;import(${JSON.stringify(specifier)})${mark()};`);
  }

  let prepared = '';
  let position = 0;
  insertions.sort((a, b) => a.start - b.start);
  for (const { start, end, added } of insertions) {
    prepared += text.slice(position, start) + added;
    position = end;
  }

  return {
    text: prepared + text.slice(position),
    restore: (changed) => {
      let restored = changed;
      for (const [added, original] of originals) {
        restored = restored.replace(added, () => original);
      }

      const names = namesIn(ts, path, restored);
      const isOnlyDeclared = ({ name }: KeptValue) => names.get(name) === 1;
      const kept = inside.filter(isOnlyDeclared);
      kept.push(
        ...byDefault
          .filter(({ added }) => !changed.includes(added))
          .map(({ value }) => value),
      );
      for (const { values, place } of exported) {
        const isUsedElsewhere = restored.includes(`${place}export `);
        const unused = isUsedElsewhere ? [] : values.filter(isOnlyDeclared);
        kept.push(...unused);
        // What nothing uses gets back the keyword that tsr has taken, as it
        // would be an error with noUnusedLocals without it
        restored = restored.replace(
          place,
          unused.length === values.length ? 'export ' : '',
        );
      }
      return { text: restored, kept: kept.sort((a, b) => a.line - b.line) };
    },
  };
}

/** Whether a string is the path of a file that tsr would not see in use */
function isPathOfFile(ts: TypeScriptModule, node: StringLiteralLike): boolean {
  const { parent } = node;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
    return false;
  }
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression.getText();
    // tsr follows import() as well, but not with a template string
    if (callee === 'import') return !ts.isStringLiteral(node);
    if (/^require\b/.test(callee)) return true;
    if (MOCK_CALL.test(callee)) return false;
  }
  return (
    /^\.\.?\//.test(node.text) ||
    ts.isExternalModuleReference(parent) ||
    ts.isImportTypeNode(parent.parent)
  );
}

/** The source files that a call or a shell command such as $`bun x.ts` names */
function pathsInCall(ts: TypeScriptModule, node: Node): string[] {
  let text = '';
  if (ts.isTaggedTemplateExpression(node) && /\$$/.test(node.tag.getText())) {
    text = node.template.getText();
  } else if (
    (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
    TAKES_FILE.test(node.expression.getText())
  ) {
    const strings = (node.arguments ?? [])
      .flatMap((argument) =>
        ts.isArrayLiteralExpression(argument)
          ? [...argument.elements]
          : [argument],
      )
      .filter((argument) => ts.isStringLiteralLike(argument))
      .map((argument) => argument.text);
    // Each by itself, and together as in join(__dirname, 'jobs', 'worker.js')
    text = `${strings.join(' ')} ${strings.join('/')}`;
  }
  return text.match(SOURCE_PATHS) ?? [];
}

/** How often a file has each name */
function namesIn(
  ts: TypeScriptModule,
  path: string,
  text: string,
): Map<string, number> {
  const names = new Map<string, number>();
  const visit = (node: Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      names.set(node.text, (names.get(node.text) ?? 0) + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  return names;
}
