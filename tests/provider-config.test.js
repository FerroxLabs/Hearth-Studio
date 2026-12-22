import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import connector from '../electron/ai.cjs';

const fluxKey = 'sk-flux-synthetic-pinned';
const replacementKey = 'sk-flux-synthetic-rotated';
const anthropicKey = 'sk-ant-synthetic-connection';
const pin = 'fixture-text-1';
const encrypt = value => Buffer.from(value.split('').reverse().join(''));
const storage = () => ({
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: encrypt,
  decryptString: value => value.toString().split('').reverse().join(''),
});
const body = options => JSON.parse(options.body);
const completion = () => Response.json({ model: pin, choices: [{ message: { content: 'answer' } }] });
let profile;
beforeEach(async () => { profile = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-provider-config-')); });
afterEach(async () => fs.rm(profile, { recursive: true, force: true }));

// Use the registered callbacks, not the legacy standalone connector methods.
function registered(request, safeStorage = storage()) {
  const ai = {};
  const cancelAll = connector.registerAI({ profile, safeStorage, request, platform: 'linux', handle(name, callback) {
    ai[name.slice(3)] = callback;
  } });
  return { ai, cancelAll };
}
const approved = (settings, change = {}) => ({
  id: 'first-run', provider: settings.provider, model: settings.model, generation: settings.generation,
  action: 'ask', scopeId: 'document', text: 'Synthetic source', question: 'What is supported?', consent: true, ...change,
});

it('previews a pinned-only catalogue without saving, reuses only the active key and sends the exact configured model and output ceiling', async () => {
  const request = vi.fn(async (url, options) => {
    expect(options.headers.authorization).toBe('Bearer ' + fluxKey);
    if (url.endsWith('/models')) return Response.json({ data: [{ id: pin, name: 'Fixture text' }, { id: pin }, { id: 'image-fixture', type: 'image' }] });
    expect(url).toBe('https://api.fluxrouter.ai/v1/chat/completions');
    expect(body(options)).toMatchObject({ model: pin, max_tokens: 1024 });
    return completion();
  });
  const { ai } = registered(request);
  const initial = await ai.settings();
  expect(initial).toMatchObject({ generation: expect.any(String), maxChars: 16000, maxOutputTokens: 512, provider: null });
  expect(await ai.models({ provider: 'flux', key: fluxKey })).toEqual([{ id: pin, label: 'Fixture text' }]);
  expect(await ai.settings()).toEqual(initial);
  await expect(fs.stat(path.join(profile, 'studio-ai.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(ai.configure({ provider: 'flux', key: fluxKey })).rejects.toThrow(/automatic routing/);
  const connected = await ai.configure({ provider: 'flux', key: fluxKey, model: pin });
  expect(connected).toMatchObject({ provider: 'flux', model: pin, maxOutputTokens: 512, hasKey: true, checkedAt: expect.any(Number) });
  expect(await ai.models({ provider: 'flux' })).toEqual([{ id: pin, label: 'Fixture text' }]);
  const updated = await ai.configure({ provider: 'flux', model: pin, maxChars: 32000, maxOutputTokens: 1024 });
  expect(updated.generation).not.toBe(connected.generation);
  expect(updated).toMatchObject({ maxChars: 32000, maxOutputTokens: 1024, hasKey: true });
  expect(JSON.stringify(updated)).not.toContain(fluxKey);
  await expect(ai.run(approved(connected))).rejects.toThrow(/changed/);
  await expect(ai.run(approved(updated, { id: 'updated' }))).resolves.toBe('answer');
  const calls = request.mock.calls.filter(([url]) => url.endsWith('/chat/completions'));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(body(calls[0][1]).messages[1].content).source).toBe('Synthetic source');
});

it('requires generation and refuses duplicate request IDs even after a response, stale pins, output overflow and mismatched returned model', async () => {
  let catalogue = [{ id: 'flux-auto' }, { id: pin }];
  let returnedModel = pin;
  const request = vi.fn(async url => url.endsWith('/models') ? Response.json({ data: catalogue }) :
    Response.json({ model: returnedModel, choices: [{ message: { content: 'answer' } }] }));
  const { ai } = registered(request);
  const settings = await ai.configure({ provider: 'flux', key: fluxKey, model: pin });
  await expect(ai.run(approved(settings, { generation: undefined }))).rejects.toThrow(/generation|changed|grant/i);
  await expect(ai.run(approved(settings, { id: 'too-many', maxOutputTokens: 513 }))).rejects.toThrow(/output/i);
  await expect(ai.run(approved(settings, { id: 'once' }))).resolves.toBe('answer');
  await expect(ai.run(approved(settings, { id: 'once', question: 'Changed question' }))).rejects.toThrow(/request/i);
  catalogue = [{ id: 'flux-auto' }];
  await expect(ai.configure({ provider: 'flux', model: pin })).rejects.toThrow(/model|advertise/i);
  expect(await ai.settings()).toEqual(settings);
  await expect(ai.run(approved(settings, { id: 'pin-revoked' }))).rejects.toThrow(/model|advertise/i);
  expect(request.mock.calls.filter(([url]) => url.endsWith('/chat/completions'))).toHaveLength(1);
  catalogue.push({ id: pin });
  returnedModel = 'fallback';
  await expect(ai.run(approved(settings, { id: 'fallback-return' }))).rejects.toThrow(/model/i);
});

it('rechecks automatic routing only on approved dispatch and refuses a removed Auto model before content is sent', async () => {
  let catalogue = [{ id: 'flux-auto' }];
  const request = vi.fn(async (url, options) => {
    if (url.endsWith('/models')) {
      expect(options.method).toBe('GET');
      expect(options.body).toBeUndefined();
      return Response.json({ data: catalogue });
    }
    expect(url).toBe('https://api.fluxrouter.ai/v1/chat/completions');
    expect(body(options).model).toBe('flux-auto');
    return completion();
  });
  const { ai } = registered(request);
  const settings = await ai.configure({ provider: 'flux', key: fluxKey });
  expect(request).toHaveBeenCalledTimes(1);
  await ai.settings();
  await expect(ai.run(approved(settings, { consent: false }))).rejects.toThrow(/grant/i);
  expect(request).toHaveBeenCalledTimes(1);
  catalogue = [{ id: pin }];
  await expect(ai.run(approved(settings))).rejects.toThrow(/automatic routing/i);
  expect(request.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('https://api.fluxrouter.ai/v1/models'));
  expect(await ai.settings()).toEqual(settings);
  catalogue = [{ id: 'flux-auto' }, { id: pin }];
  await expect(ai.run(approved(settings, { id: 'new-approved-run' }))).resolves.toBe('answer');
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    ...Array(3).fill('https://api.fluxrouter.ai/v1/models'), 'https://api.fluxrouter.ai/v1/chat/completions',
  ]);
});

it('compares the expected settings generation after queued saves are serialized', async () => {
  let release, started;
  const arrival = new Promise(resolve => { started = resolve; });
  let hold = false;
  const request = vi.fn(async () => {
    if (hold) {
      hold = false;
      started();
      await new Promise(resolve => { release = resolve; });
    }
    return Response.json({ data: [{ id: 'flux-auto' }] });
  });
  const { ai } = registered(request);
  const original = await ai.configure({ provider: 'flux', key: fluxKey });
  hold = true;
  const first = ai.configure({ provider: 'flux', expectedGeneration: original.generation, maxChars: 32000 });
  await arrival;
  const second = ai.configure({ provider: 'flux', expectedGeneration: original.generation, maxOutputTokens: 1024 });
  // Attach the assertion before unblocking the earlier save.
  const stale = expect(second).rejects.toThrow(/settings changed/i);
  release();
  const updated = await first;
  await stale;
  expect(updated).toMatchObject({ maxChars: 32000, maxOutputTokens: 512 });
  expect(await ai.settings()).toEqual(updated);
  expect(request).toHaveBeenCalledTimes(2);
});

it.each(['catalogue', 'completion'])('rejects a stale edit without interrupting an approved request during %s', async phase => {
  let release, started, signal;
  let hold = false;
  const arrival = new Promise(resolve => { started = resolve; });
  const request = vi.fn(async (url, options) => {
    const route = url.endsWith('/models') ? 'catalogue' : 'completion';
    if (hold && route === phase) {
      hold = false;
      signal = options.signal;
      started();
      await new Promise(resolve => { release = resolve; });
    }
    return route === 'catalogue' ? Response.json({ data: [{ id: 'flux-auto' }] }) : completion();
  });
  const { ai } = registered(request);
  const original = await ai.configure({ provider: 'flux', key: fluxKey });
  const current = await ai.configure({ provider: 'flux', expectedGeneration: original.generation, maxChars: 32000 });
  hold = true;
  const running = ai.run(approved(current)).then(value => ({ value }), error => ({ error: error.message }));
  await arrival;
  const before = request.mock.calls.length;
  let aborted;
  try {
    await expect(ai.configure({ provider: 'flux', expectedGeneration: original.generation, maxOutputTokens: 1024 })).rejects.toThrow(/settings changed/i);
    expect(request).toHaveBeenCalledTimes(before);
    aborted = signal.aborted;
  } finally { release(); }
  const result = await running;
  expect(aborted).toBe(false);
  expect(result).toEqual({ value: 'answer' });
  expect(await ai.settings()).toEqual(current);
  expect(request.mock.calls.filter(([url]) => url.endsWith('/chat/completions'))).toHaveLength(1);
});

it('requires a reported exact Flux pin ID and distinguishes automatic and unconfirmed alias routing', async () => {
  const exactPin = 'flux-pinned-fixture';
  const catalogue = [{ id: 'flux-auto' }, { id: exactPin }, { id: 'flux-fast' }];
  let reportedModel;
  const request = vi.fn(async url => url.endsWith('/models') ? Response.json({ data: catalogue }) :
    Response.json({ model: reportedModel, choices: [{ message: { content: 'answer' } }] }));
  const { ai } = registered(request);
  const settings = await ai.configure({ provider: 'flux', key: fluxKey, model: exactPin });
  for (const [index, reported] of [undefined, null, 123, '', 'different-model'].entries()) {
    reportedModel = reported;
    await expect(ai.run(approved(settings, { id: 'invalid-pin-' + index, withReceipt: true }))).rejects.toThrow(/model/i);
  }
  reportedModel = exactPin;
  await expect(ai.run(approved(settings, { id: 'confirmed-pin', withReceipt: true }))).resolves.toEqual({ answer: 'answer', reportedModel: exactPin });
  const automatic = await ai.configure({ provider: 'flux', model: 'flux-auto' });
  reportedModel = 'actual-route';
  await expect(ai.run(approved(automatic, { id: 'automatic', withReceipt: true }))).resolves.toEqual({ answer: 'answer', reportedModel: 'actual-route' });
  reportedModel = undefined;
  await expect(ai.run(approved(automatic, { id: 'unknown-auto', withReceipt: true }))).resolves.toEqual({ answer: 'answer' });
  const alias = await ai.configure({ provider: 'flux', model: 'flux-fast' });
  await expect(ai.run(approved(alias, { id: 'unknown-alias', withReceipt: true }))).resolves.toEqual({ answer: 'answer' });
});

it.each(['flux', 'anthropic'])('does not return credential-shaped catalogue labels or IDs from %s metadata', async provider => {
  const key = provider === 'flux' ? fluxKey : 'fixture-generic-anthropic-key';
  const request = vi.fn(async (url, options) => {
    expect(options.body).toBeUndefined();
    const model = (id, label) => ({ id, [provider === 'flux' ? 'name' : 'display_name']: label });
    return Response.json({ data: [model('fixture-1', 'Echo: ' + key), model('fixture-2', 'Echo sk-ant-synthetic-shaped'),
      model(key, 'Credential as ID'), model('sk-flux-key-shaped-id', 'Credential-shaped ID'), model('fixture-3', 'Safe label')] });
  });
  const { ai } = registered(request);
  expect(await ai.models({ provider, key })).toEqual([
    { id: 'fixture-1', label: 'fixture-1' }, { id: 'fixture-2', label: 'fixture-2' }, { id: 'fixture-3', label: 'Safe label' },
  ]);
  expect((await ai.settings()).provider).toBeNull();
  await expect(fs.stat(path.join(profile, 'studio-ai.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps provider credentials separate, tests Anthropic catalogue and retires inaccessible state on downgrade and deletion', async () => {
  const file = path.join(profile, 'studio-ai.json');
  await fs.writeFile(file, JSON.stringify({ provider: 'flux', model: 'flux-auto', maxChars: 16000, key: encrypt(fluxKey).toString('base64'), checkedAt: 1 }));
  const request = vi.fn(async (url, options) => {
    if (url.startsWith('https://api.fluxrouter.ai/')) {
      expect(['Bearer ' + fluxKey, 'Bearer ' + replacementKey]).toContain(options.headers.authorization);
      return Response.json({ data: [{ id: 'flux-auto' }, { id: pin }] });
    }
    expect(options.headers['x-api-key']).toBe(anthropicKey);
    if (url === 'https://api.anthropic.com/v1/messages') {
      expect(body(options)).toMatchObject({ model: 'claude-fixture', max_tokens: 512 });
      return Response.json({ model: 'claude-fixture', content: [{ type: 'text', text: 'answer' }] });
    }
    expect(url.startsWith('https://api.anthropic.com/v1/models')).toBe(true);
    return Response.json({ data: [{ id: 'claude-fixture', display_name: 'Claude fixture' }] });
  });
  const { ai } = registered(request);
  expect(await ai.settings()).toMatchObject({ provider: 'flux', model: 'flux-auto', maxOutputTokens: 512, hasKey: true });
  const pinned = await ai.configure({ provider: 'flux', model: pin });
  // The .55 reader sees only a disconnected configuration, including no usable old credential.
  const oldView = JSON.parse(await fs.readFile(file, 'utf8'));
  expect(oldView.provider).toBeNull();
  expect(oldView.model).toBe('');
  expect(oldView.key).toBeUndefined();
  const restarted = await registered(request).ai.settings();
  expect(restarted).toMatchObject({ provider: 'flux', model: pin, hasKey: true });
  expect(restarted.generation).not.toBe(pinned.generation);
  await expect(ai.models({ provider: 'anthropic' })).rejects.toThrow(/key/i);
  await expect(ai.configure({ provider: 'anthropic', model: 'claude-fixture' })).rejects.toThrow(/key/i);
  expect(await ai.settings()).toEqual(pinned);
  expect(await ai.models({ provider: 'anthropic', key: anthropicKey })).toEqual([{ id: 'claude-fixture', label: 'Claude fixture' }]);
  const switched = await ai.configure({ provider: 'anthropic', key: anthropicKey, model: 'claude-fixture' });
  expect(switched.generation).not.toBe(pinned.generation);
  expect(await ai.models({ provider: 'anthropic' })).toEqual([{ id: 'claude-fixture', label: 'Claude fixture' }]);
  await expect(ai.run(approved(switched))).resolves.toBe('answer');
  await expect(ai.configure({ provider: 'flux', model: pin })).rejects.toThrow(/key/i);
  const persisted = await fs.readFile(file, 'utf8');
  expect(persisted).not.toContain(encrypt(fluxKey).toString('base64'));
  expect(persisted).not.toContain(anthropicKey);
  const returned = await ai.configure({ provider: 'flux', model: pin, key: replacementKey });
  expect(returned.generation).not.toBe(pinned.generation);
  await expect(ai.run(approved(pinned, { id: 'old-A-approval' }))).rejects.toThrow(/changed/i);
  await ai.configure({ provider: null });
  const disconnected = await fs.readFile(file, 'utf8');
  expect(disconnected).not.toContain(encrypt(replacementKey).toString('base64'));
  expect(await ai.settings()).toMatchObject({ provider: null, hasKey: false, model: '' });
  await ai.configure({ provider: 'flux', model: pin, key: replacementKey });
  // .55 disconnect writes the same file, so .56 cannot resurrect the prior pin/key.
  await fs.writeFile(file, JSON.stringify({ provider: null, model: '', maxChars: 16000 }));
  expect(await registered(request).ai.settings()).toMatchObject({ provider: null, hasKey: false });
  await fs.rm(file);
  expect(await registered(request).ai.settings()).toMatchObject({ provider: null, hasKey: false });
});

it('denies a late completion and a previously approved request after same-model key rotation', async () => {
  let release, started;
  const arrival = new Promise(resolve => { started = resolve; });
  const request = vi.fn(async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'flux-auto' }] });
    if (options.headers.authorization === 'Bearer ' + fluxKey) {
      started();
      return new Promise(resolve => { release = resolve; });
    }
    expect(options.headers.authorization).toBe('Bearer ' + replacementKey);
    return completion();
  });
  const { ai } = registered(request);
  const first = await ai.configure({ provider: 'flux', key: fluxKey });
  const running = ai.run(approved(first));
  await arrival;
  const rotated = await ai.configure({ provider: 'flux', key: replacementKey });
  expect(rotated.generation).not.toBe(first.generation);
  release(completion());
  await expect(running).rejects.toThrow(/cancelled/i);
  await expect(ai.run(approved(first, { id: 'old-generation' }))).rejects.toThrow(/changed/i);
  await expect(ai.run(approved(rotated, { id: 'first-run' }))).rejects.toThrow(/request/i);
  await expect(ai.run(approved(rotated, { id: 'new-approval' }))).resolves.toBe('answer');
  expect(request.mock.calls.filter(([url]) => url.endsWith('/chat/completions'))).toHaveLength(2);
});

it('does not commit a cancelled or failed key change, even when a fake metadata request ignores abort', async () => {
  let release, started;
  const arrival = new Promise(resolve => { started = resolve; });
  const request = vi.fn(async (url, options) => {
    if (options.headers.authorization === 'Bearer ' + replacementKey) {
      started();
      return new Promise(resolve => { release = resolve; });
    }
    return Response.json({ data: [{ id: 'flux-auto' }] });
  });
  const store = storage();
  const { ai, cancelAll } = registered(request, store);
  const original = await ai.configure({ provider: 'flux', key: fluxKey });
  const before = await fs.readFile(path.join(profile, 'studio-ai.json'));
  const changing = ai.configure({ provider: 'flux', key: replacementKey });
  await arrival;
  cancelAll();
  release(Response.json({ data: [{ id: 'flux-auto' }] }));
  await expect(changing).rejects.toThrow();
  const resumed = await ai.settings();
  expect(resumed).toEqual({ ...original, generation: expect.any(String) });
  expect(resumed.generation).not.toBe(original.generation);
  await expect(ai.run(approved(original))).rejects.toThrow(/changed/i);
  store.isEncryptionAvailable = () => false;
  await expect(ai.configure({ provider: 'flux', maxChars: 32000 })).rejects.toThrow(/credential store/);
  expect(await ai.settings()).toEqual(resumed);
  expect(await fs.readFile(path.join(profile, 'studio-ai.json'))).toEqual(before);
});

it('revalidates the configured generation after Ollama discovery and never sends to cloud aliases', async () => {
  let release, started;
  const arrival = new Promise(resolve => { started = resolve; });
  const request = vi.fn(async (url, options) => {
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: 'fixture:local' }, { name: 'fixture:cloud' }] });
    if (url.endsWith('/show')) {
      expect(body(options)).toEqual({ model: 'fixture:local' });
      started();
      return new Promise(resolve => { release = resolve; });
    }
    throw Error('Document text must not be sent.');
  });
  const { ai } = registered(request);
  expect(await ai.models({ provider: 'ollama' })).toEqual([{ id: 'fixture:local', label: 'fixture:local' }]);
  await expect(ai.configure({ provider: 'ollama', model: 'fixture:cloud' })).rejects.toThrow(/local|model/i);
  const first = await ai.configure({ provider: 'ollama', model: 'fixture:local' });
  const running = ai.run(approved(first));
  await arrival;
  await ai.configure({ provider: 'ollama', model: 'fixture:local', maxChars: 32000 });
  release(Response.json({ details: { family: 'fixture' } }));
  await expect(running).rejects.toThrow(/changed|cancelled/i);
  expect(request.mock.calls.some(([url]) => url.endsWith('/generate'))).toBe(false);
});

