import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describeMentions } from '../mentions.js';

describe('describeMentions', () => {
  let root: string;

  async function write(name: string, content: string): Promise<void> {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content, 'utf-8');
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'mentions-')));
    execFileSync('git', ['init', '-q', root]);
    await write('.gitignore', 'node_modules\n');
    await write('README.md', '# Shop\n\n  Call `getUser(id)`: it is fast.\n');
    await write('packages/web/page.ts', 'getUser("1");\ngetUserById();\n');
    await write('node_modules/x/index.js', 'getUser();\n');
    await write('src/loop.ts', 'item;\n'.repeat(11));
    await write('dist/bundle.js', `${'x;'.repeat(200)}minified\n`);
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('should list the lines with the name, in the whole repository', async () => {
    // Act
    const text = await describeMentions(['getUser'], join(root, 'src'));

    // Assert - neither getUserById nor an ignored file
    expect(text).toBe(`

The repository also has "getUser" in these lines. TypeScript does not link them to it, so the name stays there:
  • ${join(root, 'README.md')}:3: Call \`getUser(id)\`: it is fast.
  • ${join(root, 'packages/web/page.ts')}:1: getUser("1");`);
  });

  it('should leave out the files that are known to have it', async () => {
    // Act
    const text = await describeMentions(['getUser'], root, [
      join(root, 'README.md'),
      join(root, 'packages/web/page.ts'),
    ]);

    // Assert
    expect(text).toBe('\n\nNothing else in the repository has "getUser".');
  });

  it('should only count the lines when there are many', async () => {
    // Act
    const text = await describeMentions(['item'], root);

    // Assert
    expect(text).toBe(
      '\n\n11 other lines in the repository have "item", too many to list. TypeScript does not link them to it, so the name stays there.',
    );
  });

  it('should cut a long line short', async () => {
    // Act
    const text = await describeMentions(['minified'], root);

    // Assert
    expect(text.split('\n').at(-1)).toHaveLength(
      `  • ${join(root, 'dist/bundle.js')}:1: `.length + 151,
    );
  });

  it('should search for several names at once', async () => {
    // Act
    const text = await describeMentions(['getUserById', 'minified'], root);

    // Assert
    expect(text).toContain('also has "getUserById" or "minified" in these');
    expect(text).toContain('page.ts:2: getUserById();');
    expect(text).toContain('bundle.js:1: ');
  });

  it('should say nothing outside a repository', async () => {
    // Arrange
    const folder = await mkdtemp(join(tmpdir(), 'no-repository-'));

    // Act
    const text = await describeMentions(['getUser'], folder);

    // Assert
    expect(text).toBe('');
    await rm(folder, { recursive: true });
  });
});
