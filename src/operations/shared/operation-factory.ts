import type { TypeScriptServer } from '../../language-servers/typescript/tsserver-client.js';
import type { Operation } from '../../registry.js';
import { BatchMoveFilesOperation } from '../batch-move-files.js';
import { CleanupCodebaseOperation } from '../cleanup-codebase.js';
import { EveryFileOperation } from '../every-file.js';
import { ExtractConstantOperation } from '../extract-constant.js';
import { ExtractFunctionOperation } from '../extract-function.js';
import { ExtractVariableOperation } from '../extract-variable.js';
import { FindReferencesOperation } from '../find-references.js';
import { FixAllOperation } from '../fix-all.js';
import { InferReturnTypeOperation } from '../infer-return-type.js';
import { MoveFileOperation } from '../move-file.js';
import { MoveToFileOperation } from '../move-to-file.js';
import { OrganizeImportsOperation } from '../organize-imports.js';
import { RefactorModuleOperation } from '../refactor-module.js';
import { RefactoringProcessor } from '../refactoring-processor.js';
import { RemoveUnusedOperation } from '../remove-unused.js';
import { RenameOperation } from '../rename.js';
import { RenameFileOperation } from '../rename-file.js';
import { RestartTsServerOperation } from '../restart-tsserver.js';
import { EditApplicator } from './edit-applicator.js';
import { FileDiscovery } from './file-discovery.js';
import { FileMover } from './file-mover.js';
import { FileOperations } from './file-operations.js';
import { FormatConfigurator } from './format-configurator.js';
import { IndentationDetector } from './indentation-detector.js';
import { ModuleSpecifierPreference } from './module-specifier-preference.js';
import { TextPositionConverter } from './text-position-converter.js';
import { TSServerGuard } from './tsserver-guard.js';
import { TypeCheck } from './type-check.js';

/** One for all operations, because the type check reads what they changed */
const fileOps = new FileOperations();

export function createTypeCheck(
  tsServer: TypeScriptServer,
  limits?: { files?: number; time?: number },
) {
  return new TypeCheck(tsServer, fileOps, limits);
}

export function createRenameFileOperation(tsServer: TypeScriptServer) {
  return new RenameFileOperation(
    new TSServerGuard(tsServer),
    new FileDiscovery(tsServer),
    new FileMover(tsServer, fileOps),
  );
}

export function createMoveFileOperation(tsServer: TypeScriptServer) {
  return new MoveFileOperation(
    new TSServerGuard(tsServer),
    new FileDiscovery(tsServer),
    new FileMover(tsServer, fileOps),
  );
}

export function createBatchMoveFilesOperation(tsServer: TypeScriptServer) {
  return new BatchMoveFilesOperation(
    new TSServerGuard(tsServer),
    new FileDiscovery(tsServer),
    new FileMover(tsServer, fileOps),
  );
}

export function createRenameOperation(tsServer: TypeScriptServer) {
  return new RenameOperation(
    tsServer,
    fileOps,
    new TextPositionConverter(),
    new EditApplicator(),
    new TSServerGuard(tsServer),
    new FileDiscovery(tsServer),
  );
}

export function createOrganizeImportsOperation(tsServer: TypeScriptServer) {
  return new OrganizeImportsOperation(
    tsServer,
    fileOps,
    new EditApplicator(),
    new FormatConfigurator(tsServer, new IndentationDetector()),
    new TSServerGuard(tsServer),
  );
}

export function createFixAllOperation(tsServer: TypeScriptServer) {
  return new FixAllOperation(
    tsServer,
    fileOps,
    new EditApplicator(),
    new TSServerGuard(tsServer),
  );
}

export function createRemoveUnusedOperation(
  tsServer: TypeScriptServer,
  { isForOneFile = false } = {},
) {
  return new RemoveUnusedOperation(
    tsServer,
    fileOps,
    new EditApplicator(),
    new TSServerGuard(tsServer),
    isForOneFile ? new FileDiscovery(tsServer) : undefined,
  );
}

/** `single` is for a call with one file, when that does more */
export function forEveryFile(
  tsServer: TypeScriptServer,
  operation: Operation,
  single = operation,
) {
  return new EveryFileOperation(
    tsServer,
    new FileDiscovery(tsServer),
    operation,
    single,
  );
}

export function createFindReferencesOperation(tsServer: TypeScriptServer) {
  return new FindReferencesOperation(
    tsServer,
    fileOps,
    new TextPositionConverter(),
    new TSServerGuard(tsServer),
    new FileDiscovery(tsServer),
  );
}

export function createExtractFunctionOperation(tsServer: TypeScriptServer) {
  return new ExtractFunctionOperation(
    tsServer,
    fileOps,
    new TextPositionConverter(),
    new EditApplicator(),
    new FormatConfigurator(tsServer, new IndentationDetector()),
    new TSServerGuard(tsServer),
  );
}

export function createExtractConstantOperation(tsServer: TypeScriptServer) {
  return new ExtractConstantOperation(
    tsServer,
    new RefactoringProcessor(),
    fileOps,
    new TextPositionConverter(),
    new EditApplicator(),
    new FormatConfigurator(tsServer, new IndentationDetector()),
    new TSServerGuard(tsServer),
  );
}

export function createExtractVariableOperation(tsServer: TypeScriptServer) {
  return new ExtractVariableOperation(
    tsServer,
    new RefactoringProcessor(),
    fileOps,
    new TextPositionConverter(),
    new EditApplicator(),
    new FormatConfigurator(tsServer, new IndentationDetector()),
    new TSServerGuard(tsServer),
  );
}

export function createMoveToFileOperation(tsServer: TypeScriptServer) {
  return new MoveToFileOperation(
    tsServer,
    fileOps,
    new TextPositionConverter(),
    new EditApplicator(),
    new FormatConfigurator(tsServer, new IndentationDetector()),
    new TSServerGuard(tsServer),
    new ModuleSpecifierPreference(tsServer),
    new FileDiscovery(tsServer),
  );
}

export function createInferReturnTypeOperation(tsServer: TypeScriptServer) {
  return new InferReturnTypeOperation(
    tsServer,
    fileOps,
    new TextPositionConverter(),
    new EditApplicator(),
    new TSServerGuard(tsServer),
  );
}

export function createRefactorModuleOperation(tsServer: TypeScriptServer) {
  return new RefactorModuleOperation(
    new TSServerGuard(tsServer),
    createMoveFileOperation(tsServer),
    createOrganizeImportsOperation(tsServer),
    createFixAllOperation(tsServer),
  );
}

export function createCleanupCodebaseOperation(tsServer: TypeScriptServer) {
  return new CleanupCodebaseOperation(
    tsServer,
    new TSServerGuard(tsServer),
    createOrganizeImportsOperation(tsServer),
    fileOps,
  );
}

export function createRestartTsServerOperation(tsServer: TypeScriptServer) {
  return new RestartTsServerOperation(tsServer);
}
