import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getTemplate } from '../src/api.js';

const cli = (...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8', windowsHide: true });
const successful = result => {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-formats-integration-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('studio-formats-integration-'));
    await fs.rm(root, { recursive: true, force: true });
  });
  const pg = path.join(root, 'postgresql');
  const php = path.join(root, 'php');
  await fs.mkdir(pg);
  await fs.mkdir(php);
  const sourceFiles = [];
  for (const table of ['first_item', 'second_item']) {
    const sqlPath = path.join(pg, `${table}.sql`);
    await fs.writeFile(sqlPath, `CREATE TABLE ${table}(id int8 NOT NULL PRIMARY KEY,title varchar(80)); INSERT INTO ${table} VALUES (9007199254740993,'中文种子');`);
    sourceFiles.push(sqlPath);
    await fs.writeFile(path.join(php, `${table}.php`), (await getTemplate('generic', { tableName: table })).content);
  }
  const files = path.join(root, 'sql-files.json');
  await fs.writeFile(files, JSON.stringify(sourceFiles));
  return { root, pg, php, files, sourceFiles, mysql: path.join(root, 'mysql'), reversed: path.join(root, 'reversed') };
}

test('legacy CLI accepts all explicit MySQL versions for templates, validation and forward/reverse commands', async t => {
  const item = await fixture(t);
  for (const version of ['5.7', '8.0', '8.4']) {
    const target = ['--dialect', 'mysql', '--mysql-version', version, '--json'];
    assert.match(successful(cli('template', '--id', 'generic', ...target)).sql, new RegExp(`MySQL ${version.replace('.', '\\.')}`));
    assert.match(successful(cli('validate', '--file', path.join(item.php, 'first_item.php'), ...target)).sql, /AUTO_INCREMENT/);
    const output = path.join(item.root, `mysql-${version}`);
    const batch = successful(cli('convert', '--input', item.php, '--output', output, ...target));
    assert.equal(batch.written, 2);
    assert.match(batch.files[0].sql, /CREATE TABLE `first_item`/);
    const reverse = successful(cli('reverse-validate', '--file', path.join(output, 'first_item.sql'), ...target));
    assert.equal(reverse.verification.semanticEqual, true);
    const reversed = successful(cli('reverse-preview', '--input', output, '--output', path.join(item.root, `php-${version}`), ...target));
    assert.equal(reversed.files.length, 2);
    assert.ok(reversed.files.every(file => file.verification.semanticEqual));
  }
  assert.match(successful(cli('template', '--id', 'generic', '--json')).sql, /PostgreSQL 16/);
  assert.match(successful(cli('validate', '--file', path.join(item.php, 'first_item.php'), '--pg-version', '18', '--json')).sql, /PostgreSQL 18/);
});

test('CLI independent formats convert selected PostgreSQL files to MySQL and a MySQL folder to PHP', async t => {
  const item = await fixture(t);
  const originals = await Promise.all(item.sourceFiles.map(file => fs.readFile(file, 'utf8')));
  const args = ['--files', item.files, '--output', item.mysql, '--source-format', 'postgresql', '--source-version', '16', '--target-format', 'mysql', '--target-version', '8.4', '--json'];
  const preview = successful(cli('preview', ...args));
  assert.equal(preview.files.length, 2);
  assert.ok(preview.files.every(file => file.verification.kind === 'cross-database' && file.verification.semanticEqual === null));
  await assert.rejects(fs.stat(item.mysql), { code: 'ENOENT' });
  assert.equal(successful(cli('convert', ...args)).written, 2);
  assert.equal(successful(cli('convert', ...args)).skipped, 2);
  const reverseArgs = ['--input', item.mysql, '--output', item.reversed, '--source-format', 'mysql', '--source-version', '8.4', '--target-format', 'php', '--json'];
  const reversed = successful(cli('convert', ...reverseArgs));
  assert.equal(reversed.written, 2);
  assert.ok(reversed.files.every(file => file.verification.semanticEqual));
  const php = await fs.readFile(path.join(item.reversed, 'first_item.php'), 'utf8');
  assert.match(php, /SqlStudio\\Schema\\Schema/);
  assert.match(php, /9007199254740993/);
  assert.match(php, /中文种子/);
  assert.deepEqual(await Promise.all(item.sourceFiles.map(file => fs.readFile(file, 'utf8'))), originals);
  const forward = successful(cli('preview', '--input', item.reversed, '--output', path.join(item.root, 'recompiled'), '--source-format', 'php', '--target-format', 'mysql', '--target-version', '5.7', '--json'));
  assert.equal(forward.files.length, 2);
});

