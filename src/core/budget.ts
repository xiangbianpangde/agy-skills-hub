import fs from 'node:fs';
import path from 'node:path';
import { parseSkillFrontmatter } from '../shared/frontmatter.js';
import type {
  BudgetCategorySummary,
  BudgetItem,
  PluginSummary,
  SkillItem,
  TokenBudgetReport,
} from '../shared/types.js';
import type { HubPaths } from './paths.js';

const BUDGET_LIMIT = 20_000;

function round1(num: number): number {
  return Math.round(num * 10) / 10;
}

function pctOfBudget(tokens: number): number {
  return round1((tokens / BUDGET_LIMIT) * 100);
}

function tokensFromText(text: string, charsPerToken = 3.0): number {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes === 0) return 0;
  return Math.max(1, Math.ceil(bytes / charsPerToken));
}

function readTextSafe(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function normalizeRealPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function collectRuleFiles(paths: HubPaths, enabledPlugins: PluginSummary[]): BudgetItem[] {
  const seenPaths = new Set<string>();
  const items: BudgetItem[] = [];

  const pushRule = (filePath: string, name: string, sourceLabel: string, togglePluginDir?: string) => {
    if (!fs.existsSync(filePath)) return;
    const real = normalizeRealPath(filePath);
    if (seenPaths.has(real)) return;
    seenPaths.add(real);

    const content = readTextSafe(filePath);
    const tokens = tokensFromText(content, 3.0);
    items.push({
      id: `rule:${real}`,
      name,
      sourceLabel,
      tokens,
      percent: pctOfBudget(tokens),
      path: filePath,
      togglePluginDir,
    });
  };

  pushRule(paths.agyGlobalGeminiMd, 'GEMINI.md (全局规则)', 'user_global');
  pushRule(paths.agyGlobalAgentsMd, 'AGENTS.md (全局规则)', 'user_global');

  if (fs.existsSync(paths.agyRulesDir)) {
    try {
      for (const entry of fs.readdirSync(paths.agyRulesDir, { withFileTypes: true })) {
        if (!entry.name.endsWith('.md') || entry.name.startsWith('.')) continue;
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        pushRule(path.join(paths.agyRulesDir, entry.name), entry.name, '全局 rules/');
      }
    } catch {
      // ignore
    }
  }

  for (const plugin of enabledPlugins) {
    const pluginRulesDir = path.join(paths.agyPluginsDir, plugin.dir, 'rules');
    if (!fs.existsSync(pluginRulesDir)) continue;
    try {
      for (const entry of fs.readdirSync(pluginRulesDir, { withFileTypes: true })) {
        if (!entry.name.endsWith('.md') || entry.name.startsWith('.')) continue;
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        pushRule(
          path.join(pluginRulesDir, entry.name),
          `${plugin.dir}/${entry.name}`,
          `插件 ${plugin.displayName || plugin.name}`,
          plugin.canToggle ? plugin.dir : undefined
        );
      }
    } catch {
      // ignore
    }
  }

  return items.sort((a, b) => b.tokens - a.tokens);
}

function collectSkillItems(
  paths: HubPaths,
  skills: SkillItem[],
  enabledPlugins: PluginSummary[]
): { items: BudgetItem[]; manualOnlyCount: number } {
  const items: BudgetItem[] = [];
  let manualOnlyCount = 0;

  // 1. User / external enabled skills visible to the model
  for (const s of skills) {
    if (!s.enabled || s.brokenSymlink || s.missingSkillMd) continue;
    if (s.sourceId === 'agy-cli-shared') continue; // App does not read ~/.gemini/skills/
    if (s.manualOnly) {
      manualOnlyCount++;
      continue;
    }
    const line = `- ${s.name} (${s.skillMdPath}): ${s.description}`;
    const tokens = tokensFromText(line, 3.0);
    items.push({
      id: `skill:${s.id}`,
      name: s.zhTitle ? `${s.dirName} (${s.zhTitle})` : s.dirName,
      sourceLabel: s.sourceLabel,
      tokens,
      percent: pctOfBudget(tokens),
      path: s.skillMdPath,
      toggleSkillId: s.id,
    });
  }

  // 2. Skills inside enabled plugins
  for (const plugin of enabledPlugins) {
    const pluginSkillsDir = path.join(paths.agyPluginsDir, plugin.dir, 'skills');
    if (!fs.existsSync(pluginSkillsDir)) continue;
    try {
      for (const entry of fs.readdirSync(pluginSkillsDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const skillMdPath = path.join(pluginSkillsDir, entry.name, 'SKILL.md');
        if (!fs.existsSync(skillMdPath)) continue;
        const fm = parseSkillFrontmatter(readTextSafe(skillMdPath));
        if (fm.disableModelInvocation) {
          manualOnlyCount++;
          continue;
        }
        const skillName = fm.name || entry.name;
        const line = `- ${skillName} (${skillMdPath}): ${fm.description || ''}`;
        const tokens = tokensFromText(line, 3.0);
        items.push({
          id: `plugin-skill:${plugin.dir}:${entry.name}`,
          name: `${plugin.dir}:${skillName}`,
          sourceLabel: `插件 ${plugin.displayName || plugin.name}`,
          tokens,
          percent: pctOfBudget(tokens),
          path: skillMdPath,
          togglePluginDir: plugin.canToggle ? plugin.dir : undefined,
        });
      }
    } catch {
      // ignore
    }
  }

  return {
    items: items.sort((a, b) => b.tokens - a.tokens),
    manualOnlyCount,
  };
}

function collectAgentItems(paths: HubPaths, enabledPlugins: PluginSummary[]): BudgetItem[] {
  const seenNames = new Set<string>();
  const items: BudgetItem[] = [];

  const scanAgentsDir = (dir: string, sourceLabel: string, togglePluginDir?: string) => {
    if (!fs.existsSync(dir)) return;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        let agentPath = '';
        if (entry.isFile() && entry.name.endsWith('.md')) {
          agentPath = path.join(dir, entry.name);
        } else if (entry.isDirectory() || entry.isSymbolicLink()) {
          const nested = path.join(dir, entry.name, 'agent.md');
          if (fs.existsSync(nested)) agentPath = nested;
        }
        if (!agentPath) continue;
        const fm = parseSkillFrontmatter(readTextSafe(agentPath));
        const name = fm.name || entry.name.replace(/\.md$/, '');
        if (seenNames.has(name)) continue;
        seenNames.add(name);
        const line = `- ${name}: ${fm.description || ''}`;
        const tokens = tokensFromText(line, 3.0);
        items.push({
          id: `agent:${name}`,
          name,
          sourceLabel,
          tokens,
          percent: pctOfBudget(tokens),
          path: agentPath,
          togglePluginDir,
        });
      }
    } catch {
      // ignore
    }
  };

  scanAgentsDir(paths.agyAgentsDir, '全局 agents/');
  for (const plugin of enabledPlugins) {
    scanAgentsDir(
      path.join(paths.agyPluginsDir, plugin.dir, 'agents'),
      `插件 ${plugin.displayName || plugin.name}`,
      plugin.canToggle ? plugin.dir : undefined
    );
  }

  return items.sort((a, b) => b.tokens - a.tokens);
}

