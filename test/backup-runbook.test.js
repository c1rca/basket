import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, writeFile, mkdtemp, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;

test('backup command makes a private timestamped snapshot and checksum without changing source data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'basket-backup-'));
  const source = join(dir, 'grocery.json');
  const backups = join(dir, 'backups');
  const original = '{"items":[{"name":"Milk"}]}\n';
  await writeFile(source, original, { mode: 0o600 });
  const { stdout } = await execFileAsync('./scripts/backup-data.sh', [source, backups], { cwd: root });
  const backup = stdout.trim();
  assert.match(backup, /^.+\/grocery-\d{8}-\d{6}\.json$/);
  assert.equal(await readFile(backup, 'utf8'), original);
  assert.equal(await readFile(source, 'utf8'), original);
  assert.equal((await stat(backup)).mode & 0o777, 0o600);
  assert.equal((await stat(`${backup}.sha256`, 'utf8')).mode & 0o777, 0o600);
  await access(`${backup}.sha256`, constants.R_OK);
});

test('operator documentation covers verified backup and stop-before-restore procedure', async () => {
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /## Backup and restore/);
  assert.match(readme, /scripts\/backup-data\.sh/);
  assert.match(readme, /sha256sum -c/);
  assert.match(readme, /docker compose stop basket/);
  assert.match(readme, /docker compose up -d basket/);
});

test('operator documentation explains safe optional passkey configuration', async () => {
  const [readme, example] = await Promise.all([
    readFile(new URL('../README.md', import.meta.url), 'utf8'),
    readFile(new URL('../.env.example', import.meta.url), 'utf8')
  ]);
  assert.match(readme, /## Optional passkey authentication/);
  assert.match(readme, /AUTH_MODE=passkey/);
  assert.match(readme, /PUBLIC_ORIGIN/);
  assert.match(readme, /WEBAUTHN_RP_ID/);
  assert.match(readme, /BOOTSTRAP_TOKEN_FILE/);
  assert.match(readme, /0600|chmod 600/);
  assert.match(readme, /10001/);
  assert.match(readme, /remove|delete/i);
  assert.match(example, /AUTH_MODE=off/);
});
