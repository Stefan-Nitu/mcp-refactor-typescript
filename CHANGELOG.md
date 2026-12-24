# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### ✨ Added

- **Every edit is checked**: the answer says which type errors an operation caused, and which lines in the repository still have the old name after a rename or move. Errors that were there before are not blamed on it. Claude used to run `tsc`, `git diff` and a search after each call to find this out. In a project with more than 100 files only the changed ones are checked, and the check stops after 5 seconds.
- **A name is enough**: `line` is optional. The server finds the declaration of `text` in the file, and asks for the line only when there is more than one. A line that an earlier edit moved no longer fails the call. For `rename` and `find_references`, `filePath` can be the folder of the project.
- **`extract_function` can extract a block of lines**: with `line` and `endLine` instead of `text`. What comes back is a `const` when nothing assigns it later. When TypeScript cannot extract the block, the message has its reason.
- **`organize_imports`, `fix_all` and `remove_unused` take a folder**: one call does every source file in it, and the answer has a line for each that changed or has something left.
- **`remove_unused` names the exports that no other file uses**, which it leaves. It also says whether a module that a file no longer imports was still loaded until then.
- **`infer_return_type` can do a whole file**: without `text` it adds the return type of every function and method at the top level of the file in one call.

### 🐛 Fixed

- **Moving a file corrupted dynamic imports of it**: tsserver updates `import('./util.js')` itself, and the mock path updater then edited the same text again, so unless the new name had the same length the result was `import('./mathematics.jstics.js')`, or lost its closing quote, and the call reported success. `rename_file`, `move_file`, `batch_move_files` and `refactor_module` were affected. A path tsserver already edits is now left to it.
- **`rename`, `find_references` and the file moves missed tests and scripts outside `tsconfig.json`**: the files its `include` leaves out were only looked for when nothing inside the project imported the target, so one import inside was enough to leave every test with the old name, and the call reported success without a warning. They are now always looked for. Only those whose text contains the module's name or the symbol are loaded, because loading all 2,000 tests of a large project made the first rename take 18 seconds; it now takes 1.7. Moving a batch there went from 31 seconds to 3.4.
- **Mock paths were left on the old file**: `vi.mock('./service')` and `vi.mock('./service.ts')` were not recognised, only paths ending in `.js`, and a file that mocks a module without importing it was never looked at. Both are now updated. Without `.js` a path counts only in a call that takes a module, so a link such as `href="./service"` is left alone.
- **`move_to_file` made a file import a type from itself**: moving code into a file that already declares an interface or type alias it uses, for instance `Config` first and then `DEFAULTS: Config`, added `import { Config } from './config'` to `config.ts`, which does not compile (TS2440), and the call reported success. TypeScript's refactor does not see types that are already in the destination. Such an import is now left out.
- **Several `move_to_file` calls in a row could damage files**: tsserver can hear of a write only after the next call has started, and that call was then computed from the text before the previous one. Code landed in the middle of other code, an import became `import { mile, yfrom './units.js'`, or the call failed with `No edits generated`. The destination and every file that imports the source are now sent to tsserver first.
- **`move_to_file` missed tests and scripts outside `tsconfig.json`**: tsserver computes this refactor within one project, so they kept importing the symbol from the old file. The other projects that contain the file are now asked too. This also reaches another package of a monorepo after `find_references` was called on the import in one of its files, as with `rename`.
- **`move_to_file` wrote double quotes in single-quote projects** when the source file had no imports, because TypeScript copies the quotes of the first one. The quotes now follow the strings in the source, the destination or the files that import it.
- **`move_to_file` missed names in `{ name }`**: when the rest of the file, or the moved code, used a name only in an object such as `{ parseConfig }` or in a list such as `export { parseConfig }`, the import for it was missing. An import that was still used that way could be removed as well. The files did not compile, and the call reported success. TypeScript's refactor takes such a name for a declaration. A symbol in an export list is imported back, so the old file still exports it.
- **`move_to_file` did not import names from a destructuring**: moved code that uses `a` got no import when `const { a, b } = …` stayed in the old file.
- **A symbol moved between CommonJS files was `undefined`** when the old file exports it by name, as in `module.exports = { parseConfig }` or `exports.parseConfig = parseConfig`: the new file did not export it.
- **Moves turned `.ts` imports into `.js` in tests and scripts outside `tsconfig.json`**: tsserver does not apply the project's `allowImportingTsExtensions` to them, so `move_file` and `rename_file` pointed them at a file that does not exist.
- **Edits at the end of a file were off by a line break**: tsserver can give the end of a file as a position past its last line break. An insertion there was glued to the last line, and removing the last declaration left an empty line behind.
- **`move_to_file` left re-exports and dynamic imports on the old file**: `export { parseConfig } from './utils'`, `await import('./utils')` and `import('./utils').Config` went on naming the file that the symbol had left, and an `export * from './utils'` no longer exported it, so the project stopped compiling and the call reported success. TypeScript's refactor only updates `import` statements. These are now updated too, and split in two when they also take something that stays. An `export *` gets an export of what moved next to it. Lines that cannot be followed, such as `const utils = await import('./utils')` when more than the moved symbol is taken from it, are named in the message.
- **Files that import a test helper were missed**: for something declared in a file that `tsconfig.json` leaves out, such as `tests/helpers.ts`, no search for other files took place, so `rename`, `move_to_file` and the file moves left the tests that import it with the old name or path, and `find_references` did not list them. The folder of the nearest `tsconfig.json` is now searched for these as well.
- **The call after a large move was slow**: each file that the move had changed was sent to tsserver by itself, and tsserver rebuilds its program every time. After `move_file` on a module with 1,000 importers, the next call took 29 seconds, close to the 30 at which it fails; it now takes 1.4. The files are sent in one request.
- **Renaming a local variable was slow in a large project**: every test that has the same word was loaded, though no other file can use the variable. With 2,000 such tests it took 16 seconds, and made every later call slow as well; it now takes 0.6. The same goes for `find_references`, and for any name that its file does not export.
- **The server could stay behind after its client was gone**: on exit it waited without a limit for its last log lines to be written. When the client disappeared while the server was stopping tsserver, or had never read the log and the pipe was full, it hung, and so did the emergency exit after 5 seconds. It now waits one second at most. A client that reads the log still gets the last line. When the client disappeared while the server was writing an answer, the server did not even start to shut down: the MCP SDK then stops reading stdin, so its end went unnoticed. It now also shuts down when stdout closes.
- **`cleanup_codebase` deleted code that tests and scripts still use**: with `deleteUnusedFiles: true` it looked only at the files `tsconfig.json` includes, so an export that just a test or a script outside it uses was removed, and a file that only those import was deleted. A test inside the project was deleted as well unless a pattern in `entrypoints` matched it. Tests, and source files that `tsconfig.json` leaves out, now count as entry points.
- **`cleanup_codebase` deleted files that a tool loads**: nothing imports `vitest.config.ts`, its setup file, a mock in `__mocks__`, a story, or what a script in `package.json` runs, so they went as well when `tsconfig.json` includes them. Files with such a name, and those that `package.json`, a config, a shell script or a GitHub workflow names by their path, now count as entry points.
- **`cleanup_codebase` deleted files that are loaded without an import**: with `require()`, `new URL('./worker.ts', import.meta.url)`, the type `import('./user').User`, a path in a call such as `spawn('bun', ['scripts/run.ts'])`, or from a `.vue`, `.svelte`, `.astro`, `.mdx` or `.html` file. All of that counts as a use now.
- **`cleanup_codebase` removed code that runs**: in a file with an unused export, `const server = app.listen(3000)` went as well when nothing read `server`, and the answer did not mention it. A value that comes from a call stays now, as in `remove_unused`, and the answer names it.
- **`remove_unused` and `fix_all` removed parameters that callers still pass**: `GET(request, { params })` became `GET({ params })`, which gets the request instead, and an Express error handler lost `next`, without which it is none. They stay now, and the answer names them. Only a function that no other file can reach loses a parameter, when no call passes it.
- **Tests that import through a path alias were missed**: tsserver does not know the `paths` of `tsconfig.json` in the files it leaves out, so `rename`, `move_to_file` and the file moves left a test with `import { getUser } from '@/users'` as it was, and `find_references` did not list it. Those files now get the aliases.
- **`rename` mishandled short forms**: `{ user }` is a property and a variable in one, and both got the new name. Renaming a property left `return { tier }` with a variable that no longer existed, renaming a variable changed what an object looks like, and renaming a variable from `const { name } = user` renamed the property in the whole project. It now writes `{ user: account }`.
- **What `rename` did depended on the line it was given**: at a use of a variable from `const { user } = props` it renamed the property as well, and at the import of a function it missed the mocks. It now always starts from the declaration. A name from `node_modules` is refused, where the answer used to be a success without a change.
- **`rename` left tests with mocks failing**: in `vi.mock('./users', () => ({ getUser: vi.fn() }))` the name stayed, so the mock no longer had what the code asks for. It now follows, and `find_references` lists it. The same goes for `jest.mock`, `vi.doMock` and `mock.module`.
- **Mock paths went stale in three cases**: `vi.mock('@/mailer')` through an alias, `vi.mock('./services')` for the index of a folder, and the mocks inside a test that moves to another folder. They are now updated like imports, also with a type argument, as in `vi.importActual<typeof import('./service')>('./service')`.
- **`extract_function` broke code that uses `this`**: from a method of a class it made an inner function, in which `this` is undefined. It now makes a method, with the name that was asked for. When only an inner function is possible, it refuses.
- **`{}` became `{ }`** in what `organize_imports`, `move_to_file` and `extract_function` wrote, so a file with `export {};` changed although its imports were in order.
- **Moved code got too many blank lines**: a new file started with a blank line, had two after its imports, or one between a doc comment and its function.
- **`remove_unused` stopped half-way**: what only the removed code used stayed, such as the type of a parameter of an unused function, and so did the blank lines around it.
- **`organize_imports` reported changes it had not made**: tsserver takes out imports that are in order and puts them back, and that was reported as a change. `cleanup_codebase` said it had organized the imports of 16 files in a project where none had changed.
- **`cleanup_codebase` did not say what it removed**: `filesChanged` was empty after a run with `deleteUnusedFiles: true`, although files had changed. The preview and the real run now both have the exact code that goes, and tell it from the names that only lose `export`.

