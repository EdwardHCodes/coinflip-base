import path from 'node:path';
import { defineConfig } from 'vite';

// The end-to-end test points this at a local deployment.
const deployment = path.resolve(process.env.DEPLOYMENT_FILE || 'web/src/deployment.json');

export default defineConfig({
  root: 'web',
  base: './',
  resolve: { alias: [{ find: /^\.\/deployment\.json$/, replacement: deployment }] },
  server: { fs: { allow: ['.', path.dirname(deployment)] } },
  build: { outDir: '../dist', emptyOutDir: true, target: 'es2022' },
});