it('enforces multibyte content and exact final serialized framing boundaries independently', async () => {
  const request = vi.fn(async url => url.endsWith('/models') ? Response.json({ data: [{ id: 'flux-auto' }] }) : completion());
  const { ai } = registered(request);
  const source = 'é🙂'.repeat(10);
  const limit = Buffer.byteLength(source);
  const settings = await ai.configure({ provider: 'flux', key: fluxKey, maxChars: limit, maxOutputTokens: 1 });
  await expect(ai.run(approved(settings, { text: source, question: '' }))).resolves.toBe('answer');
  await expect(ai.run(approved(settings, { id: 'content+1', text: source + 'a', question: '' }))).rejects.toThrow(/context limit/);
  const larger = await ai.configure({ provider: 'flux', maxChars: 200000, maxOutputTokens: 1 });
  const escaped = '"\\\n🙂';
  await expect(ai.run(approved(larger, { id: 'base', text: escaped, question: '' }))).resolves.toBe('answer');
  const overhead = Buffer.byteLength(request.mock.calls.at(-1)[1].body);
  const fill = 'a'.repeat(200000 - 4 - overhead);
  await expect(ai.run(approved(larger, { id: 'frame-exact', text: escaped + fill, question: '' }))).resolves.toBe('answer');
  expect(Buffer.byteLength(request.mock.calls.at(-1)[1].body)).toBe(199996);
  const before = request.mock.calls.length;
  await expect(ai.run(approved(larger, { id: 'frame+1', text: escaped + fill + 'a', question: '' }))).rejects.toThrow(/framing/);
  expect(request.mock.calls).toHaveLength(before);
});

