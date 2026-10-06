import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { previewReverse, convertReverse } from '../src/core/reverse-workspace.js';

const MANIFEST = '.migration-php-manifest.json';
const sql = name => `CREATE TABLE public.${name} (id int8 NOT NULL, PRIMARY KEY (id));\n`;

async function fixture(t, names = ['demo.sql']) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reverse-folder-'));
  const inputDir = path.join(root, 'sql');
  const outputDir = path.join(inputDir, 'migration');
  await fs.mkdir(inputDir);
  for (const [index, name] of names.entries()) {
    const target = path.join(inputDir, ...name.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, sql(`demo_${index}`));
  }
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(path.join(path.resolve(os.tmpdir()), 'reverse-folder-')));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, inputDir, outputDir, targetVersion: 16, guard: true };
}

test('reverse directory preserves nested relative paths and allows a nested output folder', async t => {
  const options = await fixture(t, ['one/demo.sql', 'two/demo.sql', '中文/案例.SQL']);
  await fs.writeFile(path.join(options.inputDir, 'readme.txt'), 'ignore');
  const preview = await previewReverse(options);
  assert.equal(preview.ok, true, JSON.stringify(preview.diagnostics));
  assert.deepEqual(preview.files.map(file => file.outputName), ['one/demo.php', 'two/demo.php', '中文/案例.php']);
  assert.ok(preview.files.every(file => file.verification.semanticEqual));
  await assert.rejects(fs.stat(options.outputDir), { code: 'ENOENT' });
  const result = await convertReverse(options);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.equal(result.written, 3);
  const manifest = JSON.parse(await fs.readFile(path.join(options.outputDir, MANIFEST), 'utf8'));
  assert.equal(manifest.schemaVersion, 2);
  assert.equal(manifest.inputRoot, options.inputDir);
  assert.deepEqual(manifest.entries.map(entry => entry.sourceName), ['one/demo.sql', 'two/demo.sql', '中文/案例.SQL']);
  for (const file of result.files) assert.equal(await fs.readFile(path.join(options.outputDir, file.outputName), 'utf8'), file.php);
  const again = await convertReverse(options);
  assert.equal(again.ok, true, JSON.stringify(again.diagnostics));
  assert.equal(again.written, 0);
  assert.equal(again.skipped, 3);
});

test('reverse directory excludes its output and tool backup/transaction directories at every depth', async t => {
  const options = await fixture(t);
  for (const name of ['migration/old.sql', '.migration-sql-backups/old.sql', 'deep/.MIGRATION-SQL-TRANSACTIONS/old.sql']) {
    const target = path.join(options.inputDir, ...name.split('/'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, 'this must never be parsed');
  }
  const result = await convertReverse(options);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.deepEqual(result.files.map(file => file.sourceName), ['demo.sql']);
  assert.equal(await fs.readFile(path.join(options.outputDir, 'old.sql'), 'utf8'), 'this must never be parsed');
});

test('reverse directory rejects mixed modes, invalid paths, empty folders and ancestor output', async t => {
  const options = await fixture(t);
  const cases = [
    [{ ...options, sourceFiles: [] }, 'INVALID_INPUT_MODE'],
    [{ ...options, sourceFiles: [path.join(options.inputDir, 'demo.sql')] }, 'INVALID_INPUT_MODE'],
    [{ ...options, inputDir: null }, 'INVALID_PATH'],
    [{ ...options, inputDir: 'relative' }, 'INVALID_PATH'],
    [{ ...options, inputDir: path.join(options.inputDir, 'demo.sql') }, 'INVALID_PATH'],
    [{ ...options, outputDir: options.inputDir }, 'OVERLAPPING_DIRECTORIES'],
    [{ ...options, outputDir: options.root }, 'OVERLAPPING_DIRECTORIES'],
  ];
  for (const [input, code] of cases) {
    const result = await convertReverse(input);
    assert.equal(result.ok, false);
    assert.ok(result.diagnostics.some(item => item.code === code), JSON.stringify(result.diagnostics));
  }
  const empty = path.join(options.root, 'empty');
  await fs.mkdir(empty);
  const result = await convertReverse({ ...options, inputDir: empty });
  assert.ok(result.diagnostics.some(item => item.code === 'EMPTY_INPUT'));
  await assert.rejects(fs.stat(options.outputDir), { code: 'ENOENT' });
});

test('reverse directory detects Windows case-insensitive output collisions', async t => {
  const options = await fixture(t);
  const readdir = fs.readdir;
  t.mock.method(fs, 'readdir', async (target, ...args) => {
    const entries = await readdir(target, ...args);
    if (target === options.inputDir) entries.push({ name: 'DEMO.SQL', isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true });
    return entries;
  });
  const result = await previewReverse(options);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(item => item.code === 'OUTPUT_COLLISION'), JSON.stringify(result.diagnostics));
});