### 🔧 Changed

- **The tool descriptions say what the tools do not do**: they claimed to update all imports and fix all errors, and that grep misses usages it finds. They now name what is left out, and say that the answer has it. The server instructions mention return types and dead code.
- **`fix_all` lists the errors it leaves**: an error without a quick fix, such as a wrong type, stayed without a word, so only a type check showed it. The message now lists what is left in the file, with the lines.
- **`move_to_file` takes helpers along**: the types, constants and functions that only the moved code uses move with it, and the message names them. They used to stay, exported, and the new file imported them from the old one, which is what `includeHelpers: false` still does.
- **`extract_constant` puts a plain value above the function**, for the whole file to use, and says where else the file has it. Any other expression stays in the enclosing scope, and so does a plain value that code further up could need before it is set. Before, it did the same as `extract_variable`.
- **The preview of `cleanup_codebase` answers what one checks before deleting**: where everything was traced from, where else the repository has the names of what goes, which lines load files by a computed path, what only tests use, and what is unused inside the files. It no longer needs `entrypoints`.
- **Answers are half as long**: the JSON is no longer indented.

### ✅ Testing

- **Evals for the tool descriptions**: `evals/` gives Claude seventeen requests in a small project and checks the files it leaves behind, which tools it used and whether a call failed. `bun run evals` runs them with and without the server, and puts the results in the README. See `evals/README.md`.

