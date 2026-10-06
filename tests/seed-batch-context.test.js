import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { previewReverse, convertReverse } from '../src/core/reverse-workspace.js';
import { previewTranscode, convertTranscode } from '../src/core/transcode-workspace.js';

const structure = (type = 'int8') => `CREATE TABLE product (id ${type} NOT NULL, name varchar(255), PRIMARY KEY (id));`;
const seed = "INSERT INTO product (id, name) VALUES (1, 'seed-only-value');";

async function fixture(t, sources) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sql-seed-context-'));
  const inputDir = path.join(root, 'input'), outputDir = path.join(root, 'output');
  await fs.mkdir(inputDir);
  const sourceFiles = [];
  for (const [name, content] of Object.entries(sources)) {
    const file = path.join(inputDir, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    sourceFiles.push(file);
  }
  t.after(async () => {
    assert.ok(root.startsWith(path.join(os.tmpdir(), 'sql-seed-context-')));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, inputDir, outputDir, sourceFiles };
}

const reverseOptions = files => ({ sourceFiles: files.sourceFiles, outputDir: files.outputDir, targetVersion: 16 });
const transcodeOptions = files => ({ sourceFiles: files.sourceFiles, outputDir: files.outputDir, sourceDialect: 'postgresql', sourceVersion: 16, targetDialect: 'postgresql', targetVersion: 18 });

test('reverse resolves all selected schemas before seed files without merging their outputs', async t => {
  const files = await fixture(t, { 'a-seeders.sql': seed, 'z-schema.sql': structure() });
  const report = await previewReverse(reverseOptions(files));
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  const seeder = report.files.find(file => file.sourceName === 'a-seeders.sql');
  const provider = report.files.find(file => file.sourceName === 'z-schema.sql');
  assert.match(seeder.php, /Schema::seed\(/);
  assert.doesNotMatch(seeder.php, /Schema::(?:create|drop)/);
  assert.match(seeder.php, /seed-only-value/);
  assert.doesNotMatch(provider.php, /seed-only-value/);
  assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['z-schema.sql']);
  assert.deepEqual(seeder.verification.dependencies, seeder.schemaDependencies);
  assert.match(seeder.schemaDependencies[0].sourceHash, /^[a-f0-9]{64}$/);
  await assert.rejects(fs.stat(files.outputDir), { code: 'ENOENT' });
});

test('matching basename seeders prefer their exact selected sibling over an incompatible old schema', async t => {
  const files = await fixture(t, { 'mall-old.sql': structure('int4'), 'mall-new-seeders.sql': seed, 'mall-new.sql': structure() });
  const report = await previewReverse(reverseOptions(files));
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  const seeder = report.files.find(file => file.sourceName === 'mall-new-seeders.sql');
  assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['mall-new.sql']);
  assert.ok(seeder.warnings.some(item => item.code === 'SQL_SCHEMA_CONTEXT_PAIRED'));
});

test('distinct schema providers without an exact sibling are reported as ambiguous', async t => {
  const files = await fixture(t, { 'a.sql': structure('int4'), 'b.sql': structure(), 'unpaired-seeders.sql': seed });
  const report = await convertReverse(reverseOptions(files));
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.code === 'AMBIGUOUS_SQL_TABLE_CONTEXT'), JSON.stringify(report.diagnostics));
  assert.equal(report.written, 0);
  await assert.rejects(fs.stat(path.join(files.outputDir, 'a.php')), { code: 'ENOENT' });
});

test('equivalent providers jointly document dependencies, without including provider seed data', async t => {
  const files = await fixture(t, { 'a.sql': `${structure()}\nINSERT INTO product (id,name) VALUES (2,'provider-a');`, 'b.sql': structure(), 'data.sql': seed });
  const report = await previewReverse(reverseOptions(files));
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  const seeder = report.files.find(file => file.sourceName === 'data.sql');
  assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['a.sql', 'b.sql']);
  assert.doesNotMatch(seeder.php, /provider-a/);
});

