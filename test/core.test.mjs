import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testBundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-hub-core-bundle-'));
const bundleOut = path.join(testBundleDir, 'bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `export { HubService } from ${JSON.stringify(path.join(root, 'src/core/hub.ts'))};\nexport { computeTokenBudget } from ${JSON.stringify(path.join(root, 'src/core/budget.ts'))};\nexport { listInstalledPlugins } from ${JSON.stringify(path.join(root, 'src/core/plugins.ts'))};\nexport { resolveHubPaths } from ${JSON.stringify(path.join(root, 'src/core/paths.ts'))};\nexport { parseSkillFrontmatter } from ${JSON.stringify(path.join(root, 'src/shared/frontmatter.ts'))};`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: bundleOut,
});
const { HubService, computeTokenBudget, listInstalledPlugins, resolveHubPaths, parseSkillFrontmatter } = await import(pathToFileURL(bundleOut).href);
test.after(() => fs.rmSync(testBundleDir, { recursive: true, force: true }));

function writeSkill(dir, dirName, skillMdContent) {
  const target = path.join(dir, dirName);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'SKILL.md'), skillMdContent, 'utf8');
  return target;
}

test('parseSkillFrontmatter handles quotes, block scalars, and disable-model-invocation', () => {
  const fm1 = parseSkillFrontmatter(`---
name: reframe
description: "Teach the expert words."
disable-model-invocation: true
---
Body line`);
  assert.equal(fm1.name, 'reframe');
  assert.equal(fm1.description, 'Teach the expert words.');
  assert.equal(fm1.disableModelInvocation, true);
  assert.equal(fm1.body, 'Body line');

  const fm2 = parseSkillFrontmatter(`---
name: vibe-workflow
description: >-
  Line one
  Line two
---
Hello`);
  assert.equal(fm2.name, 'vibe-workflow');
  assert.equal(fm2.description, 'Line one Line two');
  assert.equal(fm2.disableModelInvocation, false);
});

