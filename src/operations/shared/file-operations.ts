import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/** A file as it was before an operation changed or moved it */
interface OldFile {
  path: string;
  text: string;
}

export class FileOperations {
  /**
   * What the files changed since this was last cleared were before, by the path
   * they have now, for the type check. A new file was nothing.
   */
  readonly changed = new Map<string, OldFile | null>();

  async readLines(filePath: string): Promise<string[]> {
    const content = await readFile(filePath, 'utf8');
    return content.split('\n');
  }

  async writeLines(filePath: string, lines: string[]): Promise<void> {
    if (!this.changed.has(filePath)) {
      const text = await readFile(filePath, 'utf8').catch(() => null);
      this.changed.set(
        filePath,
        text === null ? null : { path: filePath, text },
      );
    }
    const content = lines.join('\n');
    await writeFile(filePath, content, 'utf8');
  }

  async move(sourcePath: string, destinationPath: string): Promise<void> {
    const old = this.changed.get(sourcePath) ?? {
      path: sourcePath,
      text: await readFile(sourcePath, 'utf8'),
    };
    await mkdir(dirname(destinationPath), { recursive: true });
    await rename(sourcePath, destinationPath);
    this.changed.delete(sourcePath);
    this.changed.set(destinationPath, old);
  }

  async remove(filePath: string): Promise<void> {
    const text = await readFile(filePath, 'utf8');
    await rm(filePath);
    this.changed.set(
      filePath,
      this.changed.get(filePath) ?? { path: filePath, text },
    );
  }

  resolvePath(filePath: string): string {
    return resolve(filePath);
  }
}
