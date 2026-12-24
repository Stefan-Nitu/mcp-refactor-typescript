# Dev Notes

Recurring mistakes worth not repeating. Add an entry when a problem costs real time.

## Nothing may be resolved relative to `process.cwd()`

For an MCP server, `process.cwd()` is the *user's* project, not this package. Version
2.1.0 shipped with `resolve('node_modules/typescript/lib/tsserver.js')`
(`node:path`, cwd-relative) while `typescript` was only a devDependency, so a fresh
install had no tsserver to spawn. It worked on every developer machine because this
repo has its own `node_modules/typescript`.

Resolve this package's own files with `createRequire(import.meta.url)`, and the
project's files with `createRequire(join(projectPath, 'package.json'))`. See
`src/language-servers/typescript/resolve-tsserver-path.ts`.

`npx <bin>` is the same mistake one step removed, since it resolves from its working
directory. `cleanup_codebase` ran `npx tsr` with `cwd` set to the project being
cleaned, so the pinned `tsr` was never the copy that ran; `npx` fetched one from the
registry instead. `resolveTsrCli` in `src/operations/cleanup-codebase.ts` finds the
bundled CLI with `createRequire`.

## `Content-Length` from tsserver counts bytes, not characters

tsserver sizes each frame with `Buffer.byteLength(json, 'utf8')`. `MessageParser`
held its buffer as a decoded string and compared that byte count against
`string.length` (UTF-16 units), so the moment a response carried a non-ASCII
character the parser sat waiting for bytes that could never arrive as characters,
and the caller died on the 30s request timeout instead.

It looked like a tsserver problem because it was selective: `getApplicableRefactors`
returns short ASCII refactor names and always worked, while `getEditsForRefactor`
carries whole source files and failed on any project with an emoji or an em dash in
one. Keep `stdout` undecoded and keep the parser buffer a `Buffer`.

## A timer that reads `this.process` fires against whatever is there later

`stop()` armed a 2s force-kill that re-read `this.process` when it fired, and
never cleared it. A restart replaces `this.process` well inside that window, so
every restart SIGKILLed its own replacement about two seconds later. It read as
an intermittent flake only because whether an error surfaced depended on a
request being in flight at that moment; the kill itself happened every time.

Capture the child in a local and `clearTimeout` on exit. The same shape applies
to anything deferred that touches mutable instance state.

## Tests inside this repo cannot catch packaging bugs

`createTestDir()` puts workspaces at `<repo>/.test-workspace-*`, so Node resolution
walks up and finds this repo's `node_modules`. Every integration test therefore has a
TypeScript installed no matter what `package.json` declares. `bun run test:fresh-install`
packs the tarball and refactors a project in `os.tmpdir()` — that is the only test that
sees what users see.

## TypeScript 7 has no tsserver

`typescript@7` is the Go port: `lib/` has no `tsserver.js`, `bin` is only `tsc`, and
the exports map blocks the subpath. Its LSP advertises `quickfix`, `source.organizeImports`,
`source.removeUnusedImports`, `source.sortImports`, `source.fixAll` — and **no `refactor.*`
kinds**, so extract function/constant/variable, move-to-file and infer-return-type have no
equivalent there. The runtime dependency must stay on TypeScript 5.x; `resolveTsserverPath`
falls back to the bundled copy when a project is on 7.

## `tsr` pulls in TypeScript via a peer dependency

`tsr` declares `typescript: >=4.0.0` as a *peer*, so npm auto-installs the newest match —
that is how `typescript@7.0.2` landed in consumer installs. The direct `typescript: ~6.0.3`
dependency satisfies that peer range and dedupes to one copy; `test:fresh-install` asserts
the resolved version starts with `6.`.

## tsserver keeps serving a moved file from its old path

`openFile` hands tsserver the file's content as an in-memory overlay, and that
overlay outlives `rename()` — the project resolves the old path until tsserver is
told otherwise. Opening the old path again cannot do the telling: that reads the disk,
so on a moved file it throws `ENOENT` at the path the rename just emptied. A move has to
close the old path and open the new one instead. Nothing did before 2.2.0, which
is both why a move reported failure after succeeding and why the second file of a
batch was computed against a project where the first had never moved.

Every `move_file` test moves a leaf file — the consumer holds the relative import,
the file being moved has none — so no test ever produced an edit inside the moved
file, and the `ENOENT` stayed invisible to the whole suite.

## tsserver rebuilds its program for every `open` of a changed file

Importers were opened one by one, which costs little while their text is what tsserver
has already read from disk. After a move it is not: each of 100 changed files made
tsserver rebuild the program of the whole project. The time showed up in whatever request
came next, usually `fileReferences`, so that looked slow and the opens looked free. Send
files with `openAll`, which is one request.

Profile tsserver under Node, which is what users run. Under Bun, which is what
`process.execPath` is in a script started with `bun`, the same moves took three times as
long. On a busy machine, count the CPU instructions of the tsserver process instead of
seconds: they repeated within 2% while the timings varied by a factor of three.

## A preview cannot sequence, so it must reason about the batch

