// A stand-in for the Servup panel: made-up data, the same routes and shapes.
// Every write and socket input is appended to requests.log so the UI test can check what the app sent.
const http = require('node:http')
const fs = require('node:fs')
const { WebSocketServer } = require('ws')

const LOG = process.env.MOCK_LOG || 'requests.log'
const note = (text) => fs.appendFileSync(LOG, text + '\n')
const GiB = 1024 ** 3
const now = () => new Date().toISOString()
const ago = (minutes) => new Date(Date.now() - minutes * 60e3).toISOString()
const COOKIE = 'servup_session=mock-session'

const server = { id: 'one', name: 'web-01', host: '203.0.113.10', port: 22, username: 'root', authType: 'key', hasCredential: true, hostFingerprint: 'SHA256:mock' }
const metrics = {
  hostname: 'web-01', os: 'Ubuntu 24.04.1 LTS', kernel: '6.8.0', uptimeSeconds: 1234567, load: [0.42, 0.38, 0.31], cpuCount: 2, cpuPercent: 23.4,
  memoryTotalBytes: 2 * GiB, memoryUsedBytes: 1.55 * GiB, diskTotalBytes: 30 * GiB, diskUsedBytes: 20 * GiB, networkInterface: 'eth0', networkRxBytes: 9e9, networkTxBytes: 4e9,
}
const wave = (i, base, size) => base + size * Math.sin(i / 7) + (size / 3) * Math.sin(i / 2.3)
const entry = { server, status: 'online', metrics, error: null, checkedAt: now(), cpuSparkline: Array.from({ length: 40 }, (_, i) => (i === 12 ? null : wave(i, 30, 15))) }
const broken = { server: { ...server, id: 'two', name: 'db-02', host: '203.0.113.11' }, status: 'offline', metrics: null, error: 'Connection timed out.', checkedAt: now(), cpuSparkline: [] }