## [4.0.0] - 2026-12-20

### ✨ Added

- **A skill that ships with the server**: `refactoring-typescript`, served through MCP's Skills extension, so a client that supports it, such as Claude Code or VS Code, offers the skill without an install. It covers what the tools do not report: how to reach usages in files TypeScript has not loaded, such as tests outside `tsconfig.json` or another package of a monorepo, mock paths that go stale, and what to check before `cleanup_codebase` deletes anything.
- **MCP 2026-07-28**: the server answers clients that open with `server/discover`. Clients that open with `initialize` are served as before.

### 🔧 Changed

- **Breaking: Node.js 20 or later is required**: serving skills takes version 2 of the MCP SDK, which does not support Node.js 18.
- **Input that the SDK rejects reads differently**: the message no longer starts with `MCP error -32602:` and names the parameter first, as in `Input validation error: Invalid arguments for tool refactoring: line: Invalid input: expected number, received string`. It still carries `isError`. A call to a tool that does not exist is now answered with a JSON-RPC error instead of a result with `isError`.
- **The bundled TypeScript is now 6.0**: a project with no TypeScript of its own, or one on TypeScript 7, which ships no tsserver, had its edits computed by TypeScript 5.9. The server now ships 6.0.3, the newest release that still has tsserver.

### 🐛 Fixed

- **Moving a file onto an existing one destroyed it**: `move_file`, `rename_file`, `batch_move_files` and `refactor_module` overwrote whatever was at the destination and reported success, and a preview did not mention it. Two files with the same name in one batch, such as two `index.ts`, left only the last. A destination that already exists is now refused before anything is written, in a preview too. In a batch the other files still move. A rename that changes only the case of a name still works on a case-insensitive disk.
- **A `batch_move_files` preview hid the files that would fail**: it gave only the number that would move. It now lists each failure, as a real run does.

### ✅ Testing

- The skill is read through the SDK's verifying client, and a test fails when it names a tool or an operation that does not exist. Another covers the `find_references` call it recommends for loading files outside `tsconfig.json`, so that a rename reaches them. The fresh-install test checks that the packed server serves it. A client that probes with `server/discover` and then falls back to `initialize` has a regression test.
- Each move operation has a test that a taken destination leaves every file as it was, and the batch is tested with two files of the same name, for real and in a preview.

## [3.1.0] - 2026-10-05

### ✨ Added

- **Server instructions that say when to use each tool**: clients that load tool definitions only when the model searches for them, such as Claude Code, Codex and VS Code with recent models, showed the model just the tool names, so the guidance in the tool descriptions never reached it. The initialize response now carries `instructions` that map common edits to the four tools and point to the `operations://catalog` resource.

