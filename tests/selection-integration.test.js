import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { getTemplate, capabilities } from '../src/api.js';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-selection-api-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'php');
  await fs.mkdir(input);
  const files = [];
  for (const table of ['first_item', 'second_item']) {
    const file = path.join(input, `${table}.php`);
    await fs.writeFile(file, (await getTemplate('generic', { tableName: table })).content);
    files.push(file);
  }
  const list = path.join(root, 'files.json');
  await fs.writeFile(list, JSON.stringify(files));
  return { root, input, files, list, sql: path.join(root, 'sql'), output: path.join(root, 'reversed') };
}
const cli = (...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8', windowsHide: true });

test('CLI supports selected PHP files and SQL directory through preview and convert', async t => {
  const item = await fixture(t);
  await fs.writeFile(path.join(item.input, 'unselected.php'), '<?php unsupported();');
  const args = ['--files', item.list, '--output', item.sql, '--pg-version', '16', '--json'];
  const preview = cli('preview', ...args);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(JSON.parse(preview.stdout).files.length, 2);
  await assert.rejects(fs.stat(item.sql), { code: 'ENOENT' });
  const written = cli('convert', ...args);
  assert.equal(written.status, 0, written.stdout + written.stderr);
  assert.equal(JSON.parse(written.stdout).written, 2);
  const reverseArgs = ['--input', item.sql, '--output', item.output, '--pg-version', '16', '--json'];
  const reversed = cli('reverse-preview', ...reverseArgs);
  assert.equal(reversed.status, 0, reversed.stdout + reversed.stderr);
  assert.ok(JSON.parse(reversed.stdout).files.every(file => file.verification.semanticEqual));
  await assert.rejects(fs.stat(item.output), { code: 'ENOENT' });
  const output = cli('reverse-convert', ...reverseArgs);
  assert.equal(output.status, 0, output.stdout + output.stderr);
  assert.equal(JSON.parse(output.stdout).written, 2);
});

test('CLI rejects ambiguous or missing input selections before output', async t => {
  const item = await fixture(t);
  for (const command of ['preview', 'convert', 'reverse-preview', 'reverse-convert']) {
    const both = cli(command, '--input', item.input, '--files', item.list, '--output', item.output, '--pg-version', '16', '--json');
    assert.equal(both.status, 2);
    assert.match(JSON.parse(both.stdout).diagnostics[0].message, /二选一/);
    const neither = cli(command, '--output', item.output, '--pg-version', '16', '--json');
    assert.equal(neither.status, 2);
  }
  await assert.rejects(fs.stat(item.output), { code: 'ENOENT' });
});

test('MCP accepts forward single/multiple files and reverse recursive directory with semantic checks', async t => {
  const item = await fixture(t);
  const client = new Client({ name: 'selection-integration', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.resolve('src/mcp.js')], stderr: 'pipe' }));
  t.after(() => client.close());
  async function call(name, args) {
    const response = await client.callTool({ name, arguments: args });
    assert.notEqual(response.isError, true, response.content?.[0]?.text);
    return JSON.parse(response.content[0].text);
  }
  const single = await call('migration_preview', { sourceFiles: item.files.slice(0, 1), outputDir: item.sql, targetVersion: 18 });
  assert.equal(single.files.length, 1);
  const batch = await call('migration_convert', { sourceFiles: item.files, outputDir: item.sql, targetVersion: 18 });
  assert.equal(batch.written, 2);
  const nested = path.join(item.sql, 'nested');
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested, 'third.sql'), 'CREATE TABLE third_item (id int8 PRIMARY KEY);');
  const reverseArgs = { inputDir: item.sql, outputDir: item.output, targetVersion: 18 };
  const preview = await call('migration_reverse_preview', reverseArgs);
  assert.equal(preview.files.length, 3);
  assert.ok(preview.files.every(file => file.verification.semanticEqual));
  const converted = await call('migration_reverse_convert', reverseArgs);
  assert.equal(converted.written, 3);
  assert.match(await fs.readFile(path.join(item.output, 'nested', 'third.php'), 'utf8'), /Schema::create\('third_item'/);
  assert.deepEqual(capabilities().inputSelection.forward, ['directory', 'files']);
});
