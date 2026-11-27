import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });

const nodeBanner = {
  js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`,
};

await esbuild.build({
  entryPoints: [path.join(root, 'src/mcp/server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(distDir, 'server.mjs'),
  banner: nodeBanner,
  sourcemap: false,
});

await esbuild.build({
  entryPoints: [path.join(root, 'src/cli/cli.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: path.join(distDir, 'cli.mjs'),
  banner: nodeBanner,
  sourcemap: false,
});

// Ensure single clean shebang and executable permission on cli.mjs
const cliPath = path.join(distDir, 'cli.mjs');
let cliCode = fs.readFileSync(cliPath, 'utf8').replace(/^#![^\n]*\n/, '');
cliCode = `#!/usr/bin/env node\n${cliCode}`;
fs.writeFileSync(cliPath, cliCode, 'utf8');
fs.chmodSync(cliPath, 0o755);

const uiBuild = await esbuild.build({
  entryPoints: [path.join(root, 'src/ui/app.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  minify: true,
  write: false,
});

const jsBundle = uiBuild.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
const css = fs.readFileSync(path.join(root, 'src/ui/styles.css'), 'utf8');
const htmlTemplate = fs.readFileSync(path.join(root, 'src/ui/index.html'), 'utf8');

const finalHtml = htmlTemplate
  .replace('<!-- INLINE_CSS -->', () => `<style>\n${css}\n</style>`)
  .replace('<!-- INLINE_JS -->', () => `<script>\n${jsBundle}\n</script>`);

const htmlOutPath = path.join(distDir, 'ui.html');
fs.writeFileSync(htmlOutPath, finalHtml, 'utf8');

const sizeBytes = Buffer.byteLength(finalHtml, 'utf8');
if (sizeBytes >= 10 * 1024 * 1024) {
  throw new Error(`dist/ui.html 体积超过 10 MiB 限制 (${sizeBytes} bytes)`);
}

console.log(
  `Build complete: server.mjs, cli.mjs, ui.html (${(sizeBytes / 1024).toFixed(1)} KB)`
);
