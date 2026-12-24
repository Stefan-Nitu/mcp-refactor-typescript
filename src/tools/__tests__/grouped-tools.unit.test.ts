/**
 * Unit tests for grouped tool schema validation
 * Tests the BEHAVIOR of input validation, not implementation
 */

import { describe, expect, it } from 'bun:test';
import { z } from 'zod';
import {
  codeQualityTool,
  fileOperationsTool,
  refactoringTool,
  workspaceTool,
} from '../grouped-tools.js';
import { toolInputShape } from '../tool-input-shape.js';

describe('Grouped Tools Schema Validation', () => {
  describe('refactoring Tool Schema', () => {
    const schema = refactoringTool.inputSchema;

    describe('Parameter Documentation', () => {
      // Optional params carry no hint of which operation they serve, and the
      // published JSON Schema is all a model gets
      const shape = toolInputShape(schema);

      it('should say which operations each optional parameter belongs to', () => {
        // Act & Assert
        expect(shape.name.description).toContain('rename');
        expect(shape.destinationPath.description).toContain('move_to_file');
        expect(shape.includeHelpers.description).toContain('move_to_file');
      });

      it('should say that move_to_file takes helpers along unless told not to', () => {
        // Act & Assert
        for (const text of [
          refactoringTool.description,
          shape.includeHelpers.description,
        ]) {
          expect(text).toMatch(/takes along .* unless .* false/i);
        }
      });

      it('should say each path parameter takes an absolute path', () => {
        // Act & Assert
        expect(shape.filePath.description).toMatch(/absolute path/i);
        expect(shape.destinationPath.description).toMatch(/absolute path/i);
      });

      // evals/ showed Claude guessing wrong on both limits, every time
      it('should say what line and text can select', () => {
        // Act & Assert
        expect(shape.line.description).toMatch(/1-based/i);
        expect(shape.line.description).toMatch(/only needed when/i);
        expect(shape.text.description).toMatch(/one line/i);
        expect(shape.endLine.description).toContain('extract_function');
      });
    });

    describe('Common Required Fields', () => {
      it('should accept valid common fields for all operations', () => {
        // Arrange
        const validInput = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'myVariable',
          name: 'myRenamedVariable',
        };

        // Act & Assert
        expect(() => schema.parse(validInput)).not.toThrow();
      });

      it('should reject empty file path', () => {
        // Arrange
        const invalidInput = {
          operation: 'rename',
          filePath: '',
          line: 10,
          text: 'myVariable',
          name: 'newName',
        };

        // Act & Assert
        expect(() => schema.parse(invalidInput)).toThrow(z.ZodError);
        expect(() => schema.parse(invalidInput)).toThrow(/absolute path/);
      });

      it('should reject a relative file path', () => {
        // Arrange
        const input = {
          operation: 'rename',
          filePath: 'src/file.ts',
          line: 10,
          text: 'myVariable',
          name: 'newName',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });

      it('should reject non-positive line numbers', () => {
        // Arrange
        const zeroLine = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 0,
          text: 'myVariable',
          name: 'newName',
        };

        // Act & Assert
        expect(() => schema.parse(zeroLine)).toThrow(z.ZodError);
        expect(() => schema.parse(zeroLine)).toThrow(
          /Line must be a positive integer/,
        );
      });

      it('should reject non-integer line numbers', () => {
        // Arrange
        const floatLine = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 10.5,
          text: 'myVariable',
          name: 'newName',
        };

        // Act & Assert
        expect(() => schema.parse(floatLine)).toThrow(z.ZodError);
      });

      it('should reject empty text field', () => {
        // Arrange
        const emptyText = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 10,
          text: '',
          name: 'newName',
        };

        // Act & Assert
        expect(() => schema.parse(emptyText)).toThrow(z.ZodError);
        expect(() => schema.parse(emptyText)).toThrow(/Text cannot be empty/);
      });
    });

    describe('rename Operation', () => {
      it('should accept rename with name', () => {
        // Arrange
        const input = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'oldName',
          name: 'newName',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject rename without name (required)', () => {
        // Arrange
        const input = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'oldName',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /name is required for rename operation/,
        );
      });

      it('should allow rename with preview mode', () => {
        // Arrange
        const input = {
          operation: 'rename',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'oldName',
          name: 'newName',
          preview: true,
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });
    });

    describe('extract_function Operation', () => {
      it('should accept extract_function with name', () => {
        // Arrange
        const input = {
          operation: 'extract_function',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'const x = 1;\nconst y = 2;',
          name: 'myFunction',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept extract_function without name (uses generated name)', () => {
        // Arrange
        const input = {
          operation: 'extract_function',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'const x = 1;\nconst y = 2;',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });
    });

    describe('extract_constant Operation', () => {
      it('should accept extract_constant with name', () => {
        // Arrange
        const input = {
          operation: 'extract_constant',
          filePath: '/path/to/file.ts',
          line: 10,
          text: '42',
          name: 'MY_CONSTANT',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept extract_constant without name', () => {
        // Arrange
        const input = {
          operation: 'extract_constant',
          filePath: '/path/to/file.ts',
          line: 10,
          text: '42',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });
    });

    describe('extract_variable Operation', () => {
      it('should accept extract_variable with name', () => {
        // Arrange
        const input = {
          operation: 'extract_variable',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'someExpression()',
          name: 'myVariable',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept extract_variable without name', () => {
        // Arrange
        const input = {
          operation: 'extract_variable',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'someExpression()',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });
    });

    describe('infer_return_type Operation', () => {
      it('should accept infer_return_type without name field', () => {
        // Arrange
        const input = {
          operation: 'infer_return_type',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'function myFunction() { return 42; }',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept infer_return_type without line and text, for the whole file', () => {
        // Arrange
        const input = {
          operation: 'infer_return_type',
          filePath: '/path/to/file.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
        expect(() => schema.parse({ ...input, line: 10 })).toThrow(
          /text is required/,
        );
      });

      it.each(['rename', 'extract_function', 'move_to_file'])(
        'should accept %s without line, but not without text',
        (operation) => {
          // Arrange
          const input = { operation, filePath: '/path/to/file.ts', name: 'a' };

          // Act & Assert
          expect(() => schema.parse({ ...input, text: 'b' })).not.toThrow();
          expect(() => schema.parse({ ...input, line: 1 })).toThrow(
            new RegExp(`text is required for ${operation}`),
          );
        },
      );

      it('should accept a block of lines for extract_function only', () => {
        // Arrange
        const block = { filePath: '/path/to/file.ts', line: 3, endLine: 9 };

        // Act & Assert
        expect(() =>
          schema.parse({ ...block, operation: 'extract_function' }),
        ).not.toThrow();
        expect(() =>
          schema.parse({ ...block, operation: 'extract_constant' }),
        ).toThrow(/text is required for extract_constant/);
        expect(() =>
          schema.parse({
            ...block,
            line: undefined,
            operation: 'extract_function',
          }),
        ).toThrow(/text is required for extract_function/);
      });

      it('should accept infer_return_type even with extraneous name field', () => {
        // Arrange
        const input = {
          operation: 'infer_return_type',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'function myFunction() { return 42; }',
          name: 'ignored',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });
    });

    describe('move_to_file Operation', () => {
      it('should accept move_to_file with required fields', () => {
        // Arrange
        const input = {
          operation: 'move_to_file',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'export function myFunc',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept move_to_file with destinationPath', () => {
        // Arrange
        const input = {
          operation: 'move_to_file',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'export function myFunc',
          destinationPath: '/path/to/dest.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should hand includeHelpers on to the operation', () => {
        // Arrange - the SDK drops any parameter that this shape leaves out
        const registered = z.object(
          toolInputShape(refactoringTool.inputSchema),
        );

        // Act
        const parsed = registered.parse({
          operation: 'move_to_file',
          filePath: '/path/to/file.ts',
          line: 1,
          text: 'parseConfig',
          includeHelpers: true,
        });

        // Assert
        expect(parsed.includeHelpers).toBe(true);
      });

      it('should accept move_to_file without destinationPath', () => {
        // Arrange
        const input = {
          operation: 'move_to_file',
          filePath: '/path/to/file.ts',
          line: 1,
          text: 'export interface Foo',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept move_to_file with preview mode', () => {
        // Arrange
        const input = {
          operation: 'move_to_file',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'export function myFunc',
          preview: true,
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject a relative destinationPath', () => {
        // Arrange
        const input = {
          operation: 'move_to_file',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'export function myFunc',
          destinationPath: 'src/dest.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });

    describe('Invalid Operations', () => {
      it('should reject unknown operations', () => {
        // Arrange
        const invalidOp = {
          operation: 'unknown_operation',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'test',
        };

        // Act & Assert
        expect(() => schema.parse(invalidOp)).toThrow(z.ZodError);
      });

      it('should reject missing required operation field', () => {
        // Arrange
        const missingOp = {
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'test',
        };

        // Act & Assert
        expect(() => schema.parse(missingOp)).toThrow(z.ZodError);
      });
    });
  });

  describe('code_quality Tool Schema', () => {
    const schema = codeQualityTool.inputSchema;

    it('should accept valid organize_imports operation', () => {
      // Arrange
      const input = {
        operation: 'organize_imports',
        filePath: '/path/to/file.ts',
      };

      // Act & Assert
      expect(() => schema.parse(input)).not.toThrow();
    });

    it('should accept valid fix_all operation', () => {
      // Arrange
      const input = {
        operation: 'fix_all',
        filePath: '/path/to/file.ts',
      };

      // Act & Assert
      expect(() => schema.parse(input)).not.toThrow();
    });

    it('should accept valid remove_unused operation', () => {
      // Arrange
      const input = {
        operation: 'remove_unused',
        filePath: '/path/to/file.ts',
      };

      // Act & Assert
      expect(() => schema.parse(input)).not.toThrow();
    });

    it('should reject empty file path', () => {
      // Arrange
      const invalid = {
        operation: 'organize_imports',
        filePath: '',
      };

      // Act & Assert
      expect(() => schema.parse(invalid)).toThrow(z.ZodError);
      expect(() => schema.parse(invalid)).toThrow(/absolute path/);
    });

    it('should say filePath takes an absolute path', () => {
      // Act & Assert
      expect(toolInputShape(schema).filePath.description).toMatch(
        /absolute path/i,
      );
    });

    it('should reject a relative file path, naming the directory it would resolve against', () => {
      // Arrange - the server's cwd is wherever the client launched it, which
      // is not necessarily the checkout the client is working in
      const input = {
        operation: 'organize_imports',
        filePath: 'src/file.ts',
      };

      // Act
      const result = schema.safeParse(input);

      // Assert
      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ['filePath'] }),
      ]);
      const message = result.error?.issues[0].message;
      expect(message).toContain('absolute path');
      expect(message).toContain(`working directory (${process.cwd()})`);
    });
  });

  describe('file_operations Tool Schema', () => {
    const schema = fileOperationsTool.inputSchema;

    describe('Parameter Documentation', () => {
      // The published JSON Schema is the only guidance a model gets, and every
      // parameter here is optional, so each one has to say when it applies
      const shape = toolInputShape(schema);

      it('should say which operations each parameter belongs to', () => {
        // Act & Assert
        expect(shape.sourcePath.description).toContain('rename_file');
        expect(shape.sourcePath.description).toContain('move_file');
        expect(shape.name.description).toContain('rename_file');
        expect(shape.destinationPath.description).toContain('move_file');
        expect(shape.files.description).toContain('batch_move_files');
        expect(shape.targetFolder.description).toContain('batch_move_files');
      });

      it('should spell out that rename_file takes a bare filename', () => {
        // Act & Assert
        expect(shape.name.description).toMatch(/filename|not a path/i);
      });

      it('should say each path parameter takes an absolute path', () => {
        // Act & Assert
        expect(shape.sourcePath.description).toMatch(/absolute path/i);
        expect(shape.destinationPath.description).toMatch(/absolute path/i);
        expect(shape.files.description).toMatch(/absolute path/i);
        expect(shape.targetFolder.description).toMatch(/absolute path/i);
      });
    });

    describe('rename_file Operation', () => {
      it('should accept valid rename_file operation', () => {
        // Arrange
        const input = {
          operation: 'rename_file',
          sourcePath: '/path/to/old.ts',
          name: 'new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject rename_file without sourcePath', () => {
        // Arrange
        const input = {
          operation: 'rename_file',
          name: 'new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /sourcePath is required for rename_file/,
        );
      });

      it('should reject rename_file without name', () => {
        // Arrange
        const input = {
          operation: 'rename_file',
          sourcePath: '/path/to/old.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /name is required for rename_file/,
        );
      });

      it('should reject a relative sourcePath', () => {
        // Arrange
        const input = {
          operation: 'rename_file',
          sourcePath: 'src/old.ts',
          name: 'new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });

    describe('move_file Operation', () => {
      it('should accept valid move_file operation', () => {
        // Arrange
        const input = {
          operation: 'move_file',
          sourcePath: '/path/to/file.ts',
          destinationPath: '/new/path/file.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject move_file without sourcePath', () => {
        // Arrange
        const input = {
          operation: 'move_file',
          destinationPath: '/new/path/file.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /sourcePath is required for move_file/,
        );
      });

      it('should reject move_file without destinationPath', () => {
        // Arrange
        const input = {
          operation: 'move_file',
          sourcePath: '/path/to/file.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /destinationPath is required for move_file/,
        );
      });

      it('should reject a relative destinationPath', () => {
        // Arrange
        const input = {
          operation: 'move_file',
          sourcePath: '/path/to/file.ts',
          destinationPath: 'new/path/file.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });

    describe('batch_move_files Operation', () => {
      it('should accept valid batch_move_files operation', () => {
        // Arrange
        const input = {
          operation: 'batch_move_files',
          files: ['/path/to/file1.ts', '/path/to/file2.ts'],
          targetFolder: '/new/folder',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject batch_move_files without files', () => {
        // Arrange
        const input = {
          operation: 'batch_move_files',
          targetFolder: '/new/folder',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /files is required for batch_move_files/,
        );
      });

      it('should reject batch_move_files without targetFolder', () => {
        // Arrange
        const input = {
          operation: 'batch_move_files',
          files: ['/path/to/file1.ts'],
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /targetFolder is required for batch_move_files/,
        );
      });

      it('should reject a relative path among files, naming the entry', () => {
        // Arrange
        const input = {
          operation: 'batch_move_files',
          files: ['/path/to/file1.ts', 'path/to/file2.ts'],
          targetFolder: '/new/folder',
        };

        // Act
        const result = schema.safeParse(input);

        // Assert
        expect(result.error?.issues).toEqual([
          expect.objectContaining({
            path: ['files', 1],
            message: expect.stringContaining('absolute path'),
          }),
        ]);
      });

      it('should reject a relative targetFolder', () => {
        // Arrange
        const input = {
          operation: 'batch_move_files',
          files: ['/path/to/file1.ts'],
          targetFolder: 'new/folder',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });
  });

  describe('workspace Tool Schema', () => {
    const schema = workspaceTool.inputSchema;

    describe('Parameter Documentation', () => {
      const shape = toolInputShape(schema);

      it('should say which operations each optional parameter belongs to', () => {
        // Act & Assert
        expect(shape.filePath.description).toContain('find_references');
        expect(shape.line.description).toContain('find_references');
        expect(shape.text.description).toContain('find_references');
        expect(shape.sourcePath.description).toContain('refactor_module');
        expect(shape.destinationPath.description).toContain('refactor_module');
        expect(shape.directory.description).toContain('cleanup_codebase');
      });

      it('should warn that deleting unused files needs entrypoints and the project root', () => {
        // Act & Assert
        expect(shape.deleteUnusedFiles.description).toContain('entrypoints');
        expect(shape.entrypoints.description).toContain('deleteUnusedFiles');
        expect(shape.deleteUnusedFiles.description).toMatch(
          /project root.*tsconfig\.json/,
        );
        expect(shape.directory.description).toMatch(
          /deleteUnusedFiles.*project root.*tsconfig\.json/,
        );
      });

      it('should say each path parameter takes an absolute path', () => {
        // Act & Assert
        expect(shape.filePath.description).toMatch(/absolute path/i);
        expect(shape.sourcePath.description).toMatch(/absolute path/i);
        expect(shape.destinationPath.description).toMatch(/absolute path/i);
        expect(shape.directory.description).toMatch(/absolute path/i);
      });
    });

    describe('find_references Operation', () => {
      it('should accept valid find_references operation', () => {
        // Arrange
        const input = {
          operation: 'find_references',
          filePath: '/path/to/file.ts',
          line: 10,
          text: 'myFunction',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject find_references without filePath', () => {
        // Arrange
        const input = {
          operation: 'find_references',
          line: 10,
          text: 'myFunction',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /filePath is required for find_references/,
        );
      });

      it('should accept find_references without line', () => {
        // Arrange
        const input = {
          operation: 'find_references',
          filePath: '/path/to/file.ts',
          text: 'myFunction',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject find_references without text', () => {
        // Arrange
        const input = {
          operation: 'find_references',
          filePath: '/path/to/file.ts',
          line: 10,
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /text is required for find_references/,
        );
      });

      it('should reject a relative filePath', () => {
        // Arrange
        const input = {
          operation: 'find_references',
          filePath: 'src/file.ts',
          line: 10,
          text: 'myFunction',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });

    describe('refactor_module Operation', () => {
      it('should accept valid refactor_module operation', () => {
        // Arrange
        const input = {
          operation: 'refactor_module',
          sourcePath: '/path/to/old.ts',
          destinationPath: '/path/to/new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject refactor_module without sourcePath', () => {
        // Arrange
        const input = {
          operation: 'refactor_module',
          destinationPath: '/path/to/new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /sourcePath is required for refactor_module/,
        );
      });

      it('should reject refactor_module without destinationPath', () => {
        // Arrange
        const input = {
          operation: 'refactor_module',
          sourcePath: '/path/to/old.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /destinationPath is required for refactor_module/,
        );
      });

      it('should reject a relative sourcePath', () => {
        // Arrange
        const input = {
          operation: 'refactor_module',
          sourcePath: 'path/to/old.ts',
          destinationPath: '/path/to/new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });

      it('should reject a relative destinationPath', () => {
        // Arrange
        const input = {
          operation: 'refactor_module',
          sourcePath: '/path/to/old.ts',
          destinationPath: 'path/to/new.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });

    describe('cleanup_codebase Operation', () => {
      it('should accept valid cleanup_codebase operation', () => {
        // Arrange
        const input = {
          operation: 'cleanup_codebase',
          directory: '/path/to/src',
          entrypoints: ['index.ts', 'main.ts'],
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject cleanup_codebase without directory', () => {
        // Arrange
        const input = {
          operation: 'cleanup_codebase',
          entrypoints: ['index.ts', 'main.ts'],
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /directory is required for cleanup_codebase/,
        );
      });

      it('should accept cleanup_codebase without entrypoints when deleteUnusedFiles is not set', () => {
        // Arrange
        const input = {
          operation: 'cleanup_codebase',
          directory: '/path/to/src',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject cleanup_codebase without entrypoints when deleteUnusedFiles is true', () => {
        // Arrange
        const input = {
          operation: 'cleanup_codebase',
          directory: '/path/to/src',
          deleteUnusedFiles: true,
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(z.ZodError);
        expect(() => schema.parse(input)).toThrow(
          /entrypoints is required when deleteUnusedFiles: true/,
        );
      });

      it('should accept a preview of unused files without entrypoints', () => {
        // Arrange
        const input = {
          operation: 'cleanup_codebase',
          directory: '/path/to/src',
          deleteUnusedFiles: true,
          preview: true,
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should reject a relative directory', () => {
        // Arrange
        const input = {
          operation: 'cleanup_codebase',
          directory: 'src',
        };

        // Act & Assert
        expect(() => schema.parse(input)).toThrow(/absolute path/);
      });
    });

    describe('restart_tsserver Operation', () => {
      it('should accept valid restart_tsserver operation with no parameters', () => {
        // Arrange
        const input = {
          operation: 'restart_tsserver',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });

      it('should accept restart_tsserver with extraneous fields', () => {
        // Arrange
        const input = {
          operation: 'restart_tsserver',
          filePath: '/path/to/ignored.ts',
        };

        // Act & Assert
        expect(() => schema.parse(input)).not.toThrow();
      });
    });
  });
});
