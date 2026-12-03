export type ProofStatus = 'pass' | 'warn' | 'fail' | 'unknown';

export interface ProofItem {
  id: string;
  title: string;
  status: ProofStatus;
  evidence: string;
  boundary: string;
}

function fmtAge(at?: string | null) {
  const ms = Date.parse(at ?? '');
  if (!Number.isFinite(ms)) return '未知时间';
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return minutes < 1 ? '刚刚' : `${minutes} 分钟前`;
}

export function buildProofs(input: {
  usageSessions: any[];
  queue: any[];
  probe: any;
  policy: any;
  injectorState?: string;
  cloud?: any;
  service?: { installed?: boolean; running?: boolean };
  notificationKeys?: number;
  cloudActions?: any[];
  exports?: any[];
  ruleLoaded?: boolean | null;
}): ProofItem[] {
  const items: ProofItem[] = [];
  const contextWinner = input.usageSessions
    .filter((s) => (s.context?.postCompactionCompleteTurns ?? 0) > 0)
    .sort((a, b) => (b.context?.postCompactionOutputTokens ?? 0) - (a.context?.postCompactionOutputTokens ?? 0))[0];
  const compacted = input.usageSessions.filter((s) => (s.context?.compactionCompleted ?? 0) > 0);
  items.push({
    id: 'context-guard',
    title: '上下文防烂尾',
    status: contextWinner && (contextWinner.context?.postCompactionOutputTokens ?? 0) >= 100 ? 'pass' : compacted.length ? 'warn' : 'unknown',
    evidence: contextWinner
      ? `${contextWinner.id} 压缩后完成 ${contextWinner.context.postCompactionCompleteTurns} 轮，输出 ${contextWinner.context.postCompactionOutputTokens} tokens`
      : compacted.length
        ? '已有压缩完成记录，但还没有压缩后完成回合'
        : '暂无压缩完成记录',
    boundary: '通过标准：压缩后继续完成非琐碎回合；不是对所有未来任务的数学保证。',
  });

  const withTps = input.usageSessions.filter((s) => Number(s.avgTps) > 0);
  const incomplete = input.usageSessions.filter((s) => s.incompleteCoverage).length;
  items.push({
    id: 'usage-attribution',
    title: '本地 usage/TPS 归因',
    status: withTps.length && !incomplete ? 'pass' : withTps.length ? 'warn' : 'unknown',
    evidence: `${withTps.length}/${input.usageSessions.length} 个 session 有完成回合吞吐；${incomplete} 个仍缺完成回合数据`,
    boundary: '优先 ACP agent_stopped；未 watch 时回退 sessions.db assistant metrics；没有数据来源必须显示空值。',
  });

  const sent = input.queue.filter((q) => q.state === 'sent');
  const provenSent = sent.filter((q) => q.proof?.stopReason === 'end_turn' && Number(q.proof?.outputTokens) > 0);
  items.push({
    id: 'queue-dispatch',
    title: '持久队列/救援派发',
    status: provenSent.length ? 'pass' : sent.length ? 'warn' : input.queue.some((q) => q.state === 'failed') ? 'fail' : 'unknown',
    evidence: provenSent.length
      ? `${provenSent.length}/${sent.length} 条队列项有 end_turn/output 记录；最近 ${provenSent.at(-1)?.id} 输出 ${provenSent.at(-1)?.proof?.outputTokens} tokens`
      : sent.length
        ? `${sent.length} 条队列项标记 sent，但缺少 end_turn/output 记录`
        : input.queue.length
          ? '队列存在但尚无成功派发'
          : '暂无队列项',
    boundary: '通过标准：到期后 prompt 完成 end_turn、产生 output tokens，并把结果写回队列项；不是只标记已发送。',
  });

  const probeState = input.probe?.state;
  items.push({
    id: 'rate-limit-probe',
    title: '限流探针',
    status: probeState === 'available' && input.probe?.proof === 'exact-output-ok' ? 'pass' : probeState === 'limited' ? 'warn' : probeState === 'error' ? 'fail' : 'unknown',
    evidence: input.probe?.at
      ? `${probeState ?? 'unknown'} · ${fmtAge(input.probe.at)}${input.probe?.proof ? ` · ${input.probe.proof}` : ''}${input.probe?.error ? ` · ${input.probe.error}` : ''}`
      : '尚未运行探针',
    boundary: 'available 只在最小 prompt 精确输出 OK 时成立；限流本身也算一次有效探测但会阻止救援。',
  });

  const policyOn = input.policy?.masterSwitch && input.policy?.mode === 'enforce';
  const probeModel = input.probe?.policy?.model;
  const probeSpeed = input.probe?.policy?.speed;
  const probePolicyVerified = input.probe?.proof === 'exact-output-ok'
    && Boolean(probeModel && Array.isArray(input.policy?.allowedModels) && input.policy.allowedModels.includes(probeModel))
    && (!input.policy?.requireStandardSpeed || probeSpeed === 'standard');
  items.push({
    id: 'cost-guard',
    title: '成本控制 enforce',
    status: policyOn && probePolicyVerified ? 'pass' : policyOn ? 'warn' : input.policy?.mode === 'warn' ? 'warn' : 'fail',
    evidence: policyOn
      ? `enforce · 允许模型 ${Array.isArray(input.policy?.allowedModels) ? input.policy.allowedModels.join(',') : '?'}${probePolicyVerified ? ` · probe 实测 ${probeModel}/${probeSpeed ?? 'unknown'}` : ' · 等待 probe 回读模型/速度'}`
      : `当前 mode=${input.policy?.mode ?? 'unknown'}`,
    boundary: '行为证明要求 probe 精确输出 OK，且 probe 状态记录 applyPolicy 回读到的允许模型和 standard speed；手动 Desktop 修改仍只能警告。',
  });

  items.push({
    id: 'desktop-injection',
    title: 'Desktop 注入面',
    status: input.injectorState === 'live' ? 'pass' : input.injectorState === 'stale' || input.injectorState === 'attached' ? 'warn' : 'unknown',
    evidence: `injector=${input.injectorState ?? 'detached'}${input.cloud?.at ? ` · 云端回传 ${fmtAge(input.cloud.at)}` : ''}`,
    boundary: 'pass 要求 CDP Runtime.evaluate 返回 HUD sentinel；仅端口可达不算注入成功。',
  });

  const cloudAgeMs = Date.parse(input.cloud?.quotaAt ?? input.cloud?.at ?? '');
  const cloudFresh = Number.isFinite(cloudAgeMs) && Date.now() - cloudAgeMs < 15 * 60_000;
  items.push({
    id: 'cloud-visibility',
    title: '云端 quota/session 可见性',
    status: cloudFresh && input.cloud?.quota ? 'pass' : input.cloud?.quota ? 'warn' : 'unknown',
    evidence: input.cloud?.at ? `quota=${input.cloud?.quota?.weekly_percentage ?? '?'}% · ${fmtAge(input.cloud.at)} · ${input.cloud?.source === 'official-api' ? 'daemon 官方 API' : 'Desktop 回传'} · 可见 session ${input.cloud?.sessions?.length ?? 0}` : '尚未收到官方云端快照',
    boundary: '只覆盖 sidebar/官方 API 可见对象；隐藏或过期 session 不能伪造归因。',
  });

  items.push({
    id: 'daemon-service',
    title: 'daemon/launchd',
    status: input.service?.running ? 'pass' : input.service?.installed ? 'warn' : 'fail',
    evidence: input.service?.installed ? `installed · running=${Boolean(input.service.running)}` : 'launchd 未安装',
    boundary: 'pass 只表示控制面进程存活；各功能仍看自己的运行信号。',
  });

  items.push({
    id: 'notifications',
    title: '成本/救援系统通知',
    status: (input.notificationKeys ?? 0) > 0 ? 'pass' : 'unknown',
    evidence: (input.notificationKeys ?? 0) > 0 ? `已发送并记录 ${input.notificationKeys} 类通知` : '尚无通知记录',
    boundary: '只有 macOS notification 成功返回后才写入记录；UI 里能看到不算主动通知证明。',
  });

  const doneActions = (input.cloudActions ?? []).filter((a) => a.status === 'done');
  items.push({
    id: 'cloud-write-governance',
    title: 'cloud automation 写治理',
    status: doneActions.length ? 'pass' : (input.cloudActions ?? []).some((a) => a.status === 'failed') ? 'fail' : 'unknown',
    evidence: doneActions.length ? `已有 ${doneActions.length} 条写动作完成` : '尚无完成的云端写动作',
    boundary: '写动作必须经 injected renderer 且响应白名单化；未覆盖官方未暴露的 bots 全量写操作。',
  });

  const validExports = (input.exports ?? []).filter((e) => e.valid);
  items.push({
    id: 'backup-inventory',
    title: '备份/恢复清单',
    status: validExports.length ? 'pass' : (input.exports ?? []).length ? 'fail' : 'unknown',
    evidence: validExports.length ? `${validExports.length} 个有效备份可检索；最新 ${validExports[0].sessionId ?? validExports[0].file}` : (input.exports ?? []).length ? '发现备份但都不可解析/不完整' : '尚无备份',
    boundary: '清单只承诺可检索、可导出；官方无 import/fork API 时不提供一键恢复。',
  });

  if (input.ruleLoaded != null) {
    items.push({
      id: 'native-context-rule',
      title: '官方 context-pressure rule',
      status: input.ruleLoaded ? 'pass' : 'fail',
      evidence: input.ruleLoaded ? '官方 devin rules loader 可读' : '官方 rule loader 不可读',
      boundary: 'loader 可读表示规则会被注入；preserve_on_compaction 的保留效果仍以压缩后继续行为为准。',
    });
  }
  return items;
}
