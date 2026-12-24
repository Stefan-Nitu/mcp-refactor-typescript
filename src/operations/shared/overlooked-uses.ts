import type {
  BindingPattern,
  Identifier,
  Node,
  SourceFile,
  Statement,
  Symbol as TSSymbol,
  TypeChecker,
} from 'typescript';
import { boundNames, declaredNames, isImport } from './top-level-names.js';
import type { TypeScriptModule } from './typescript-compiler.js';

export interface OverlookedUses {
  /** What the moved code uses of the rest of the file, or of its imports */
  byMoved: string[];
  /** What the rest of the file uses of the moved code, or of the imports */
  byRest: { values: string[]; types: string[] };
  /** Destructuring that stays and declares something the moved code uses */
  patterns: BindingPattern[];
  /** Where the rest of a CommonJS file exports the moved code */
  exportNames: Identifier[];
}

/**
 * TypeScript's refactor finds what the moved code and the rest of the file use
 * of each other, and adds or removes the imports for it. It overlooks two
 * kinds of use:
 *
 * - `{ name }`, in an object or in a list of exports. It takes the name for a
 *   declaration.
 * - A name from `const { name } = …`, which it does not count among the
 *   declarations of a file.
 *
 * In a CommonJS file, it also leaves the moved code without an export when
 * the file it came from has one of that name.
 */
export function findOverlookedUses(
  ts: TypeScriptModule,
  file: SourceFile,
  moving: ReadonlySet<Statement>,
): OverlookedUses {
  const checker = checkerFor(ts, file);
  const byDeclaration = new Map<Node, Statement>();
  for (const statement of file.statements) {
    for (const name of declaredNames(ts, statement)) {
      byDeclaration.set(name.parent, statement);
    }
  }
  /** The statement that declares or imports it, unless it is a local variable */
  const origin = (symbol: TSSymbol | undefined): Statement | undefined =>
    symbol?.declarations
      ?.map(
        (declaration) =>
          byDeclaration.get(declaration) ??
          ts.findAncestor(declaration, ts.isImportDeclaration),
      )
      .find((statement) => statement !== undefined);

  const symbolOf = (node: Node): TSSymbol | undefined => {
    if (ts.isShorthandPropertyAssignment(node.parent)) {
      return checker.getShorthandAssignmentValueSymbol(node.parent);
    }
    return ts.isExportSpecifier(node.parent)
      ? checker.getExportSpecifierLocalTargetSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  };
  const isOverlooked = ({ parent }: Node): boolean =>
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isExportSpecifier(parent) && !parent.propertyName);

  const byMoved = new Set<string>();
  const patterns = new Set<BindingPattern>();
  const visitMoved = (node: Node): void => {
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      const from = origin(symbol);
      if (from && !moving.has(from)) {
        if (isOverlooked(node)) byMoved.add(node.text);
        const pattern = outermostPattern(ts, symbol);
        if (pattern && !isImport(ts, from)) patterns.add(pattern);
      }
    }
    ts.forEachChild(node, visitMoved);
  };

  const values = new Set<string>();
  const types = new Set<string>();
  const exportNames: Identifier[] = [];
  const movedNames = new Set(
    [...moving].flatMap((statement) =>
      declaredNames(ts, statement).map((name) => name.text),
    ),
  );
  /** `exports.name = …` or `module.exports = { name }` */
  const isExportName = ({ parent }: Identifier): boolean =>
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isPropertyAccessExpression(parent) &&
      /^(module\.)?exports$/.test(parent.expression.getText()));

  const visitRest = (node: Node, inPattern: boolean): void => {
    if (
      ts.isIdentifier(node) &&
      movedNames.has(node.text) &&
      isExportName(node)
    ) {
      exportNames.push(node);
    }
    if (ts.isIdentifier(node) && (inPattern || isOverlooked(node))) {
      const symbol = symbolOf(node);
      const from = origin(symbol);
      if (symbol && from && (moving.has(from) || isImport(ts, from))) {
        // An import can be of either, and this file alone does not tell
        const isAlias = (symbol.flags & ts.SymbolFlags.Alias) !== 0;
        const isValue = (symbol.flags & ts.SymbolFlags.Value) !== 0;
        if (isAlias || isValue) values.add(node.text);
        if (isAlias || !isValue) types.add(node.text);
      }
    }
    ts.forEachChild(node, (child) =>
      visitRest(child, inPattern || patterns.has(child as BindingPattern)),
    );
  };

  for (const statement of moving) visitMoved(statement);
  for (const statement of file.statements) {
    if (!moving.has(statement)) visitRest(statement, false);
  }

  return {
    byMoved: [...byMoved],
    byRest: { values: [...values], types: [...types] },
    patterns: [...patterns],
    exportNames,
  };
}

/**
 * Turns a pattern into a list of the names it binds, `{ a, x: [b] }` into
 * `  a,     b   `. It keeps its length, so nothing behind it moves.
 */
export function flatten(ts: TypeScriptModule, pattern: BindingPattern): string {
  const text = pattern.getText();
  const start = pattern.getStart();
  let flat = '';
  for (const name of boundNames(ts, pattern)) {
    const between = text.slice(flat.length, name.getStart() - start);
    const comma = flat.trim() === '' ? -1 : between.indexOf(',');
    flat += between
      .split('')
      .map((char, index) => (index === comma || /\s/.test(char) ? char : ' '))
      .join('');
    flat += name.getText();
  }
  return flat + text.slice(flat.length).replace(/\S/g, ' ');
}

function outermostPattern(
  ts: TypeScriptModule,
  symbol: TSSymbol | undefined,
): BindingPattern | undefined {
  let node: Node | undefined = symbol?.declarations?.[0];
  let pattern: BindingPattern | undefined;
  while (node && ts.isBindingElement(node)) {
    pattern = node.parent;
    node = pattern.parent;
  }
  return pattern;
}

/** Of this file alone, which is enough to tell a local variable from the rest */
function checkerFor(ts: TypeScriptModule, file: SourceFile): TypeChecker {
  return ts
    .createProgram({
      rootNames: [file.fileName],
      options: { allowJs: true, noLib: true, noResolve: true, types: [] },
      host: { ...ts.createCompilerHost({}), getSourceFile: () => file },
    })
    .getTypeChecker();
}
