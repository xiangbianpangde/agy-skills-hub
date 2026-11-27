---
name: skills-hub
description: 打开本地 Skills Hub 可视化管理面板，或在对话中按需开关 AGY / pstack / Codex / .agents 的 Skills、切换场景预设、同步仓库或补充中文翻译。Use for /skills-hub or when managing local AGY skills.
---

# AGY Local Skills Hub

当用户调用 `/skills-hub` 或要求管理本地 Skills 开关、切换预设、同步 `pstack`、排查重复/冲突技能或翻译未翻译技能时使用：

1. **打开可视化面板**：调用 `open_skills_hub` 工具（无必填参数，可直接传 `{}`），面板会在对话或侧边栏中打开。
2. **对话内快速开关或翻译**：调用 `skills_hub_manage` 工具（支持 `summary` / `toggle` / `batch_toggle` / `apply_preset` / `sync_source` / `save_translations` / `doctor`）。
3. **生效说明**：开关通过写入 `~/.gemini/config/skills.json` 无损生效，AGY 下一轮对话自动读取新列表；命令行模式下可运行 `/skills reload` 立即刷新。
