import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { previewDirectory, convertDirectory } from '../src/core/workspace.js';
import { previewReverse, convertReverse } from '../src/core/reverse-workspace.js';

const php = name => `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    public function up(): void { Schema::create('${name}', static function (Blueprint $table) {
        $table->bigIncrements('id');
        $table->string('name')->comment('名称');
    }); }
    public function data(): array { return [['id' => 1, 'name' => '示例']]; }
};
`;
const sql = name => `CREATE TABLE ${name} (id bigint NOT NULL PRIMARY KEY, name varchar(255) NOT NULL); INSERT INTO ${name} (id,name) VALUES (1,'示例');`;
const sha = value => createHash('sha256').update(value).digest('hex');

async function fixture(t, mode = 'forward', names = ['demo']) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dialect-workspace-'));
  const inputDir = path.join(root, 'source');
  const outputDir = path.join(root, 'output');
  await fs.mkdir(inputDir);
  const sourceFiles = [];
  for (const name of names) {
    const filename = path.join(inputDir, `${name}.${mode === 'forward' ? 'php' : 'sql'}`);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, mode === 'forward' ? php(path.basename(name)) : sql(path.basename(name)));
    sourceFiles.push(filename);
  }
  t.after(async () => {
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'dialect-workspace-')));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, inputDir, sourceFiles, outputDir };
}

for (const version of ['5.7', '8.0', '8.4']) {
  test(`MySQL ${version} workspace supports forward directory and reverse file selection`, async t => {
    const item = await fixture(t);
    const options = { inputDir: item.inputDir, outputDir: item.outputDir, dialect: 'mysql', targetVersion: version };
    const preview = await previewDirectory(options);
    assert.equal(preview.ok, true, JSON.stringify(preview.diagnostics));
    await assert.rejects(fs.stat(item.outputDir), { code: 'ENOENT' });
    const generated = await convertDirectory(options);
    assert.equal(generated.ok, true, JSON.stringify(generated.diagnostics));
    assert.match(generated.files[0].sql, /AUTO_INCREMENT/);
    const manifest = JSON.parse(await fs.readFile(path.join(item.outputDir, '.migration-sql-manifest.json'), 'utf8'));
    assert.equal(manifest.dialect, 'mysql');
    assert.equal(manifest.targetVersion, version);
    assert.equal(manifest.compilerVersion, '0.7.0');
    assert.equal((await convertDirectory(options)).skipped, 1);
    const reversed = await convertReverse({ sourceFiles: [path.join(item.outputDir, 'demo.sql')], outputDir: path.join(item.root, 'php'), dialect: 'mysql', targetVersion: version });
    assert.equal(reversed.ok, true, JSON.stringify(reversed.diagnostics));
    assert.equal(reversed.files[0].verification.semanticEqual, true);
    const reverseManifest = JSON.parse(await fs.readFile(path.join(item.root, 'php', '.migration-php-manifest.json'), 'utf8'));
    assert.equal(reverseManifest.dialect, 'mysql');
    assert.equal(reverseManifest.targetVersion, version);
  });
}

test('MySQL file input normalizes numeric versions while PG old manifests remain unchanged', async t => {
  const item = await fixture(t);
  const options = { sourceFiles: item.sourceFiles, outputDir: item.outputDir, dialect: 'mysql', targetVersion: 8 };
  assert.equal((await convertDirectory(options)).ok, true);
  const mysql = JSON.parse(await fs.readFile(path.join(item.outputDir, '.migration-sql-manifest.json'), 'utf8'));
  assert.equal(mysql.targetVersion, '8.0');
  assert.equal((await previewDirectory({ ...options, targetVersion: '8.0' })).ok, true);
  const pgOptions = { ...options, outputDir: path.join(item.root, 'pg'), dialect: 'postgresql', targetVersion: 16 };
  assert.equal((await convertDirectory(pgOptions)).ok, true);
  const before = await fs.readFile(path.join(pgOptions.outputDir, '.migration-sql-manifest.json'), 'utf8');
  assert.equal(Object.hasOwn(JSON.parse(before), 'dialect'), false);
  assert.equal((await convertDirectory({ ...pgOptions, dialect: undefined })).skipped, 1);
  assert.equal(await fs.readFile(path.join(pgOptions.outputDir, '.migration-sql-manifest.json'), 'utf8'), before);
});

