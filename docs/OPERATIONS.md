# TypeScript Refactoring Operations Catalog

**Paths must be absolute**, e.g. `/path/to/project/src/service.ts`. The server rejects a
relative path: it would resolve against the server's own working directory, which is
wherever the MCP client launched it and can be a different checkout from the one being
edited, such as the main checkout while you work in a git worktree.

Operations that act on code take `filePath` and `text`: the name of a symbol, or the exact
expression to extract, within one line. Only whole words count, so `user` never selects
`username`. The server looks for the declaration of `text` in the file, or else for the
text itself. When there is more than one, the answer lists the lines; pass a 1-based `line`
to say which one you mean. A `line` that no longer has the text, because an earlier edit
moved it, does no harm as long as there is only one.

Every operation that edits files accepts `preview: true`, which returns the edits
without writing them.

Calls run one at a time: a call sent while another is running waits for it to finish.

## After an edit

**Type check**: The answer says which type errors the edit caused, e.g. `Type check: no errors in the 9 changed files and the rest of the project (15 files).` It lists new errors with their lines, and only counts those that were there before
- A project with more than 100 files only has the changed ones checked. After 5 seconds the check stops, and the answer says how far it came
- JavaScript is not checked
- After a change to more than 100 files, and after a file move with TypeScript before 5.6, it does not tell old errors from new ones, and lists them all

**The old name**: After a rename or move, the answer lists the lines in the git repository that still have the old name: in docs, config, strings or other packages of a monorepo. TypeScript does not link them to the symbol, so they are unchanged, and some can be about something else
- More than 10 lines are only counted
- Outside a git repository there is no search

## File Operations

### rename_file
**What**: Rename a file in its directory with automatic import path updates
**Reach**: Files under the folder of the nearest `tsconfig.json`, including tests and scripts its `include` leaves out. Not other packages of a monorepo
**Mocks**: Updates the paths in `vi.mock`, `jest.mock` and the like, also those that go through an alias or a folder's index

**Example**: Rename service.ts to api-service.ts
```typescript
Input: {
  operation: "rename_file",
  sourcePath: "/path/to/project/src/service.ts",
  name: "api-service.ts"
}

Result: Updates all imports from './service.js' to './api-service.js'
```

`name` is a bare filename. To move a file to another directory, use move_file.
A name that is already taken is refused, and nothing changes.

### move_file
**What**: Move file to different directory with automatic import path updates
**Reach and mocks**: As in rename_file. The mock paths inside the moved file itself are updated too

**Example**: Move src/old/service.ts → src/new/service.ts
```typescript
Input: {
  operation: "move_file",
  sourcePath: "/path/to/project/src/old/service.ts",
  destinationPath: "/path/to/project/src/new/service.ts"
}

Result: Updates all imports from '../old/service.js' to '../new/service.js'
```

A destination that already exists is refused, and nothing changes.

### batch_move_files
**What**: Move several files into one folder with import updates
**Not atomic**: Files move one at a time. A file that fails is reported and the others still move
**Same names**: A file is not moved onto an existing one. Of two files with the same name, such as two `index.ts`, only the first moves

**Example**: Reorganize utilities
```typescript
Input: {
  operation: "batch_move_files",
  files: [
    "/path/to/project/src/util1.ts",
    "/path/to/project/src/util2.ts",
    "/path/to/project/src/util3.ts"
  ],
  targetFolder: "/path/to/project/src/utils"
}

Result: Moves each file into src/utils under its own name + updates all imports across codebase
```

---

## Code Quality

Each of these takes a file, or a folder to do every source file in it with one call. The
answer for a folder has a line for each file that changed or has something left.

### organize_imports
**What**: Sort imports + remove unused imports
**Safe**: Keeps side-effect imports

**Example**:
```typescript
// Before
import { z } from './unused.js';
import { c, a, b } from './abc.js';
import './styles.css';

// After
import { a, b, c } from './abc.js';  // Sorted, unused import removed
import './styles.css';               // Side-effect import kept
```

