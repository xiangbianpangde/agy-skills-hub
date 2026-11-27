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
    contents: `export { HubService } from ${JSON.stringify(path.join(root, 'src/core/hub.ts'))};\nexport { parseSkillFrontmatter } from ${JSON.stringify(path.join(root, 'src/shared/frontmatter.ts'))};`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: bundleOut,
});
const { HubService, parseSkillFrontmatter } = await import(pathToFileURL(bundleOut).href);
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
