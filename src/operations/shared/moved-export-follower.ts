import type {
  BindingName,
  CallExpression,
  DeclarationStatement,
  EntityName,
  ExportDeclaration,
  NamedExports,
  Node,
  ObjectBindingPattern,
  SourceFile,
  Statement,
  StringLiteralLike,
} from 'typescript';
import type { TSTextChange } from '../../language-servers/typescript/tsserver-types.js';
import { wholeWord } from './file-discovery.js';
import { declaredNames } from './top-level-names.js';
import { loadCompiler, type TypeScriptModule } from './typescript-compiler.js';

// What besides an `import` statement can name a module. Few importers have it,
// and parsing 1,000 files to find out took 2 seconds
const OTHER_REFERENCE =
  /\bexport\s*(?:type\s*)?[*{]|\b(?:import|require)\s*\(|@import\b/;

/** What a move took out of the exports of its source, by exported name */
export type MovedExports = ReadonlyMap<string, 'type' | 'value'>;

/** The braces that name each thing taken from a module */
type List = NamedExports | ObjectBindingPattern;

/** What a piece of code takes from a module */
interface Taken {
  names: string[];
  list?: List;
}

function exportsOf(
  ts: TypeScriptModule,
  file: SourceFile,
): Map<string, 'type' | 'value'> {
  const exported = new Map<string, 'type' | 'value'>();
  const add = (name: string, isType: boolean): void => {
    // A constant can share its name with a type, and needs an export of a value
    if (isType && exported.has(name)) return;
    exported.set(name, isType ? 'type' : 'value');
  };

  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      const { exportClause: clause, isTypeOnly } = statement;
      if (!clause || !ts.isNamedExports(clause)) continue;
      for (const element of clause.elements) {
        add(element.name.text, isTypeOnly || element.isTypeOnly);
      }
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      if (!statement.isExportEquals) add('default', false);
      continue;
    }

    if (
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression)
    ) {
      const { left } = statement.expression;
      if (
        ts.isPropertyAccessExpression(left) &&
        /^(module\.)?exports$/.test(left.expression.getText(file))
      ) {
        add(left.name.text, false);
      }
      continue;
    }

    const modifiers = ts.getCombinedModifierFlags(
      statement as DeclarationStatement,
    );
    if (!(modifiers & ts.ModifierFlags.Export)) continue;

    const isType =
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement);
    if (modifiers & ts.ModifierFlags.Default) {
      add('default', isType);
    } else {
      for (const { text } of declaredNames(ts, statement)) add(text, isType);
    }
  }
  return exported;
}

/** What `fileName` exported before a move and does not after it */
export async function movedExports(
  fileName: string,
  before: string,
  after: string,
): Promise<MovedExports> {
  // Our own TypeScript rather than the project's is enough: it only parses
  const ts = await loadCompiler();
  const exportsIn = (text: string) =>
    exportsOf(ts, ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest));

  const moved = exportsIn(before);
  for (const name of exportsIn(after).keys()) moved.delete(name);
  return moved;
}

/**
 * TypeScript's move updates `import` statements, and `require()` at the top of
 * a file. This follows what moved everywhere else a file names the old one: in
 * re-exports, dynamic imports and import types. `paths` are the edits that
 * would lead all of these to the new file. `unclear` has the lines to check by
 * hand, where the code needs both files or does not say what it takes.
 */
