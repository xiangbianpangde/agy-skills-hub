export type SourceKind = 'agy' | 'git' | 'local';
export type LangMode = 'bilingual' | 'zh' | 'en';

export interface SourceConfig {
  id: string;
  label: string;
  zhLabel: string;
  kind: SourceKind;
  /** Absolute path to the directory containing skill subdirectories (one level deep). */
  path: string;
  /** Optional git clone URL when kind === 'git'. */
  repoUrl?: string;
  /** Local git repo root when kind === 'git' (may be parent of `path`, e.g. pstack/skills). */
  repoDir?: string;
  /** Subdirectory inside repoDir, e.g. 'skills'. */
  subdir?: string;
  builtin?: boolean;
  description?: string;
}

export interface TranslationEntry {
  zhTitle?: string;
  zhSummary?: string;
  zhScenario?: string;
  category?: string;
  tags?: string[];
  dependsOn?: string[];
  note?: string;
  updatedAt?: string;
}

export interface Preset {
  id: string;
  name: string;
  zhName: string;
  description: string;
  builtin: boolean;
  /**
   * Skills to keep enabled from non-AGY external sources: sourceId -> dirName[].
   */
  enableExternal: Record<string, string[]>;
  /**
   * Skills inside ~/.gemini/config/skills/ to exclude (disable).
   */
  excludeAgyPersonal?: string[];
  /**
   * Optional explicit list of AGY personal skills to keep enabled (others in AGY personal get excluded).
   * When defined, overrides excludeAgyPersonal dynamically based on scanned AGY personal skills.
   */
  keepOnlyAgyPersonal?: string[];
}

export interface SkillItem {
  /** Unique key: `${sourceId}:${dirName}` */
  id: string;
  sourceId: string;
  sourceLabel: string;
  dirName: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Reason if enabled state is inherited/forced (e.g. 'cli-shared-always-on'). */
  enabledNote?: string;
  manualOnly: boolean;
  slashCommandDisabled: boolean;
  skillMdPath: string;
  skillDirPath: string;
  isSymlink: boolean;
  symlinkTarget?: string;
  brokenSymlink: boolean;
  missingSkillMd: boolean;
  hasScripts: boolean;
  hasReferences: boolean;
  hasAgents: boolean;
  hasPlaybooks: boolean;
  subdirs: string[];
  estimatedTokens: number;
  byteSize: number;
  // Localization & metadata
  zhTitle: string;
  zhSummary: string;
  zhScenario: string;
  category: string;
  tags: string[];
  dependsOn: string[];
  customNote?: string;
  isTranslated: boolean;
  isCustomTranslation: boolean;
  // Diagnostics on this item
  duplicateSources: string[];
  builtinCollision?: string;
  missingDependencies: string[];
}

export interface ConflictInfo {
  id: string;
  severity: 'error' | 'warning' | 'info';
  kind: 'duplicate_dir' | 'builtin_collision' | 'broken_symlink' | 'missing_skill_md' | 'missing_dependency';
  title: string;
  detail: string;
  dirName?: string;
  affectedSkillIds: string[];
}

export interface DoctorReport {
  conflicts: ConflictInfo[];
  totalEnabled: number;
  totalEstimatedTokens: number;
  codexExplanation: string;
  hotReloadNote: string;
  skillsJsonExists: boolean;
  skillsJsonPath: string;
  hasInheritsInManifest: boolean;
}

export interface PluginSummary {
  dir: string;
  name: string;
  displayName?: string;
  description?: string;
  disabled: boolean;
  isBuiltin: boolean;
  skills: string[];
  mcpServers: string[];
  canToggle: boolean;
}

export interface SourceStatus extends SourceConfig {
  exists: boolean;
  skillCount: number;
  enabledCount: number;
  gitCommit?: string;
  gitDate?: string;
  gitRemote?: string;
}

export type McpTransport = 'stdio' | 'http';
export type McpScope = 'global' | 'plugin';

export interface McpServerItem {
  /** Unique key: `global:${name}` or `plugin:${pluginDir}:${name}` */
  id: string;
  name: string;
  /** Namespaced key matching ~/.gemini/antigravity/mcp/<namespacedName> */
  namespacedName: string;
  scope: McpScope;
  sourceLabel: string;
  configPath: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  hasSecrets: boolean;
  /** Raw `disabled` flag inside mcp_config.json */
  disabled: boolean;
  /** Effective state: global=!disabled, plugin=!pluginDisabled && !disabled */
  effectiveEnabled: boolean;
  pluginDir?: string;
  pluginName?: string;
  pluginDisabled?: boolean;
  canToggle: boolean;
  canEdit: boolean;
  canDelete: boolean;
  toolCount: number;
  toolNames: string[];
  hasInstructions: boolean;
  hasCache: boolean;
  estimatedTokens: number;
  cacheDir?: string;
}

export interface McpToolInfo {
  name: string;
  description: string;
}

export interface McpServerDetail extends McpServerItem {
  tools: McpToolInfo[];
  instructions: string;
  maskedEnv: Record<string, string>;
  maskedHeaders: Record<string, string>;
}

export interface McpKeyValueEntry {
  key: string;
  value: string;
  /** When true on update, keeps existing value for this key from mcp_config.json */
  preserve?: boolean;
}

export interface SaveMcpInput {
  originalName?: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  envEntries?: McpKeyValueEntry[];
  headerEntries?: McpKeyValueEntry[];
  disabled?: boolean;
}

export type BudgetCategoryKey = 'rules' | 'skills' | 'agents' | 'mcp';

export interface BudgetItem {
  id: string;
  name: string;
  sourceLabel: string;
  tokens: number;
  percent: number;
  path?: string;
  /** Non-empty when item can be toggled directly from the breakdown (e.g. a skillId). */
  toggleSkillId?: string;
  /** Non-empty when item belongs to a toggleable plugin. */
  togglePluginDir?: string;
  /** Non-empty when item is a toggleable global MCP server. */
  toggleMcpId?: string;
  note?: string;
}

export interface BudgetCategorySummary {
  key: BudgetCategoryKey;
  label: string;
  tokens: number;
  percent: number;
  count: number;
  items: BudgetItem[];
}

export interface TokenBudgetReport {
  rulesLimit: number;
  otherLimit: number;
  rulesTokens: number;
  rulesPercent: number;
  otherTokens: number;
  otherPercent: number;
  rulesOverBudget: boolean;
  otherOverBudget: boolean;
  manualOnlySkillsCount: number;
  categories: Record<BudgetCategoryKey, BudgetCategorySummary>;
}

export interface HubSnapshot {
  generatedAt: string;
  langMode: LangMode;
  sources: SourceStatus[];
  skills: SkillItem[];
  presets: Preset[];
  plugins: PluginSummary[];
  mcpServers: McpServerItem[];
  doctor: DoctorReport;
  budget: TokenBudgetReport;
  stats: {
    totalSkills: number;
    enabledSkills: number;
    translatedSkills: number;
    untranslatedSkills: number;
    totalEstimatedTokens: number;
    warningCount: number;
    errorCount: number;
    totalMcpServers: number;
    enabledMcpServers: number;
    totalMcpTools: number;
  };
}

export interface SkillDetail extends SkillItem {
  content: string;
  fileTree: string[];
}