## [3.0.0] - 2026-10-05

### 🔒 Security

- **tsr could read a `cleanup_codebase` entrypoint as an option**: the patterns reached tsr as an ordinary argument, so one such as `--write=main\.ts$` switched it to writing, and a preview deleted files. The patterns now follow `--`, and are checked before tsr runs (see Fixed).

### 🔧 Changed

- **Breaking: every path parameter must be absolute**: `filePath`, `sourcePath`, `destinationPath`, each entry of `files`, `targetFolder` and `directory`. A relative path resolved against the server's own working directory, which is wherever the client launched it, so from a git worktree a rename edited the main checkout and reported success. A relative path is now rejected with `isError`, and the message names the parameter and the server's working directory; an empty path gets the same message. `rename_file`'s `name` and the `entrypoints` patterns are not paths and are unchanged.
- **ARCHITECTURE, ERROR-HANDLING and TESTING describe this server**: they were generic MCP server guides written around an Xcode server. The README and the operations catalog were corrected to match the code.

### 🐛 Fixed

- **tsserver never saw a change to a file it had open**: tsserver stops reading an open file from disk, and nothing sent a file again, so an edit made afterwards — by an editor, by git, or by the server's own previous operation — was invisible, and edits computed from the old text landed on the new one. A rename after a comment was added above the function wrote `// Utilities forbarmputing values` and reported success. Before each operation, every open file whose modification time or size has changed is now sent again, and one deleted from disk is closed.
- **Operations timed out on projects using TypeScript older than 5.6**: the server prefers the project's own TypeScript, and tsserver before 5.6 never answers `open` or `close`, so each operation that opened a file waited out the 30-second timeout on its first `open` and failed with `Request open timed out`. Both are now sent without waiting for a reply. Checked against TypeScript 4.9.
- **tsserver could not start without `node` on `PATH`**: it was spawned as a bare `node`, and desktop MCP clients can start the server through an absolute path to Node with a minimal `PATH`, where every operation failed with `spawn node ENOENT`. tsserver now runs on the Node that runs the server.
- **Requests to an exited tsserver waited 30 seconds each**: the client kept writing to the dead process, and file discovery retries a request up to 30 times, so a tsserver that died during discovery could stall one call for about 15 minutes. Such requests now fail at once, and an `EPIPE` from a write that reaches tsserver as it dies, which could crash the server, is logged instead.
- **tsserver's errors reached users as `undefined`**: tsserver gives a failed request's reason in the response's `message`, and the client read it from the body, which a failure does not have. The error now carries the first line of tsserver's message, such as `Error processing request. No Project.`; the full text is logged at debug level.
- **`text` matched inside longer identifiers**: the first occurrence on the line was taken even inside a longer name, so renaming `user` on a line where `username` came first renamed `username`. `text` now matches only where it is not part of a longer identifier, and the message says when that leaves no match.
- **`find_references` printed bare file names**, so two `index.ts` files looked the same. It now prints each file's absolute path.
- **`refactor_module` never organized or fixed the module it moved**: it ran `organize_imports` and `fix_all` only on the files the move edited, which need not include the module, and it listed the module's own edits under its old path, which the move had deleted. The module is now organized, fixed and reported at its new location.
- **`fix_all` applied competing fixes together**: every fix family offered for any error was applied, so a name that could be imported or declared as a stub got both, which do not compile together (TS2440), and fixes computed from the same text could collide. An error whose alternatives had no family got none. Each error now gets only the fix TypeScript prefers, applied in rounds, each computed from the text the previous round left; a run that stops at the 10-round limit says fixable errors are left. A preview runs the same rounds and writes nothing.
- **`remove_unused` found nothing under `noUnusedLocals` or `noUnusedParameters`**: those options turn unused code into errors, which TypeScript reports among the semantic diagnostics instead of the suggestions, and only the suggestions were read. Both are read now.
- **`remove_unused` left unused imports in place**: a lone `import { a }`, or `b` in `import { a, b }`. It now removes each unused import binding.
- **`remove_unused` deleted calls along with the variables they initialized**: `const server = app.listen(3000)` went, call and all. A declaration whose initializer may have side effects is now kept and named in the result.
- **`fix_all` under `noUnusedLocals` deleted code with side effects**: its fixes for unused declarations removed `const server = app.listen(3000)` the same way, and the fix for a lone unused variable also deleted the writes to it, `handle = setInterval(…)` included. Both are now kept and named in the result, as in `remove_unused`.
- **`cleanup_codebase` run from a subfolder could delete files that are in use**: tsr takes compiler options only from a `tsconfig.json` in the directory it runs in, so pointed at `src` it used the defaults, lost `paths` and the rest, and could judge imported files unreachable. With `deleteUnusedFiles`, `directory` must now be the project root, and the message names the nearest one.
- **`cleanup_codebase` entrypoints that matched no source file could delete everything**: tsr counts every `.d.ts` file as an entrypoint besides the files the patterns match, so patterns that matched none of those — a typo, a file `tsconfig.json` leaves out, a path spelled through a symlink — left it tracing from the declaration files alone, and a real run deleted everything they do not import. The patterns are now checked before tsr runs: each must be a valid regular expression, and together they must match a source file other than a `.d.ts` among the files `tsconfig.json` includes, compared by real path as tsr compares them.
- **`cleanup_codebase` reported tsr's failures as success**: a real run took any exit code 1 for success, though `tsr --write` exits 0 whenever it succeeds, and a preview took tsr's argument errors, or its crash on an invalid regular expression, for changes to make. Any tsr failure is now reported as a failure.
- **A `cleanup_codebase` preview with nothing to remove said it would make changes**, and listed tsr's `✔ all good!` as one. It now says nothing was found. tsr also runs with `NO_COLOR`, so its output reaches the message without escape codes when `CI` or `FORCE_COLOR` is set.
- **`cleanup_codebase` rewrote build output**: the import sweep skipped only `node_modules` and dot-directories, so it also organized the imports in `dist`. It now skips `dist` too.
- **Tool calls sent together ran at the same time**: the MCP SDK starts each call as it arrives, and clients do send several at once, so their requests and writes interleaved on the one tsserver and the same files. Calls now run one at a time.
- **Telemetry logged failed calls as successes**: operations report failure by returning `success: false`, and every returned result was logged as `tool_success`. Such a result is now logged as `tool_error` with `errorType: 'OperationFailed'`.
- **The npm package shipped the whole repository**: sources, tests and their compiled copies, CI configuration and every doc: 439 files and 2.43 MB unpacked for 2.3.0. It now ships the build without its tests, `docs/OPERATIONS.md`, the README, the changelog and `LICENSE`: 177 files, under 0.5 MB unpacked.
- **There was no LICENSE file**, though `package.json` and the README declare MIT. It is added.
- **The CI Node.js compatibility job could not fail**: it started the server in the background, slept, killed it and reported success whatever had happened. It now sends the built server `initialize` and `tools/list` over stdio, and fails unless both are answered with nothing but JSON-RPC on stdout.
- **`bun run test:unit` and `bun run test:integration` each ran one test file**: the shell that runs package scripts expanded their `src/**/…` globs with `**` as a single directory level, so only a file directly under `src/__tests__/` matched. They now run every unit and contract, or integration and e2e, test file.