A real batch move is correct by sequencing: each file is on disk, and tsserver
knows it, before the next one is computed. A preview applies nothing, so every
move is computed against the original layout and an import between two batched
files comes back rewritten twice, once per move, each answer assuming the other
file stays put. Nothing tsserver returns can resolve that — the resolution is
`batch_move_files` knowing all its files land in one folder under their own
basenames, so the specifier between any two of them is `./<basename>`.

## A second copy of zod is a type error, not a duplicate-install warning

The SDK accepts `zod` `^3.25 || ^4.0`. While this package was on zod 3, a
resolver was free to satisfy the SDK with its own zod 4, and zod 4 ships a
`zod/v3` compat layer, so the two copies exposed the same v3 type hierarchy under
two paths, with no reason for `tsc` to treat them as the same type. Registering a
tool hands our shape to a parameter typed by the SDK's zod, and comparing the two
`ZodType` hierarchies structurally recursed until it hit the instantiation depth
limit - `TS2589` on the `registerTool` call in `src/index.ts`, pointing at the
callback rather than at anything to do with zod.

Nothing in the source had to change for this to appear. Whether the duplicate
landed depended on the resolver and the platform: the sources released here
typechecked on macOS and failed on Linux CI byte-identical, on the same SDK,
TypeScript and top-level zod, because `bun.lock` was not committed then and CI
re-resolved every range on every run. Both halves are closed now - the lockfile
is committed and
every CI and CD install is `--frozen-lockfile`, and this package is on zod 4, the
same major the SDK reaches for. The `overrides` entry stays as the guard that
keeps it to one copy whenever the lock is regenerated.

## zod 4's `ZodRawShape` is not the shape you want

`z.ZodRawShape` resolves to the core `$ZodType` in zod 4, which has no
`.description`. Typing a tool's shape with it compiles right up until something
reads a parameter description - and for an MCP tool those descriptions are the
only documentation the model ever receives. `ToolInputShape` is therefore
`Record<string, z.ZodType>`, the classic type.

zod 4 also folds refinements into the schema rather than wrapping it: `.refine()`
on an object returns the object, so the shape is always directly available and
the `ZodEffects` unwrapping zod 3 needed is gone. What has not changed is that a
refinement does not survive registration, because the SDK is handed the raw shape and
the shape is only the field map - which is why `runOperation` re-validates against
the full schema.

## Never build a shell command out of a tool argument

Every tool argument is chosen by a model, and the model reads the repository it is
refactoring, so any argument can carry text someone planted in a file.
`cleanup_codebase` interpolated `entrypoints` into `npx tsr --recursive '<patterns>'`
for `exec`; a single quote in a pattern closed the quoting, and the rest ran as its
own command. Escaping is the wrong fix. Pass an argument array to `execFile` or
`spawn` without `shell: true`, so no shell ever parses it.

## sonic-boom never gives up on a log it cannot write

Pino writes through sonic-boom, whose `flushSync()` sleeps and tries again after every
write error, without a limit. `retryEAGAIN` can stop it when the pipe is full, but it is
not asked about `EPIPE`. Pino calls `flushSync()` in its exit hook, so the server hung in
`process.exit()` when the client was gone or had never read stderr. The event loop was
blocked, so the 5-second emergency exit could not fire either. `src/utils/logger.ts`
switches `flushSync()` off and waits with `flush()` and a time limit.

Writing synchronously is no way out. With `sync: true` the server stops answering once
nobody reads the log and the pipe is full, and so would logging to `process.stderr` on
Windows, where Node writes to pipes synchronously.

`process.exit()` also waits for libuv's threads, and one that is blocked writing to a full
pipe never finishes. Here none is, because stderr is non-blocking: Node switches it as
soon as anything reads `process.stderr`, and `assert`, which sonic-boom loads, does.

## tsserver knows no path alias in a file that `tsconfig.json` leaves out

It puts such a file, a test for instance, in an inferred project with default options. An
import through `@/users` did not resolve there, so `rename` and `find_references` missed
it without a word. `FileDiscovery` now sends the `paths` of the nearest `tsconfig.json`
with `compilerOptionsForInferredProjects`. Send only those: with every option of a NodeNext
project plus `allowImportingTsExtensions`, the file moves turned `.js` imports into `.ts`.

## The entry point of `tsr` cannot be loaded

`dist/main.js` exports `Config` and `Logger`, which are only types, so `import 'tsr'` fails
in every runtime with a missing export. `shared/tsr-runner.ts` loads `dist/tsr.js` next to
it by its path, because the package's `exports` hide that file.

## A code fix with no `fixId` never comes back from `getCombinedCodeFix`

`getCodeFixes` returns every fix for a diagnostic, but only a fix that belongs to a
fix-all family carries a `fixId`, and `getCombinedCodeFix` is keyed by one. `fix_all`
collected `fixId`s and asked for their combined fixes, so a single-occurrence fix —
exporting a name from the module that declares it (TS2459) — was found and then
discarded, and the operation reported nothing to fix. Apply such a fix from its own
`changes`. Several candidates for one diagnostic are alternatives, not a set: take only
the first, the one tsserver prefers.

Its edits need not land in the file that was asked about, either: that TS2459 fix
inserts `export` in the declaring module, and `fix_all` used to filter edits down to
the requested file, which dropped it without a trace.
