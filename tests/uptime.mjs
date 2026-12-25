// Website checks against local servers and a mock Telegram API. Run after a
// build: npm run test:uptime
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { dist, startPanel, until } from './panel.mjs';

const { certStage } = createRequire(import.meta.url)(path.join(dist, 'uptime.js'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'servup-uptime-'));
const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));

// A trusted certificate with a day left.
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
  '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
  '-keyout', path.join(root, 'key.pem'), '-out', path.join(root, 'cert.pem'),
], { stdio: 'ignore' });

let answer = 200;
let blip = false;
let hits = 0;
const site = http.createServer((_req, res) => {
  hits += 1;
  if (blip) {
    blip = false;
    return res.destroy();
  }
  res.writeHead(answer, answer === 302 ? { location: '/next' } : {});
  return res.end('ok');
});
const secure = https.createServer(
  { key: fs.readFileSync(path.join(root, 'key.pem')), cert: fs.readFileSync(path.join(root, 'cert.pem')) },
  (_req, res) => res.end('ok'),
);
const messages = [];
let telegramWorks = true;
const telegram = http.createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (telegramWorks) messages.push(JSON.parse(raw).text);
  res.writeHead(telegramWorks ? 200 : 500, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: telegramWorks }));
});
const [sitePort, securePort, telegramPort] = [await listen(site), await listen(secure), await listen(telegram)];
const closed = http.createServer();
const closedPort = await listen(closed);
closed.close();
const siteUrl = `http://127.0.0.1:${sitePort}/`;

let panel;
try {
  const day = 86_400_000;
  const stage = (left, lifetime) => certStage(left * day, lifetime * day, 0);
  assert.deepEqual(
    [stage(30, 90), stage(14, 90), stage(6, 90), stage(2, 90), stage(0.5, 90), stage(5, 6), stage(0.9, 6)],
    [0, 14, 7, 3, 1, 0, 1],
  );

  panel = await startPanel({
    TELEGRAM_API_BASE: `http://127.0.0.1:${telegramPort}`,
    NODE_EXTRA_CA_CERTS: path.join(root, 'cert.pem'),
    UPTIME_POLL_MS: '150',
    UPTIME_RETRY_MS: '30',
    ALERT_COOLDOWN_MS: '700',
  });
  const { call } = panel;
  assert.equal((await call('GET', '/api/sites', null, '')).status, 401);
  assert.deepEqual((await call('GET', '/api/sites')).body, { sites: [], telegram: false });
  const add = (url, name = '') => call('POST', '/api/sites', { url, name });
  for (const url of ['', 'ftp://x', 'http://u:p@x/', 'http://']) {
    assert.equal((await add(url)).status, 400, url);
  }
  assert.equal((await call('PUT', '/api/settings/alerts', {
    botToken: '123456:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '12345', offline: false, cpuEnabled: false, cpuThreshold: 90,
    memoryEnabled: false, memoryThreshold: 90, diskEnabled: false, diskThreshold: 90,
  })).status, 200);

  const created = await add(siteUrl, 'Shop');
  assert.equal(created.status, 201);
  assert.equal(created.body.telegram, true);
  assert.equal((await add(siteUrl)).status, 409);
  const id = created.body.sites[0].id;
  const view = async (siteId = id) =>
    (await call('GET', '/api/sites')).body.sites.find((entry) => entry.id === siteId);
  const status = (wanted, siteId) =>
    until(async () => {
      const entry = await view(siteId);
      return entry.status === wanted && entry;
    }, `status ${wanted}`);
  const message = (pattern) =>
    until(() => messages.find((text) => pattern.test(text)), `message ${pattern}`);

  // Up, including sign-in walls and redirects; a single lost request is not
  // an outage.
  const up = await status('up');
  assert.equal(up.certExpiresAt, null);
  assert.equal(up.uptime.day, 100);
  answer = 403;
  assert.equal((await call('POST', `/api/sites/${id}/check`)).status, 200);
  assert.equal((await view()).status, 'up');
  answer = 200;
  blip = true;
  await until(() => !blip, 'the blip');
  await call('POST', `/api/sites/${id}/check`);
  assert.equal((await view()).status, 'up');
  assert.deepEqual(messages, []);

  // Down: one message, reminders after the cooldown, then recovery.
  answer = 502;
  const down = await status('down');
  assert.equal(down.last.error, 'HTTP 502');
  assert.equal(down.incidents.length, 1);
  await message(/^Servup: site is down\nSite: Shop .*\nProblem: HTTP 502/);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(messages.length, 1);
  await message(/still down/);

  // A restart keeps the outage and does not announce it as new.
  await panel.stop();
  await panel.start();
  await status('down');
  assert.equal(messages.filter((text) => /site is down/.test(text)).length, 1);
  answer = 200;
  const back = await status('up');
  await message(/back up/);
  assert.ok(back.incidents[0].to);
  assert.ok(back.uptime.day > 0 && back.uptime.day < 100);

  // A message Telegram refused is tried again.
  messages.length = 0;
  telegramWorks = false;
  answer = 500;
  await status('down');
  telegramWorks = true;
  await message(/site is down/);

  // Paused sites are left alone, without an all-clear.
  messages.length = 0;
  assert.equal((await call('PUT', `/api/sites/${id}`, { paused: true })).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const before = hits;
  answer = 200;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(hits, before);
  assert.equal((await view()).status, 'paused');
  assert.equal((await call('POST', `/api/sites/${id}/check`)).status, 409);
  await call('PUT', `/api/sites/${id}`, { paused: false });
  await status('up');
  assert.deepEqual(messages, []);

  // Certificates: dates, one expiry notice, and a readable error.
  const cert = (await add(`https://localhost:${securePort}`)).body.sites.at(-1);
  const checked = await status('up', cert.id);
  assert.equal(checked.name, `localhost:${securePort}`);
  assert.ok(checked.certWarning);
  assert.ok(Math.abs(Date.parse(checked.certExpiresAt) - Date.now() - day) < 60_000);
  await message(/SSL certificate expires in 1 day\n/);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(messages.filter((text) => /SSL/.test(text)).length, 1);
  const wrongName = (await add(`https://127.0.0.1:${securePort}`)).body.sites.at(-1);
  assert.equal((await status('down', wrongName.id)).last.error, 'SSL certificate is for another domain');

  // A new address starts a new history.
  const moved = await call('PUT', `/api/sites/${wrongName.id}`, { url: `http://127.0.0.1:${closedPort}` });
  assert.deepEqual(moved.body.sites.at(-1).incidents, []);
  assert.equal((await status('down', wrongName.id)).last.error, 'Connection refused');

  await call('DELETE', `/api/sites/${wrongName.id}`);
  assert.equal((await call('GET', '/api/sites')).body.sites.length, 2);
  const file = JSON.parse(fs.readFileSync(path.join(panel.dataDir, 'uptime.json'), 'utf8'));
  assert.ok(!(wrongName.id in file));
  console.log('uptime tests passed');
} finally {
  panel?.cleanUp();
  for (const server of [site, secure, telegram]) {
    server.closeAllConnections();
    server.close();
  }
  fs.rmSync(root, { recursive: true, force: true });
}
