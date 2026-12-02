# 本机试用检查单

这份清单用于验证 Devin++ 是否已经装好，并在 Devin Desktop OTA 后恢复到可用状态。

## 安装后检查

```sh
devinpp doctor
open /Applications/Devin++.app
open http://127.0.0.1:3426
```

期望结果：

- `devinpp doctor` 全部显示 `ok`。
- `/Applications/Devin++.app` 能打开 Devin Desktop。
- Web 控制台左上角显示 daemon 已连接。
- Desktop 顶部出现 Devin++ 状态条。

## 核心行为检查

1. **用量页**：本地 session 显示真实 token、TPS、压缩状态和上下文健康；没有数据源的字段显示空值，不显示推断数字。
2. **session 卡片**：watch 中的 session 显示 watcher 运行时间；未 watch 的 session 只显示 ledger 历史。
3. **限流救援**：session 撞到免费模型限流后进入队列，先 probe，再按 reset 和优先级续跑。
4. **云端对账**：组织周额度和官方 billable ACU 可见；免费或未结算 session 为 0 时明确标注。
5. **Desktop 注入**：排队、倒计时、续跑中和恢复完成状态直接显示在 Desktop 顶部。

## OTA 后恢复

```sh
cd /path/to/devin-desktop-zh && bash install.sh
cd /path/to/devinpp && devinpp setup
devinpp doctor
open /Applications/Devin++.app
```

`install.sh` 和 `devinpp setup` 都应可重复执行。OTA 后中文补丁和 CDP 启动器需要恢复，但用户配置、ledger 和插件不应被删除。

## 发行前验证

```sh
npm run release:check
npm pack
```

`release:check` 必须通过后再试用或分发。`npm pack` 产物不应提交进仓库；只作为本机试用附件分发。

## 诚实边界

- 官方 billable ACU 对免费或未结算 session 可能为 0。
- probe 每次会占用一次最小免费模型调用。
- 高风险 shell 操作不会被自动批准。
- Desktop 手动切到付费模型时，Devin++ 只能提示，不能系统级拦截。
