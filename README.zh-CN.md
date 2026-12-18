<p align="center">
  <img src="design/devinpp-app-icon.png" alt="Devin++ icon" width="96">
</p>

# Devin++

### Devin 的本地成本控制与续跑控制面

Devin++ 是 Devin Desktop / Devin CLI 的本地伴随层。它观测本地 session、归因 token 用量、执行成本策略、等待免费模型限流解除、按优先级恢复中断工作，并在 Devin Desktop 内提供克制的状态层。

它不是 Cognition 官方产品，也不绕过 Devin 的计费、权限、模型限制或速率限制。

[English README](README.md) · [扩展 API](docs/extensions.md) · [运维指南](docs/operations.md)

## 为什么需要它

Devin 的使用成本分散在本地 session、云端 session、automation 和组织额度里；免费模型限流会打断本来健康的开发；长任务需要上下文维护；手动切模型或并行 session 也容易造成额外消耗。Devin++ 把这些放进同一个本地控制面，而不是替代 Devin 或把开发转移到另一个 agent。

## 功能

- **用量归因**：append-only ledger 记录 token、cache、TTFT、TPS、完成回合、压缩轮次和精确 10 分钟 token 压力窗口；官方接口可用时显示 billable ACU；quota 快照按计数变化采样并保留约一天；24 小时窗口内测量周额度消耗速率，并把正向 ACU 增量归因到可见 cloud session，缺失数据不伪造。
- **成本策略**：daemon 发出的 prompt 可约束到允许模型和 standard speed。官方 `devin models list` 目录决定当前哪些模型 ID 免费以及对应上下文窗口；付费或未知 ID 不能保存成免费救援目标。活动回合可通过官方 daemon 下的 `session/load` + `session/cancel` 路径尽量停止。`enforce` 只约束 Devin++ 驱动的 session，手动 Desktop 修改会被提示而不是伪装成已拦截。模型目录里的标价不会被换算成推断的 Devin 实际美元扣费。
- **限流续跑**：中断 session 进入持久优先级队列；发送恢复 prompt 前先做最小 probe，并优先使用 Devin 报告的确切 reset 时间。
- **实验性缓存保温**：opt-in middleware 插件可在估算 prompt cache 过期前，为显式开启、上下文有实际规模的 watched 空闲免费模型 session 排队一条可见的最小 `OK` prompt。默认关闭且按 session 开启，因为保温本身也占用速率份额。
- **上下文维护**：context-guard 在阈值处调用官方 `/compact`，并跟踪压缩后是否继续完成工作。
- **实时生命周期状态**：官方 hook 事件暴露等待回答、等待授权、活动工具、完成状态和陈旧 session lock，不阻塞 Devin。
- **PED 连续性运行时**：可选 hook 侧 continuity capsule 会跨压缩保留 mission、决策、触碰文件、验证状态和 git 证据。Finish Gate 可在 `Stop` 时要求验证命令通过；Safety Shield 可对高风险工具调用 warn/block；doom-loop 检测可识别重复失败和编辑抖动。
- **独立 Review 与 Codemap**：fresh `--agent-type=review` / `--agent-type=codemap` session 不继承作者上下文，独立检查 workspace。review 报告带 severity 统计，也可显式发回原 session 修复。
- **Worktree 舰队与模型 Arena**：同一任务可在隔离 git worktree 中执行，也可让 2–4 个模型从相同 base commit bakeoff。每个 run 保留 branch、patch、diffstat、verify 输出和清理安全证据。
- **存储体检、桌面诊断与 memory/plan vault**：控制台只读审计 Devin 多 GB 本地存储；清理预览只允许 dead-PID lock 和过期普通日志；可检查 `memory/*.md`、`parent_summaries/*.md`，并只读普通非 symlink 的 `~/.devin/plans/*.md`。桌面诊断显示 Devin Desktop v3.17.22 进程 RAM/CPU watchdog、skills 健康与 dry-run-first 坏软链清理、bounded CLI 日志取证，以及显式触发且只返回聚合结果的 sessions.db 凭证扫描。
- **Desktop 集成**：通过随附 launcher 启动 Devin 后，顶部状态层显示上下文、额度、带新鲜度标记的 24 小时云端 ACU 增量、probe、队列、续跑状态、repo/branch 身份、未读状态、ACP/renderer RAM watchdog，并可取消尚未发送的续跑。活跃 session 提供 `排队下轮`，把下一条 prompt 持久排队，而不是和被占用的输入框搏斗。`Cmd+Shift+K` / `Ctrl+Shift+K` 会打开快捷命令层，用于跳转控制台、触发独立 review、fresh handoff、排队下轮、桌面诊断和查看活跃 session。原生 macOS 菜单栏应用也能在 Devin 外显示同一控制面状态。
- **索引历史**：本地 session 支持 FTS5 搜索、可读 transcript、工具活动时间线，以及 Markdown 或 JSON 导出。
- **本地分析**：控制台和 CLI 提供项目、模型、工具、subagent、延迟、finish reason 和存储分析，并支持 CSV 与 Markdown 导出。
- **Session 控制**：控制台可创建本地 session、为 steering 选择模型、回答交互问题和权限请求、重命名 session、标记未读/已读、在确认和 best-effort transcript 备份后删除 session、查看关联 plan，并在回合关闭时释放 ownership。
- **手机伴随**：可选 Tailscale 或私有局域网桥向已配对设备提供响应式控制台。配对使用一次性二维码链接和 scoped device token。
- **云端预算可见性**：控制台对账可见 cloud session、组织额度、24 小时云端 ACU 增量和启用的 automations；启停操作需要确认。
- **本地提醒**：macOS notification 和可选 webhook 提醒救援需求、限流等待、恢复完成、高 token 速度和重要成本风险。

