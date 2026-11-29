# 隔离的 Windows DSH 集成验收

只接受**可信的本机发行 `.tgz`**。这里不启动独立随手记、不使用 Electron DevTools、不读取剪贴板，没有真实模型/网络费用。测试对象是桌面自带的 DSH，而非替代的 Cordis mock。

在项目根目录，以当前普通 Windows 用户运行（Python 3.10+、包含 Node/pnpm 的 DSH Desktop x64）。测试只用 Python 标准库和桌面随附依赖，不需要单独安装 Node、pnpm 或随手记：

```powershell
# 从 DSH 会话运行可自动取 DSH_NODE_EXECUTABLE；普通终端请传 --desktop <DSH Desktop exe绝对路径>。
py -3 -I -S -B integration-tests/windows-profile.py --framework-only
py -3 -I -S -B integration-tests/windows-profile.py --artifact dist/suishouji-dsh-integrated-2.5.0.tgz
```

范围整理另有 `node --test integration-tests/range-e2e.cjs`：使用临时合成笔记、实际本机 HTTP 和人审确认请求，按文件对比写入结果。它不启动真实用户浏览器，也不在个人库运行。下列原生流程还核验实际加载的 `/suishouji review status` 和不合法日期输入，不触发真实范围整理。

验收流程：

1. 新建未切换到用户的 Win32 desktop；整棵测试进程树在独立 Job Object 中。每次只用自动清理的临时目录，包括 `DSH_HOME`、`DSH_PROFILE_DIR`、用户目录、store、测试仓库。宿主只挂官方 Timer、HMR、Commands 与 PluginManager 服务。
2. 从真实 Desktop 以 Node 模式启动 `runProfile`，调用 `pluginManager.installBundle` 安装本地包；使用自带 pnpm，临时配置设为离线、禁止脚本；不手动启用或启动小窗。断言改动 `applied`、Loader 里只有一个该模块且 fiber `active`，并核对实际安装 manifest 中的包名 `@suishouji/dsh-integrated` 与当前源码清单声明的验收版本一致。
3. 校验 OS 查询到的**直属子进程镜像**就是临时 profile 安装包的可执行文件，尚无可见采集窗口。通过 `RegisterHotKey`/`UnregisterHotKey` 验证测试组合注册前可用、启动后被占、关闭后重新可注册。**不发送热键。**
4. 只调 `/suishouji manual`；枚举真实进程的窗体，断言恰好**两行可见 EDIT、零按钮**。空草稿焦点在原文；输入合成原文，按 Tab 到直接可编辑的备注。输入后 Esc 应隐藏；核实尚无 Markdown。`/manual` 重开时两个值皆保留，实际键盘焦点在备注。Shift+Enter 在原生框内产生一个 CRLF 且不保存，再输入第二行。只按一次**无修饰 Enter**：窗体隐藏，只生成一个文件，原文和原文前 `备注：` 围栏内容逐字节匹配（包括 CRLF）。再开空草稿，只填原文，在原文框按 Enter：仅多出一篇，无空备注块。
   - `EM_REPLACESEL` 用于填入已知测试文字；按键为发到已校验 PID/子树/焦点 HWND 的 `PostMessageW(WM_KEYDOWN/WM_KEYUP)`，进入真正的 WinForms 消息循环，不直接调用保存方法、不发送伪造的保存通知。Shift 只通过两个**同在私有 desktop** 的测试线程临时共享的队列和 `SetKeyboardState` 设定；观察到换行后立即恢复并解除共享。不调用 `SendInput`，不读取异步硬件状态。
5. 真实 `setBundleEnabled(false/true)` 停用并重新启用。Python 先用 Win32 核验 helper 的父 PID 与已安装 EXE 路径。测试 Host 再核对自己的同 PID `ChildProcess`、镜像路径和 `--dsh-managed-v1`；只向该子进程的 Host 侧 stdout `Readable` 注入四个固定合成 `open` 帧（图 A、空、不可读、图 B，均为 `origin:'clipboard'`，不是 OS 读取）。不接收任意帧、不改产物；短暂观察该子进程 stdin 上未改写的真实 editor 应答后立即恢复原方法。实际流解析器、状态机、落盘、WinForms 及 `/manual` 均使用发行包实现。
   - 图 A 编辑框内填备注后 Esc 暂存。模拟空和不可读采集，分别断言新 id、画像和字段为空、真实焦点在原文；Esc 未向仓库发布文件。再模拟图 B，必须出现第四个不同 id，仅显示 B 色块、备注为空，焦点在备注。一次 Enter 只发布 B。随后调用真实 `/manual`，必须显示 A 的色块和原备注；再次 Enter 产生另一篇笔记。检查两个相对嵌入分别指向用**各自原 id 和图片 SHA-256** 命名的原封不动的 PNG，A 保存不能改写 B。
   - 像素取证只向已校验的测试子进程 HWND 请求 `PrintWindow(PW_CLIENTONLY)`，读其内存位图中央色带，核对当前图的两个独特色块、排除另一图。不是抓屏，不读写用户剪贴板。
6. 只结束测试 **Host**，独立保留子进程句柄等待其退出并复测热键。Job 直到所有断言结束才关闭，因此不会用 Job 的清理冒充插件自身释放。
7. 再从同一个临时 profile 冷启动，移除 `SUISHOUJI_PLUGIN_TEST_HOME`，验证按照持久化选择/常规配置路径自动恢复。另测插件**行级** `setPluginEnabled(false/true)` 与 DSH `shutdown.shutdown(0)` 正常退出，同样验证原生进程和系统热键。

**2.3.0 已在 Windows 11 x64 的隔离 DSH Desktop 通过上述步骤。** 正式包 145029 字节，SHA-256 `c1bbf791ea7e1417691f7503cfe35a752495ece0c1e8837502bb712b35c2b4ed`；除真实原生编辑、图片切换与重启，还核对了每条笔记的本地时间文件名、属性 ID、命名索引与相对图片链接。未使用用户库。

**以下是 2.2.1 历史发行记录。** 重新冻结后的实包 `141762` 字节，SHA-256 `0c7802844f86d81bf3c4adc3c87a95dc29b0281c21814246236bd5cfbcb5640a`；隔离 profile 实装 Windows EXE 的 SHA-256 `66dc0aabcfca1d71f3b1e9085db1af7705a809d062b1d5d0f05c2eef72e735aa`。真实 DSH `0.2.2-rc.5` / Electron `44.7.0`；文本烟测、A 暂存、空/不可读、B 优先保存、`/manual` 恢复 A 并独立保存，以及步骤 6–7 的退出/冷启/热键释放均通过。更换 `.tgz` 后须复跑，不能引用不同包哈希作为发布凭证。

边界：`--framework-only` 仅证明隔离 DSH 可启动和退出，不是产物验收。此套件不声称验证真实用户按键、剪贴板来源、IME、macOS、小屏视觉效果或实际付费模型。独立 desktop **不是剪贴板隔离**；不得把采集命令改为 `capture` 或默认动作。失败时仅输出测试 profile/进程的诊断，生产 profile 和其他程序不会作为清理目标。
