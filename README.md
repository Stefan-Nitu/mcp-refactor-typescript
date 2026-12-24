[![NPM Version](https://img.shields.io/npm/v/mcp-refactor-typescript)](https://www.npmjs.com/package/mcp-refactor-typescript)
[![NPM Downloads](https://img.shields.io/npm/dm/mcp-refactor-typescript)](https://www.npmjs.com/package/mcp-refactor-typescript)
[![CI Status](https://github.com/Stefan-Nitu/mcp-refactor-typescript/actions/workflows/ci.yml/badge.svg)](https://github.com/Stefan-Nitu/mcp-refactor-typescript/actions/workflows/ci.yml)
[![MIT Licensed](https://img.shields.io/npm/l/mcp-refactor-typescript)](https://github.com/Stefan-Nitu/mcp-refactor-typescript/blob/main/LICENSE)

# MCP Refactor TypeScript

An MCP server that gives MCP clients TypeScript's own refactorings: rename symbols,
move files and declarations, extract functions and constants, organize imports and
apply quick fixes. It drives `tsserver`, the TypeScript language service editors use,
so TypeScript computes every edit; the server writes the edits to disk and reports each
one.

- Renames and moves update imports and references across the project.
- Every operation that edits files accepts `preview: true`, which returns the edits
  without writing them.
- Each response lists the changed files and every edit: line, column, old text, new text.
  It also says which type errors the edit caused, and where the old name is left, so there
  is no need to run `tsc` or search afterwards.

## Why use it

Claude can rename and move code by hand as well, but then it has to find and edit every
file that uses the name. With the server that is one call, and TypeScript decides what has
to change. Measured in a small shop app:

<!-- evals:start, written by `bun run evals` -->
| Request | With the server | Without it |
|---|---|---|
| Rename getUser to fetchUser everywhere. | 4 steps, 13 s, $0.08 | 19 steps, 44 s, $0.15 |
| Move parseConfig out of src/utils.ts into src/config.ts. | 6 steps, 18 s, $0.09 | 18 steps, 46 s, $0.15 |
| Move src/money.ts, src/pricing.ts and src/checkout.ts into a new folder src/billing. | 3 steps, 15 s, $0.08 | 14 steps, 40 s, $0.13 |
| Rename src/mailer.ts to src/email-client.ts. | 3 steps, 11 s, $0.07 | 13 steps, 36 s, $0.12 |
| Sort the imports in the files in src/routes, and remove the ones that are not used. | 7 steps, 39 s, $0.14 | 15 steps, 64 s, $0.21 |
| Move src/notifications.ts and its test into src/email/. | 4 steps, 20 s, $0.08 | 11 steps, 33 s, $0.11 |
| Add explicit return types to the functions in src/pricing.ts. | 4 steps, 11 s, $0.07 | 9 steps, 22 s, $0.09 |
| Remove everything that is unused in src/shipping.ts. | 4 steps, 25 s, $0.10 | 8 steps, 37 s, $0.12 |
| Remove the dead code from this project. | 8 steps, 60 s, $0.19 | 11 steps, 70 s, $0.21 |
| Fix the type errors in src/report.ts. | 9 steps, 33 s, $0.12 | 12 steps, 39 s, $0.13 |
| src/legacy.ts isn't used any more, delete it. | 5 steps, 17 s, $0.08 | 6 steps, 21 s, $0.08 |
| Pull the discount calculation in checkout() in src/checkout.ts into its own function. | 4 steps, 13 s, $0.07 | 5 steps, 17 s, $0.08 |
| I want to change formatPrice's signature. What uses it? | 4 steps, 18 s, $0.08 | 5 steps, 21 s, $0.09 |
| Rename load_user to fetch_user in app.py. | 4 steps, 7 s, $0.06 | 5 steps, 7 s, $0.06 |
| Fix the spelling of "recieve" in the comments in src/inbox.ts. | 5 steps, 8 s, $0.06 | 5 steps, 8 s, $0.06 |
| Give the 200 in src/checkout.ts a name. | 5 steps, 12 s, $0.07 | 5 steps, 11 s, $0.07 |
| Give toCents in src/money.ts an explicit return type. | 3 steps, 8 s, $0.06 | 3 steps, 7 s, $0.09 |

Averages of 3 runs with `claude-sonnet-5-6` on 2026-12-24. 51 of 51 runs passed with the server and 51 of 51 without it.
<!-- evals:end -->

## Installation

```bash
npm install -g mcp-refactor-typescript
```

This installs the `mcp-refactor-typescript` command. You can also run the server
through `npx` without installing it (see Quick Start).

From source:

```bash
git clone https://github.com/Stefan-Nitu/mcp-refactor-typescript.git
cd mcp-refactor-typescript
bun install
bun run build
```

The server runs on Node.js 20 or later. Developing it needs Bun 1.3.8 or later.

### Which TypeScript it uses

Your project does not need TypeScript installed: the server ships TypeScript 6.0. When
a `typescript` package resolves from the directory the server was launched in, that
copy is used instead, so edits match the version the project compiles with; TypeScript
4.9 and later work. TypeScript 7 no longer ships `tsserver`, so a project on 7 gets the
bundled 6.0.

The project should have a `tsconfig.json`: tsserver uses it to know which files belong
to the project.

## Quick Start

### Claude Code

```bash
claude mcp add --scope user mcp-refactor-typescript -- npx -y mcp-refactor-typescript
```

This adds the tools and the [skill](#skill) that goes with them.

### Claude Desktop

Add the server to Claude Desktop's configuration file:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "mcp-refactor-typescript": {
      "command": "npx",
      "args": ["-y", "mcp-refactor-typescript"]
    }
  }
}
```

If you installed it globally:

```json
{
  "mcpServers": {
    "mcp-refactor-typescript": {
      "command": "mcp-refactor-typescript"
    }
  }
}
```

Restart Claude Desktop to load it.

### MCP Inspector

Try the tools interactively in the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector npx -y mcp-refactor-typescript
```

If you installed it globally:

```bash
npx @modelcontextprotocol/inspector mcp-refactor-typescript
```

The Inspector prints the URL to open in your browser.

To list the tools from the command line instead:

```bash
npx @modelcontextprotocol/inspector --cli npx mcp-refactor-typescript@latest --method tools/list --connect-timeout 60000
```

`--connect-timeout` gives `npx` time to download the package on the first run.

## Paths must be absolute

Every path parameter (`filePath`, `sourcePath`, `destinationPath`, each entry of `files`,
`targetFolder`, `directory`) must be an absolute path. A relative or empty path is
rejected with an error that names the parameter and the server's working directory.
A relative path would resolve against that directory, which is wherever the MCP
client launched it and not necessarily the checkout being edited: an agent working in
a git worktree would otherwise change the main checkout. `rename_file`'s `name` is a bare
filename and `entrypoints` are regex patterns, so neither is a path. Up to 2.3.0,
relative paths were accepted.

## Tools

The server exposes 4 tools covering 16 operations. The `operation` argument picks the
operation within a tool.

| Tool | Operations |
|------|------------|
| `file_operations` | `rename_file`, `move_file`, `batch_move_files` |
| `code_quality` | `organize_imports`, `fix_all`, `remove_unused` |
| `refactoring` | `rename`, `extract_function`, `extract_constant`, `extract_variable`, `move_to_file`, `infer_return_type` |
| `workspace` | `find_references`, `refactor_module`, `cleanup_codebase`, `restart_tsserver` |

### Operations

Operations that act on code take `filePath` and `text`: the name of a symbol, or the
expression to extract. Only whole words count, so `user` never selects `username`. When
the file has `text` in more than one place, the answer asks for the 1-based `line`. Every
operation that edits files also takes `preview`. `?` marks an optional parameter.

| Operation | Parameters | What it does |
|-----------|------------|--------------|
| `rename_file` | `sourcePath`, `name` | Renames a file in its directory (`name` is the new filename) and updates imports of it. |
| `move_file` | `sourcePath`, `destinationPath` | Moves a file to `destinationPath` (a full path including the filename) and updates imports. |
| `batch_move_files` | `files`, `targetFolder` | Moves each file into `targetFolder`, one at a time, updating imports. A file that fails is reported and the others still move. |
| `organize_imports` | `filePath` | Sorts the imports of a file, or of every file in a folder, and removes unused ones. |
| `fix_all` | `filePath` | Gives each error in a file, or in every file of a folder, the one fix TypeScript prefers, in rounds until no fixable error is left, at most 10, and lists the errors that stay. A fix can edit other files. Like `remove_unused`, it keeps unused parameters, and an unused declaration that may have side effects. |
| `remove_unused` | `filePath` | Removes unused imports, variables and functions from a file, or from every file in a folder, and what only those used, also under `noUnusedLocals` and `noUnusedParameters`. Keeps an unused declaration whose initializer may have side effects, such as `const server = app.listen(3000)`, and a parameter that callers may still pass, and names them in the message. For one file it also says which exports no other file uses, and whether a module it no longer imports was still loaded. |
| `rename` | `filePath`, `text`, `name`, `line`? | Renames a symbol and every reference to it, also in the factory of a mock. `filePath` can be the project folder when you do not know the file. |
| `extract_function` | `filePath`, `text` or `line` and `endLine`, `name`? | Extracts an expression or a block of lines into a function, at module scope when TypeScript offers it. |
| `extract_constant` | `filePath`, `text`, `name`?, `line`? | Extracts a plain value into a constant for the whole file, and any other expression into a `const` in the enclosing scope. |
| `extract_variable` | `filePath`, `text`, `name`?, `line`? | Extracts `text` into a `const` in the enclosing scope. |
| `move_to_file` | `filePath`, `text`, `destinationPath`?, `includeHelpers`?, `line`? | Moves a top-level declaration to `destinationPath`, or to a new file named after it, and updates imports. It takes along the types, constants and functions that only that declaration uses, unless `includeHelpers` is `false`. |
| `infer_return_type` | `filePath`, `text`?, `line`? | Adds an explicit return type to a function, or without `text` to every function at the top level of the file. |
| `find_references` | `filePath`, `text`, `line`? | Lists every reference to a symbol, grouped by file. Changes nothing. `filePath` can be the project folder, as in `rename`. |
| `refactor_module` | `sourcePath`, `destinationPath` | `move_file`, then `organize_imports` and `fix_all` on the files the move touched, including the module at its new location. |
| `cleanup_codebase` | `directory`, `deleteUnusedFiles`?, `entrypoints`? | Runs `organize_imports` on every `.ts` and `.tsx` file under `directory`, skipping `node_modules`, `dist` and dot-directories. With `deleteUnusedFiles: true` it first runs [tsr](https://github.com/line/tsr), which removes unused exports and **deletes files** not reachable from `entrypoints`. What comes from a call stays, as in `remove_unused`. |
| `restart_tsserver` | none | Stops tsserver and starts a new one. |

An operation that moves or renames a file refuses a destination that already exists, in a
preview too, and changes nothing.

The extract operations generate a name when `name` is omitted. [docs/OPERATIONS.md](docs/OPERATIONS.md)
has examples for each operation; clients can also read it from the server as the
`operations://catalog` resource.

## Skill

The server ships an [Agent Skill](https://agentskills.io), `refactoring-typescript`, and
serves it through MCP's [Skills extension](https://modelcontextprotocol.io/extensions/skills/overview).
A client that supports the extension offers the skill once the server is connected;
there is nothing else to install. The skill covers what the tools leave to you: how to
reach usages in other packages of a monorepo, and what to check before deleting dead
code.

Claude Code 2.1.331 or later loads it when a task calls for it. To run it yourself, type
`/mcp-refactor-typescript:refactoring-typescript`, starting with the name you gave the
server. Claude Code does not load skills from servers in `claude -p`, in the Agent SDK
or from `claude_desktop_config.json`; its documentation lists
[the supported setups](https://code.claude.com/docs/en/mcp#where-mcp-skills-are-supported).

If the skill is missing, start a new session first: the first start with `npx` includes
the download, which can take longer than Claude Code waits. After an upgrade from 3.1.0
or earlier, it can stay missing for up to 7 days, because Claude Code remembers, for each
project folder, that the old server didn't answer in time. To make it ask again, run this
in that folder, then start a new session:

```bash
MCP_PROTOCOL_NEGOTIATION=auto claude mcp get mcp-refactor-typescript
```

For a client without the extension, copy
[`skills/refactoring-typescript`](skills/refactoring-typescript) into its skills
directory, such as `.claude/skills/`. Where the server already provides the skill, a
copy makes it appear twice.

## Response Format

Every call returns one text item holding JSON, without the line breaks shown here:

```json
{
  "tool": "refactoring",
  "operation": "rename",
  "status": "success",
  "message": "Renamed to \"getUserProfile\"\n\nNothing else in the repository has \"getUser\".\n\nType check: no errors in the 2 changed files and the rest of the project (12 files).",
  "data": {
    "filesChanged": [
      {
        "file": "user.ts",
        "path": "/path/to/project/src/user.ts",
        "edits": [
          { "line": 1, "column": 17, "old": "getUser", "new": "getUserProfile" }
        ]
      },
      {
        "file": "main.ts",
        "path": "/path/to/project/src/main.ts",
        "edits": [
          { "line": 3, "column": 13, "old": "getUser", "new": "getUserProfile" },
          { "line": 1, "column": 10, "old": "getUser", "new": "getUserProfile" }
        ]
      }
    ],
    "nextActions": [
      "organize_imports - Clean up import statements",
      "fix_all - Fix any type errors from rename"
    ]
  }
}
```

- `status` is `"success"` or `"error"`. On `"error"` the MCP result also carries
  `isError: true`, which is what clients check.
- `message` summarizes the result. After an edit it ends with the type errors that the
  edit caused, and after a rename or move it lists the lines that still have the old name.
  For `find_references` it is the result: the references, grouped under each file's
  absolute path.
- `data.filesChanged` has one entry per changed file: `file` is the file name, `path`
  the absolute path, and each edit gives the 1-based `line` and `column` in the file as
  it was before the operation, the `old` text and the `new` text. The exception is a
  `fix_all` that took more than one round: each round's edits refer to the text the
  rounds before it left. Within a file, edits are usually listed bottom-up, the order
  they are applied in. `filesChanged` is empty on failure and for operations that
  change nothing.
- `data.preview` appears only with `preview: true`:
  `{ "filesAffected": 2, "estimatedTime": "< 1s", "command": "Run again with preview: false to apply changes" }`.
  `estimatedTime` is a fixed estimate, not a measurement.
- `data.nextActions` appears when the operation suggests follow-up operations.

### Errors

A failed operation has the same shape with `"status": "error"` and an empty
`filesChanged`. The message says what failed and what to try:

```json
{
  "tool": "refactoring",
  "operation": "rename",
  "status": "error",
  "message": "\"getUsr\" is not in /path/to/project/src/user.ts.",
  "data": { "filesChanged": [] }
}
```

Invalid input comes back in one of two forms, both with `isError: true`:

- A parameter of the wrong type, a relative path, an unknown `operation`, or a missing
  parameter that every operation of the tool needs is rejected by the MCP SDK before
  the server sees the call. The content is plain text, not JSON:
  `Input validation error: Invalid arguments for tool refactoring: line: Invalid input: expected number, received string`
- A parameter that only some operations need, such as `text` for `find_references`, is
  checked by the server and reported in the JSON shape above, with a message such as
  `"Invalid input:\n  • text is required for find_references\n\nCheck the input parameters and try again"`.

[docs/ERROR-HANDLING.md](docs/ERROR-HANDLING.md) covers every failure path.

## Examples

These are the `params` of an MCP `tools/call` request. Replace `/path/to/project` with
the absolute path of your project.

### Preview a rename

```json
{
  "name": "refactoring",
  "arguments": {
    "operation": "rename",
    "filePath": "/path/to/project/src/user.ts",
    "text": "getUser",
    "name": "getUserProfile",
    "preview": true
  }
}
```

The response lists the edits and nothing is written. Send it again without `preview`
to apply them.

### Extract a function

```json
{
  "name": "refactoring",
  "arguments": {
    "operation": "extract_function",
    "filePath": "/path/to/project/src/checkout.ts",
    "line": 14,
    "endLine": 19,
    "name": "calculateDiscount"
  }
}
```

For an expression within one line, pass it as `text` instead of the two lines.

### Move a declaration to another file

```json
{
  "name": "refactoring",
  "arguments": {
    "operation": "move_to_file",
    "filePath": "/path/to/project/src/utils.ts",
    "text": "parseConfig",
    "destinationPath": "/path/to/project/src/config/parser.ts"
  }
}
```

### Move several files

```json
{
  "name": "file_operations",
  "arguments": {
    "operation": "batch_move_files",
    "files": [
      "/path/to/project/src/utils/string.ts",
      "/path/to/project/src/utils/number.ts"
    ],
    "targetFolder": "/path/to/project/src/lib"
  }
}
```

Each file keeps its name. The files move one after another, not as one transaction: if
one fails, the others still move and the message lists the failure. Of two files with the
same name, the first moves and the second fails.

### Delete unused files

```json
{
  "name": "workspace",
  "arguments": {
    "operation": "cleanup_codebase",
    "directory": "/path/to/project",
    "deleteUnusedFiles": true,
    "entrypoints": ["src/main\\.ts$", "src/cli\\.ts$"],
    "preview": true
  }
}
```

- With `deleteUnusedFiles: true`, `directory` must be the project root: the directory
  that contains the `tsconfig.json` tsr reads. The server refuses any other directory,
  because without that `tsconfig.json` tsr falls back to default compiler options and
  can judge files that are in use unreachable, then delete them.
- `entrypoints` is required with `deleteUnusedFiles: true`, except in a preview, which
  without it starts from the `main`, `index`, `app` and `server` files. Each entry is a
  regular expression matched against each file's absolute path (its real path, when the
  project is reached through a symlink); a file not reachable through imports from a
  matching file is deleted. These count without a pattern: tests, mocks, stories and config
  files, every file that `package.json`, a config, a shell script or a GitHub workflow names
  by its path, and source files under `directory` that `tsconfig.json` leaves out, such as
  scripts.
- The server checks `entrypoints` before tsr runs: each must be a valid regular
  expression, and together they must match a source file other than a `.d.ts` among the
  files `tsconfig.json` includes. tsr also counts every `.d.ts` file as an entrypoint,
  so patterns that matched nothing else would leave it deleting everything those files
  do not import.
- The preview writes nothing and lists the exact code that would go. It also says where
  that was traced from, where else the repository has the names of what goes, which lines
  load files by a path that is only known when they run, and what only tests use.
- tsr only finds the code, and the server writes the changes once it has finished. So when
  tsr fails, nothing has changed. A failure while writing is not rolled back.
- Without `deleteUnusedFiles`, the operation only organizes imports, and `directory`
  can be any directory.

## Development

### Layout

```
src/
├── index.ts                       MCP server: registers the tools, the operations://catalog resource and the skill
├── operation-name.ts              Operation names
├── registry.ts                    Builds every operation around one tsserver client
├── tools/                         The four tools and their input schemas
├── operations/                    One file per operation
│   └── shared/                    Edit application, file discovery, file moves, tsserver readiness, side-effect guard
├── language-servers/typescript/   tsserver client, message parser, tsserver lookup
├── resources/                     Serves docs/OPERATIONS.md
└── utils/                         Logger (stderr), telemetry, validation messages
skills/refactoring-typescript/SKILL.md The skill the server serves
scripts/fresh-install-smoke-test.mjs   Installs the packed server and refactors a project that has no TypeScript
```

### Commands

```bash
bun run build                # compile to dist/
bun run test                 # the whole suite; build first, three test files run dist/index.js
bun test --timeout 30000 src/operations/__tests__/rename.integration.test.ts   # one file
bun run check                # typecheck and lint
bun run test:fresh-install   # pack, install and run the server outside this repository
bun run evals                # what Claude does with and without the server; costs about $11
```

[docs/TESTING.md](docs/TESTING.md) explains the test layout and how to run subsets.

## Architecture

One tsserver process serves every call, and calls run one at a time: a call that
arrives while another is running waits for it to finish. The server starts tsserver at
launch when there are TypeScript or JavaScript files in its working directory or up to
two levels below it, and otherwise on the first call. Before each operation, the files
the server has open in tsserver are re-synced with the disk, so changes made outside
the server, in an editor or by git, are seen. An operation asks tsserver for edits,
applies them to the file contents itself and writes the files. Logs go to stderr;
stdout carries only the MCP protocol.

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the details.

## Documentation

- [OPERATIONS.md](docs/OPERATIONS.md): what each operation does, with examples. Also served as the `operations://catalog` resource.
- [ARCHITECTURE.md](docs/ARCHITECTURE.md): how a tool call reaches tsserver, and how edits are computed and written.
- [ERROR-HANDLING.md](docs/ERROR-HANDLING.md): how failures are reported to clients.
- [TESTING.md](docs/TESTING.md): test layout, conventions and how to run the tests.
- [DEV_NOTES.md](docs/DEV_NOTES.md): past mistakes and the rules they left behind.
- [TDD.md](docs/TDD.md): the test-first workflow contributions follow.
- [MCP-TYPESCRIPT-README.md](docs/MCP-TYPESCRIPT-README.md): a copy of the MCP TypeScript SDK's README.

## Troubleshooting

### tsserver does not start

Operations fail with a message containing `Could not spawn tsserver at <path>: …` or
`tsserver at <path> exited with code …`. `<path>` shows which TypeScript the server
picked: the one that resolves from its working directory, or its bundled copy.

1. If `<path>` is in your project, check that project's TypeScript version: 4.9 and later work.
2. Set `LOG_LEVEL=debug` in the server's environment to log tsserver's stderr.
3. Call `restart_tsserver` to start a new tsserver.

### "TypeScript is still indexing the project"

tsserver had not reported the project as loaded within 5 seconds. Call the operation
again.

### A rename or find_references misses files

1. A rename's message ends with a warning when indexing had not finished or file
   discovery timed out. Run the operation again.
2. The server looks in the folder of the nearest `tsconfig.json`, including files its
   `include` leaves out. It reaches another package of a monorepo only after
   `find_references` was called on the import in one of that package's files. In a git
   repository, a rename lists the lines anywhere that still have the old name.
3. Call `restart_tsserver` after changing `tsconfig.json`.

### Imports are not updated after a move

1. The files are the same as above. `move_to_file` ends its message with the lines it
   could not follow, such as `const utils = await import('./utils.js')` when more than the
   moved symbol is taken from `utils`. An `import()` in a file that does not name the
   symbol, such as a loader that other files call, is not reported. A computed specifier
   such as ``import(`./${name}.js`)`` cannot be followed.
2. The paths in `vi.mock()`, `jest.mock()`, `mock.module()` and other calls that take a
   module are updated like imports. Any other string that holds the path is matched as
   text, and only when it is written relative to the file and ends in `.js`, such as
   `fork('./worker.js')`.

## Contributing

1. Fork the repository and create a branch.
2. Write a failing test first ([docs/TDD.md](docs/TDD.md)), then make it pass.
3. Run `bun run check`, then `bun run build` and `bun run test`.
4. Open a pull request.

## License

MIT. See [LICENSE](LICENSE).

## Related Projects

- [Model Context Protocol](https://modelcontextprotocol.io): the MCP specification and documentation
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk): the SDK this server uses
- [MCP Servers](https://github.com/modelcontextprotocol/servers): reference MCP server implementations