test('a single seed file never discovers an unselected neighboring schema', async t => {
  const files = await fixture(t, { 'mall.sql': structure(), 'mall-seeders.sql': seed });
  const provider = files.sourceFiles[0];
  const open = fs.open;
  let providerReads = 0;
  t.mock.method(fs, 'open', async (file, ...args) => { if (file === provider) providerReads++; return open(file, ...args); });
  const report = await previewReverse({ ...reverseOptions(files), sourceFiles: [files.sourceFiles[1]] });
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.code === 'UNRESOLVED_SQL_TABLE'));
  assert.equal(providerReads, 0);
});

test('invalid schema providers still fail the complete selected batch', async t => {
  const files = await fixture(t, { 'schema.sql': structure(), 'invalid.sql': 'CREATE TABLE broken (', 'seed.sql': seed });
  const report = await convertReverse(reverseOptions(files));
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.some(item => item.file === 'invalid.sql' && item.code === 'SQL_SYNTAX_ERROR'));
  await assert.rejects(fs.stat(path.join(files.outputDir, 'seed.php')), { code: 'ENOENT' });
});

test('reverse persists dependencies and refuses changed or deselected providers', async t => {
  const files = await fixture(t, { 'schema.sql': structure(), 'seed.sql': seed });
  const opts = reverseOptions(files);
  const initial = await convertReverse(opts);
  assert.equal(initial.ok, true, JSON.stringify(initial.diagnostics));
  const manifestPath = path.join(files.outputDir, '.migration-php-manifest.json');
  const manifestBytes = await fs.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestBytes);
  assert.deepEqual(manifest.entries.find(entry => entry.sourceName === 'seed.sql').schemaDependencies, initial.files.find(file => file.sourceName === 'seed.sql').schemaDependencies);
  const missing = await convertReverse({ ...opts, sourceFiles: [files.sourceFiles[1]] });
  assert.equal(missing.ok, false);
  assert.ok(missing.diagnostics.some(item => item.code === 'SOURCE_NOT_SELECTED'));
  await fs.appendFile(files.sourceFiles[0], '\n-- changed schema');
  const changed = await convertReverse(opts);
  assert.equal(changed.ok, false);
  assert.ok(changed.diagnostics.some(item => item.code === 'SOURCE_CHANGED'));
  assert.equal(await fs.readFile(manifestPath, 'utf8'), manifestBytes);
});

for (const targetDialect of ['postgresql', 'mysql']) {
  test(`transcode ${targetDialect} retains seed-only output and dependency metadata`, async t => {
    const files = await fixture(t, { 'a-seeders.sql': seed, 'z-schema.sql': structure() });
    const report = await convertTranscode({ ...transcodeOptions(files), targetDialect, targetVersion: targetDialect === 'mysql' ? '8.4' : 18 });
    assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
    const seeder = report.files.find(file => file.sourceName === 'a-seeders.sql');
    assert.match(seeder.sql, /INSERT INTO/);
    assert.doesNotMatch(seeder.sql, /(?:CREATE|DROP) TABLE/);
    assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['z-schema.sql']);
    const manifest = JSON.parse(await fs.readFile(path.join(files.outputDir, '.sql-transcode-manifest.json'), 'utf8'));
    assert.deepEqual(manifest.entries.find(entry => entry.sourceName === 'a-seeders.sql').schemaDependencies, seeder.schemaDependencies);
  });
}

test('recursive folder mode preserves exact sibling pairing and relative output paths', async t => {
  const files = await fixture(t, { 'first/mall.sql': structure(), 'first/mall-seeders.sql': seed, 'other/mall.sql': structure('int4') });
  const report = await previewReverse({ inputDir: files.inputDir, outputDir: files.outputDir, targetVersion: 16 });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  const seeder = report.files.find(file => file.sourceName === 'first/mall-seeders.sql');
  assert.equal(seeder.outputName, 'first/mall-seeders.php');
  assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['first/mall.sql']);
});

