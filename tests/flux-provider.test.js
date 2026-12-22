import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import aiModule from '../electron/ai.cjs';

let profile;
beforeEach(async () => { profile = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-flux-')); });
afterEach(async () => fs.rm(profile, { recursive: true, force: true }));

const key = 'sk-flux-synthetic-only';
const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: value => Buffer.from(value.split('').reverse().join('')),
  decryptString: value => value.toString().split('').reverse().join(''),
};
const settings = { provider: 'flux', key };
const run = { id: 'run', provider: 'flux', model: 'flux-auto', action: 'summarize', scopeId: 'selection', text: 'Synthetic text.', consent: true };

it('connects with metadata only and uses automatic routing after consent', async () => {
  const request = vi.fn(async url => new Response(JSON.stringify(url.endsWith('/models')
    ? { data: [{ id: 'flux-auto' }] } : { choices: [{ message: { content: 'answer' } }] })));
  const ai = aiModule.createAI({ profile, safeStorage, request });
  expect(await ai.configure(settings)).toMatchObject({ provider: 'flux', model: 'flux-auto', hasKey: true, checkedAt: expect.any(Number) });
  expect((await ai.settings()).key).toBeUndefined();
  expect(await fs.readFile(path.join(profile, 'studio-ai.json'), 'utf8')).not.toContain(key);
  expect(request.mock.calls[0][0]).toBe('https://api.fluxrouter.ai/v1/models');
  expect(request.mock.calls[0][1]).toMatchObject({ method: 'GET', headers: { authorization: 'Bearer ' + key }, redirect: 'error' });
  expect(request.mock.calls[0][1].body).toBeUndefined();
  await expect(ai.run({ ...run, consent: false })).rejects.toThrow(/grant/);
  expect(request).toHaveBeenCalledTimes(1);
  await expect(ai.run(run)).resolves.toBe('answer');
  const [url, options] = request.mock.calls[1];
  expect(url).toBe('https://api.fluxrouter.ai/v1/chat/completions');
  expect(options.headers).toMatchObject({ 'x-flux-memory-capture': 'off', 'x-flux-memory-inject': 'off' });
  const payload = JSON.parse(options.body);
  expect(payload).toMatchObject({ model: 'flux-auto', max_tokens: 512, stream: false });
  expect(JSON.parse(payload.messages[1].content).source).toBe(run.text);
  expect(await ai.configure({ provider: null })).toMatchObject({ provider: null, hasKey: false });
  await expect(ai.run(run)).rejects.toThrow(/changed/);
});

it('preserves the prior config when verification fails and does not submit an unrelated key', async () => {
  const request = vi.fn(async () => new Response('{}', { status: 401 }));
  const ai = aiModule.createAI({ profile, safeStorage, request });
  await ai.configure({ provider: 'ollama', model: 'fixture' });
  await expect(ai.configure({ provider: 'flux', key: 'anthropic-type-key' })).rejects.toThrow(/sk-flux/);
  expect(request).not.toHaveBeenCalled();
  await expect(ai.configure(settings)).rejects.toThrow(/rejected this key/);
  expect(await ai.settings()).toMatchObject({ provider: 'ollama', model: 'fixture', hasKey: false });
  await expect(fs.readFile(path.join(profile, 'studio-ai.json'), 'utf8')).resolves.not.toContain(key);
});

it('does not save a key when the server does not advertise automatic routing', async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'other-route' }] })));
  const ai = aiModule.createAI({ profile, safeStorage, request });
  await expect(ai.configure(settings)).rejects.toThrow(/automatic routing/);
  await expect(ai.settings()).resolves.toMatchObject({ provider: null, hasKey: false });
  await expect(fs.stat(path.join(profile, 'studio-ai.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('discovers the first installed non-cloud Ollama model without asking for a model ID', async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({
    models: [{ name: 'test:cloud' }, { name: 'local-model:latest' }],
  })));
  const ai = aiModule.createAI({ profile, request });
  await expect(ai.configure({ provider: 'ollama' })).resolves.toMatchObject({ model: 'local-model:latest' });
  expect(request.mock.calls[0][0]).toBe('http://127.0.0.1:11434/api/tags');
  expect(request.mock.calls[0][1].method).toBe('GET');
});

it('refuses a pasted Flux key in an otherwise consented question or scope before inference', async () => {
  const request = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'flux-auto' }] })));
  const ai = aiModule.createAI({ profile, safeStorage, request });
  await ai.configure(settings);
  for (const change of [
    { question: 'Here is (sk-flux-FAKEKEY0123456789).', action: 'ask' },
    { text: 'Unintended sk-flux-FAKEKEY0123456789 inclusion.' },
  ]) await expect(ai.run({ ...run, ...change })).rejects.toThrow(/key was detected/);
  expect(request).toHaveBeenCalledTimes(1);
});


it('refuses insecure or missing Linux storage before metadata and inference, preserving settings until recovery', async () => {
  const store = { ...safeStorage };
  const request = vi.fn(async url => new Response(JSON.stringify(url.endsWith('/models')
    ? { data: [{ id: 'flux-auto' }] } : { choices: [{ message: { content: 'answer' } }] })));
  const ai = aiModule.createAI({ profile, safeStorage: store, request, platform: 'linux' });
  await ai.configure(settings);
  const configPath = path.join(profile, 'studio-ai.json');
  const before = await fs.readFile(configPath);
  for (const backend of [() => 'basic_text', () => 'unknown', () => undefined, undefined, () => { throw Error('backend failed'); }]) {
    store.getSelectedStorageBackend = backend;
    await expect(ai.configure(settings)).rejects.toThrow(/operating system credential store/);
    await expect(ai.run(run)).rejects.toThrow(/operating system credential store/);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(configPath)).toEqual(before);
  }
  store.getSelectedStorageBackend = safeStorage.getSelectedStorageBackend;
  store.isEncryptionAvailable = () => false;
  await expect(ai.run(run)).rejects.toThrow(/operating system credential store/);
  await expect(ai.configure(settings)).rejects.toThrow(/operating system credential store/);
  expect(request).toHaveBeenCalledTimes(1);
  expect(await fs.readFile(configPath)).toEqual(before);
  store.isEncryptionAvailable = safeStorage.isEncryptionAvailable;
  const recovered = aiModule.createAI({ profile, safeStorage: store, request, platform: 'linux' });
  await expect(recovered.run(run)).resolves.toBe('answer');
  expect(request).toHaveBeenCalledTimes(2);
  expect(await fs.readFile(configPath)).toEqual(before);
});
