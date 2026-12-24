import type { Node } from 'typescript';
import type { TypeScriptModule } from './typescript-compiler.js';

/** Whether the function around a range assigns `name`, not counting the range */
export function isAssignedAround(
  ts: TypeScriptModule,
  filePath: string,
  text: string,
  [start, end]: [start: number, end: number],
  name: string,
): boolean {
  const file = ts.createSourceFile(
    filePath,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  let around: Node = file;
  const narrow = (node: Node): void => {
    if (node.getStart() > start || node.end < end) return;
    if (ts.isFunctionLike(node)) around = node;
    ts.forEachChild(node, narrow);
  };
  narrow(file);

  const isAssigned = (node: Node): boolean => {
    if (node.getStart() >= start && node.end <= end) return false;
    const target = assignmentTarget(ts, node);
    return (
      (target !== undefined && names(ts, target, name)) ||
      ts.forEachChild(node, isAssigned) === true
    );
  };
  return isAssigned(around);
}

function assignmentTarget(ts: TypeScriptModule, node: Node): Node | undefined {
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    const isAssignment =
      kind >= ts.SyntaxKind.FirstAssignment &&
      kind <= ts.SyntaxKind.LastAssignment;
    return isAssignment ? node.left : undefined;
  }
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    const isUpdate =
      node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken;
    return isUpdate ? node.operand : undefined;
  }
  return ts.isForInStatement(node) || ts.isForOfStatement(node)
    ? node.initializer
    : undefined;
}

/** Whether an assignment to `target` gives `name` a value: a.b = 1 does not */
function names(ts: TypeScriptModule, target: Node, name: string): boolean {
  if (ts.isIdentifier(target)) return target.text === name;
  if (ts.isPropertyAccessExpression(target)) return false;
  if (ts.isElementAccessExpression(target)) return false;
  return ts.forEachChild(target, (part) => names(ts, part, name)) === true;
}
