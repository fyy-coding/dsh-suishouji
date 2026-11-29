# FastCapture 审计：DSH 集成版采用了什么？

固定树：[coccor/FastCapture @ b0683e179d2367272e9dfbae955f85dc3ea4af7c](https://github.com/coccor/FastCapture/tree/b0683e179d2367272e9dfbae955f85dc3ea4af7c)，Rust v0.1.2。MIT 版权归属及保留项见[本版 NOTICE](../integrated/NOTICE.md)及[许可证原文](../integrated/LICENSE)。

| 上游源码和实际职责 | 集成版决定 |
|---|---|
| `src/ui/app.rs`、`src/ui/clipboard_capture.rs`、`src/platform/{clipboard,hotkey}.rs`：隐藏 Win32 托盘窗口和消息循环，系统热键、读取文件/图片/富文本/Unicode 文字及 CF_HTML SourceURL。 | 移除独立托盘、独立入口和常驻队列。Windows 原生小窗按次读取 Unicode 原文及实际可用的 SourceURL，macOS 用 AppKit 字符串和 Carbon 热键。2.2 参照上游的 Win32 PNG/DIB 格式分派，新增两端原生静态图像导入、限界转为 PNG 和独立草稿附件；不读复制的文件，也不跟随图像链接。不生成选区、不监听全局键盘或剪贴板历史。 |
| `src/capture/draft.rs`、`src/ui/capture_box.rs`：保存/恢复本地整份草稿及附件，目录临时写入与交换；可有自动纠错和来源窗口记录。 | 无自动纠错、无前台归因。Host 只维护一份可恢复私有草稿，成功发布后清除；平台层只保留显示所需内存。 |
| `src/capture/submit.rs`、`src/capture/file.rs`：按 ULID 写原始材料与附件，创建 queued Job，交给队列/孤儿扫描。`src/runner/process.rs` 再抓取链接资料、选上下文、调用模型、验证并渲染/更新笔记，失败有退避和暂停。 | 不搬运 submit/runner，不用“空模型”伪造离线：保存直接生成完整 Markdown，仅事后主动批量处理，模型错误与记录解耦。 |
| `src/notebook/title.rs`、`src/capture/{raw,ulid}.rs`、`src/config/keymap.rs`：安全名、首行词、单调 ULID、按键解析等独立规则。 | 逐函数移植或适配为可跨平台测试的 [core](../integrated/lib/core.cjs) 和 [platform](../integrated/lib/platform.cjs)；保留[主要 Rust 参考文件](../vendor/fastcapture/)及边界测试。SVG 直接沿用。不是原 Rust 源码可跨平台编译的声明。 |
| `Cargo.toml`、`build.rs` 依赖 Windows API、WinRT 和 MSVC `rc.exe`。上游 `.github/workflows/ci.yml` 只对 Windows 目标测试、lint、打包；`tests/release_smoke.rs` 检查坏数据 fixture。 | 原编译链/测试不视为 macOS 或集成版的证据。两个原生视图薄适配共用 DSH 的本地保存、配置和模型服务；不移植系统凭据存储，不写自启动，不依赖旧版 Electron 软件。 |

此前独立版的误区是把「不必打开 DSH 窗口」理解成「DSH 整个退出后也要继续」，因而额外分发了 Electron。集成版的边界不同：DSH Host 还是原来的 host，没有 Electron main 的全局热键/原生窗口接口。原生系统组件放进**同一个 DSH 插件包**，仅从 Host 的私有 stdin/stdout 管道启动、回收。它们不能单独启动为产品，不提供网络服务；用户无需安装第二份桌面运行时。停用插件或结束 DSH 后即不再采集。
