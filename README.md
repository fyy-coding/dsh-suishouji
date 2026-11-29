# 随手记 · DSH 桌面插件

把当前剪贴板的文字或图片记进 Obsidian。**只需启动 DSH**，不需要启动 Obsidian。普通保存不经过模型，也不访问网络。

1. 在 DSH 插件管理安装并启用 [2.5.0 安装包](packages/suishouji-dsh-integrated-2.5.0.tgz)。源码 ZIP 不带安装包，可按下方命令生成。Windows 升级时请先停用旧版随手记，再安装新包，以释放正在使用的小窗组件。
2. 在 DSH 输入 `/suishouji vault` 选择已登记的 Obsidian 仓库，或用 `/suishouji settings` 手动选择。默认收件箱 `00-收件箱/随手记`。
3. 复制文字或图片，按 **Windows `Ctrl+Alt+N` / Mac `⌘+Option+N`**。小窗只显示这一次的剪贴板；备注可留空。`Enter` 保存，`Shift+Enter` 换行，`Esc` 暂存。输入 `/suishouji manual` 恢复暂存。

新建文件示例：`2026-11-29 22：10：23 随手记-草稿.md`。为兼容 Windows，时间使用全角冒号。同秒多条从 `-2` 起编号；不会改名旧笔记，也不会因重试覆盖它们。图像另存本地 PNG。若需要 AI，输入 `/suishouji batch`，自己勾选、生成、预览并确认；不会自动发送或整理笔记。

## 按时间整理到知识库

在 DSH 说 **“整理上周的随手记”**，或输入 `/suishouji organize 2026-11-01 2026-11-29`。按每条摘录创建时记录的当地日期筛选，含首尾两天，不按文件修改时间；不会先截取最近 200 篇再过滤。只想看、不想调用模型，用 `/suishouji preview 上周`。

AI 对范围内适合整理的文字逐条给建议。完成后，默认浏览器打开**本机专用审阅页**：左侧是原文与备注，右侧可修改最终正文、库内目录、项目、标签和要关联的已有笔记。比如把一条实现细节归到已有项目目录，标成 `代码逻辑`；另一条放进个人知识目录，标成 `个人偏好`。勾选并确认后才写入各目录；不勾选的条目不会归档。归档是**新增带来源及关联链接的笔记**，不是移动摘录，也不是改写已有知识页。

模型只收对应摘录的原文和可用于整理的备注；已有知识页的名称与目录只在本机匹配，不读其正文，不送图片、不做 OCR。每条模型请求可能产生费用。运行中可用 `/suishouji review` 查看或重开网页，`/suishouji review stop` 停止后续生成，`/suishouji review close` 结束本次审阅。未确认的建议不在重启后保留。

## 配置

- **保存位置和热键**：在 DSH 输入 `/suishouji settings`，可改 Obsidian 仓库、库内收件箱和全局快捷键。路径只需在本机设置，不要提交到 GitHub。
- **批量整理**：在 DSH 插件管理打开「随手记」的插件配置。可以关闭「允许批量 AI 整理」，或把「候选数量」从默认 200 调成 1–200 的整数。这两个选项与仓库、快捷键独立；开启不自动调用模型，关闭也不影响普通保存。原摘要清单每次最多选 6 条；时间范围整理可一次处理整个范围（不超过该候选上限，超出则要求缩小）。只在明确生成时发送相应原文和备注，可能产生模型费用。

## 源码、构建与验证

- [插件与使用说明](integrated/README.md) · [原生组件源码](integrated/native/) · [可选的 Obsidian 批量合入插件](obsidian-merge/README.md)
- [上游审计](docs/UPSTREAM-INTEGRATED.md) · [各平台验证状态及边界](docs/DSH-INTEGRATED-VALIDATION.md) · [本地集成测试](integration-tests/README.md)
- 在仓库根目录运行 `node --test "integration-tests/*.test.cjs"`（Node 24+）。运行 `python scripts/package-plugin.py`（Python 3.10+）可用随源码附带的三份原生组件重建 `.tgz` 和源码 ZIP，输出至 `dist/`。如需从原生源码重编，在 Windows 使用 `integrated/native/windows/build.ps1`，在 Mac 参阅 [macOS 构建说明](integrated/native/macos/README.md)。
- 适配 DSH Desktop `0.2.2-rc.5`，目标为 Windows 10 22H2/11 x64、macOS 13+ Apple Silicon / Intel。目标平台、构建通过、原生交互实测是三件不同的事，详见验证文档。

## 许可证

在 MIT 授权的 [FastCapture](https://github.com/coccor/FastCapture/tree/b0683e179d2367272e9dfbae955f85dc3ea4af7c) 上改造；保留原作者版权声明。原样沿用、移植与重新实现的范围见 [NOTICE](integrated/NOTICE.md) 和 [MIT 许可证](LICENSE)。
