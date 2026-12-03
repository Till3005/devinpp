import { readLocalSessions } from '../src/local-sessions.ts';

const dbPath = process.argv[2] ?? `${process.env.HOME}/.local/share/devin/cli/sessions.db`;
const iterations = Number(process.argv[3] ?? 200);
const firstStart = performance.now();
const rows = readLocalSessions(dbPath);
const firstMs = performance.now() - firstStart;
const start = performance.now();
for (let index = 0; index < iterations; index += 1) readLocalSessions(dbPath);
const cachedMs = (performance.now() - start) / iterations;
console.log(JSON.stringify({ dbPath, rows: rows.length, firstMs: Number(firstMs.toFixed(3)), cachedMs: Number(cachedMs.toFixed(5)), iterations }));