### fix_all
**What**: Apply the quick fix TypeScript prefers for each error in a file
**Scope**: A fix can edit other files, e.g. add `export` in the module that declares a name
**One fix per error**: Where TypeScript offers alternatives, such as importing an undefined name or declaring a stub for it, the error gets only the one TypeScript prefers
**Rounds**: Fixes are applied in rounds, each computed from the text the previous round left, until no fixable error is left. After 10 rounds it stops, and the message says fixable errors are left; run fix_all again to continue
**Errors left**: An error without a fix, such as a wrong type, stays, and the message lists it with its line
**Preview**: Runs the same rounds and writes nothing. It does not list the errors that would be left
**Line numbers**: When the fixes took more than one round, a later round's edits refer to the text after the earlier rounds' edits, not to the original file
**Side effects**: The fixes for unused code, which TypeScript offers when `noUnusedLocals` or `noUnusedParameters` makes it an error, keep what remove_unused keeps, such as the parameters that callers may still pass, and also a variable whose assignments may have side effects (`handle = setInterval(…)`), along with those assignments. Each is named in the message, e.g. `Kept 1 unused declaration whose assignments may have side effects: handle (line 2)`

**Common fixes**:
- Export a declaration that another module imports (TS2459)
- Remove unused declarations when `noUnusedLocals` makes them errors

### remove_unused
**What**: Remove unused imports, variables and functions
**Strict options**: Also works when `noUnusedLocals` or `noUnusedParameters` makes unused code an error
**Imports**: Removes each unused import binding: a whole import, or one name of several. For a single file, the answer says whether a module that is no longer imported was still loaded. TypeScript leaves an unused import out of the compiled code, except with `verbatimModuleSyntax`
**Rounds**: What only the removed code used goes too, and so on until nothing unused is left
**Exports**: Stay. For a single file, the answer names those that no other file uses
**Side effects**: Keeps an unused declaration whose initializer may have side effects (a call, `new`, `await`, `yield`, an assignment, `++`/`--`, `delete`, a tagged template) and names each one kept, e.g. `Kept 1 unused declaration whose initializer may have side effects: server (line 4)`. A destructured name's default or computed key counts too, and so does a private class property's initializer
**Parameters**: Stay, as a framework or another file may still pass them: without `request`, `GET(request, { params })` would take the request for the second one. The answer names them. Only a function that no other file can reach loses one, when no call passes it
**Removed whole**: A declaration inside something removed whole, such as an unused function, still goes with it

**Limits**:
- An unused declaration in the same statement or pattern as a kept one stays: `const a = f(), b = 1;` keeps `b`
- Unused code inside a kept declaration's initializer stays
- `import def, { a, b }` with only `def` used becomes `import def, {  } from …`
- An unused `using x = res;` is still deleted

---

## Refactoring

### rename
**What**: TypeScript-aware symbol renaming with automatic import/export updates
**vs Edit**: Updates every reference, including imports, re-exports and type references
**Reach**: Files under the folder of the nearest `tsconfig.json`, including tests and scripts its `include` leaves out. Not other packages of a monorepo
**vs grep/sed**: Compiler-aware, prevents breaking references. Comments and strings are left alone, and the answer lists those that have the old name
**Any occurrence**: It does not matter whether `line` has the declaration, an import or a use. The rename always starts from the declaration
**Short forms**: `{ user }` is a property and a variable in one, and only one of them gets the new name: `{ user: account }` for the variable, `{ account: user }` for the property. Renaming a variable that comes from `const { user } = props` leaves the property alone. A variable that a file exports this way, as in `export const { user } = config`, follows the property, with the files that import it
**Mocks**: The names in the factory of a mock follow, as in `vi.mock('./users', () => ({ getUser: vi.fn() }))`. For a mock of another file that re-exports the symbol they do not, and the answer lists those lines
**Without knowing the file**: `filePath` can also be the folder of the project. The server then finds the file that declares `text` at its top level. An exported name goes before one that only its own file can use, and when several files export it, the answer lists them

**Example**: Rename 'calculateSum' to 'computeSum'
```typescript
Input: {
  operation: "rename",
  filePath: "/path/to/project/src/math.ts",
  text: "calculateSum",
  name: "computeSum"
}

Result: Updates every reference:
  ✓ Function declaration
  ✓ All call sites: calculateSum(1, 2) → computeSum(1, 2)
  ✓ All imports: import { calculateSum } → import { computeSum }
  ✓ All exports and re-exports
```

