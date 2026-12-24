import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectQuoteStyle } from '../quote-style.js';

describe('detectQuoteStyle', () => {
  let workspace: string;

  /** Writes each text to a file of its own and detects the style from them in order */
  async function detect(...texts: string[]): Promise<string> {
    const files = texts.map((_, index) => join(workspace, `${index}.tsx`));
    await Promise.all(
      texts.map((text, index) => writeFile(files[index], text, 'utf-8')),
    );
    return detectQuoteStyle(files);
  }

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'quotes-'));
  });

  afterEach(() => rm(workspace, { recursive: true, force: true }));

  it('should follow the first string', async () => {
    expect(await detect("import a from './a';\n")).toBe('single');
    expect(await detect('import a from "./a";\n')).toBe('double');
  });

  it('should go on to the next file when one has no strings', async () => {
    expect(await detect('export const a = 1;\n', "import './b';\n")).toBe(
      'single',
    );
  });

  it('should skip quotes that say nothing about the style', async () => {
    // A formatter keeps JSX attributes and strings with a quote in double quotes
    const text = `// "comment"
const element = <a href="/">Home</a>;
const message = "Can't parse";
const style = 'this one';
`;

    expect(await detect(text)).toBe('single');
  });

  it('should leave it to TypeScript when no file has a string', async () => {
    expect(await detect('export const a = 1;\n')).toBe('auto');
  });
});