test('reverse directory rejects junction roots and members', async t => {
  const options = await fixture(t);
  const outside = path.join(options.root, 'outside');
  await fs.mkdir(outside);
  const redirect = path.join(options.root, 'redirect');
  try { await fs.symlink(options.inputDir, redirect, 'junction'); } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('directory links unavailable');
    throw error;
  }
  const rootResult = await previewReverse({ ...options, inputDir: redirect });
  assert.ok(rootResult.diagnostics.some(item => item.code === 'UNSAFE_PATH'));
  await fs.symlink(outside, path.join(options.inputDir, 'redirect'), 'junction');
  const memberResult = await previewReverse(options);
  assert.ok(memberResult.diagnostics.some(item => item.code === 'UNSAFE_PATH'));
});

test('reverse directory allows additions while guard blocks changed and removed inputs', async t => {
  const options = await fixture(t, ['nested/demo.sql']);
  assert.equal((await convertReverse(options)).ok, true);
  await fs.writeFile(path.join(options.inputDir, 'new.sql'), sql('new_table'));
  const added = await convertReverse(options);
  assert.equal(added.ok, true, JSON.stringify(added.diagnostics));
  assert.equal(added.written, 1);
  assert.equal(added.skipped, 1);
  const manifestPath = path.join(options.outputDir, MANIFEST);
  const manifest = await fs.readFile(manifestPath, 'utf8');
  const sourcePath = path.join(options.inputDir, 'nested', 'demo.sql');
  await fs.appendFile(sourcePath, '-- changed');
  const changed = await convertReverse(options);
  assert.ok(changed.diagnostics.some(item => item.code === 'SOURCE_CHANGED'));
  await fs.unlink(sourcePath);
  const removed = await convertReverse(options);
  assert.ok(removed.diagnostics.some(item => item.code === 'SOURCE_NOT_SELECTED'));
  assert.equal(await fs.readFile(manifestPath, 'utf8'), manifest);
});

test('reverse directory guard detects nested output edits and backs them up when disabled', async t => {
  const options = await fixture(t, ['nested/demo.sql']);
  assert.equal((await convertReverse(options)).ok, true);
  const output = path.join(options.outputDir, 'nested', 'demo.php');
  const manual = '<?php // manual change';
  await fs.writeFile(output, manual);
  const guarded = await convertReverse(options);
  assert.ok(guarded.diagnostics.some(item => item.code === 'OUTPUT_CHANGED'));
  assert.equal(await fs.readFile(output, 'utf8'), manual);
  const replaced = await convertReverse({ ...options, guard: false });
  assert.equal(replaced.ok, true, JSON.stringify(replaced.diagnostics));
  assert.equal(await fs.readFile(path.join(replaced.backupDir, 'nested', 'demo.php'), 'utf8'), manual);
});

test('reverse directory requires explicit baseline reset when input root or mode changes', async t => {
  const options = await fixture(t);
  const sourceFiles = [path.join(options.inputDir, 'demo.sql')];
  const filesOptions = { sourceFiles, outputDir: options.outputDir, targetVersion: 16 };
  assert.equal((await convertReverse(filesOptions)).ok, true);
  const manifestPath = path.join(options.outputDir, MANIFEST);
  const original = await fs.readFile(manifestPath, 'utf8');
  assert.equal(JSON.parse(original).schemaVersion, 1);
  const blocked = await convertReverse(options);
  assert.ok(blocked.diagnostics.some(item => item.code === 'BASELINE_INPUT_CHANGED'));
  assert.equal(await fs.readFile(manifestPath, 'utf8'), original);
  const upgraded = await convertReverse({ ...options, guard: false });
  assert.equal(upgraded.ok, true, JSON.stringify(upgraded.diagnostics));
  assert.equal(await fs.readFile(path.join(upgraded.backupDir, MANIFEST), 'utf8'), original);
  assert.equal(JSON.parse(await fs.readFile(manifestPath, 'utf8')).schemaVersion, 2);
  const returnToFiles = await previewReverse(filesOptions);
  assert.ok(returnToFiles.diagnostics.some(item => item.code === 'BASELINE_INPUT_CHANGED'));
  const otherInput = path.join(options.root, 'other');
  await fs.mkdir(otherInput);
  await fs.copyFile(sourceFiles[0], path.join(otherInput, 'demo.sql'));
  const otherRoot = await previewReverse({ ...options, inputDir: otherInput });
  assert.ok(otherRoot.diagnostics.some(item => item.code === 'BASELINE_INPUT_CHANGED'));
});

