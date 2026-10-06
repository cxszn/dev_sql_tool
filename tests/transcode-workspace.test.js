import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { previewTranscode, convertTranscode } from '../src/core/transcode-workspace.js';
import { convertDirectory } from '../src/core/workspace.js';
import { convertReverse } from '../src/core/reverse-workspace.js';

const MANIFEST = '.sql-transcode-manifest.json';
const sql = name => `CREATE TABLE ${name} (id int8 NOT NULL, title varchar(255), PRIMARY KEY (id));\n`;
const sha = value => createHash('sha256').update(value).digest('hex');

async function fixture(t, names = ['示例.sql']) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'transcode-workspace-'));
  const inputDir = path.join(root, 'input');
  const outputDir = path.join(root, 'output');
  await fs.mkdir(inputDir);
  const sourceFiles = names.map(name => path.join(inputDir, name));
  for (let index = 0; index < sourceFiles.length; index++) {
    await fs.mkdir(path.dirname(sourceFiles[index]), { recursive: true });
    await fs.writeFile(sourceFiles[index], sql(`demo_${index}`));
  }
  t.after(async () => {
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'transcode-workspace-')));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, inputDir, outputDir, sourceFiles };
}

function options(fixture, folder = false) {
  return {
    ...(folder ? { inputDir: fixture.inputDir } : { sourceFiles: fixture.sourceFiles }),
    outputDir: fixture.outputDir,
    sourceDialect: 'postgresql', sourceVersion: 16,
    targetDialect: 'postgresql', targetVersion: 18,
  };
}

test('transcode preserves recursive relative SQL paths and preview never writes', async t => {
  const files = await fixture(t, ['示例.sql', 'nested/other.sql']);
  const opts = options(files, true);
  const preview = await previewTranscode(opts);
  assert.equal(preview.ok, true, JSON.stringify(preview.diagnostics));
  assert.deepEqual(preview.files.map(file => file.outputName).sort(), ['nested/other.sql', '示例.sql']);
  await assert.rejects(fs.stat(files.outputDir), { code: 'ENOENT' });
  const converted = await convertTranscode(opts);
  assert.equal(converted.ok, true, JSON.stringify(converted.diagnostics));
  assert.equal(converted.written, 2);
  for (const file of converted.files) assert.equal(await fs.readFile(path.join(files.outputDir, file.outputName), 'utf8'), file.sql);
  const manifest = JSON.parse(await fs.readFile(path.join(files.outputDir, MANIFEST), 'utf8'));
  assert.equal(manifest.direction, 'transcode');
  assert.equal(manifest.inputRoot, files.inputDir);
  assert.equal(manifest.sourceDialect, 'postgresql');
  assert.equal(manifest.sourceVersion, 16);
  assert.equal(manifest.targetVersion, 18);
});

test('transcode supports SQL cross-database files with explicit non-equivalence evidence', async t => {
  const files = await fixture(t, ['first.sql', 'second.sql']);
  const report = await convertTranscode({ ...options(files), targetDialect: 'mysql', targetVersion: '8.4' });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(report.written, 2);
  assert.ok(report.files.every(file => file.verification.kind === 'cross-database' && file.verification.semanticEqual === null && file.verification.syntaxValid === true));
});

for (const change of ['source', 'output', 'source-deleted', 'output-deleted', 'source-version', 'target-version', 'target-dialect', 'selection', 'input-mode']) {
  test(`transcode guard blocks the whole batch after ${change}`, async t => {
    const files = await fixture(t);
    const opts = options(files);
    const first = await convertTranscode(opts);
    assert.equal(first.ok, true, JSON.stringify(first.diagnostics));
    const manifestPath = path.join(files.outputDir, MANIFEST);
    const before = await fs.readFile(manifestPath, 'utf8');
    if (change === 'source') await fs.appendFile(files.sourceFiles[0], '\n-- user source edit');
    if (change === 'output') await fs.appendFile(path.join(files.outputDir, '示例.sql'), '\n-- user output edit');
    if (change === 'source-deleted') await fs.unlink(files.sourceFiles[0]);
    if (change === 'output-deleted') await fs.unlink(path.join(files.outputDir, '示例.sql'));
    if (change === 'source-version') opts.sourceVersion = 18;
    if (change === 'target-version') opts.targetVersion = 16;
    if (change === 'target-dialect') { opts.targetDialect = 'mysql'; opts.targetVersion = '8.4'; }
    if (change === 'selection') opts.sourceFiles = [];
    const additional = path.join(files.inputDir, 'new.sql');
    await fs.writeFile(additional, sql('additional'));
    opts.sourceFiles.push(additional);
    if (change === 'input-mode') { delete opts.sourceFiles; opts.inputDir = files.inputDir; }
    const blocked = await convertTranscode(opts);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.written, 0);
    assert.equal(await fs.readFile(manifestPath, 'utf8'), before);
    await assert.rejects(fs.stat(path.join(files.outputDir, 'new.sql')), { code: 'ENOENT' });
  });
}