function collectMcpItems(paths: HubPaths, enabledPlugins: PluginSummary[]): BudgetItem[] {
  const items: BudgetItem[] = [];

  const measureServer = (
    cacheKey: string,
    displayName: string,
    sourceLabel: string,
    configPath: string,
    togglePluginDir?: string
  ) => {
    const cacheDir = path.join(paths.agyMcpCacheDir, cacheKey);
    let totalBytes = 0;
    let fileCount = 0;
    if (fs.existsSync(cacheDir)) {
      try {
        for (const f of fs.readdirSync(cacheDir)) {
          if (!f.endsWith('.json') && f !== 'instructions.md') continue;
          const fp = path.join(cacheDir, f);
          if (!fs.statSync(fp).isFile()) continue;
          totalBytes += fs.statSync(fp).size;
          fileCount++;
        }
      } catch {
        // ignore
      }
    }
    const hasCache = fileCount > 0;
    const tokens = hasCache ? Math.max(1, Math.ceil(totalBytes / 4.0)) : 80;
    items.push({
      id: `mcp:${cacheKey}`,
      name: displayName,
      sourceLabel,
      tokens,
      percent: pctOfBudget(tokens),
      path: hasCache ? cacheDir : configPath,
      togglePluginDir,
      note: hasCache ? `${fileCount} 个工具定义/说明` : '尚未缓存 Schema（估算基准）',
    });
  };

  // User global mcp_config.json
  if (fs.existsSync(paths.agyGlobalMcpConfigPath)) {
    try {
      const raw = readTextSafe(paths.agyGlobalMcpConfigPath).trim();
      if (raw) {
        const parsed = JSON.parse(raw) as {
          mcpServers?: Record<string, { disabled?: boolean }>;
        };
        for (const [serverName, cfg] of Object.entries(parsed.mcpServers ?? {})) {
          if (cfg?.disabled) continue;
          measureServer(serverName, serverName, '全局 mcp_config.json', paths.agyGlobalMcpConfigPath);
        }
      }
    } catch {
      // ignore invalid or empty json
    }
  }

  // Enabled plugins mcp_config.json
  for (const plugin of enabledPlugins) {
    const mcpPath = path.join(paths.agyPluginsDir, plugin.dir, 'mcp_config.json');
    if (!fs.existsSync(mcpPath)) continue;
    try {
      const parsed = JSON.parse(readTextSafe(mcpPath)) as {
        mcpServers?: Record<string, { disabled?: boolean }>;
      };
      for (const [serverName, cfg] of Object.entries(parsed.mcpServers ?? {})) {
        if (cfg?.disabled) continue;
        const namespaced = `${plugin.dir}_${serverName}`;
        measureServer(
          namespaced,
          namespaced,
          `插件 ${plugin.displayName || plugin.name}`,
          mcpPath,
          plugin.canToggle ? plugin.dir : undefined
        );
      }
    } catch {
      // ignore
    }
  }

  return items.sort((a, b) => b.tokens - a.tokens);
}