### extract_function
**What**: Extract code to a function with auto-detected parameters
**A block of lines**: Leave out `text` and give `line` and `endLine`, the first and last line of whole statements. What the rest of the function still needs comes back as the result, in a `const` when nothing assigns it later
**Placement**: At module scope, after the enclosing function, when TypeScript offers it. Code that uses the `this` of a class becomes a method
**When it cannot**: The answer has TypeScript's reason, such as `Cannot extract range containing conditional return statement.`

**Example**: Extract "x + y" with name "addNumbers"
```typescript
Input: {
  operation: "extract_function",
  filePath: "/path/to/project/src/calculate.ts",
  text: "x + y",
  name: "addNumbers"
}

// Before
export function calculate(x: number, y: number) {
  const result = x + y;
  return result * 2;
}

// After
export function calculate(x: number, y: number) {
  const result = addNumbers(x, y);
  return result * 2;
}

function addNumbers(x: number, y: number) {
  return x + y;
}
```

**Example**: Extract lines 4 to 9
```typescript
Input: {
  operation: "extract_function",
  filePath: "/path/to/project/src/checkout.ts",
  line: 4,
  endLine: 9,
  name: "discountFor"
}

// Before
export function checkout(items: number[], tier: string) {
  const subtotal = items.reduce((sum, item) => sum + item, 0);

  let discount = 0;
  if (tier === 'gold') {
    discount = subtotal * 0.1;
  } else if (subtotal > 200) {
    discount = subtotal * 0.05;
  }
  return subtotal - discount;
}

// After
export function checkout(items: number[], tier: string) {
  const subtotal = items.reduce((sum, item) => sum + item, 0);

  const discount = discountFor(tier, subtotal);
  return subtotal - discount;
}

function discountFor(tier: string, subtotal: number) {
  let discount = 0;
  if (tier === 'gold') {
    discount = subtotal * 0.1;
  } else if (subtotal > 200) {
    discount = subtotal * 0.05;
  }
  return discount;
}
```

Auto-detects:
- Parameters needed (x, y) and their types
- Variables the extracted code changes

No return type is added; follow with infer_return_type if you want one.

### extract_constant
**What**: Extract a literal or expression to a named constant
**Scope**: A plain value, such as a number or a string, goes above the function, for the whole file to use. Anything else goes in the innermost enclosing scope: it can use names that are not declared further up, and an array or a regular expression would be shared by all calls. So does a plain value when code above the function may call it while the file loads, before the constant has its value
**Elsewhere**: Only the selected occurrence is replaced. The answer lists where else the file has the value, as it can mean something else there
**Preview**: Shows TypeScript's generated name (`newLocal`); `name` is applied when the edit is written

**Example**: Extract 3.14159 with name "PI"
```typescript
Input: {
  operation: "extract_constant",
  filePath: "/path/to/project/src/circle.ts",
  line: 2,
  text: "3.14159",
  name: "PI"
}

// Before
export function measure(radius: number) {
  const area = 3.14159 * radius * radius;
  const circumference = 2 * 3.14159 * radius;
  return { area, circumference };
}

// After
const PI = 3.14159;

export function measure(radius: number) {
  const area = PI * radius * radius;
  const circumference = 2 * 3.14159 * radius;
  return { area, circumference };
}
```

### extract_variable
**What**: Extract an expression to a local `const`
**vs extract_constant**: Always writes the `const` in the innermost enclosing scope, also for a plain value

### move_to_file
**What**: Move a top-level symbol to another file with automatic import updates
**Reach**: Imports, re-exports and dynamic imports in files under the folder of the nearest `tsconfig.json`, including tests and scripts its `include` leaves out. The message names the lines it could not follow. Not other packages of a monorepo

**Example**: Move `parseConfig` to a dedicated file
```typescript
Input: {
  operation: "move_to_file",
  filePath: "/path/to/project/src/utils.ts",
  text: "parseConfig",
  destinationPath: "/path/to/project/src/config/parser.ts"
}

Result: Moves parseConfig to new file + updates all imports:
  ✓ Moves the full declaration, and what only it uses
  ✓ Creates destination file (with directory) if needed
  ✓ Updates the imports of parseConfig, also in tests and scripts
  ✓ Updates its re-exports, and adds one next to an `export *` that covered it
  ✓ Carries over the imports the declaration needs
```

