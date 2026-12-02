# Codex++ 对 Devin++ 的全功能对照与补齐规划

日期：2026-12-02  
方法：只借鉴 Codex++ 的增强方法论和工程质量，不把供应商网关、Key 池或多 Agent 编排照搬进 Devin++。Devin++ 的核心目标是成本控制、用量归因、上下文保护、救援恢复和 Desktop 注入增强。

## 2026-12-03 第二轮刷新

Codex++ 2.9.1 的新增重点仍是供应商路由、请求避震、拓扑/请求日志、多 Agent 接入和拓展生态。Devin++ 不复制供应商/多 Agent 路线；本轮把不冲突且高价值的工程能力补到 Devin++：通用 webhook、版本检查、书签、大库索引性能。请求避震在 Devin++ 中对应的是限流通知读取、倒计时、探针和按优先级续跑，已经更贴近 Devin 免费模型场景。

## 状态定义

- **已有**：Devin++ 已真实实现并至少做过本机验证。
- **部分**：有核心能力，但深度、UX 或生命周期不及 Codex++。
- **缺失**：目前没有，但符合 Devin++ 产品目标，应补齐。
- **不做**：不符合 Devin 架构、会放大成本、依赖未验证私有 API，或与 Devin++ 目标冲突。

## 总览矩阵

| Codex++ 能力 | Devin++ 状态 | 判断 | 计划 |
| --- | --- | --- | --- |
| 桌面应用注入增强 | 已有 | CDP 注入真实可用，状态条和 sidebar footer 已验证 | 继续增强动作密度和状态信息 |
| 用量状态栏：上下文、吞吐、缓存 | 部分 | 已有上下文/模型/额度；TPS、cache 命中和 turn 指标展示不足 | P0 补齐 HUD/Web 指标 |
| 结构化用量历史与归因 | 部分 | 已有 append-only ledger、按天聚合、官方 session ACU 对账、quota 历史 | P0 补 session drilldown、cache/TPS 归因、compaction 状态 |
| 云端 quota / billing 对账 | 已有 | 官方 billing/quota API 已通过 renderer 被动读取 | 保持只读优先，不触发官方 spend-report |
| 成本控制 / 防烧额度 | 已有且是差异化核心 | Codex++ 偏供应商路由，Devin++ 偏 Devin 行为成本控制 | 继续强化为产品主线 |
| 救援队列 / cooldown 恢复 | 已有且是差异化核心 | 持久队列、dueAt、daemon 调度已证 | 补 UI 快捷动作和状态解释 |
| 上下文压缩保护 | 已有且是差异化核心 | 自动 `/compact` + 官方 always-on rule 已证 | P0 把 compaction 状态可见化 |
| 万物皆拓展 / extension host | 部分 | `window.devinPlus` + middleware 已有雏形 | P0 补开发文档、示例、权限边界、热重载说明 |
| 拓展 UI 插槽 | 部分 | statusItems/panels/pages/sessionActions 已有；message action、输入区按钮、slash command 缺失 | P2 再评估输入区/slash，不做 message DOM 深注入 |
| 拓展配置自动生成设置表单 | 缺失 | 目前只能手写 middleware | P1 设计 manifest schema 后实现 |
| 拓展后台进程 / 定时任务 | 部分 | middleware `onTick` 已由 daemon 受控调用；仍不开放任意常驻进程 | P2 增加任务状态可见性和更细调度 |
| 拓展间服务 | 缺失 | 当前没有服务发现 | P2，先证明真实需求再做 |
| 对话造拓展 | 缺失 | 可用 Devin 自己生成，但没有内置流程 | P2，做模板和向导，不做高成本自动闭环 |
| 社区拓展市场 | 部分 | 插件目录已有 pstack/devin-desktop-zh 一键安装 | P2 做成精选目录，不做开放市场 |
| 一键发布拓展 | 缺失 | 不适用当前私有阶段 | 暂缓 |
| 会话列表、导出、删除保护 | 部分 | 有 ledger/export/delete 保护；无撤销删除、批量操作 | P1 做回收站式备份/恢复清单，谨慎验证删除 |
| 会话分页 / 索引修复 | 已有 | 本地 session 查询改成只聚合最新页；5000×40 synthetic benchmark 使用真实同类索引约 5.2ms | 保持 benchmark，后续再大库复测 |
| 轮次回退 | 不做（当前） | Devin ACP 未验证 honest fork/revert API；伪造会造成数据风险 | 只在官方 API 出现后重估 |
| 无损 turn 中 steering | 不做（当前） | 已确认无 honest API；只能排队插话 | 保持明确边界 |
| 输入预测 / 下一步建议 | 不做 | 会额外消耗模型/token，违背成本控制目标 | 不做 |
| 语音输入 | 缺失但低优先 | macOS 权限和 UX 复杂，非成本主线 | P3 或不做 |
| 粘贴修复 | 已有 | Desktop 注入层已实现纯文本降级；20k 以上仍交给 Devin 原生处理 | 保持默认开启，可在设置关闭 |
| 消息书签 | 部分 | 已实现本地 session 书签 API + Web 详情页；不依赖脆弱 DOM，不消耗模型 | P2 再补 transcript/message 精确锚点 |
| 打字特效 / 桌宠 / 皮肤 | 不做 | 与 Devin/Cognition 克制审美和成本目标不一致 | 不做 |
| 托盘快捷面板 | 部分 | xbar 已显示额度、队列/续跑中、探针、风险分层和快捷动作；仍不是 native tray rich panel | P2 native tray 暂缓 |
| 微信/钉钉/飞书/手机审批 | 部分 | 已做通用 webhook，并支持 Slack/企业微信/钉钉/飞书消息格式；approval 仍是通知不是交互审批 | P2 再评估双向审批，不伪造交互 |
| macOS 原生通知 | 已有 | 已真实验证 | 保持 |
| 后台更新 | 部分 | 已实现本地版本 vs 远端 git tag 检查；不自动升级、不要求公开 Release | 发布后再补 Release asset 检查 |
| 多开 / 每供应商隔离实例 | 不做 | Devin Desktop 不是多供应商 CLI 架构 | 不适用 |
| 本地网关、协议转换、Key 池、熔断换上游 | 不做 | ultraplan 明确不做；且不是 Devin 官方架构增强 | 不做 |
| 多账号额度路由 | 不做 | 涉及凭据和供应商计费，不符合当前安全边界 | 不做 |
| Computer Use 共享 | 不做 | 高权限高风险，不是成本控制主线 | 不做 |
| 子 Agent 编排 | 不做（当前默认） | 用户明确要求不要创建子会话；且会放大成本 | 不默认做；用户显式授权时由 Devin 自身能力处理 |
| MCP / Skills / 插件管理 | 部分 | 已接入官方插件安装和规则层 | P1 做健康检查、风险说明和版本可见性 |
| 缓存清理 | 缺失但低优先 | 可能造成数据风险，非成本主线 | P3，只做只读体积统计 |
| Codex 登录身份 / 虚拟账号 | 不做 | Devin 无对应合法增强边界 | 不做 |

