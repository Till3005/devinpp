import { parentPort } from 'node:worker_threads';
import { readPassiveMetrics } from './passive-metrics.ts';
import { readLocalAnalytics } from './analytics.ts';
import { auditDevinStorage } from './hygiene.ts';
import { auditSessionSecrets } from './diagnostics.ts';

const port = parentPort;
if (!port) throw new Error('db-worker must run inside a worker thread');

port.on('message', (message: { id: number; task: string; params: any }) => {
  const { id, task, params } = message;
  try {
    let result: unknown;
    if (task === 'passive-metrics') {
      result = readPassiveMetrics(params.dbPath);
    } else if (task === 'analytics') {
      result = readLocalAnalytics(params.dbPath, { includeSessionBytes: params.includeSessionBytes });
    } else if (task === 'hygiene') {
      result = auditDevinStorage({ shareDir: params.shareDir, logRetentionDays: params.logRetentionDays });
    } else if (task === 'diagnostics-secrets') {
      result = auditSessionSecrets({ dbPath: params.dbPath });
    } else {
      throw new Error(`unknown db worker task: ${task}`);
    }
    port!.postMessage({ id, ok: true, result });
  } catch (error) {
    port!.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});