## 快速开始

要求 macOS、Devin Desktop、Node.js 24 或更高版本。运行时已在本机 macOS 验证；Windows 物理运行时尚未实测。

```sh
git clone https://github.com/Till3005/devinpp.git
cd devinpp
./install.sh
```

验证：

```sh
devinpp doctor
open /Applications/Devin++.app
open http://127.0.0.1:3426
```

`install.sh` 会安装依赖、配置 launchd daemon、安装 context-guard 插件，并构建原生 `Devin++.app` launcher。launcher 会带本地调试端口启动 Devin Desktop，用于可选的 Desktop 状态层。

Devin Desktop OTA 后重跑幂等安装：

```sh
devinpp setup
devinpp doctor
```

如果你同时使用独立的 `devin-desktop-zh` 补丁，先重跑那个项目的 installer，再运行 `devinpp setup`。

## 常用命令

```sh
devinpp tui                     # 终端控制面
devinpp policy                  # 查看成本策略
devinpp watch <session-id>      # 记录 session ledger
devinpp queue list              # 查看恢复队列
devinpp queue cancel --all      # 取消尚未发送的恢复 prompt
devinpp probe                   # 查看 probe 会做什么
devinpp probe --yes             # 发送一次最小 probe prompt
devinpp compact <session-id>    # 查看官方压缩命令
devinpp plugins list            # 插件目录
devinpp install-menubar          # 安装原生菜单栏应用
devinpp search devinpp --limit=5 # 搜索本地 session 历史
devinpp export <session-id>      # 导出可读 transcript
devinpp analytics --storage      # 查看本地索引存储
devinpp ped                      # 查看 PED 策略和 capsules
devinpp gate list                # 查看 finish gates
devinpp chain <session-id> ...   # 追加一个有序 chain step
devinpp handoff <session-id>     # 打印 fresh-session handoff brief
devinpp review .                 # 同步运行独立 review
devinpp codemap .                # 生成独立 codemap
devinpp fleet list               # 查看 worktree fleet runs
devinpp hygiene                  # 只读 Devin 存储审计
devinpp memory list              # 查看 Devin memory vault
devinpp diagnostics [--json]     # 进程、skills、日志诊断
devinpp skills-audit [--clean --yes] # 审计或删除 dangling skill symlink
devinpp secrets-audit [--json]   # 仅聚合输出的凭证形状审计
devinpp plans list               # 只读浏览 ~/.devin/plans
devinpp unread <session-id> on   # 标记 session 未读
devinpp rename <session-id> ...  # 通过官方 ACP 重命名
devinpp rm-session <id> --yes    # 确认后删除本地 session
devinpp new --cwd=. --prompt=x   # dry-run 本地 session 创建
devinpp remote status            # 查看远程伴随状态
```

