// node --test pi.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepare, rangeView } from './reduce.js';

const collector = fileURLToPath(new URL('./collect.mjs', import.meta.url));
const now = Date.parse('2026-11-24T12:00:00Z');
const date = ms => new Date(ms).toISOString();
const jl = (...items) => items.map(x => JSON.stringify(x)).join('\n') + '\n';
const project = '/work/code/demo';

function homeOf(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-pi-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
function put(home, rel, text) {
  const file = path.join(home, '.pi', 'agent', 'sessions', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
function run(home, args = [], env = {}) {
  return JSON.parse(execFileSync(process.execPath, [collector, '--home', home, '--now', String(now), '--no-devcontainers',
    '--no-state', '--no-rg', ...args], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', ...env } }));
}

const header = (id, extra = {}) => ({ type: 'session', version: 3, id, timestamp: date(now - 3 * 86400000), cwd: project, ...extra });
const usage = { input: 12, output: 7, cacheRead: 20, cacheWrite: 1, totalTokens: 40,
  cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.01, total: 0.32, totalFromProvider: true } };
const reply = (id, ts = now, u = usage, model = 'claude-demo') => ({ type: 'message', id, timestamp: date(ts),
  message: { role: 'assistant', provider: 'litellm', model, usage: u, timestamp: ts } });
const credited = (id, ts, kind, u = usage, model = 'claude-demo', note) => ({ type: 'usage', id, timestamp: date(ts), kind,
  provider: 'litellm', model, usage: u, ...(note ? { note } : {}) });

test('Pi replies count tokens and reported cost; usage entries add usage without a reply', t => {
  const home = homeOf(t);
  put(home, 'demo/one.jsonl', jl(header('one'), reply('00000001', now), credited('00000002', now, 'herdr'),
    { type: 'session_info', name: 'Demo session' }));
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.agent, r.model, r.n, r.in, r.out, r.cr, r.cw, r.cost]), [
    ['pi', 'claude-demo', 1, 24, 14, 40, 2, 0.64],
  ]);
  assert.deepEqual(doc.sessions.map(s => [s.agent, s.project, s.n]), [['pi', project, 1]]);
  assert.deepEqual(doc.top.map(s => [s.title, s.n, s.tok]), [['Demo session', 1, 80]]);
  assert.equal(doc.took.sources.find(s => s.agent === 'pi').files, 1);
});

test('Pi zero cost means no price', t => {
  const home = homeOf(t);
  put(home, 'demo/free.jsonl', jl(header('free'), reply('00000001', now, { ...usage, cost: { total: 0 } })));
  const doc = run(home);
  assert.equal(doc.rows[0].cost, null);
  assert.equal(doc.top[0].cost, null);
});

test('Pi subagent credits count under the parent without adding replies, and child sessions are subagents', t => {
  const home = homeOf(t);
  const parent = put(home, 'demo/root.jsonl', jl(header('root', { title: 'Root' }), reply('00000001'),
    credited('00000002', now, 'subagent', usage, 'claude-demo', '/root/worker')));
  const sub = JSON.stringify(header('child', { parentSession: parent, cwd: '/work/code/sub' }));
  const childFile = put(home, 'demo/root/run-1/run-0/session.jsonl', jl(JSON.parse(sub), reply('00000003', now, usage, 'worker-model')));
  assert.ok(childFile.startsWith(parent.replace(/\.jsonl$/, '')));
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.agent, r.project, r.sub, r.model, r.n]).sort(), [
    ['pi', '/work/code/demo', false, 'claude-demo', 1],
    ['pi', '/work/code/sub', true, 'worker-model', 1],
  ]);
  assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[project, 1]]);
  assert.deepEqual(doc.top.map(s => [s.sessionId, s.title, s.sub]), [['root', 'Root', 0.3333]]);
});

