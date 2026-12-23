import { describe, expect, it } from 'bun:test';
import { EditApplicator } from '../edit-applicator.js';
import {
  followMovedExports,
  type MovedExports,
  movedExports,
} from '../moved-export-follower.js';

const both: MovedExports = new Map([
  ['parseConfig', 'value'],
  ['Config', 'type'],
]);
const onlyType: MovedExports = new Map([['Config', 'type']]);
const defaultExport: MovedExports = new Map([['default', 'value']]);

/** Follows `moved` from ./old to ./new in `code`, given every './old' as tsserver gives it */
async function follow(code: string, moved = both, fileName = '/app/file.ts') {
  const lines = code.split('\n');
  const paths = lines.flatMap((line, index) =>
    [...line.matchAll(/(?<=['"])\.\/old(?=['"])/g)].map((match) => ({
      start: { line: index + 1, offset: match.index + 1 },
      end: { line: index + 1, offset: match.index + 6 },
      newText: './new',
    })),
  );
  const { textChanges, unclear } = await followMovedExports(
    fileName,
    code,
    paths,
    moved,
  );
  const applicator = new EditApplicator();
  const after = applicator.applyEdits(lines, applicator.sortEdits(textChanges));
  return { code: after.join('\n'), unclear };
}

describe('followMovedExports', () => {
  describe('re-exports', () => {
    for (const [name, before, after, moved] of [
      [
        'a moved name',
        "export { parseConfig } from './old';",
        "export { parseConfig } from './new';",
      ],
      [
        'a moved name under another one',
        "export { parseConfig as parse } from './old';",
        "export { parseConfig as parse } from './new';",
      ],
      [
        'a moved type',
        "export type { Config } from './old';",
        "export type { Config } from './new';",
      ],
      [
        'a moved name among others',
        "export { a, parseConfig, b } from './old';\nrun();",
        "export { a, b } from './old';\nexport { parseConfig } from './new';\nrun();",
      ],
      [
        'the first and the last name',
        "export { parseConfig, a, type Config } from './old'",
        "export { a } from './old'\nexport { parseConfig, type Config } from './new'",
      ],
      [
        'names on lines of their own',
        "export {\n  a,\n  parseConfig,\n  type Config,\n} from './old'; // public\n",
        "export {\n  a,\n} from './old'; // public\nexport { parseConfig, type Config } from './new';\n",
      ],
      [
        'types among others',
        "export type { A, Config } from './old';",
        "export type { A } from './old';\nexport type { Config } from './new';",
      ],
      [
        'the default export',
        'export { default as Page, a } from "./old";',
        'export { a } from "./old";\nexport { default as Page } from "./new";',
        defaultExport,
      ],
      [
        'names in a file with Windows line breaks',
        "export { a, parseConfig } from './old';\r\nrun();\r\n",
        "export { a } from './old';\r\nexport { parseConfig } from './new';\r\nrun();\r\n",
      ],
    ] satisfies [string, string, string, MovedExports?][]) {
      it(`should follow ${name}`, async () => {
        expect(await follow(before, moved)).toEqual({
          code: after,
          unclear: [],
        });
      });
    }

    it('should leave names that did not move', async () => {
      const code = "export { a, b as parseConfig } from './old';";

      expect(await follow(code)).toEqual({ code, unclear: [] });
    });
  });

  describe('export *', () => {
    const star = "export * from './old';";

    for (const [name, moved, added] of [
      ['a value and a type', both, 'export { parseConfig, type Config }'],
      ['only a type', onlyType, 'export type { Config }'],
    ] satisfies [string, MovedExports, string][]) {
      it(`should go on exporting ${name}`, async () => {
        expect(await follow(`${star}\n`, moved)).toEqual({
          code: `${star}\n${added} from './new';\n`,
          unclear: [],
        });
      });
    }

    for (const [name, code, moved] of [
      ['the new file is exported as well', `${star}\nexport * from './new';`],
      [
        'the file has its own export of that name',
        `${star}\nexport const parseConfig = 1;\nexport interface Config {}`,
      ],
      ['only the default export moved', star, defaultExport],
    ] satisfies [string, string, MovedExports?][]) {
      it(`should add nothing when ${name}`, async () => {
        expect(await follow(code, moved)).toEqual({ code, unclear: [] });
      });
    }

    it('should go on exporting everything as a type where the file does', async () => {
      expect(await follow("export type * from './old';")).toEqual({
        code: "export type * from './old';\nexport type { parseConfig, Config } from './new';",
        unclear: [],
      });
    });

    it('should not add a name that the file already re-exports', async () => {
      expect(
        await follow(`${star}\nexport { parseConfig, Config } from './old';`),
      ).toEqual({
        code: `${star}\nexport { parseConfig, Config } from './new';`,
        unclear: [],
      });
    });

    it('should point out a type that a JavaScript file cannot name', async () => {
      const code = "export *\n  from\n  './old';";

      expect(await follow(code, both, '/app/index.js')).toEqual({
        code: `${code}\nexport { parseConfig } from './new';`,
        unclear: [3],
      });
    });

    it('should point out a namespace, whose users are in other files', async () => {
      const code = "export * as old from './old';";

      expect(await follow(code)).toEqual({ code, unclear: [1] });
    });
  });

  describe('dynamic imports', () => {
    for (const [name, before] of [
      ['taken apart', "const { parseConfig } = await import('./old');"],
      ['used at once', "(await import('./old')).parseConfig();"],
      ['given to then', "import('./old').then((old) => old.parseConfig());"],
      [
        'taken apart in then',
        "import('./old').then(({ parseConfig: parse }) => parse());",
      ],
      [
        'kept in a constant',
        "const old = await import('./old');\nold.parseConfig(x.old, { old: 1 });",
      ],
      ['of a type', "let config: import('./old').Config;"],
      [
        'of the type of a value',
        "type P = typeof import('./old').parseConfig;",
      ],
    ] satisfies [string, string][]) {
      it(`should follow one ${name}`, async () => {
        expect(await follow(before)).toEqual({
          code: before.replace('./old', './new'),
          unclear: [],
        });
      });
    }

    it('should split one that takes other names too', async () => {
      expect(
        await follow(
          "it('a', async () => {\n  const { a, parseConfig: parse } = await import('./old');\n  parse(a);\n});",
        ),
      ).toEqual({
        code: "it('a', async () => {\n  const { a } = await import('./old');\n  const { parseConfig: parse } = await import('./new');\n  parse(a);\n});",
        unclear: [],
      });
    });

    it('should tell apart constants of the same name in different blocks', async () => {
      expect(
        await follow(
          "{ const old = await import('./old'); old.parseConfig(); }\n{ const old = await import('./old'); old.a(); }",
        ),
      ).toEqual({
        code: "{ const old = await import('./new'); old.parseConfig(); }\n{ const old = await import('./old'); old.a(); }",
        unclear: [],
      });
    });

    for (const [name, code] of [
      ['only runs the file', "await import('./old');\nparseConfig();"],
      [
        'takes other names',
        "const { a: parseConfig } = await import('./old');",
      ],
      ['does not mention what moved', "const load = () => import('./old');"],
    ] satisfies [string, string][]) {
      it(`should leave one that ${name}`, async () => {
        expect(await follow(code)).toEqual({ code, unclear: [] });
      });
    }

    for (const [name, code, moved] of [
      [
        'is used for other names as well',
        "const old = await import('./old');\nold.parseConfig(old.a);",
      ],
      [
        'is passed on',
        "const old = await import('./old');\nspy(old, 'parseConfig');",
      ],
      [
        'is passed on in an object',
        "const old = await import('./old');\nold.parseConfig({ key: old });",
      ],
      ['is assigned', "old = await import('./old');\nold.parseConfig();"],
      [
        'other files can use',
        "export const old = await import('./old'); // parseConfig",
      ],
      [
        'is kept as a promise',
        "const old = import('./old');\nold.then((module) => module.parseConfig());",
      ],
      [
        'code outside its block uses as well',
        "{ var old = await import('./old'); old.parseConfig(); }\nold.a();",
      ],
      [
        'keeps the rest of the names',
        "const { parseConfig, ...rest } = await import('./old');",
      ],
      [
        'shares its statement',
        "const { a, parseConfig } = await import('./old'), b = 1;",
      ],
      [
        'stands for the whole module',
        "type Old = typeof import('./old'); // Config",
      ],
      [
        'a framework takes the default export of',
        "const Page = lazy(() => import('./old'));",
        defaultExport,
      ],
    ] satisfies [string, string, MovedExports?][]) {
      it(`should leave one that ${name}, and point it out`, async () => {
        expect(await follow(code, moved)).toEqual({ code, unclear: [1] });
      });
    }
  });

  describe('JavaScript', () => {
    const js = '/app/file.js';

    for (const [name, before] of [
      [
        'a require() in a function',
        "function f() { const { parseConfig } = require('./old'); }",
      ],
      [
        'a member of a require()',
        "const parse = require('./old').parseConfig;",
      ],
      [
        'a type in a comment',
        "/** @type {import('./old').Config} */\nexport const config = {};",
      ],
      ['a re-export without spaces', "export{parseConfig}from'./old'"],
      [
        'an import() with a comment for the bundler',
        "import(/* webpackChunkName: 'x' */ './old').then((x) => x.parseConfig());",
      ],
    ] satisfies [string, string][]) {
      it(`should follow ${name}`, async () => {
        expect(await follow(before, both, js)).toEqual({
          code: before.replace('./old', './new'),
          unclear: [],
        });
      });
    }
  });

  it('should point out a module that is spread into the exports of another', async () => {
    const code = "module.exports = { ...require('./old') };";

    expect(await follow(code, both, '/app/index.js')).toEqual({
      code,
      unclear: [1],
    });
  });

  it('should point out an import tag in a comment', async () => {
    const code = "/** @import { Config } from './old' */";

    expect(await follow(code, both, '/app/file.js')).toEqual({
      code,
      unclear: [1],
    });
  });

  it('should leave the imports that TypeScript updates itself', async () => {
    const code = [
      "import { parseConfig } from './old';",
      "import old = require('./old');",
      "const { parseConfig: parse } = require('./old');",
    ].join('\n');

    expect(await follow(code)).toEqual({ code, unclear: [] });
  });
});

describe('movedExports', () => {
  it('should name what the file no longer exports', async () => {
    // Arrange
    const kept = 'export const kept = 1;\n';
    const before = `${kept}
export interface Options {}
export type Level = 1;
export function parse() {}
export const { read, write: { all } } = io;
export class Reader {}
export enum Mode {}
const internal = 1;
`;

    // Act
    const moved = await movedExports('/app/file.ts', before, kept);

    // Assert
    expect([...moved]).toEqual([
      ['Options', 'type'],
      ['Level', 'type'],
      ['parse', 'value'],
      ['read', 'value'],
      ['all', 'value'],
      ['Reader', 'value'],
      ['Mode', 'value'],
    ]);
  });

  it('should name what a CommonJS file no longer exports', async () => {
    const moved = await movedExports(
      '/app/file.js',
      'exports.kept = 1;\nexports.parse = () => {};\nmodule.exports.read = 1;\nlog.level = 1;\n',
      'exports.kept = 1;\n',
    );

    expect([...moved]).toEqual([
      ['parse', 'value'],
      ['read', 'value'],
    ]);
  });

  it('should name a default export by what importers ask for', async () => {
    const moved = await movedExports(
      '/app/page.tsx',
      'export default function Page() {}\n',
      '',
    );

    expect([...moved]).toEqual([['default', 'value']]);
  });

  it('should not name what the file still exports, now from elsewhere', async () => {
    const moved = await movedExports(
      '/app/file.ts',
      'function parse() {}\nexport { parse };\n',
      "import { parse } from './new';\nexport { parse };\n",
    );

    expect([...moved]).toEqual([]);
  });

  it('should count a type that shares its name with a constant as a value', async () => {
    const moved = await movedExports(
      '/app/file.ts',
      'export const Level = {};\nexport type Level = 1;\n',
      '',
    );

    expect([...moved]).toEqual([['Level', 'value']]);
  });
});
