# 随手记 · DSH 桌面插件

把当前剪贴板的文字或图片记进 Obsidian。**只需启动 DSH**，不需要启动 Obsidian。普通保存不经过模型，也不访问网络。

1. 在 DSH 插件管理安装并启用 [2.4.0 安装包](packages/suishouji-dsh-integrated-2.4.0.tgz)。源码 ZIP 不带安装包，可按下方命令生成。Windows 升级时请先停用旧版随手记，再安装新包，以释放正在使用的小窗组件。
2. 在 DSH 输入 `/suishouji vault` 选择已登记的 Obsidian 仓库，或用 `/suishouji settings` 手动选择。默认收件箱 `00-收件箱/随手记`。
3. 复制文字或图片，按 **Windows `Ctrl+Alt+N` / Mac `⌘+Option+N`**。小窗只显示这一次的剪贴板；备注可留空。`Enter` 保存，`Shift+Enter` 换行，`Esc` 暂存。输入 `/suishouji manual` 恢复暂存。

新建文件示例：`2026-11-29 22：10：23 随手记-草稿.md`。为兼容 Windows，时间使用全角冒号。同秒多条从 `-2` 起编号；不会改名旧笔记，也不会因重试覆盖它们。图像另存本地 PNG。若需要 AI，输入 `/suishouji batch`，自己勾选、生成、预览并确认；不会自动发送或整理笔记。

## 配置

- **保存位置和热键**：在 DSH 输入 `/suishouji settings`，可改 Obsidian 仓库、库内收件箱和全局快捷键。路径只需在本机设置，不要提交到 GitHub。
- **批量整理**：在 DSH 插件管理打开「随手记」的插件配置。可以关闭「允许批量 AI 整理」，或把「候选数量」从默认 200 调成 1–200 的整数。这两个选项与仓库、快捷键独立；开启不自动调用模型，关闭也不影响普通保存。每次最多选 6 条；只在明确生成时发送所选原文和备注，可能产生模型费用。

## 源码、构建与验证

- [插件与使用说明](integrated/README.md) · [原生组件源码](integrated/native/) · [可选的 Obsidian 批量合入插件](obsidian-merge/README.md)
- [上游审计](docs/UPSTREAM-INTEGRATED.md) · [各平台验证状态及边界](docs/DSH-INTEGRATED-VALIDATION.md) · [本地集成测试](integration-tests/README.md)
- 在仓库根目录运行 `node --test "integration-tests/*.test.cjs"`（Node 24+）。运行 `python scripts/package-plugin.py`（Python 3.10+）可用随源码附带的三份原生组件重建 `.tgz` 和源码 ZIP，输出至 `dist/`。如需从原生源码重编，在 Windows 使用 `integrated/native/windows/build.ps1`，在 Mac 参阅 [macOS 构建说明](integrated/native/macos/README.md)。
- 适配 DSH Desktop `0.2.2-rc.5`，目标为 Windows 10 22H2/11 x64、macOS 13+ Apple Silicon / Intel。目标平台、构建通过、原生交互实测是三件不同的事，详见验证文档。

## 许可证

在 MIT 授权的 [FastCapture](https://github.com/coccor/FastCapture/tree/b0683e179d2367272e9dfbae955f85dc3ea4af7c) 上改造；保留原作者版权声明。原样沿用、移植与重新实现的范围见 [NOTICE](integrated/NOTICE.md) 和 [MIT 许可证](LICENSE)。