### ✅ Testing

- Every fix above has regression tests that failed before it, most of them against a real tsserver: among them a rename after a file changed on disk, `open` and `close` against a stand-in tsserver that never answers them, a preview given `--write=…` as an entrypoint, and two tool calls sent at once. The exceptions are the `EPIPE` guard, which has no test, and the packaging, CI and test-script fixes, which were checked by running them.

## [2.3.0] - 2026-09-22

### 🔒 Security

- **`cleanup_codebase` ran `entrypoints` through a shell**: every pattern was interpolated into a `npx tsr --recursive '…'` command string for `exec`, so a pattern containing a single quote closed the quoting and whatever followed it ran as a separate shell command with the server's privileges. `entrypoints` is chosen by the model, and the model reads the repository it is refactoring, so text planted in that repository could supply one. `tsr` now runs through `execFile` with an argument array, which never starts a shell.

### 🐛 Fixed

- **`fix_all` reported success while leaving fixable errors in place**: it collected the `fixId` of every fix tsserver offered and applied each one's combined fix, but only a fix that belongs to a fix-all family carries a `fixId`. A fix for a single occurrence has none — exporting a name from the module that declares it (TS2459) is one — so it was found and then discarded, and a file whose errors all had fixes like that got `No auto-fixable errors found` with `success: true`. A lone fix with no `fixId` is now applied from its own changes. When a diagnostic has several candidates they are alternatives — which module to import a name from — not a set, and are still skipped.
- **`fix_all` dropped every edit outside the requested file**: a fix is free to edit another file — the TS2459 fix above inserts `export` in the declaring module — and those edits were filtered out without a word. They are now applied to every file they land in, each computed before any is written.
- **Failed tool calls looked successful to MCP clients**: a failure was reported only as `"status": "error"` inside the JSON text, and `isError` — the field a client reads to tell a failed call from a successful one — was never set. It now is, on every failure path.
- **`preview` and `nextActions` never reached the client**: the operations computed both and the response builder dropped them. Both are now returned in `data`.
- **A failure part-way through `rename` or `move_to_file` left it half-applied**: each wrote files one at a time as it computed them, so a file that could not be read or edited stopped the operation after the earlier files were already written — a symbol renamed in some files and not others, or removed from its source with the destination never written. Every file is now read and computed before any is written. A failure while writing is still not rolled back.
- **Request timers outlived their requests**: every tsserver request armed a 30-second timeout that nothing cleared when the reply arrived, so each left a live timer for its full 30 seconds, and a `cleanup_codebase` sweep issues several requests per file. They are now cleared on reply, and no longer hold the process open while a request is in flight.
- **`cleanup_codebase` never ran the `tsr` this package ships**: `npx tsr` ran with its working directory set to the project being cleaned, and `npx` resolves from there, so it never reached this package's `node_modules` — the pinned `tsr` dependency was never the copy that ran, and `npx` fetched its own from the registry at call time. The bundled CLI is now resolved with `createRequire` and run with the current Node.