## P0 补齐包（本轮执行）

1. **Desktop HUD 快捷动作与更丰富状态条**  
   目标：用户不用理解 daemon/CLI，也能从注入面看到上下文、cache/TPS、风险，并打开正确操作。所有写动作必须确认；不提供伪造 steering。

2. **usage drilldown 与 compaction 状态**  
   目标：把“额度为什么没了”进一步拆到 session/turn 级指标；只显示可溯源数据。

3. **extension developer baseline**  
   目标：把当前 middleware/`window.devinPlus` 从内部机制变成可发行 extension API：文档、示例、生命周期、权限边界、热重载说明。

## P1 补齐包

1. session row action / quick action registry。
2. 本地 session 索引分页与缓存，避免全量扫描。
3. 回收站式删除保护：导出备份可检索、可恢复说明，未验证前不宣传一键恢复。
4. 通用 webhook 通知。secret 只放用户配置，不进仓库。
5. 版本更新检查。先检查本地仓库与 origin/tag 落后关系，公开发布后再检查 Release。
6. 插件健康页：版本、规则数量、风险、是否官方可移除。

## P2 补齐包

1. 输入区粘贴修复和本地 bookmark。
2. extension manifest schema 与自动生成设置表单。
3. 受控后台任务 API，权限默认最小化。
4. 精选 extension catalog，不做开放市场。

## 明确不做

- 供应商网关、协议转换、Key 池、熔断、账号路由。
- 输入预测、下一步建议、自动继续对话等会额外烧模型的功能。
- 桌宠、皮肤、打字特效等与成本/可靠性无关的装饰。
- 未验证私有 API 支撑的 turn rewind、fork、无损 steering。
- 默认创建子会话或后台 Agent 编排。

## 质量原则

- 每个数字必须能溯源；无数据源就不显示。
- 每个写动作必须确认、可恢复或有明确失败边界。
- 注入 UI 必须像 Devin 原生，不做彩色 dashboard chrome。
- 不为了对标而复制功能；只补对 Devin 用户有实际价值的增强。
