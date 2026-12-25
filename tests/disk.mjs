// Disk cleanup over a real SSH connection to a mock server. Commands run in
// a shell whose PATH holds only stand-ins and harmless tools, so nothing on
// this machine is cleaned. Run after a build: npm run test:disk
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { dist, startPanel, until } from './panel.mjs';

const require = createRequire(import.meta.url);
const ssh2 = require('ssh2');
const { largestFolders, parseSize } = require(path.join(dist, 'disk.js'));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'servup-disk-'));
const bin = path.join(root, 'bin');
const home = path.join(root, 'home');
const log = path.join(root, 'calls.log');
fs.mkdirSync(bin);
fs.mkdirSync(path.join(home, '.npm/_cacache'), { recursive: true });
fs.mkdirSync(path.join(home, 'keep'));
fs.writeFileSync(path.join(home, '.npm/_cacache/blob'), Buffer.alloc(300_000, 1));
for (const tool of ['sh', 'sed', 'awk', 'du', 'sort', 'tail', 'mktemp', 'cut', 'timeout', 'nice', 'env', 'rm', 'cat', 'sleep']) {
  fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`]).toString().trim(), path.join(bin, tool));
}
const stub = (name, body) =>
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> ${log}\n${body}\n`, { mode: 0o755 });
stub('id', 'echo 1000');
stub('sudo', '[ "$1" = -n ] && shift\nexec "$@"');
stub('df', `free=$(cat ${root}/free)
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/vda1 30000000 26000000 $free 90% /"`);
stub('docker', `case "$1 $2" in
  "system df") echo "Images|1GB (10%)"; echo "Build Cache|8.476GB" ;;
  "images -f") echo abc ;;
  "image inspect") echo 5000000 ;;
  "builder prune") sleep 1; echo 9000000 > ${root}/free ;;
  "image prune") echo "daemon said no" >&2; exit 3 ;;
esac`);
stub('journalctl', '[ "$1" = --disk-usage ] && echo "Archived and active journals take up 526.5M in the file system."; exit 0');
stub('find', 'case "$*" in *-delete*) ;; */var/log*) echo 1000; echo 2500 ;; *) echo 7000 ;; esac');
stub('apt-get', `case "$*" in
  *--assume-no*) echo "After this operation, 9,127 kB disk space will be freed."; exit 1 ;;
  *"-s autoremove"*) cat ${root}/packages ;;
esac
exit 0`);
fs.writeFileSync(path.join(root, 'free'), '3000000');
fs.writeFileSync(path.join(root, 'packages'), 'Remv lp-solve [5.5]\nRemv libabsl [1]\n');
fs.writeFileSync(log, '');
const calls = () => fs.readFileSync(log, 'utf8');

const { private: hostKey } = ssh2.utils.generateKeyPairSync('ed25519');
const sshServer = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
  client.on('error', () => {});
  client.on('authentication', (context) => context.accept());
  client.on('ready', () =>
    client.on('session', (accept) =>
      accept().on('exec', (acceptExec, _reject, info) => {
        const stream = acceptExec();
        const child = spawn('/bin/sh', ['-c', info.command], { env: { PATH: bin, HOME: home } });
        child.stdout.pipe(stream, { end: false });
        child.stderr.pipe(stream.stderr, { end: false });
        child.on('close', (code) => {
          stream.exit(code ?? 1);
          stream.end();
        });
      }),
    ),
  );
});
await new Promise((resolve) => sshServer.listen(0, '127.0.0.1', resolve));

