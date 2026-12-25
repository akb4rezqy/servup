// AI connections and the copilot chat against mock providers, with a
// temporary data directory. Run after a build: npm run test:ai
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mockAi.mjs';

const require = createRequire(import.meta.url);
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/dist');
const { encryptCredential } = require(path.join(dist, 'security.js'));
const PASSWORD = 'correct horse battery';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'servup-ai-'));
const dataFile = path.join(dataDir, 'fleetdeck.json');
const mock = await startMock();
const otherHost = await startMock();
let child;
let base;
let cookie;

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

async function start() {
  const port = await freePort();
  child = spawn(process.execPath, [path.join(dist, 'index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      DASHBOARD_PASSWORD: PASSWORD,
      ANTHROPIC_API_BASE: mock.url,
      OPENAI_API_BASE: `${mock.url}/v1`,
      GEMINI_API_BASE: `${mock.url}/v1`,
      // Must never be used in place of the saved key.
      ANTHROPIC_API_KEY: 'env-key',
      ANTHROPIC_AUTH_TOKEN: 'env-token',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('server exited early')));
  });
  base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  cookie = login.headers.get('set-cookie').split(';')[0];
}

async function stop() {
  const done = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await done;
}

async function call(method, route, body) {
  const response = await fetch(base + route, {
    method,
    headers: { cookie, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}
const settings = (method, route = '', body) => call(method, `/api/settings/ai${route}`, body);
const saved = () => JSON.parse(fs.readFileSync(dataFile, 'utf8'));

async function editData(change) {
  await stop();
  const data = saved();
  change(data);
  fs.writeFileSync(dataFile, JSON.stringify(data));
  await start();
}

async function chat(body, { stopAfter } = {}) {
  const controller = new AbortController();
  const response = await fetch(`${base}/api/servers/s1/copilot/chat`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  if (!response.ok) return { status: response.status, body: await response.json() };
  let raw = '';
  try {
    for await (const chunk of response.body) {
      raw += Buffer.from(chunk).toString();
      if (stopAfter && raw.includes(stopAfter)) controller.abort();
    }
  } catch (err) {
    if (!controller.signal.aborted) throw err;
  }
  const events = raw
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
  return { status: 200, events, last: events.at(-1) };
}

try {
  await start();
  const keyBuffer = fs.readFileSync(path.join(dataDir, 'secret.key'));

  // Upgrading from the single-provider settings keeps provider, key, model,
  // and approval mode.
  await editData((data) => {
    data.ai = {
      baseUrl: `${mock.url}/v1`,
      model: 'plain',
      apiKeyEncrypted: encryptCredential('legacy-key', keyBuffer),
      approvalMode: 'always-ask',
    };
    const now = new Date().toISOString();
    data.servers = [
      {
        id: 's1', name: 'mock-server', host: '127.0.0.1', port: 1, username: 'root',
        authType: 'password', credentialEncrypted: encryptCredential('ssh-secret', keyBuffer),
        hostFingerprint: null, createdAt: now, updatedAt: now,
      },
    ];
  });
  const migrated = (await settings('GET')).body;
  assert.equal(migrated.connections.length, 1);
  const legacy = migrated.connections[0];
  assert.deepEqual(
    [legacy.provider, legacy.name, legacy.baseUrl, legacy.models, legacy.hasKey],
    ['custom', new URL(mock.url).host, `${mock.url}/v1`, ['plain'], true],
  );
  assert.deepEqual(migrated.active, { connectionId: legacy.id, model: 'plain' });
  assert.equal(migrated.approvalMode, 'always-ask');
  assert.equal((await chat({ message: 'hi' })).last.type, 'done');
  assert.equal(mock.requests.at(-1).key, 'legacy-key');
  // The connection id must survive a restart once anything was saved.
  await stop();
  await start();
  assert.deepEqual((await settings('GET')).body, migrated);

  // Validation.
  const models = ['plain', 'proposal', 'cut', 'refuse', 'midfail', 'hang'];
  const add = (body) => settings('POST', '/connections', body);
  for (const body of [
    { provider: 'nope', name: 'x', models, apiKey: 'k' },
    { provider: 'anthropic', name: 'x', models },
    { provider: 'anthropic', name: '', models, apiKey: 'k' },
    { provider: 'anthropic', name: 'x', models: [], apiKey: 'k' },
    { provider: 'custom', name: 'x', models, baseUrl: 'ftp://x' },
    { provider: 'custom', name: 'x', models, baseUrl: 'http://u:p@x' },
  ]) {
    assert.equal((await add(body)).status, 400, JSON.stringify(body));
  }

  // Presets ignore a client-supplied address.
  let state = (
    await add({ provider: 'anthropic', name: 'Claude', models, apiKey: 'claude-key', baseUrl: otherHost.url })
  ).body;
  state = (await add({ provider: 'openai', name: 'OpenAI', models, apiKey: 'openai-key' })).body;
  state = (await add({ provider: 'gemini', name: 'Gemini', models, apiKey: 'gemini-key' })).body;
  const id = (name) => state.connections.find((entry) => entry.name === name).id;
  assert.deepEqual(state.active, migrated.active, 'adding must not switch the model');

  // Listing and testing, with drafts and with the saved key.
  for (const [name, key] of [['Claude', 'claude-key'], ['OpenAI', 'openai-key'], ['Gemini', 'gemini-key']]) {
    const draft = { id: id(name), name, models };
    assert.ok((await settings('POST', '/models', draft)).body.models.includes('plain'), name);
    assert.equal(mock.requests.at(-1).key, key);
    assert.equal((await settings('POST', '/test', { ...draft, model: 'plain' })).status, 200, name);
    const missing = await settings('POST', '/test', { ...draft, model: 'missing' });
    assert.ok(missing.status >= 400 && missing.body.error, name);
    const bad = await settings('POST', '/test', { ...draft, apiKey: 'bad-key-12345', model: 'plain' });
    assert.ok(bad.status >= 400 && !JSON.stringify(bad.body).includes('bad-key-12345'), name);
    assert.notEqual(bad.status, 401, 'a provider 401 must not look like a lost session');
  }

  // Chat goes to the connection named in the request, whatever is active.
  await call('DELETE', '/api/servers/s1/copilot');
  for (const name of ['Claude', 'OpenAI', 'Gemini']) {
    const selection = (model) => ({ connectionId: id(name), model });
    const say = (model, extra) => chat({ message: `ask ${model}`, selection: selection(model) }, extra);
    const plain = await say('plain');
    assert.equal(plain.last.type, 'done', JSON.stringify(plain.last));
    assert.equal(plain.last.message.text, 'Hello from the mock.');
    assert.equal(plain.last.message.model, 'plain');
    const sent = mock.requests.at(-1);
    assert.equal(sent.key, `${name.toLowerCase()}-key`);
    assert.equal(sent.claude, name === 'Claude');
    assert.ok(!JSON.stringify(sent.body).includes('ssh-secret'));

    // always-ask leaves the proposal pending.
    const proposal = await say('proposal');
    assert.deepEqual(proposal.last.message.proposals.map((entry) => entry.command), ['df -h']);
    assert.equal(proposal.last.autoExecuted, 0);

    // Cut off, failed, or declined answers never yield a command.
    await settings('PUT', '', { approvalMode: 'auto-except-destructive' });
    const cut = await say('cut');
    assert.equal(cut.last.type, 'error');
    assert.match(cut.last.error, /length limit/);
    assert.equal(cut.last.message.proposals.length, 0);
    assert.ok(!cut.events.some((event) => event.type === 'proposal'));
    // Continuing after an answer still ends with a user turn for Claude.
    assert.equal((await chat({ continue: true, selection: selection('plain') })).last.type, 'done');
    if (name === 'Claude') {
      const { messages, system } = mock.requests.at(-1).body;
      assert.ok(system.includes('mock-server'));
      assert.equal(messages[0].role, 'user');
      assert.equal(messages.at(-1).role, 'user');
      const refused = await say('refuse');
      assert.equal(refused.last.type, 'error');
      assert.match(refused.last.error, /declined/);
      assert.ok(!JSON.stringify(mock.requests).includes('env-'), 'environment key was sent');
    }
    const failed = await say('midfail');
    assert.equal(failed.last.type, 'error', JSON.stringify(failed.last));
    assert.ok(failed.last.error);
    // The same proposal does run by itself in this mode when complete.
    assert.equal((await say('proposal')).last.autoExecuted, 1);
    await settings('PUT', '', { approvalMode: 'always-ask' });

    // Stop reaches the provider, and the chat is usable again.
    const before = mock.state.aborted;
    await say('hang', { stopAfter: 'mock' });
    for (let i = 0; i < 40 && mock.state.aborted === before; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(mock.state.aborted, before + 1, `${name} stop`);
    assert.equal((await say('plain')).last.type, 'done');
  }

  // Selecting a model.
  assert.equal(
    (await settings('PUT', '', { active: { connectionId: id('Claude'), model: 'nope' } })).status,
    400,
  );
  assert.equal(
    (await settings('PUT', '', { active: { connectionId: 'nope', model: 'plain' } })).status,
    404,
  );
  await settings('PUT', '', { active: { connectionId: id('Claude'), model: 'plain' } });
  await chat({ message: 'default' });
  assert.equal(mock.requests.at(-1).key, 'claude-key');

  // A saved key never goes to another host, from a draft or a saved change.
  const moved = { id: legacy.id, name: 'Moved', models, baseUrl: `${otherHost.url}/v1` };
  await settings('POST', '/models', moved);
  await settings('POST', '/test', { ...moved, model: 'plain' });
  assert.equal(otherHost.requests.length, 2);
  assert.ok(otherHost.requests.every((request) => request.key === ''));
  const edited = (await settings('PUT', `/connections/${legacy.id}`, moved)).body;
  assert.equal(edited.connections.find((entry) => entry.id === legacy.id).hasKey, false);
  // The provider of a saved connection cannot be changed to redirect its key.
  await settings('PUT', `/connections/${id('Claude')}`, {
    provider: 'custom', baseUrl: otherHost.url, name: 'Claude', models: ['proposal'],
  });
  const claude = (await settings('GET')).body;
  assert.equal(claude.connections.find((entry) => entry.name === 'Claude').baseUrl, mock.url);
  assert.deepEqual(claude.active, { connectionId: id('Claude'), model: 'proposal' });

  // Removing the active connection selects nothing rather than another one.
  const removed = (await settings('DELETE', `/connections/${id('Claude')}`)).body;
  assert.equal(removed.active, null);
  assert.equal((await chat({ message: 'x' })).status, 400);
  assert.equal(
    (await chat({ message: 'x', selection: { connectionId: id('Claude'), model: 'plain' } })).status,
    404,
  );

  // Keys never leave the backend or reach the disk in the clear.
  const visible = JSON.stringify([
    (await settings('GET')).body,
    (await call('GET', '/api/servers/s1/copilot')).body,
    (await call('GET', '/api/audit')).body,
    saved(),
  ]);
  for (const key of ['legacy-key', 'claude-key', 'openai-key', 'gemini-key', 'bad-key-12345']) {
    assert.ok(!visible.includes(key), key);
  }
  console.log('AI tests passed');
} finally {
  child?.kill();
  mock.close();
  otherHost.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
