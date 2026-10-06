import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { previewDirectory, convertDirectory } from '../src/core/workspace.js';

const MANIFEST = '.migration-sql-manifest.json';
const php = name => `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    public function up(): void {
        Schema::create('${name}', static function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->string('name')->nullable();
        });
    }
};`;

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'migration-forward-files-'));
  const left = path.join(root, 'left');
  const right = path.join(root, 'right');
  const outputDir = path.join(root, 'output');
  await fs.mkdir(left);
  await fs.mkdir(right);
  const first = path.join(left, 'migrations.001.php');
  const second = path.join(right, '002.php');
  await fs.writeFile(first, php('first'));
  await fs.writeFile(second, php('second'));
  t.after(async () => {
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'migration-forward-files-')));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, left, right, first, second, options: { sourceFiles: [first, second], outputDir, targetVersion: 16, guard: true } };
}

test('explicit PHP selection only reads selected migrations and publishes flat output names', async t => {
  const { first, left, options } = await fixture(t);
  await fs.writeFile(path.join(left, 'unselected.php'), '<?php invalid migration');
  const preview = await previewDirectory(options);
  assert.equal(preview.ok, true, JSON.stringify(preview.diagnostics));
  assert.deepEqual(preview.files.map(file => file.outputName), ['001.sql', '002.sql']);
  assert.equal(preview.files[0].sourcePath, first);
  await assert.rejects(fs.stat(options.outputDir), { code: 'ENOENT' });
  const converted = await convertDirectory(options);
  assert.equal(converted.ok, true, JSON.stringify(converted.diagnostics));
  assert.equal(converted.written, 2);
  const manifest = JSON.parse(await fs.readFile(path.join(options.outputDir, MANIFEST), 'utf8'));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.selectionMode, 'files');
  assert.deepEqual(manifest.entries.map(entry => entry.sourcePath), options.sourceFiles);
  const again = await convertDirectory({ ...options, sourceFiles: [...options.sourceFiles].reverse() });
  assert.equal(again.ok, true, JSON.stringify(again.diagnostics));
  assert.equal(again.written, 0);
  assert.equal(again.skipped, 2);
});

test('directory PHP input rejects invalid UTF-8 instead of changing literal values for either dialect', async t => {
  const { first, left, root } = await fixture(t);
  const [before, after] = php('first').replace('nullable()', "nullable()->default('__BYTES__')").split('__BYTES__');
  await fs.writeFile(first, Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]));
  for (const [dialect, targetVersion] of [['postgresql', 16], ['mysql', '8.4']]) {
    const outputDir = path.join(root, `invalid-${dialect}`);
    const report = await previewDirectory({ inputDir: left, outputDir, dialect, targetVersion, guard: true });
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some(item => item.code === 'UNSUPPORTED_ENCODING'));
    await assert.rejects(fs.stat(outputDir), { code: 'ENOENT' });
  }
});

test('single file conversion can append selected new migrations without losing baseline', async t => {
  const { first, options } = await fixture(t);
  assert.equal((await convertDirectory({ ...options, sourceFiles: [first] })).ok, true);
  const updated = await convertDirectory(options);
  assert.equal(updated.ok, true, JSON.stringify(updated.diagnostics));
  assert.equal(updated.written, 1);
  assert.equal(updated.skipped, 1);
});

test('selection rejects duplicates, collisions, ambiguous modes and invalid file paths', async t => {
  const { first, left, right, options } = await fixture(t);
  for (const sourceFiles of [[], [first, first], [first, path.join(right, '001.php')], [first, path.join(right, 'MIGRATIONS.001.PHP')], ['relative.php'], [left], [path.join(left, '001.sql')]]) {
    const report = await previewDirectory({ ...options, sourceFiles });
    assert.equal(report.ok, false, JSON.stringify(sourceFiles));
  }
  assert.ok((await previewDirectory({ ...options, inputDir: left })).diagnostics.some(item => item.code === 'INVALID_OPTIONS'));
  assert.ok((await previewDirectory({ ...options, outputDir: left })).diagnostics.some(item => item.code === 'OVERLAPPING_DIRECTORIES'));
});