const deploy = { id: 'd1', at: ago(90), kind: 'deploy', status: 'success', stage: 'health', commitBefore: null, commitAfter: 'abcdef1234567890', durationMs: 42000, logTail: 'Build finished\nHealth check passed' }
const app = {
  id: 'app1', name: 'Shop API', slug: 'shop-api', sourceType: 'git', repoUrl: 'https://example.com/shop.git', branch: 'main', directory: '/root/apps/shop', composeFile: null,
  buildCommand: 'npm ci', startCommand: 'npm start', port: 3000, domain: 'shop.example.com', healthPath: '/', buildMemoryMb: null, runtimeMemoryMb: 512,
  env: [{ key: 'DATABASE_URL' }], deploys: [deploy, { ...deploy, id: 'd0', commitAfter: '0123456789abcdef', at: ago(900) }], unit: 'fleetdeck-app-shop-api.service', status: 'running', deploying: false,
}
const db = { id: 'db1', name: 'Shop database', engine: 'mysql', host: '127.0.0.1', port: 3306, username: 'shop', database: 'shop', sqlitePath: null, connectionString: false, hasSecret: true, readOnly: false }
const connection = { id: 'ai1', name: 'Claude', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', models: ['model-a', 'model-b'], hasKey: true }
const active = { connectionId: 'ai1', model: 'model-a' }
const ai = { connections: [connection], active, approvalMode: 'auto-readonly' }
const alerts = { configured: true, chatId: '12345', offline: true, cpuEnabled: true, cpuThreshold: 90, memoryEnabled: false, memoryThreshold: 90, diskEnabled: true, diskThreshold: 85 }
let messages = []
let proposal = null
let content = 'server {\n  listen 80;\n}\n'

function history() {
  const count = 120
  const points = Array.from({ length: count }, (_, i) => {
    const down = i >= 70 && i < 76
    return { at: ago((count - i) * 0.5), online: !down, cpu: down ? null : wave(i, 35, 18), memory: down ? null : wave(i, 70, 5), disk: down ? null : 66, load: down ? null : 0.4, rxRate: down ? null : Math.max(0, wave(i, 40000, 30000)), txRate: down ? null : Math.max(0, wave(i + 9, 15000, 9000)) }
  })
  const summary = { min: 12, avg: 35, max: 58 }
  return { from: points[0].at, to: points.at(-1).at, bucketSeconds: 30, points, summary: { cpu: summary, memory: summary, disk: summary }, uptimePercent: 95, downtime: [{ from: points[70].at, to: points[76].at }] }
}

const S = '/api/servers/one/'
const routes = {
  'GET /api/fleet': () => ({ servers: [entry, broken] }),
  'POST /api/servers/test': () => ({ ok: true, fingerprint: 'SHA256:mock', latencyMs: 41 }),
  [`GET ${S}overview`]: () => entry,
  [`GET ${S}metrics/history`]: history,
  [`GET ${S}services`]: () => ({ systemd: [
    { unit: 'nginx.service', load: 'loaded', active: 'active', sub: 'running', description: 'A high performance web server' },
    { unit: 'backup.service', load: 'loaded', active: 'failed', sub: 'failed', description: 'Nightly backup' }],
  screen: [{ pid: 4321, name: 'worker', session: '4321.worker', state: 'Detached' }] }),
  [`POST ${S}services/systemd/nginx.service/action`]: () => ({ ok: true }),
  [`GET ${S}processes`]: () => ({ processes: [{ pid: 812, user: 'root', cpuPercent: 12.5, memoryPercent: 8.1, command: '/usr/sbin/nginx -g daemon off;' }, { pid: 990, user: 'mysql', cpuPercent: 3.2, memoryPercent: 21, command: '/usr/sbin/mysqld' }] }),
  [`GET ${S}ports`]: () => ({ ports: [{ protocol: 'tcp', state: 'LISTEN', address: '0.0.0.0', port: 443, process: 'nginx' }, { protocol: 'tcp', state: 'LISTEN', address: '127.0.0.1', port: 3306, process: 'mysqld' }] }),
  [`GET ${S}docker`]: () => ({ available: true, reason: null, version: '27.3.1', containers: [{ id: 'c1', name: 'shop-redis', image: 'redis:7', status: 'Up 3 days', state: 'running', runningFor: '3 days ago', ports: '6379/tcp' }], images: [{ id: 'i1', repository: 'redis', tag: '7', size: '117MB', createdSince: '5 weeks ago' }] }),
  [`GET ${S}docker/containers/c1/logs`]: () => ({ text: 'Ready to accept connections\n' }),
  [`GET ${S}cron`]: () => ({ entries: [{ id: 'k1', schedule: '0 3 * * *', command: '/root/backup.sh', user: null, source: 'crontab', editable: true }, { id: 'k2', schedule: '17 * * * *', command: 'run-parts /etc/cron.hourly', user: 'root', source: '/etc/crontab', editable: false }] }),
  [`GET ${S}nginx`]: () => ({ available: true, reason: null, version: '1.24.0', sites: [{ id: 'n1', name: 'shop.example.com', path: '/etc/nginx/sites-enabled/shop', serverNames: ['shop.example.com'], listen: ['443 ssl'], root: null, error: null }] }),
  [`POST ${S}nginx/test`]: () => ({ ok: true, output: 'nginx: configuration file /etc/nginx/nginx.conf test is successful' }),
  [`GET ${S}nginx/site`]: () => ({ text: content }),
  [`GET ${S}disk`]: () => ({ filesystems: [{ mount: '/', totalBytes: 30 * GiB, usedBytes: 20 * GiB, freeBytes: 10 * GiB }], items: [{ id: 'apt', label: 'APT cache', description: 'Downloaded package files.', command: 'apt-get clean', bytes: 3e8 }], job: null }),
  [`GET ${S}disk/largest`]: () => ({ folders: [{ path: '/var/lib/docker', bytes: 6 * GiB }] }),
  [`GET ${S}logs/journal`]: () => ({ text: 'Dec 25 10:00:00 web-01 nginx[812]: started\nDec 25 10:00:01 web-01 nginx[812]: ready\n' }),
  [`GET ${S}files`]: (url) => (url.searchParams.get('path') === '/root/apps'
    ? { path: '/root/apps', parent: '/root', entries: [], truncated: false }
    : { path: '/root', parent: '/', truncated: false, entries: [
      { name: 'apps', path: '/root/apps', type: 'directory', size: 4096, modifiedAt: ago(500), permissions: 'drwxr-xr-x', targetIsDirectory: false },
      { name: 'nginx.conf', path: '/root/nginx.conf', type: 'file', size: 26, modifiedAt: ago(50), permissions: '-rw-r--r--', targetIsDirectory: false }] }),
  [`GET ${S}files/content`]: () => ({ path: '/root/nginx.conf', content, size: content.length }),
  [`PUT ${S}files/content`]: (_, body) => { content = body.content; return { ok: true } },
  [`GET ${S}apps`]: () => ({ apps: [app], statusError: null }),
  [`PUT ${S}apps/app1`]: () => ({ app, warning: null }),
  [`POST ${S}apps/app1/deploy`]: () => ({ ok: true }),
  [`POST ${S}apps/app1/action`]: () => ({ ok: true }),
  [`GET ${S}apps/app1/logs`]: () => ({ text: 'Listening on 3000\n' }),
  [`GET ${S}databases`]: () => ({ connections: [db] }),
  [`GET ${S}databases/db1/schemas`]: () => ({ databases: ['shop', 'mysql'], current: 'shop' }),
  [`GET ${S}databases/db1/tables`]: () => ({ tables: [{ name: 'customers', type: 'BASE TABLE' }, { name: 'orders', type: 'BASE TABLE' }] }),
  [`GET ${S}databases/db1/columns`]: () => ({ columns: [{ name: 'id', type: 'int', nullable: false, key: 'PRI' }, { name: 'email', type: 'varchar(191)', nullable: true, key: '' }] }),
  [`GET ${S}databases/db1/rows`]: () => ({ columns: ['id', 'email', 'note'], rows: [[1, 'ada@example.com', null], [2, 'grace@example.com', 'vip']], documents: null, total: 120, page: 1, pageSize: 50 }),
  [`POST ${S}databases/db1/query`]: (_, body) => (/^delete/i.test(body.sql) && !body.confirm
    ? { status: 409, error: 'This statement changes or deletes data.', needsConfirm: true }
    : { columns: ['total'], rows: [[2]], documents: null, rowCount: 1, affectedRows: /^delete/i.test(body.sql) ? 2 : null, truncated: false, statementType: 'SELECT', durationMs: 4 }),
  [`GET ${S}copilot`]: () => ({ messages, connections: [{ id: 'ai1', name: 'Claude', host: 'api.anthropic.com', models: connection.models }], active, approvalMode: 'auto-readonly' }),
  [`POST ${S}copilot/proposals/p1/approve`]: () => {
    proposal.state = 'executed'
    const message = { id: 'm-command', role: 'command', proposalId: 'p1', command: proposal.command, exitCode: 0, output: 'restarted\n', truncated: false, rejected: false, autoRan: false, at: now() }
    messages.push(message)
    return { proposal, message }
  },
  'GET /api/audit': () => ({ entries: [{ id: 'a1', at: ago(5), action: 'auth.login', detail: 'Signed in' }, { id: 'a2', at: ago(60), action: 'app.deploy', detail: 'Shop API on web-01' }] }),
  'GET /api/settings/ai': () => ai,
  'PUT /api/settings/ai': (_, body) => Object.assign(ai, body),
  'POST /api/settings/ai/models': () => ({ models: ['model-a', 'model-b', 'model-c'] }),
  'GET /api/settings/alerts': () => alerts,
  'PUT /api/settings/alerts': (_, body) => { const { botToken, ...rest } = body; return Object.assign(alerts, rest) },
  'GET /api/auth/2fa': () => ({ enabled: false, enabledAt: null, recoveryCodesLeft: 0 }),
  'POST /api/auth/2fa/setup': () => ({ secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/Servup:admin?secret=JBSWY3DPEHPK3PXP&issuer=Servup' }),
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

async function chat(response, body) {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  const send = (event) => response.write(`data: ${JSON.stringify(event)}\n\n`)
  if (body.message) messages.push({ id: `m${messages.length}`, role: 'user', text: body.message, at: now() })
  send({ type: 'start' })
  const text = body.message
    ? 'Memory is mostly used by **mysqld**:\n\n- `mysqld` uses 21%\n- `nginx` uses 8%\n\n```sh\nfree -h\n```\nRestarting it frees memory.'
    : 'Done. The service is **running** again.'
  for (const part of text.match(/[^]{1,12}/g)) {
    send({ type: 'delta', text: part })
    await wait(40)
  }
  const segments = [{ type: 'text', text }]
  if (body.message) {
    proposal = { id: 'p1', command: 'systemctl restart mysql', reason: 'Frees cached memory.', destructive: true, commandClass: 'destructive', autoRan: false, state: 'pending' }
    segments.push({ type: 'proposal', proposal })
    send({ type: 'proposal', proposal })
  }
  const message = { id: `m${messages.length}`, role: 'assistant', text, proposals: [], segments, model: 'model-a', at: now() }
  messages.push(message)
  send({ type: 'done', message, commandMessages: [], autoExecuted: 0 })
  response.end()
}

const listener = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://mock')
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString()
  const key = `${request.method} ${url.pathname}`
  if (request.method !== 'GET') note(`${key} ${raw}`)
  const reply = (status, value, headers = {}) => {
    response.writeHead(status, { 'content-type': 'application/json', ...headers })
    response.end(JSON.stringify(value))
  }
  const signedIn = (request.headers.cookie || '').includes(COOKIE)
  if (key === 'GET /api/auth/status') return reply(200, { setupRequired: false, authenticated: signedIn })
  if (key === 'POST /api/auth/login') {
    if (JSON.parse(raw).password !== 'correct-horse') return reply(401, { error: 'Incorrect password.' })
    return reply(200, { ok: true }, { 'set-cookie': `${COOKIE}; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800` })
  }
  if (key === 'POST /api/auth/logout') return reply(200, { ok: true }, { 'set-cookie': `${COOKIE.split('=')[0]}=; Path=/; Max-Age=0` })
  if (!signedIn) return reply(401, { error: 'Sign in first.' })
  const body = raw ? JSON.parse(raw) : {}
  if (key === `POST ${S}copilot/chat`) return chat(response, body)
  const route = routes[key]
  if (!route) {
    note(`MISSING ${key}`)
    return reply(404, { error: `The mock has no ${key}.` })
  }
  const { status = 200, ...value } = route(url, body)
  reply(typeof status === 'number' ? status : 200, typeof status === 'number' ? value : { status, ...value })
})

const sockets = new WebSocketServer({ noServer: true })
listener.on('upgrade', (request, socket, head) => {
  if (!(request.headers.cookie || '').includes(COOKIE)) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
  sockets.handleUpgrade(request, socket, head, async (ws) => {
    const { pathname, search } = new URL(request.url, 'http://mock')
    note(`WS ${pathname}${search}`)
    if (pathname.startsWith('/ws/terminal/')) {
      ws.send('\x1b[1;32mroot@web-01\x1b[0m:\x1b[1;34m~\x1b[0m# ')
      ws.on('message', (data) => {
        const frame = JSON.parse(data)
        note(`TERMINAL ${JSON.stringify(frame)}`)
        if (frame.type === 'input') ws.send(frame.data.replace(/\r/g, '\r\ntyped ok\r\n\x1b[1;32mroot@web-01\x1b[0m:~# '))
      })
    } else if (pathname.startsWith('/ws/logs/')) {
      const timer = setInterval(() => ws.send(JSON.stringify({ type: 'data', data: `live line ${now()}\n` })), 400)
      ws.on('close', () => clearInterval(timer))
      ws.on('message', () => ws.close(1000))
    } else {
      const send = (frame) => ws.send(JSON.stringify(frame))
      for (const stage of ['fetch', 'build', 'start', 'health']) {
        send({ type: 'stage', stage })
        send({ type: 'line', data: `\n==> ${stage}\n${stage}: ok\n` })
        await wait(400)
      }
      send({ type: 'done', status: 'success', message: 'Deploy finished.' })
      ws.close(1000)
    }
  })
})
listener.listen(5011, '0.0.0.0', () => console.log('mock panel on 5011'))
