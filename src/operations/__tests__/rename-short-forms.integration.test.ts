/**
 * Tests for a rename that meets a short form such as { user }, which is a
 * property and a variable in one. Renaming one must leave the other
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import {
  createRenameOperation,
  createTypeCheck,
} from '../shared/operation-factory.js';
import {
  cleanupTestCase,
  cleanupTestWorkspace,
  createTestDir,
  setupTestCase,
  setupTestWorkspace,
} from './test-utils.js';

const testDir = createTestDir();
const src = (name: string) => join(testDir, 'src', name);

describe('renaming what is in a short form', () => {
  let server: TypeScriptServer | null = null;

  beforeAll(() =>
    setupTestWorkspace(testDir, {
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      allowJs: true,
      checkJs: true,
    }),
  );
  afterAll(() => cleanupTestWorkspace(testDir));

  beforeEach(async () => {
    server = await setupTestCase(testDir, TypeScriptServer);
  });
  afterEach(() => cleanupTestCase(server));

  /** Renames in the first file, and checks what becomes of each */
  async function expectRename(
    [text, name, line]: [text: string, name: string, line?: number],
    files: Record<string, [before: string, after: string]>,
  ): Promise<void> {
    for (const [file, [before]] of Object.entries(files)) {
      await writeFile(src(file), before, 'utf-8');
    }

    const { message, filesChanged } = await createTypeCheck(server!)
      .after(createRenameOperation(server!))
      .execute({ filePath: src(Object.keys(files)[0]), text, name, line });

    for (const [file, [before, after]] of Object.entries(files)) {
      expect(await readFile(src(file), 'utf-8')).toBe(after);
      expect(filesChanged.some(({ path }) => path === src(file))).toBe(
        before !== after,
      );
    }
    // Which JavaScript does not have
    expect(message).not.toContain('new error');
  }

  it('should keep the property when the variable gets a new name', () =>
    expectRename(['user', 'account', 1], {
      'a.ts': [
        'const user = 1;\nexport const o = { user };\nexport const n = o.user;\n',
        'const account = 1;\nexport const o = { user: account };\nexport const n = o.user;\n',
      ],
    }));

  it('should keep the variable when the property gets a new name', () =>
    expectRename(['tier', 'plan', 1], {
      'a.ts': [
        'interface A { tier: string }\nexport const make = (tier: string): A => ({ tier });\n',
        'interface A { plan: string }\nexport const make = (tier: string): A => ({ plan: tier });\n',
      ],
    }));

  it('should not rename a property along with a variable taken from it', () =>
    expectRename(['name', 'label', 3], {
      'a.ts': [
        'export interface U { name: string }\nexport const f = (u: U) => {\n  const { name } = u;\n  return name;\n};\nexport const g = (u: U) => u.name;\n',
        'export interface U { name: string }\nexport const f = (u: U) => {\n  const { name: label } = u;\n  return label;\n};\nexport const g = (u: U) => u.name;\n',
      ],
    }));

  it('should leave no use of a variable without its declaration', () =>
    expectRename(['tier', 'plan', 1], {
      'a.ts': [
        "export interface U { tier: string }\ndeclare function save(u: U): void;\nexport const f = (u: U) => {\n  const { tier } = u;\n  save({ tier });\n  return { tier, isGold: tier === 'gold' };\n};\n",
        "export interface U { plan: string }\ndeclare function save(u: U): void;\nexport const f = (u: U) => {\n  const { plan: tier } = u;\n  save({ plan: tier });\n  return { tier, isGold: tier === 'gold' };\n};\n",
      ],
    }));

  it('should keep the property of an object with an imported function', () =>
    expectRename(['getUser', 'fetchUser'], {
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const fetchUser = () => 1;\n',
      ],
      'b.ts': [
        "import { getUser } from './a';\nexport const api = { getUser };\napi.getUser();\n",
        "import { fetchUser } from './a';\nexport const api = { getUser: fetchUser };\napi.getUser();\n",
      ],
    }));

  it('should still follow a re-export to every file behind it', () =>
    expectRename(['getUser', 'fetchUser'], {
      'a.ts': [
        'const getUser = () => 1;\nexport { getUser };\n',
        'const fetchUser = () => 1;\nexport { fetchUser };\n',
      ],
      'index.ts': [
        "export { getUser } from './a';\n",
        "export { fetchUser } from './a';\n",
      ],
      'b.ts': [
        "import { getUser } from './index';\nexport const api = { getUser, other: [1, getUser, 2] };\n",
        "import { fetchUser } from './index';\nexport const api = { getUser: fetchUser, other: [1, fetchUser, 2] };\n",
      ],
    }));

  it('should keep a variable in an object that stands in for the module', () =>
    expectRename(['getUser', 'fetchUser'], {
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const fetchUser = () => 1;\n',
      ],
      'index.ts': [
        "export { getUser } from './a';\n",
        "export { fetchUser } from './a';\n",
      ],
      'fake.ts': [
        "import type * as users from './index';\nconst getUser = () => 2;\nexport const fake: Partial<typeof users> = { getUser };\n",
        "import type * as users from './index';\nconst getUser = () => 2;\nexport const fake: Partial<typeof users> = { fetchUser: getUser };\n",
      ],
    }));

  it('should rename everywhere from a file that imports the name', () =>
    expectRename(['getUser', 'fetchUser'], {
      'b.ts': [
        "import { getUser } from './a';\nexport const api = { getUser };\n",
        "import { fetchUser } from './a';\nexport const api = { getUser: fetchUser };\n",
      ],
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const fetchUser = () => 1;\n',
      ],
      'c.ts': [
        "import { getUser } from './a';\ngetUser();\n",
        "import { fetchUser } from './a';\nfetchUser();\n",
      ],
    }));

  it('should rename an exported variable along with the property it is from', () =>
    expectRename(['port', 'httpPort', 1], {
      'config.ts': [
        "const config = { host: 'x', port: 3000 };\nexport const { host, port } = config;\nconsole.log(port, { port });\n",
        "const config = { host: 'x', httpPort: 3000 };\nexport const { host, httpPort } = config;\nconsole.log(httpPort, { port: httpPort });\n",
      ],
      'app.ts': [
        "import { port } from './config';\nexport const o = { port };\n",
        "import { httpPort } from './config';\nexport const o = { port: httpPort };\n",
      ],
    }));

  it('should keep a variable that is exported by a line of its own', () =>
    expectRename(['port', 'httpPort', 1], {
      'config.ts': [
        "const config = { host: 'x', port: 3000 };\nconst { port } = config;\nexport { port };\n",
        "const config = { host: 'x', httpPort: 3000 };\nconst { httpPort: port } = config;\nexport { port };\n",
      ],
      'app.ts': [
        "import { port } from './config';\nport;\n",
        "import { port } from './config';\nport;\n",
      ],
    }));

  it.each([3, 4, 5])(
    'should rename the same variable when asked for on line %d',
    (line) =>
      expectRename(['user', 'account', line], {
        'card.ts': [
          'export interface Props { user: string }\nexport function card(props: Props) {\n  const { user } = props;\n  user.trim();\n  return { user };\n}\n',
          'export interface Props { user: string }\nexport function card(props: Props) {\n  const { user: account } = props;\n  account.trim();\n  return { user: account };\n}\n',
        ],
        'other.ts': [
          "import { card } from './card';\ncard({ user: 'x' });\n",
          "import { card } from './card';\ncard({ user: 'x' });\n",
        ],
      }),
  );

  it.each([1, 2, 3])(
    'should rename an imported function everywhere from line %d',
    (line) =>
      expectRename(['getUser', 'fetchUser', line], {
        'api.ts': [
          "import { getUser } from './users';\nexport const api = { getUser };\ngetUser();\n",
          "import { fetchUser } from './users';\nexport const api = { getUser: fetchUser };\nfetchUser();\n",
        ],
        'users.ts': [
          'export function getUser() {}\n',
          'export function fetchUser() {}\n',
        ],
      }),
  );

  it('should rename only the property when asked for where it is read', () =>
    expectRename(['user', 'account', 3], {
      'a.ts': [
        'const user = 1;\nexport const o = { user };\nexport const n = [o.user, user];\n',
        'const user = 1;\nexport const o = { account: user };\nexport const n = [o.account, user];\n',
      ],
    }));

  it('should rename an import of a variable that comes from a property', () =>
    expectRename(['port', 'httpPort'], {
      'app.ts': [
        "import { port } from './config';\nport;\n",
        "import { httpPort } from './config';\nhttpPort;\n",
      ],
      'config.ts': [
        "const config = { host: 'x', port: 3000 };\nexport const { host, port } = config;\nport;\n",
        "const config = { host: 'x', port: 3000 };\nexport const { host, port: httpPort } = config;\nhttpPort;\n",
      ],
    }));

  it('should rename only the other name that an import gives', () =>
    expectRename(['get', 'load', 2], {
      'b.ts': [
        "import { getUser as get } from './a';\nget();\n",
        "import { getUser as load } from './a';\nload();\n",
      ],
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const getUser = () => 1;\n',
      ],
    }));

  it('should rename an import from a short form that a type knows as well', () =>
    expectRename(['getUser', 'fetchUser', 3], {
      'api.ts': [
        "import { getUser } from './a';\ninterface Api { getUser(): number }\nexport const api: Api = { getUser };\n",
        "import { fetchUser } from './a';\ninterface Api { getUser(): number }\nexport const api: Api = { getUser: fetchUser };\n",
      ],
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const fetchUser = () => 1;\n',
      ],
    }));

  it('should see a short form behind a re-export next to a comment', () =>
    expectRename(['getUser', 'fetchUser'], {
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const fetchUser = () => 1;\n',
      ],
      'index.ts': [
        "export { getUser } from './a';\n",
        "export { fetchUser } from './a';\n",
      ],
      'b.ts': [
        "import { getUser } from './index';\nexport const api = {\n  // one user\n  getUser,\n};\n",
        "import { fetchUser } from './index';\nexport const api = {\n  // one user\n  getUser: fetchUser,\n};\n",
      ],
      'c.ts': [
        "import { getUser } from './index';\nexport const api = { getUser /* one user */ };\n",
        "import { fetchUser } from './index';\nexport const api = { getUser: fetchUser /* one user */ };\n",
      ],
    }));

  it('should keep a variable that is taken from a module behind a re-export', () =>
    expectRename(['getUser', 'fetchUser'], {
      'a.ts': [
        'export const getUser = () => 1;\n',
        'export const fetchUser = () => 1;\n',
      ],
      'index.ts': [
        "export { getUser } from './a';\n",
        "export { fetchUser } from './a';\n",
      ],
      'b.ts': [
        "import { getUser } from './index';\nimport type * as all from './index';\ngetUser();\nexport async function load() {\n  const { getUser } = await import('./index');\n  type Same = [typeof import('./index').getUser, typeof all.getUser];\n  getUser() as unknown as Same;\n  return { getUser };\n}\nexport async function other() {\n  const users = await import('./index');\n  return users.getUser();\n}\n",
        "import { fetchUser } from './index';\nimport type * as all from './index';\nfetchUser();\nexport async function load() {\n  const { fetchUser: getUser } = await import('./index');\n  type Same = [typeof import('./index').fetchUser, typeof all.fetchUser];\n  getUser() as unknown as Same;\n  return { getUser };\n}\nexport async function other() {\n  const users = await import('./index');\n  return users.fetchUser();\n}\n",
      ],
    }));

  // tsserver does not follow require(), so the other file goes on importing it
  it('should keep the name under which a CommonJS file exports it', () =>
    expectRename(['getUser', 'fetchUser', 1], {
      'a.js': [
        'const getUser = () => 1;\nmodule.exports = { getUser };\n',
        'const fetchUser = () => 1;\nmodule.exports = { getUser: fetchUser };\n',
      ],
      'b.js': [
        "const { getUser } = require('./a');\ngetUser();\n",
        "const { getUser } = require('./a');\ngetUser();\n",
      ],
    }));
});
