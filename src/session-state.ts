export type SessionStatus = 'waiting_question' | 'waiting_permission' | 'needs_rescue' | 'working' | 'possibly_active' | 'at_risk' | 'idle' | 'unknown';

export interface SessionFacts {
  lastRole?: string | null;
  lastNodeAt?: number | null;
  nowSec: number;
  watching: boolean;
  lockAlive: boolean;
  alerts?: { kind?: string; at?: string; resetSeconds?: number }[];
  model?: string | null;
  modelFree: boolean;
  tokens?: number | null;
  contextWindow?: number | null;
  stoppedTurns?: number | null;
  inputTokens?: number | null;
  cacheReadTokens?: number | null;
  liveHook?: { state: string; event?: string; toolName?: string | null; toolSummary?: string | null; ageSec?: number } | null;
}

export interface SessionAssessment {
  status: SessionStatus;
  label: string;
  confidence: 'observed' | 'inferred';
  evidence: string[];
  risks: string[];
}

export interface BurnWindowLike {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tokensPerMin: number | null;
  outputTokensPerMin: number | null;
  active: boolean;
}

export interface BurnAssessment {
  level: 'none' | 'warning' | 'critical';
  label: string;
  reasons: string[];
}

export function assessBurnPressure(window: BurnWindowLike | null | undefined, activeSession: boolean): BurnAssessment {
  if (!window || !window.turns || !window.active || !activeSession) return { level: 'none', label: '平稳', reasons: [] };
  const reasons: string[] = [];
  const total = window.totalTokens;
  const output = window.outputTokens;
  if (total >= 250000 || output >= 10000) {
    reasons.unshift(`最近 10 分钟 token 压力 ${total}（output ${output}）达到严重线`);
    return { level: 'critical', label: '高压燃烧', reasons };
  }
  if (total >= 100000 || output >= 4000) reasons.unshift(`最近 10 分钟 token 压力 ${total}（output ${output}）超过预警线`);
  if (!reasons.length) return { level: 'none', label: '平稳', reasons };
  return { level: 'warning', label: '燃烧偏快', reasons };
}

export function assessLocalSession(facts: SessionFacts): SessionAssessment {
  const evidence: string[] = [];
  const risks: string[] = [];
  let structuralRisk = false;
  const ageSec = facts.lastNodeAt ? Math.max(0, facts.nowSec - facts.lastNodeAt) : null;
  const unfinished = facts.lastRole === 'user';

  if (!facts.modelFree) { risks.push('非免费模型'); structuralRisk = true; }
  if (facts.tokens && facts.contextWindow && facts.tokens / facts.contextWindow >= 0.8) { risks.push('上下文超过 80%'); structuralRisk = true; }
  const totalInputTokens = Number(facts.inputTokens ?? 0) + Number(facts.cacheReadTokens ?? 0);
  if ((facts.stoppedTurns ?? 0) >= 2 && totalInputTokens > 1000) {
    const cacheRatio = Number(facts.cacheReadTokens ?? 0) / totalInputTokens;
    if (cacheRatio < 0.2) risks.push(`cache 命中率 ${Math.round(cacheRatio * 100)}% 低于 20%`);
  }

  const cooldown = (facts.alerts ?? []).find((a) => {
    if (a.kind !== 'cooldown' || !a.at || !Number.isFinite(a.resetSeconds)) return false;
    const ageSec = facts.nowSec - Date.parse(a.at) / 1000;
    return ageSec > -60 && ageSec < Number(a.resetSeconds);
  });
  const liveState = facts.liveHook?.state ?? null;
  const waitingOnUser = liveState === 'waiting_question' || liveState === 'waiting_permission';
  if (cooldown) {
    const ageSec = Math.max(0, Math.floor(facts.nowSec - Date.parse(cooldown.at!) / 1000));
    evidence.push(`cooldown 告警 ${ageSec}s 前发生，reset ${cooldown.resetSeconds}s`);
    if (!waitingOnUser) return { status: 'needs_rescue', label: '冷却待救', confidence: 'observed', evidence, risks };
  }

  if (facts.liveHook && liveState && liveState !== 'starting' && liveState !== 'ended') {
    const hookAge = facts.liveHook.ageSec != null ? `，${Math.floor(facts.liveHook.ageSec)}s 前` : '';
    evidence.push(`official hook ${facts.liveHook.event ?? liveState}${hookAge}`);
    if (facts.liveHook.toolName) evidence.push(`tool ${facts.liveHook.toolName}`);
    if (facts.liveHook.toolSummary) evidence.push(facts.liveHook.toolSummary);
    if (liveState === 'waiting_question') return { status: 'waiting_question', label: '等你回答', confidence: 'observed', evidence, risks };
    if (liveState === 'waiting_permission') return { status: 'waiting_permission', label: '等你授权', confidence: 'observed', evidence, risks };
    if (liveState === 'stale') return { status: 'needs_rescue', label: '疑似卡死', confidence: 'observed', evidence, risks };
    if (liveState === 'working') return { status: 'working', label: facts.liveHook.toolName ? `运行中 · ${facts.liveHook.toolName}` : '运行中', confidence: 'observed', evidence, risks };
    if (liveState === 'waiting_input') {
      if (risks.length) return { status: 'at_risk', label: structuralRisk ? '有风险' : '低效风险', confidence: 'observed', evidence, risks };
      return { status: 'idle', label: '本轮完成', confidence: 'observed', evidence, risks };
    }
  }

  if (unfinished) {
    evidence.push('最后一条有效消息是 user');
    if (ageSec !== null) evidence.push(`最后节点 ${Math.floor(ageSec)}s 前`);
    if (facts.lockAlive) evidence.push('外部 ACP lock 进程存活');
    if (facts.watching) evidence.push('devinpp watcher 存活');
    if (ageSec !== null && ageSec < 120 && (facts.lockAlive || facts.watching)) {
      return { status: 'possibly_active', label: '可能在跑', confidence: 'inferred', evidence, risks };
    }
    return { status: 'needs_rescue', label: '未完成回合', confidence: 'inferred', evidence, risks };
  }

  if (facts.lastRole === 'assistant') {
    evidence.push('最后一条有效消息是 assistant');
    if (risks.length) return { status: 'at_risk', label: structuralRisk ? '有风险' : '低效风险', confidence: 'observed', evidence, risks };
    return { status: 'idle', label: '空闲', confidence: 'observed', evidence, risks };
  }

  return { status: 'unknown', label: '状态未知', confidence: 'inferred', evidence: ['sessions.db 中没有可判断的 user/assistant 消息'], risks };
}
