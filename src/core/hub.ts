import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_PRESETS } from '../data/default-presets.js';
import type {
  HubSnapshot,
  LangMode,
  McpServerDetail,
  McpServerItem,
  Preset,
  SaveMcpInput,
  SkillDetail,
  SkillItem,
  SourceConfig,
  TranslationEntry,
} from '../shared/types.js';
import { cloneGitRepo, parseGitHubInput, pullGitRepo } from './git-source.js';
import {
  buildSkillsManifest,
  readSkillsManifest,
  writeSkillsManifestAtomic,
} from './manifest.js';
import {
  listMcpServers,
  readMcpServerDetail,
  removeGlobalMcpServer,
  saveGlobalMcpServer,
  toggleGlobalMcpServer,
} from './mcp.js';
import { getBuiltinSources, resolveHubPaths, type HubPaths } from './paths.js';
import { listInstalledPlugins, toggleAgyPlugin } from './plugins.js';
import { readSkillDetailFromDisk, scanAllSources } from './scanner.js';
import { computeTokenBudget } from './budget.js';
import { loadHubState, saveHubState, type HubPersistedState } from './state.js';

export class HubService {
  readonly paths: HubPaths;

  constructor(pathOverrides: Partial<HubPaths> = {}) {
    this.paths = resolveHubPaths(pathOverrides);
  }

  private getState(): HubPersistedState {
    return loadHubState(this.paths.hubStatePath);
  }

  private getAllSources(state: HubPersistedState): SourceConfig[] {
    return [...getBuiltinSources(this.paths), ...state.customSources];
  }

  private getAllPresets(state: HubPersistedState): Preset[] {
    return [...BUILTIN_PRESETS, ...state.customPresets];
  }

  async getSnapshot(): Promise<HubSnapshot> {
    const state = this.getState();
    const sources = this.getAllSources(state);
    const manifest = readSkillsManifest(this.paths.agySkillsJsonPath);
    const [{ sources: sourceStatuses, skills, doctor }, plugins] = await Promise.all([
      scanAllSources(sources, manifest, state.translations, this.paths),
      listInstalledPlugins(this.paths),
    ]);
    const mcpServers = listMcpServers(this.paths, plugins);

    const translatedSkills = skills.filter((s) => s.isTranslated).length;
    const warningCount = doctor.conflicts.filter((c) => c.severity === 'warning').length;
    const errorCount = doctor.conflicts.filter((c) => c.severity === 'error').length;
    const budget = computeTokenBudget(this.paths, skills, plugins, mcpServers);
    const enabledMcpServers = mcpServers.filter((m) => m.effectiveEnabled).length;
    const totalMcpTools = mcpServers.reduce((sum, m) => sum + m.toolCount, 0);

    return {
      generatedAt: new Date().toISOString(),
      langMode: state.langMode,
      sources: sourceStatuses,
      skills,
      presets: this.getAllPresets(state),
      plugins,
      mcpServers,
      doctor,
      budget,
      stats: {
        totalSkills: skills.length,
        enabledSkills: doctor.totalEnabled,
        translatedSkills,
        untranslatedSkills: skills.length - translatedSkills,
        totalEstimatedTokens: budget.categories.skills.tokens,
        warningCount,
        errorCount,
        totalMcpServers: mcpServers.length,
        enabledMcpServers,
        totalMcpTools,
      },
    };
  }

