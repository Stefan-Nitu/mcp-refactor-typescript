---
name: refactoring-typescript
description: Renames, moves, extracts and deletes TypeScript and JavaScript code with this server's tools, and covers what those tools leave undone — other packages in a monorepo, docs, config. Use before renaming or moving a symbol, file or folder, splitting up a module, extracting a function or constant, tidying imports, or removing dead code in .ts, .tsx, .js or .jsx files — including requests like "rename getUser to fetchUser everywhere", "move this into lib", "break this file up" or "delete what we no longer use", even when the edit looks small enough to do by hand.
---

# Refactoring TypeScript

These tools edit through TypeScript's language service, so prefer them to `mv`, `sed` and hand edits. They reach the source files under the folder of the nearest `tsconfig.json`, even those its `include` leaves out. The reply has every edit in `filesChanged`, and its message says which type errors the edit caused and which lines in the repository still have the old name.

| To | Tool | Operation |
|---|---|---|
| Rename a symbol | `refactoring` | `rename` |
| Move a declaration to another file | `refactoring` | `move_to_file` |
| Extract an expression, or a block of lines | `refactoring` | `extract_function`, `extract_constant` |
| Write out an inferred return type | `refactoring` | `infer_return_type` |
| Rename or move files | `file_operations` | `rename_file`, `move_file`, `batch_move_files` |
| List every usage | `workspace` | `find_references` |
| Delete dead code | `workspace` | `cleanup_codebase` |
| Fix a file, or every file in a folder | `code_quality` | `organize_imports`, `fix_all`, `remove_unused` |

## Rename or move code

1. **If another package of a monorepo uses the code, load that package first.** Call `find_references` on the import in one of its files. `rename`, `rename_file`, `move_file` and `move_to_file` then update that package too. One call per package is enough.
2. **Run the operation with just the name.** There is no need to read or search first: `text` finds the declaration, and for `rename` and `find_references`, `filePath` can be the folder of the project. With a clean git tree, skip `preview`.
3. **Go through the lines in the reply** that still have the old name, or that it warns about. Change those that mean the same thing: other packages, docs, comments, `package.json` and other config. If the reply does not mention the repository, it could not search it, so do that yourself.
4. **Run the tests.** The typecheck is done: of the whole project, or in one with more than 100 files, of those that changed.

## Traps

- **An object keeps its property**: renaming the variable `user` to `account` turns `{ user }` into `{ user: account }`. Rename the property by itself if it should change as well.
- **A block is extracted by its lines**: give `line` and `endLine` instead of `text`. It has to be whole statements, without a `return` in the middle.
- **`move_to_file` takes helpers along**: the types, constants and functions that only the moved code uses. Pass `includeHelpers: false` to leave them where they are.

## Delete dead code

`cleanup_codebase` with `deleteUnusedFiles: true` deletes every file it cannot reach from `entrypoints`, and the unused exports in the files that stay. Only git can bring them back. Use it on a whole codebase. For a few files, search for what uses each one and delete it by hand.

1. List as `entrypoints` everything that is started rather than imported: the main file, framework routes, and files loaded by glob or a computed `import()`. Tests, config files and what `package.json` names by path count already.
2. Run it with `preview: true`. `filesChanged` has the exact code that would go.
3. Check what the preview points out: other lines with the names of what goes, lines that load files by a computed path, and unused values it keeps because a call may be needed. Delete those by hand when nothing relies on the call. Tests, and scripts that `tsconfig.json` leaves out, count as users. Code used only from outside the directory, such as by another package, is listed although it is still needed: add it to `entrypoints`.
