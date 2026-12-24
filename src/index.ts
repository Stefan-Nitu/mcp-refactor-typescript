#!/usr/bin/env node

/**
 * MCP Server for code refactoring
 * Entry point - delegates operations to specialized handlers
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { OperationRegistry } from './registry.js';
import { operationsCatalog } from './resources/operations-catalog.js';
import { groupedTools } from './tools/grouped-tools.js';
import { toolInputShape } from './tools/tool-input-shape.js';
import { flushLogs, logger } from './utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const packageJson = JSON.parse(
  readFileSync(join(__dirname, '../package.json'), 'utf-8'),
);

const registry = new OperationRegistry();

/**
 * `isError` is what an MCP client reads to tell a failed call from a
 * successful one - the `status` field inside the JSON body never reaches it,
 * so without this every failure was indistinguishable from success.
 */
function toolResponse(response: Record<string, unknown>, failed: boolean) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(response),
      },
    ],
    isError: failed,
  };
}

/**
 * A new server on every call: `serveStdio` builds one to answer a client's
 * `server/discover` probe, and another if that client falls back to `initialize`.
 */
function createServer(skills: SkillCatalog): McpServer {
  const server = new McpServer(
    {
      name: 'mcp-refactor-typescript',
      version: packageJson.version,
    },
    {
      extensions: [skills],
      // Clients that defer tool definitions, such as Claude Code and Codex, show
      // the model only tool names, so this is what tells it when to look for them
      instructions: `Refactors TypeScript and JavaScript through the TypeScript language service, updating the imports and references that mv, sed or a text edit would leave broken. Use these tools instead of editing by hand whenever you:
- rename or move a .ts/.tsx/.js/.jsx file: file_operations
- rename a symbol, extract a function, constant or variable, move a declaration to another file, or add return types: refactoring
- organize imports, fix TypeScript errors or remove unused code: code_quality
- list every reference to a symbol before changing it, or the dead code of a project: workspace (find_references, cleanup_codebase)
Every path must be absolute. The answer lists every edit it made, the type errors it caused and where the old name is left, so no tsc or grep is needed afterwards. preview: true makes none, which is worth an extra call only before workspace's cleanup_codebase with deleteUnusedFiles: true, as that deletes files.
Every operation, with examples: the operations://catalog resource.`,
    },
  );

  // Register operations catalog as MCP resource
  server.registerResource(
    'operations-catalog',
    'operations://catalog',
    {
      title: 'Operations Catalog',
      description:
        'Detailed documentation for all refactoring operations with examples',
      mimeType: 'text/markdown',
    },
    async () => ({
      contents: [
        {
          uri: 'operations://catalog',
          mimeType: 'text/markdown',
          text: operationsCatalog,
        },
      ],
    }),
  );

  // Register grouped tools (v2.0)
  for (const tool of groupedTools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(toolInputShape(tool.inputSchema)),
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>) => {
        try {
          const result = await tool.execute(args, registry);

          return toolResponse(
            {
              tool: tool.name,
              operation: args.operation,
              status: result.success ? 'success' : 'error',
              message: result.message,
              data: {
                filesChanged: result.filesChanged || [],
                // Operations fill both in; forwarding them is what lets a
                // client act on a preview or on the suggested follow-up
                ...(result.preview && { preview: result.preview }),
                ...(result.nextActions && { nextActions: result.nextActions }),
              },
            },
            !result.success,
          );
        } catch (error) {
          if (error instanceof z.ZodError) {
            return toolResponse(
              {
                tool: tool.name,
                operation: args.operation,
                status: 'error',
                message: 'Invalid input',
                errors: error.issues.map((e) => ({
                  path: e.path.join('.'),
                  message: e.message,
                })),
              },
              true,
            );
          }

          return toolResponse(
            {
              tool: tool.name,
              operation: args.operation,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            },
            true,
          );
        }
      },
    );
  }

  return server;
}

async function main() {
  await registry.initialize();

  const skills = await loadSkills(join(__dirname, '../skills'));
  const handle = serveStdio(() => createServer(skills));

  let cleanupStarted = false;

  const cleanup = async () => {
    if (cleanupStarted) {
      logger.info('Cleanup already started, skipping');
      return;
    }
    cleanupStarted = true;

    logger.info('Shutting down...');

    const timeoutId = setTimeout(async () => {
      logger.error('Cleanup timeout - forcing exit after 5 seconds');
      await flushLogs();
      process.exit(1);
    }, 5000);

    try {
      await handle.close();
      await registry.close();

      clearTimeout(timeoutId);
      logger.info('Cleanup completed successfully');
      await flushLogs();
      process.exit(0);
    } catch (error) {
      clearTimeout(timeoutId);
      logger.error({ err: error }, 'Error during cleanup');
      await flushLogs();
      process.exit(1);
    }
  };

  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);

  process.stdin.once('end', cleanup);
  process.stdin.once('close', cleanup);
  // When it cannot write an answer, the SDK stops reading stdin, and neither of
  // the two above comes any more
  process.stdout.once('close', cleanup);

  logger.info('Server started with tsserver (TypeScript/JavaScript support)');
}

main().catch(async (error) => {
  logger.error({ err: error }, 'Fatal error');
  await flushLogs();
  process.exit(1);
});
