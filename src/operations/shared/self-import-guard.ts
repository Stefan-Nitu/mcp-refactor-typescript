import type { CompilerOptions, DeclarationStatement } from 'typescript';
import type {
  TSFileEdit,
  TSTextChange,
} from '../../language-servers/typescript/tsserver-types.js';
import { loadCompiler } from './typescript-compiler.js';

/**
 * TypeScript decides what the moved code already finds in its destination by
 * value declaration, which an interface or a type alias does not have. So it
 * imports such a type from the destination into the destination itself, and
 * the file no longer compiles (TS2440). TypeScript 5.2 does so for constants
 * as well. Those imports are left out here.
 *
 * `text` is the file before the edit.
 */
export async function dropSelfImports(
  { fileName, textChanges }: TSFileEdit,
  text: string,
  options: CompilerOptions,
): Promise<TSTextChange[]> {
  // Our own TypeScript rather than the project's will do: it parses imports,
  // and resolves a specifier that TypeScript itself has just written
  const ts = await loadCompiler();
  const parse = (code: string) =>
    ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const isThisFile = (specifier: string) =>
    ts.resolveModuleName(specifier, fileName, options, ts.sys).resolvedModule
      ?.resolvedFileName === fileName;

  let declared: Set<string | undefined> | undefined;
  const isDeclared = (name: string) => {
    declared ??= new Set(
      parse(text).statements.flatMap((statement) =>
        ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.map(({ name }) =>
              name.getText(),
            )
          : (statement as DeclarationStatement).name?.text,
      ),
    );
    return declared.has(name);
  };

  return textChanges.flatMap((change) => {
    let { newText } = change;

    for (const statement of [...parse(newText).statements].reverse()) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        !isThisFile(statement.moduleSpecifier.text)
      ) {
        continue;
      }

      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      const names = [
        clause?.name,
        ...(bindings && ts.isNamedImports(bindings)
          ? bindings.elements.map((element) => element.name)
          : [bindings?.name]),
      ].filter((name) => name !== undefined);
      // `import { Config as Settings }` is valid, and the moved code needs it
      if (!names.every((name) => isDeclared(name.text))) continue;

      newText =
        newText.slice(0, statement.getStart()) +
        newText.slice(statement.end).replace(/^\r?\n/, '');
    }

    if (newText === change.newText) return change;
    return newText.trim() ? { ...change, newText } : [];
  });
}