多数会改变状态的命令默认 dry run，需要显式 `--yes`。probe 和 smoke 只发送最小免费模型 prompt，但仍会占用一次免费模型请求。

## 工作方式

Devin++ 在 `127.0.0.1:3426` 运行一个本地 daemon。daemon 统一管理 append-only ledger、恢复队列、probe 状态、通知状态和 middleware 生命周期。Web 控制台、CLI、xbar 插件、菜单栏应用和 Desktop 状态层都是这个状态源的薄客户端。FTS5 搜索和 transcript 读取以只读方式使用本地 session 数据库。交互 prompt 使用不透明 broker handle，并在服务端再次校验；浏览器侧只有控制台自身或注入的 Desktop 客户端能读取本地 daemon 数据。API 接受的 session id 在用于 ledger、导出或 watcher 文件路径前会做字符边界校验。

Desktop 集成是运行时增强，核心功能不依赖修改 Devin Desktop；中文本地化补丁是独立项目。云端数据在可用时通过已登录 Desktop renderer 读取，并带时间戳缓存在本地。

## 安全与边界

- 成本 enforce 不是系统防火墙；它覆盖 Devin++ 驱动的 session，手动 Desktop 漂移只能提示。`session/cancel` 只能尽量停止后续生成，需要官方 daemon mode，已消耗 token 不会退回。因为取消是连接/session 作用域，Devin++ 会先通过 daemon load 对应 session 再取消。
- 缓存保温是实验能力且不可能完全隐身：ACP 没有纯 cache ping，保温必然是真实可见 prompt。它可能减少缓存重建，也可能在不再继续的 session 上浪费速率份额。
- probe 成功只代表探测时刻可用，下一个 prompt 仍可能撞到供应商限流。
- 自动权限批准只覆盖常规开发工具调用；高风险命令会拒绝或留给人处理。
- compaction 能降低上下文压力导致烂尾的触发条件，不能数学保证所有未来长任务行为正确。
- 免费或未结算 session 的官方 billable ACU 可能为 0；Devin++ 会明确标注它是 billable ACU，而不是总用量。
- token 压力提醒是产品启发式阈值：10 分钟 total 100k 或 output 4k 触发 warning，total 250k 或 output 10k 触发 critical；它们不是厂商公布的 quota 限制。
- 远程伴随默认关闭。它只绑定 Tailscale 或 RFC1918 私有地址，使用一次性过期配对链接，只保存 token hash，强制执行 scoped route，并把远程创建限制在 approved workspace。远程桥使用 HTTP；经过 Tailscale 时由 WireGuard 端到端加密，在普通局域网中是明文，因此共享网络优先使用 Tailscale。手机浏览器注册 service worker 需要 HTTPS 或 localhost，但响应式 web app 可以直接通过 Tailscale 或局域网 HTTP 使用。
- 手机伴随可以回答受支持的问题和权限 prompt，也能在授权范围内读取 PED、review 和 fleet 状态；但存储体检、memory vault、策略/门禁管理和 worktree 变更路由永远不对远程桥开放。它不是通用远程管理接口。
- Finish Gate 命令是用户显式配置的本地验证命令，能力本身很强，因此远程桥不能写入。
- 存储清理默认 dry run。实际执行也只删除 dead numeric-PID lock 和过期普通非 symlink 日志；永远不会删除 `sessions.db`、WAL/SHM、summaries、versions、memory 或 credentials。
- Fleet 清理遇到 dirty 或未合并 worktree 默认拒绝，必须显式 force。verify 命令属于本地管理能力，不是远程桥能力。
- 官方客户端目前没有可信的 import、fork-from-turn 或 turn rewind API，所以 Devin++ 不提供这些能力。

## 开发

```sh
npm ci
npm run verify
npm run release:check
npm run bench:local-index
```

`verify` 是 CI 使用的可移植检查。`release:check` 额外运行本机 doctor，要求在安装了 Devin Desktop 的 macOS 上执行。

## License

MIT