test('guard detects modified PHP and SQL and backs up approved replacements', async t => {
  const { first, options } = await fixture(t);
  assert.equal((await convertDirectory(options)).ok, true);
  const manifestPath = path.join(options.outputDir, MANIFEST);
  const beforeManifest = await fs.readFile(manifestPath);
  const output = path.join(options.outputDir, '001.sql');
  await fs.writeFile(first, php('modified'));
  await fs.writeFile(output, '-- manually edited SQL');
  const stopped = await convertDirectory(options);
  assert.equal(stopped.ok, false);
  assert.ok(stopped.diagnostics.some(item => item.code === 'SOURCE_CHANGED'));
  assert.ok(stopped.diagnostics.some(item => item.code === 'OUTPUT_CHANGED'));
  assert.deepEqual(await fs.readFile(manifestPath), beforeManifest);
  const replaced = await convertDirectory({ ...options, guard: false });
  assert.equal(replaced.ok, true, JSON.stringify(replaced.diagnostics));
  assert.equal(await fs.readFile(path.join(replaced.backupDir, '001.sql'), 'utf8'), '-- manually edited SQL');
  assert.deepEqual(await fs.readFile(path.join(replaced.backupDir, MANIFEST)), beforeManifest);
});

test('guard rejects unselected baseline entries without reading their sources', async t => {
  const { first, second, options } = await fixture(t);
  assert.equal((await convertDirectory(options)).ok, true);
  const open = fs.open;
  const readFile = fs.readFile;
  t.mock.method(fs, 'open', async (target, ...args) => {
    assert.notEqual(target, second, 'unselected source must not be opened');
    return open(target, ...args);
  });
  t.mock.method(fs, 'readFile', async (target, ...args) => {
    assert.notEqual(target, second, 'unselected source must not be read');
    return readFile(target, ...args);
  });
  const stopped = await previewDirectory({ ...options, sourceFiles: [first] });
  assert.equal(stopped.ok, false);
  assert.ok(stopped.diagnostics.some(item => item.code === 'SOURCE_NOT_SELECTED' && item.file === '002.php'));
});

test('source/output deletion and empty selection cannot discard file baseline', async t => {
  const { second, options } = await fixture(t);
  assert.equal((await convertDirectory(options)).ok, true);
  const baseline = await fs.readFile(path.join(options.outputDir, MANIFEST));
  await fs.unlink(path.join(options.outputDir, '002.sql'));
  assert.ok((await previewDirectory(options)).diagnostics.some(item => item.code === 'OUTPUT_DELETED'));
  await fs.unlink(second);
  assert.ok((await previewDirectory(options)).diagnostics.some(item => item.code === 'SOURCE_DELETED'));
  assert.equal((await convertDirectory({ ...options, sourceFiles: [], guard: false })).ok, false);
  assert.deepEqual(await fs.readFile(path.join(options.outputDir, MANIFEST)), baseline);
});

test('directory/file baseline mode changes are guarded and retain old manifest on rebuild', async t => {
  const { first, left, options } = await fixture(t);
  const directory = { inputDir: left, outputDir: options.outputDir, targetVersion: 16 };
  assert.equal((await convertDirectory(directory)).ok, true);
  const legacyManifest = await fs.readFile(path.join(options.outputDir, MANIFEST));
  assert.equal(JSON.parse(legacyManifest).schemaVersion, 1);
  const selected = { ...options, sourceFiles: [first] };
  assert.ok((await previewDirectory(selected)).diagnostics.some(item => item.code === 'BASELINE_MODE_CHANGED'));
  assert.deepEqual(await fs.readFile(path.join(options.outputDir, MANIFEST)), legacyManifest);
  const fileMode = await convertDirectory({ ...selected, guard: false });
  assert.equal(fileMode.ok, true, JSON.stringify(fileMode.diagnostics));
  assert.deepEqual(await fs.readFile(path.join(fileMode.backupDir, MANIFEST)), legacyManifest);
  assert.ok((await previewDirectory(directory)).diagnostics.some(item => item.code === 'BASELINE_MODE_CHANGED'));
  const restored = await convertDirectory({ ...directory, guard: false });
  assert.equal(restored.ok, true, JSON.stringify(restored.diagnostics));
  assert.equal(JSON.parse(await fs.readFile(path.join(restored.backupDir, MANIFEST))).schemaVersion, 2);
});

test('PHP explicit sources require UTF-8, a regular file and bounded sizes', async t => {
  const { first, second, options } = await fixture(t);
  await fs.writeFile(first, Buffer.from([0x3c, 0x3f, 0x70, 0x68, 0x70, 0xff]));
  assert.ok((await previewDirectory(options)).diagnostics.some(item => item.code === 'UNSUPPORTED_ENCODING'));
  await fs.unlink(first);
  await fs.mkdir(first);
  assert.ok((await previewDirectory(options)).diagnostics.some(item => item.code === 'INVALID_SOURCE'));
  const handle = await fs.open(second, 'r+');
  try { await handle.truncate(32 * 1024 * 1024 + 1); } finally { await handle.close(); }
  assert.ok((await previewDirectory({ ...options, sourceFiles: [second] })).diagnostics.some(item => item.code === 'SOURCE_TOO_LARGE'));
});

