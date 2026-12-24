/**
 * MCP Protocol Contract Tests
 *
 * Verifies that the server follows MCP protocol requirements:
 * - Only writes JSON-RPC messages to stdout
 * - Writes all logs to stderr (never stdout)
 * - Responds correctly to JSON-RPC requests
 * - Handles stdin close gracefully (prevents zombie processes)
 * - Handles SIGTERM and SIGINT signals gracefully
 * - Exits even when nobody reads what it writes
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  spawn,
} from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { groupedTools } from '../tools/grouped-tools.js';

describe('MCP Protocol Contract', () => {
  let server: ChildProcess | null = null;
  let stdoutData: string[] = [];
  let stderrData: string[] = [];

  beforeEach(() => {
    stdoutData = [];
    stderrData = [];
  });

  afterEach(() => {
    if (server && !server.killed) {
      server.kill('SIGTERM');
      server = null;
    }
  });

  it('should only write JSON-RPC messages to stdout, never logs', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    server.stdout?.on('data', (data) => {
      stdoutData.push(data.toString());
    });

    server.stderr?.on('data', (data) => {
      stderrData.push(data.toString());
    });

    // Wait for server to start
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Act - Send initialize request (valid JSON-RPC)
    const initializeRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'test-client',
          version: '1.0.0',
        },
      },
    };

    server.stdin?.write(`${JSON.stringify(initializeRequest)}\n`);

    // Wait for response
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Assert - stdout should ONLY contain valid JSON-RPC
    const allStdout = stdoutData.join('');
    const stdoutLines = allStdout
      .trim()
      .split('\n')
      .filter((line) => line.trim());

    for (const line of stdoutLines) {
      // Each line must be valid JSON
      expect(() => JSON.parse(line)).not.toThrow();

      const parsed = JSON.parse(line);

      // Must be valid JSON-RPC 2.0
      expect(parsed.jsonrpc).toBe('2.0');

      // Must have either id (response) or method (notification)
      expect(parsed.id !== undefined || parsed.method !== undefined).toBe(true);
    }

    // Assert - stdout must NOT contain log messages
    expect(allStdout).not.toMatch(/Server started/i);
    expect(allStdout).not.toMatch(/Project loaded/i);
    expect(allStdout).not.toMatch(/TSServer/i);
    expect(allStdout).not.toMatch(/Initializing/i);
  });

  it('should write all log messages to stderr, never stdout', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    server.stdout?.on('data', (data) => {
      stdoutData.push(data.toString());
    });

    server.stderr?.on('data', (data) => {
      stderrData.push(data.toString());
    });

    // Wait for server to start and log messages
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Assert - stderr should contain log messages
    const allStderr = stderrData.join('');

    // Pino logs in JSON format to stderr
    expect(allStderr.length).toBeGreaterThan(0);

    // Should contain structured log entries (Pino format)
    const hasJsonLogs = allStderr.split('\n').some((line) => {
      try {
        const parsed = JSON.parse(line);
        return parsed.level !== undefined && parsed.time !== undefined;
      } catch {
        return false;
      }
    });

    expect(hasJsonLogs).toBe(true);

    // Assert - stdout should NOT contain any log-like content
    const allStdout = stdoutData.join('');

    // These patterns indicate logs leaked to stdout
    expect(allStdout).not.toMatch(/\[INFO\]/);
    expect(allStdout).not.toMatch(/\[DEBUG\]/);
    expect(allStdout).not.toMatch(/\[ERROR\]/);
    expect(allStdout).not.toMatch(/console\./);
  });

  it('should handle stdin close and exit gracefully within 5 seconds', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    const stderrLines: string[] = [];

    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    server.stderr?.on('data', (data) => {
      stderrLines.push(data.toString());
    });

    // Wait for server to start
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Act - Close stdin to simulate client disconnect
    server.stdin?.end();

    // Assert - Server should exit within 5 seconds
    const exitPromise = new Promise<{ code: number; signal: string | null }>(
      (resolve) => {
        server!.on('exit', (code, signal) => {
          console.error(`Process exited with code=${code} signal=${signal}`);
          resolve({ code: code ?? 0, signal });
        });
      },
    );

    const timeout = new Promise<{ code: number; signal: string | null }>(
      (_, reject) => {
        setTimeout(() => {
          console.error('\n=== STDERR OUTPUT ===');
          console.error(stderrLines.join(''));
          console.error('=== END STDERR ===\n');
          reject(
            new Error(
              'Server did not exit within 5 seconds - zombie process detected!',
            ),
          );
        }, 5000);
      },
    );

    const result = await Promise.race([exitPromise, timeout]);
    expect(result.code).toBe(0);
  });

  it('should respond to initialize request with valid JSON-RPC', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    interface InitializeResult {
      protocolVersion: string;
      capabilities: unknown;
      serverInfo: { name: string; version: string };
    }

    const responses: Array<{
      jsonrpc: string;
      id?: number;
      result?: InitializeResult;
      method?: string;
    }> = [];

    server.stdout?.on('data', (data) => {
      const lines = data.toString().trim().split('\n');
      for (const line of lines) {
        if (line.trim()) {
          try {
            responses.push(JSON.parse(line));
          } catch {
            // Ignore parse errors for this test
          }
        }
      }
    });

    // Wait for server to be ready
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // Act - Send initialize request
    const initializeRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: {
          name: 'test-client',
          version: '1.0.0',
        },
      },
    };

    server.stdin?.write(`${JSON.stringify(initializeRequest)}\n`);

    // Wait for response
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // Assert - Should have received valid initialize response
    const initResponse = responses.find((r) => r.id === 1);

    expect(initResponse).toBeDefined();
    expect(initResponse!.jsonrpc).toBe('2.0');
    expect(initResponse!.id).toBe(1);
    expect(initResponse!.result).toBeDefined();
    expect(initResponse!.result?.protocolVersion).toBeDefined();
    expect(initResponse!.result?.capabilities).toBeDefined();
    expect(initResponse!.result?.serverInfo).toBeDefined();
    expect(initResponse!.result?.serverInfo.name).toBe(
      'mcp-refactor-typescript',
    );
  });

  it('should send initialize instructions that name every tool', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    server.stdout?.on('data', (data) => {
      stdoutData.push(data.toString());
    });

    await new Promise((resolve) => setTimeout(resolve, 1500));

    // Act
    const initializeRequest = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: {
          name: 'test-client',
          version: '1.0.0',
        },
      },
    };

    server.stdin?.write(`${JSON.stringify(initializeRequest)}\n`);

    await new Promise((resolve) => setTimeout(resolve, 1500));

    // Assert
    const initResponse = stdoutData
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((response) => response.id === 1);
    const instructions = initResponse?.result?.instructions;

    expect(typeof instructions).toBe('string');
    for (const tool of groupedTools) {
      expect(instructions).toContain(tool.name);
    }
    // Claude Code cuts each server's instructions off at 2,048 characters
    expect(instructions.length).toBeLessThanOrEqual(2048);
  });

  it('should serve a client that probes with server/discover, then falls back to initialize', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    server.stdout?.on('data', (data) => {
      stdoutData.push(data.toString());
    });

    const clientInfo = { name: 'test-client', version: '1.0.0' };
    const messages = [
      {
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': clientInfo,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
      {
        id: 2,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo,
        },
      },
      { method: 'notifications/initialized' },
      { id: 3, method: 'tools/list' },
    ];

    // Act
    for (const message of messages) {
      server.stdin?.write(
        `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));

    // Assert
    const toolList = stdoutData
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((response) => response.id === 3);

    expect(toolList?.result?.tools).toHaveLength(groupedTools.length);
  });

  // Indentation is half of a long answer, and all of it ends up in the context
  // of the model
  it('should answer a tool call without indenting the JSON', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    server.stdout?.on('data', (data) => {
      stdoutData.push(data.toString());
    });

    const messages = [
      {
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      },
      { method: 'notifications/initialized' },
      {
        id: 2,
        method: 'tools/call',
        params: {
          name: 'workspace',
          arguments: {
            operation: 'find_references',
            filePath: join(__dirname, 'missing.ts'),
            text: 'a',
          },
        },
      },
    ];

    // Act
    for (const message of messages) {
      server.stdin?.write(
        `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));

    // Assert
    const { text } = stdoutData
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .find((response) => response.id === 2).result.content[0];

    expect(JSON.parse(text)).toMatchObject({
      operation: 'find_references',
      status: 'error',
    });
    expect(text).not.toContain('\n');
  });

  it('should handle SIGTERM and exit gracefully within 5 seconds', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Wait for server to start
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Act - Send SIGTERM
    server.kill('SIGTERM');

    // Assert - Server should exit within 5 seconds
    const exitPromise = new Promise<number>((resolve) => {
      server!.on('exit', (code) => resolve(code ?? 0));
    });

    const timeout = new Promise<number>((_, reject) => {
      setTimeout(
        () =>
          reject(
            new Error('Server did not exit within 5 seconds after SIGTERM'),
          ),
        5000,
      );
    });

    const exitCode = await Promise.race([exitPromise, timeout]);
    expect(exitCode).toBe(0);
  });

  it('should handle SIGINT (Ctrl+C) and exit gracefully within 5 seconds', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    // Wait for server to start
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Act - Send SIGINT (Ctrl+C)
    server.kill('SIGINT');

    // Assert - Server should exit within 5 seconds
    const exitPromise = new Promise<number>((resolve) => {
      server!.on('exit', (code) => resolve(code ?? 0));
    });

    const timeout = new Promise<number>((_, reject) => {
      setTimeout(
        () =>
          reject(
            new Error('Server did not exit within 5 seconds after SIGINT'),
          ),
        5000,
      );
    });

    const exitCode = await Promise.race([exitPromise, timeout]);
    expect(exitCode).toBe(0);
  });

  describe('when nobody reads what it writes', () => {
    let directory: string;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), 'mcp-shutdown-'));
      const lib = join(directory, 'node_modules/typescript/lib');
      await mkdir(lib, { recursive: true });
      await writeFile(join(directory, 'a.ts'), '');
      // Plays tsserver, which by itself stops too fast for anything to happen
      // meanwhile. With NOISE it writes more than fits in the pipe of the log
      await writeFile(
        join(lib, 'tsserver.js'),
        `require('node:fs').writeFileSync('tsserver.pid', String(process.pid));
if (process.env.NOISE) process.stderr.write('x'.repeat(1_000_000));
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1000));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { seq, command } = JSON.parse(line);
  const body = JSON.stringify({ seq: 0, type: 'response', command, request_seq: seq, success: true });
  process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n' + body);
});`,
      );
    });

    afterEach(async () => {
      server?.kill('SIGKILL');
      await rm(directory, { recursive: true, force: true });
    });

    const request = `${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      },
    })}\n`;

    const start = (env: Record<string, string>) =>
      spawn('node', [resolve(__dirname, '../../dist/index.js')], {
        cwd: directory,
        env: { ...process.env, ...env },
      });

    const hasLogged = (child: ChildProcessWithoutNullStreams, text: string) =>
      new Promise<void>((resolve) => {
        child.stderr.on('data', (data) => {
          if (data.includes(text)) resolve();
        });
      });

    const exitCodeOf = (child: ChildProcess) =>
      Promise.race([
        once(child, 'exit').then(([code]) => code),
        sleep(5000, 'still running after 5 seconds'),
      ]);

    const isTsserverRunning = async () => {
      const pid = await readFile(join(directory, 'tsserver.pid'), 'utf-8');
      try {
        return process.kill(Number(pid), 0);
      } catch {
        return false;
      }
    };

    it('should exit when the reader of the log is gone', async () => {
      // Arrange
      const child = start({ LOG_LEVEL: 'info' });
      server = child;
      await hasLogged(child, 'Server started');

      // Act - it goes away while the server waits for tsserver to stop
      child.kill('SIGTERM');
      await hasLogged(child, 'Shutting down');
      child.stderr.destroy();

      // Assert
      expect(await exitCodeOf(child)).toBe(0);
      expect(await isTsserverRunning()).toBe(false);
    });

    it('should answer requests and exit when nobody reads the log', async () => {
      // Arrange
      const child = start({ LOG_LEVEL: 'debug', NOISE: '1' });
      server = child;

      // Act
      child.stdin.write(request);
      const [answer] = await once(child.stdout, 'data');
      child.stdin.end();

      // Assert
      expect(JSON.parse(answer).id).toBe(1);
      expect(await exitCodeOf(child)).toBe(0);
      expect(await isTsserverRunning()).toBe(false);
    });

    it('should exit when the reader of its answers is gone', async () => {
      // Arrange
      const child = start({ LOG_LEVEL: 'info' });
      server = child;
      await hasLogged(child, 'Server started');

      // Act - the SDK then stops reading stdin, so its end goes unnoticed
      child.stdout.destroy();
      child.stdin.write(request);

      // Assert
      expect(await exitCodeOf(child)).toBe(0);
      expect(await isTsserverRunning()).toBe(false);
    });

    it('should write its last log line before it exits', async () => {
      // Arrange
      const child = start({ LOG_LEVEL: 'info' });
      server = child;
      let log = '';
      child.stderr.on('data', (data) => {
        log += data;
      });
      await hasLogged(child, 'Server started');

      // Act
      child.kill('SIGTERM');
      await once(child, 'close');

      // Assert
      expect(log).toContain('Cleanup completed successfully');
    });
  });

  it('should not write to stdout before receiving any requests', async () => {
    // Arrange
    const serverPath = resolve(__dirname, '../../dist/index.js');
    server = spawn('node', [serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdoutReceived = false;

    server.stdout?.on('data', () => {
      stdoutReceived = true;
    });

    // Act - Wait without sending any requests
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Assert - stdout should be completely empty (no unsolicited output)
    expect(stdoutReceived).toBe(false);
  });
});