test('a Pi fork beside its parent stays a session of its own, and copied entries before its start are left out', t => {
  const home = homeOf(t);
  const original = put(home, 'demo/original.jsonl', jl(header('original'), reply('00000001', now)));
  put(home, 'demo/fork.jsonl', jl(header('fork', { timestamp: date(now - 1000), parentSession: original }),
    reply('00000001', now - 5000), reply('00000002', now)));
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.sub, r.n]), [[false, 2]]);
  assert.deepEqual(doc.top.map(s => s.sessionId).sort(), ['fork', 'original']);
});

test('--no-pi skips the source and lists it in off', t => {
  const home = homeOf(t);
  put(home, 'demo/a.jsonl', jl(header('a'), reply('00000001', now)));
  const doc = run(home, ['--no-pi']);
  assert.deepEqual(doc.off, ['pi']);
  assert.deepEqual(doc.rows, []);
  assert.equal(doc.took.files, 0);
});

test('Pi usage keeps its own agent group and priced models in the reducer', t => {
  const home = homeOf(t);
  put(home, 'demo/a.jsonl', jl(header('a'), reply('00000001', now)));
  const doc = run(home);
  const data = prepare([{ machine: null, doc }], now);
  const rv = rangeView(data, 'week', null, now, []);
  assert.deepEqual(rv.byAgent.pi.models.map(m => [m.from, m.id, m.priced, m.T]), [['pi', 'claude-demo', true, 40]]);
  assert.equal(Object.hasOwn(rv.byAgent, 'yukon'), false);
});

async function fixtureDatabase() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12) || (major === 23 && minor < 2)) return;
  const emit = process.emitWarning;
  process.emitWarning = function (warning, type, ...args) {
    if ((type?.type ?? type ?? warning?.name) === 'ExperimentalWarning' && /sqlite/i.test(String(warning))) return;
    return emit.call(this, warning, type, ...args);
  };
  try { return (await import('node:sqlite')).DatabaseSync; }
  catch (e) { if (e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw e; }
  finally { process.emitWarning = emit; }
}
const DatabaseSync = await fixtureDatabase();

test('Yukon reads its own opencode.db as a separate agent', t => {
  if (!DatabaseSync) return;
  const home = homeOf(t);
  const file = path.join(home, '.local', 'share', 'yukon', 'opencode.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY, directory TEXT, title TEXT, parent_id TEXT, fork_session_id TEXT, model TEXT, time_created INTEGER, time_updated INTEGER);
      CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, time_created INTEGER, data TEXT);`);
    db.prepare('INSERT INTO session_v2 VALUES(?,?,?,?,?,?,?,?)').run('ses_1', project, 'Yukon one', null, null,
      JSON.stringify({ id: 'fireworks-deepseek-v4.1-flash-1214' }), now - 86400000, now);
    db.prepare('INSERT INTO session_message VALUES(?,?,?,?,?)').run('msg_1', 'ses_1', 'assistant', now,
      JSON.stringify({ model: { id: 'fireworks-deepseek-v4.1-flash-1214' }, tokens: { input: 30, output: 5, reasoning: 2, cache: { read: 80, write: 10 } }, cost: 1.25 }));
  } finally { db.close(); }
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.agent, r.model, r.n, r.in, r.out, r.cr, r.cw, r.cost]), [
    ['yukon', 'fireworks-deepseek-v4.1-flash-1214', 1, 30, 7, 80, 10, 1.25],
  ]);
  assert.deepEqual(doc.sessions.map(s => [s.agent, s.project, s.n]), [['yukon', project, 1]]);
  assert.equal(doc.took.sources.find(s => s.agent === 'yukon').files, 1);
  const data = prepare([{ machine: null, doc }], now);
  assert.equal(rangeView(data, 'week', null, now, []).byAgent.yukon.models[0].id, 'fireworks-deepseek-v4.1-flash-1214');
});

test('--no-yukon skips the source and lists it in off', t => {
  const home = homeOf(t);
  const doc = run(home, ['--no-yukon']);
  assert.deepEqual(doc.off, ['yukon']);
  assert.equal(doc.took.sources.find(s => s.agent === 'yukon'), undefined);
});
