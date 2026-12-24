import { beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TypeScriptServer } from '../../../language-servers/typescript/tsserver-client.js';
import { FileDiscovery } from '../file-discovery.js';

describe('FileDiscovery', () => {
  let mockTsServer: TypeScriptServer;
  let fileDiscovery: FileDiscovery;
  const openFileMock = mock();
  const openAllMock = mock();
  const sendRequestMock = mock();
  const isProjectLoadedMock = mock();

  beforeEach(() => {
    openFileMock.mockReset();
    openAllMock.mockReset();
    sendRequestMock.mockReset();
    isProjectLoadedMock.mockReset();

    mockTsServer = {
      openFile: openFileMock,
      openAll: openAllMock,
      sendRequest: sendRequestMock,
      isProjectLoaded: isProjectLoadedMock,
    } as unknown as TypeScriptServer;

    fileDiscovery = new FileDiscovery(mockTsServer);
  });

  describe('discoverRelatedFiles', () => {
    it('should open file and discover importing files via sendRequest', async () => {
      // Arrange
      const filePath = '/test/file.ts';
      openFileMock.mockResolvedValue(undefined);
      sendRequestMock.mockResolvedValue({
        refs: [{ file: '/test/importer1.ts' }, { file: '/test/importer2.ts' }],
      });
      isProjectLoadedMock.mockReturnValue(true);

      // Act
      const status = await fileDiscovery.discoverRelatedFiles(filePath);

      // Assert
      expect(mockTsServer.openFile).toHaveBeenCalledWith(filePath);
      expect(mockTsServer.sendRequest).toHaveBeenCalledWith('fileReferences', {
        file: filePath,
      });
      expect(mockTsServer.openAll).toHaveBeenCalledWith([
        '/test/importer1.ts',
        '/test/importer2.ts',
      ]);
      expect(status).toEqual({
        isFullyLoaded: true,
        didScanTimeout: false,
        relatedFiles: ['/test/importer1.ts', '/test/importer2.ts'],
      });
    });

    it('should silently handle discovery errors and still return status', async () => {
      // Arrange
      const filePath = '/test/file.ts';
      openFileMock.mockResolvedValue(undefined);
      sendRequestMock.mockRejectedValue(new Error('Discovery failed'));
      isProjectLoadedMock.mockReturnValue(false);

      // Act
      const status = await fileDiscovery.discoverRelatedFiles(filePath);

      // Assert
      expect(status).toEqual({
        isFullyLoaded: false,
        didScanTimeout: false,
        relatedFiles: [],
      });
    });

    it('should handle array of file paths', async () => {
      // Arrange
      const files = ['/test/file1.ts', '/test/file2.ts'];
      openFileMock.mockResolvedValue(undefined);
      sendRequestMock.mockResolvedValue({ refs: [] });
      isProjectLoadedMock.mockReturnValue(true);

      // Act
      const status = await fileDiscovery.discoverRelatedFiles(files);

      // Assert
      expect(mockTsServer.openFile).toHaveBeenCalledTimes(2);
      expect(mockTsServer.openFile).toHaveBeenCalledWith('/test/file1.ts');
      expect(mockTsServer.openFile).toHaveBeenCalledWith('/test/file2.ts');
      expect(status).toEqual({
        isFullyLoaded: true,
        didScanTimeout: false,
        relatedFiles: [],
      });
    });

    it('should return correct status when project not fully loaded', async () => {
      // Arrange
      const filePath = '/test/file.ts';
      openFileMock.mockResolvedValue(undefined);
      sendRequestMock.mockResolvedValue({ refs: [] });
      isProjectLoadedMock.mockReturnValue(false);

      // Act
      const status = await fileDiscovery.discoverRelatedFiles(filePath);

      // Assert
      expect(status).toEqual({
        isFullyLoaded: false,
        didScanTimeout: false,
        relatedFiles: [],
      });
    });

    it('should not open target file as importing file', async () => {
      // Arrange
      const filePath = '/test/utils.ts';
      openFileMock.mockResolvedValue(undefined);
      sendRequestMock.mockResolvedValue({
        refs: [{ file: '/test/importer.ts' }, { file: filePath }],
      });
      isProjectLoadedMock.mockReturnValue(true);

      // Act
      await fileDiscovery.discoverRelatedFiles(filePath);

      // Assert
      expect(mockTsServer.openFile).toHaveBeenCalledWith(filePath);
      expect(mockTsServer.openFile).toHaveBeenCalledTimes(1);
      expect(mockTsServer.openAll).toHaveBeenCalledWith(['/test/importer.ts']);
    });
  });

  describe('a folder that somebody names', () => {
    it('should be searched to the end, however long that takes', async () => {
      // Arrange - by this clock, every step takes 6 seconds
      const folder = await mkdtemp(join(tmpdir(), 'file-discovery-'));
      const file = join(folder, 'users.ts');
      await writeFile(file, 'export function getUser() {}\n');
      let time = 0;
      const now = spyOn(Date, 'now').mockImplementation(() => {
        time += 6000;
        return time;
      });

      // Act
      const files = await fileDiscovery.sourceFilesIn(folder);
      const declaring = await fileDiscovery.fileDeclaring(folder, 'getUser');
      now.mockRestore();
      await rm(folder, { recursive: true, force: true });

      // Assert
      expect(files).toEqual([file]);
      expect(declaring).toEqual({ success: true, filePath: file });
    });
  });

  describe('otherProjectsHolding', () => {
    const file = '/app/src/utils.ts';

    /** Each project's files; a file belongs to the first that lists it */
    function serverKnows(projects: Record<string, string[]>) {
      sendRequestMock.mockImplementation(
        async (_command: string, args: { file: string }) => {
          const [configFileName, fileNames] = Object.entries(projects).find(
            ([, files]) => files.includes(args.file),
          )!;
          return { configFileName, fileNames };
        },
      );
    }

    it('should name the project of each file once, without its own', async () => {
      // Arrange
      serverKnows({
        '/app/tsconfig.json': [file, '/app/src/index.ts'],
        '/app/tests/tsconfig.json': [
          '/app/tests/a.test.ts',
          '/app/tests/b.test.ts',
          file,
        ],
        inferredProject1: ['/app/scripts/backfill.ts', file],
      });

      // Act
      const projects = await fileDiscovery.otherProjectsHolding(file, [
        '/app/src/index.ts',
        '/app/tests/a.test.ts',
        '/app/tests/b.test.ts',
        '/app/scripts/backfill.ts',
      ]);

      // Assert
      expect(projects).toEqual([
        '/app/tests/tsconfig.json',
        'inferredProject1',
      ]);
    });

    it('should leave out a project that does not hold the file', async () => {
      // Arrange - a file can mention the module without importing it, and
      // tsserver fails a request about a file that the project does not hold
      serverKnows({
        '/app/tsconfig.json': [file],
        inferredProject1: ['/app/scripts/notes.ts'],
      });

      // Act
      const projects = await fileDiscovery.otherProjectsHolding(file, [
        '/app/scripts/notes.ts',
      ]);

      // Assert
      expect(projects).toEqual([]);
    });
  });

  describe('buildWarningMessage', () => {
    it('should return empty string when project is fully loaded and no timeout', () => {
      // Arrange
      const status = { isFullyLoaded: true, didScanTimeout: false };
      const context = 'references';

      // Act
      const message = fileDiscovery.buildWarningMessage(status, context);

      // Assert
      expect(message).toBe('');
    });

    it('should warn when project is not fully loaded', () => {
      // Arrange
      const status = { isFullyLoaded: false, didScanTimeout: false };
      const context = 'references';

      // Act
      const message = fileDiscovery.buildWarningMessage(status, context);

      // Assert
      expect(message).toContain(
        'Warning: TypeScript is still indexing the project',
      );
      expect(message).toContain('Some references may have been missed');
      expect(message).toContain(
        'If results seem incomplete, try running the operation again',
      );
    });

    it('should warn when scan timed out', () => {
      // Arrange
      const status = { isFullyLoaded: true, didScanTimeout: true };
      const context = 'import updates';

      // Act
      const message = fileDiscovery.buildWarningMessage(status, context);

      // Assert
      expect(message).toContain('Warning: File discovery timed out');
      expect(message).toContain('Import updates might be incomplete');
      expect(message).toContain(
        'If results seem incomplete, try running the operation again',
      );
    });

    it('should combine warnings when both conditions are true', () => {
      // Arrange
      const status = { isFullyLoaded: false, didScanTimeout: true };
      const context = 'references';

      // Act
      const message = fileDiscovery.buildWarningMessage(status, context);

      // Assert
      expect(message).toContain(
        'Warning: TypeScript is still indexing the project',
      );
      expect(message).toContain('Warning: File discovery timed out');
      expect(message).toContain(
        'If results seem incomplete, try running the operation again',
      );
    });

    it('should use provided context in warning messages', () => {
      // Arrange
      const status = { isFullyLoaded: false, didScanTimeout: false };
      const context = 'custom updates';

      // Act
      const message = fileDiscovery.buildWarningMessage(status, context);

      // Assert
      expect(message).toContain('Some custom updates may have been missed');
    });
  });
});
