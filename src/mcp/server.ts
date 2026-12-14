import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { HubService } from '../core/hub.js';
import type { HubPaths } from '../core/paths.js';
import type { HubSnapshot } from '../shared/types.js';

const APP_URI = 'ui://skills-hub/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseCliFlags(argv: string[]): {
  uiHtmlPath: string;
  pathOverrides: Partial<HubPaths>;
} {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  let uiHtmlPath = process.env.SKILLS_HUB_UI_HTML || path.join(__dirname, 'ui.html');
  const overrides: Partial<HubPaths> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inlineVal] = arg.includes('=') ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    const takeVal = () => {
      if (inlineVal !== undefined) return inlineVal;
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        i++;
        return next;
      }
      return undefined;
    };

    switch (flag) {
      case '--ui-html': {
        const v = takeVal();
        if (v) uiHtmlPath = v;
        break;
      }
      case '--state-dir':
      case '--data-dir': {
        const v = takeVal();
        if (v) {
          overrides.hubDataDir = v;
          overrides.hubStatePath = path.join(v, 'state.json');
          overrides.hubSourcesDir = path.join(v, 'sources');
        }
        break;
      }
      case '--agy-config-dir': {
        const v = takeVal();
        if (v) overrides.agyConfigDir = v;
        break;
      }
      case '--agy-skills-dir': {
        const v = takeVal();
        if (v) overrides.agyPersonalSkillsDir = v;
        break;
      }
      case '--skills-json': {
        const v = takeVal();
        if (v) overrides.agySkillsJsonPath = v;
        break;
      }
      case '--codex-skills-dir': {
        const v = takeVal();
        if (v) overrides.codexSkillsDir = v;
        break;
      }
      case '--agents-skills-dir': {
        const v = takeVal();
        if (v) overrides.agentsSharedSkillsDir = v;
        break;
      }
      case '--pstack-skills-dir': {
        const v = takeVal();
        if (v) overrides.pstackSkillsDir = v;
        break;
      }
      case '--pstack-repo-dir': {
        const v = takeVal();
        if (v) overrides.pstackRepoDir = v;
        break;
      }
    }
  }

  return { uiHtmlPath, pathOverrides: overrides };
}

function summarizeSnapshotForModel(snap: HubSnapshot): string {
  const bySource = snap.sources
    .map((s) => `${s.zhLabel}: ${s.enabledCount}/${s.skillCount}`)
    .join(' | ');
  const issues =
    snap.doctor.conflicts.length > 0
      ? `发现 ${snap.doctor.conflicts.length} 条提醒（错误 ${snap.stats.errorCount}，警告 ${snap.stats.warningCount}）。`
      : '无冲突或损坏项。';
  const b = snap.budget;
  return [
    `已打开 AGY Local Skills Hub。`,
    `当前总计 ${snap.stats.totalSkills} 个技能（已启用 ${snap.stats.enabledSkills}），${snap.stats.totalMcpServers} 个 MCP 服务（已启用 ${snap.stats.enabledMcpServers}，缓存 ${snap.stats.totalMcpTools} 个工具），已附中文翻译 ${snap.stats.translatedSkills} 个。`,
    `预算占用：项目规则 ${b.rulesTokens.toLocaleString()} / ${b.rulesLimit.toLocaleString()} tokens (${b.rulesPercent}%)；其他自定义项 ${b.otherTokens.toLocaleString()} / ${b.otherLimit.toLocaleString()} tokens (${b.otherPercent}%，含技能 ${b.categories.skills.tokens} / 子代理 ${b.categories.agents.tokens} / MCP ${b.categories.mcp.tokens})。`,
    `来源分布：${bySource}`,
    `体检状态：${issues}`,
  ].join('\n');
}

function appResult(data: unknown, text?: string) {
  const obj = (data && typeof data === 'object' ? data : { result: data }) as Record<string, unknown>;
  return {
    content: [{ type: 'text' as const, text: text ?? JSON.stringify(obj) }],
    structuredContent: obj,
  };
}

function errorResult(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: msg }],
    structuredContent: { error: msg },
  };
}