test('reverse directory rejects forged manifest paths even when guard is disabled', async t => {
  const options = await fixture(t, ['nested/demo.sql']);
  assert.equal((await convertReverse(options)).ok, true);
  const manifestPath = path.join(options.outputDir, MANIFEST);
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.entries[0].sourceName = '../outside.sql';
  manifest.entries[0].outputName = '../outside.php';
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  const result = await convertReverse({ ...options, guard: false });
  assert.ok(result.diagnostics.some(item => item.code === 'INVALID_MANIFEST'));
});

test('reverse guard does not read source or output of unselected manifest entries', async t => {
  const options = await fixture(t, ['first.sql', 'second.sql']);
  assert.equal((await convertReverse(options)).ok, true);
  const unselected = [path.join(options.inputDir, 'second.sql'), path.join(options.outputDir, 'second.php')];
  const readFile = fs.readFile;
  const open = fs.open;
  const unexpected = [];
  for (const [method, original] of [['readFile', readFile], ['open', open]]) {
    t.mock.method(fs, method, async (target, ...args) => {
      if (unselected.includes(target)) unexpected.push(target);
      return original(target, ...args);
    });
  }
  const result = await previewReverse({ sourceFiles: [path.join(options.inputDir, 'first.sql')], outputDir: options.outputDir, targetVersion: 16 });
  assert.ok(result.diagnostics.some(item => item.code === 'SOURCE_NOT_SELECTED'));
  assert.deepEqual(unexpected, []);
});

test('reverse directory rolls back all output if a SQL member appears during publication', async t => {
  const options = await fixture(t, ['nested/first.sql', 'second.sql']);
  const link = fs.link;
  let injected = false;
  t.mock.method(fs, 'link', async (from, to) => {
    await link(from, to);
    if (!injected && to === path.join(options.outputDir, 'nested', 'first.php')) {
      injected = true;
      await fs.writeFile(path.join(options.inputDir, 'new.sql'), sql('unexpected'));
    }
  });
  const result = await convertReverse(options);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(item => item.code === 'CONCURRENT_CHANGE'), JSON.stringify(result.diagnostics));
  await assert.rejects(fs.stat(path.join(options.outputDir, 'nested', 'first.php')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(options.outputDir, MANIFEST)), { code: 'ENOENT' });
});

test('reverse directory refuses active or interrupted SQL input workspaces', async t => {
  const options = await fixture(t, ['nested/demo.sql']);
  for (const folder of [options.root, options.inputDir, path.join(options.inputDir, 'nested')]) {
    for (const [name, code] of [['.migration-sql.lock', 'WORKSPACE_LOCKED'], ['.migration-sql-transaction.json', 'RECOVERY_REQUIRED']]) {
      const marker = path.join(folder, name);
      await fs.writeFile(marker, '{}');
      const result = await convertReverse(options);
      assert.equal(result.ok, false);
      assert.ok(result.diagnostics.some(item => item.code === code), JSON.stringify(result.diagnostics));
      assert.equal(await fs.readFile(marker, 'utf8'), '{}');
      await fs.unlink(marker);
    }
  }
  await assert.rejects(fs.stat(options.outputDir), { code: 'ENOENT' });
});

test('reverse directory rolls back when input publication starts during output commit', async t => {
  const options = await fixture(t, ['nested/first.sql', 'second.sql']);
  const link = fs.link;
  let injected = false;
  t.mock.method(fs, 'link', async (from, to) => {
    await link(from, to);
    if (!injected && to === path.join(options.outputDir, 'nested', 'first.php')) {
      injected = true;
      await fs.writeFile(path.join(options.inputDir, 'nested', '.migration-sql.lock'), '{}');
    }
  });
  const result = await convertReverse(options);
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(item => item.code === 'WORKSPACE_LOCKED'), JSON.stringify(result.diagnostics));
  await assert.rejects(fs.stat(path.join(options.outputDir, 'nested', 'first.php')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(options.outputDir, MANIFEST)), { code: 'ENOENT' });
});

test('reverse directory keeps file and batch size limits before parsing', async t => {
  const options = await fixture(t, ['a.sql', 'b.sql', 'c.sql', 'd.sql', 'e.sql']);
  const first = await fs.open(path.join(options.inputDir, 'a.sql'), 'r+');
  await first.truncate(32 * 1024 * 1024 + 1);
  await first.close();
  assert.ok((await previewReverse(options)).diagnostics.some(item => item.code === 'SOURCE_TOO_LARGE'));
  for (const name of ['a.sql', 'b.sql', 'c.sql', 'd.sql', 'e.sql']) {
    const file = await fs.open(path.join(options.inputDir, name), 'r+');
    await file.truncate(26 * 1024 * 1024);
    await file.close();
  }
  assert.ok((await previewReverse(options)).diagnostics.some(item => item.code === 'BATCH_TOO_LARGE'));
  await assert.rejects(fs.stat(options.outputDir), { code: 'ENOENT' });
});
