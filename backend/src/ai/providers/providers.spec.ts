import { AiProviderKind } from '@prisma/client';
import { createServer, IncomingMessage, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { AiProviderError, providerClient } from '.';

/** Local stand-ins for each provider's API: request shapes in, answers out. */
interface Seen {
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}
let seen: Seen[] = [];
let reply: (s: Seen) => { status: number; body: unknown };

let server: Server;
let base = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const s: Seen = {
        path: req.url ?? '',
        headers: req.headers,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
      };
      seen.push(s);
      const r = reply(s);
      res.writeHead(r.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  seen = [];
  delete process.env.ANTHROPIC_BASE_URL;
});

const req = {
  system: 'Rules.',
  prompt: 'Do the task.',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['ok'],
    properties: { ok: { type: 'boolean' } },
  },
  schemaName: 'check',
  maxTokens: 16000,
};

const message = (over: Record<string, unknown> = {}) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-opus-5-5',
  content: [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text: '{"ok": true}' },
  ],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 120, output_tokens: 30 },
  ...over,
});

describe('Anthropic adapter (official SDK)', () => {
  const claude = (baseUrl: string | null, model = 'claude-opus-5-5') =>
    providerClient({
      kind: AiProviderKind.ANTHROPIC,
      baseUrl,
      model,
      apiKey: 'sk-ant-test',
      timeoutSeconds: 30,
    });

  it('asks for structured JSON, no sampling parameters, and reads text blocks', async () => {
    reply = () => ({ status: 200, body: message() });
    const res = await claude(base).complete(req);
    expect(res).toEqual({
      data: { ok: true },
      inputTokens: 120,
      outputTokens: 30,
      model: 'claude-opus-5-5',
    });
    const s = seen[0];
    expect(s.path).toBe('/v1/messages');
    expect(s.body).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      system: 'Rules.',
      messages: [{ role: 'user', content: 'Do the task.' }],
      output_config: { format: { type: 'json_schema', schema: req.schema } },
    });
    expect(s.body).not.toHaveProperty('temperature');
    expect(s.body).not.toHaveProperty('fallbacks');
    expect(s.headers['anthropic-version']).toBeDefined();
  });

  it('uses server-side fallback on Anthropic’s own endpoint for Opus and Sonnet', async () => {
    process.env.ANTHROPIC_BASE_URL = base;
    reply = () => ({ status: 200, body: message() });
    await claude(null).complete(req);
    expect(seen[0].path).toMatch(/^\/v1\/messages/);
    expect(seen[0].body.fallbacks).toBe('default');
    expect(String(seen[0].headers['anthropic-beta'])).toContain(
      'server-side-fallback-2026-07-01',
    );
    seen = [];
    await claude(null, 'claude-haiku-5-5').complete(req);
    expect(seen[0].body).not.toHaveProperty('fallbacks');
  });

  it('turns refusals, cut-offs and HTTP errors into clear messages', async () => {
    reply = () => ({
      status: 200,
      body: message({ stop_reason: 'refusal', content: [] }),
    });
    await expect(claude(base).complete(req)).rejects.toMatchObject({
      code: 'refusal',
      retryable: false,
    });
    reply = () => ({
      status: 200,
      body: message({ stop_reason: 'max_tokens' }),
    });
    await expect(claude(base).complete(req)).rejects.toMatchObject({
      code: 'truncated',
    });
    reply = () => ({
      status: 401,
      body: {
        type: 'error',
        error: { type: 'authentication_error', message: 'bad key' },
      },
    });
    await expect(claude(base).complete(req)).rejects.toMatchObject({
      code: 'auth',
      retryable: false,
    });
    reply = () => ({
      status: 404,
      body: {
        type: 'error',
        error: { type: 'not_found_error', message: 'model' },
      },
    });
    await expect(claude(base).complete(req)).rejects.toMatchObject({
      code: 'model',
    });
    reply = () => ({
      status: 200,
      body: message({ content: [{ type: 'text', text: 'not json' }] }),
    });
    await expect(claude(base).complete(req)).rejects.toBeInstanceOf(
      AiProviderError,
    );
  });

  it('needs a key', () => {
    expect(() =>
      providerClient({
        kind: AiProviderKind.ANTHROPIC,
        baseUrl: null,
        model: 'claude-opus-5-5',
        apiKey: null,
        timeoutSeconds: 30,
      }),
    ).toThrow(/API key/);
  });
});

