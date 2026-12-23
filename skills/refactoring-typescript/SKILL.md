---
name: refactoring-typescript
description: Renames, moves, extracts and deletes TypeScript and JavaScript code with this server's tools, and catches the usages those tools skip without saying so — other packages in a monorepo, some mock paths, docs, config. Use before renaming or moving a symbol, file or folder, splitting up a module, extracting a function or constant, tidying imports, or removing dead code in .ts, .tsx, .js or .jsx files — including requests like "rename getUser to fetchUser everywhere", "move this into lib", "break this file up" or "delete what we no longer use", even when the edit looks small enough to do by hand.
---

# Refactoring TypeScript

These tools edit through TypeScript's language service, so prefer them to `mv`, `sed` and hand edits. They reach the source files under the folder of the nearest `tsconfig.json`, even those its `include` leaves out, and skip the rest without a warning: `filesChanged` in the reply is the complete list of what was updated, whatever the `success` status suggests.

| To | Tool | Operation |
|---|---|---|
| Rename a symbol | `refactoring` | `rename` |
| Move a declaration to another file | `refactoring` | `move_to_file` |
| Extract an expression | `refactoring` | `extract_function`, `extract_constant` |
| Write out an inferred return type | `refactoring` | `infer_return_type` |
| Rename or move files | `file_operations` | `rename_file`, `move_file`, `batch_move_files` |
| List every usage | `workspace` | `find_references` |
| Delete dead code | `workspace` | `cleanup_codebase` |
| Fix one file | `code_quality` | `organize_imports`, `fix_all`, `remove_unused` |

## Rename or move code

If nothing outside the file uses the code, run the operation and typecheck. Otherwise:

1. **Search the repository for imports of the file.** The tools skip other packages in a monorepo.
2. **If another package uses the code, load that package first.** Call `find_references` on the import in one of its files. `rename`, `rename_file`, `move_file` and `move_to_file` then update that package too. One call per package is enough.
3. **Run the operation from the declaration.** With a clean git tree, skip `preview`.
4. **Fix the rest by hand:** lines that the message warns about, files from step 1 that are not in `filesChanged`, mock paths that go through an alias or a folder's index, the mock paths inside a file you moved to another folder, comments, docs, `package.json` and other config. Typechecking does not catch a stale mock path.
5. **Typecheck and run the tests.** Include the files the tools skipped, which the project's own typecheck may leave out too.

## Traps

- **Shorthand properties are renamed too**: renaming `user` to `account` turns `{ user }` into `{ account }`. Write `{ user: account }` if the object is returned, stored or sent.
- **`text` picks the first whole-word match on the line.** If that is the wrong one, use another line where the symbol appears.
- **Extraction only works on text within one line.** Extract longer blocks by hand.
- **`infer_return_type` on an arrow function** needs the parameter list as `text`, such as `(r: number)`, not the variable's name.
- **`move_to_file` leaves helpers behind** and imports them from the old file. With `includeHelpers: true` it takes along those that only the moved code uses.

## Delete dead code

`cleanup_codebase` with `deleteUnusedFiles: true` deletes every file it cannot reach from `entrypoints`, and the unused exports in the files that stay. Only git can bring them back. Use it on a whole codebase. For a few files, search for what uses each one and delete it by hand.

1. List as `entrypoints` everything that is started rather than imported: the main file, `package.json` scripts, config files, framework routes, and files loaded by glob or a computed `import()`.
2. Run it with `preview: true`. Each `file` line is a file it would delete, each `export` line an export.
3. Search the repository for each one before deleting. Tests, and scripts that `tsconfig.json` leaves out, count as users. Code used only from outside the directory, such as by another package, is listed although it is still needed: add it to `entrypoints`.
