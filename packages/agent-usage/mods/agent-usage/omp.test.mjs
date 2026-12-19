// node --test omp.test.mjs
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
const header = (id, extra = {}) => ({ type: 'session', version: 3, id, timestamp: date(now - 60000), cwd: project, ...extra });
const usage = { input: 12, output: 7, reasoningTokens: 3, cacheRead: 20, cacheWrite: 1, totalTokens: 40, cost: { total: 0.25 } };
const reply = (id, ts = now, u = usage) => ({ type: 'message', id, timestamp: date(ts),
  message: { role: 'assistant', provider: 'anthropic', model: 'claude-demo', usage: u, timestamp: ts } });
const helper = { type: 'model_usage', id: 'abcd1234', timestamp: date(now - 86400000), purpose: 'title-fork', model: 'small', usage };

function homeOf(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-omp-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
function put(home, name, text, agentDir = path.join(home, '.omp', 'agent')) {
  const file = path.join(agentDir, 'sessions', 'demo', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
function run(home, args = [], agentDir = '') {
  return JSON.parse(execFileSync(process.execPath, [collector, '--home', home, '--now', String(now), '--no-devcontainers',
    '--no-state', '--no-rg', ...args], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', PI_CODING_AGENT_DIR: agentDir } }));
}

test('OMP counts output once and charges helper calls without adding a reply or a session on their day', t => {
  const home = homeOf(t);
  const text = jl({ type: 'title', title: 'First' }, header('main'), helper, reply('00000001'),
    { type: 'title_change', title: 'Final' }, { type: 'title_change', title: ' ' });
  put(home, 'main.jsonl', text);
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.agent, r.model, r.n, r.in, r.out, r.cr, r.cw, r.cost]), [
    ['omp', 'small', 0, 12, 7, 20, 1, 0.25], ['omp', 'claude-demo', 1, 12, 7, 20, 1, 0.25],
  ]);
  assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[project, 1]]);
  assert.deepEqual(doc.top.map(s => [s.title, s.n, s.tok, s.cost]), [['Final', 1, 80, 0.5]]);
  assert.deepEqual([doc.took.files, doc.took.bytes], [1, Buffer.byteLength(text)]);
  assert.equal(doc.took.sources.find(s => s.agent === 'omp').files, 1);
});

test('OMP zero cost means no price, even for a Claude model', t => {
  const home = homeOf(t);
  put(home, 'free.jsonl', jl(header('free'), reply('00000001', now, { ...usage, cost: { total: 0 } })));
  const doc = run(home);
  assert.equal(doc.rows[0].cost, null);
  assert.equal(doc.top[0].cost, null);
});

test('nested tasks spend in their own folder but count under the root session and title', t => {
  const home = homeOf(t);
  const root = put(home, 'root.jsonl', jl({ type: 'title', title: 'Root' }, header('main'), reply('00000001')));
  const parent = put(home, 'root/task.jsonl', jl(header('child', { forkTrigger: 'task', parentSession: root })));
  put(home, 'root/task/nested.jsonl', jl(header('leaf', { cwd: '/work/child', forkTrigger: 'task', parentSession: parent }), reply('00000002')));
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.project, r.sub, r.n]), [['/work/child', true, 1], [project, false, 1]]);
  assert.deepEqual(doc.sessions.map(s => [s.project, s.n]), [[project, 1]]);
  assert.deepEqual(doc.top.map(s => [s.sessionId, s.title, s.project, s.sub, s.tok]), [['main', 'Root', project, 0.5, 80]]);
});

test('a missing task parent leaves the task as its own session', t => {
  const home = homeOf(t);
  put(home, 'orphan.jsonl', jl(header('orphan', { forkTrigger: 'task', parentSession: path.join(home, 'missing.jsonl') }), reply('00000001')));
  const doc = run(home);
  assert.equal(doc.rows[0].sub, true);
  assert.equal(doc.top[0].sessionId, 'orphan');
});

test('a fork keeps distinct timestamps with the same short id but not copied usage', t => {
  const home = homeOf(t);
  const first = reply('12345678', now - 10000);
  put(home, 'original.jsonl', jl(header('original'), first, helper));
  put(home, 'fork.jsonl', jl(header('fork', { timestamp: date(now - 5000), cwd: '/work/fork' }), first, helper, reply('12345678')));
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.project, r.n, r.cost]), [[project, 0, 0.25], [project, 1, 0.25], ['/work/fork', 1, 0.25]]);
});

test('a /fork with a parent session stays a session of its own', t => {
  const home = homeOf(t);
  const original = put(home, 'original.jsonl', jl({ type: 'title', title: 'Original' }, header('original'), reply('00000001')));
  put(home, 'fork.jsonl', jl({ type: 'title', title: 'Forked' }, header('fork', { parentSession: original }), reply('00000002')));
  const doc = run(home);
  assert.deepEqual(doc.rows.map(r => [r.sub, r.n]), [[false, 2]]);
  assert.deepEqual(doc.top.map(s => [s.sessionId, s.title, s.n]).sort(), [['fork', 'Forked', 1], ['original', 'Original', 1]]);
});

test('OMP maps its own Herdr worktree to the repository from cwd', t => {
  const home = homeOf(t);
  put(home, 'repo.jsonl', jl(header('repo'), reply('00000001')));
  put(home, 'branch.jsonl', jl(header('branch', { cwd: path.join(home, '.herdr', 'worktrees', 'demo', 'feature') }), reply('00000002')));
  assert.deepEqual(run(home).rows.map(r => [r.project, r.n]), [[project, 2]]);
});

test('--no-omp skips the source and lists it in off', t => {
  const home = homeOf(t);
  put(home, 'main.jsonl', jl(header('main'), reply('00000001')));
  const doc = run(home, ['--no-omp']);
  assert.deepEqual(doc.off, ['omp']);
  assert.deepEqual(doc.rows, []);
  assert.equal(doc.took.files, 0);
});

test('PI_CODING_AGENT_DIR replaces the default directory even with --home', t => {
  const home = homeOf(t), dir = path.join(home, 'custom profile');
  put(home, 'default.jsonl', jl(header('default'), reply('00000001')));
  put(home, 'custom.jsonl', jl(header('custom'), reply('00000002')), dir);
  assert.deepEqual(run(home, [], dir).top.map(s => s.sessionId), ['custom']);
});

test('malformed lines, non-assistant messages and unrelated JSONL do not contribute usage', t => {
  const home = homeOf(t);
  put(home, 'other.jsonl', jl({ type: 'title', title: 'Other' }, reply('00000001')));
  put(home, 'late.jsonl', '{}\n'.repeat(8) + jl(header('late'), reply('00000002')));
  const user = reply('00000003');
  user.message.role = 'user';
  put(home, 'real.jsonl', jl(header('real'), user) + '{"usage":\n' + jl(reply('00000004')));
  assert.deepEqual(run(home).top.map(s => [s.sessionId, s.n]), [['real', 1]]);
});

test('the reducer keeps OMP usage in a separate priced model group', t => {
  const home = homeOf(t);
  put(home, 'main.jsonl', jl(header('main'), reply('00000001')));
  const data = prepare([{ machine: null, doc: run(home) }], now);
  const group = rangeView(data, 'week', null, now, []).byAgent.omp;
  assert.deepEqual([group.T, group.cost], [40, 0.25]);
  assert.deepEqual(group.models.map(m => [m.from, m.id, m.priced]), [['omp', 'claude-demo', true]]);
});
