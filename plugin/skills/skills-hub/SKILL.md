---
name: skills-hub
description: 打开本地 Skills Hub 可视化管理面板，或在对话中按需开关 AGY / pstack / Codex / .agents 的 Skills、管理全局与插件 MCP 服务、切换场景预设、同步仓库或补充中文翻译。Use for /skills-hub or when managing local AGY skills or MCP servers.
---

# AGY Local Skills Hub

当用户调用 `/skills-hub` 或要求管理本地 Skills 开关、MCP 服务、插件开关、切换预设、同步 `pstack`、排查重复/冲突技能或翻译未翻译技能时使用：

1. **打开可视化面板**：调用 `open_skills_hub` 工具（可传 `{ tab: "mcp" }` 直达 MCP 管理栏，或传 `{}` 打开总览），面板会在对话或侧边栏中打开。
2. **对话内快速开关或管理**：调用 `skills_hub_manage` 工具（支持 `summary` / `toggle` / `batch_toggle` / `apply_preset` / `sync_source` / `save_translations` / `doctor` / `mcp_list` / `mcp_toggle` / `mcp_save` / `mcp_remove`）。
3. **生效说明**：Skills 开关写入 `~/.gemini/config/skills.json`，全局 MCP 开关与配置写入 `~/.gemini/config/mcp_config.json`，AGY 下一轮对话自动读取新配置；命令行模式下可运行 `/skills reload` 立即刷新。
