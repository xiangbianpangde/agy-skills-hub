import os from 'node:os';
import path from 'node:path';
import type { SourceConfig } from '../shared/types.js';

export interface HubPaths {
  homeDir: string;
  agyConfigDir: string;
  agyPersonalSkillsDir: string;
  agySkillsJsonPath: string;
  agyRulesDir: string;
  agyAgentsDir: string;
  agyGlobalGeminiMd: string;
  agyGlobalAgentsMd: string;
  agyGlobalMcpConfigPath: string;
  agyMcpCacheDir: string;
  agyPluginsDir: string;
  agyBuiltinPluginsDir: string;
  agyBuiltinSkillsDir: string;
  agyCliSharedSkillsDir: string;
  codexSkillsDir: string;
  agentsSharedSkillsDir: string;
  hubDataDir: string;
  hubStatePath: string;
  hubSourcesDir: string;
  pstackRepoDir: string;
  pstackSkillsDir: string;
}

export function resolveHubPaths(overrides: Partial<HubPaths> = {}): HubPaths {
  const homeDir = overrides.homeDir ?? os.homedir();
  const agyConfigDir = overrides.agyConfigDir ?? path.join(homeDir, '.gemini', 'config');
  const hubDataDir = overrides.hubDataDir ?? path.join(agyConfigDir, 'skills-hub');
  const hubSourcesDir = overrides.hubSourcesDir ?? path.join(hubDataDir, 'sources');
  const pstackRepoDir = overrides.pstackRepoDir ?? path.join(hubSourcesDir, 'pstack');

  return {
    homeDir,
    agyConfigDir,
    agyPersonalSkillsDir: overrides.agyPersonalSkillsDir ?? path.join(agyConfigDir, 'skills'),
    agySkillsJsonPath: overrides.agySkillsJsonPath ?? path.join(agyConfigDir, 'skills.json'),
    agyRulesDir: overrides.agyRulesDir ?? path.join(agyConfigDir, 'rules'),
    agyAgentsDir: overrides.agyAgentsDir ?? path.join(agyConfigDir, 'agents'),
    agyGlobalGeminiMd: overrides.agyGlobalGeminiMd ?? path.join(agyConfigDir, 'GEMINI.md'),
    agyGlobalAgentsMd: overrides.agyGlobalAgentsMd ?? path.join(agyConfigDir, 'AGENTS.md'),
    agyGlobalMcpConfigPath:
      overrides.agyGlobalMcpConfigPath ?? path.join(agyConfigDir, 'mcp_config.json'),
    agyMcpCacheDir:
      overrides.agyMcpCacheDir ?? path.join(homeDir, '.gemini', 'antigravity', 'mcp'),
    agyPluginsDir: overrides.agyPluginsDir ?? path.join(agyConfigDir, 'plugins'),
    agyBuiltinPluginsDir:
      overrides.agyBuiltinPluginsDir ?? path.join(homeDir, '.gemini', 'antigravity', 'builtin', 'plugins'),
    agyBuiltinSkillsDir:
      overrides.agyBuiltinSkillsDir ?? path.join(homeDir, '.gemini', 'antigravity', 'builtin', 'skills'),
    agyCliSharedSkillsDir: overrides.agyCliSharedSkillsDir ?? path.join(homeDir, '.gemini', 'skills'),
    codexSkillsDir: overrides.codexSkillsDir ?? path.join(homeDir, '.codex', 'skills'),
    agentsSharedSkillsDir: overrides.agentsSharedSkillsDir ?? path.join(homeDir, '.agents', 'skills'),
    hubDataDir,
    hubStatePath: overrides.hubStatePath ?? path.join(hubDataDir, 'state.json'),
    hubSourcesDir,
    pstackRepoDir,
    pstackSkillsDir: overrides.pstackSkillsDir ?? path.join(pstackRepoDir, 'skills'),
  };
}

export function getBuiltinSources(paths: HubPaths): SourceConfig[] {
  return [
    {
      id: 'agy-personal',
      label: 'AGY Global (~/.gemini/config/skills)',
      zhLabel: 'AGY 本地全局库',
      kind: 'agy',
      path: paths.agyPersonalSkillsDir,
      builtin: true,
      description: 'AGY App 与 CLI 默认全局自动扫描目录，可通过 skills.json 顶部 exclude 进行无损关闭。',
    },
    {
      id: 'pstack',
      label: 'pstack (backnotprop/pstack)',
      zhLabel: '土豆姐 pstack 仓库',
      kind: 'git',
      path: paths.pstackSkillsDir,
      repoUrl: 'https://github.com/backnotprop/pstack.git',
      repoDir: paths.pstackRepoDir,
      subdir: 'skills',
      builtin: true,
      description: 'Lauren Tan (poteto / 土豆姐) 开源的 59 个严谨工程与验证 Skills 集合。',
    },
    {
      id: 'codex',
      label: 'Codex (~/.codex/skills)',
      zhLabel: 'Codex 技能库',
      kind: 'local',
      path: paths.codexSkillsDir,
      builtin: true,
      description: '本机 Codex 技能目录（~/.codex/skills）。AGY 桌面 App 默认不扫描它，可按需挂载并自动检测与 AGY 本地库的同名副本。',
    },
    {
      id: 'agents-shared',
      label: 'Shared (~/.agents/skills)',
      zhLabel: '通用库 (~/.agents/skills)',
      kind: 'local',
      path: paths.agentsSharedSkillsDir,
      builtin: true,
      description: '本机跨工具通用技能库存（~/.agents/skills），按需挂载到 AGY，避免全部加载浪费上下文。',
    },
    {
      id: 'agy-cli-shared',
      label: 'AGY CLI Shared (~/.gemini/skills)',
      zhLabel: 'AGY CLI 共享库',
      kind: 'local',
      path: paths.agyCliSharedSkillsDir,
      builtin: true,
      description: '仅 Antigravity CLI 会额外自动读取此目录（AGY 桌面 App 不读取）。',
    },
  ];
}
