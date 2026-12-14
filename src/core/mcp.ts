import fs from 'node:fs';
import path from 'node:path';
import { parseJsonc } from '../shared/jsonc.js';
import type {
  McpKeyValueEntry,
  McpServerDetail,
  McpServerItem,
  McpToolInfo,
  McpTransport,
  PluginSummary,
  SaveMcpInput,
} from '../shared/types.js';
import type { HubPaths } from './paths.js';

export interface RawMcpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  serverUrl?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
  [key: string]: unknown;
}

interface RawMcpConfigFile {
  mcpServers?: Record<string, RawMcpServerConfig>;
  [key: string]: unknown;
}

interface McpCacheSummary {
  toolCount: number;
  toolNames: string[];
  hasInstructions: boolean;
  hasCache: boolean;
  estimatedTokens: number;
  cacheDir?: string;
}

function maskSecretValue(value: string): string {
  if (!value) return '••••';
  if (value.length <= 4) return '••••';
  return `${'•'.repeat(Math.min(8, value.length - 4))}${value.slice(-4)}`;
}

function maskRecord(record?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!record || typeof record !== 'object') return out;
  for (const [k, v] of Object.entries(record)) {
    out[k] = maskSecretValue(String(v ?? ''));
  }
  return out;
}

function readRawMcpFile(configPath: string): RawMcpConfigFile {
  if (!fs.existsSync(configPath)) return { mcpServers: {} };
  const raw = fs.readFileSync(configPath, 'utf8').trim();
  if (!raw) return { mcpServers: {} };
  const parsed = parseJsonc<RawMcpConfigFile>(raw);
  if (!parsed || typeof parsed !== 'object') return { mcpServers: {} };
  return {
    ...parsed,
    mcpServers:
      parsed.mcpServers && typeof parsed.mcpServers === 'object' ? { ...parsed.mcpServers } : {},
  };
}

