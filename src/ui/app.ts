import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import type {
  BudgetCategoryKey,
  HubSnapshot,
  LangMode,
  McpScope,
  McpServerDetail,
  McpServerItem,
  McpTransport,
  SkillDetail,
  SkillItem,
} from '../shared/types.js';

type TabKey = 'skills' | 'presets' | 'plugins' | 'mcp' | 'sources';
type McpScopeFilter = 'all' | McpScope;
type McpStatusFilter = 'all' | 'enabled' | 'disabled';

interface McpFormRow {
  key: string;
  value: string;
  preserve?: boolean;
  maskedHint?: string;
}

interface McpFormState {
  mode: 'create' | 'edit';
  originalName?: string;
  name: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  url: string;
  disabled: boolean;
  envRows: McpFormRow[];
  headerRows: McpFormRow[];
}
type QuickFilter =
  | 'all'
  | 'enabled'
  | 'disabled'
  | 'opus'
  | 'workflow'
  | 'manual'
  | 'issues'
  | 'untranslated';

interface UiState {
  snapshot: HubSnapshot | null;
  tab: TabKey;
  sourceFilter: string;
  quickFilter: QuickFilter;
  categoryFilter: string;
  query: string;
  mcpScopeFilter: McpScopeFilter;
  mcpStatusFilter: McpStatusFilter;
  mcpQuery: string;
  busy: boolean;
  pendingSkills: Set<string>;
  pendingPlugins: Set<string>;
  pendingMcp: Set<string>;
  detail: SkillDetail | null;
  detailLoading: boolean;
  mcpDetail: McpServerDetail | null;
  mcpDetailLoading: boolean;
  mcpForm: McpFormState | null;
  confirmDeleteMcp: string | null;
  toast: { text: string; isError: boolean } | null;
  canSendMessage: boolean;
  syncResultMsg: string | null;
  budgetCollapsed: boolean;
  expandedBudget: Record<BudgetCategoryKey, boolean>;
}

const uiState: UiState = {
  snapshot: null,
  tab: 'skills',
  sourceFilter: 'all',
  quickFilter: 'all',
  categoryFilter: 'all',
  query: '',
  mcpScopeFilter: 'all',
  mcpStatusFilter: 'all',
  mcpQuery: '',
  busy: false,
  pendingSkills: new Set<string>(),
  pendingPlugins: new Set<string>(),
  pendingMcp: new Set<string>(),
  detail: null,
  detailLoading: false,
  mcpDetail: null,
  mcpDetailLoading: false,
  mcpForm: null,
  confirmDeleteMcp: null,
  toast: null,
  canSendMessage: false,
  syncResultMsg: null,
  budgetCollapsed: false,
  expandedBudget: {
    rules: false,
    skills: false,
    agents: false,
    mcp: false,
  },
};

let toastTimer: number | undefined;

const app = new App({ name: 'AGY Skills Hub', version: '1.0.0' }, {});

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(text: string, isError = false) {
  uiState.toast = { text, isError };
  render();
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    uiState.toast = null;
    render();
  }, 4200);
}

function applyThemeFromContext() {
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function ingestSnapshotPayload(raw: unknown) {
  if (!raw || typeof raw !== 'object') return;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.skills) && Array.isArray(obj.sources)) {
    uiState.snapshot = obj as unknown as HubSnapshot;
    const init = obj.initialFilter as
      | { source?: string | null; tab?: TabKey; query?: string }
      | undefined;
    if (init) {
      if (init.tab) uiState.tab = init.tab;
      if (init.source) uiState.sourceFilter = init.source;
      if (init.query) {
        if (init.tab === 'mcp') uiState.mcpQuery = init.query;
        else uiState.query = init.query;
      }
    }
    if (typeof obj.syncLogs !== 'undefined' && Array.isArray(obj.syncLogs)) {
      uiState.syncResultMsg = obj.syncLogs.join(' | ');
    }
    render();
  }
}

async function callServer(
  name: string,
  args: Record<string, unknown> = {},
  options: { lockGlobal?: boolean } = {}
): Promise<Record<string, unknown> | null> {
  const lockGlobal = options.lockGlobal !== false;
  if (lockGlobal) {
    uiState.busy = true;
    render();
  }
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const msg =
        (res.structuredContent as { error?: string } | undefined)?.error ||
        (res.content as Array<{ text?: string }> | undefined)?.map((c) => c.text ?? '').join(' ') ||
        '操作失败';
      showToast(msg, true);
      return null;
    }
    if (res.structuredContent) {
      ingestSnapshotPayload(res.structuredContent);
      return res.structuredContent as Record<string, unknown>;
    }
    return null;
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err), true);
    return null;
  } finally {
    if (lockGlobal) {
      uiState.busy = false;
    }
    render();
  }
}

async function toggleSkillOptimistic(id: string, enabled: boolean) {
  const snap = uiState.snapshot;
  const target = snap?.skills.find((s) => s.id === id);
  const prevEnabled = target?.enabled;

  if (target) {
    target.enabled = enabled;
  }
  uiState.pendingSkills.add(id);
  render();

  const res = await callServer('hub_toggle_skill', { id, enabled }, { lockGlobal: false });
  uiState.pendingSkills.delete(id);
  if (!res && target && typeof prevEnabled === 'boolean') {
    target.enabled = prevEnabled;
  }
  render();
}

async function togglePluginOptimistic(dir: string, enabled: boolean) {
  const snap = uiState.snapshot;
  const target = snap?.plugins.find((p) => p.dir === dir);
  const prevDisabled = target?.disabled;

  if (target) {
    target.disabled = !enabled;
  }
  uiState.pendingPlugins.add(dir);
  render();

  const res = await callServer('hub_toggle_plugin', { dir, enabled }, { lockGlobal: false });
  uiState.pendingPlugins.delete(dir);
  if (!res && target && typeof prevDisabled === 'boolean') {
    target.disabled = prevDisabled;
  }
  render();
}

async function toggleMcpOptimistic(id: string, enabled: boolean) {
  const snap = uiState.snapshot;
  const target = snap?.mcpServers.find((m) => m.id === id);
  const prevEffective = target?.effectiveEnabled;
  const prevDisabled = target?.disabled;

  if (target) {
    target.effectiveEnabled = enabled;
    if (target.scope === 'global') {
      target.disabled = !enabled;
    }
  }
  uiState.pendingMcp.add(id);
  render();

  const res = await callServer('hub_toggle_mcp', { id, enabled }, { lockGlobal: false });
  uiState.pendingMcp.delete(id);
  if (!res && target && typeof prevEffective === 'boolean' && typeof prevDisabled === 'boolean') {
    target.effectiveEnabled = prevEffective;
    target.disabled = prevDisabled;
  }
  render();
}

