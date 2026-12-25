// Runs a built Servup against a temporary data directory.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/dist');
const PASSWORD = 'correct horse battery';

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

export async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export async function startPanel(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'servup-test-'));
  const panel = { dataDir, base: '', cookie: '' };
  let child;
  panel.start = async () => {
    const port = await freePort();
    child = spawn(process.execPath, [path.join(dist, 'index.js')], {
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dataDir,
        DASHBOARD_PASSWORD: PASSWORD,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve);
      child.once('exit', () => reject(new Error('server exited early')));
    });
    panel.base = `http://127.0.0.1:${port}`;
    const login = await fetch(`${panel.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD }),
    });
    panel.cookie = login.headers.get('set-cookie').split(';')[0];
  };
  panel.stop = async () => {
    const done = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await done;
  };
  panel.call = async (method, route, body, cookie = panel.cookie) => {
    const response = await fetch(panel.base + route, {
      method,
      headers: { cookie, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  panel.cleanUp = () => {
    child?.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  await panel.start();
  return panel;
}
