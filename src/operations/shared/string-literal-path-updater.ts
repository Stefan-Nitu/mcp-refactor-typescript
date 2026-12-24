/**
 * Updates string literal paths when files are renamed/moved
 * Finds all string literals matching the old path and updates them
 * More robust than pattern matching - catches mocks, requires, dynamic imports, etc.
 */

import { dirname, relative } from 'node:path';

// Without .js, './service' may just as well be a link or a folder, so it only
// counts as a module where one of these calls expects it
const MODULE_CALL =
  /\b(?:import|require|(?:jest|mock|require|vi|vitest)\.\w+)\s*(?:<(?:[^()]|\([^()]*\))*>)?\(\s*$/;

function withoutExtension(path: string): string {
  return path.replace(/\.[cm]?[jt]sx?$/, '');
}

export class StringLiteralPathUpdater {
  findMockPathUpdates(
    fileContent: string,
    filePath: string,
    oldFilePath: string,
    newFilePath: string,
  ): Array<{ line: number; column: number; old: string; new: string }> {
    const lines = fileContent.split('\n');
    const updates: Array<{
      line: number;
      column: number;
      old: string;
      new: string;
    }> = [];

    const oldRelativePath = this.getRelativeImportPath(filePath, oldFilePath);
    const newRelativePath = this.getRelativeImportPath(filePath, newFilePath);

    if (oldRelativePath === newRelativePath) {
      return updates;
    }

    const stringLiteralPattern = /(['"])(.+?)\1/g;

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];

      if (/^\s*(import|export)\s/.test(line)) {
        continue;
      }

      const regex = new RegExp(
        stringLiteralPattern.source,
        stringLiteralPattern.flags,
      );
      let match: RegExpExecArray | null = null;

      while ((match = regex.exec(line))) {
        const quotedPath = match[2];
        const quotedModule = withoutExtension(quotedPath);
        let updatedPath: string | null = null;

        if (quotedPath === oldRelativePath) {
          updatedPath = newRelativePath;
        } else if (quotedModule === withoutExtension(oldRelativePath)) {
          // The call can be on an earlier line than its argument
          const before = [
            ...lines.slice(0, lineIndex),
            line.slice(0, match.index),
          ].join('\n');
          if (MODULE_CALL.test(before)) {
            updatedPath =
              withoutExtension(newRelativePath) +
              quotedPath.slice(quotedModule.length);
          }
        }

        if (updatedPath) {
          updates.push({
            line: lineIndex + 1,
            column: match.index + 1 + 1,
            old: quotedPath,
            new: updatedPath,
          });
        }
      }
    }

    return updates;
  }

  private getRelativeImportPath(fromFile: string, toFile: string): string {
    const fromDir = dirname(fromFile);
    let relativePath = relative(fromDir, toFile);

    if (!relativePath.startsWith('.')) {
      relativePath = `./${relativePath}`;
    }

    relativePath = relativePath.replace(/\\/g, '/');

    relativePath = relativePath.replace(/\.tsx?$/, '.js');

    return relativePath;
  }
}
