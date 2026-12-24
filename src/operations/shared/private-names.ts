import type { Declaration, Identifier, SourceFile } from 'typescript';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import { nodeAt, type Position } from './text-offsets.js';
import { loadCompiler, type TypeScriptModule } from './typescript-compiler.js';

/**
 * Whether only the file itself can use the name at a position, because it is
 * declared inside a function, or in a module that does not export it. When in
 * doubt it says no, as for a property, which others can reach in many ways.
 */
export async function isPrivateName(
  tsServer: TypeScriptServer,
  file: string,
  text: string,
  { line, offset }: Position,
): Promise<boolean> {
  const definitions = await tsServer.sendRequest<
    Array<{ file: string; start: Position }>
  >('definition', { file, line, offset });
  if (!definitions?.length) return false;

  const ts = await loadCompiler();
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  return definitions.every((definition) => {
    if (definition.file !== file) return false;
    const node = nodeAt(ts, sourceFile, definition.start);
    return ts.isIdentifier(node) && isDeclaredPrivately(ts, sourceFile, node);
  });
}

/** Whether no other file can reach what is declared with this name */
export function isDeclaredPrivately(
  ts: TypeScriptModule,
  sourceFile: SourceFile,
  name: Identifier,
): boolean {
  const { parent } = name;
  const isInScope =
    ts.isVariableDeclaration(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isInterfaceDeclaration(parent) ||
    ts.isTypeAliasDeclaration(parent) ||
    ts.isEnumDeclaration(parent) ||
    // With a modifier it is a property too
    (ts.isParameter(parent) && !parent.modifiers) ||
    // Without another name, as in { user }, it is a property too
    (ts.isBindingElement(parent) &&
      (parent.propertyName !== undefined ||
        ts.isArrayBindingPattern(parent.parent)));
  if (!isInScope) return false;

  for (let node = parent.parent; node; node = node.parent) {
    if (ts.isFunctionLike(node) || ts.isBlock(node)) return true;
    if (ts.isModuleBlock(node)) return false;
  }

  // In a script, everything at the top level is global
  return ts.isExternalModule(sourceFile) && !isExported(ts, sourceFile, name);
}

/** Whether a file exports what a name at its top level declares */
export function isExported(
  ts: TypeScriptModule,
  sourceFile: SourceFile,
  name: Identifier,
): boolean {
  return (
    (ts.getCombinedModifierFlags(name.parent as Declaration) &
      ts.ModifierFlags.Export) !==
      0 ||
    sourceFile.statements.some(
      (statement) =>
        (ts.isExportAssignment(statement) &&
          ts.isIdentifier(statement.expression) &&
          statement.expression.text === name.text) ||
        (ts.isExportDeclaration(statement) &&
          statement.exportClause &&
          ts.isNamedExports(statement.exportClause) &&
          statement.exportClause.elements.some(
            (element) =>
              (element.propertyName ?? element.name).text === name.text,
          )),
    )
  );
}