for (const mode of ['forward', 'reverse']) {
  test(`${mode} guards database family and version changes`, async t => {
    const item = await fixture(t, mode);
    const convert = mode === 'forward' ? convertDirectory : convertReverse;
    const manifestName = mode === 'forward' ? '.migration-sql-manifest.json' : '.migration-php-manifest.json';
    const options = { inputDir: item.inputDir, outputDir: item.outputDir, dialect: 'mysql', targetVersion: '8.0' };
    const first = await convert(options);
    assert.equal(first.ok, true, JSON.stringify(first.diagnostics));
    const before = await fs.readFile(path.join(item.outputDir, manifestName), 'utf8');
    for (const target of [{ dialect: 'mysql', targetVersion: '8.4' }, { dialect: 'postgresql', targetVersion: 16 }]) {
      const blocked = await convert({ ...options, ...target });
      assert.equal(blocked.ok, false);
      assert.ok(blocked.diagnostics.some(item => item.code === 'BASELINE_OPTIONS_CHANGED'));
      assert.equal(blocked.written, 0);
      assert.equal(await fs.readFile(path.join(item.outputDir, manifestName), 'utf8'), before);
    }
    const updated = await convert({ ...options, targetVersion: '8.4', guard: false });
    assert.equal(updated.ok, true, JSON.stringify(updated.diagnostics));
    assert.equal(await fs.readFile(path.join(updated.backupDir, manifestName), 'utf8'), before);
  });

  test(`${mode} refuses malformed dialect baselines even with guard disabled`, async t => {
    const item = await fixture(t, mode);
    const convert = mode === 'forward' ? convertDirectory : convertReverse;
    const manifestName = mode === 'forward' ? '.migration-sql-manifest.json' : '.migration-php-manifest.json';
    const options = { inputDir: item.inputDir, outputDir: item.outputDir, targetVersion: 16 };
    assert.equal((await convert(options)).ok, true);
    const filename = path.join(item.outputDir, manifestName);
    const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
    for (const fields of [{ dialect: null }, { dialect: 'oracle' }, { dialect: 'mysql', targetVersion: 16 }, { targetVersion: '16' }]) {
      const altered = JSON.stringify({ ...saved, ...fields });
      await fs.writeFile(filename, altered);
      const blocked = await convert({ ...options, guard: false });
      assert.equal(blocked.ok, false);
      assert.ok(blocked.diagnostics.some(item => item.code === 'INVALID_MANIFEST'), JSON.stringify(blocked.diagnostics));
      assert.equal(await fs.readFile(filename, 'utf8'), altered);
    }
  });
}

for (const mode of ['forward', 'reverse']) {
  test(`${mode} AI formatting is verified before hashing and never persists credentials`, async t => {
    const item = await fixture(t, mode);
    const convert = mode === 'forward' ? convertDirectory : convertReverse;
    const preview = mode === 'forward' ? previewDirectory : previewReverse;
    const manifestName = mode === 'forward' ? '.migration-sql-manifest.json' : '.migration-php-manifest.json';
    const ai = { enabled: true, endpoint: 'https://workspace-test.invalid/v1', model: `workspace-${mode}`, apiKey: 'test-workspace-only-secret', instructions: '保留代码，整理注释' };
    const options = { inputDir: item.inputDir, outputDir: item.outputDir, dialect: 'mysql', targetVersion: '8.4', ai };
    let requests = 0;
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      requests++;
      const request = JSON.parse(init.body);
      const original = JSON.parse(request.messages.at(-1).content).content;
      const content = mode === 'forward' ? `-- AI 规范排版\n${original}` : original.replace('<?php', '<?php\n// AI 规范排版');
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
    });
    const checked = await preview(options);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.equal(checked.files[0].aiVerification.passed, true);
    await assert.rejects(fs.stat(item.outputDir), { code: 'ENOENT' });
    const written = await convert(options);
    assert.equal(written.ok, true, JSON.stringify(written.diagnostics));
    assert.equal(requests, 1, 'generation reuses verified in-memory preview result');
    assert.equal(written.files[0].aiVerification.cached, true);
    const content = await fs.readFile(path.join(item.outputDir, written.files[0].outputName), 'utf8');
    assert.match(content, /AI 规范排版/);
    const manifestText = await fs.readFile(path.join(item.outputDir, manifestName), 'utf8');
    assert.equal(JSON.parse(manifestText).entries[0].outputHash, sha(content));
    assert.equal(manifestText.includes(ai.apiKey), false);
    assert.equal(manifestText.includes(ai.endpoint), false);
    assert.equal(manifestText.includes(ai.instructions), false);
  });
}

test('AI semantic changes abort the complete batch before any output or manifest publication', async t => {
  const item = await fixture(t, 'forward', ['first', 'second']);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const original = JSON.parse(JSON.parse(init.body).messages.at(-1).content).content;
    const content = ++requests === 1 ? original : original.replace('示例', '被 AI 改动的数据');
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
  });
  const report = await convertDirectory({ inputDir: item.inputDir, outputDir: item.outputDir, dialect: 'mysql', targetVersion: '5.7', ai: { enabled: true, endpoint: 'https://batch-test.invalid/v1', model: 'batch-semantic-check', apiKey: 'test-batch-only-secret' } });
  assert.equal(requests, 2);
  assert.equal(report.ok, false);
  assert.equal(report.written, 0);
  assert.ok(report.diagnostics.some(item => item.code === 'AI_SEMANTIC_CHANGE'));
  assert.deepEqual(await fs.readdir(item.outputDir), []);
});

test('AI remains off without explicit enabled setting', async t => {
  const item = await fixture(t);
  t.mock.method(globalThis, 'fetch', () => { assert.fail('AI must not make a network request'); });
  const report = await convertDirectory({ inputDir: item.inputDir, outputDir: item.outputDir, dialect: 'mysql', targetVersion: '8.4', ai: { enabled: false, apiKey: 'not-used' } });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(Object.hasOwn(report.files[0], 'aiVerification'), false);
});
