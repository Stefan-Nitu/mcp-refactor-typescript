import { moduleName } from './module-names.js';

const MOCK_CALL =
  /\b(?:jest|mock|require|vi|vitest)\.\w+(?=\s*(<(?:[^()]|\([^()]*\))*>)?\(\s*(['"])(.+?)\2)/g;

/**
 * A copy of `text` in which vi.mock('./x') and the like are import('./x').
 * tsserver takes the first for a plain string, but resolves and updates the
 * second. Every position is the same in both, so its edits fit the original.
 * With `names`, only the calls for modules with one of these names change.
 */
export function mocksAsImports(text: string, names?: string[]): string {
  return text.replace(MOCK_CALL, (call, _types, _quote, path) =>
    // vi.fn('x') is too short, and takes no path
    call.length < 'import'.length ||
    (names && !names.includes(moduleName(path)))
      ? call
      : 'import'.padStart(call.length),
  );
}

/**
 * A copy of `text` in which the factory of vi.mock('./x', () => ({ y: 1 })) and
 * the like has the type of that module. Without one, TypeScript does not know
 * that y stands in for the export y. Each call becomes one of a function that is
 * declared at the end, so every position before that is the same in both. Only
 * the mocks of modules with one of `names` change.
 */
export function withTypedMocks(text: string, names: string[]): string {
  const declarations: string[] = [];
  const copy = text.replace(MOCK_CALL, (call, types, _quote, path) => {
    const hasFactory = /\.(?:mock|doMock|module|unstable_mockModule)$/.test(
      call,
    );
    if (!hasFactory || !names.includes(moduleName(path))) return call;
    const name = `_${declarations.length}`.padEnd(call.length, '_');
    const module = `typeof import(${JSON.stringify(path)})`;
    // Generic only for a call that says what T is: TypeScript would take it
    // from the factory instead of the module
    const T = types ? 'T' : module;
    // Of any type, as one that does not fit would break the link to the export
    const exports = `{ [K in keyof ${T}]?: any }`;
    // Exported and with the module in it, or TypeScript would not search this
    // file for uses of the module
    declarations.push(
      `export declare function ${name}${types ? '<T>' : ''}(path: string, factory?: (original: () => Promise<any>) => ${exports} | Promise<${exports}>, options?: object): ${module};`,
    );
    return name;
  });
  return declarations.length > 0
    ? `${copy}\n${declarations.join('\n')}\n`
    : text;
}
