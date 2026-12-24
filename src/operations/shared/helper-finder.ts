import { resolve } from 'node:path';
import type { Node, SourceFile, Statement } from 'typescript';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { TSReferencesResponse } from '../../language-servers/typescript/tsserver-types.js';
import { positionOf, statementAt } from './text-offsets.js';
import { declaredNames, isImport } from './top-level-names.js';
import type { TypeScriptModule } from './typescript-compiler.js';

/**
 * Finds the declarations that only the `symbol` uses, itself or through
 * another. The symbol has more than one statement when it has overloads, or
 * when a type shares the name of a constant.
 */
export async function findHelpers(
  ts: TypeScriptModule,
  tsServer: TypeScriptServer,
  filePath: string,
  file: SourceFile,
  symbol: Statement[],
): Promise<Set<Statement>> {
  const declarations = new Map<string, Statement[]>();
  for (const statement of file.statements) {
    if (isImport(ts, statement)) continue;
    for (const { text: name } of declaredNames(ts, statement)) {
      declarations.set(name, [...(declarations.get(name) ?? []), statement]);
    }
  }

  // A Set also iterates over what is added to it on the way
  const moving = new Set(symbol);
  const addUsed = (node: Node): void => {
    if (ts.isIdentifier(node)) {
      for (const used of declarations.get(node.text) ?? []) moving.add(used);
    }
    ts.forEachChild(node, addUsed);
  };
  for (const statement of moving) addUsed(statement);

  // A name can also be a property or a local variable, and other files can use
  // it. tsserver knows which statements really do; undefined is another file
  const users = new Map<Statement, Set<Statement | undefined>>();
  for (const helper of moving) {
    if (symbol.includes(helper)) continue;
    const usedBy = new Set<Statement | undefined>();
    for (const name of declaredNames(ts, helper)) {
      const found = await tsServer.sendRequest<TSReferencesResponse>(
        'references',
        { file: filePath, ...positionOf(file.text, name.getStart()) },
      );
      for (const ref of found?.refs ?? []) {
        usedBy.add(
          resolve(ref.file) === filePath
            ? statementAt(file, ref.start)
            : undefined,
        );
      }
    }
    usedBy.delete(helper);
    users.set(helper, usedBy);
  }

  // Again after each one that stays, as what only it uses then stays as well
  let size: number;
  do {
    size = moving.size;
    for (const [helper, usedBy] of users) {
      const moves = [...usedBy].every((user) => user && moving.has(user));
      if (!moves || usedBy.size === 0) moving.delete(helper);
    }
  } while (moving.size < size);

  for (const statement of symbol) moving.delete(statement);
  return moving;
}
