#!/usr/bin/env node
import { HubService } from '../core/hub.js';
import type { HubPaths } from '../core/paths.js';

function printHelp() {
  console.log(`AGY Local Skills Hub CLI (skills-hub)

用法:
  skills-hub list [--source <id>] [--enabled] [--disabled] [--json]
  skills-hub on <source:name | name>
  skills-hub off <source:name | name>
  skills-hub preset list
  skills-hub preset apply <presetId>
  skills-hub sync [sourceId]
  skills-hub plugins
  skills-hub mcp <list | on <name> | off <name> | remove <name>> [--json]
  skills-hub budget [--json]
  skills-hub doctor
  skills-hub help

示例:
  skills-hub list --source pstack
  skills-hub on pstack:reframe
  skills-hub off officecli-pptx
  skills-hub preset apply opus-pstack
  skills-hub budget
  skills-hub doctor`);
}

function parseArgs(argv: string[]) {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const [k, v] = arg.slice(2).split('=', 2);
      if (v !== undefined) {
        flags[k] = v;
      } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        flags[k] = argv[++i];
      } else {
        flags[k] = true;
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const overrides: Partial<HubPaths> = {};
  if (typeof flags['state-dir'] === 'string') {
    overrides.hubDataDir = flags['state-dir'];
    overrides.hubStatePath = `${flags['state-dir']}/state.json`;
    overrides.hubSourcesDir = `${flags['state-dir']}/sources`;
  }
  if (typeof flags['skills-json'] === 'string') {
    overrides.agySkillsJsonPath = flags['skills-json'];
  }

  const hub = new HubService(overrides);
  const cmd = positionals[0] || 'help';

  switch (cmd) {
    case 'help':
    case '-h':
    case '--help': {
      printHelp();
      return;
    }

    case 'list': {
      const snap = await hub.getSnapshot();
      let list = snap.skills;
      if (typeof flags.source === 'string') {
        list = list.filter((s) => s.sourceId === flags.source);
      }
      if (flags.enabled === true) {
        list = list.filter((s) => s.enabled);
      } else if (flags.disabled === true) {
        list = list.filter((s) => !s.enabled);
      }

      if (flags.json === true) {
        console.log(JSON.stringify(list, null, 2));
        return;
      }

      console.log(
        `共 ${list.length} 个技能（总启用 ${snap.stats.enabledSkills}/${snap.stats.totalSkills}，估算 ${snap.stats.totalEstimatedTokens} tokens）：\n`
      );
      for (const s of list) {
        const mark = s.enabled ? '[ON ]' : '[OFF]';
        const title = s.zhTitle ? ` - ${s.zhTitle}` : '';
        const extra = [
          s.manualOnly ? '仅/命令' : '',
          s.brokenSymlink ? '坏软链' : '',
          s.builtinCollision ? '内置冲突' : '',
        ]
          .filter(Boolean)
          .join(',');
        console.log(`${mark} ${s.id}${title}${extra ? ` (${extra})` : ''}`);
      }
      return;
    }

    case 'on':
    case 'enable': {
      const target = positionals[1];
      if (!target) throw new Error('请指定要开启的 skill，例如: skills-hub on pstack:reframe');
      const snap = await hub.toggleSkill(target, true);
      console.log(`✅ 已开启 ${target}（当前启用 ${snap.stats.enabledSkills} 个，约 ${snap.stats.totalEstimatedTokens} tokens）。`);
      return;
    }

    case 'off':
    case 'disable': {
      const target = positionals[1];
      if (!target) throw new Error('请指定要关闭的 skill，例如: skills-hub off eli5');
      const snap = await hub.toggleSkill(target, false);
      console.log(`⛔ 已关闭 ${target}（当前启用 ${snap.stats.enabledSkills} 个，约 ${snap.stats.totalEstimatedTokens} tokens）。`);
      return;
    }

    case 'preset': {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const snap = await hub.getSnapshot();
        for (const p of snap.presets) {
          console.log(`- ${p.id}: ${p.zhName}\n  ${p.description}`);
        }
        return;
      }
      if (sub === 'apply') {
        const presetId = positionals[2];
        if (!presetId) throw new Error('请提供预设 ID，例如: skills-hub preset apply opus-pstack');
        const snap = await hub.applyPreset(presetId);
        console.log(
          `✅ 已切换预设 ${presetId}（启用 ${snap.stats.enabledSkills} 个，约 ${snap.stats.totalEstimatedTokens} tokens）。`
        );
        return;
      }
      throw new Error(`未知 preset 子命令: ${sub}`);
    }

    case 'sync': {
      const { snapshot, logs } = await hub.syncSource(positionals[1]);
      for (const line of logs) console.log(line);
      console.log(`✅ 同步完成，当前共 ${snapshot.stats.totalSkills} 个技能。`);
      return;
    }

    case 'plugins': {
      const snap = await hub.getSnapshot();
      for (const p of snap.plugins) {
        const mark = p.disabled ? '[OFF]' : '[ON ]';
        const scope = p.isBuiltin ? '内置' : '用户';
        console.log(
          `${mark} ${p.dir} (${scope}${p.skills.length ? `, skills: ${p.skills.join(',')}` : ''})`
        );
      }
      return;
    }

    case 'mcp': {
      const sub = positionals[1] || 'list';
      if (sub === 'list') {
        const snap = await hub.getSnapshot();
        if (flags.json === true) {
          console.log(JSON.stringify(snap.mcpServers, null, 2));
          return;
        }
        console.log(
          `共 ${snap.stats.totalMcpServers} 个 MCP 服务（已启用 ${snap.stats.enabledMcpServers}，缓存 ${snap.stats.totalMcpTools} 个工具）：\n`
        );
        for (const m of snap.mcpServers) {
          const mark = m.effectiveEnabled ? '[ON ]' : '[OFF]';
          const endpoint = m.transport === 'http' ? m.url : [m.command, ...(m.args ?? [])].join(' ');
          console.log(
            `${mark} ${m.namespacedName} [${m.scope}/${m.transport}] (${m.toolCount} tools, ~${m.estimatedTokens} tokens) ${endpoint ?? ''}`
          );
        }
        return;
      }
      if (sub === 'on' || sub === 'enable') {
        const target = positionals[2];
        if (!target) throw new Error('请指定要启用的 MCP 服务名，例如: skills-hub mcp on chrome-devtools');
        const snap = await hub.toggleMcp(target, true);
        console.log(
          `✅ 已启用 MCP 服务 ${target}（当前启用 ${snap.stats.enabledMcpServers}/${snap.stats.totalMcpServers}）。`
        );
        return;
      }
      if (sub === 'off' || sub === 'disable') {
        const target = positionals[2];
        if (!target) throw new Error('请指定要停用的 MCP 服务名，例如: skills-hub mcp off chrome-devtools');
        const snap = await hub.toggleMcp(target, false);
        console.log(
          `⛔ 已停用 MCP 服务 ${target}（当前启用 ${snap.stats.enabledMcpServers}/${snap.stats.totalMcpServers}）。`
        );
        return;
      }
      if (sub === 'remove' || sub === 'rm') {
        const target = positionals[2];
        if (!target) throw new Error('请指定要删除的全局 MCP 服务名');
        const snap = await hub.removeMcp(target);
        console.log(`🗑️ 已删除全局 MCP 服务 ${target}（剩余 ${snap.stats.totalMcpServers} 个）。`);
        return;
      }
      throw new Error(`未知 mcp 子命令: ${sub}`);
    }

    case 'budget': {
      const snap = await hub.getSnapshot();
      const b = snap.budget;
      if (flags.json === true) {
        console.log(JSON.stringify(b, null, 2));
        return;
      }
      console.log('=== 技能与自定义 Token 预算明细 ===');
      console.log(
        `项目规则：  ${b.rulesTokens.toLocaleString()} / ${b.rulesLimit.toLocaleString()} tokens (${b.rulesPercent}%) [${b.categories.rules.count} 项]`
      );
      console.log(
        `其他自定义项：${b.otherTokens.toLocaleString()} / ${b.otherLimit.toLocaleString()} tokens (${b.otherPercent}%)`
      );
      for (const key of ['rules', 'skills', 'agents', 'mcp'] as const) {
        const cat = b.categories[key];
        console.log(`\n- ${cat.label} (${cat.tokens.toLocaleString()} tokens, ${cat.percent}%, ${cat.count} 项)`);
        for (const item of cat.items) {
          console.log(`    ${String(item.tokens).padStart(5)} tokens (${String(item.percent).padStart(4)}%) | ${item.name} [${item.sourceLabel}]`);
        }
      }
      if (b.manualOnlySkillsCount > 0) {
        console.log(
          `\n注：另有 ${b.manualOnlySkillsCount} 个已启用的 /命令 专用技能（disable-model-invocation: true）平时占 0 tokens。`
        );
      }
      return;
    }

    case 'doctor': {
      const snap = await hub.getSnapshot();
      const b = snap.budget;
      console.log('=== AGY Local Skills Hub 体检报告 ===');
      console.log(`启用技能：${snap.stats.enabledSkills}/${snap.stats.totalSkills}`);
      console.log(
        `预算占用：规则 ${b.rulesTokens}/${b.rulesLimit} (${b.rulesPercent}%) | 其他自定义项 ${b.otherTokens}/${b.otherLimit} (${b.otherPercent}%: 技能 ${b.categories.skills.tokens} / 子代理 ${b.categories.agents.tokens} / MCP ${b.categories.mcp.tokens})`
      );
      console.log(`中文覆盖：${snap.stats.translatedSkills}/${snap.stats.totalSkills}`);
      console.log(`清单路径：${snap.doctor.skillsJsonPath} (${snap.doctor.skillsJsonExists ? '已生效' : '尚未创建，使用默认全开'})`);
      console.log(`\n[关于 ~/.codex/skills]\n${snap.doctor.codexExplanation}`);
      console.log(`\n[热生效机制]\n${snap.doctor.hotReloadNote}`);
      if (snap.doctor.conflicts.length === 0) {
        console.log('\n✅ 未发现冲突或损坏的技能。');
      } else {
        console.log(`\n[诊断发现 ${snap.doctor.conflicts.length} 项]`);
        for (const c of snap.doctor.conflicts) {
          console.log(`- [${c.severity.toUpperCase()}] ${c.title}\n  ${c.detail}`);
        }
      }
      return;
    }

    default:
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('❌', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
