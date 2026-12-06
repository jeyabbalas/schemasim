import { defineConfig } from 'tsup';

export default defineConfig([
  {
    // The package: the browser-safe library, the Node.js additions, the command line and its worker.
    entry: { index: 'src/index.ts', node: 'src/node.ts', cli: 'src/cli.ts', worker: 'src/worker.ts' },
    format: ['esm'],
    target: 'es2022',
    platform: 'node',
    dts: false,
    clean: true,
    splitting: true,
    sourcemap: false,
    treeshake: true,
  },
  {
    // One self-contained file for the browser (the demo page, a <script type="module">, a CDN).
    entry: { 'schemasim.browser': 'src/index.ts' },
    format: ['esm'],
    target: 'es2022',
    platform: 'browser',
    dts: false,
    clean: false,
    splitting: false,
    minify: true,
    noExternal: [/.*/],
  },
]);
