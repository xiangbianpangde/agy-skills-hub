import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginSrcDir = path.join(root, 'plugin');
const distSrcDir = path.join(root, 'dist');
const homeDir = os.homedir();
const pluginTargetDir = path.join(homeDir, '.gemini', 'config', 'plugins', 'skills-hub');
const binDir = path.join(homeDir, '.local', 'bin');
const cliLinkPath = path.join(binDir, 'skills-hub');

for (const file of ['server.mjs', 'cli.mjs', 'ui.html']) {
  if (!fs.existsSync(path.join(distSrcDir, file))) {
    throw new Error(`缺少构建产物 dist/${file}，请先运行 npm run build`);
  }
}

fs.mkdirSync(pluginTargetDir, { recursive: true });
fs.cpSync(pluginSrcDir, pluginTargetDir, { recursive: true, force: true });

const targetDistDir = path.join(pluginTargetDir, 'dist');
fs.mkdirSync(targetDistDir, { recursive: true });
for (const file of ['server.mjs', 'cli.mjs', 'ui.html']) {
  fs.copyFileSync(path.join(distSrcDir, file), path.join(targetDistDir, file));
}
fs.chmodSync(path.join(targetDistDir, 'cli.mjs'), 0o755);

fs.mkdirSync(binDir, { recursive: true });
try {
  const lst = fs.lstatSync(cliLinkPath);
  if (lst.isSymbolicLink() || lst.isFile()) {
    fs.unlinkSync(cliLinkPath);
  }
} catch {
  // not existing
}
fs.symlinkSync(path.join(targetDistDir, 'cli.mjs'), cliLinkPath);

console.log(`Deployed plugin to: ${pluginTargetDir}`);
console.log(`Linked CLI to: ${cliLinkPath}`);
