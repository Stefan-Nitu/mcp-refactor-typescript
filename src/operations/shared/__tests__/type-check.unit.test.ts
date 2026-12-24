import { describe, expect, it, mock } from 'bun:test';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TypeScriptServer } from '../../../language-servers/typescript/tsserver-client.js';
import { FileOperations } from '../file-operations.js';
import { TypeCheck } from '../type-check.js';

/** A tsserver of this version that finds the same error in every file */
function serverOf(version: string, fileNames: string[] = []): TypeScriptServer {
  const error = { message: 'Wrong type', code: 1, startLocation: { line: 3 } };
  const answers: Record<string, unknown> = {
    status: { version },
    projectInfo: { configFileName: '/tsconfig.json', fileNames },
    semanticDiagnosticsSync: [error],
  };
  return {
    isOpen: () => true,
    openAll: mock(),
    syncOpenFiles: mock(),
    openWithContent: mock(),
    sendRequest: mock((command: string) => Promise.resolve(answers[command])),
  } as unknown as TypeScriptServer;
}

describe('TypeCheck after a file move', () => {
  it.each([
    [
      '5.5.4',
      `Type check: 1 error in the changed file, which may have been there before:\n  • ${__filename}:3: Wrong type`,
    ],
    [
      '5.6.3',
      'Type check: no new errors in the changed file. 1 was there before.',
    ],
    [
      '6.0.3',
      'Type check: no new errors in the changed file. 1 was there before.',
    ],
  ])(
    'should only tell old errors from new where TypeScript %s can',
    async (version, expected) => {
      // Arrange
      const fileOps = new FileOperations();
      const move = {
        execute: async () => {
          // This file, as if it came from one that is gone
          fileOps.changed.set(__filename, { path: '/old.ts', text: '' });
          return { success: true, message: 'Moved', filesChanged: [] };
        },
      };

      // Act
      const { message } = await new TypeCheck(serverOf(version), fileOps)
        .after(move)
        .execute({});

      // Assert
      expect(message).toBe(`Moved\n\n${expected}`);
    },
  );
});

describe('TypeCheck of the rest of the project', () => {
  it('should leave out what TypeScript and packages declare', async () => {
    // Arrange - TypeScript itself is not always in a node_modules folder
    const fileOps = new FileOperations();
    const change = {
      execute: async () => {
        fileOps.changed.set(__filename, { path: __filename, text: '' });
        return { success: true, message: 'Changed', filesChanged: [] };
      },
    };
    const server = serverOf('6.0.3', [
      '/cache/typescript@6.0.3/lib/lib.es5.d.ts',
      '/node_modules/zod/index.ts',
      __filename,
      '/b.ts',
    ]);

    // Act
    const { message } = await new TypeCheck(server, fileOps)
      .after(change)
      .execute({});

    // Assert
    expect(message).toContain(
      'in the changed file and the rest of the project (1 file)',
    );
  });
});

describe('TypeCheck of a large change', () => {
  const directory = dirname(__filename);
  const changed = readdirSync(directory).map((name) => join(directory, name));

  /** The message after a change to these files, with tsserver answering like this */
  async function messageAfter(
    files: string[],
    answer: (command: string) => Promise<unknown>,
    limits: { files?: number; time?: number },
  ): Promise<string> {
    const fileOps = new FileOperations();
    const change = {
      execute: async () => {
        for (const path of files) fileOps.changed.set(path, { path, text: '' });
        return { success: true, message: 'Changed', filesChanged: [] };
      },
    };
    const server = {
      ...serverOf('6.0.3'),
      sendRequest: mock(answer),
    } as unknown as TypeScriptServer;
    const { message } = await new TypeCheck(server, fileOps, limits)
      .after(change)
      .execute({});
    return message;
  }

  /** Answers with what each file has for errors, in a project of its own */
  const finding = (errors: () => unknown) => async (command: string) => {
    if (command === 'projectInfo') return { configFileName: 'none' };
    return command === 'semanticDiagnosticsSync' ? errors() : [];
  };

  it('should not wait for a project that takes too long to load', async () => {
    // Act - it never does
    const message = await messageAfter(
      changed.slice(0, 3),
      () => new Promise(() => {}),
      { time: 20 },
    );

    // Assert
    expect(message).toBe(
      'Changed\n\nType check: skipped, as the project takes too long to load after this change.',
    );
  });

  it('should say how far it came when the time is up', async () => {
    // Act - each file takes longer than all may
    const message = await messageAfter(
      changed.slice(0, 3),
      finding(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return [];
      }),
      { time: 40 },
    );

    // Assert
    expect(message).toBe(
      'Changed\n\nType check: no errors in 1 of the 3 changed files, then the time was up.',
    );
  });

  it('should not have it loaded again to compare after many files changed', async () => {
    // Act
    const message = await messageAfter(
      changed.slice(0, 3),
      finding(() => [
        { message: 'Wrong', code: 1, startLocation: { line: 1 } },
      ]),
      { files: 2 },
    );

    // Assert
    expect(message).toStartWith(
      'Changed\n\nType check: 3 errors in the 3 changed files, which may have been there before:\n',
    );
  });
});
