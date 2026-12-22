# Task 10：Catppuccin 主题配色（后续增强）

## Objective
在保留原生“档案纸”主题的基础上，加入 Catppuccin 官方四风味 Latte / Frappé / Macchiato / Mocha；提供可访问的即时切换入口，并把选择持久化到设置，不改变任何备份、保留或隐私行为。

## Input Docs
`README.md`、`doc/proposal.md`、`doc/high-level-design.md`、`doc/detailed-design.md` §2.1、§10.1、§11、§13；官方色值来源 [catppuccin/catppuccin](https://github.com/catppuccin/catppuccin) 与 [catppuccin/palette/palette.json](https://github.com/catppuccin/palette/blob/main/palette.json)。

## Expected Files
`src/theme.ts`、`src/theme.test.ts`、`src/themes.css`、`src/theme-ui.css`、`src/styles.css`、`src/main.ts`、`src/api.ts`、`src/mock.ts`、`src/types.ts`、`src/settings-model.ts`、`src/views/settings.ts`、`index.html`、`src-tauri/src/{models,store,commands,lib}.rs`、测试与文档。

## Dependencies
首版 0.1.0 已完成（Task 01–09）。

## Implementation Steps
- [x] 读取官方 palette.json，确认四套风味精确 hex。
- [x] `Settings.theme` 默认 `archive`，白名单校验；`set_theme` 仅更新主题并持久化。
- [x] 把组件硬编码颜色纳入 `--t-*` 令牌，生成四风味映射；对 Latte 小字号强调色做对比度加深。
- [x] 侧栏“配色 / THEME”入口 + 可选卡片的模态选择器，选中即保存并应用。
- [x] `index.html` 首帧缓存 + bootstrap 后端权威校正；设置页保存时保留外部已选主题。
- [x] 前端/ Rust 测试、文档与进度记录更新。
- [x] 五主题逐页对比度审计、交互 QA、CI Windows 产物复测。

## Tests And Checks
```powershell
pnpm test
pnpm typecheck
pnpm build
gh run list --repo NoNameLeGo/ai-usage-backup --limit 5
```

## Definition Of Done
- [x] 五套主题均可切换、立即生效、重启持久化；失败回退当前选择。
- [x] 五主题 × 五页面 + 主题选择器可见文本对比度均达到 WCAG AA 阈值。
- [x] 设置页保存不覆盖已选主题；未知主题被后端与 mock 拒绝。
- [x] Windows CI 与便携产物实测记录在 `progress.md`。
