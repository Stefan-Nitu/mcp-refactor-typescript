import { readFile } from 'node:fs/promises';
import type { Node } from 'typescript';
import { loadCompiler } from './typescript-compiler.js';

export type QuoteStyle = 'single' | 'double' | 'auto';

/**
 * The quotes of the first string in the first of `files` that has one. By
 * itself, TypeScript goes by the first import of the file it refactors, and
 * writes double quotes when there is none.
 */
export async function detectQuoteStyle(files: string[]): Promise<QuoteStyle> {
  // Our own TypeScript rather than the project's is enough: it only parses
  const ts = await loadCompiler();

  // A formatter puts JSX attributes and strings that hold a quote in double
  // quotes whatever the style, so neither tells
  const firstQuote = (node: Node): string | undefined => {
    if (ts.isJsxAttribute(node)) return undefined;
    if (ts.isStringLiteral(node) && !/['"]/.test(node.text)) {
      return node.getText().charAt(0);
    }
    return ts.forEachChild(node, firstQuote);
  };

  for (const file of files) {
    const text = await readFile(file, 'utf8').catch(() => '');
    const quote = firstQuote(
      ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
    );
    if (quote) return quote === "'" ? 'single' : 'double';
  }
  return 'auto';
}