async function main() {
  const { uiHtmlPath, pathOverrides } = parseCliFlags(process.argv.slice(2));
  const hub = new HubService(pathOverrides);

  const server = new McpServer(
    { name: 'skills-hub', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {} } }
  );

  // 1. UI HTML Resource (read fresh each time so updates never need stale cache)
  server.registerResource(
    'skills-hub-ui',
    APP_URI,
    {
      title: 'AGY Local Skills Hub',
      description: 'Interactive local Skills & Plugins manager UI for Google Antigravity.',
      mimeType: APP_MIME,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      if (!fs.existsSync(uiHtmlPath)) {
        throw new Error(`找不到 UI 资源文件: ${uiHtmlPath}`);
      }
      const html = fs.readFileSync(uiHtmlPath, 'utf8');
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    }
  );

  // 2. Entrypoint UI tool (Sidebar global + Side pane aux_pane + inline)
  server.registerTool(
    'open_skills_hub',
    {
      title: 'Skills Hub',
      description:
        '打开 AGY 本地 Skills Hub 可视化管理面板：集中开关 AGY、pstack、Codex、.agents 的所有 Skills，管理全局/插件 MCP 服务、切换预设、同步远程仓库并排查冲突。',
      inputSchema: {
        source: z.string().optional().describe('可选：初始筛选的来源 ID，如 pstack、codex、agy-personal'),
        tab: z
          .enum(['skills', 'presets', 'plugins', 'mcp', 'sources'])
          .optional()
          .describe('可选：初始打开的标签页'),
        query: z.string().optional().describe('可选：初始搜索关键词'),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'Skills Hub' },
            { type: 'global', title: 'Skills Hub' },
          ],
        },
      },
    },
    async (args) => {
      try {
        const snapshot = await hub.getSnapshot();
        return {
          content: [{ type: 'text', text: summarizeSnapshotForModel(snapshot) }],
          structuredContent: {
            ...snapshot,
            initialFilter: {
              source: args?.source ?? null,
              tab: args?.tab ?? 'skills',
              query: args?.query ?? '',
            },
          },
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 3. Model-accessible concise management tool (so AGY can also manage or batch-translate in chat)
  server.registerTool(
    'skills_hub_manage',
    {
      title: 'Manage Skills Hub',
      description:
        '通过指令查询或修改 AGY Skills Hub：查看摘要、开关单个/批量 Skill、管理 MCP 服务（列表/开关/增改/删除）、应用预设、同步 Git 来源、保存中文翻译或运行冲突体检。',
      inputSchema: {
        action: z.enum([
          'summary',
          'toggle',
          'batch_toggle',
          'apply_preset',
          'sync_source',
          'save_translations',
          'doctor',
          'mcp_list',
          'mcp_toggle',
          'mcp_save',
          'mcp_remove',
        ]),
        id: z.string().optional().describe('toggle / mcp_toggle / mcp_remove 时传入 skill 或 MCP ID/名称'),
        ids: z.array(z.string()).optional().describe('batch_toggle 时传入 skill ID 列表'),
        enabled: z.boolean().optional().describe('toggle / batch_toggle / mcp_toggle 目标开关状态'),
        presetId: z.string().optional().describe('apply_preset 时传入预设 ID'),
        sourceId: z.string().optional().describe('sync_source 时可选传入来源 ID'),
        translations: z
          .array(
            z.object({
              id: z.string(),
              zhTitle: z.string().optional(),
              zhSummary: z.string().optional(),
              zhScenario: z.string().optional(),
              category: z.string().optional(),
            })
          )
          .optional()
          .describe('save_translations 时传入中文翻译列表'),
        mcp: z
          .object({
            originalName: z.string().optional(),
            name: z.string(),
            transport: z.enum(['stdio', 'http']),
            command: z.string().optional(),
            args: z.array(z.string()).optional(),
            url: z.string().optional(),
            env: z.record(z.string(), z.string()).optional(),
            headers: z.record(z.string(), z.string()).optional(),
            disabled: z.boolean().optional(),
          })
          .optional()
          .describe('mcp_save 时传入全局 MCP 配置'),
      },
    },
    async (args) => {
      try {
        switch (args.action) {
          case 'summary': {
            const snap = await hub.getSnapshot();
            return appResult(
              {
                stats: snap.stats,
                budget: {
                  rulesTokens: snap.budget.rulesTokens,
                  rulesLimit: snap.budget.rulesLimit,
                  otherTokens: snap.budget.otherTokens,
                  otherLimit: snap.budget.otherLimit,
                  categories: {
                    rules: { tokens: snap.budget.categories.rules.tokens, count: snap.budget.categories.rules.count },
                    skills: { tokens: snap.budget.categories.skills.tokens, count: snap.budget.categories.skills.count },
                    agents: { tokens: snap.budget.categories.agents.tokens, count: snap.budget.categories.agents.count },
                    mcp: { tokens: snap.budget.categories.mcp.tokens, count: snap.budget.categories.mcp.count },
                  },
                },
                sources: snap.sources.map((s) => ({
                  id: s.id,
                  label: s.zhLabel,
                  enabled: s.enabledCount,
                  total: s.skillCount,
                })),
                mcpServers: snap.mcpServers.map((m) => ({
                  id: m.id,
                  name: m.namespacedName,
                  scope: m.scope,
                  transport: m.transport,
                  enabled: m.effectiveEnabled,
                  toolCount: m.toolCount,
                  estimatedTokens: m.estimatedTokens,
                })),
                untranslated: snap.skills
                  .filter((s) => !s.isTranslated)
                  .map((s) => ({ id: s.id, name: s.name, description: s.description })),
              },
              summarizeSnapshotForModel(snap)
            );
          }
          case 'toggle': {
            if (!args.id || typeof args.enabled !== 'boolean') {
              throw new Error('toggle 操作需要提供 id 和 enabled');
            }
            const snap = await hub.toggleSkill(args.id, args.enabled);
            return appResult(
              { ok: true, id: args.id, enabled: args.enabled, stats: snap.stats },
              `已${args.enabled ? '开启' : '关闭'} ${args.id}，当前启用 ${snap.stats.enabledSkills} 个技能（下一轮对话自动生效）。`
            );
          }
          case 'batch_toggle': {
            if (!args.ids?.length || typeof args.enabled !== 'boolean') {
              throw new Error('batch_toggle 操作需要提供 ids 和 enabled');
            }
            const snap = await hub.batchToggle(args.ids, args.enabled);
            return appResult(
              { ok: true, count: args.ids.length, enabled: args.enabled, stats: snap.stats },
              `已批量${args.enabled ? '开启' : '关闭'} ${args.ids.length} 个技能，当前启用 ${snap.stats.enabledSkills} 个。`
            );
          }
          case 'apply_preset': {
            if (!args.presetId) throw new Error('apply_preset 操作需要提供 presetId');
            const snap = await hub.applyPreset(args.presetId);
            return appResult(
              { ok: true, presetId: args.presetId, stats: snap.stats },
              `已应用预设 ${args.presetId}，当前启用 ${snap.stats.enabledSkills} 个技能（约 ${snap.stats.totalEstimatedTokens} tokens）。`
            );
          }
          case 'sync_source': {
            const { snapshot, logs } = await hub.syncSource(args.sourceId);
            return appResult(
              { ok: true, logs, stats: snapshot.stats },
              `同步完成：\n${logs.join('\n')}`
            );
          }
          case 'save_translations': {
            if (!args.translations?.length) {
              throw new Error('save_translations 操作需要提供 translations 数组');
            }
            const snap = await hub.batchSaveTranslations(args.translations);
            return appResult(
              { ok: true, saved: args.translations.length, stats: snap.stats },
              `已保存 ${args.translations.length} 条中文翻译。`
            );
          }
          case 'doctor': {
            const snap = await hub.getSnapshot();
            return appResult(
              { doctor: snap.doctor, stats: snap.stats },
              `${snap.doctor.codexExplanation}\n冲突/提醒数：${snap.doctor.conflicts.length}`
            );
          }
          case 'mcp_list': {
            const snap = await hub.getSnapshot();
            const summaryLines = snap.mcpServers.map(
              (m) =>
                `${m.effectiveEnabled ? '[ON ]' : '[OFF]'} ${m.namespacedName} (${m.scope}, ${m.transport}, ${m.toolCount} tools, ~${m.estimatedTokens} tokens)`
            );
            return appResult(
              {
                stats: {
                  totalMcpServers: snap.stats.totalMcpServers,
                  enabledMcpServers: snap.stats.enabledMcpServers,
                  totalMcpTools: snap.stats.totalMcpTools,
                },
                mcpServers: snap.mcpServers,
              },
              `共 ${snap.stats.totalMcpServers} 个 MCP 服务（已启用 ${snap.stats.enabledMcpServers}）：\n${summaryLines.join('\n')}`
            );
          }
          case 'mcp_toggle': {
            if (!args.id || typeof args.enabled !== 'boolean') {
              throw new Error('mcp_toggle 操作需要提供 id 和 enabled');
            }
            const snap = await hub.toggleMcp(args.id, args.enabled);
            return appResult(
              { ok: true, id: args.id, enabled: args.enabled, stats: snap.stats },
              `已${args.enabled ? '启用' : '停用'} MCP 服务 ${args.id}，当前启用 ${snap.stats.enabledMcpServers}/${snap.stats.totalMcpServers} 个 MCP 服务。`
            );
          }
          case 'mcp_save': {
            if (!args.mcp) {
              throw new Error('mcp_save 操作需要提供 mcp 配置对象');
            }
            const snap = await hub.saveMcp(args.mcp);
            return appResult(
              { ok: true, name: args.mcp.name, stats: snap.stats },
              `已保存全局 MCP 服务 ${args.mcp.name}，当前共 ${snap.stats.totalMcpServers} 个 MCP 服务。`
            );
          }
          case 'mcp_remove': {
            if (!args.id) {
              throw new Error('mcp_remove 操作需要提供 id（MCP 服务名称或 ID）');
            }
            const snap = await hub.removeMcp(args.id);
            return appResult(
              { ok: true, id: args.id, stats: snap.stats },
              `已删除全局 MCP 服务 ${args.id}，当前共 ${snap.stats.totalMcpServers} 个 MCP 服务。`
            );
          }
        }
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  // 4. App-only tools (hidden from model, callable directly from UI iframe)
  const APP_ONLY = { ui: { visibility: ['app'] } };

  server.registerTool(
    'hub_get_state',
    {
      title: 'Get Hub State',
      description: 'App-only: fetch full Hub snapshot.',
      inputSchema: {},
      _meta: APP_ONLY,
    },
    async () => {
      try {
        return appResult(await hub.getSnapshot());
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_toggle_skill',
    {
      title: 'Toggle Skill',
      description: 'App-only: enable or disable one skill.',
      inputSchema: {
        id: z.string(),
        enabled: z.boolean(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.toggleSkill(args.id, args.enabled));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_batch_toggle',
    {
      title: 'Batch Toggle Skills',
      description: 'App-only: batch enable or disable skills.',
      inputSchema: {
        ids: z.array(z.string()),
        enabled: z.boolean(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.batchToggle(args.ids, args.enabled));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_get_skill_detail',
    {
      title: 'Get Skill Detail',
      description: 'App-only: read full SKILL.md and directory tree.',
      inputSchema: {
        id: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.getSkillDetail(args.id));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_save_translation',
    {
      title: 'Save Skill Translation',
      description: 'App-only: save custom Chinese translation and note for a skill.',
      inputSchema: {
        id: z.string(),
        zhTitle: z.string().optional(),
        zhSummary: z.string().optional(),
        zhScenario: z.string().optional(),
        category: z.string().optional(),
        note: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(
          await hub.saveTranslation(args.id, {
            zhTitle: args.zhTitle,
            zhSummary: args.zhSummary,
            zhScenario: args.zhScenario,
            category: args.category,
            note: args.note,
          })
        );
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_apply_preset',
    {
      title: 'Apply Preset',
      description: 'App-only: apply a preset profile.',
      inputSchema: {
        presetId: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.applyPreset(args.presetId));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_save_preset',
    {
      title: 'Save Preset',
      description: 'App-only: save current enabled skills as a custom preset.',
      inputSchema: {
        name: z.string(),
        description: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.saveCurrentAsPreset(args.name, args.description ?? ''));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_delete_preset',
    {
      title: 'Delete Preset',
      description: 'App-only: delete a custom preset.',
      inputSchema: {
        presetId: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.deletePreset(args.presetId));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_manage_source',
    {
      title: 'Manage Sources',
      description: 'App-only: add local/git source, remove custom source, or pull git updates.',
      inputSchema: {
        action: z.enum(['add_local', 'add_git', 'remove', 'sync']),
        sourceId: z.string().optional(),
        label: z.string().optional(),
        pathOrUrl: z.string().optional(),
        subdir: z.string().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        switch (args.action) {
          case 'add_local':
            if (!args.pathOrUrl) throw new Error('请填写本地目录路径');
            return appResult(await hub.addLocalSource(args.label ?? '', args.pathOrUrl));
          case 'add_git':
            if (!args.pathOrUrl) throw new Error('请填写 GitHub 仓库地址或 owner/repo');
            return appResult(
              await hub.addGitSource(args.pathOrUrl, args.label, args.subdir ?? 'skills')
            );
          case 'remove':
            if (!args.sourceId) throw new Error('缺少 sourceId');
            return appResult(await hub.removeSource(args.sourceId));
          case 'sync': {
            const res = await hub.syncSource(args.sourceId);
            return appResult({ ...res.snapshot, syncLogs: res.logs });
          }
        }
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_toggle_plugin',
    {
      title: 'Toggle Plugin',
      description: 'App-only: enable or disable an AGY plugin via agy CLI.',
      inputSchema: {
        dir: z.string(),
        enabled: z.boolean(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.togglePlugin(args.dir, args.enabled));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_get_mcp_detail',
    {
      title: 'Get MCP Server Detail',
      description: 'App-only: inspect cached tool schemas, instructions, and masked config of an MCP server.',
      inputSchema: {
        id: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.getMcpDetail(args.id));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_toggle_mcp',
    {
      title: 'Toggle MCP Server',
      description: 'App-only: enable or disable a global MCP server (or parent plugin for plugin MCP).',
      inputSchema: {
        id: z.string(),
        enabled: z.boolean(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.toggleMcp(args.id, args.enabled));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_save_mcp',
    {
      title: 'Save Global MCP Server',
      description: 'App-only: create or update a global MCP server in ~/.gemini/config/mcp_config.json.',
      inputSchema: {
        originalName: z.string().optional(),
        name: z.string(),
        transport: z.enum(['stdio', 'http']),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        url: z.string().optional(),
        env: z.record(z.string(), z.string()).optional(),
        headers: z.record(z.string(), z.string()).optional(),
        envEntries: z
          .array(
            z.object({
              key: z.string(),
              value: z.string(),
              preserve: z.boolean().optional(),
            })
          )
          .optional(),
        headerEntries: z
          .array(
            z.object({
              key: z.string(),
              value: z.string(),
              preserve: z.boolean().optional(),
            })
          )
          .optional(),
        disabled: z.boolean().optional(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.saveMcp(args));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_remove_mcp',
    {
      title: 'Remove Global MCP Server',
      description: 'App-only: delete a global MCP server from ~/.gemini/config/mcp_config.json.',
      inputSchema: {
        id: z.string(),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.removeMcp(args.id));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    'hub_set_prefs',
    {
      title: 'Set Preferences',
      description: 'App-only: update UI display preferences.',
      inputSchema: {
        langMode: z.enum(['bilingual', 'zh', 'en']),
      },
      _meta: APP_ONLY,
    },
    async (args) => {
      try {
        return appResult(await hub.setLangMode(args.langMode));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[skills-hub] fatal error:', err);
  process.exit(1);
});