let panel;
try {
  assert.equal(parseSize('8.476GB (100%)', 1000), 8_476_000_000);
  assert.equal(parseSize('9,127 kB', 1000), 9_127_000);
  assert.equal(parseSize('526.5M', 1024), 552_075_264);
  assert.equal(parseSize('0B (0%)', 1000), 0);
  assert.equal(parseSize('', 1000), 0);
  assert.deepEqual(
    largestFolders('100\t/\n90\t/var\n85\t/var/lib\n40\t/var/lib/a\n30\t/var/lib/b\n5\t/etc\njunk').map(
      (entry) => entry.path,
    ),
    ['/var/lib', '/var/lib/a', '/var/lib/b', '/etc'],
  );

  panel = await startPanel();
  const added = await panel.call('POST', '/api/servers', {
    name: 'mock', host: '127.0.0.1', port: sshServer.address().port, username: 'tester',
    authType: 'password', credential: 'x', password: 'x',
  });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const id = (await panel.call('GET', '/api/fleet')).body.servers[0].server.id;
  const route = `/api/servers/${id}/disk`;

  for (const [method, target] of [['GET', ''], ['GET', '/job'], ['GET', '/largest'], ['POST', '/clean']]) {
    assert.equal((await panel.call(method, route + target, null, '')).status, 401);
  }

  const report = (await panel.call('GET', route)).body;
  assert.deepEqual(report.filesystems, [
    { mount: '/', totalBytes: 30000000 * 1024, usedBytes: 26000000 * 1024, freeBytes: 3000000 * 1024 },
  ]);
  const sizes = Object.fromEntries(report.items.map((item) => [item.id, item.bytes]));
  assert.ok(sizes['npm-cache'] >= 300_000);
  delete sizes['npm-cache'];
  assert.deepEqual(sizes, {
    'docker-build': 8_476_000_000,
    'docker-images': 5_000_000,
    journal: 552_075_264 - 100 * 1024 * 1024,
    logs: 3500,
    'apt-cache': 7000,
    'apt-autoremove': 9_127_000,
  });
  const autoremove = report.items.find((item) => item.id === 'apt-autoremove');
  assert.deepEqual(autoremove.packages, ['lp-solve', 'libabsl']);
  assert.ok(
    !/prune|vacuum|-delete|autoremove -y|-y autoremove| clean/.test(calls()),
    'measuring must not clean',
  );

  const clean = (itemId, packages) => panel.call('POST', `${route}/clean`, { itemId, packages });
  const finished = () =>
    until(async () => {
      const { job } = (await panel.call('GET', `${route}/job`)).body;
      return job.state !== 'running' && job;
    }, 'the cleanup to finish');

  assert.equal((await clean('../../etc')).status, 404);
  assert.equal((await clean('docker-build')).body.job.state, 'running');
  assert.equal((await clean('journal')).status, 409, 'one cleanup at a time');
  let job = await finished();
  assert.equal(job.state, 'done', job.error);
  assert.equal(job.freedBytes, 6000000 * 1024);
  assert.match(calls(), /docker builder prune --all --force/);

  await clean('docker-images');
  job = await finished();
  assert.equal(job.state, 'failed');
  assert.equal(job.error, 'daemon said no');

  // Packages are removed only when the list is still the one shown.
  assert.equal((await clean('apt-autoremove')).status, 409);
  assert.equal((await clean('apt-autoremove', ['lp-solve'])).status, 409);
  assert.doesNotMatch(calls(), /-y autoremove/);
  await clean('apt-autoremove', autoremove.packages);
  assert.equal((await finished()).state, 'done');
  assert.match(calls(), /apt-get -o DPkg::Lock::Timeout=60 -y autoremove/);

  for (const [item, command] of [
    ['journal', /sudo -n journalctl --rotate --vacuum-size=100M/],
    ['logs', /sudo -n find \/var\/log -xdev -type f \( -name \*\.gz -o -name \*\.\[0-9\] \) -not -path \/var\/log\/journal\/\* -delete/],
    ['apt-cache', /apt-get -o DPkg::Lock::Timeout=60 clean/],
  ]) {
    await clean(item);
    job = await finished();
    assert.equal(job.state, 'done', `${item}: ${job.error}`);
    assert.match(calls(), command);
  }
  await clean('npm-cache');
  assert.equal((await finished()).state, 'done');
  assert.ok(!fs.existsSync(path.join(home, '.npm/_cacache')));
  assert.ok(fs.existsSync(path.join(home, 'keep')));

  const { body } = await panel.call('GET', '/api/audit');
  assert.ok(JSON.stringify(body).includes('Docker build cache cleaned on mock'));
  console.log('disk tests passed');
} finally {
  panel?.cleanUp();
  sshServer.close();
  fs.rmSync(root, { recursive: true, force: true });
}
// Pooled SSH sockets would keep the mock alive.
process.exit(0);
