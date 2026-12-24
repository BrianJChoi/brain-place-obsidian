// Bundles src/main.ts into main.js for Obsidian. `node build.mjs --watch` rebuilds on change.
import esbuild from 'esbuild';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const watch = process.argv.includes('--watch');

/** Also used by the public export (deploy/export-obsidian-plugin.mjs) to build the release main.js. */
export const options = {
  entryPoints: ['src/main.ts'],
  bundle: true,
  // provided by Obsidian at run time
  external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*'],
  format: 'cjs',
  target: 'es2022',
  platform: 'browser',
  outfile: 'main.js',
  sourcemap: watch ? 'inline' : false,
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  } else {
    await esbuild.build(options);
  }
}