test('combined PHP selection size cannot exceed the batch limit', async t => {
  const { left, options } = await fixture(t);
  const sourceFiles = [];
  for (let index = 0; index < 5; index++) {
    const source = path.join(left, `large-${index}.php`);
    const handle = await fs.open(source, 'w');
    try { await handle.truncate(27 * 1024 * 1024); } finally { await handle.close(); }
    sourceFiles.push(source);
  }
  assert.ok((await previewDirectory({ ...options, sourceFiles })).diagnostics.some(item => item.code === 'BATCH_TOO_LARGE'));
});

test('selected PHP respects reverse publisher locks and journals on ancestors', async t => {
  const { root, options } = await fixture(t);
  const journal = path.join(root, '.migration-sql-transaction.json');
  await fs.writeFile(journal, '{}');
  assert.ok((await previewDirectory(options)).diagnostics.some(item => item.code === 'RECOVERY_REQUIRED'));
  await fs.unlink(journal);
  await fs.writeFile(path.join(root, '.migration-sql.lock'), '{}');
  assert.ok((await previewDirectory(options)).diagnostics.some(item => item.code === 'WORKSPACE_LOCKED'));
  await assert.rejects(fs.stat(options.outputDir), { code: 'ENOENT' });
});

test('PHP selection rejects redirected source parents without reading outside files', async t => {
  const { root, left, options } = await fixture(t);
  const redirected = path.join(root, 'redirected');
  try { await fs.symlink(left, redirected, 'junction'); } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('test account cannot create directory links');
    throw error;
  }
  const report = await previewDirectory({ ...options, sourceFiles: [path.join(redirected, 'migrations.001.php')] });
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.code === 'UNSAFE_PATH'));
});

test('a reverse writer starting during forward publication triggers rollback', async t => {
  const { right, options } = await fixture(t);
  const link = fs.link;
  let injected = false;
  t.mock.method(fs, 'link', async (source, target) => {
    await link(source, target);
    if (!injected && target === path.join(options.outputDir, '001.sql')) {
      injected = true;
      await fs.writeFile(path.join(right, '.migration-sql.lock'), JSON.stringify({ pid: process.pid, token: 'reverse-writer' }));
    }
  });
  const report = await convertDirectory(options);
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.code === 'WORKSPACE_LOCKED'));
  await assert.rejects(fs.stat(path.join(options.outputDir, '001.sql')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(options.outputDir, MANIFEST)), { code: 'ENOENT' });
});

test('concurrent explicit source edit rolls back SQL and preserves the edit', async t => {
  const { second, options } = await fixture(t);
  const link = fs.link;
  let injected = false;
  t.mock.method(fs, 'link', async (source, target) => {
    await link(source, target);
    if (!injected && target === path.join(options.outputDir, '001.sql')) {
      injected = true;
      await fs.appendFile(second, '\n// concurrent edit');
    }
  });
  const report = await convertDirectory(options);
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.code === 'CONCURRENT_CHANGE'));
  assert.match(await fs.readFile(second, 'utf8'), /concurrent edit/);
  await assert.rejects(fs.stat(path.join(options.outputDir, '001.sql')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(options.outputDir, MANIFEST)), { code: 'ENOENT' });
});

test('invalid file-mode manifest paths cannot redirect baseline reads or output writes', async t => {
  const { options } = await fixture(t);
  assert.equal((await convertDirectory(options)).ok, true);
  const filename = path.join(options.outputDir, MANIFEST);
  const baseline = JSON.parse(await fs.readFile(filename, 'utf8'));
  for (const mutation of [entry => { entry.sourcePath = 'relative.php'; }, entry => { entry.sourceName = 123; }, entry => { entry.outputName = '../outside.sql'; }]) {
    const corrupted = structuredClone(baseline);
    mutation(corrupted.entries[0]);
    await fs.writeFile(filename, JSON.stringify(corrupted));
    assert.ok((await previewDirectory({ ...options, guard: false })).diagnostics.some(item => item.code === 'INVALID_MANIFEST'));
  }
});
