import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PluginSummary } from '../shared/types.js';
import type { HubPaths } from './paths.js';

const execFileAsync = promisify(execFile);

interface AgyCliPluginRow {
  name?: string;
  displayName?: string;
  description?: string;
  path?: string;
  dir?: string;
  disabled?: boolean;
  enabled?: boolean;
  skills?: Array<{ name?: string } | string>;
  mcpServers?: Array<{ name?: string } | string>;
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

function fallbackScanPlugins(paths: HubPaths): PluginSummary[] {
  const results: PluginSummary[] = [];
  let configPlugins: Record<string, { enabled?: boolean }> = {};
  const configPath = path.join(paths.agyConfigDir, 'config.json');
  try {
    if (fs.existsSync(configPath)) {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        plugins?: Record<string, { enabled?: boolean }>;
      };
      if (cfg.plugins && typeof cfg.plugins === 'object') {
        configPlugins = cfg.plugins;
      }
    }
  } catch {
    // ignore
  }

  if (!fs.existsSync(paths.agyPluginsDir)) return results;
  for (const entry of fs.readdirSync(paths.agyPluginsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.')) continue;
    const pluginDir = path.join(paths.agyPluginsDir, entry.name);
    const manifestPath = path.join(pluginDir, 'plugin.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
        name?: string;
        displayName?: string;
        description?: string;
        disabled?: boolean;
      };
      const cfgEntry = configPlugins[entry.name];
      const disabled =
        typeof cfgEntry?.enabled === 'boolean' ? !cfgEntry.enabled : Boolean(manifest.disabled);
      const mcpConfigPath = path.join(pluginDir, 'mcp_config.json');
      let mcpServers: string[] = [];
      if (fs.existsSync(mcpConfigPath)) {
        try {
          const mc = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8')) as {
            mcpServers?: Record<string, unknown>;
          };
          mcpServers = Object.keys(mc.mcpServers ?? {});
        } catch {
          // ignore
        }
      }
      results.push({
        dir: entry.name,
        name: manifest.name || entry.name,
        displayName: manifest.displayName,
        description: manifest.description,
        disabled,
        isBuiltin: false,
        skills: listDirSkills(path.join(pluginDir, 'skills')),
        mcpServers,
        canToggle: entry.name !== 'skills-hub',
      });
    } catch {
      // ignore invalid plugin.json
    }
  }
  return results.sort((a, b) => a.dir.localeCompare(b.dir));
}

const pluginCache = new Map<string, { at: number; data: PluginSummary[] }>();
const PLUGIN_CACHE_TTL_MS = 20_000;

export async function listInstalledPlugins(
  paths: HubPaths,
  forceRefresh = false
): Promise<PluginSummary[]> {
  const cacheKey = `${paths.agyPluginsDir}::${paths.agyConfigDir}`;
  const cached = pluginCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.at < PLUGIN_CACHE_TTL_MS) {
    return cached.data;
  }

  let result: PluginSummary[] | null = null;
  try {
    const { stdout } = await execFileAsync('agy', ['plugin', 'list', '--json'], {
      timeout: 8000,
    });
    const parsed = JSON.parse(stdout) as AgyCliPluginRow[] | { plugins?: AgyCliPluginRow[] };
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.plugins) ? parsed.plugins : [];
    if (rows.length > 0) {
      result = rows
        .map((row): PluginSummary => {
          const dir =
            row.dir ||
            (row.path ? path.basename(row.path) : '') ||
            row.name ||
            'unknown';
          const isBuiltin = Boolean(row.path && row.path.includes('/builtin/plugins/'));
          const disabled =
            typeof row.disabled === 'boolean'
              ? row.disabled
              : typeof row.enabled === 'boolean'
                ? !row.enabled
                : false;
          const skills = Array.isArray(row.skills)
            ? row.skills
                .map((s) => (typeof s === 'string' ? s : s?.name ?? ''))
                .filter(Boolean)
            : [];
          const mcpServers = Array.isArray(row.mcpServers)
            ? row.mcpServers
                .map((m) => (typeof m === 'string' ? m : m?.name ?? ''))
                .filter(Boolean)
            : [];
          return {
            dir,
            name: row.name || dir,
            displayName: row.displayName,
            description: row.description,
            disabled,
            isBuiltin,
            skills,
            mcpServers,
            canToggle: dir !== 'skills-hub',
          };
        })
        .sort((a, b) => Number(a.disabled) - Number(b.disabled) || a.dir.localeCompare(b.dir));
    }
  } catch {
    // Fallback to local filesystem scan when agy CLI isn't reachable (e.g. unit test).
  }

  const finalResult = result ?? fallbackScanPlugins(paths);
  pluginCache.set(cacheKey, { at: Date.now(), data: finalResult });
  return finalResult;
}

export async function toggleAgyPlugin(dir: string, enabled: boolean): Promise<void> {
  if (!dir || dir === 'skills-hub') {
    throw new Error('不能在 Skills Hub 内关闭 skills-hub 自身（请使用 AGY 插件页操作）。');
  }
  const subcommand = enabled ? 'enable' : 'disable';
  await execFileAsync('agy', ['plugin', subcommand, dir], { timeout: 10000 });
  pluginCache.clear();
}