**Without destinationPath**: TypeScript creates a file named after the symbol, next to the source
```typescript
Input: {
  operation: "move_to_file",
  filePath: "/path/to/project/src/utils.ts",
  text: "parseConfig"
}

Result: Moves parseConfig to a new file, src/parseConfig.ts
```

**Helpers**: The types, constants and functions that only the moved code uses move with it, and the message names them: `along with Config and DEFAULTS, which nothing else uses`. One that anything else uses stays, exported where needed, and the new file imports it from the old one. With `includeHelpers: false` all of them stay. So they do without a `destinationPath` on TypeScript before 5.2, which would name the new file after the first helper

### infer_return_type
**What**: Add the return type TypeScript infers as an explicit annotation
**One function**: `text` is its name, also that of an arrow function in a constant or a property
**Whole file**: Leave out `text` to do every function and method at the top level of the file. Callbacks, functions inside others, and constants with a type of their own stay as they are
**Benefit**: Spells out object and union types too

**Example**:
```typescript
Input: {
  operation: "infer_return_type",
  filePath: "/path/to/project/src/data.ts",
  text: "getData"
}

// Before
export function getData() {
  return { name: 'test', count: 42 };
}

// After
export function getData(): { name: string; count: number; } {
  return { name: 'test', count: 42 };
}
```

---

## Workspace

### find_references
**What**: Find usages with type-aware analysis
**Reach**: Files under the folder of the nearest `tsconfig.json`, including tests and scripts its `include` leaves out. Not other packages of a monorepo
**vs grep**: Follows imports, re-exports and type-only imports, and skips unrelated text with the same name
**Without knowing the file**: `filePath` can also be the folder of the project, as in rename

**Example**: Find references to 'helper' function
```typescript
Input: {
  operation: "find_references",
  filePath: "/path/to/project/src/utils.ts",
  text: "helper"
}

Result:
Found 3 reference(s) in 2 file(s):

/path/to/project/src/utils.ts:
  • Line 1: export function helper()...

/path/to/project/src/main.ts:
  • Line 1: const result = helper();
  • Line 2: const another = helper();
```

### refactor_module
**What**: Complete module refactoring workflow in one operation
**Steps**: Move file → Organize imports → Fix errors
**Preview**: Shows only the move's edits

**Example**: Move and clean up service.ts
```typescript
Input: {
  operation: "refactor_module",
  sourcePath: "/path/to/project/src/old/service.ts",
  destinationPath: "/path/to/project/src/new/service.ts"
}

Performs:
1. Moves the file
2. Updates all import paths
3. Organizes imports in every file the move touched, including the moved module at its new location
4. Runs fix_all on the same files
```

### cleanup_codebase
**What**: Clean a whole directory - organize imports + optionally remove unused exports and files
**Default**: Safe mode (organize imports only)
**Aggressive**: Set `deleteUnusedFiles: true` to remove unused exports and delete unused files (via tsr)

⚠️ **WARNING**: Aggressive mode DELETES files. Use preview mode first!

**Directory**:
- **Safe mode**: any directory. Every `.ts` and `.tsx` file under it is organized,
  except under `node_modules`, `dist` and dot-directories
- **Aggressive mode**: must be the project root, the directory that contains the
  `tsconfig.json` tsr reads. The server refuses any other directory: without that
  `tsconfig.json`, tsr uses default compiler options and can judge files that are in
  use unreachable, then delete them

**Entry Points**: Files your app starts from
- **Ignored in safe mode** (tsr does not run)
- **REQUIRED when `deleteUnusedFiles: true`**, except in a preview, which without them
  starts from the `main`, `index`, `app` and `server` files
- Regex patterns matched against each file's absolute path (the real path, when the project is reached through a symlink): `["src/main\\.ts$", "scripts/.*\\.ts$"]`
- tsr follows imports from entry points to find used code
- Anything not reachable = unused, and its file is deleted
- What a tool finds by its name counts without a pattern: tests (`*.test.ts`, `*.spec.ts`,
  `*.cy.ts`, `*.bench.ts`, `*.test-d.ts` and everything in `__tests__`), everything in
  `__mocks__`, `*.stories.ts` and `*.config.ts`, also with another source file ending
