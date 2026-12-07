import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

test('Vercel serverless entry serves /api and normalizes stripped prefixes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interlock-vercel-'));
  process.env.DB_PATH = path.join(dir, 'entry.sqlite');

  const { default: handler } = await import('../../api/index.js');
  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // Full path as Vercel delivers it after the /api rewrite.
    const full = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(full.status, 200);
    assert.equal((await full.json()).status, 'ok');

    // Stripped path as Vercel delivers it when mounting the function directly.
    const stripped = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(stripped.status, 200);
    assert.equal((await stripped.json()).status, 'ok');

    // Unknown API route still returns the centralized JSON 404.
    const missing = await fetch(`http://127.0.0.1:${port}/api/nope`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'NOT_FOUND');
  } finally {
    server.closeAllConnections();
    server.close();
    // Best-effort: the entry keeps its SQLite connection open for the instance
    // lifetime, so on Windows the temp DB file may not be removable yet.
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore; temp directory cleanup is handled by the OS.
    }
  }
});