### ✅ Testing

- `cleanup_codebase` is given a pattern that tries to create a file through the shell, and the test asserts the file does not exist. Before this fix it did.
- `fix_all` on a file that imports a name its module never exported now exports it from that module, and a preview of the same fix reports the edit without writing it. Both tests failed before the fix.
- A rename whose last file cannot be read, and a move whose second file fails to apply, now write nothing; a request's timer is cleared on reply and unref'd. Each test was run with its fix reverted and failed there.

## [2.2.0] - 2026-09-16

### 🐛 Fixed

- **`batch_move_files` with `preview: true` was not a dry run**: it created the target folder before deciding whether to apply anything, so a preview of a move into a new folder left that folder behind, empty. The directory is now created only on a real run.
- **A preview emitted two conflicting edits for every import between two files of the same batch**: each file's move is computed separately against the original layout, so previewing a move of `rule.ts` and `result.ts` into `rules/` asked tsserver about each in isolation and had `'./result.js'` rewritten twice — to `'../result.js'` by one move and to `'./rules/result.js'` by the other. Both files land in the same folder, so the truth is that the specifier does not change at all. Positions claimed by an import within the batch are now resolved against where every file actually ends up, rather than concatenated.
- **`move_file` and `rename_file` reported failure for moves that had already succeeded**: after renaming, every edited file was reloaded by path — including the moved file at the path the rename had just emptied — and reloading re-reads from disk, so moving any file that carries an import of its own failed with `ENOENT` while sitting correctly at its destination. Every existing test moved a leaf file, where the consumer holds the import and the moved file has none, so nothing ever produced an edit inside the file being moved.
- **Imports between files moved in the same batch could be left pointing at the old location**: the `ENOENT` above aborted the notification that tells tsserver a file has moved, so the next file in the batch was computed against a project where the previous move never happened. tsserver is now told the file left its old path; failing to sync no longer fails a move that is already on disk.

### 🔧 Changed

- **zod upgraded to 4.x**: the SDK accepts `zod` `^3.25 || ^4.0`, so holding zod 3 left a resolver free to give the SDK its own zod 4. zod 4 ships a `zod/v3` compat layer, so both copies presented the same type hierarchy under two paths and `tsc` compared them structurally until it hit the instantiation depth limit - the `TS2589` that failed this release's first CI run, reported against the `registerTool` callback rather than anything to do with zod. Cross-field parameter rules moved from `.refine()` to `.superRefine()`, which zod 4 requires for a message that depends on the input; every validation message is unchanged.
- **`@modelcontextprotocol/sdk` now requires `^1.30.0`** rather than `^1.18.1`, matching the version the suite actually runs against.
- **`bun.lock` is committed and every CI and CD install is `--frozen-lockfile`**, with bun pinned to 1.4.2. CI re-resolved every dependency range on every run before this, which is how a commit that passed in July failed in September with no source change.

### ✅ Testing

- Regression tests for each fix: that a preview touches neither the target folder nor any source file, reports no edit for an import between batched files and no two edits at one position, while still reporting both edits in a consumer outside the batch; that files importing each other keep that import intact through a real batch move; and that moving a file which holds an import of its own reports success.

## [2.1.2] - 2026-07-28

### 🐛 Fixed

