import type { SessionTranscript } from './history.ts';
import type { ProjectUsageRow } from './analytics.ts';

function isoFromSec(value: number | null | undefined) {
  return value != null && Number.isFinite(value) ? new Date(Number(value) * 1000).toISOString() : null;
}

function yamlString(value: unknown) {
  if (value == null) return 'null';
  return JSON.stringify(String(value));
}

function mdEscape(value: unknown) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

export function renderTranscriptMarkdown(transcript: SessionTranscript): string {
  const lines: string[] = [
    '---',
    `session_id: ${yamlString(transcript.sessionId)}`,
    `title: ${yamlString(transcript.title)}`,
    `model: ${yamlString(transcript.model)}`,
    `agent_mode: ${yamlString(transcript.agentMode)}`,
    `working_directory: ${yamlString(transcript.workingDirectory)}`,
    `created_at: ${yamlString(isoFromSec(transcript.createdAt))}`,
    `last_activity_at: ${yamlString(isoFromSec(transcript.lastActivityAt))}`,
    `total_message_nodes: ${transcript.totalMessages}`,
    `exported_messages: ${transcript.messages.length}`,
    '---',
    '',
    `# ${transcript.title || transcript.sessionId}`,
    '',
  ];
  if (transcript.truncated) lines.push(`> This export is bounded. Showing ${transcript.messages.length} logical messages; the database contains ${transcript.totalMessages} message nodes for this session.`, '');
  if (transcript.subagents.length) {
    lines.push('## Subagents', '');
    for (const agent of transcript.subagents) lines.push(`- \`${agent.agentId}\` · chain node ${agent.chainNodeId} · updated ${isoFromSec(agent.updatedAt) ?? 'unknown'}${agent.active ? ' · active' : ''}`);
    lines.push('');
  }
  for (const message of transcript.messages) {
    const at = isoFromSec(message.createdAt) ?? `node ${message.nodeId}`;
    lines.push(`## ${message.role === 'user' ? 'User' : 'Assistant'} — ${at}`, '');
    const meta: string[] = [];
    if (message.model) meta.push(`model ${message.model}`);
    if (message.inputTokens != null) meta.push(`in ${message.inputTokens}`);
    if (message.outputTokens != null) meta.push(`out ${message.outputTokens}`);
    if (message.cacheReadTokens != null) meta.push(`cache ${message.cacheReadTokens}`);
    if (message.ttftMs != null) meta.push(`TTFT ${Math.round(message.ttftMs)}ms`);
    if (message.tps != null) meta.push(`${message.tps.toFixed(1)} tok/s`);
    if (message.finishReason) meta.push(`finish ${message.finishReason}`);
    if (meta.length) lines.push(`<sub>${meta.join(' · ')}</sub>`, '');
    if (message.text) lines.push(message.text, '');
    if (message.thinking) lines.push('<details><summary>Thinking</summary>', '', message.thinking, '', '</details>', '');
    for (const tool of message.tools) {
      const bits = [tool.kind, tool.status, tool.inferenceToolName].filter(Boolean).join(' · ');
      lines.push(`<details><summary>Tool: ${mdEscape(tool.title)} (${bits})</summary>`, '');
      lines.push(`- id: \`${tool.toolCallId}\``);
      if (tool.paths.length) lines.push(`- paths: ${tool.paths.map((path) => `\`${path}\``).join(', ')}`);
      if (tool.commandPreview) lines.push('', '```sh', tool.commandPreview, '```');
      if (tool.outputPreview) lines.push('', '```text', tool.outputPreview, '```');
      if (tool.truncated) lines.push('', '_ truncated _');
      lines.push('', '</details>', '');
    }
  }
  return lines.join('\n').replace(/\n{4,}/g, '\n\n\n');
}

type UsageReportLike = { sessions?: any[]; modelUsage?: any[]; days?: Record<string, any> };

function csvCell(value: unknown) {
  if (value == null) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === 'string' && /^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRows(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function renderUsageCsv(report: UsageReportLike, section: 'sessions' | 'models' | 'days' | 'projects', projects: ProjectUsageRow[] = []): string {
  if (section === 'sessions') {
    return csvRows([
      ['id', 'kind', 'model', 'configured_model', 'turns', 'input', 'output', 'cache'],
      ...(report.sessions ?? []).map((row) => [row.id, row.kind, row.model, row.configuredModel, row.turns, row.input, row.output, row.cache]),
    ]);
  }
  if (section === 'models') {
    return csvRows([
      ['model', 'label', 'free', 'sessions', 'turns', 'input', 'output', 'cache'],
      ...(report.modelUsage ?? []).map((row) => [row.model, row.label, row.free, row.sessions, row.turns, row.input, row.output, row.cache]),
    ]);
  }
  if (section === 'days') {
    return csvRows([
      ['day', 'turns', 'input', 'output', 'cache', 'acu'],
      ...Object.entries(report.days ?? {}).map(([day, row]) => [day, row.turns, row.input, row.output, row.cache, row.acu]),
    ]);
  }
  return csvRows([
    ['project', 'sessions', 'turns', 'input', 'output', 'cache', 'cache_hit_pct', 'subagents', 'last_activity_at', 'models'],
    ...projects.map((row) => [row.project, row.sessions, row.turns, row.inputTokens, row.outputTokens, row.cacheReadTokens, row.cacheHitPct == null ? null : row.cacheHitPct.toFixed(2), row.subagents, isoFromSec(row.lastActivityAt), row.models.join(' ')]),
  ]);
}

function table(headers: string[], rows: unknown[][]) {
  if (!rows.length) return '_No rows._\n';
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(mdEscape).join(' | ')} |`),
  ].join('\n') + '\n';
}

export function renderUsageMarkdown(report: UsageReportLike, projects: ProjectUsageRow[] = []): string {
  const lines = ['# Devin++ Usage Export', ''];
  lines.push('## Models', table(['model', 'label', 'sessions', 'turns', 'input', 'output', 'cache'], (report.modelUsage ?? []).map((row) => [row.model, row.label, row.sessions, row.turns, row.input, row.output, row.cache])));
  lines.push('## Projects', table(['project', 'sessions', 'turns', 'input', 'output', 'cache', 'cache hit %', 'subagents'], projects.map((row) => [row.project, row.sessions, row.turns, row.inputTokens, row.outputTokens, row.cacheReadTokens, row.cacheHitPct == null ? '' : row.cacheHitPct.toFixed(1), row.subagents])));
  lines.push('## Daily Trend', table(['day', 'turns', 'input', 'output', 'cache'], Object.entries(report.days ?? {}).map(([day, row]) => [day, row.turns, row.input, row.output, row.cache])));
  return lines.join('\n');
}