export async function followMovedExports(
  fileName: string,
  text: string,
  paths: TSTextChange[],
  moved: MovedExports,
): Promise<{ textChanges: TSTextChange[]; unclear: number[] }> {
  if (!OTHER_REFERENCE.test(text)) return { textChanges: [], unclear: [] };

  // Our own TypeScript rather than the project's is enough: it only parses
  const ts = await loadCompiler();
  const file = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const textChanges: TSTextChange[] = [];
  const unclear: number[] = [];

  const positionOf = (offset: number): TSTextChange['start'] => {
    const { line, character } = file.getLineAndCharacterOfPosition(offset);
    return { line: line + 1, offset: character + 1 };
  };
  const replace = (start: number, end: number, newText: string): void => {
    textChanges.push({
      start: positionOf(start),
      end: positionOf(end),
      newText,
    });
  };
  const insertBelow = (statement: Statement, newText: string): void => {
    const lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    const [indent] = /[ \t]*$/.exec(text.slice(0, statement.getStart())) ?? [];
    // A comment behind the statement stays with it
    const [comment] = /^([ \t]*\/\/.*)?/.exec(text.slice(statement.end)) ?? [];
    const end = statement.end + (comment?.length ?? 0);
    replace(end, end, `${lineBreak}${indent}${newText}`);
  };

  // getChildren() because forEachChild() passes over the types in comments
  const literalAt = (
    offset: number,
    node: Node = file,
  ): StringLiteralLike | undefined => {
    if (ts.isStringLiteralLike(node)) return node;
    for (const child of node.getChildren()) {
      if (offset < child.pos || offset >= child.end) continue;
      const literal = literalAt(offset, child);
      if (literal) return literal;
    }
  };
  const isLeftToTypeScript = ({ parent }: StringLiteralLike): boolean =>
    ts.isImportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isCallExpression(parent) &&
      parent.expression.kind !== ts.SyntaxKind.ImportKeyword &&
      ts.isVariableDeclaration(parent.parent) &&
      parent.parent.parent.parent.parent === file);

  /** The name each element has in the module, or undefined for `...rest` and the like */
  const keysOf = ({ elements }: List): Array<string | undefined> =>
    elements.map((element) => {
      const key = element.propertyName ?? element.name;
      if (ts.isBindingElement(element) && element.dotDotDotToken) return;
      return ts.isIdentifier(key) || ts.isStringLiteral(key)
        ? key.text
        : undefined;
    });
  const takenByList = (list: List): Taken | undefined => {
    const names = keysOf(list).filter((name) => name !== undefined);
    return names.length === list.elements.length ? { names, list } : undefined;
  };

  /** What `scope` takes from a module that it holds as `name` */
  const takenAs = (name: BindingName, scope: Node): Taken | undefined => {
    if (ts.isObjectBindingPattern(name)) return takenByList(name);
    if (!ts.isIdentifier(name)) return undefined;

    const names: string[] = [];
    let isClear = true;
    const visit = (node: Node): void => {
      if (ts.isIdentifier(node) && node.text === name.text && node !== name) {
        const { parent } = node;
        const isMember = ts.isPropertyAccessExpression(parent);
        if (isMember && parent.expression === node) {
          names.push(parent.name.text);
        } else if (
          // The same word in `x.name` or `{ name: 1 }` is something else
          !(isMember || ts.isPropertyAssignment(parent)) ||
          parent.name !== node
        ) {
          isClear = false;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(scope);
    return isClear && names.length > 0 ? { names } : undefined;
  };

  const takenByCall = (call: CallExpression): Taken | undefined => {
    let isPromise = call.expression.kind === ts.SyntaxKind.ImportKeyword;
    let module: Node = call;
    while (
      ts.isAwaitExpression(module.parent) ||
      ts.isParenthesizedExpression(module.parent)
    ) {
      module = module.parent;
      if (ts.isAwaitExpression(module)) isPromise = false;
    }

    const user = module.parent;
    if (ts.isExpressionStatement(user)) return { names: [] };
    if (ts.isPropertyAccessExpression(user)) {
      if (!isPromise) return { names: [user.name.text] };
      if (user.name.text !== 'then' || !ts.isCallExpression(user.parent)) {
        return undefined;
      }
      const [callback] = user.parent.arguments;
      return ts.isFunctionLike(callback) && callback.parameters.length === 1
        ? takenAs(callback.parameters[0].name, callback)
        : undefined;
    }
    if (ts.isVariableDeclaration(user) && !isPromise) {
      const isInBlock = user.parent.flags & ts.NodeFlags.BlockScoped;
      const block = isInBlock && ts.findAncestor(user, ts.isBlock);
      return takenAs(user.name, block || file);
    }
    return undefined;
  };

  /** What the code around the path of the old file takes, if it says so */
  const takenBy = ({ parent }: StringLiteralLike): Taken | undefined => {
    if (ts.isExportDeclaration(parent)) {
      const { exportClause: clause } = parent;
      return clause && ts.isNamedExports(clause)
        ? takenByList(clause)
        : undefined;
    }
    if (ts.isCallExpression(parent)) return takenByCall(parent);
    if (ts.isImportTypeNode(parent.parent)) {
      let name: EntityName | undefined = parent.parent.qualifier;
      while (name && ts.isQualifiedName(name)) name = name.left;
      return name && { names: [name.text] };
    }
    return undefined;
  };

  /** The statement around `list`, when it can be repeated for other names */
  const statementOf = (list: List): Statement | undefined => {
    if (ts.isNamedExports(list)) return list.parent;
    const { parent } = list.parent;
    return ts.isVariableDeclarationList(parent) &&
      parent.declarations.length === 1 &&
      ts.isVariableStatement(parent.parent)
      ? parent.parent
      : undefined;
  };

  const isMoved = (name: string | undefined): boolean =>
    name !== undefined && moved.has(name);

  /** Repeats `statement` for the names that moved, and leaves the others in it */
  const split = (
    statement: Statement,
    list: List,
    literal: StringLiteralLike,
    newPath: string,
  ): void => {
    const { elements } = list;
    const goes = keysOf(list).map(isMoved);
    for (let first = goes.indexOf(true); first !== -1; ) {
      const stays = goes.indexOf(false, first);
      // Each run goes with one of the commas around it
      if (stays !== -1) {
        replace(elements[first].pos, elements[stays].pos, '');
      } else {
        replace(elements[first - 1].end, elements[elements.length - 1].end, '');
      }
      first = stays === -1 ? -1 : goes.indexOf(true, stays);
    }

    const names = elements
      .filter((_, index) => goes[index])
      .map((element) => element.getText());
    insertBelow(
      statement,
      text.slice(statement.getStart(), list.getStart()) +
        `{ ${names.join(', ')} }` +
        text.slice(list.end, literal.getStart() + 1) +
        newPath +
        text.slice(literal.end - 1, statement.end),
    );
  };

  const exported = exportsOf(ts, file);
  /** Exports what `export *` no longer covers, unless something else does */
  const addToStar = (
    statement: ExportDeclaration,
    literal: StringLiteralLike,
    newPath: string,
  ): void => {
    const hasNewFile = file.statements.some(
      (other) =>
        ts.isExportDeclaration(other) &&
        !other.exportClause &&
        (other.moduleSpecifier as StringLiteralLike).text === newPath,
    );
    if (hasNewFile) return;

    const isType = (name: string): boolean => moved.get(name) === 'type';
    const isJavaScript = /\.[cm]?jsx?$/.test(fileName);
    const missing = [...moved.keys()].filter(
      (name) => name !== 'default' && !exported.has(name),
    );
    const names = missing.filter((name) => !(isJavaScript && isType(name)));
    if (names.length < missing.length) {
      unclear.push(positionOf(literal.getStart()).line);
    }
    if (names.length === 0) return;

    const isTypeOnly = statement.isTypeOnly || names.every(isType);
    const list = names.map((name) =>
      isType(name) && !isTypeOnly ? `type ${name}` : name,
    );
    insertBelow(
      statement,
      `export ${isTypeOnly ? 'type ' : ''}{ ${list.join(', ')} } from ` +
        text[literal.getStart()] +
        newPath +
        text.slice(literal.end - 1, statement.end),
    );
  };

  for (const path of paths) {
    const { line, offset } = path.start;
    const literal = literalAt(
      file.getPositionOfLineAndCharacter(line - 1, offset - 1),
    );
    if (!literal || isLeftToTypeScript(literal)) continue;

    const { parent } = literal;
    if (ts.isExportDeclaration(parent) && !parent.exportClause) {
      addToStar(parent, literal, path.newText);
      continue;
    }

    const taken = takenBy(literal);
    if (taken && !taken.names.some(isMoved)) continue;
    if (taken?.names.every(isMoved)) {
      textChanges.push(path);
      continue;
    }

    const statement = taken?.list && statementOf(taken.list);
    if (taken?.list && statement) {
      split(statement, taken.list, literal, path.newText);
    } else if (
      taken ||
      // Other files take from `export * as name` and `{ ...require() }`
      ts.isExportDeclaration(parent) ||
      ts.isSpreadAssignment(parent.parent) ||
      [...moved.keys()].some(
        // Frameworks take the default export without naming it
        (name) => name === 'default' || wholeWord(name).test(text),
      )
    ) {
      unclear.push(line);
    }
  }

  return { textChanges, unclear };
}