test('transcode permits appended files without touching unchanged output', async t => {
  const files = await fixture(t);
  const opts = options(files);
  assert.equal((await convertTranscode(opts)).ok, true);
  const outputPath = path.join(files.outputDir, '示例.sql');
  const before = (await fs.stat(outputPath)).mtimeMs;
  const extra = path.join(files.inputDir, 'new.sql');
  await fs.writeFile(extra, sql('new_table'));
  opts.sourceFiles.push(extra);
  const report = await convertTranscode(opts);
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(report.written, 1);
  assert.equal(report.skipped, 1);
  assert.equal((await fs.stat(outputPath)).mtimeMs, before);
});

test('transcode protects unregistered output and backs up deliberate regeneration', async t => {
  const files = await fixture(t);
  const opts = options(files);
  await fs.mkdir(files.outputDir);
  const outputPath = path.join(files.outputDir, '示例.sql');
  await fs.writeFile(outputPath, '-- hand maintained SQL');
  const blocked = await convertTranscode(opts);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.diagnostics.some(item => item.code === 'UNREGISTERED_OUTPUT'));
  const report = await convertTranscode({ ...opts, guard: false });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(await fs.readFile(path.join(report.backupDir, '示例.sql'), 'utf8'), '-- hand maintained SQL');
});

test('transcode directory input and output cannot overlap in either direction', async t => {
  const files = await fixture(t);
  for (const outputDir of [files.inputDir, files.root, path.join(files.inputDir, 'child')]) {
    const report = await previewTranscode({ ...options(files, true), outputDir });
    assert.equal(report.ok, false);
    assert.equal(report.diagnostics[0].code, 'OVERLAPPING_DIRECTORIES');
  }
  const report = await previewTranscode({ ...options(files), outputDir: files.inputDir });
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'OVERLAPPING_DIRECTORIES');
});

test('transcode rejects duplicate basenames and mixed selection modes', async t => {
  const files = await fixture(t, ['same.sql', 'nested/same.sql']);
  const report = await previewTranscode(options(files));
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'OUTPUT_COLLISION');
  const mixed = await previewTranscode({ ...options(files), inputDir: files.inputDir });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.diagnostics[0].code, 'INVALID_INPUT_MODE');
});

for (const folder of [true, false]) {
  test(`transcode rejects unfinished source ancestor transaction in ${folder ? 'folder' : 'files'} mode`, async t => {
    const files = await fixture(t);
    await fs.writeFile(path.join(files.root, '.migration-sql-transaction.json'), '{}');
    const report = await previewTranscode(options(files, folder));
    assert.equal(report.ok, false);
    assert.equal(report.diagnostics[0].code, 'RECOVERY_REQUIRED');
  });
}

test('transcode rejects invalid UTF-8 before output publication', async t => {
  const files = await fixture(t);
  await fs.writeFile(files.sourceFiles[0], Buffer.from([0xff, 0xfe, 0xfd]));
  const report = await convertTranscode(options(files));
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'UNSUPPORTED_ENCODING');
  await assert.rejects(fs.stat(path.join(files.outputDir, MANIFEST)), { code: 'ENOENT' });
});

test('transcode refuses corrupt manifest mappings even when guard is off', async t => {
  const files = await fixture(t);
  const opts = options(files);
  assert.equal((await convertTranscode(opts)).ok, true);
  const manifestPath = path.join(files.outputDir, MANIFEST);
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.entries[0].outputName = '../escape.sql';
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const report = await convertTranscode({ ...opts, guard: false });
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'INVALID_MANIFEST');
});

