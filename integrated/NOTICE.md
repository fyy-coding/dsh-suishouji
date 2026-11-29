# 随手记 · DSH 集成版 2.5.0

上游：coccor/FastCapture，固定在 [b0683e179d2367272e9dfbae955f85dc3ea4af7c](https://github.com/coccor/FastCapture/tree/b0683e179d2367272e9dfbae955f85dc3ea4af7c)。Copyright (c) 2026 Cocioaba Cornel。完整 MIT 许可随包附在 LICENSE。

- 沿用上游图标，移植 `src/notebook/title.rs`、`src/capture/raw.rs`、`src/capture/ulid.rs` 的文件名/标题清洗和单调 ID 算法，及 `src/config/keymap.rs` 的组合键校验思路；上游 Windows CF_HTML SourceURL 的边界用于来源处理，不从内容或前台窗口猜测来源。
- 沿用本项目上一版经测试的离线 Markdown 保存、批次生成与明确确认后发布的核心。2.0 新实现 DSH 插件生命周期、匿名管道、本机原生小窗及插件状态管理。2.1 改为 Enter 保存、Esc 暂存，备注可选，仅主动整理时与原文一同作为输入。2.2 在参考上游 `src/platform/clipboard.rs` 的 PNG/DIB 入口后，为两端重新实现限界解码、原生预览、独占的图片草稿和本地 Markdown 相对嵌图；没有复用上游的文件复制或 AI 附件链。2.2.1 将每次热键采集与显式手动恢复分开，并为旧版已有草稿保留兼容读取。2.3 新增可读时间文件名、同秒去重和基于真实文件名的批量回链；前台保存仍不进入上游 AI 工作队列。2.4 在 DSH 插件设置中新增批量 AI 开关及本地候选数量；不改动笔记格式与原生组件。2.5 的时间范围筛选、库内关联匹配、本地 HTML 审阅和非覆盖归档由本项目实现，并非上游的自动队列。
- 不包含 FastCapture 的 Win32 主程序、联网抓取器、凭据存储，亦不再分发/调用独立 Electron 应用或旧 DSH 桥。DSH 自身与系统组件不包含在包内。Windows 使用系统 .NET Framework、WinForms、User32；macOS 使用 AppKit、Foundation、Carbon。编译工具仅为构建时依赖。
