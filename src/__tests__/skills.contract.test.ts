/**
 * Contract tests for the skills served through the MCP Skills extension,
 * read with the SDK's SkillsClient: it refuses a file whose size, digest or
 * frontmatter differs from what the server listed, as hosts must.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { groupedTools } from '../tools/grouped-tools.js';

describe('Skills Contract', () => {
  let client: Client;
  let skills: SkillsClient;

  beforeAll(async () => {
    client = new Client(
      { name: 'test-client', version: '1.0.0' },
      { versionNegotiation: { mode: 'auto' } },
    );
    await client.connect(
      new StdioClientTransport({
        command: 'node',
        args: [resolve(__dirname, '../../dist/index.js')],
      }),
    );
    skills = new SkillsClient(client);
  }, 30000);

  afterAll(() => client.close());

  it('should serve a skill whose every file passes verification', async () => {
    // Act
    const { skills: entries } = await skills.list();

    // Assert
    expect(entries.map((entry) => entry.frontmatter.name)).toEqual([
      'refactoring-typescript',
    ]);
    for (const entry of entries) {
      for (const file of entry.resources as { uri: string }[]) {
        expect((await skills.read(entry, file.uri)).verified).toBe(true);
      }
    }
  });

  it('should only name tools and operations that exist', async () => {
    // Arrange
    const { skills: entries } = await skills.list();
    const { body = '' } = await skills.read(entries[0]);
    const known = groupedTools.flatMap((tool) => [
      tool.name,
      ...tool.operations,
    ]);

    // Act
    const rows = [...body.matchAll(/^\|[^|]+\| `(\w+)` \| (.+) \|$/gm)];
    const snakeCaseNames = [...body.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)];

    // Assert
    expect(rows.length).toBeGreaterThan(0);
    for (const [, toolName, cell] of rows) {
      const tool = groupedTools.find(({ name }) => name === toolName);
      for (const [, operation] of cell.matchAll(/`(\w+)`/g)) {
        expect(tool?.operations).toContain(operation);
      }
    }
    for (const [, name] of snakeCaseNames) {
      expect(known).toContain(name);
    }
  });
});
