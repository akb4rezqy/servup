// Sign-in, rate limits, two-factor, and WebSocket origin checks against a
// temporary data directory. Run after a build: npm run test:auth
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/dist');
const { totpCode, verifyTotp } = require(path.join(dist, 'totp.js'));
const { WebSocket } = require('ws');
const PASSWORD = 'correct horse battery';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'servup-auth-'));
const dataFile = path.join(dataDir, 'fleetdeck.json');
let child;
let base;
let nextIp = 1;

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
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, DASHBOARD_PASSWORD: PASSWORD },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('server exited early')));
  });
  base = `http://127.0.0.1:${port}`;
}

async function stop() {
  const done = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await done;
}

async function call(route, { body, cookie, ip = `198.51.100.${nextIp++}` } = {}) {
  const response = await fetch(base + route, {
    method: body ? 'POST' : 'GET',
    headers: {
      'x-forwarded-for': ip,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return {
    status: response.status,
    body: await response.json(),
    cookie: response.headers.get('set-cookie')?.split(';')[0],
  };
}
const login = (code, extra) =>
  call('/api/auth/login', { body: { password: PASSWORD, code }, ...extra });
const step = () => Math.floor(Date.now() / 30000);
const saved = () => JSON.parse(fs.readFileSync(dataFile, 'utf8'));
// Forget the used step, so the test need not wait 30 seconds for a new code.
async function rewindCounter() {
  await stop();
  const data = saved();
  data.twoFactor.lastCounter = 0;
  fs.writeFileSync(dataFile, JSON.stringify(data));
  await start();
}

try {
  // RFC 6238 appendix B vectors, last six digits.
  const rfc = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [time, code] of [
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [20000000000, '353130'],
  ]) {
    assert.equal(totpCode(rfc, Math.floor(time / 30)), code);
  }
  const at = 1_000_000 * 30_000;
  for (const [offset, accepted] of [[-2, 0], [-1, 1], [0, 1], [1, 1], [2, 0]]) {
    assert.equal(verifyTotp(rfc, totpCode(rfc, 1_000_000 + offset), 0, at) !== null, !!accepted);
  }

  await start();
  // Password only.
  const first = await login();
  assert.equal(first.status, 200);
  assert.ok(first.cookie);
  const other = await login();

  // Every two-factor route needs a session.
  for (const route of ['setup', 'enable', 'disable', 'recovery-codes']) {
    assert.equal((await call(`/api/auth/2fa/${route}`, { body: {} })).status, 401);
  }
  assert.equal((await call('/api/auth/2fa')).status, 401);

  // Enrolment.
  const cookie = first.cookie;
  const post = (route, body) => call(`/api/auth/2fa/${route}`, { body, cookie });
  assert.equal((await post('setup', { password: 'wrong' })).status, 401);
  assert.equal((await post('enable', { code: '000000' })).status, 409);
  const setup = await post('setup', { password: PASSWORD });
  const { secret, uri } = setup.body;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(new URL(uri).searchParams.get('secret'), secret);
  assert.ok((await login()).cookie, 'an unconfirmed setup must not affect sign-in');
  const wrong = totpCode(secret, step() + 500);
  assert.equal((await post('enable', { code: wrong })).status, 401);
  const code = totpCode(secret, step());
  const enabled = await post('enable', { code: `${code.slice(0, 3)} ${code.slice(3)}` });
  assert.equal(enabled.status, 200);
  const codes = enabled.body.recoveryCodes;
  assert.equal(new Set(codes).size, 10);
  assert.equal((await call('/api/auth/me', { cookie })).status, 200);
  assert.equal((await call('/api/auth/me', { cookie: other.cookie })).status, 401);
  const raw = fs.readFileSync(dataFile, 'utf8');
  assert.ok(!raw.includes(secret) && !codes.some((entry) => raw.includes(entry)));

  // Sign-in now needs the second factor, and says nothing about it when the
  // password is wrong.
  const partial = await login();
  assert.deepEqual(partial.body, { ok: false, twoFactorRequired: true });
  assert.equal(partial.cookie, undefined);
  const badPassword = await call('/api/auth/login', { body: { password: 'wrong', code } });
  assert.deepEqual(badPassword.body, { error: 'Incorrect password' });
  assert.equal((await login(code)).status, 401, 'a used code must not work again');
  assert.equal((await login(wrong)).status, 401);
  await rewindCounter();
  const live = totpCode(secret, step());
  assert.ok((await login(live)).cookie);
  assert.equal((await login(live)).status, 401);

  // Recovery codes work once, in any case and with or without the dash.
  assert.ok((await login(codes[0].toLowerCase().replace('-', ''))).cookie);
  assert.equal((await login(codes[0])).status, 401);
  assert.equal((await call('/api/auth/2fa', { cookie })).body.recoveryCodesLeft, 9);

  // Changing the password keeps two-factor on.
  const change = (currentPassword, newPassword) =>
    call('/api/auth/change-password', { body: { currentPassword, newPassword }, cookie });
  assert.equal((await change(PASSWORD, 'another long password')).status, 200);
  assert.equal((await change('another long password', PASSWORD)).status, 200);
  assert.equal((await login()).body.twoFactorRequired, true);

  // New recovery codes replace the old ones.
  assert.equal((await post('recovery-codes', { password: 'wrong', code: codes[1] })).status, 401);
  const fresh = await post('recovery-codes', { password: PASSWORD, code: codes[1] });
  assert.equal(fresh.body.recoveryCodes.length, 10);
  assert.equal((await login(codes[2])).status, 401);

  // Asking for the code step does not reset an address's failure count.
  for (let i = 0; i < 10; i += 1) {
    await call('/api/auth/login', { body: { password: 'wrong' }, ip: '203.0.113.9' });
    if (i === 5) await login(undefined, { ip: '203.0.113.9' });
  }
  assert.equal((await login(undefined, { ip: '203.0.113.9' })).status, 429);
  assert.equal((await login()).status, 200, 'other addresses are not locked out');

  // Turning it off needs the password and a code.
  assert.equal((await post('disable', { password: PASSWORD, code: wrong })).status, 401);
  assert.equal(
    (await post('disable', { password: PASSWORD, code: fresh.body.recoveryCodes[0] })).status,
    200,
  );
  assert.ok((await login()).cookie);

  // Guessing codes from many addresses hits the shared limit. After a
  // restart, because the failures above count too.
  const again = (await post('setup', { password: PASSWORD })).body.secret;
  const enabledAgain = await post('enable', { code: totpCode(again, step()) });
  assert.equal(enabledAgain.status, 200);
  await rewindCounter();
  const wrongAgain = totpCode(again, step() + 500);
  for (let i = 0; i < 20; i += 1) assert.equal((await login(wrongAgain)).status, 401);
  assert.equal((await login(totpCode(again, step()))).status, 429);

  // Terminal WebSockets: 404 means past auth and origin, no such server.
  const socket = (origin) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws/terminal/none`, {
        headers: { cookie, host: 'panel.example', ...(origin ? { origin } : {}) },
      });
      ws.on('error', () => {});
      ws.on('unexpected-response', (_request, response) => {
        resolve(response.statusCode);
        ws.terminate();
      });
    });
  assert.equal(await socket('https://panel.example'), 404);
  assert.equal(await socket('https://other.example'), 403);

  // Command line reset.
  await stop();
  const reset = spawnSync(process.execPath, [path.join(dist, 'resetTwoFactor.js')], {
    env: { ...process.env, DATA_DIR: dataDir },
    encoding: 'utf8',
  });
  assert.equal(reset.status, 0, reset.stderr);
  assert.equal(saved().twoFactor, null);
  await start();
  assert.ok((await login()).cookie);
  console.log('auth tests passed');
} finally {
  child?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
