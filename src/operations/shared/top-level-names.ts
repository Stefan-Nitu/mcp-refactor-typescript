import type {
  BindingName,
  DeclarationStatement,
  Identifier,
  Statement,
} from 'typescript';
import type { TypeScriptModule } from './typescript-compiler.js';

/** The names that a statement at the top level of a file declares */
export function declaredNames(
  ts: TypeScriptModule,
  statement: Statement,
): Identifier[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap(({ name }) =>
      boundNames(ts, name),
    );
  }
  const { name } = statement as DeclarationStatement;
  return name && ts.isIdentifier(name) ? [name] : [];
}

/** Reads through destructuring patterns */
export function boundNames(
  ts: TypeScriptModule,
  name: BindingName,
): Identifier[] {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) =>
    ts.isBindingElement(element) ? boundNames(ts, element.name) : [],
  );
}

/** What TypeScript takes for an import, and carries over by itself */
export function isImport(ts: TypeScriptModule, statement: Statement): boolean {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.every(
      ({ initializer }) =>
        initializer !== undefined &&
        ts.isCallExpression(initializer) &&
        initializer.expression.getText() === 'require',
    );
  }
  return (
    ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)
  );
}
