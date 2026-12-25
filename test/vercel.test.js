import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

test('Vercel catch-all serves API requests without requiring local ADC', async () => {
  const script = `
    import handler from './api/[...path].js';
    let status, payload;
    const response = {
      setHeader() {},
      writeHead(code) { status = code; },
      end(value) { payload = value; },
    };
    await handler({
      url: '/health',
      method: 'GET',
      headers: {},
      query: { path: ['health'] },
      socket: { remoteAddress: 'vercel-test' },
    }, response);
    console.log(JSON.stringify({ status, body: JSON.parse(payload) }));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: projectRoot,
      env: {
        ...process.env,
        VERCEL: '1',
        APP_MODE: '',
        NODE_ENV: 'test',
        GOOGLE_APPLICATION_CREDENTIALS: '',
        FIREBASE_SERVICE_ACCOUNT_JSON: '',
        FIREBASE_API_KEY: '',
        FIREBASE_AUTH_DOMAIN: '',
        FIREBASE_PROJECT_ID: '',
        FIREBASE_APP_ID: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
    output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.resume();
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  const result = JSON.parse(Buffer.concat(output).toString().trim());
  assert.equal(result.status, 200);
  assert.equal(result.body.mode, 'firebase');
  assert.equal(result.body.status, 'setup_required');
});