test('transcode manifest cannot trigger reading an unselected SQL source', async t => {
  const files = await fixture(t);
  const opts = options(files);
  assert.equal((await convertTranscode(opts)).ok, true);
  const manifestPath = path.join(files.outputDir, MANIFEST);
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  const external = path.join(files.root, 'external.sql');
  await fs.writeFile(external, sql('external'));
  Object.assign(manifest.entries[0], { sourcePath: external, sourceName: 'external.sql', outputName: 'external.sql' });
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const open = fs.open;
  let externalReads = 0;
  t.mock.method(fs, 'open', async (file, ...args) => { if (file === external) externalReads++; return open(file, ...args); });
  const report = await previewTranscode(opts);
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.code === 'SOURCE_NOT_SELECTED'));
  assert.equal(externalReads, 0);
});

test('transcode enforces the 32 MiB per-source limit before parsing', async t => {
  const files = await fixture(t);
  await fs.truncate(files.sourceFiles[0], 32 * 1024 * 1024 + 1);
  const report = await previewTranscode(options(files));
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'SOURCE_TOO_LARGE');
});

test('transcode enforces the 128 MiB whole-batch limit before parsing', async t => {
  const files = await fixture(t, ['a.sql', 'b.sql', 'c.sql', 'd.sql', 'e.sql']);
  for (const file of files.sourceFiles) await fs.truncate(file, 32 * 1024 * 1024);
  const report = await previewTranscode(options(files));
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'BATCH_TOO_LARGE');
});

test('transcode applies verified AI output before hashing without persisting credentials', async t => {
  const files = await fixture(t);
  const opts = options(files);
  const plain = await previewTranscode(opts);
  assert.equal(plain.ok, true, JSON.stringify(plain.diagnostics));
  const formatted = `/* AI formatting note */\n${plain.files[0].sql}`;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: formatted } }] }), { status: 200 });
  });
  opts.ai = { enabled: true, endpoint: 'https://ai.example.test/v1', model: 'transcode-ai-format-test', apiKey: 'test-credential-never-real', instructions: '四空格缩进' };
  const preview = await previewTranscode(opts);
  assert.equal(preview.ok, true, JSON.stringify(preview.diagnostics));
  assert.equal(preview.files[0].sql, formatted);
  assert.equal(preview.files[0].aiVerification.passed, true);
  const report = await convertTranscode(opts);
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  assert.equal(calls, 1);
  assert.equal(report.files[0].aiVerification.cached, true);
  assert.equal(await fs.readFile(path.join(files.outputDir, '示例.sql'), 'utf8'), formatted);
  const manifest = await fs.readFile(path.join(files.outputDir, MANIFEST), 'utf8');
  assert.equal(manifest.includes('test-credential-never-real'), false);
  assert.equal(manifest.includes('ai.example.test'), false);
  assert.equal(JSON.stringify(report).includes('test-credential-never-real'), false);
});

test('transcode rejects AI semantic changes without writing output', async t => {
  const files = await fixture(t);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'DROP TABLE important_table;' } }] }), { status: 200 }));
  const report = await convertTranscode({
    ...options(files),
    ai: { enabled: true, endpoint: 'https://ai.example.test/v1', model: 'transcode-ai-reject-test', apiKey: 'test-key-never-real' },
  });
  assert.equal(report.ok, false);
  assert.equal(report.diagnostics[0].code, 'AI_SEMANTIC_CHANGE');
  await assert.rejects(fs.stat(path.join(files.outputDir, '示例.sql')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(files.outputDir, MANIFEST)), { code: 'ENOENT' });
});

async function writeForeignJournal(outputDir, direction) {
  await fs.mkdir(outputDir, { recursive: true });
  const outputName = direction === 'reverse' ? 'held.php' : 'held.sql';
  const manifestName = { forward: '.migration-sql-manifest.json', reverse: '.migration-php-manifest.json', transcode: MANIFEST }[direction];
  const content = 'unfinished output remains untouched';
  const journal = {
    schemaVersion: 1, direction, id: randomUUID(),
    entries: [
      { name: outputName, beforeHash: sha('prior output'), afterHash: sha(content) },
      { name: manifestName, beforeHash: null, afterHash: sha('{}') },
    ],
  };
  const journalPath = path.join(outputDir, '.migration-sql-transaction.json');
  const serialized = JSON.stringify(journal);
  await fs.writeFile(path.join(outputDir, outputName), content);
  await fs.writeFile(journalPath, serialized);
  return { outputName, content, journalPath, serialized };
}

