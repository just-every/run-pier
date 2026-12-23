import { build } from 'esbuild';

// The header recognition and field maps the upload form uses.
const bundle = await build({
  stdin: {
    contents: "export { parseCSV } from './src/pier/import-csv'; export { recognise, applyPreset } from './src/pier/import-presets';",
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: 'esm',
});
export const { parseCSV, recognise, applyPreset } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