function writeMcpFileAtomic(configPath: string, data: RawMcpConfigFile): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const bakPath = `${configPath}.bak`;
  if (fs.existsSync(configPath) && !fs.existsSync(bakPath)) {
    try {
      fs.copyFileSync(configPath, bakPath);
    } catch {
      // ignore non-fatal backup error
    }
  }
  const tmpPath = `${configPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, configPath);
}

export function readMcpCacheSummary(agyMcpCacheDir: string, cacheKey: string): McpCacheSummary {
  const cacheDir = path.join(agyMcpCacheDir, cacheKey);
  if (!fs.existsSync(cacheDir)) {
    return {
      toolCount: 0,
      toolNames: [],
      hasInstructions: false,
      hasCache: false,
      estimatedTokens: 80,
    };
  }

  let totalBytes = 0;
  let fileCount = 0;
  let hasInstructions = false;
  const toolNames: string[] = [];

  try {
    for (const entry of fs.readdirSync(cacheDir).sort()) {
      if (entry === 'instructions.md') {
        const fp = path.join(cacheDir, entry);
        const st = fs.statSync(fp);
        if (st.isFile()) {
          totalBytes += st.size;
          fileCount++;
          hasInstructions = true;
        }
        continue;
      }
      if (!entry.endsWith('.json')) continue;
      const fp = path.join(cacheDir, entry);
      const st = fs.statSync(fp);
      if (!st.isFile()) continue;
      totalBytes += st.size;
      fileCount++;
      toolNames.push(entry.replace(/\.json$/, ''));
    }
  } catch {
    // ignore read errors
  }

  const hasCache = fileCount > 0;
  return {
    toolCount: toolNames.length,
    toolNames,
    hasInstructions,
    hasCache,
    estimatedTokens: hasCache ? Math.max(1, Math.ceil(totalBytes / 4.0)) : 80,
    cacheDir: hasCache ? cacheDir : undefined,
  };
}

function buildMcpServerItem(params: {
  id: string;
  name: string;
  namespacedName: string;
  scope: 'global' | 'plugin';
  sourceLabel: string;
  configPath: string;
  cfg: RawMcpServerConfig;
  cache: McpCacheSummary;
  pluginDir?: string;
  pluginName?: string;
  pluginDisabled?: boolean;
  canToggle: boolean;
  canEdit: boolean;
  canDelete: boolean;
}): McpServerItem {
  const { cfg, cache } = params;
  const url = typeof cfg.url === 'string' ? cfg.url : typeof cfg.serverUrl === 'string' ? cfg.serverUrl : undefined;
  const transport: McpTransport = url && !cfg.command ? 'http' : 'stdio';
  const envKeys = cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env).sort() : [];
  const headerKeys =
    cfg.headers && typeof cfg.headers === 'object' ? Object.keys(cfg.headers).sort() : [];
  const disabled = Boolean(cfg.disabled);
  const effectiveEnabled =
    params.scope === 'global' ? !disabled : !params.pluginDisabled && !disabled;

  return {
    id: params.id,
    name: params.name,
    namespacedName: params.namespacedName,
    scope: params.scope,
    sourceLabel: params.sourceLabel,
    configPath: params.configPath,
    transport,
    command: typeof cfg.command === 'string' ? cfg.command : undefined,
    args: Array.isArray(cfg.args) ? cfg.args.map((a) => String(a)) : undefined,
    url,
    envKeys,
    headerKeys,
    hasSecrets: envKeys.length > 0 || headerKeys.length > 0,
    disabled,
    effectiveEnabled,
    pluginDir: params.pluginDir,
    pluginName: params.pluginName,
    pluginDisabled: params.pluginDisabled,
    canToggle: params.canToggle,
    canEdit: params.canEdit,
    canDelete: params.canDelete,
    toolCount: cache.toolCount,
    toolNames: cache.toolNames,
    hasInstructions: cache.hasInstructions,
    hasCache: cache.hasCache,
    estimatedTokens: cache.estimatedTokens,
    cacheDir: cache.cacheDir,
  };
}

export function listMcpServers(paths: HubPaths, plugins: PluginSummary[]): McpServerItem[] {
  const items: McpServerItem[] = [];

  // 1. Global ~/.gemini/config/mcp_config.json
  try {
    const globalCfg = readRawMcpFile(paths.agyGlobalMcpConfigPath);
    for (const [serverName, cfg] of Object.entries(globalCfg.mcpServers ?? {})) {
      if (!cfg || typeof cfg !== 'object') continue;
      const cache = readMcpCacheSummary(paths.agyMcpCacheDir, serverName);
      items.push(
        buildMcpServerItem({
          id: `global:${serverName}`,
          name: serverName,
          namespacedName: serverName,
          scope: 'global',
          sourceLabel: '全局 mcp_config.json',
          configPath: paths.agyGlobalMcpConfigPath,
          cfg,
          cache,
          canToggle: true,
          canEdit: true,
          canDelete: true,
        })
      );
    }
  } catch {
    // ignore malformed global mcp_config.json during listing
  }

  // 2. Plugin mcp_config.json (both enabled and disabled plugins so users can see all MCPs)
  for (const plugin of plugins) {
    const pluginRoot = plugin.isBuiltin ? paths.agyBuiltinPluginsDir : paths.agyPluginsDir;
    const mcpPath = path.join(pluginRoot, plugin.dir, 'mcp_config.json');
    if (!fs.existsSync(mcpPath)) continue;
    try {
      const parsed = readRawMcpFile(mcpPath);
      const pluginTitle = plugin.displayName || plugin.name;
      for (const [serverName, cfg] of Object.entries(parsed.mcpServers ?? {})) {
        if (!cfg || typeof cfg !== 'object') continue;
        const namespaced = `${plugin.dir}_${serverName}`;
        const cache = readMcpCacheSummary(paths.agyMcpCacheDir, namespaced);
        items.push(
          buildMcpServerItem({
            id: `plugin:${plugin.dir}:${serverName}`,
            name: serverName,
            namespacedName: namespaced,
            scope: 'plugin',
            sourceLabel: `插件 ${pluginTitle}`,
            configPath: mcpPath,
            cfg,
            cache,
            pluginDir: plugin.dir,
            pluginName: pluginTitle,
            pluginDisabled: plugin.disabled,
            canToggle: plugin.canToggle,
            canEdit: false,
            canDelete: false,
          })
        );
      }
    } catch {
      // ignore malformed plugin mcp_config.json
    }
  }

  return items.sort((a, b) => {
    if (a.effectiveEnabled !== b.effectiveEnabled) {
      return Number(b.effectiveEnabled) - Number(a.effectiveEnabled);
    }
    if (a.scope !== b.scope) {
      return a.scope === 'global' ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}

export function readMcpServerDetail(paths: HubPaths, item: McpServerItem): McpServerDetail {
  const tools: McpToolInfo[] = [];
  let instructions = '';

  const cacheDir = item.cacheDir ?? path.join(paths.agyMcpCacheDir, item.namespacedName);
  if (fs.existsSync(cacheDir)) {
    const instrPath = path.join(cacheDir, 'instructions.md');
    if (fs.existsSync(instrPath)) {
      try {
        instructions = fs.readFileSync(instrPath, 'utf8');
      } catch {
        instructions = '';
      }
    }
    try {
      for (const entry of fs.readdirSync(cacheDir).sort()) {
        if (!entry.endsWith('.json')) continue;
        const fp = path.join(cacheDir, entry);
        if (!fs.statSync(fp).isFile()) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as {
            name?: string;
            description?: string;
          };
          tools.push({
            name: parsed.name || entry.replace(/\.json$/, ''),
            description: parsed.description || '',
          });
        } catch {
          tools.push({ name: entry.replace(/\.json$/, ''), description: '' });
        }
      }
    } catch {
      // ignore
    }
  }

  let maskedEnv: Record<string, string> = {};
  let maskedHeaders: Record<string, string> = {};
  try {
    const rawFile = readRawMcpFile(item.configPath);
    const cfg = rawFile.mcpServers?.[item.name];
    if (cfg) {
      maskedEnv = maskRecord(cfg.env);
      maskedHeaders = maskRecord(cfg.headers);
    }
  } catch {
    // ignore
  }

  return {
    ...item,
    tools,
    instructions,
    maskedEnv,
    maskedHeaders,
  };
}

export function toggleGlobalMcpServer(
  mcpConfigPath: string,
  name: string,
  enabled: boolean
): void {
  const parsed = readRawMcpFile(mcpConfigPath);
  const servers = parsed.mcpServers ?? {};
  const existing = servers[name];
  if (!existing) {
    throw new Error(`未找到全局 MCP 服务: ${name}`);
  }
  servers[name] = {
    ...existing,
    disabled: !enabled,
  };
  writeMcpFileAtomic(mcpConfigPath, {
    ...parsed,
    mcpServers: servers,
  });
}

function resolveKeyValueMap(
  directMap: Record<string, string> | undefined,
  entries: McpKeyValueEntry[] | undefined,
  existingMap: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (entries) {
    const out: Record<string, string> = {};
    for (const row of entries) {
      const key = row.key.trim();
      if (!key) continue;
      if (row.preserve && !row.value && existingMap && key in existingMap) {
        out[key] = existingMap[key];
      } else {
        out[key] = row.value;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (directMap) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(directMap)) {
      const key = k.trim();
      if (key) out[key] = String(v);
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
}

export function saveGlobalMcpServer(mcpConfigPath: string, input: SaveMcpInput): void {
  const name = input.name.trim();
  if (!name) {
    throw new Error('MCP 服务名称不能为空');
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) {
    throw new Error('MCP 服务名称仅支持字母、数字、点(.)、下划线(_)和短横线(-)');
  }

  const parsed = readRawMcpFile(mcpConfigPath);
  const servers = parsed.mcpServers ?? {};
  const origKey = input.originalName?.trim();
  const prevCfg = (origKey ? servers[origKey] : undefined) ?? servers[name];

  if (origKey && origKey !== name && servers[name]) {
    throw new Error(`已存在同名 MCP 服务 "${name}"`);
  }

  const nextCfg: RawMcpServerConfig = {};
  if (input.transport === 'http') {
    const url = (input.url ?? '').trim();
    if (!url || !/^https?:\/\/\S+$/i.test(url)) {
      throw new Error('HTTP MCP 服务需要填写有效的 http:// 或 https:// URL');
    }
    nextCfg.url = url;
    const headers = resolveKeyValueMap(input.headers, input.headerEntries, prevCfg?.headers);
    if (headers) nextCfg.headers = headers;
  } else {
    const command = (input.command ?? '').trim();
    if (!command) {
      throw new Error('Stdio MCP 服务需要填写可执行命令 (command)');
    }
    nextCfg.command = command;
    const args = (input.args ?? []).map((a) => a.trim()).filter(Boolean);
    if (args.length > 0) nextCfg.args = args;
    const env = resolveKeyValueMap(input.env, input.envEntries, prevCfg?.env);
    if (env) nextCfg.env = env;
  }

  const disabled =
    typeof input.disabled === 'boolean' ? input.disabled : Boolean(prevCfg?.disabled);
  nextCfg.disabled = disabled;

  if (origKey && origKey !== name) {
    delete servers[origKey];
  }
  servers[name] = nextCfg;

  writeMcpFileAtomic(mcpConfigPath, {
    ...parsed,
    mcpServers: servers,
  });
}

export function removeGlobalMcpServer(mcpConfigPath: string, name: string): void {
  const parsed = readRawMcpFile(mcpConfigPath);
  const servers = parsed.mcpServers ?? {};
  if (!(name in servers)) {
    throw new Error(`未找到全局 MCP 服务: ${name}`);
  }
  delete servers[name];
  writeMcpFileAtomic(mcpConfigPath, {
    ...parsed,
    mcpServers: servers,
  });
}