  private findSkill(snapshot: HubSnapshot, idOrName: string): SkillItem {
    const exact = snapshot.skills.find((s) => s.id === idOrName);
    if (exact) return exact;
    const matches = snapshot.skills.filter((s) => s.dirName === idOrName || s.name === idOrName);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(
        `存在多个同名技能 "${idOrName}"（${matches.map((m) => m.id).join(', ')}），请使用 sourceId:name 精确指定。`
      );
    }
    throw new Error(`未找到技能: ${idOrName}`);
  }

  private commitSkillEnableMap(
    snapshot: HubSnapshot,
    nextEnabledById: Map<string, boolean>
  ): void {
    const manifest = readSkillsManifest(this.paths.agySkillsJsonPath);
    const exclude: string[] = [];
    const externalMap = new Map<string, string[]>();

    for (const src of snapshot.sources) {
      if (src.id !== 'agy-personal' && src.id !== 'agy-cli-shared') {
        externalMap.set(src.path, []);
      }
    }

    for (const item of snapshot.skills) {
      const enabled = nextEnabledById.get(item.id) ?? item.enabled;
      if (item.sourceId === 'agy-personal') {
        if (!enabled) exclude.push(item.dirName);
      } else if (item.sourceId === 'agy-cli-shared') {
        // Not controlled by skills.json
      } else {
        if (enabled) {
          const src = snapshot.sources.find((s) => s.id === item.sourceId);
          if (src) {
            const arr = externalMap.get(src.path) ?? [];
            arr.push(item.dirName);
            externalMap.set(src.path, arr);
          }
        }
      }
    }

    const externalEntries = Array.from(externalMap.entries()).map(([entryPath, includeOnly]) => ({
      path: entryPath,
      includeOnly,
    }));

    const nextManifest = buildSkillsManifest({
      exclude,
      externalEntries,
      preserveInherits: manifest.inherits,
    });
    writeSkillsManifestAtomic(this.paths.agySkillsJsonPath, nextManifest);
  }

  async toggleSkill(idOrName: string, enabled: boolean): Promise<HubSnapshot> {
    const snapshot = await this.getSnapshot();
    const target = this.findSkill(snapshot, idOrName);

    if (target.sourceId === 'agy-cli-shared') {
      throw new Error(
        `${target.dirName} 位于 ~/.gemini/skills/（AGY CLI 专用共享目录），官方规则规定它不受 skills.json 屏蔽，如需关闭请移出该目录。`
      );
    }

    const nextMap = new Map<string, boolean>();
    for (const item of snapshot.skills) {
      nextMap.set(item.id, item.enabled);
    }

    if (enabled && target.sourceId !== 'agy-personal') {
      // Prevent conflicting simultaneous activation with an active AGY personal skill of the same dirName
      const activeAgySameName = snapshot.skills.find(
        (s) =>
          s.sourceId === 'agy-personal' &&
          s.dirName === target.dirName &&
          nextMap.get(s.id) === true
      );
      if (activeAgySameName) {
        throw new Error(
          `启用冲突：AGY 本地全局库中已启用同名技能 "${target.dirName}"（${activeAgySameName.id}）。请先关闭本机副本，再挂载 ${target.sourceLabel} 版本。`
        );
      }
      // If another external source has the same dirName enabled, disable it cleanly so only one source provides it
      for (const other of snapshot.skills) {
        if (
          other.id !== target.id &&
          other.sourceId !== 'agy-personal' &&
          other.sourceId !== 'agy-cli-shared' &&
          other.dirName === target.dirName &&
          nextMap.get(other.id) === true
        ) {
          nextMap.set(other.id, false);
        }
      }
    }

    nextMap.set(target.id, enabled);
    this.commitSkillEnableMap(snapshot, nextMap);
    return this.getSnapshot();
  }

  async batchToggle(ids: string[], enabled: boolean): Promise<HubSnapshot> {
    const snapshot = await this.getSnapshot();
    const nextMap = new Map<string, boolean>();
    for (const item of snapshot.skills) {
      nextMap.set(item.id, item.enabled);
    }

    const idSet = new Set(ids);
    for (const item of snapshot.skills) {
      if (!idSet.has(item.id)) continue;
      if (item.sourceId === 'agy-cli-shared') continue;
      if (enabled && item.sourceId !== 'agy-personal') {
        const activeAgy = snapshot.skills.find(
          (s) =>
            s.sourceId === 'agy-personal' &&
            s.dirName === item.dirName &&
            nextMap.get(s.id) === true &&
            !idSet.has(s.id)
        );
        if (activeAgy) continue;
        // Turn off other external duplicates
        for (const other of snapshot.skills) {
          if (
            other.id !== item.id &&
            other.sourceId !== 'agy-personal' &&
            other.sourceId !== 'agy-cli-shared' &&
            other.dirName === item.dirName
          ) {
            nextMap.set(other.id, false);
          }
        }
      }
      nextMap.set(item.id, enabled);
    }

    this.commitSkillEnableMap(snapshot, nextMap);
    return this.getSnapshot();
  }

  async getSkillDetail(idOrName: string): Promise<SkillDetail> {
    const snapshot = await this.getSnapshot();
    const target = this.findSkill(snapshot, idOrName);
    return readSkillDetailFromDisk(target);
  }

  async saveTranslation(idOrName: string, entry: TranslationEntry): Promise<HubSnapshot> {
    const snapshot = await this.getSnapshot();
    const target = this.findSkill(snapshot, idOrName);
    const state = this.getState();
    const cleaned: TranslationEntry = {
      ...state.translations[target.id],
      ...entry,
      updatedAt: new Date().toISOString(),
    };
    state.translations[target.id] = cleaned;
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }

  async batchSaveTranslations(
    entries: Array<{ id: string; zhTitle?: string; zhSummary?: string; zhScenario?: string; category?: string }>
  ): Promise<HubSnapshot> {
    const state = this.getState();
    const snapshot = await this.getSnapshot();
    const now = new Date().toISOString();
    for (const item of entries) {
      const target = this.findSkill(snapshot, item.id);
      state.translations[target.id] = {
        ...state.translations[target.id],
        zhTitle: item.zhTitle ?? state.translations[target.id]?.zhTitle,
        zhSummary: item.zhSummary ?? state.translations[target.id]?.zhSummary,
        zhScenario: item.zhScenario ?? state.translations[target.id]?.zhScenario,
        category: item.category ?? state.translations[target.id]?.category,
        updatedAt: now,
      };
    }
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }

  async applyPreset(presetId: string): Promise<HubSnapshot> {
    const snapshot = await this.getSnapshot();
    const preset = snapshot.presets.find((p) => p.id === presetId);
    if (!preset) {
      throw new Error(`未找到预设: ${presetId}`);
    }

    const nextMap = new Map<string, boolean>();
    const excludeSet = new Set(preset.excludeAgyPersonal ?? []);
    const keepOnlySet = preset.keepOnlyAgyPersonal ? new Set(preset.keepOnlyAgyPersonal) : null;

    for (const item of snapshot.skills) {
      if (item.sourceId === 'agy-personal') {
        if (keepOnlySet) {
          nextMap.set(item.id, keepOnlySet.has(item.dirName));
        } else if (preset.excludeAgyPersonal) {
          nextMap.set(item.id, !excludeSet.has(item.dirName));
        } else {
          nextMap.set(item.id, item.enabled);
        }
      } else if (item.sourceId === 'agy-cli-shared') {
        nextMap.set(item.id, item.enabled);
      } else {
        const allowList = preset.enableExternal[item.sourceId];
        nextMap.set(item.id, Array.isArray(allowList) ? allowList.includes(item.dirName) : false);
      }
    }

    this.commitSkillEnableMap(snapshot, nextMap);
    return this.getSnapshot();
  }

  async saveCurrentAsPreset(zhName: string, description: string): Promise<HubSnapshot> {
    const trimmedName = zhName.trim();
    if (!trimmedName) {
      throw new Error('预设名称不能为空');
    }
    const snapshot = await this.getSnapshot();
    const state = this.getState();

    const excludeAgyPersonal: string[] = [];
    const enableExternal: Record<string, string[]> = {};

    for (const item of snapshot.skills) {
      if (item.sourceId === 'agy-personal') {
        if (!item.enabled) excludeAgyPersonal.push(item.dirName);
      } else if (item.sourceId !== 'agy-cli-shared' && item.enabled) {
        const arr = enableExternal[item.sourceId] ?? [];
        arr.push(item.dirName);
        enableExternal[item.sourceId] = arr;
      }
    }

    const id = `custom-${Date.now().toString(36)}`;
    state.customPresets.push({
      id,
      name: trimmedName,
      zhName: trimmedName,
      description: description.trim() || '从当前已启用 Skills 组合保存的自定义预设。',
      builtin: false,
      enableExternal,
      excludeAgyPersonal,
    });
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }

  async deletePreset(presetId: string): Promise<HubSnapshot> {
    const state = this.getState();
    const before = state.customPresets.length;
    state.customPresets = state.customPresets.filter((p) => p.id !== presetId);
    if (state.customPresets.length === before) {
      throw new Error('内置预设不可删除或未找到该自定义预设');
    }
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }

  async addLocalSource(label: string, dirPath: string): Promise<HubSnapshot> {
    const resolved = path.resolve(dirPath.replace(/^~\//, `${this.paths.homeDir}/`));
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`本地目录不存在或不可访问: ${resolved}`);
    }
    const state = this.getState();
    const existing = this.getAllSources(state).find(
      (s) => path.resolve(s.path) === resolved
    );
    if (existing) {
      throw new Error(`该目录已作为技能源 "${existing.zhLabel}" 接入`);
    }
    const id = `local-${Date.now().toString(36)}`;
    state.customSources.push({
      id,
      label: label.trim() || path.basename(resolved),
      zhLabel: label.trim() || path.basename(resolved),
      kind: 'local',
      path: resolved,
      builtin: false,
      description: `自定义本地目录 (${resolved})`,
    });
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }

  async addGitSource(repoInput: string, label?: string, subdir = 'skills'): Promise<HubSnapshot> {
    const { repoUrl, slug } = parseGitHubInput(repoInput);
    const id = `git-${slug}-${Date.now().toString(36).slice(-4)}`;
    const repoDir = path.join(this.paths.hubSourcesDir, `${slug}-${Date.now().toString(36).slice(-4)}`);
    await cloneGitRepo(repoUrl, repoDir);

    const cleanSubdir = subdir.trim().replace(/^\/+|\/+$/g, '');
    const skillsDir = cleanSubdir ? path.join(repoDir, cleanSubdir) : repoDir;
    const resolvedSkillsDir = fs.existsSync(skillsDir) ? skillsDir : repoDir;

    const state = this.getState();
    state.customSources.push({
      id,
      label: label?.trim() || slug,
      zhLabel: label?.trim() || slug,
      kind: 'git',
      path: resolvedSkillsDir,
      repoUrl,
      repoDir,
      subdir: resolvedSkillsDir === repoDir ? '' : cleanSubdir,
      builtin: false,
      description: `远程 Git 仓库 (${repoUrl})`,
    });
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }

  async removeSource(sourceId: string): Promise<HubSnapshot> {
    const state = this.getState();
    const target = state.customSources.find((s) => s.id === sourceId);
    if (!target) {
      throw new Error('内置来源不可删除或未找到该自定义来源');
    }
    state.customSources = state.customSources.filter((s) => s.id !== sourceId);
    saveHubState(this.paths.hubStatePath, state);

    // Also remove any included entries for that source from skills.json
    const snapshot = await this.getSnapshot();
    const nextMap = new Map<string, boolean>();
    for (const item of snapshot.skills) {
      nextMap.set(item.id, item.enabled);
    }
    this.commitSkillEnableMap(snapshot, nextMap);
    return this.getSnapshot();
  }

  async syncSource(sourceId?: string): Promise<{ snapshot: HubSnapshot; logs: string[] }> {
    const state = this.getState();
    const allSources = this.getAllSources(state).filter((s) => s.kind === 'git');
    const targets = sourceId ? allSources.filter((s) => s.id === sourceId) : allSources;
    if (targets.length === 0) {
      throw new Error(`未找到可同步的 Git 技能源: ${sourceId ?? ''}`);
    }
    const logs: string[] = [];
    for (const src of targets) {
      const repoDir = src.repoDir ?? src.path;
      if (!fs.existsSync(repoDir) && src.repoUrl) {
        const out = await cloneGitRepo(src.repoUrl, repoDir);
        logs.push(`[${src.zhLabel}] 已重新克隆: ${out}`);
      } else {
        const out = await pullGitRepo(repoDir);
        logs.push(`[${src.zhLabel}] ${out}`);
      }
    }
    return {
      snapshot: await this.getSnapshot(),
      logs,
    };
  }

  async togglePlugin(dir: string, enabled: boolean): Promise<HubSnapshot> {
    await toggleAgyPlugin(dir, enabled);
    return this.getSnapshot();
  }

  private findMcpServer(snapshot: HubSnapshot, idOrName: string): McpServerItem {
    const exact = snapshot.mcpServers.find(
      (m) => m.id === idOrName || m.namespacedName === idOrName
    );
    if (exact) return exact;
    const matches = snapshot.mcpServers.filter((m) => m.name === idOrName);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new Error(
        `存在多个同名 MCP 服务 "${idOrName}"（${matches.map((m) => m.id).join(', ')}），请使用完整 ID 精确指定。`
      );
    }
    throw new Error(`未找到 MCP 服务: ${idOrName}`);
  }

  async getMcpDetail(idOrName: string): Promise<McpServerDetail> {
    const snapshot = await this.getSnapshot();
    const target = this.findMcpServer(snapshot, idOrName);
    return readMcpServerDetail(this.paths, target);
  }

  async toggleMcp(idOrName: string, enabled: boolean): Promise<HubSnapshot> {
    const snapshot = await this.getSnapshot();
    const target = this.findMcpServer(snapshot, idOrName);
    if (target.scope === 'global') {
      toggleGlobalMcpServer(this.paths.agyGlobalMcpConfigPath, target.name, enabled);
    } else {
      if (!target.canToggle || !target.pluginDir) {
        throw new Error('不能在 Skills Hub 内关闭 skills-hub 自身（请使用 AGY 插件页操作）。');
      }
      await toggleAgyPlugin(target.pluginDir, enabled);
    }
    return this.getSnapshot();
  }

  async saveMcp(input: SaveMcpInput): Promise<HubSnapshot> {
    saveGlobalMcpServer(this.paths.agyGlobalMcpConfigPath, input);
    return this.getSnapshot();
  }

  async removeMcp(idOrName: string): Promise<HubSnapshot> {
    const snapshot = await this.getSnapshot();
    const target = this.findMcpServer(snapshot, idOrName);
    if (target.scope !== 'global') {
      throw new Error(
        `"${target.namespacedName}" 由插件 ${target.pluginName || target.pluginDir} 提供，请通过停用或卸载对应插件管理。`
      );
    }
    removeGlobalMcpServer(this.paths.agyGlobalMcpConfigPath, target.name);
    return this.getSnapshot();
  }

  async setLangMode(langMode: LangMode): Promise<HubSnapshot> {
    const state = this.getState();
    state.langMode = langMode;
    saveHubState(this.paths.hubStatePath, state);
    return this.getSnapshot();
  }
}
