import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
test('backup synthesizer produces playable non-silent PCM from a location', async () => {
  const read = (p) => readFileSync(new URL('../dist/' + p, import.meta.url), 'utf8');
  let result;
  const env = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    atob,
    btoa,
    fetch: async (p) => ({ json: () => JSON.parse(read(p)) }),
    postMessage: (data) => {
      result = data;
    },
  });
  env.self = env;
  env.importScripts = (p) => vm.runInContext(read(p), env);
  vm.runInContext(read('voice-worker.js'), env);
  await env.onmessage({
    data: { id: 7, text: 'You are on Twelfth Main Road. Four hundred metres to pickup.' },
  });
  assert.equal(result.id, 7);
  assert.ok(result.wav?.byteLength > 10000);
  const wav = Buffer.from(result.wav);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.ok(wav.subarray(44).some((s) => s > 50));
});