test('CLI rejects mismatched versions, missing SQL versions, mixed flags and ambiguous selection before writing', async t => {
  const item = await fixture(t);
  const base = ['--input', item.pg, '--output', item.mysql, '--json'];
  for (const flags of [
    ['--dialect', 'mysql', '--mysql-version', '16'],
    ['--dialect', 'mysql', '--pg-version', '16'],
    ['--mysql-version', '8.4'],
    ['--source-format', 'postgresql', '--target-format', 'mysql', '--target-version', '8.4'],
    ['--source-format', 'postgresql', '--source-version', '16', '--target-format', 'mysql', '--target-version', '18'],
    ['--source-format', 'mysql', '--source-version', '8.4', '--target-format', 'php', '--target-version', '16'],
    ['--source-format', 'php', '--target-format', 'mysql', '--target-version', '8.4', '--pg-version', '16'],
    ['--source-format', 'php', '--target-format', 'mysql', '--target-version', '8.4', '--files', item.files],
  ]) {
    const result = cli('convert', ...base, ...flags);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).ok, false);
  }
  await assert.rejects(fs.stat(item.mysql), { code: 'ENOENT' });
});

test('CLI JSON errors never print API key fragments or parser excerpts', async t => {
  const item = await fixture(t);
  const invalid = path.join(item.root, 'invalid.json');
  await fs.writeFile(invalid, '{"apiKey":"fake-secret-do-not-echo", BROKEN');
  for (const flag of ['--ai-config', '--config']) {
    const result = cli('preview', '--input', item.php, '--output', item.mysql, '--pg-version', '16', flag, invalid, '--json');
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stdout + result.stderr, /fake-secret-do-not-echo|BROKEN/);
    assert.match(JSON.parse(result.stdout).diagnostics[0].message, /有效 JSON/);
  }
});

test('CLI opt-in AI uses a local OpenAI-compatible endpoint and environment key without echoing credentials', async t => {
  const item = await fixture(t);
  let requests = 0;
  const key = 'test-only-env-secret-not-a-real-key';
  const server = http.createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      let text = '';
      for await (const chunk of request) text += chunk;
      assert.ok(!text.includes(key));
      const body = JSON.parse(text);
      assert.equal(body.model, 'local-test-model');
      const message = JSON.parse(body.messages[1].content);
      assert.equal(message.instructions, '使用清晰缩进');
      requests++;
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: `-- 本地测试排版\n${message.content}` } }] }));
    } catch (error) {
      response.statusCode = 500;
      response.end('local test failed');
      server.testError = error;
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const aiConfig = path.join(item.root, 'ai.json');
  await fs.writeFile(aiConfig, JSON.stringify({ enabled: true, endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: 'local-test-model', instructions: '使用清晰缩进' }));
  const single = path.join(item.root, 'one.json');
  await fs.writeFile(single, JSON.stringify([path.join(item.php, 'first_item.php')]));
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/cli.js', 'convert', '--files', single, '--output', item.mysql, '--source-format', 'php', '--target-format', 'mysql', '--target-version', '8.4', '--ai-config', aiConfig, '--json'], { windowsHide: true, env: { ...process.env, STUDIO_AI_API_KEY: key } });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, stdout, stderr }));
  });
  if (server.testError) throw server.testError;
  const report = successful(result);
  assert.equal(requests, 1);
  assert.equal(report.written, 1);
  assert.equal(report.files[0].aiVerification.semanticEqual, true);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(key));
  assert.doesNotMatch(result.stdout, /"apiKey"/);
  assert.match(await fs.readFile(path.join(item.mysql, 'first_item.sql'), 'utf8'), /本地测试排版/);
  assert.ok(!(await fs.readFile(path.join(item.mysql, '.migration-sql-manifest.json'), 'utf8')).includes(key));
});