test('HubService scans, detects duplicates/broken symlinks/conflicts, and writes atomic skills.json', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-hub-test-'));
  try {
    const agyConfigDir = path.join(tmp, 'gemini-config');
    const agyPersonalSkillsDir = path.join(agyConfigDir, 'skills');
    const codexSkillsDir = path.join(tmp, 'codex-skills');
    const agentsSharedSkillsDir = path.join(tmp, 'agents-skills');
    const pstackSkillsDir = path.join(tmp, 'pstack', 'skills');
    const builtinSkillsDir = path.join(tmp, 'builtin-skills');
    const cliSharedDir = path.join(tmp, 'cli-shared');
    const hubDataDir = path.join(agyConfigDir, 'skills-hub');

    for (const d of [
      agyPersonalSkillsDir,
      codexSkillsDir,
      agentsSharedSkillsDir,
      pstackSkillsDir,
      builtinSkillsDir,
      cliSharedDir,
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // Create skills
    writeSkill(agyPersonalSkillsDir, 'eli5', '---\nname: eli5\ndescription: ELI5\n---\nbody');
    writeSkill(agyPersonalSkillsDir, 'sample-dup', '---\nname: sample-dup\ndescription: Sample Dup\n---\nbody');
    // Broken symlink in agyPersonalSkillsDir
    fs.symlinkSync(path.join(tmp, 'does-not-exist'), path.join(agyPersonalSkillsDir, 'broken-skill'));

    writeSkill(codexSkillsDir, 'sample-dup', '---\nname: sample-dup\ndescription: Codex Dup\n---\nbody');
    writeSkill(codexSkillsDir, 'codex-only-skill', '---\nname: codex-only-skill\ndescription: Codex Only\n---\nbody');

    writeSkill(pstackSkillsDir, 'reframe', '---\nname: reframe\ndescription: Reframe\ndisable-model-invocation: true\n---\nbody');
    writeSkill(pstackSkillsDir, 'ketchup', '---\nname: ketchup\ndescription: Ketchup\ndisable-model-invocation: true\n---\nbody');
    writeSkill(pstackSkillsDir, 'bro', '---\nname: bro\ndescription: Bro\ndisable-model-invocation: true\n---\nbody');
    writeSkill(pstackSkillsDir, 'swarm', '---\nname: swarm\ndescription: Swarm\n---\nbody');

    // Pre-existing skills.json with inherits
    const skillsJsonPath = path.join(agyConfigDir, 'skills.json');
    fs.writeFileSync(
      skillsJsonPath,
      JSON.stringify({ inherits: [{ path: '/tmp/shared/skills.json' }] }),
      'utf8'
    );

    const hub = new HubService({
      homeDir: tmp,
      agyConfigDir,
      agyPersonalSkillsDir,
      agySkillsJsonPath: skillsJsonPath,
      agyPluginsDir: path.join(agyConfigDir, 'plugins'),
      agyBuiltinSkillsDir: builtinSkillsDir,
      agyCliSharedSkillsDir: cliSharedDir,
      codexSkillsDir,
      agentsSharedSkillsDir,
      hubDataDir,
      hubStatePath: path.join(hubDataDir, 'state.json'),
      hubSourcesDir: path.join(hubDataDir, 'sources'),
      pstackRepoDir: path.join(tmp, 'pstack'),
      pstackSkillsDir,
    });

    const snap1 = await hub.getSnapshot();
    assert.ok(snap1.skills.find((s) => s.id === 'agy-personal:broken-skill')?.brokenSymlink);
    assert.ok(snap1.doctor.conflicts.some((c) => c.kind === 'broken_symlink'));
    assert.ok(snap1.doctor.conflicts.some((c) => c.dirName === 'sample-dup' && c.kind === 'duplicate_dir'));

    // Conflict guard: cannot enable codex:sample-dup while agy-personal:sample-dup is enabled
    await assert.rejects(() => hub.toggleSkill('codex:sample-dup', true), /启用冲突/);

    // Disable eli5, enable pstack:reframe and pstack:ketchup (missing dep bro!)
    await hub.toggleSkill('agy-personal:eli5', false);
    await hub.toggleSkill('pstack:reframe', true);
    const snap2 = await hub.toggleSkill('pstack:ketchup', true);

    const ketchupItem = snap2.skills.find((s) => s.id === 'pstack:ketchup');
    assert.equal(ketchupItem?.enabled, true);
    assert.equal(ketchupItem?.manualOnly, true);
    assert.deepEqual(ketchupItem?.missingDependencies, ['bro']);

    // Check written skills.json rules
    const manifest = JSON.parse(fs.readFileSync(skillsJsonPath, 'utf8'));
    assert.deepEqual(manifest.inherits, [{ path: '/tmp/shared/skills.json' }]);
    assert.deepEqual(manifest.exclude, ['eli5']);
    assert.equal(manifest.entries.length, 1);
    assert.equal(manifest.entries[0].path, path.resolve(pstackSkillsDir));
    assert.deepEqual(manifest.entries[0].include_only, ['ketchup', 'reframe']);
    // Backup file created
    assert.ok(fs.existsSync(`${skillsJsonPath}.bak`));

    // Custom translation & preset save/apply
    await hub.saveTranslation('codex:codex-only-skill', { zhTitle: '自定义 Codex 标题' });
    const snap3 = await hub.saveCurrentAsPreset('测试预设', 'notes');
    const customPreset = snap3.presets.find((p) => p.zhName === '测试预设');
    assert.ok(customPreset);
    assert.equal(
      snap3.skills.find((s) => s.id === 'codex:codex-only-skill')?.zhTitle,
      '自定义 Codex 标题'
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('computeTokenBudget computes rules, skills, agents, mcp across enabled plugins only', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-hub-budget-'));
  try {
    const agyConfigDir = path.join(tmp, 'gemini-config');
    const pluginsDir = path.join(agyConfigDir, 'plugins');
    const mcpCacheDir = path.join(tmp, 'mcp-cache');
    const paths = resolveHubPaths({
      homeDir: tmp,
      agyConfigDir,
      agyPluginsDir: pluginsDir,
      agyMcpCacheDir: mcpCacheDir,
    });

    fs.mkdirSync(agyConfigDir, { recursive: true });
    fs.mkdirSync(path.join(agyConfigDir, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(agyConfigDir, 'GEMINI.md'), 'A'.repeat(300), 'utf8'); // 100 tokens
    fs.writeFileSync(
      path.join(agyConfigDir, 'agents', 'steward.md'),
      '---\nname: steward\ndescription: Maintain docs\n---\nBody',
      'utf8'
    );

    // Enabled plugin with rule + skill + mcp
    const pEnabled = path.join(pluginsDir, 'alpha');
    fs.mkdirSync(path.join(pEnabled, 'rules'), { recursive: true });
    fs.mkdirSync(path.join(pEnabled, 'skills', 'alpha-skill'), { recursive: true });
    fs.writeFileSync(path.join(pEnabled, 'rules', 'AGENTS.md'), 'B'.repeat(600), 'utf8'); // 200 tokens
    fs.writeFileSync(
      path.join(pEnabled, 'skills', 'alpha-skill', 'SKILL.md'),
      '---\nname: alpha-skill\ndescription: Alpha plugin skill\n---\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(pEnabled, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { srv: { command: 'node' } } }),
      'utf8'
    );
    fs.mkdirSync(path.join(mcpCacheDir, 'alpha_srv'), { recursive: true });
    fs.writeFileSync(path.join(mcpCacheDir, 'alpha_srv', 'tool1.json'), 'C'.repeat(400), 'utf8'); // 100 tokens

    // Disabled plugin should be excluded completely
    const pDisabled = path.join(pluginsDir, 'beta');
    fs.mkdirSync(path.join(pDisabled, 'rules'), { recursive: true });
    fs.writeFileSync(path.join(pDisabled, 'rules', 'AGENTS.md'), 'D'.repeat(3000), 'utf8');

    const plugins = [
      { dir: 'alpha', name: 'alpha', disabled: false, isBuiltin: false, skills: ['alpha-skill'], mcpServers: ['srv'], canToggle: true },
      { dir: 'beta', name: 'beta', disabled: true, isBuiltin: false, skills: [], mcpServers: [], canToggle: true },
    ];
    const skills = [
      {
        id: 'agy-personal:s1',
        sourceId: 'agy-personal',
        sourceLabel: 'AGY',
        dirName: 's1',
        name: 's1',
        description: 'Normal model skill',
        enabled: true,
        manualOnly: false,
        slashCommandDisabled: false,
        skillMdPath: '/tmp/s1/SKILL.md',
        skillDirPath: '/tmp/s1',
        isSymlink: false,
        brokenSymlink: false,
        missingSkillMd: false,
        hasScripts: false,
        hasReferences: false,
        hasAgents: false,
        hasPlaybooks: false,
        subdirs: [],
        estimatedTokens: 20,
        byteSize: 100,
        zhTitle: '',
        zhSummary: '',
        zhScenario: '',
        category: '测试',
        tags: [],
        dependsOn: [],
        isTranslated: false,
        isCustomTranslation: false,
        duplicateSources: [],
        missingDependencies: [],
      },
      {
        id: 'pstack:reframe',
        sourceId: 'pstack',
        sourceLabel: 'pstack',
        dirName: 'reframe',
        name: 'reframe',
        description: 'Manual only skill',
        enabled: true,
        manualOnly: true,
        slashCommandDisabled: false,
        skillMdPath: '/tmp/reframe/SKILL.md',
        skillDirPath: '/tmp/reframe',
        isSymlink: false,
        brokenSymlink: false,
        missingSkillMd: false,
        hasScripts: false,
        hasReferences: false,
        hasAgents: false,
        hasPlaybooks: false,
        subdirs: [],
        estimatedTokens: 0,
        byteSize: 100,
        zhTitle: '',
        zhSummary: '',
        zhScenario: '',
        category: '测试',
        tags: [],
        dependsOn: [],
        isTranslated: false,
        isCustomTranslation: false,
        duplicateSources: [],
        missingDependencies: [],
      },
    ];

    const budget = computeTokenBudget(paths, skills, plugins);
    assert.equal(budget.rulesLimit, 20000);
    assert.equal(budget.otherLimit, 20000);
    assert.equal(budget.categories.rules.count, 2);
    assert.equal(budget.rulesTokens, 300);
    assert.equal(budget.rulesPercent, 1.5);
    // Descending sort check
    assert.ok(budget.categories.rules.items[0].tokens >= budget.categories.rules.items[1].tokens);
    assert.equal(budget.categories.skills.count, 2); // s1 + alpha-skill (reframe excluded as manualOnly)
    assert.equal(budget.manualOnlySkillsCount, 1);
    assert.equal(budget.categories.agents.count, 1);
    assert.equal(budget.categories.mcp.count, 1);
    assert.equal(budget.categories.mcp.tokens, 100);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('listInstalledPlugins scans user + builtin plugins with JSONC and config.json overrides in <50ms', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-hub-plugins-'));
  try {
    const agyConfigDir = path.join(tmp, 'gemini-config');
    const pluginsDir = path.join(agyConfigDir, 'plugins');
    const builtinPluginsDir = path.join(tmp, 'builtin-plugins');
    const paths = resolveHubPaths({
      homeDir: tmp,
      agyConfigDir,
      agyPluginsDir: pluginsDir,
      agyBuiltinPluginsDir: builtinPluginsDir,
    });

    // User plugin with JSONC comments + trailing comma + disabled: true overridden by config.json
    const userP = path.join(pluginsDir, 'my-plugin');
    fs.mkdirSync(path.join(userP, 'skills', 's-one'), { recursive: true });
    fs.writeFileSync(
      path.join(userP, 'plugin.json'),
      `{
        // comment with https://example.com URL inside string
        "name": "my-plugin",
        "homepage": "https://example.com/docs",
        /* block comment */
        "disabled": true,
      }`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(userP, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { srv: { command: 'node' } } }),
      'utf8'
    );

    // Built-in plugin
    const builtinP = path.join(builtinPluginsDir, 'swarm');
    fs.mkdirSync(builtinP, { recursive: true });
    fs.writeFileSync(path.join(builtinP, 'plugin.json'), '{"name":"swarm"}', 'utf8');

    fs.mkdirSync(agyConfigDir, { recursive: true });
    fs.writeFileSync(
      path.join(agyConfigDir, 'config.json'),
      JSON.stringify({ plugins: { 'my-plugin': { enabled: true } } }),
      'utf8'
    );

    const start = performance.now();
    const list = await listInstalledPlugins(paths);
    const elapsed = performance.now() - start;

    assert.ok(elapsed < 50, `Expected <50ms, got ${elapsed.toFixed(1)}ms`);
    const mine = list.find((p) => p.dir === 'my-plugin');
    const swarm = list.find((p) => p.dir === 'swarm');
    assert.ok(mine);
    assert.equal(mine.disabled, false);
    assert.equal(mine.isBuiltin, false);
    assert.deepEqual(mine.skills, ['s-one']);
    assert.deepEqual(mine.mcpServers, ['srv']);
    assert.ok(swarm);
    assert.equal(swarm.isBuiltin, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('HubService manages global and plugin MCP servers with secret preservation and cache details', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-hub-mcp-test-'));
  try {
    const agyConfigDir = path.join(tmp, 'gemini-config');
    const pluginsDir = path.join(agyConfigDir, 'plugins');
    const mcpCacheDir = path.join(tmp, 'mcp-cache');
    const hubDataDir = path.join(agyConfigDir, 'skills-hub');
    const mcpConfigPath = path.join(agyConfigDir, 'mcp_config.json');

    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(path.join(agyConfigDir, 'skills'), { recursive: true });

    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          'api-srv': {
            url: 'https://example.com/mcp',
            headers: { Authorization: 'Bearer super-secret-token-9876' },
          },
        },
      }),
      'utf8'
    );

    // Cached tool schema + instructions for api-srv
    fs.mkdirSync(path.join(mcpCacheDir, 'api-srv'), { recursive: true });
    fs.writeFileSync(
      path.join(mcpCacheDir, 'api-srv', 'fetch_data.json'),
      JSON.stringify({ name: 'fetch_data', description: 'Fetch remote data' }),
      'utf8'
    );
    fs.writeFileSync(path.join(mcpCacheDir, 'api-srv', 'instructions.md'), 'Use fetch_data carefully.', 'utf8');

    // Plugin with MCP (including skills-hub self-protection check)
    const selfPlugin = path.join(pluginsDir, 'skills-hub');
    fs.mkdirSync(selfPlugin, { recursive: true });
    fs.writeFileSync(path.join(selfPlugin, 'plugin.json'), '{"name":"skills-hub"}', 'utf8');
    fs.writeFileSync(
      path.join(selfPlugin, 'mcp_config.json'),
      JSON.stringify({ mcpServers: { hub: { command: 'node', args: ['server.mjs'] } } }),
      'utf8'
    );

    const hub = new HubService({
      homeDir: tmp,
      agyConfigDir,
      agyPersonalSkillsDir: path.join(agyConfigDir, 'skills'),
      agySkillsJsonPath: path.join(agyConfigDir, 'skills.json'),
      agyGlobalMcpConfigPath: mcpConfigPath,
      agyMcpCacheDir: mcpCacheDir,
      agyPluginsDir: pluginsDir,
      agyBuiltinPluginsDir: path.join(tmp, 'builtin-plugins'),
      agyBuiltinSkillsDir: path.join(tmp, 'builtin-skills'),
      agyCliSharedSkillsDir: path.join(tmp, 'cli-shared'),
      codexSkillsDir: path.join(tmp, 'codex-skills'),
      agentsSharedSkillsDir: path.join(tmp, 'agents-skills'),
      hubDataDir,
      hubStatePath: path.join(hubDataDir, 'state.json'),
      hubSourcesDir: path.join(hubDataDir, 'sources'),
      pstackRepoDir: path.join(tmp, 'pstack'),
      pstackSkillsDir: path.join(tmp, 'pstack', 'skills'),
    });

    const snap1 = await hub.getSnapshot();
    assert.equal(snap1.stats.totalMcpServers, 2);
    assert.equal(snap1.stats.enabledMcpServers, 2);
    assert.equal(snap1.stats.totalMcpTools, 1);

    const apiItem = snap1.mcpServers.find((m) => m.id === 'global:api-srv');
    assert.ok(apiItem);
    assert.equal(apiItem.transport, 'http');
    assert.equal(apiItem.hasSecrets, true);
    assert.deepEqual(apiItem.toolNames, ['fetch_data']);

    // Detail masks secret and returns cached tools + instructions
    const detail = await hub.getMcpDetail('global:api-srv');
    assert.equal(detail.tools.length, 1);
    assert.equal(detail.tools[0].description, 'Fetch remote data');
    assert.equal(detail.instructions, 'Use fetch_data carefully.');
    assert.ok(!detail.maskedHeaders.Authorization.includes('super-secret-token'));
    assert.ok(detail.maskedHeaders.Authorization.endsWith('9876'));

    // Toggle global MCP off -> updates mcp_config.json + .bak + budget
    const snapOff = await hub.toggleMcp('global:api-srv', false);
    assert.equal(snapOff.mcpServers.find((m) => m.id === 'global:api-srv')?.effectiveEnabled, false);
    assert.equal(snapOff.budget.categories.mcp.count, 1); // only skills-hub_hub remains enabled
    assert.ok(fs.existsSync(`${mcpConfigPath}.bak`));

    // Cannot toggle skills-hub itself
    await assert.rejects(() => hub.toggleMcp('plugin:skills-hub:hub', false), /不能在 Skills Hub 内关闭/);

    // Update api-srv preserving secret header via preserve: true
    await hub.saveMcp({
      originalName: 'api-srv',
      name: 'api-srv-v2',
      transport: 'http',
      url: 'https://example.com/v2/mcp',
      headerEntries: [{ key: 'Authorization', value: '', preserve: true }],
      disabled: false,
    });
    const rawAfterSave = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
    assert.equal(rawAfterSave.mcpServers['api-srv'], undefined);
    assert.equal(rawAfterSave.mcpServers['api-srv-v2'].url, 'https://example.com/v2/mcp');
    assert.equal(
      rawAfterSave.mcpServers['api-srv-v2'].headers.Authorization,
      'Bearer super-secret-token-9876'
    );

    // Add stdio MCP and validate bad inputs
    await assert.rejects(
      () => hub.saveMcp({ name: 'bad name', transport: 'stdio', command: 'node' }),
      /仅支持/
    );
    await hub.saveMcp({
      name: 'local-fs',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
      env: { LOG_LEVEL: 'info' },
    });
    const snapAdded = await hub.getSnapshot();
    const localFs = snapAdded.mcpServers.find((m) => m.id === 'global:local-fs');
    assert.ok(localFs);
    assert.equal(localFs.transport, 'stdio');
    assert.deepEqual(localFs.args, ['-y', '@modelcontextprotocol/server-filesystem']);

    // Remove global MCP, reject removing plugin MCP
    await assert.rejects(() => hub.removeMcp('plugin:skills-hub:hub'), /插件/);
    const snapRemoved = await hub.removeMcp('global:local-fs');
    assert.equal(snapRemoved.mcpServers.some((m) => m.id === 'global:local-fs'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