function buildCategory(
  key: BudgetCategorySummary['key'],
  label: string,
  items: BudgetItem[]
): BudgetCategorySummary {
  const tokens = items.reduce((sum, item) => sum + item.tokens, 0);
  return {
    key,
    label,
    tokens,
    percent: pctOfBudget(tokens),
    count: items.length,
    items,
  };
}

export function computeTokenBudget(
  paths: HubPaths,
  skills: SkillItem[],
  plugins: PluginSummary[]
): TokenBudgetReport {
  const enabledPlugins = plugins.filter((p) => !p.disabled);

  const ruleItems = collectRuleFiles(paths, enabledPlugins);
  const { items: skillItems, manualOnlyCount } = collectSkillItems(paths, skills, enabledPlugins);
  const agentItems = collectAgentItems(paths, enabledPlugins);
  const mcpItems = collectMcpItems(paths, enabledPlugins);

  const rules = buildCategory('rules', '项目规则', ruleItems);
  const skillsCat = buildCategory('skills', '技能列表', skillItems);
  const agents = buildCategory('agents', '子代理', agentItems);
  const mcp = buildCategory('mcp', 'MCP 工具', mcpItems);

  const rulesTokens = rules.tokens;
  const otherTokens = skillsCat.tokens + agents.tokens + mcp.tokens;

  return {
    rulesLimit: BUDGET_LIMIT,
    otherLimit: BUDGET_LIMIT,
    rulesTokens,
    rulesPercent: pctOfBudget(rulesTokens),
    otherTokens,
    otherPercent: pctOfBudget(otherTokens),
    rulesOverBudget: rulesTokens > BUDGET_LIMIT,
    otherOverBudget: otherTokens > BUDGET_LIMIT,
    manualOnlySkillsCount: manualOnlyCount,
    categories: {
      rules,
      skills: skillsCat,
      agents,
      mcp,
    },
  };
}