function getFilteredMcpServers(snap: HubSnapshot): McpServerItem[] {
  const q = uiState.mcpQuery.trim().toLowerCase();
  return (snap.mcpServers ?? []).filter((m) => {
    if (uiState.mcpScopeFilter !== 'all' && m.scope !== uiState.mcpScopeFilter) return false;
    if (uiState.mcpStatusFilter === 'enabled' && !m.effectiveEnabled) return false;
    if (uiState.mcpStatusFilter === 'disabled' && m.effectiveEnabled) return false;
    if (!q) return true;
    const hay = [
      m.name,
      m.namespacedName,
      m.sourceLabel,
      m.transport,
      m.command ?? '',
      ...(m.args ?? []),
      m.url ?? '',
      ...m.toolNames,
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

async function openMcpDetail(id: string) {
  uiState.mcpForm = null;
  uiState.detail = null;
  uiState.mcpDetailLoading = true;
  render();
  const res = await callServer('hub_get_mcp_detail', { id }, { lockGlobal: false });
  uiState.mcpDetailLoading = false;
  if (res && typeof res.name === 'string') {
    uiState.mcpDetail = res as unknown as McpServerDetail;
  }
  render();
}

async function openMcpEditForm(id: string) {
  uiState.detail = null;
  uiState.mcpDetail = null;
  uiState.mcpDetailLoading = true;
  render();
  const res = await callServer('hub_get_mcp_detail', { id }, { lockGlobal: false });
  uiState.mcpDetailLoading = false;
  if (!res || typeof res.name !== 'string') {
    render();
    return;
  }
  const d = res as unknown as McpServerDetail;
  uiState.mcpForm = {
    mode: 'edit',
    originalName: d.name,
    name: d.name,
    transport: d.transport,
    command: d.command ?? '',
    argsText: (d.args ?? []).join('\n'),
    url: d.url ?? '',
    disabled: d.disabled,
    envRows: Object.entries(d.maskedEnv ?? {}).map(([key, maskedHint]) => ({
      key,
      value: '',
      preserve: true,
      maskedHint,
    })),
    headerRows: Object.entries(d.maskedHeaders ?? {}).map(([key, maskedHint]) => ({
      key,
      value: '',
      preserve: true,
      maskedHint,
    })),
  };
  render();
}

function openMcpCreateForm() {
  uiState.detail = null;
  uiState.mcpDetail = null;
  uiState.mcpForm = {
    mode: 'create',
    name: '',
    transport: 'stdio',
    command: '',
    argsText: '',
    url: '',
    disabled: false,
    envRows: [],
    headerRows: [],
  };
  render();
}

function syncMcpFormFromDom() {
  const f = uiState.mcpForm;
  if (!f) return;
  const nameEl = document.getElementById('mcp-form-name') as HTMLInputElement | null;
  const cmdEl = document.getElementById('mcp-form-command') as HTMLInputElement | null;
  const argsEl = document.getElementById('mcp-form-args') as HTMLTextAreaElement | null;
  const urlEl = document.getElementById('mcp-form-url') as HTMLInputElement | null;
  const enabledEl = document.getElementById('mcp-form-enabled') as HTMLInputElement | null;

  if (nameEl) f.name = nameEl.value;
  if (cmdEl) f.command = cmdEl.value;
  if (argsEl) f.argsText = argsEl.value;
  if (urlEl) f.url = urlEl.value;
  if (enabledEl) f.disabled = !enabledEl.checked;

  document.querySelectorAll<HTMLInputElement>('[data-mcp-env-key]').forEach((el) => {
    const idx = Number(el.dataset.mcpEnvKey);
    if (f.envRows[idx]) f.envRows[idx].key = el.value;
  });
  document.querySelectorAll<HTMLInputElement>('[data-mcp-env-val]').forEach((el) => {
    const idx = Number(el.dataset.mcpEnvVal);
    if (f.envRows[idx]) {
      f.envRows[idx].value = el.value;
      if (el.value !== '') f.envRows[idx].preserve = false;
    }
  });
  document.querySelectorAll<HTMLInputElement>('[data-mcp-hdr-key]').forEach((el) => {
    const idx = Number(el.dataset.mcpHdrKey);
    if (f.headerRows[idx]) f.headerRows[idx].key = el.value;
  });
  document.querySelectorAll<HTMLInputElement>('[data-mcp-hdr-val]').forEach((el) => {
    const idx = Number(el.dataset.mcpHdrVal);
    if (f.headerRows[idx]) {
      f.headerRows[idx].value = el.value;
      if (el.value !== '') f.headerRows[idx].preserve = false;
    }
  });
}

function getFilteredSkills(snap: HubSnapshot): SkillItem[] {
  const q = uiState.query.trim().toLowerCase();
  return snap.skills.filter((s) => {
    if (uiState.sourceFilter !== 'all' && s.sourceId !== uiState.sourceFilter) return false;
    if (uiState.categoryFilter !== 'all' && s.category !== uiState.categoryFilter) return false;

    switch (uiState.quickFilter) {
      case 'enabled':
        if (!s.enabled) return false;
        break;
      case 'disabled':
        if (s.enabled) return false;
        break;
      case 'opus':
        if (!s.tags.includes('Opus推荐')) return false;
        break;
      case 'workflow':
        if (!s.tags.includes('主工作流')) return false;
        break;
      case 'manual':
        if (!s.manualOnly) return false;
        break;
      case 'issues':
        if (
          !s.brokenSymlink &&
          !s.missingSkillMd &&
          !s.builtinCollision &&
          s.duplicateSources.length === 0 &&
          s.missingDependencies.length === 0
        ) {
          return false;
        }
        break;
      case 'untranslated':
        if (s.isTranslated) return false;
        break;
    }

    if (!q) return true;
    const hay = [
      s.dirName,
      s.name,
      s.zhTitle,
      s.zhSummary,
      s.zhScenario,
      s.description,
      s.category,
      ...s.tags,
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

function renderSkillTitle(s: SkillItem, mode: LangMode): { primary: string; secondary: string } {
  if (mode === 'en') {
    return {
      primary: s.name,
      secondary: s.description || '(No description)',
    };
  }
  if (mode === 'zh') {
    return {
      primary: s.zhTitle || s.name,
      secondary: s.zhSummary || s.description || '（暂无中文摘要，可点击卡片补充）',
    };
  }
  // bilingual
  return {
    primary: s.zhTitle ? `${s.zhTitle}` : s.name,
    secondary: s.zhSummary || s.description || '（暂无说明）',
  };
}

function renderBudgetCard(snap: HubSnapshot): string {
  const b = snap.budget;
  if (!b) return '';

  const rulesBarWidth = Math.min(100, Math.max(0, b.rulesPercent));
  const rulesFillClass = b.rulesPercent > 100 ? 'over' : b.rulesPercent >= 85 ? 'warn' : '';

  const skillsPct = Math.min(100, Math.max(0, b.categories.skills.percent));
  const agentsPct = Math.min(100 - skillsPct, Math.max(0, b.categories.agents.percent));
  const mcpPct = Math.min(100 - skillsPct - agentsPct, Math.max(0, b.categories.mcp.percent));

  const rowOrder: BudgetCategoryKey[] = ['rules', 'skills', 'agents', 'mcp'];
  const rowsHtml = rowOrder
    .map((key) => {
      const cat = b.categories[key];
      const expanded = uiState.expandedBudget[key];
      const itemsHtml = expanded
        ? `
          <div class="budget-detail-list">
            ${
              cat.items.length === 0
                ? `<div class="muted" style="font-size:11.5px;padding:4px 0;">暂无启用项</div>`
                : cat.items
                    .map(
                      (item) => `
                  <div class="budget-detail-item">
                    <div class="budget-detail-name">
                      ${
                        item.toggleSkillId
                          ? `<span class="budget-detail-link" data-detail-id="${esc(item.toggleSkillId)}">${esc(item.name)}</span>`
                          : key === 'mcp'
                            ? `<span class="budget-detail-link" data-budget-mcp-name="${esc(item.name)}">${esc(item.name)}</span>`
                            : `<span>${esc(item.name)}</span>`
                      }
                      <span class="badge">${esc(item.sourceLabel)}</span>
                      ${item.note ? `<span class="muted">${esc(item.note)}</span>` : ''}
                    </div>
                    <div class="budget-detail-right">
                      <span>${item.tokens.toLocaleString()} tokens (${item.percent}%)</span>
                      ${
                        item.toggleSkillId
                          ? `<button class="btn btn-sm" data-budget-disable-skill="${esc(item.toggleSkillId)}" ${uiState.busy || uiState.pendingSkills.has(item.toggleSkillId) ? 'disabled' : ''}>关闭</button>`
                          : item.toggleMcpId
                            ? `<button class="btn btn-sm" data-budget-disable-mcp="${esc(item.toggleMcpId)}" ${uiState.busy || uiState.pendingMcp.has(item.toggleMcpId) ? 'disabled' : ''}>${uiState.pendingMcp.has(item.toggleMcpId) ? '停用中...' : '停用 MCP'}</button>`
                            : item.togglePluginDir
                              ? `<button class="btn btn-sm" data-budget-disable-plugin="${esc(item.togglePluginDir)}" ${uiState.busy || uiState.pendingPlugins.has(item.togglePluginDir) ? 'disabled' : ''}>${uiState.pendingPlugins.has(item.togglePluginDir) ? '停用中...' : '停用插件'}</button>`
                              : ''
                      }
                    </div>
                  </div>
                `
                    )
                    .join('')
            }
            ${
              key === 'skills' && b.manualOnlySkillsCount > 0
                ? `<div class="muted" style="font-size:11px;padding-top:3px;">另有 ${b.manualOnlySkillsCount} 个已启用的 /命令 专用技能（disable-model-invocation: true）仅在手动调用时加载，平时占用 0 tokens。</div>`
                : ''
            }
          </div>
        `
        : '';

      return `
        <div class="budget-row-wrap">
          <div class="budget-row">
            <div class="budget-row-left">
              <span class="budget-dot ${key}"></span>
              <span class="budget-row-title">${esc(cat.label)}</span>
              <span class="budget-row-meta">(${cat.tokens.toLocaleString()} tokens) ${cat.percent}%</span>
            </div>
            <button class="budget-expand-btn" data-budget-expand="${key}">
              ${expanded ? `收起明细 (${cat.count} 项)` : `展开明细 (${cat.count} 项)`}
            </button>
          </div>
          ${itemsHtml}
        </div>
      `;
    })
    .join('');

  return `
    <div class="budget-section">
      <div class="budget-heading-row">
        <span class="budget-heading-title">技能与自定义</span>
        <button class="btn btn-sm" id="btn-toggle-budget-card">${uiState.budgetCollapsed ? '展开预算面板' : '收起预算面板'}</button>
      </div>
      ${
        uiState.budgetCollapsed
          ? ''
          : `
        <div class="budget-card">
          <div class="budget-subtitle">
            下方明细展示了规则、技能及 MCP 等自定义项的 Token 占用情况。若超出预算上限，体积较大的规则将自动降级为路径指针，过大的自定义项将被自动排除。
          </div>

          <div class="budget-bar-group">
            <div class="budget-bar-header">
              <span class="budget-bar-label">项目规则</span>
              <span class="budget-bar-metric ${b.rulesOverBudget ? 'over' : ''}">${b.rulesTokens.toLocaleString()} / ${b.rulesLimit.toLocaleString()} tokens (${b.rulesPercent}%)</span>
            </div>
            <div class="budget-bar-track">
              <div class="budget-seg rules ${rulesFillClass}" style="width:${rulesBarWidth}%"></div>
            </div>
          </div>

          <div class="budget-bar-group">
            <div class="budget-bar-header">
              <span class="budget-bar-label">其他自定义项</span>
              <span class="budget-bar-metric ${b.otherOverBudget ? 'over' : ''}">${b.otherTokens.toLocaleString()} / ${b.otherLimit.toLocaleString()} tokens (${b.otherPercent}%)</span>
            </div>
            <div class="budget-bar-track">
              <div class="budget-seg skills" style="width:${skillsPct}%"></div>
              <div class="budget-seg agents" style="width:${agentsPct}%"></div>
              <div class="budget-seg mcp" style="width:${mcpPct}%"></div>
            </div>
          </div>

          <div class="budget-rows">
            ${rowsHtml}
          </div>
        </div>
      `
      }
    </div>
  `;
}

function renderHeader(snap: HubSnapshot): string {
  const mode = snap.langMode;
  return `
    <div class="topbar">
      <div class="brand">
        <div class="brand-title">
          <span>AGY Local Skills Hub</span>
          <span class="badge opus">热生效 · 下一轮自动加载</span>
        </div>
        <div class="brand-sub">统一开关 ~/.gemini/config/skills、pstack（土豆姐 59 技能）、~/.codex/skills 与 ~/.agents/skills</div>
      </div>
      <div class="topbar-actions">
        <div class="segmented" title="语言显示模式">
          <button data-lang="bilingual" class="${mode === 'bilingual' ? 'active' : ''}">中英双语</button>
          <button data-lang="zh" class="${mode === 'zh' ? 'active' : ''}">纯中文</button>
          <button data-lang="en" class="${mode === 'en' ? 'active' : ''}">English</button>
        </div>
        <button class="btn" id="btn-sync-pstack" ${uiState.busy ? 'disabled' : ''}>↻ 同步 pstack</button>
        <button class="btn" id="btn-refresh" ${uiState.busy ? 'disabled' : ''}>刷新</button>
      </div>
    </div>

    <div class="stats-row">
      <span class="stat-pill">已启用 Skills <strong>${snap.stats.enabledSkills}</strong> / ${snap.stats.totalSkills}</span>
      <span class="stat-pill">MCP 服务 <strong>${snap.stats.enabledMcpServers ?? 0}</strong> / ${snap.stats.totalMcpServers ?? 0}（${snap.stats.totalMcpTools ?? 0} 工具）</span>
      <span class="stat-pill">中文翻译 <strong>${snap.stats.translatedSkills}</strong> / ${snap.stats.totalSkills}</span>
      ${snap.stats.errorCount > 0 ? `<span class="stat-pill danger">损坏 <strong>${snap.stats.errorCount}</strong></span>` : ''}
      ${snap.stats.warningCount > 0 ? `<span class="stat-pill warn">提醒 <strong>${snap.stats.warningCount}</strong></span>` : ''}
      ${uiState.syncResultMsg ? `<span class="stat-pill">${esc(uiState.syncResultMsg)}</span>` : ''}
    </div>

    ${renderBudgetCard(snap)}

    <div class="tabs">
      <button class="tab-btn ${uiState.tab === 'skills' ? 'active' : ''}" data-tab="skills">全部 Skills (${snap.stats.totalSkills})</button>
      <button class="tab-btn ${uiState.tab === 'presets' ? 'active' : ''}" data-tab="presets">场景预设 (${snap.presets.length})</button>
      <button class="tab-btn ${uiState.tab === 'plugins' ? 'active' : ''}" data-tab="plugins">插件管理 (${snap.plugins.length})</button>
      <button class="tab-btn ${uiState.tab === 'mcp' ? 'active' : ''}" data-tab="mcp">MCP 管理 (${snap.mcpServers?.length ?? 0})</button>
      <button class="tab-btn ${uiState.tab === 'sources' ? 'active' : ''}" data-tab="sources">来源与体检 (${snap.doctor.conflicts.length})</button>
    </div>
  `;
}

function renderSkillsTab(snap: HubSnapshot): string {
  const filtered = getFilteredSkills(snap);
  const categories = Array.from(new Set(snap.skills.map((s) => s.category))).sort();
  const toggleableIds = filtered
    .filter((s) => s.sourceId !== 'agy-cli-shared' && !s.brokenSymlink)
    .map((s) => s.id);

  const sourceChips = [
    `<button class="chip ${uiState.sourceFilter === 'all' ? 'active' : ''}" data-source="all">全部来源 (${snap.stats.totalSkills})</button>`,
    ...snap.sources.map(
      (src) =>
        `<button class="chip ${uiState.sourceFilter === src.id ? 'active' : ''}" data-source="${esc(src.id)}">${esc(src.zhLabel)} (${src.enabledCount}/${src.skillCount})</button>`
    ),
  ].join('');

  const quickChips: Array<[QuickFilter, string]> = [
    ['all', '全部'],
    ['enabled', '已开启'],
    ['disabled', '未开启'],
    ['opus', 'Opus 推荐'],
    ['workflow', 'pstack 主工作流'],
    ['manual', '仅 /命令触发'],
    ['issues', '冲突/异常'],
    ['untranslated', `未翻译 (${snap.stats.untranslatedSkills})`],
  ];

  const cards = filtered
    .map((s) => {
      const { primary, secondary } = renderSkillTitle(s, snap.langMode);
      const hasIssue =
        s.brokenSymlink ||
        s.missingSkillMd ||
        Boolean(s.builtinCollision) ||
        s.missingDependencies.length > 0;
      const isCliShared = s.sourceId === 'agy-cli-shared';

      return `
        <div class="skill-card ${s.enabled ? 'enabled' : ''} ${hasIssue ? 'has-issue' : ''}">
          <div class="skill-head">
            <div class="skill-title-wrap" data-detail-id="${esc(s.id)}">
              <div class="skill-zh-title">${esc(primary)}</div>
              <div class="skill-id-line">
                <span>/${esc(s.dirName)}</span>
                <span>·</span>
                <span>${esc(s.sourceLabel)}</span>
              </div>
            </div>
            <label class="switch" title="${isCliShared ? '~/.gemini/skills 受 AGY CLI 固定读取' : '开启/关闭该 Skill'}">
              <input type="checkbox" data-toggle-id="${esc(s.id)}" ${s.enabled ? 'checked' : ''} ${
                uiState.busy || uiState.pendingSkills.has(s.id) || isCliShared ? 'disabled' : ''
              } />
              <span class="slider"></span>
            </label>
          </div>

          <div class="badge-row">
            <span class="badge">${esc(s.category)}</span>
            ${s.tags.includes('Opus推荐') ? '<span class="badge opus">Opus推荐</span>' : ''}
            ${s.manualOnly ? '<span class="badge">仅 /命令</span>' : ''}
            ${s.hasScripts ? '<span class="badge">含脚本</span>' : ''}
            ${s.brokenSymlink ? '<span class="badge danger">软链失效</span>' : ''}
            ${s.builtinCollision ? `<span class="badge warn">${esc(s.builtinCollision)}</span>` : ''}
            ${
              s.duplicateSources.length > 0
                ? `<span class="badge warn">同名副本: ${esc(s.duplicateSources.join(','))}</span>`
                : ''
            }
          </div>

          <div class="skill-desc" data-detail-id="${esc(s.id)}">${esc(secondary)}</div>
          ${
            snap.langMode === 'bilingual' && s.description && s.zhSummary
              ? `<div class="skill-en-sub">${esc(s.description)}</div>`
              : ''
          }
          ${
            s.missingDependencies.length > 0
              ? `<div class="banner warn" style="padding:5px 8px;font-size:11px;display:flex;justify-content:space-between;align-items:center;gap:6px;">
                   <span>缺少联动依赖：${esc(s.missingDependencies.join(', '))}</span>
                   <button class="btn btn-sm" data-enable-deps="${esc(s.sourceId)}" data-deps="${esc(s.missingDependencies.join(','))}">一键补全</button>
                 </div>`
              : ''
          }
          ${s.enabledNote ? `<div class="muted" style="font-size:11px;">${esc(s.enabledNote)}</div>` : ''}

          <div class="skill-foot">
            <span>${s.enabled ? `约 ${s.estimatedTokens} tokens` : '未加载（0 tokens）'}</span>
            <button class="btn btn-sm" data-detail-id="${esc(s.id)}">详情 / 编辑中文</button>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="controls-panel">
      <div class="search-row">
        <div class="search-wrap">
          <input id="search-input" class="input" type="search" placeholder="搜索中文名、英文名、说明、标签（如: statechart / 验收 / wechat）..." value="${esc(uiState.query)}" />
        </div>
        <select id="category-select" class="select" style="width:auto;min-width:130px;">
          <option value="all">全部分类</option>
          ${categories
            .map(
              (c) =>
                `<option value="${esc(c)}" ${uiState.categoryFilter === c ? 'selected' : ''}>${esc(c)}</option>`
            )
            .join('')}
        </select>
        ${
          toggleableIds.length > 0 && toggleableIds.length <= 60
            ? `<button class="btn" id="btn-batch-on" ${uiState.busy ? 'disabled' : ''}>当前列表全开 (${toggleableIds.length})</button>
               <button class="btn" id="btn-batch-off" ${uiState.busy ? 'disabled' : ''}>当前列表全关</button>`
            : ''
        }
        ${
          uiState.canSendMessage && snap.stats.untranslatedSkills > 0
            ? `<button class="btn btn-primary" id="btn-ai-translate" ${uiState.busy ? 'disabled' : ''}>让 AGY 批量翻译未翻译技能 (${snap.stats.untranslatedSkills})</button>`
            : ''
        }
      </div>
      <div class="chip-row">${sourceChips}</div>
      <div class="chip-row">
        ${quickChips
          .map(
            ([key, label]) =>
              `<button class="chip ${uiState.quickFilter === key ? 'active' : ''}" data-quick="${key}">${esc(label)}</button>`
          )
          .join('')}
      </div>
    </div>

    ${
      filtered.length === 0
        ? `<div class="panel-card" style="margin-top:12px;">没有匹配的 Skills，请调整搜索词或筛选条件。</div>`
        : `<div class="skill-list">${cards}</div>`
    }
  `;
}

function renderPresetsTab(snap: HubSnapshot): string {
  const cards = snap.presets
    .map((p) => {
      const extCount = Object.values(p.enableExternal).reduce((sum, arr) => sum + arr.length, 0);
      const exCount = p.excludeAgyPersonal?.length ?? 0;
      return `
        <div class="panel-card" style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div>
              <h3 style="margin:0;">${esc(p.zhName)}</h3>
              <div class="muted" style="font-size:11px;">${esc(p.name)}</div>
            </div>
            <span class="badge ${p.builtin ? 'opus' : ''}">${p.builtin ? '内置' : '自定义'}</span>
          </div>
          <div class="muted" style="font-size:12px;">${esc(p.description)}</div>
          <div class="badge-row">
            <span class="badge">挂载外部: ${extCount} 个</span>
            ${
              p.keepOnlyAgyPersonal
                ? `<span class="badge">AGY 本地保留: ${p.keepOnlyAgyPersonal.length} 个</span>`
                : `<span class="badge">屏蔽本地: ${exCount} 个</span>`
            }
          </div>
          <div style="display:flex;gap:8px;margin-top:auto;">
            <button class="btn btn-primary" data-apply-preset="${esc(p.id)}" ${uiState.busy ? 'disabled' : ''}>应用该预设</button>
            ${
              !p.builtin
                ? `<button class="btn btn-danger" data-del-preset="${esc(p.id)}" ${uiState.busy ? 'disabled' : ''}>删除</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="section-stack">
      <div class="panel-card">
        <h3>将当前已启用的 Skills 保存为新预设</h3>
        <div class="inline-form">
          <input id="preset-name" class="input" placeholder="预设名称（如：日常研发精简版）" />
          <input id="preset-desc" class="input" placeholder="可选备注说明" />
          <button class="btn btn-primary" id="btn-save-preset" ${uiState.busy ? 'disabled' : ''}>保存当前组合</button>
        </div>
      </div>
      <div class="grid-2">${cards}</div>
    </div>
  `;
}

function renderPluginsTab(snap: HubSnapshot): string {
  const cards = snap.plugins
    .map((p) => {
      const isPending = uiState.pendingPlugins.has(p.dir);
      return `
        <div class="panel-card" style="display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div>
              <h3 style="margin:0;">${esc(p.displayName || p.name)}</h3>
              <div class="mono muted" style="font-size:11px;">dir: ${esc(p.dir)} · ${p.isBuiltin ? '内置' : '用户/市场'}</div>
            </div>
            <label class="switch" title="${p.canToggle ? '开启/关闭插件' : '不能在 Hub 内关闭自身'}">
              <input type="checkbox" data-toggle-plugin="${esc(p.dir)}" ${!p.disabled ? 'checked' : ''} ${
                uiState.busy || isPending || !p.canToggle ? 'disabled' : ''
              } />
              <span class="slider"></span>
            </label>
          </div>
          ${p.description ? `<div class="muted" style="font-size:12px;">${esc(p.description)}</div>` : ''}
          <div class="badge-row">
            <span class="badge ${p.disabled ? '' : 'ok'}">${p.disabled ? '已关闭' : '已开启'}</span>
            ${isPending ? '<span class="pending-pill">切换中...</span>' : ''}
            <span class="badge">内含 Skills: ${p.skills.length}</span>
            ${p.mcpServers.length > 0 ? `<span class="badge">MCP: ${esc(p.mcpServers.join(', '))}</span>` : ''}
          </div>
          ${
            p.skills.length > 0
              ? `<div class="muted mono" style="font-size:11px;">${esc(p.skills.join(', '))}</div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  return `
    <div class="section-stack">
      <div class="banner info">插件开关直接调用官方 <code>agy plugin enable / disable</code> 命令，立即热生效且不直接篡改 config.json。</div>
      <div class="grid-2">${cards}</div>
    </div>
  `;
}

function renderSourcesTab(snap: HubSnapshot): string {
  const sourceCards = snap.sources
    .map((src) => {
      return `
        <div class="panel-card" style="display:flex;flex-direction:column;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${esc(src.zhLabel)}</strong>
            <span class="badge ${src.exists ? 'ok' : 'danger'}">${src.exists ? `${src.enabledCount}/${src.skillCount} 启用` : '目录不存在'}</span>
          </div>
          <div class="mono muted" style="font-size:11px;word-break:break-all;">${esc(src.path)}</div>
          ${src.description ? `<div class="muted" style="font-size:12px;">${esc(src.description)}</div>` : ''}
          ${
            src.gitCommit
              ? `<div class="muted mono" style="font-size:11px;">Git: ${esc(src.gitCommit)} (${esc(src.gitDate || '')})</div>`
              : ''
          }
          <div style="display:flex;gap:8px;margin-top:4px;">
            ${
              src.kind === 'git'
                ? `<button class="btn btn-sm" data-sync-source="${esc(src.id)}" ${uiState.busy ? 'disabled' : ''}>↻ 拉取更新</button>`
                : ''
            }
            ${
              !src.builtin
                ? `<button class="btn btn-sm btn-danger" data-remove-source="${esc(src.id)}" ${uiState.busy ? 'disabled' : ''}>移除来源</button>`
                : ''
            }
          </div>
        </div>
      `;
    })
    .join('');

  const conflictItems =
    snap.doctor.conflicts.length === 0
      ? `<div class="banner ok">✅ 未检测到损坏的软链接、内置命令冲突或缺失依赖。</div>`
      : snap.doctor.conflicts
          .map((c) => {
            const cls = c.severity === 'error' ? 'danger' : c.severity === 'warning' ? 'warn' : 'info';
            return `<div class="banner ${cls}"><strong>${esc(c.title)}</strong><br />${esc(c.detail)}</div>`;
          })
          .join('');

  return `
    <div class="section-stack">
      <div class="banner info">
        <strong>为什么之前在 AGY 中看到了 Codex 的技能？</strong><br />
        ${esc(snap.doctor.codexExplanation)}
      </div>
      <div class="banner ok">
        <strong>无损热生效说明：</strong>${esc(snap.doctor.hotReloadNote)}
      </div>

      <div class="panel-card">
        <h3>接入新的技能目录或 GitHub 仓库</h3>
        <div class="form-grid">
          <div class="inline-form">
            <input id="src-local-label" class="input" placeholder="本地来源别名（如：团队规范库）" style="max-width:200px;" />
            <input id="src-local-path" class="input" placeholder="本地目录绝对路径（如：~/Projects/my-skills）" />
            <button class="btn btn-primary" id="btn-add-local" ${uiState.busy ? 'disabled' : ''}>添加本地目录</button>
          </div>
          <div class="inline-form">
            <input id="src-git-label" class="input" placeholder="仓库别名（可选）" style="max-width:160px;" />
            <input id="src-git-url" class="input" placeholder="GitHub 仓库（如：owner/repo 或 https://...）" />
            <input id="src-git-subdir" class="input" value="skills" placeholder="子目录（默认 skills）" style="max-width:140px;" />
            <button class="btn btn-primary" id="btn-add-git" ${uiState.busy ? 'disabled' : ''}>克隆并接入</button>
          </div>
        </div>
      </div>

      <h3 style="margin:4px 0 0;">已接入来源 (${snap.sources.length})</h3>
      <div class="grid-2">${sourceCards}</div>

      <h3 style="margin:4px 0 0;">体检诊断 (${snap.doctor.conflicts.length})</h3>
      ${conflictItems}
    </div>
  `;
}

function renderMcpTab(snap: HubSnapshot): string {
  const all = snap.mcpServers ?? [];
  const filtered = getFilteredMcpServers(snap);
  const globalCount = all.filter((m) => m.scope === 'global').length;
  const pluginCount = all.filter((m) => m.scope === 'plugin').length;
  const enabledCount = all.filter((m) => m.effectiveEnabled).length;
  const disabledCount = all.length - enabledCount;

  const cards = filtered
    .map((m) => {
      const isPending = uiState.pendingMcp.has(m.id);
      const endpoint =
        m.transport === 'http'
          ? m.url || '(未填写 URL)'
          : [m.command || '', ...(m.args ?? [])].filter(Boolean).join(' ') || '(未填写命令)';
      const statusBadge = m.effectiveEnabled
        ? '<span class="badge ok">已启用</span>'
        : m.scope === 'plugin' && m.pluginDisabled
          ? '<span class="badge">所属插件已停用</span>'
          : '<span class="badge">已停用</span>';
      const previewTools = m.toolNames.slice(0, 6);
      const extraTools = m.toolNames.length - previewTools.length;
      const isConfirmingDel = uiState.confirmDeleteMcp === m.id;

      return `
        <div class="skill-card ${m.effectiveEnabled ? 'enabled' : ''}">
          <div class="skill-head">
            <div class="skill-title-wrap" data-mcp-detail="${esc(m.id)}">
              <div class="skill-zh-title">${esc(m.name)}</div>
              <div class="skill-id-line">
                <span>${esc(m.namespacedName)}</span>
                <span>·</span>
                <span>${esc(m.sourceLabel)}</span>
              </div>
            </div>
            <label class="switch" title="${
              !m.canToggle
                ? '不能在 Hub 内关闭 skills-hub 自身'
                : m.scope === 'plugin'
                  ? `切换所属插件 (${m.pluginDir}) 开关`
                  : '启用 / 停用该 MCP 服务'
            }">
              <input type="checkbox" data-toggle-mcp="${esc(m.id)}" ${m.effectiveEnabled ? 'checked' : ''} ${
                uiState.busy || isPending || !m.canToggle ? 'disabled' : ''
              } />
              <span class="slider"></span>
            </label>
          </div>

          <div class="badge-row">
            ${statusBadge}
            ${isPending ? '<span class="pending-pill">切换中...</span>' : ''}
            <span class="badge ${m.scope === 'global' ? 'opus' : ''}">${m.scope === 'global' ? '全局' : '插件'}</span>
            <span class="badge">${m.transport === 'http' ? 'HTTP' : 'Stdio'}</span>
            <span class="badge">${m.hasCache ? `${m.toolCount} 个工具` : '未缓存 Schema'}</span>
            ${m.hasSecrets ? `<span class="badge">变量/头: ${m.envKeys.length + m.headerKeys.length}</span>` : ''}
          </div>

          <div class="mcp-endpoint" title="${esc(endpoint)}">${esc(endpoint)}</div>

          ${
            previewTools.length > 0
              ? `<div class="mcp-tool-chips">
                  ${previewTools.map((t) => `<span class="mcp-tool-chip">${esc(t)}</span>`).join('')}
                  ${extraTools > 0 ? `<span class="mcp-tool-chip">+${extraTools}</span>` : ''}
                </div>`
              : ''
          }

          <div class="skill-foot">
            <span>${m.effectiveEnabled ? `约 ${m.estimatedTokens.toLocaleString()} tokens` : '未加载（0 tokens）'}</span>
            <div style="display:flex;gap:5px;align-items:center;">
              <button class="btn btn-sm" data-mcp-detail="${esc(m.id)}">详情${m.toolCount ? ` (${m.toolCount})` : ''}</button>
              ${
                m.canEdit
                  ? `<button class="btn btn-sm" data-mcp-edit="${esc(m.id)}" ${uiState.busy ? 'disabled' : ''}>编辑</button>`
                  : ''
              }
              ${
                m.canDelete
                  ? isConfirmingDel
                    ? `<button class="btn btn-sm btn-danger" data-mcp-confirm-del="${esc(m.id)}" ${uiState.busy ? 'disabled' : ''}>确认删除</button>
                       <button class="btn btn-sm" data-mcp-cancel-del="${esc(m.id)}">取消</button>`
                    : `<button class="btn btn-sm btn-danger" data-mcp-ask-del="${esc(m.id)}" ${uiState.busy ? 'disabled' : ''}>删除</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="section-stack">
      <div class="banner info">
        全局 MCP 读写自 <code>~/.gemini/config/mcp_config.json</code>（与 <code>agy mcp</code> 完全互通，支持启停、增改、删除与密钥脱敏保留）；插件提供的 MCP 随所属插件整体启停。变更将在下一轮对话或重连 MCP 后生效。
      </div>

      <div class="controls-panel" style="margin-top:0;">
        <div class="search-row">
          <div class="search-wrap">
            <input id="mcp-search-input" class="input" type="search" placeholder="搜索 MCP 服务名、命令、URL 或工具名（如：chrome / click / http）..." value="${esc(uiState.mcpQuery)}" />
          </div>
          <button class="btn btn-primary" id="btn-new-mcp" ${uiState.busy ? 'disabled' : ''}>+ 添加全局 MCP</button>
        </div>
        <div class="chip-row">
          <button class="chip ${uiState.mcpScopeFilter === 'all' ? 'active' : ''}" data-mcp-scope="all">全部来源 (${all.length})</button>
          <button class="chip ${uiState.mcpScopeFilter === 'global' ? 'active' : ''}" data-mcp-scope="global">全局配置 (${globalCount})</button>
          <button class="chip ${uiState.mcpScopeFilter === 'plugin' ? 'active' : ''}" data-mcp-scope="plugin">插件提供 (${pluginCount})</button>
          <span style="width:8px;"></span>
          <button class="chip ${uiState.mcpStatusFilter === 'all' ? 'active' : ''}" data-mcp-status="all">全部状态</button>
          <button class="chip ${uiState.mcpStatusFilter === 'enabled' ? 'active' : ''}" data-mcp-status="enabled">已启用 (${enabledCount})</button>
          <button class="chip ${uiState.mcpStatusFilter === 'disabled' ? 'active' : ''}" data-mcp-status="disabled">已停用 (${disabledCount})</button>
        </div>
      </div>

      ${
        filtered.length === 0
          ? `<div class="panel-card">没有匹配的 MCP 服务，请调整筛选条件或点击右上角“+ 添加全局 MCP”。</div>`
          : `<div class="skill-list" style="margin-top:0;">${cards}</div>`
      }
    </div>
  `;
}

function renderMcpDrawer(): string {
  if (uiState.mcpDetailLoading) {
    return `
      <div class="drawer-backdrop" id="drawer-backdrop">
        <div class="drawer"><div class="loading-state">正在读取 MCP 服务详情与工具列表...</div></div>
      </div>
    `;
  }
  const d = uiState.mcpDetail;
  if (!d) return '';

  const envEntries = Object.entries(d.maskedEnv ?? {});
  const hdrEntries = Object.entries(d.maskedHeaders ?? {});
  const endpoint =
    d.transport === 'http'
      ? d.url || ''
      : [d.command || '', ...(d.args ?? [])].filter(Boolean).join(' ');

  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer">
        <div class="drawer-head">
          <div>
            <div style="font-size:15px;font-weight:650;">${esc(d.name)}</div>
            <div class="mono muted" style="font-size:11.5px;">${esc(d.namespacedName)} · ${esc(d.sourceLabel)}</div>
          </div>
          <div style="display:flex;gap:6px;">
            ${d.canEdit ? `<button class="btn btn-sm btn-primary" id="btn-drawer-edit-mcp" data-id="${esc(d.id)}">编辑配置</button>` : ''}
            <button class="btn btn-sm" id="btn-close-drawer">关闭</button>
          </div>
        </div>

        <div class="badge-row">
          <span class="badge ${d.effectiveEnabled ? 'ok' : ''}">${d.effectiveEnabled ? '已启用' : '已停用'}</span>
          <span class="badge ${d.scope === 'global' ? 'opus' : ''}">${d.scope === 'global' ? '全局配置' : `插件 ${d.pluginName || d.pluginDir}`}</span>
          <span class="badge">${d.transport === 'http' ? 'Streamable HTTP' : 'Stdio'}</span>
          <span class="badge">${d.hasCache ? `${d.tools.length} 个已缓存工具` : '尚未缓存 Schema'}</span>
          <span class="badge">约 ${d.estimatedTokens.toLocaleString()} tokens</span>
        </div>

        <div class="panel-card">
          <h3>连接配置</h3>
          <div class="muted" style="font-size:11px;margin-bottom:4px;">配置文件：<span class="mono">${esc(d.configPath)}</span></div>
          <div class="code-box" style="max-height:110px;">${esc(endpoint || '(空)')}</div>
          ${
            envEntries.length > 0
              ? `<div style="margin-top:8px;">
                   <div class="muted" style="font-size:11.5px;margin-bottom:4px;">环境变量（已脱敏）：</div>
                   <div class="code-box" style="max-height:110px;">${esc(envEntries.map(([k, v]) => `${k}=${v}`).join('\n'))}</div>
                 </div>`
              : ''
          }
          ${
            hdrEntries.length > 0
              ? `<div style="margin-top:8px;">
                   <div class="muted" style="font-size:11.5px;margin-bottom:4px;">HTTP Headers（已脱敏）：</div>
                   <div class="code-box" style="max-height:110px;">${esc(hdrEntries.map(([k, v]) => `${k}: ${v}`).join('\n'))}</div>
                 </div>`
              : ''
          }
        </div>

        ${
          d.instructions
            ? `<div class="panel-card">
                 <h3>Server Instructions</h3>
                 <div class="code-box" style="max-height:160px;">${esc(d.instructions)}</div>
               </div>`
            : ''
        }

        <div class="panel-card">
          <h3>已缓存工具定义 (${d.tools.length})</h3>
          ${
            d.tools.length === 0
              ? `<div class="muted" style="font-size:12px;">暂无本地工具 Schema 缓存（目录：${esc(d.cacheDir || '未生成')}）。当 AGY 连接过该服务后会自动缓存各工具 JSON 定义。</div>`
              : `<div class="mcp-tools-list">
                   ${d.tools
                     .map(
                       (t) => `
                     <div class="mcp-tool-row">
                       <div class="mcp-tool-name">${esc(t.name)}</div>
                       ${t.description ? `<div class="mcp-tool-desc">${esc(t.description)}</div>` : ''}
                     </div>
                   `
                     )
                     .join('')}
                 </div>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderMcpFormDrawer(): string {
  const f = uiState.mcpForm;
  if (!f) return '';
  const isEdit = f.mode === 'edit';

  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer">
        <div class="drawer-head">
          <div>
            <div style="font-size:15px;font-weight:650;">${isEdit ? `编辑全局 MCP：${esc(f.originalName)}` : '添加全局 MCP 服务'}</div>
            <div class="muted" style="font-size:11.5px;">写入 ~/.gemini/config/mcp_config.json，保留其余服务与首次 .bak 备份</div>
          </div>
          <button class="btn btn-sm" id="btn-close-drawer">关闭</button>
        </div>

        <div class="panel-card">
          <div class="form-grid">
            <label>服务名称（仅支持字母、数字、点、下划线、短横线）</label>
            <input id="mcp-form-name" class="input mono" value="${esc(f.name)}" placeholder="例如：chrome-devtools 或 my-api" />

            <label>传输方式</label>
            <div class="segmented" style="align-self:flex-start;">
              <button type="button" data-mcp-form-transport="stdio" class="${f.transport === 'stdio' ? 'active' : ''}">Stdio 本地命令</button>
              <button type="button" data-mcp-form-transport="http" class="${f.transport === 'http' ? 'active' : ''}">Streamable HTTP</button>
            </div>

            ${
              f.transport === 'stdio'
                ? `
                  <label>可执行命令 (command)</label>
                  <input id="mcp-form-command" class="input mono" value="${esc(f.command)}" placeholder="例如：npx 或 /opt/homebrew/bin/node" />
                  <label>命令参数 args（每行一个参数，支持含空格路径）</label>
                  <textarea id="mcp-form-args" class="textarea mono" rows="3" placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;/path/to/dir">${esc(f.argsText)}</textarea>
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;">
                    <label style="margin:0;">环境变量 (env)</label>
                    <button type="button" class="btn btn-sm" id="btn-mcp-add-env">+ 添加环境变量</button>
                  </div>
                  ${f.envRows
                    .map(
                      (row, idx) => `
                    <div class="kv-row">
                      <input class="input mono kv-key" data-mcp-env-key="${idx}" value="${esc(row.key)}" placeholder="KEY" />
                      <input class="input mono kv-val" data-mcp-env-val="${idx}" value="${esc(row.value)}" placeholder="${row.preserve ? `已设置 (${esc(row.maskedHint || '••••')})，留空保留原值` : 'VALUE'}" />
                      <button type="button" class="btn btn-sm btn-danger" data-mcp-del-env="${idx}">×</button>
                    </div>
                  `
                    )
                    .join('')}
                `
                : `
                  <label>服务端点 URL（必须为 http:// 或 https://）</label>
                  <input id="mcp-form-url" class="input mono" value="${esc(f.url)}" placeholder="https://example.com/mcp" />
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;">
                    <label style="margin:0;">HTTP 请求头 (headers)</label>
                    <button type="button" class="btn btn-sm" id="btn-mcp-add-hdr">+ 添加请求头</button>
                  </div>
                  ${f.headerRows
                    .map(
                      (row, idx) => `
                    <div class="kv-row">
                      <input class="input mono kv-key" data-mcp-hdr-key="${idx}" value="${esc(row.key)}" placeholder="Authorization" />
                      <input class="input mono kv-val" data-mcp-hdr-val="${idx}" value="${esc(row.value)}" placeholder="${row.preserve ? `已设置 (${esc(row.maskedHint || '••••')})，留空保留原值` : 'Bearer ...'}" />
                      <button type="button" class="btn btn-sm btn-danger" data-mcp-del-hdr="${idx}">×</button>
                    </div>
                  `
                    )
                    .join('')}
                `
            }

            <label style="display:flex;align-items:center;gap:8px;margin-top:6px;cursor:pointer;">
              <input type="checkbox" id="mcp-form-enabled" ${!f.disabled ? 'checked' : ''} />
              <span>保存后立即设为启用状态（disabled: false）</span>
            </label>

            <div style="display:flex;gap:8px;margin-top:8px;">
              <button type="button" class="btn btn-primary" id="btn-mcp-save" ${uiState.busy ? 'disabled' : ''}>${isEdit ? '保存修改' : '添加并保存'}</button>
              <button type="button" class="btn" id="btn-mcp-cancel">取消</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderDrawer(): string {
  if (!uiState.detail && !uiState.detailLoading) return '';
  if (uiState.detailLoading) {
    return `
      <div class="drawer-backdrop" id="drawer-backdrop">
        <div class="drawer"><div class="loading-state">正在读取 Skill 详情...</div></div>
      </div>
    `;
  }
  const d = uiState.detail!;
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer">
        <div class="drawer-head">
          <div>
            <div style="font-size:15px;font-weight:650;">${esc(d.zhTitle || d.name)}</div>
            <div class="mono muted" style="font-size:11.5px;">${esc(d.id)} · ${esc(d.category)}</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn btn-sm" id="btn-open-aux-file" data-path="${esc(d.skillMdPath)}">在侧栏打开 SKILL.md</button>
            <button class="btn btn-sm" id="btn-close-drawer">关闭</button>
          </div>
        </div>

        <div class="badge-row">
          <span class="badge ${d.enabled ? 'ok' : ''}">${d.enabled ? '已启用' : '未启用'}</span>
          ${d.manualOnly ? '<span class="badge">disable-model-invocation: true（仅 /命令）</span>' : ''}
          ${d.isSymlink ? `<span class="badge warn">软链接 → ${esc(d.symlinkTarget)}</span>` : ''}
          ${d.builtinCollision ? `<span class="badge warn">${esc(d.builtinCollision)}</span>` : ''}
        </div>

        ${d.zhScenario ? `<div class="banner info"><strong>适用场景：</strong>${esc(d.zhScenario)}</div>` : ''}

        <div class="panel-card">
          <h3>自定义中文翻译与备忘</h3>
          <div class="form-grid">
            <label>中文标题</label>
            <input id="edit-zh-title" class="input" value="${esc(d.zhTitle)}" placeholder="输入中文标题" />
            <label>中文摘要</label>
            <textarea id="edit-zh-summary" class="textarea" rows="2" placeholder="输入简明中文说明">${esc(d.zhSummary)}</textarea>
            <label>使用场景 / 个人备注</label>
            <input id="edit-zh-scenario" class="input" value="${esc(d.zhScenario)}" placeholder="什么时候用这个 Skill" />
            <div style="display:flex;gap:8px;align-items:center;">
              <input id="edit-zh-category" class="input" value="${esc(d.category)}" placeholder="分类" style="max-width:180px;" />
              <button class="btn btn-primary" id="btn-save-zh" data-id="${esc(d.id)}" ${uiState.busy ? 'disabled' : ''}>保存翻译</button>
            </div>
          </div>
        </div>

        <div>
          <div class="muted" style="font-size:11.5px;margin-bottom:4px;">路径：<span class="mono">${esc(d.skillMdPath)}</span></div>
          ${
            d.fileTree.length > 0
              ? `<div class="muted mono" style="font-size:11px;margin-bottom:6px;">目录结构：${esc(d.fileTree.join(' | '))}</div>`
              : ''
          }
          <div class="code-box">${esc(d.content || '(空文件或无法读取)')}</div>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  const snap = uiState.snapshot;
  if (!snap) {
    root.innerHTML = `<div class="loading-state">正在加载本地 Skills 状态...</div>`;
    return;
  }

  let body = '';
  switch (uiState.tab) {
    case 'skills':
      body = renderSkillsTab(snap);
      break;
    case 'presets':
      body = renderPresetsTab(snap);
      break;
    case 'plugins':
      body = renderPluginsTab(snap);
      break;
    case 'mcp':
      body = renderMcpTab(snap);
      break;
    case 'sources':
      body = renderSourcesTab(snap);
      break;
  }

  root.innerHTML = `
    ${renderHeader(snap)}
    ${body}
    ${renderDrawer()}
    ${renderMcpDrawer()}
    ${renderMcpFormDrawer()}
    ${uiState.toast ? `<div class="toast ${uiState.toast.isError ? 'error' : ''}">${esc(uiState.toast.text)}</div>` : ''}
  `;

  bindEvents(snap);
}

function bindEvents(snap: HubSnapshot) {
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      uiState.tab = btn.dataset.tab as TabKey;
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
    btn.onclick = () => {
      const mode = btn.dataset.lang as LangMode;
      void callServer('hub_set_prefs', { langMode: mode });
    };
  });

  const syncBtn = document.getElementById('btn-sync-pstack');
  if (syncBtn) {
    syncBtn.onclick = () => void callServer('hub_manage_source', { action: 'sync', sourceId: 'pstack' });
  }

  const refreshBtn = document.getElementById('btn-refresh');
  if (refreshBtn) {
    refreshBtn.onclick = () => void callServer('hub_get_state', {});
  }

  const toggleBudgetBtn = document.getElementById('btn-toggle-budget-card');
  if (toggleBudgetBtn) {
    toggleBudgetBtn.onclick = () => {
      uiState.budgetCollapsed = !uiState.budgetCollapsed;
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-budget-expand]').forEach((btn) => {
    btn.onclick = () => {
      const key = btn.dataset.budgetExpand as BudgetCategoryKey;
      uiState.expandedBudget[key] = !uiState.expandedBudget[key];
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-budget-disable-skill]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.budgetDisableSkill!;
      void toggleSkillOptimistic(id, false);
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-budget-disable-plugin]').forEach((btn) => {
    btn.onclick = () => {
      const dir = btn.dataset.budgetDisablePlugin!;
      void togglePluginOptimistic(dir, false);
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-budget-disable-mcp]').forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.budgetDisableMcp!;
      void toggleMcpOptimistic(id, false);
    };
  });

  document.querySelectorAll<HTMLElement>('[data-budget-mcp-name]').forEach((el) => {
    el.onclick = () => {
      const name = el.dataset.budgetMcpName!;
      const match = snap.mcpServers?.find((m) => m.namespacedName === name || m.name === name);
      if (match) {
        void openMcpDetail(match.id);
      }
    };
  });

  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  if (searchInput) {
    searchInput.oninput = () => {
      const pos = searchInput.selectionStart ?? searchInput.value.length;
      uiState.query = searchInput.value;
      render();
      const again = document.getElementById('search-input') as HTMLInputElement | null;
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    };
  }

  const catSelect = document.getElementById('category-select') as HTMLSelectElement | null;
  if (catSelect) {
    catSelect.onchange = () => {
      uiState.categoryFilter = catSelect.value;
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-source]').forEach((btn) => {
    btn.onclick = () => {
      uiState.sourceFilter = btn.dataset.source || 'all';
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-quick]').forEach((btn) => {
    btn.onclick = () => {
      uiState.quickFilter = (btn.dataset.quick as QuickFilter) || 'all';
      render();
    };
  });

  document.querySelectorAll<HTMLInputElement>('[data-toggle-id]').forEach((input) => {
    input.onchange = () => {
      const id = input.dataset.toggleId!;
      const enabled = input.checked;
      void toggleSkillOptimistic(id, enabled);
    };
  });

  document.querySelectorAll<HTMLElement>('[data-detail-id]').forEach((el) => {
    el.onclick = async () => {
      const id = el.dataset.detailId!;
      uiState.mcpDetail = null;
      uiState.mcpForm = null;
      uiState.detailLoading = true;
      render();
      const res = await callServer('hub_get_skill_detail', { id });
      uiState.detailLoading = false;
      if (res && typeof res.content === 'string') {
        uiState.detail = res as unknown as SkillDetail;
      }
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-enable-deps]').forEach((btn) => {
    btn.onclick = () => {
      const sourceId = btn.dataset.enableDeps!;
      const deps = (btn.dataset.deps || '').split(',').filter(Boolean);
      const ids = deps.map((d) => `${sourceId}:${d}`);
      void callServer('hub_batch_toggle', { ids, enabled: true });
    };
  });

  const batchOn = document.getElementById('btn-batch-on');
  if (batchOn) {
    batchOn.onclick = () => {
      const ids = getFilteredSkills(snap)
        .filter((s) => s.sourceId !== 'agy-cli-shared' && !s.brokenSymlink)
        .map((s) => s.id);
      void callServer('hub_batch_toggle', { ids, enabled: true });
    };
  }

  const batchOff = document.getElementById('btn-batch-off');
  if (batchOff) {
    batchOff.onclick = () => {
      const ids = getFilteredSkills(snap)
        .filter((s) => s.sourceId !== 'agy-cli-shared' && !s.brokenSymlink)
        .map((s) => s.id);
      void callServer('hub_batch_toggle', { ids, enabled: false });
    };
  }

  const aiTransBtn = document.getElementById('btn-ai-translate');
  if (aiTransBtn) {
    aiTransBtn.onclick = async () => {
      try {
        await app.sendMessage({
          role: 'user',
          content: [
            {
              type: 'text',
              text: '请调用 `skills_hub_manage`（action="summary"）查看未翻译的技能，然后用 `skills_hub_manage`（action="save_translations"）为它们补充简明中文标题、摘要和适用场景。',
            },
          ],
        });
        showToast('已向当前对话发送批量翻译请求');
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), true);
      }
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-apply-preset]').forEach((btn) => {
    btn.onclick = () => {
      const presetId = btn.dataset.applyPreset!;
      void callServer('hub_apply_preset', { presetId }).then((r) => {
        if (r) showToast('预设已切换，将在下一轮对话生效');
      });
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-del-preset]').forEach((btn) => {
    btn.onclick = () => {
      void callServer('hub_delete_preset', { presetId: btn.dataset.delPreset! });
    };
  });

  const savePresetBtn = document.getElementById('btn-save-preset');
  if (savePresetBtn) {
    savePresetBtn.onclick = () => {
      const name = (document.getElementById('preset-name') as HTMLInputElement)?.value || '';
      const description = (document.getElementById('preset-desc') as HTMLInputElement)?.value || '';
      void callServer('hub_save_preset', { name, description }).then((r) => {
        if (r) showToast('自定义预设已保存');
      });
    };
  }

  document.querySelectorAll<HTMLInputElement>('[data-toggle-plugin]').forEach((input) => {
    input.onchange = () => {
      void togglePluginOptimistic(input.dataset.togglePlugin!, input.checked);
    };
  });

  // MCP Tab Events
  const mcpSearchInput = document.getElementById('mcp-search-input') as HTMLInputElement | null;
  if (mcpSearchInput) {
    mcpSearchInput.oninput = () => {
      const pos = mcpSearchInput.selectionStart ?? mcpSearchInput.value.length;
      uiState.mcpQuery = mcpSearchInput.value;
      render();
      const again = document.getElementById('mcp-search-input') as HTMLInputElement | null;
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-scope]').forEach((btn) => {
    btn.onclick = () => {
      uiState.mcpScopeFilter = (btn.dataset.mcpScope as McpScopeFilter) || 'all';
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-status]').forEach((btn) => {
    btn.onclick = () => {
      uiState.mcpStatusFilter = (btn.dataset.mcpStatus as McpStatusFilter) || 'all';
      render();
    };
  });

  const newMcpBtn = document.getElementById('btn-new-mcp');
  if (newMcpBtn) {
    newMcpBtn.onclick = () => openMcpCreateForm();
  }

  document.querySelectorAll<HTMLInputElement>('[data-toggle-mcp]').forEach((input) => {
    input.onchange = () => {
      void toggleMcpOptimistic(input.dataset.toggleMcp!, input.checked);
    };
  });

  document.querySelectorAll<HTMLElement>('[data-mcp-detail]').forEach((el) => {
    el.onclick = () => void openMcpDetail(el.dataset.mcpDetail!);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-edit]').forEach((btn) => {
    btn.onclick = () => void openMcpEditForm(btn.dataset.mcpEdit!);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-ask-del]').forEach((btn) => {
    btn.onclick = () => {
      uiState.confirmDeleteMcp = btn.dataset.mcpAskDel!;
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-cancel-del]').forEach((btn) => {
    btn.onclick = () => {
      uiState.confirmDeleteMcp = null;
      render();
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-confirm-del]').forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.mcpConfirmDel!;
      uiState.confirmDeleteMcp = null;
      const res = await callServer('hub_remove_mcp', { id });
      if (res) showToast('已删除全局 MCP 服务');
    };
  });

  const drawerEditMcpBtn = document.getElementById('btn-drawer-edit-mcp');
  if (drawerEditMcpBtn) {
    drawerEditMcpBtn.onclick = () => void openMcpEditForm(drawerEditMcpBtn.dataset.id!);
  }

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-form-transport]').forEach((btn) => {
    btn.onclick = () => {
      syncMcpFormFromDom();
      if (uiState.mcpForm) {
        uiState.mcpForm.transport = btn.dataset.mcpFormTransport as McpTransport;
        render();
      }
    };
  });

  const addEnvBtn = document.getElementById('btn-mcp-add-env');
  if (addEnvBtn) {
    addEnvBtn.onclick = () => {
      syncMcpFormFromDom();
      uiState.mcpForm?.envRows.push({ key: '', value: '' });
      render();
    };
  }

  const addHdrBtn = document.getElementById('btn-mcp-add-hdr');
  if (addHdrBtn) {
    addHdrBtn.onclick = () => {
      syncMcpFormFromDom();
      uiState.mcpForm?.headerRows.push({ key: '', value: '' });
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-del-env]').forEach((btn) => {
    btn.onclick = () => {
      syncMcpFormFromDom();
      const idx = Number(btn.dataset.mcpDelEnv);
      if (uiState.mcpForm) {
        uiState.mcpForm.envRows.splice(idx, 1);
        render();
      }
    };
  });

  document.querySelectorAll<HTMLButtonElement>('[data-mcp-del-hdr]').forEach((btn) => {
    btn.onclick = () => {
      syncMcpFormFromDom();
      const idx = Number(btn.dataset.mcpDelHdr);
      if (uiState.mcpForm) {
        uiState.mcpForm.headerRows.splice(idx, 1);
        render();
      }
    };
  });

  const saveMcpBtn = document.getElementById('btn-mcp-save');
  if (saveMcpBtn) {
    saveMcpBtn.onclick = async () => {
      syncMcpFormFromDom();
      const f = uiState.mcpForm;
      if (!f) return;
      const args = f.argsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await callServer('hub_save_mcp', {
        originalName: f.mode === 'edit' ? f.originalName : undefined,
        name: f.name,
        transport: f.transport,
        command: f.transport === 'stdio' ? f.command : undefined,
        args: f.transport === 'stdio' ? args : undefined,
        url: f.transport === 'http' ? f.url : undefined,
        envEntries: f.transport === 'stdio' ? f.envRows.map((r) => ({ key: r.key, value: r.value, preserve: r.preserve })) : undefined,
        headerEntries: f.transport === 'http' ? f.headerRows.map((r) => ({ key: r.key, value: r.value, preserve: r.preserve })) : undefined,
        disabled: f.disabled,
      });
      if (res) {
        uiState.mcpForm = null;
        showToast(f.mode === 'edit' ? '全局 MCP 配置已更新' : '全局 MCP 服务已添加');
        render();
      }
    };
  }

  const cancelMcpBtn = document.getElementById('btn-mcp-cancel');
  if (cancelMcpBtn) {
    cancelMcpBtn.onclick = () => {
      uiState.mcpForm = null;
      render();
    };
  }

  document.querySelectorAll<HTMLButtonElement>('[data-sync-source]').forEach((btn) => {
    btn.onclick = () =>
      void callServer('hub_manage_source', {
        action: 'sync',
        sourceId: btn.dataset.syncSource!,
      });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-remove-source]').forEach((btn) => {
    btn.onclick = () =>
      void callServer('hub_manage_source', {
        action: 'remove',
        sourceId: btn.dataset.removeSource!,
      });
  });

  const addLocalBtn = document.getElementById('btn-add-local');
  if (addLocalBtn) {
    addLocalBtn.onclick = () => {
      const label = (document.getElementById('src-local-label') as HTMLInputElement)?.value || '';
      const pathOrUrl = (document.getElementById('src-local-path') as HTMLInputElement)?.value || '';
      void callServer('hub_manage_source', { action: 'add_local', label, pathOrUrl });
    };
  }

  const addGitBtn = document.getElementById('btn-add-git');
  if (addGitBtn) {
    addGitBtn.onclick = () => {
      const label = (document.getElementById('src-git-label') as HTMLInputElement)?.value || '';
      const pathOrUrl = (document.getElementById('src-git-url') as HTMLInputElement)?.value || '';
      const subdir = (document.getElementById('src-git-subdir') as HTMLInputElement)?.value || 'skills';
      void callServer('hub_manage_source', { action: 'add_git', label, pathOrUrl, subdir });
    };
  }

  const backdrop = document.getElementById('drawer-backdrop');
  if (backdrop) {
    backdrop.onclick = (e) => {
      if (e.target === backdrop) {
        uiState.detail = null;
        uiState.mcpDetail = null;
        uiState.mcpForm = null;
        render();
      }
    };
  }

  const closeDrawerBtn = document.getElementById('btn-close-drawer');
  if (closeDrawerBtn) {
    closeDrawerBtn.onclick = () => {
      uiState.detail = null;
      uiState.mcpDetail = null;
      uiState.mcpForm = null;
      render();
    };
  }

  const saveZhBtn = document.getElementById('btn-save-zh');
  if (saveZhBtn) {
    saveZhBtn.onclick = async () => {
      const id = saveZhBtn.dataset.id!;
      const zhTitle = (document.getElementById('edit-zh-title') as HTMLInputElement)?.value || '';
      const zhSummary = (document.getElementById('edit-zh-summary') as HTMLTextAreaElement)?.value || '';
      const zhScenario = (document.getElementById('edit-zh-scenario') as HTMLInputElement)?.value || '';
      const category = (document.getElementById('edit-zh-category') as HTMLInputElement)?.value || '';
      const res = await callServer('hub_save_translation', {
        id,
        zhTitle,
        zhSummary,
        zhScenario,
        category,
      });
      if (res) {
        if (uiState.detail) {
          uiState.detail = { ...uiState.detail, zhTitle, zhSummary, zhScenario, category };
        }
        showToast('中文翻译已保存');
      }
    };
  }

  const openAuxBtn = document.getElementById('btn-open-aux-file');
  if (openAuxBtn) {
    openAuxBtn.onclick = async () => {
      const filePath = openAuxBtn.dataset.path!;
      try {
        type PassthroughOut = { isError?: boolean };
        const passthroughResultSchema = {
          '~standard': {
            version: 1 as const,
            vendor: 'skills-hub',
            validate: (value: unknown) => ({ value: value as PassthroughOut }),
          },
        };
        type AppRequestFn = (
          req: { method: string; params?: Record<string, unknown> },
          schema: typeof passthroughResultSchema
        ) => Promise<PassthroughOut>;
        const res = await (app as unknown as { request: AppRequestFn }).request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri: `file://${encodeURI(filePath)}` },
          },
          passthroughResultSchema
        );
        if (res?.isError) {
          showToast('当前视图不支持在侧栏直接打开文件（如全局边栏视图）', true);
        }
      } catch {
        showToast('当前宿主不支持在侧栏打开文件', true);
      }
    };
  }
}

async function boot() {
  // Register handlers BEFORE connect() per MCP App lifecycle rules
  app.ontoolinput = () => {
    render();
  };
  app.ontoolresult = (result) => {
    ingestSnapshotPayload(result.structuredContent);
  };
  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };

  await app.connect();
  applyThemeFromContext();
  uiState.canSendMessage = Boolean(app.getHostCapabilities()?.message);

  // Fallback fetch when launched from global/aux_pane entrypoint if toolresult isn't delivered immediately
  window.setTimeout(() => {
    if (!uiState.snapshot && !uiState.busy) {
      void callServer('hub_get_state', {});
    }
  }, 80);
}

boot().catch((err) => {
  const root = document.getElementById('app');
  if (root) {
    root.innerHTML = `<div class="banner danger">Skills Hub 初始化失败: ${esc(err instanceof Error ? err.message : String(err))}</div>`;
  }
});