for (const direction of ['forward', 'reverse']) {
  test(`transcode refuses a ${direction} journal without altering held files`, async t => {
    const files = await fixture(t);
    const pending = await writeForeignJournal(files.outputDir, direction);
    const report = await convertTranscode(options(files));
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some(item => item.code === 'RECOVERY_DIRECTION_MISMATCH'), JSON.stringify(report.diagnostics));
    assert.equal(await fs.readFile(path.join(files.outputDir, pending.outputName), 'utf8'), pending.content);
    assert.equal(await fs.readFile(pending.journalPath, 'utf8'), pending.serialized);
  });

  test(`${direction} refuses a transcode journal even though forward and transcode share .sql`, async t => {
    const files = await fixture(t);
    const pending = await writeForeignJournal(files.outputDir, 'transcode');
    let report;
    if (direction === 'reverse') {
      report = await convertReverse({ sourceFiles: files.sourceFiles, outputDir: files.outputDir, targetVersion: 16 });
    } else {
      const phpDir = path.join(files.root, 'php');
      await fs.mkdir(phpDir);
      await fs.writeFile(path.join(phpDir, 'one.php'), `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->bigInteger('id')->primary(); }); }
};`);
      report = await convertDirectory({ inputDir: phpDir, outputDir: files.outputDir, targetVersion: 16 });
    }
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some(item => item.code === 'RECOVERY_DIRECTION_MISMATCH'), JSON.stringify(report.diagnostics));
    assert.equal(await fs.readFile(path.join(files.outputDir, pending.outputName), 'utf8'), pending.content);
    assert.equal(await fs.readFile(pending.journalPath, 'utf8'), pending.serialized);
  });
}

test('transcode failure after publishing the first SQL rolls back both SQL files and manifest', async t => {
  const files = await fixture(t, ['first.sql', 'second.sql']);
  const opts = options(files);
  assert.equal((await convertTranscode(opts)).ok, true);
  const originals = new Map();
  for (const name of ['first.sql', 'second.sql', MANIFEST]) originals.set(name, await fs.readFile(path.join(files.outputDir, name), 'utf8'));
  await fs.writeFile(files.sourceFiles[0], sql('changed_first'));
  await fs.writeFile(files.sourceFiles[1], sql('changed_second'));
  const link = fs.link;
  let injected = false;
  let firstPublished = false;
  t.mock.method(fs, 'link', async (from, to) => {
    if (!injected && to === path.join(files.outputDir, 'second.sql')) {
      assert.equal(firstPublished, true);
      injected = true;
      throw Object.assign(new Error('simulated SQL publication failure'), { code: 'EIO' });
    }
    await link(from, to);
    if (to === path.join(files.outputDir, 'first.sql')) firstPublished = true;
  });
  const report = await convertTranscode({ ...opts, guard: false });
  assert.equal(injected, true);
  assert.equal(report.ok, false);
  assert.equal(report.written, 0);
  assert.ok(report.diagnostics.some(item => item.code === 'EIO'));
  for (const [name, before] of originals) assert.equal(await fs.readFile(path.join(files.outputDir, name), 'utf8'), before);
  assert.ok(report.backupDir);
  for (const [name, before] of originals) assert.equal(await fs.readFile(path.join(report.backupDir, name), 'utf8'), before);
  await assert.rejects(fs.stat(path.join(files.outputDir, '.migration-sql-transaction.json')), { code: 'ENOENT' });
});

for (const corruption of [{ sourceDialect: 'sqlite' }, { targetVersion: '16' }, { targetDialect: 'mysql', targetVersion: '8.3' }]) {
  test(`transcode rejects invalid manifest dialect/version with guard disabled: ${JSON.stringify(corruption)}`, async t => {
    const files = await fixture(t);
    const opts = options(files);
    assert.equal((await convertTranscode(opts)).ok, true);
    const manifestPath = path.join(files.outputDir, MANIFEST);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    Object.assign(manifest, corruption);
    const invalid = JSON.stringify(manifest);
    await fs.writeFile(manifestPath, invalid);
    const output = await fs.readFile(path.join(files.outputDir, '示例.sql'), 'utf8');
    const report = await convertTranscode({ ...opts, guard: false });
    assert.equal(report.ok, false);
    assert.equal(report.diagnostics[0].code, 'INVALID_MANIFEST');
    assert.equal(await fs.readFile(manifestPath, 'utf8'), invalid);
    assert.equal(await fs.readFile(path.join(files.outputDir, '示例.sql'), 'utf8'), output);
  });
}
