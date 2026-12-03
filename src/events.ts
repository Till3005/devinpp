export type Json = Record<string, any>;

export interface NormalizedEvent {
  type: 'usage' | 'turn_stats' | 'agent_stopped' | 'error' | 'notification' | 'response' | 'steer_sent' | 'interrupt_sent';
  at: string;
  sessionId?: string;
  method?: string;
  data: Json;
}

export function normalizeRpcLine(line: string, at = new Date().toISOString()): NormalizedEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  let msg: any;
  try { msg = JSON.parse(trimmed.replace(/^<-?\s*/, '')); } catch { return null; }
  const method = msg.method as string | undefined;
  const params = msg.params ?? {};
  const sessionId = params.sessionId ?? params.session_id;
  if (method === 'session/update' && params.update?.sessionUpdate === 'usage_update') {
    return { type: 'usage', at, sessionId, method, data: params.update };
  }
  if (method === '_cognition.ai/turn_stats') return { type: 'turn_stats', at, sessionId, method, data: params };
  if (method === '_cognition.ai/agent_stopped') return { type: 'agent_stopped', at, sessionId, method, data: params };
  if (msg.error) return { type: 'error', at, sessionId, method, data: msg.error };
  if (method) return { type: 'notification', at, sessionId, method, data: params };
  if (msg.result !== undefined) return { type: 'response', at, data: msg.result };
  return null;
}

function dimensionValue(dimensions: any[] | undefined, uid: string) {
  const kind = dimensions?.find((d) => d?.uid === uid)?.kind;
  return kind?.value ?? kind?.CumulativeMetric?.value ?? kind?.Metric?.value;
}

export function usageFrom(event: NormalizedEvent) {
  const meta = event.data?._meta ?? {};
  const dimensions = meta['cognition.ai/responseDimensions'];
  return {
    used: event.data.used,
    size: event.data.size,
    inputTokens: dimensionValue(dimensions, 'input_tokens') ?? meta['cognition.ai/inputTokens'],
    outputTokens: dimensionValue(dimensions, 'output_tokens') ?? meta['cognition.ai/outputTokens'],
    cachedReadTokens: meta['cognition.ai/cachedReadTokens'] ?? dimensionValue(dimensions, 'cached_input_tokens'),
  };
}

export function stoppedStats(event: NormalizedEvent) {
  const s = event.data?.stats ?? {};
  return {
    inputTokens: dimensionValue(s.responseDimensions, 'input_tokens') ?? s.inputTokens,
    outputTokens: dimensionValue(s.responseDimensions, 'output_tokens') ?? s.outputTokens,
    streamOutputTokens: s.outputTokens,
    cachedInputTokens: dimensionValue(s.responseDimensions, 'cached_input_tokens'),
    agentMessages: dimensionValue(s.responseDimensions, 'agent_messages'),
    ttftMs: s.ttftMs,
    tokensPerSec: s.tokensPerSec,
    totalTimeMs: s.totalTimeMs,
    toolCalls: s.toolCalls,
    filesChanged: s.filesChanged,
    commandsRun: s.commandsRun,
    modelLabel: s.modelLabel,
    requestId: s.requestId,
    cause: event.data?.cause,
  };
}
