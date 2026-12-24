import type { CompilerOptions } from 'typescript';
import { logger } from '../../utils/logger.js';
import { loadCompiler } from './typescript-compiler.js';

/**
 * Left to the compiler rather than hand-parsed: tsconfig.json is JSONC, and
 * `extends` reaches through relative paths, directories, bare package names
 * and arrays where the last entry wins. `readDirectory` is stubbed out
 * because the `include` globs would walk the whole project to answer this.
 */
export async function readCompilerOptions(
  configPath: string,
): Promise<CompilerOptions> {
  try {
    // Megabytes of compiler for a few options, loaded only once an operation
    // needs it. Our own copy rather than the project's is deliberate: options
    // keep their meaning, and their number, from one version to the next.
    // Anything version-sensitive would have to resolve the project's
    // TypeScript the way resolve-tsserver-path does
    const ts = await loadCompiler();
    const parsed = ts.getParsedCommandLineOfConfigFile(configPath, undefined, {
      ...ts.sys,
      readDirectory: () => [],
      onUnRecoverableConfigFileDiagnostic: () => {},
    });

    return parsed?.options ?? {};
  } catch (error) {
    logger.debug({ err: error, configPath }, 'Could not read tsconfig');
    return {};
  }
}
