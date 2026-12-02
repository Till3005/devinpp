# Devin++

Devin++ 是 Devin Desktop / Devin CLI 的本地增强控制面。它把用量归因、成本控制、上下文保护、救援队列、插件管理和菜单栏状态集中到一个本地 daemon 与 Web 控制台里。

它不是 Devin 官方产品，也不会绕过 Devin 的权限、计费或安全边界。

## 当前能力

- **成本控制**：watch、救援、队列和 smoke 发送前统一经过 cost-guard；`enforce` 会把 devinpp 驱动的 session 纠回免费模型和 standard speed。
- **用量对账**：本地 append-only ledger 记录 token、TPS、TTFT、cache、完成轮次；云端可见 session 显示官方 per-session ACU、子会话和 quota 历史。
- **上下文保护**：context-guard 在上下文约 70% 时主动执行官方 `/compact`，并通过官方 always-on rule 防止低上下文导致仓促收尾。
- **救援队列**：cooldown 恢复动作持久排队；daemon 到期先用固定 probe session 发送最小 `OK` 探针，确认限流解除后才发送真实救援，仍限流则按 reset 时间重排；多个救援串行发送，并在 backoff 内复用探针结果，避免连续烧探针。
- **Desktop 注入**：通过 CDP 在 Devin Desktop 显示状态条和救援信息。
- **主动提醒**：救援需求、成本风险和额度高位会发送 macOS 通知。
- **插件目录**：一键安装/移除 `devin-pstack` 与 `devin-desktop-zh`，并保留 GitHub/issue 入口。
- **菜单栏**：xbar 插件显示风险与救援状态，并提供受确认保护的动作。

## 安装

要求 macOS、Devin Desktop、Node.js 24 或更高版本。

```sh
git clone <this-repo> devinpp
cd devinpp
./install.sh
```

`install.sh` 会做四件事：

1. 安装 Node 依赖。
2. 安装并启动 launchd daemon。
3. 安装官方 `devinpp-context-guard` 插件和全局 context-pressure rule。
4. 安装 `/Applications/Devin++.app` 启动器。

验证：

```sh
node src/cli.ts doctor
```

Devin Desktop OTA 更新后按这个顺序自愈：

```sh
cd /path/to/devin-desktop-zh && bash install.sh   # 中文补丁存在时重跑；幂等
cd /path/to/devinpp && node src/cli.ts setup      # 重装/修复 daemon、插件、启动器
node src/cli.ts doctor
open /Applications/Devin++.app
```

`/Applications/Devin++.app` 使用编译后的原生 launcher 启动 Devin，并自动带 `--remote-debugging-port=9222`；直接打开原始 Devin.app 不会有 CDP 注入面。

启动带注入能力的 Desktop：

```sh
open -a 'Devin++'
# 或
node src/cli.ts desktop
```

打开控制台：

```text
http://127.0.0.1:3426
```

## 常用命令

```sh
node src/cli.ts doctor                 # 发行版健康检查
node src/cli.ts setup                  # 幂等安装 daemon、context-guard、launcher
node src/cli.ts tui                    # 终端控制面
node src/cli.ts policy                 # 查看成本策略
node src/cli.ts policy --mode=enforce  # 强制免费模型 + standard speed
node src/cli.ts watch <sessionId>      # 观察 session 并记录 ledger
node src/cli.ts compact <sessionId> --yes
node src/cli.ts probe                    # 探针 dry run，不发送
node src/cli.ts probe --yes              # 发送最小 OK 探针
node src/cli.ts queue list
node src/cli.ts plugins list
```

`setup` 会把 `devinpp` shim 安装到第一个可写的 PATH bin 目录（本机通常是 `/opt/homebrew/bin/devinpp`），之后可直接运行 `devinpp doctor`。

## 安全与诚实边界

- `enforce` 不是系统级防火墙。它只能约束 devinpp 驱动的 ACP session；用户在 Desktop 里手动切模型仍只能提示。
- Desktop 注入要求 Devin 以 `--remote-debugging-port=9222` 启动。直接使用原始 Devin.app 启动时没有注入面。
- 云端 automation 的启用/停用通过已登录 Desktop renderer 执行；Devin++ 不保存 webhook secret、prompt 或 actions。
- 官方 spend-report 会创建一个新的 Devin session，因此 Devin++ 不自动触发它。
- context-guard 可以显著减少“上下文恐慌导致烂尾”的触发条件，但不能数学证明模型永远不会误判。
- `devin-desktop-zh` 是官方插件加增量 app patch，不是纯运行时 DOM 翻译；OTA 后可能需要重跑。

## 验证

```sh
npm run verify
npm run release:check
```

`release:check` 包含类型检查、fixture 测试、offline replay 和本机 doctor。真实 ACP 冒烟测试是单独的显式命令：

```sh
node src/cli.ts smoke
node src/cli.ts smoke --yes
```

`smoke --yes` 与 `probe --yes` 只使用 `swe-2-high`、standard speed 和最小 prompt，但仍会占用免费模型 rate limit。到期救援自动 probe 也有同样成本；这是准确调度的必要代价，不是零成本探测。

## 卸载

```sh
./uninstall.sh
```

卸载脚本只移除 launchd daemon。它不会删除配置、ledger、插件或 `/Applications/Devin++.app`，避免误删用户数据。