test('MCP exposes local-only format tools, preserves old PostgreSQL calls and supports MySQL selection/versions', async t => {
  const item = await fixture(t);
  const client = new Client({ name: 'formats-integration', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('src/mcp.js')], stderr: 'pipe' }));
  t.after(() => client.close());
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 12);
  const previewTool = tools.find(tool => tool.name === 'migration_conversion_preview');
  assert.equal(previewTool.annotations.readOnlyHint, true);
  assert.equal(previewTool.annotations.openWorldHint, false);
  assert.ok(!Object.hasOwn(previewTool.inputSchema.properties, 'ai'));
  assert.ok(!Object.hasOwn(previewTool.inputSchema.properties, 'apiKey'));
  async function call(name, args) {
    const response = await client.callTool({ name, arguments: args });
    assert.notEqual(response.isError, true, response.content?.[0]?.text);
    return JSON.parse(response.content[0].text);
  }
  const pg = await call('migration_template', { id: 'generic', targetVersion: 16 });
  assert.match(pg.sql, /PostgreSQL 16/);
  for (const version of ['5.7', '8.0', '8.4']) {
    const mysql = await call('migration_validate', { source: pg.content, dialect: 'mysql', targetVersion: version });
    assert.match(mysql.sql, /AUTO_INCREMENT/);
    const reverse = await call('migration_reverse_validate', { source: mysql.sql, dialect: 'mysql', targetVersion: version });
    assert.equal(reverse.verification.semanticEqual, true);
  }
  const args = { sourceFiles: item.sourceFiles, outputDir: item.mysql, sourceFormat: 'postgresql', sourceVersion: 16, targetFormat: 'mysql', targetVersion: '8.4' };
  assert.equal((await call('migration_conversion_preview', { ...args, sourceFiles: item.sourceFiles.slice(0, 1) })).files.length, 1);
  await assert.rejects(fs.stat(item.mysql), { code: 'ENOENT' });
  const converted = await call('migration_conversion_convert', args);
  assert.equal(converted.written, 2);
  assert.ok(converted.files.every(file => file.verification.semanticEqual === null));
  const reverse = await call('migration_conversion_convert', { inputDir: item.mysql, outputDir: item.reversed, sourceFormat: 'mysql', sourceVersion: '8.4', targetFormat: 'php' });
  assert.equal(reverse.written, 2);
  assert.ok(reverse.files.every(file => file.verification.semanticEqual));
  const legacy = await call('migration_preview', { inputDir: item.reversed, outputDir: path.join(item.root, 'legacy-mysql'), dialect: 'mysql', targetVersion: '5.7' });
  assert.equal(legacy.files.length, 2);
  assert.match((await client.getPrompt({ name: 'author_migration', arguments: { requirement: '商品表', dialect: 'mysql', targetVersion: '8.4' } })).messages[0].content.text, /MySQL 8\.4/);
  for (const overrides of [{ targetVersion: 18 }, { sourceVersion: undefined }, { inputDir: item.pg }, { sourceFormat: 'php', targetFormat: 'php' }]) {
    const invalid = await client.callTool({ name: 'migration_conversion_preview', arguments: { ...args, ...overrides } });
    assert.equal(invalid.isError, true, invalid.content?.[0]?.text);
  }
  const mismatched = await client.callTool({ name: 'migration_validate', arguments: { source: pg.content, dialect: 'mysql', targetVersion: 16 } });
  assert.equal(mismatched.isError, true);
});