- **`move_to_file` timed out on any file containing a non-ASCII character**: tsserver sizes each frame with `Buffer.byteLength`, but the parser held its buffer as a decoded string and compared that byte count against `string.length` (UTF-16 units). One emoji or em dash anywhere in the response and the parser waited for bytes that could never arrive as characters, so the request died on the 30-second timeout reporting `Request getEditsForRefactor timed out`. It looked selective because `getApplicableRefactors` returns short ASCII names while `getEditsForRefactor` carries whole source files.
- **`move_to_file` silently dropped the import for the symbol it moved**: TypeScript emits the new import and the declaration's removal both anchored at the same position, and the edit sort applied the insertion first, so the removal deleted it again. Any move where the remaining code still referenced the symbol produced a file that no longer compiled.
- **Restarting tsserver killed its own replacement**: `stop()` armed a 2-second force-kill that re-read `this.process` when it fired and never cleared it, so a restart's new process was SIGKILLed about two seconds later. It read as an intermittent flake only because whether an error surfaced depended on a request being in flight; the kill happened every time. `start()` also carried `projectLoaded` and a half-read parser buffer over from the dead process, making the readiness guard skip its wait.
- **Moved code lost the project's `.ts` import extensions**: TypeScript infers the extension to write from the imports already in the file it edits, and a file it has just created has none. Projects using `allowImportingTsExtensions` got extensionless specifiers that fail under bundler resolution. The ending is now derived from the project's own tsconfig, resolved per file so a monorepo's packages keep their own answer.
- **Per-operation parameter rules were never enforced**: MCP registration takes a schema's raw shape, which discards `.refine()`, so every cross-field rule was dead at the protocol boundary — including the guard requiring `entrypoints` before `cleanup_codebase` deletes files. Rules now run before dispatch.
- **Validation failures dumped raw Zod JSON**: eight operations stringified `ZodError` into the user-facing message. All operations now report which parameter is missing and for which operation.
- **Parser could not recover from a malformed frame**: a header that would never parse, or an implausible `Content-Length`, stalled the stream permanently while the buffer grew without bound.

### 🔧 Changed

- **`file_operations`, `refactoring` and `workspace` parameters are documented in the schema**: every optional parameter now states which operations need it — notably that `rename_file` takes a bare filename rather than a path, and that `deleteUnusedFiles` deletes files and requires `entrypoints`. For an MCP tool the schema is the only documentation the model receives.
- **tsconfig reading delegated to the TypeScript compiler API**, loaded on demand, so JSONC, `extends` chains, arrays and package specifiers behave exactly as `tsc` does.

### ✅ Testing

- Regression tests for each fix above, including a monorepo case proving one package's import-extension preference cannot leak into another.
- New unit tests for `ModuleSpecifierPreference`, and validation-message guards across every operation.

## [2.1.1] - 2026-07-26

### 🐛 Fixed

- **Server was unusable on a fresh install**: `tsserver` was located with a `process.cwd()`-relative path while `typescript` was only a devDependency, so an installed copy had no `tsserver.js` to spawn and every operation failed after a 30-second timeout with a misleading "ensure the file exists" message. It worked during development only because this repo has its own `node_modules/typescript`.
- **TypeScript 7 in a user's project no longer breaks refactoring**: `tsr` declares `typescript: >=4.0.0` as a peer dependency, which npm resolved to TypeScript 7 — the Go port, which ships no `tsserver.js`. `typescript` is now a direct dependency pinned to `~5.9.3`, and projects on TypeScript 7 fall back to the bundled copy.
- **A tsserver that dies is reported immediately**: process `error` and `exit` now reject in-flight requests with the tsserver path and the underlying cause, instead of leaving callers to wait out the 30-second request timeout. Also covers tsserver crashing mid-session.

### 🔧 Changed

- **tsserver resolution prefers the project's own TypeScript**: refactors match the language version the project compiles with, falling back to the bundled TypeScript 5 when the project has none. See `src/language-servers/typescript/resolve-tsserver-path.ts`.
- **`typescript` moved from devDependencies to dependencies** (`~5.9.3`), so the server ships the tsserver it drives.

### ✅ Testing

- **`bun run test:fresh-install`**: packs the tarball, installs it outside the repo, and drives a real rename against a project with no TypeScript installed — the case every in-repo test is blind to. Runs as its own CI job.
- Unit tests for tsserver path resolution and startup failure reporting.

## [2.1.0] - 2026-03-22

### ✨ Added

- **`move_to_file` operation**: Move top-level symbols (functions, interfaces, type aliases) to another file with automatic import updates across the codebase. Supports optional `destinationPath` and preview mode.
- **`MessageParser` class**: Extracted tsserver Content-Length framing logic into a standalone, testable unit with full test coverage.

### 🐛 Fixed

- **tsserver message parser**: Fixed a bug where batched responses (multiple messages in one chunk) could produce corrupt JSON when trailing bytes preceded the `Content-Length` header.

### 🔧 Changed

- **Migrated to Bun**: Runtime, package manager, and test runner now use Bun (>=1.3.8). Node.js (>=18) still supported for runtime consumers via `node dist/index.js`.
- **Migrated to Biome**: Replaced ESLint with Biome for linting and formatting.
- **Migrated to bun:test**: Replaced Vitest with bun:test across all 34 test files.
- **CI/CD**: Updated GitHub Actions workflows to use `oven-sh/setup-bun@v2`.
- **Unit tests run in parallel**, integration tests run serially with 30s timeout.

## [2.0.0] - 2025-01-15

### 🐛 Fixed
- **Improved Indentation Detection**: Refactored indentation detection to analyze the entire file using the detect-indent algorithm
  - Detects most common indent difference between consecutive non-empty lines
  - Handles 2-space, 4-space, tab, and even 3-space indentation
  - Properly preserves nesting levels when extracting functions/constants/variables
  - Extract function now correctly preserves indentation from deeply nested contexts (6+ levels)
  - Removed reliance on TSServer's formatOptions (which are ignored by getEditsForRefactor)
  - Custom indentation fixing now respects project-wide indentation patterns