test('MySQL selected providers support independent seed migrations', async t => {
  const files = await fixture(t, { 'schema.sql': 'CREATE TABLE product (id bigint NOT NULL, name varchar(255), PRIMARY KEY (id));', 'seed.sql': seed });
  const report = await previewReverse({ ...reverseOptions(files), dialect: 'mysql', targetVersion: '8.4' });
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  const seeder = report.files.find(file => file.sourceName === 'seed.sql');
  assert.match(seeder.php, /Schema::seed\(/);
  assert.doesNotMatch(seeder.php, /Schema::create\(/);
  assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['schema.sql']);
});

test('exact siblings resolve their own tables and use unique providers for missing tables', async t => {
  const files = await fixture(t, { 'mall.sql': structure(), 'mall-seeders.sql': `${seed}\nINSERT INTO other (id) VALUES (9);`, 'other.sql': 'CREATE TABLE other (id int8);', 'old.sql': structure('int4') });
  const report = await previewReverse(reverseOptions(files));
  assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
  const seeder = report.files.find(file => file.sourceName === 'mall-seeders.sql');
  assert.deepEqual(seeder.schemaDependencies.map(item => item.sourceName), ['mall.sql', 'other.sql']);
  assert.ok(seeder.warnings.some(item => item.code === 'SQL_SCHEMA_CONTEXT_PAIRED'));
  assert.ok(seeder.warnings.some(item => item.code === 'SQL_SCHEMA_CONTEXT_USED'));
});

for (const direction of ['reverse', 'transcode']) {
  const convert = direction === 'reverse' ? convertReverse : convertTranscode;
  const getOptions = direction === 'reverse' ? reverseOptions : transcodeOptions;
  const extension = direction === 'reverse' ? 'php' : 'sql';
  const manifestName = direction === 'reverse' ? '.migration-php-manifest.json' : '.sql-transcode-manifest.json';
  for (const change of ['provider-edit', 'provider-lock', 'selection-add']) {
    test(`${direction} rolls back seed output if ${change} occurs during publication`, async t => {
      const files = await fixture(t, { 'a-seed.sql': seed, 'z-schema.sql': structure() });
      const opts = getOptions(files);
      if (change === 'selection-add') { delete opts.sourceFiles; opts.inputDir = files.inputDir; }
      const link = fs.link;
      let injected = false;
      t.mock.method(fs, 'link', async (from, to) => {
        await link(from, to);
        if (!injected && to === path.join(files.outputDir, `a-seed.${extension}`)) {
          injected = true;
          if (change === 'provider-edit') await fs.appendFile(files.sourceFiles[1], '\n-- changed after seed publication');
          if (change === 'provider-lock') await fs.writeFile(path.join(files.inputDir, '.migration-sql.lock'), '{}');
          if (change === 'selection-add') await fs.writeFile(path.join(files.inputDir, 'added.sql'), 'CREATE TABLE added (id int8);');
        }
      });
      const report = await convert(opts);
      assert.equal(injected, true);
      assert.equal(report.ok, false);
      assert.ok(report.diagnostics.some(item => item.code === (change === 'provider-lock' ? 'WORKSPACE_LOCKED' : 'CONCURRENT_CHANGE')), JSON.stringify(report.diagnostics));
      await assert.rejects(fs.stat(path.join(files.outputDir, `a-seed.${extension}`)), { code: 'ENOENT' });
      await assert.rejects(fs.stat(path.join(files.outputDir, `z-schema.${extension}`)), { code: 'ENOENT' });
      await assert.rejects(fs.stat(path.join(files.outputDir, manifestName)), { code: 'ENOENT' });
    });
  }

  test(`${direction} rejects unregistered dependency metadata without reading its path`, async t => {
    const files = await fixture(t, { 'schema.sql': structure(), 'seed.sql': seed });
    const opts = getOptions(files);
    const initial = await convert(opts);
    assert.equal(initial.ok, true, JSON.stringify(initial.diagnostics));
    const manifestPath = path.join(files.outputDir, manifestName);
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const external = path.join(files.root, 'external.sql');
    await fs.writeFile(external, 'CREATE TABLE external (id int8);');
    manifest.entries.find(entry => entry.sourceName === 'seed.sql').schemaDependencies[0].sourcePath = external;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const open = fs.open;
    let externalReads = 0;
    t.mock.method(fs, 'open', async (file, ...args) => { if (file === external) externalReads++; return open(file, ...args); });
    const report = await convert(opts);
    assert.equal(report.ok, false);
    assert.ok(report.diagnostics.some(item => item.code === 'INVALID_MANIFEST'));
    assert.equal(externalReads, 0);
  });
}
