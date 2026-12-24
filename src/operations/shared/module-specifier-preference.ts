import type { CompilerOptions } from 'typescript';
import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import { readCompilerOptions } from './compiler-options.js';

export class ModuleSpecifierPreference {
  constructor(private tsServer: TypeScriptServer) {}

  /**
   * TypeScript infers the extension to write from the imports already present
   * in the file it is editing, so a file it has just created gets nothing to
   * infer from and falls back to extensionless. Asking for "js" makes it emit
   * the project's real extension instead - which is ".ts" when the project sets
   * allowImportingTsExtensions.
   *
   * Sent unconditionally, and without a `file` scope. tsserver does support
   * per-file preferences, but scoping this one means resending formatOptions in
   * the same request - omitting them there crashes the handler. So it goes to
   * the shared host config, where leaving it unset would let one package's
   * answer stand for every later operation, including siblings that want no
   * extension at all. Overlapping moves across packages could still race.
   */
  async configureForFile(filePath: string): Promise<void> {
    const { allowImportingTsExtensions } = await this.compilerOptions(filePath);
    await this.tsServer.sendRequest('configure', {
      preferences: {
        importModuleSpecifierEnding: allowImportingTsExtensions ? 'js' : 'auto',
      },
    });
  }

  /** What tsconfig.json sets for `filePath`, or nothing when it has none */
  async compilerOptions(filePath: string): Promise<CompilerOptions> {
    const configPath = await this.findConfigFile(filePath);
    return configPath ? readCompilerOptions(configPath) : {};
  }

  private async findConfigFile(filePath: string): Promise<string | undefined> {
    const info = await this.tsServer
      .sendRequest<{ configFileName?: string }>('projectInfo', {
        file: filePath,
        needFileNameList: false,
      })
      .catch(() => null);

    // An inferred project reports no config file, and has no such option set
    return info?.configFileName?.endsWith('.json')
      ? info.configFileName
      : undefined;
  }
}
