import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PluginSummary } from '../shared/types.js';
import type { HubPaths } from './paths.js';

const execFileAsync = promisify(execFile);

/**
 * Strip JSONC comments (outside string literals) and trailing commas before JSON.parse.
 */
function parseJsonc<T>(raw: string): T {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  // Strip trailing commas before } or ] (outside strings)
  let cleaned = '';
  inString = false;
  escaped = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k++;
      if (out[k] === '}' || out[k] === ']') {
        continue;
      }
    }
    cleaned += ch;
  }

  return JSON.parse(cleaned) as T;
}

function listDirSkills(skillsDir: string): string[] {
  if (!fs.existsSync(skillsDir)) return [];
  try {
    return fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function findPluginManifestPath(pluginDir: string): string | null {
  const candidates = [
    path.join(pluginDir, 'plugin.json'),
    path.join(pluginDir, '.antigravity-plugin', 'plugin.json'),
    path.join(pluginDir, '.gemini-plugin', 'plugin.json'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function readPluginEnabledMap(agyConfigDir: string): Record<string, { enabled?: boolean }> {
  const configPath = path.join(agyConfigDir, 'config.json');
  try {
    if (!fs.existsSync(configPath)) return {};
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      plugins?: Record<string, { enabled?: boolean }>;
    };
    return cfg.plugins && typeof cfg.plugins === 'object' ? cfg.plugins : {};
  } catch {
    return {};
  }
}

function scanPluginRoot(
  rootDir: string,
  isBuiltin: boolean,
  configPlugins: Record<string, { enabled?: boolean }>,
  seenDirs: Set<string>,
  out: PluginSummary[]
): void {
  if (!fs.existsSync(rootDir)) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.')) continue;
    if (seenDirs.has(entry.name)) continue;

    const pluginDir = path.join(rootDir, entry.name);
    const manifestPath = findPluginManifestPath(pluginDir);
    if (!manifestPath) continue;

    try {
      const manifest = parseJsonc<{
        name?: string;
        displayName?: string;
        description?: string;
        disabled?: boolean;
      }>(fs.readFileSync(manifestPath, 'utf8'));

      const cfgEntry = configPlugins[entry.name];
      const disabled =
        typeof cfgEntry?.enabled === 'boolean' ? !cfgEntry.enabled : Boolean(manifest.disabled);

      const mcpConfigPath = path.join(pluginDir, 'mcp_config.json');
      let mcpServers: string[] = [];
      if (fs.existsSync(mcpConfigPath)) {
        try {
          const mc = parseJsonc<{ mcpServers?: Record<string, unknown> }>(
            fs.readFileSync(mcpConfigPath, 'utf8')
          );
          mcpServers = Object.keys(mc.mcpServers ?? {});
        } catch {
          // ignore malformed mcp_config.json
        }
      }

      seenDirs.add(entry.name);
      out.push({
        dir: entry.name,
        name: manifest.name || entry.name,
        displayName: manifest.displayName,
        description: manifest.description,
        disabled,
        isBuiltin,
        skills: listDirSkills(path.join(pluginDir, 'skills')),
        mcpServers,
        canToggle: entry.name !== 'skills-hub',
      });
    } catch {
      // ignore invalid plugin.json
    }
  }
}

/**
 * Fast read-only plugin discovery (<1ms): scans user plugins + built-in plugins
 * and reads state from config.json without spawning the 2.6s agy CLI process.
 */
export async function listInstalledPlugins(paths: HubPaths): Promise<PluginSummary[]> {
  const configPlugins = readPluginEnabledMap(paths.agyConfigDir);
  const seenDirs = new Set<string>();
  const results: PluginSummary[] = [];

  // User/marketplace plugins take precedence over built-in plugins on collision
  scanPluginRoot(paths.agyPluginsDir, false, configPlugins, seenDirs, results);
  scanPluginRoot(paths.agyBuiltinPluginsDir, true, configPlugins, seenDirs, results);

  return results.sort((a, b) => Number(a.disabled) - Number(b.disabled) || a.dir.localeCompare(b.dir));
}

export async function toggleAgyPlugin(dir: string, enabled: boolean): Promise<void> {
  if (!dir || dir === 'skills-hub') {
    throw new Error('不能在 Skills Hub 内关闭 skills-hub 自身（请使用 AGY 插件页操作）。');
  }
  const subcommand = enabled ? 'enable' : 'disable';
  await execFileAsync('agy', ['plugin', subcommand, dir], { timeout: 15000 });
}