- **Fixed token limit issue in cleanup_codebase**:
  - Large operations (>20 files) now return summaries to avoid MCP's 25K token limit
  - Shows only first 20 files with simplified edit details when over threshold

### 🚀 Major Changes - Breaking

**Grouped Tools Architecture**

Replaced 15 individual MCP tools with 4 grouped tools, reducing token overhead by 92%.

#### Migration Guide

**Old (v1.x):**
```json
{
  "tool": "rename",
  "params": {
    "filePath": "src/user.ts",
    "line": 10,
    "text": "getUser",
    "newName": "getUserProfile"
  }
}
```

**New (v2.0):**
```json
{
  "tool": "refactoring",
  "params": {
    "operation": "rename",
    "filePath": "src/user.ts",
    "line": 10,
    "text": "getUser",
    "name": "getUserProfile"
  }
}
```

#### New Tool Groups

1. **file_operations** - File operations with automatic import updates
   - `rename_file` - Rename file in-place
   - `move_file` - Move file to different directory
   - `batch_move_files` - Move multiple files atomically

2. **code_quality** - Code quality and cleanup operations
   - `organize_imports` - Sort and remove unused imports
   - `fix_all` - Apply all TypeScript quick fixes
   - `remove_unused` - Remove unused variables and imports

3. **refactoring** - Code structure refactoring
   - `rename` - Rename symbols across all files
   - `extract_function` - Extract code to function
   - `extract_constant` - Extract magic numbers/strings
   - `extract_variable` - Extract expressions to variables
   - `infer_return_type` - Add return type annotations

4. **workspace** - Project-wide operations
   - `find_references` - Find all usages with type-aware analysis
   - `refactor_module` - Complete workflow: move + organize + fix
   - `cleanup_codebase` - Clean entire codebase
   - `restart_tsserver` - Restart TypeScript server

### ✨ Added

- **MCP Annotations**: All tools now include proper `readOnlyHint` and `destructiveHint` annotations
- **Telemetry**: Built-in telemetry logging to stderr for usage tracking and debugging
  - Logs: tool calls, operations, success/failure, duration, files affected
  - Analyze with: `grep tool_call logs/*.log | jq`
- **Operations Catalog Resource**: New MCP resource `operations://catalog` with detailed documentation
  - Full examples for every operation
  - Best practices and workflow patterns
  - Troubleshooting guides
  - Loaded on-demand, not included in tool descriptions
- **Optimized Tool Descriptions**:
  - Reduced from 200-600 characters to 100-200 characters
  - Added "Use when:" guidance for better tool selection
  - Added explicit comparisons vs Edit/Bash/grep tools
  - Concrete time savings metrics

### 🔧 Changed

- Tool descriptions now include "Use when:" scenarios for better LLM tool selection
- Response format includes both `tool` and `operation` fields
- Token overhead reduced from 18,100 tokens to ~1,400 tokens (92% reduction)

### Performance Improvements

**Token Consumption:**
- **Before**: 18,100 tokens (14 separate tools)
- **After**: ~1,400 tokens (4 grouped tools)
- **Savings**: 16,700 tokens (92%)
- **Context freed**: Equivalent to ~40 medium source files

**Tool Selection:**
- Clearer descriptions help LLMs choose the right tool
- Explicit "vs Built-in" comparisons guide tool preference
- "Use when:" scenarios improve pattern matching

### 📚 Documentation

- Updated README with v2.0 tool groups and examples
- Added migration guide in CHANGELOG
- Operations catalog resource with comprehensive examples
- New telemetry logging documentation

### 🗑️ Removed

- Individual tool endpoints (now operations within grouped tools)
- Verbose examples from tool descriptions (moved to operations catalog)
- Redundant validation messages in schemas

## [1.1.0] - 2025-01-10

### Added
- Shared utilities for file operations, text position conversion, and edit application
- Comprehensive integration testing suite
- MCP Inspector support

### Changed
- Refactored operations to use dependency injection
- Improved error handling and validation

## [1.0.0] - 2025-01-05

### Added
- Initial release with 14 refactoring operations
- TypeScript Language Server integration
- Direct tsserver communication
- Comprehensive tool set for TypeScript/JavaScript refactoring
- Preview mode for all destructive operations
- MCP protocol compliance (stderr logging only)

[Unreleased]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v4.0.0...HEAD
[4.0.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v3.1.0...v4.0.0
[3.1.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v2.3.0...v3.0.0
[2.3.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v2.1.2...v2.2.0
[2.1.2]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Stefan-Nitu/mcp-refactor-typescript/releases/tag/v1.0.0
