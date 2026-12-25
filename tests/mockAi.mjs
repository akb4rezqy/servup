// Stand-ins for an OpenAI-style API (under /v1) and the Claude API. The model
// name picks the behaviour; every request is recorded in `requests`.
import http from 'node:http';

const PROPOSAL =
  'Checking.\n```fleetdeck-command\nreason: Shows disk use\ncommand: df -h\n```\nDone.';
// Cut off inside a command: the path was meant to go on.
const CUT = 'Checking.\n```fleetdeck-command\nreason: Tidy up\ncommand: touch /srv/app';
const MODELS = ['plain', 'proposal', 'cut', 'refuse', 'midfail', 'hang', 'slow'];

export async function startMock(port = 0) {
  const requests = [];
  const state = { aborted: 0 };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, 'http://mock');
    const claude = Boolean(req.headers['anthropic-version']);
    const key = req.headers['x-api-key'] ?? (req.headers.authorization ?? '').replace('Bearer ', '');
    const body = raw ? JSON.parse(raw) : null;
    requests.push({ path: url.pathname, key, headers: req.headers, body, claude });
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const fail = (status, message) =>
      json(status, claude ? { type: 'error', error: { type: 'x', message } } : { error: { message } });
    if (key.startsWith('bad')) return fail(401, `invalid key ${key}`);
    if (url.pathname === '/v1/models') {
      return json(200, { data: MODELS.map((id) => ({ id, type: 'model' })), has_more: false });
    }
    if (url.pathname.startsWith('/v1/models/')) {
      const id = decodeURIComponent(url.pathname.slice(11));
      return MODELS.includes(id) ? json(200, { id, type: 'model' }) : fail(404, `model: ${id}`);
    }
    const { model } = body;
    if (!MODELS.includes(model)) return fail(404, `model: ${model}`);
    if (!body.stream) return json(200, { choices: [{ message: { content: 'ok' } }] });

    res.on('close', () => {
      if (!res.writableEnded) state.aborted += 1;
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const text = model === 'proposal' ? PROPOSAL : model === 'cut' ? CUT : 'Hello from the mock.';
    const event = (value) =>
      res.write(`${claude ? `event: ${value.type}\n` : ''}data: ${JSON.stringify(value)}\n\n`);
    if (claude) {
      event({
        type: 'message_start',
        message: {
          id: 'msg_1', type: 'message', role: 'assistant', model, content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
        },
      });
      event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    }
    const pieces = text.match(/[\s\S]{1,7}/g);
    for (const piece of pieces) {
      event(
        claude
          ? { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } }
          : { choices: [{ delta: { content: piece } }] },
      );
      if (model === 'slow') await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (model === 'hang') return undefined;
    if (model === 'midfail') {
      if (claude) event({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
      else return res.destroy();
      return res.end();
    }
    const stop =
      model === 'cut' ? ['max_tokens', 'length'] : model === 'refuse' ? ['refusal', 'stop'] : ['end_turn', 'stop'];
    if (claude) {
      event({ type: 'content_block_stop', index: 0 });
      event({
        type: 'message_delta',
        delta: { stop_reason: stop[0], stop_sequence: null },
        usage: { output_tokens: 5 },
      });
      event({ type: 'message_stop' });
    } else {
      event({ choices: [{ delta: {}, finish_reason: stop[1] }] });
      res.write('data: [DONE]\n\n');
    }
    return res.end();
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    state,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
