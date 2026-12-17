import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import mermaid from 'mermaid';

/** The pinned Mermaid package's own copy of one of its workspace packages. */
export function getNativeMermaidPackageDirectory(name: string): string {
 const require = createRequire(createRequire(import.meta.url).resolve('mermaid'));
 // Packages export only `dist/index.js`; step up to the package root from there.
 return dirname(dirname(require.resolve(name)));
}

/**
 * Pinned Mermaid native decoding of label text into the characters it draws.
 * Mermaid 13 models keep `#name;` references as HTML references; `@mermaid-js/core`
 * decodes them for display (numeric NUL/surrogates become U+FFFD).
 */
export async function getNativeMermaidText(text: string): Promise<string> {
 const file = join(getNativeMermaidPackageDirectory('@mermaid-js/core'), 'dist/text/entities.js');
 const native = await import(pathToFileURL(file).href);
 if (typeof native.decodeEntities !== 'function') throw new Error('Pinned Mermaid entity decoder changed; review oracle');
 return native.decodeEntities(text);
}

/**
 * The pinned native parser's diagram model: Mermaid 13 removed `mermaidAPI` and its
 * diagram databases; `prepare()` returns each diagram plugin's parsed model instead.
 * Front matter and directive config are applied by `prepare()` itself.
 */
export async function getNativeMermaidModel(text: string): Promise<any> {
 return (await mermaid.prepare(text)).parse.model;
}

/** A native model without source positions, for comparing authored and emitted text. */
export function getNativeMermaidSemantics<T>(model: T): T {
 return JSON.parse(JSON.stringify(model, (key, value) => (['ast', 'astId', 'range', 'nameRange'].includes(key) ? undefined : value)));
}