- So does every file that is named by its path in `package.json`, a `*.config.*` file, a
  shell script, a `.toml` or `.yml` file, a `Dockerfile`, a `Makefile` or a `Procfile` in the
  project root, or in a GitHub workflow. `dist/cli.js` stands for its source file when
  `outDir` in `tsconfig.json` is `dist`
- Besides imports, these count as a use of a file: `require()`, the type
  `import('./user').User`, a relative path such as the one in
  `new URL('./worker.ts', import.meta.url)`, and a path in a call that runs or reads files,
  such as `spawn('bun', ['scripts/run.ts'])`
- `.vue`, `.svelte`, `.astro`, `.mdx` and `.html` files are not looked at, but what they
  import counts as used
- So do the source files under `directory` that `tsconfig.json` leaves out, such as scripts.
  They are not changed, and what they use stays. Those in `node_modules`, `dist` and
  dot-directories are not looked at
- Checked before tsr runs: each pattern must be a valid regex, and together they must match
  a source file other than a `.d.ts` among the files `tsconfig.json` includes. tsr counts
  every `.d.ts` file as an entry point too, so patterns that matched nothing else would
  leave it deleting everything those files do not import

**Example**: Safe cleanup
```typescript
Input: {
  operation: "cleanup_codebase",
  directory: "/path/to/project/src"
}

Result:
- Organizes imports in all files
- Preserves all files and exports
- Skips node_modules, dist and dot-directories
```

**Example**: Aggressive cleanup
```typescript
Input: {
  operation: "cleanup_codebase",
  directory: "/path/to/project",  // the project root, where tsconfig.json is
  deleteUnusedFiles: true,
  entrypoints: ["src/main\\.ts$", "src/cli\\.ts$"],  // REQUIRED with deleteUnusedFiles
  preview: true  // See what would be deleted
}

Result:
- Removes unused exports (via tsr). One that its own file still uses only loses `export`
- Keeps values that come from a call, such as `export const server = app.listen(3000)`, as
  remove_unused does, and names those that nothing uses
- Deletes files not reachable from the entry points
- Organizes imports in remaining files
```

**Preview**: With `deleteUnusedFiles`, nothing is written, and `filesChanged` has the exact code
that would go. The message lists the files that go, the exports that go, and the names that
only lose `export` because their own file still uses them. It also says
- which unused values stay, because the call they come from may be needed
- which files everything was traced from
- where else the repository has the names of what goes
- which lines load files by a path that is only known when they run, such as
  ``import(`./${name}.js`)``: what those load can look unused
- what only tests use, which stays. Left out when finding it takes more than 20 seconds
- what is unused inside the files, in a project of up to 100 files. remove_unused takes that out

Without `deleteUnusedFiles`, the preview only counts the files and lists no edits.
**Failures**: tsr only finds the unused code, and the server writes the changes once it has
finished. So when tsr fails, its 60-second timeout included, nothing has changed. A failure
while writing is not rolled back.
**Large runs**: When more than 20 files change, or the removed code is longer than 20,000
characters, `filesChanged` lists the first 20 files with a placeholder instead of their edits.

### restart_tsserver
**What**: Restart TypeScript server to refresh project state
**Use when**: After tsconfig changes, dependency updates, or stale type info

---

## Tips & Best Practices

### Always Use Preview Mode First
For destructive operations:
```typescript
{ operation: "cleanup_codebase", directory: "/path/to/project", deleteUnusedFiles: true, entrypoints: ["src/main\\.ts$"], preview: true }
```

### Verify Before Refactoring
Use find_references to understand impact:
```typescript
{ operation: "find_references", filePath: "/path/to/project/src/util.ts", text: "helper" }
```

### Chain Operations
Common workflows:
1. Rename or move → fix_all on a file for which the answer lists type errors
2. Move a module → refactor_module (moves, then organizes and fixes automatically)

### Performance Tips
- cleanup_codebase is expensive (organizes every file under the directory) - use on-demand
- rename and find_references open every file that imports the target before they run, which takes longer in a large codebase
