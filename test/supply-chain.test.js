import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the image installs Python dependencies from a hash-locked requirements file', () => {
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /COPY requirements\.lock \.\//);
  assert.match(dockerfile, /pip install/);
  assert.match(dockerfile, /--require-hashes -r requirements\.lock/);
});
