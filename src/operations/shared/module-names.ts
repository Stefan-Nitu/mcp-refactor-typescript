import { basename, dirname } from 'node:path';

/** The name of a file as an import has it, without the extension */
export function moduleName(file: string): string {
  return basename(file).replace(/\.(d\.)?[cm]?[jt]sx?$/, '');
}

/**
 * What an import of `file` can end in. The index of a folder is imported by the
 * folder, and from inside it by a dot.
 */
export function importNames(file: string): string[] {
  const name = moduleName(file);
  return name === 'index' ? [name, basename(dirname(file)), '.', '..'] : [name];
}