describe('OpenAI and compatible adapters', () => {
  const chat = (content: string, over: Record<string, unknown> = {}) => ({
    model: 'm-1',
    choices: [{ finish_reason: 'stop', message: { content } }],
    usage: { prompt_tokens: 50, completion_tokens: 10 },
    ...over,
  });

  it('OpenAI: strict JSON schema and max_completion_tokens', async () => {
    reply = () => ({ status: 200, body: chat('{"ok":true}') });
    const p = providerClient({
      kind: AiProviderKind.OPENAI,
      baseUrl: `${base}/v1`,
      model: 'm-1',
      apiKey: 'sk-o',
      timeoutSeconds: 30,
    });
    const res = await p.complete(req);
    expect(res).toMatchObject({
      data: { ok: true },
      inputTokens: 50,
      outputTokens: 10,
    });
    const s = seen[0];
    expect(s.path).toBe('/v1/chat/completions');
    expect(s.headers.authorization).toBe('Bearer sk-o');
    expect(s.body).toMatchObject({
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'check', strict: true, schema: req.schema },
      },
      max_completion_tokens: 16000,
    });
  });

  it('compatible servers: JSON mode with the schema in the prompt, retries on 5xx', async () => {
    let calls = 0;
    reply = () =>
      ++calls === 1
        ? { status: 503, body: { error: { message: 'busy' } } }
        : { status: 200, body: chat('```json\n{"ok":true}\n```') };
    const p = providerClient({
      kind: AiProviderKind.OPENAI_COMPATIBLE,
      baseUrl: base,
      model: 'local',
      apiKey: null,
      timeoutSeconds: 30,
    });
    const res = await p.complete(req);
    expect(res.data).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    expect(seen[1].body).toMatchObject({
      response_format: { type: 'json_object' },
      max_tokens: 16000,
    });
    expect(
      String((seen[1].body.messages as { content: string }[])[1].content),
    ).toContain('JSON Schema');
    expect(seen[1].headers.authorization).toBeUndefined();
  });

  it('reports refusals and cut-offs', async () => {
    const p = providerClient({
      kind: AiProviderKind.OPENAI,
      baseUrl: base,
      model: 'm',
      apiKey: 'k',
      timeoutSeconds: 30,
    });
    reply = () => ({
      status: 200,
      body: {
        choices: [
          { finish_reason: 'stop', message: { content: null, refusal: 'no' } },
        ],
      },
    });
    await expect(p.complete(req)).rejects.toMatchObject({ code: 'refusal' });
    reply = () => ({
      status: 200,
      body: chat('{"ok"', {
        choices: [{ finish_reason: 'length', message: { content: '{"ok"' } }],
      }),
    });
    await expect(p.complete(req)).rejects.toMatchObject({ code: 'truncated' });
    reply = () => ({
      status: 401,
      body: { error: { message: 'Incorrect API key' } },
    });
    await expect(p.complete(req)).rejects.toMatchObject({ code: 'auth' });
  });
});

describe('Ollama adapter', () => {
  it('sends the schema as the format and reads token counts', async () => {
    reply = () => ({
      status: 200,
      body: {
        model: 'llama',
        message: { content: '{"ok":true}' },
        done_reason: 'stop',
        prompt_eval_count: 40,
        eval_count: 8,
      },
    });
    const p = providerClient({
      kind: AiProviderKind.OLLAMA,
      baseUrl: base,
      model: 'llama',
      apiKey: null,
      timeoutSeconds: 30,
    });
    const res = await p.complete(req);
    expect(res).toMatchObject({
      data: { ok: true },
      inputTokens: 40,
      outputTokens: 8,
    });
    expect(seen[0].path).toBe('/api/chat');
    expect(seen[0].body).toMatchObject({
      model: 'llama',
      stream: false,
      format: req.schema,
      options: { num_predict: 16000 },
    });
  });
});