it.each([
  ['flux', 'flux-auto', fluxKey, { model: pin, usage: { prompt_tokens: 12, completion_tokens: 0, total_tokens: 12 } },
    { model: 'invalid model identifier', usage: { prompt_tokens: '12', completion_tokens: -1 } }],
  ['anthropic', 'claude-fixture', anthropicKey, { model: 'claude-fixture', usage: { input_tokens: 12, output_tokens: 0 } },
    { usage: { input_tokens: 1.5, output_tokens: Number.MAX_SAFE_INTEGER + 1 } }],
  ['ollama', 'fixture:local', undefined, { model: 'fixture:local', prompt_eval_count: 12, eval_count: 0 },
    { prompt_eval_count: null, eval_count: '0' }],
])('%s provides only explicitly requested, valid provider-reported usage and model', async (provider, model, key, known, unknown) => {
  let reported = known;
  const request = vi.fn(async (url, options) => {
    if (url === 'https://api.fluxrouter.ai/v1/models') return Response.json({ data: [{ id: model }] });
    if (url.startsWith('https://api.anthropic.com/v1/models')) return Response.json({ data: [{ id: model }] });
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: model }] });
    if (url.endsWith('/show')) return Response.json({ details: { family: 'fixture' } });
    const answer = provider === 'flux' ? { choices: [{ message: { content: 'answer' } }] } :
      provider === 'anthropic' ? { content: [{ type: 'text', text: 'answer' }] } : { response: 'answer' };
    expect(body(options)).not.toHaveProperty('withReceipt');
    return Response.json({ ...answer, ...reported, private_metadata: 'synthetic private metadata' });
  });
  const { ai } = registered(request);
  const settings = await ai.configure({ provider, model, key });
  await expect(ai.run(approved(settings, { id: 'legacy-reply' }))).resolves.toBe('answer');
  const before = request.mock.calls.at(-1)[1].body;
  await expect(ai.run(approved(settings, { id: 'usage-receipt', withReceipt: true }))).resolves.toEqual({
    answer: 'answer', usage: { input: 12, output: 0 }, reportedModel: known.model,
  });
  expect(request.mock.calls.at(-1)[1].body).toBe(before);
  reported = unknown;
  await expect(ai.run(approved(settings, { id: 'unknown-usage', withReceipt: true }))).resolves.toEqual({ answer: 'answer' });
  reported = provider === 'flux' ? { usage: { prompt_tokens: 0 } } :
    provider === 'anthropic' ? { usage: { input_tokens: 0 } } : { prompt_eval_count: 0 };
  await expect(ai.run(approved(settings, { id: 'partial-usage', withReceipt: true }))).resolves.toEqual({
    answer: 'answer', usage: { input: 0 },
  });
});
