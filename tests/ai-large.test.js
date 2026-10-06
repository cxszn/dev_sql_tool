import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { formatWithAi } from '../src/core/ai-format.js';
import { convertPhp } from '../src/core/converter.js';
import { convertDirectory } from '../src/core/workspace.js';

let serial = 0;
const ai = overrides => ({ endpoint: 'https://large-ai.example.test/v1', model: `large-model-${++serial}`, apiKey: 'not-a-real-api-key', ...overrides });
const reply = content => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
const echo = async (_url, init) => reply(JSON.parse(JSON.parse(init.body).messages[1].content).content);
const ddl = index => `CREATE TABLE "table_${index}" (id int8, note text DEFAULT '${'a'.repeat(9000)}');`;
const largeDdl = `${ddl(1)}\n${ddl(2)}\n${ddl(3)}\n`;
const input = (content, overrides = {}) => ({ content, format: 'postgresql', targetVersion: 16, ai: ai(), ...overrides });

test('SQL over 512 KiB preserves seed bytes locally and formats only structure', async () => {
  const seeds = `INSERT INTO "demo" VALUES (1, '${'中文私有数据;'.repeat(35000)}');\n`;
  const content = `CREATE TABLE "demo" (id int8, note text);\n${seeds}`;
  assert.ok(Buffer.byteLength(content) > 512 * 1024);
  let calls = 0;
  const result = await formatWithAi({ content, format: 'postgresql', targetVersion: 16, ai: ai() }, { fetchImpl: async (url, init) => {
    calls++;
    assert.ok(!init.body.includes('私有数据'));
    const value = JSON.parse(JSON.parse(init.body).messages[1].content).content;
    assert.ok(Buffer.byteLength(value) <= 16 * 1024);
    return reply(value.replace(' (id', ' (\n    id'));
  } });
  assert.equal(calls, 1);
  assert.ok(result.content.endsWith(seeds));
  assert.equal(result.verification.strategy, 'structure-chunks');
  assert.equal(result.verification.applied, true);
  assert.equal(result.verification.totalChunks, 1);
  assert.ok(result.verification.preservedDataBytes >= Buffer.byteLength(seeds.trimEnd()));
});

test('large PHP data stays byte-identical and outside AI requests', async () => {
  const data = `    public function data(): array { return ['demo' => [['id' => 1, 'note' => '${'中文私有数据;'.repeat(35000)}']]]; }`;
  const content = `<?php\nuse SqlStudio\\Migrations\\Migration;\nuse SqlStudio\\Schema\\Blueprint;\nuse SqlStudio\\Schema\\Schema;\nreturn new class extends Migration {\n    public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->id(); $table->text('note'); }); }\n${data}\n};\n`;
  let calls = 0;
  const result = await formatWithAi({ content, format: 'php', validationDialect: 'postgresql', validationVersion: 16, ai: ai() }, { fetchImpl: async (url, init) => {
    calls++;
    assert.ok(!init.body.includes('私有数据'));
    return echo(url, init);
  } });
  assert.equal(calls, 1);
  assert.ok(result.content.includes(data));
  assert.equal(result.verification.strategy, 'structure-chunks');
  assert.ok(result.verification.preservedDataBytes >= Buffer.byteLength(data.trimStart()));
  assert.equal(convertPhp(result.content, { targetVersion: 16 }).sql, convertPhp(content, { targetVersion: 16 }).sql);
});

test('pure large seed files keep all bytes and report no AI was applied', async () => {
  const content = `INSERT INTO demo (note) VALUES ('${'private;record'.repeat(1500)}');\n`;
  const result = await formatWithAi(input(content), { fetchImpl: () => { throw new Error('data must remain local'); } });
  assert.equal(result.content, content);
  assert.deepEqual({ ...result.verification }, {
    passed: true, semanticEqual: true, method: 'sql-token-equality', format: 'postgresql', targetVersion: 16,
    databaseExecuted: false, strategy: 'structure-chunks', totalChunks: 0, requestedChunks: 0, cachedChunks: 0,
    cached: false, preservedDataBytes: Buffer.byteLength(content.trimEnd()), preservedOversizedChunks: 0, applied: false,
  });
});

test('oversized indivisible SQL structure is retained and counted without network calls', async () => {
  const content = `CREATE TABLE demo (note text DEFAULT '${'中文'.repeat(4000)}');\n`;
  const result = await formatWithAi(input(content), { fetchImpl: () => { throw new Error('must not split a literal'); } });
  assert.equal(result.content, content);
  assert.equal(result.verification.preservedOversizedChunks, 1);
  assert.equal(result.verification.totalChunks, 0);
  assert.equal(result.verification.applied, false);
});

test('structure requests are bounded, sequential, ordered and reusable after preview', async () => {
  const options = input(largeDdl);
  const seen = []; let active = 0;
  const fetchImpl = async (url, init) => {
    active++;
    assert.equal(active, 1);
    const body = JSON.parse(JSON.parse(init.body).messages[1].content).content;
    assert.ok(Buffer.byteLength(body) <= 16 * 1024);
    seen.push(body.match(/table_(\d+)/)[1]);
    await Promise.resolve(); active--;
    return reply(body);
  };
  const first = await formatWithAi(options, { fetchImpl });
  assert.deepEqual(seen, ['1', '2', '3']);
  assert.equal(first.verification.totalChunks, 3);
  assert.equal(first.verification.requestedChunks, 3);
  const second = await formatWithAi(options, { fetchImpl });
  assert.equal(second.content, first.content);
  assert.equal(second.verification.cachedChunks, 3);
  assert.equal(second.verification.requestedChunks, 0);
  assert.equal(second.verification.applied, true);
  assert.equal(seen.length, 3);
});

test('a timed-out chunk aborts the file and retry reuses only successfully verified chunks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const options = input(largeDdl, { ai: ai({ timeoutSeconds: 30 }) });
  let calls = 0, started, aborted = false;
  const secondStarted = new Promise(resolve => { started = resolve; });
  const pending = formatWithAi(options, { fetchImpl: async (url, init) => {
    calls++;
    if (calls === 1) return echo(url, init);
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => { aborted = true; reject(new Error('private-provider-detail')); }, { once: true });
      started();
    });
  } });
  await secondStarted;
  t.mock.timers.tick(30_000);
  await assert.rejects(pending, error => error.code === 'AI_TIMEOUT' && error.message.includes('2/3') && error.message.includes('30 秒') && !error.message.includes('private-provider-detail'));
  assert.equal(aborted, true);
  assert.equal(calls, 2);
  const retried = await formatWithAi(options, { fetchImpl: async (url, init) => { calls++; return echo(url, init); } });
  assert.equal(retried.verification.cachedChunks, 1);
  assert.equal(retried.verification.requestedChunks, 2);
  assert.equal(calls, 4);
});

test('a rejected semantic change is not cached and names its block without exposing values', async () => {
  const options = input(largeDdl);
  let calls = 0;
  await assert.rejects(formatWithAi(options, { fetchImpl: async (url, init) => {
    calls++;
    if (calls === 1) return echo(url, init);
    const text = JSON.parse(JSON.parse(init.body).messages[1].content).content;
    return reply(text.replace('int8', 'text'));
  } }), error => error.code === 'AI_SEMANTIC_CHANGE' && error.message.includes('2/3') && !error.message.includes('table_2'));
  const retried = await formatWithAi(options, { fetchImpl: echo });
  assert.equal(retried.verification.cachedChunks, 1);
  assert.equal(retried.verification.requestedChunks, 2);
});

test('SQL splitting respects PG nested comments, escaped quotes and dollar-quoted semicolons', async () => {
  const tricky = `CREATE /* outer /* ; inner */ ; end */ TABLE "semi;table" (note text DEFAULT $tag$semi; -- ' /* raw */$tag$, escaped text DEFAULT E'quote\\\'; still quoted');`;
  const content = `${tricky}\n${largeDdl}`;
  const sent = [];
  const result = await formatWithAi(input(content), { fetchImpl: async (url, init) => {
    sent.push(JSON.parse(JSON.parse(init.body).messages[1].content).content);
    return echo(url, init);
  } });
  assert.ok(sent[0].includes(tricky));
  assert.ok(result.content.includes(tricky));
  assert.equal(result.verification.semanticEqual, true);
});

test('SQL structure adjacent to skipped seeds never sends seeds inside a later group', async () => {
  const seed = `INSERT INTO demo VALUES ('${'PRIVATE_DATA;'.repeat(1600)}');`;
  const content = `CREATE TABLE demo (note text);\n${seed}\nCOMMENT ON TABLE demo IS 'comment';\n`;
  let calls = 0;
  const result = await formatWithAi(input(content), { fetchImpl: async (url, init) => {
    calls++; assert.ok(!init.body.includes('PRIVATE_DATA'));
    return echo(url, init);
  } });
  assert.equal(calls, 2);
  assert.ok(result.content.includes(seed));
});

test('all MySQL versions keep mode guards and large insert literals local', async () => {
  const sql = "SET @saved = @@SESSION.sql_mode;\nSET SESSION sql_mode = 'NO_BACKSLASH_ESCAPES';\nCREATE TABLE `semi;table` (note text COMMENT 'quote''; backslash\\');\n";
  const seeds = `INSERT INTO \`semi;table\` VALUES ('${'PRIVATE;\\path'.repeat(1600)}');\n`;
  for (const targetVersion of ['5.7', '8.0', '8.4']) {
    const content = `${sql}${seeds}SET SESSION sql_mode = @saved;\n`;
    const result = await formatWithAi(input(content, { format: 'mysql', targetVersion }), { fetchImpl: async (url, init) => {
      assert.ok(!init.body.includes('PRIVATE'));
      assert.ok(!init.body.includes('SESSION'));
      return echo(url, init);
    } });
    assert.ok(result.content.includes(seeds));
    assert.ok(result.content.startsWith(sql.split('CREATE TABLE')[0]));
    assert.ok(result.content.endsWith('SET SESSION sql_mode = @saved;\n'));
  }
});

test('PHP AST slicing preserves members and strings containing fake syntax boundaries', async () => {
  const member = `    public function down(): void { /* ${'retained'.repeat(2200)} */ }`;
  const content = `<?php\nuse SqlStudio\\Migrations\\Migration;\nuse SqlStudio\\Schema\\Blueprint;\nuse SqlStudio\\Schema\\Schema;\nreturn new class extends Migration {\n    public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->id(); $table->text('note')->comment('}; -- ; 中文'); }); Schema::create('next', static function (Blueprint $table) { $table->id(); }); }\n${member}\n};\n`;
  let calls = 0;
  const result = await formatWithAi(input(content, { format: 'php' }), { fetchImpl: async (url, init) => {
    calls++;
    const value = JSON.parse(JSON.parse(init.body).messages[1].content).content;
    assert.ok(value.startsWith('<?php\nSchema::create'));
    assert.ok(value.includes("'next'"));
    assert.ok(!value.includes('retained'));
    return echo(url, init);
  } });
  assert.equal(calls, 1);
  assert.ok(result.content.includes(member));
  assert.equal(result.verification.semanticEqual, true);
});

test('oversized PHP Schema statement is retained intact and counted', async () => {
  const content = `<?php\nuse SqlStudio\\Migrations\\Migration;\nuse SqlStudio\\Schema\\Blueprint;\nuse SqlStudio\\Schema\\Schema;\nreturn new class extends Migration { public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->id(); $table->comment('${'中文'.repeat(4000)}'); }); } };`;
  const result = await formatWithAi(input(content, { format: 'php' }), { fetchImpl: () => { throw new Error('oversized statement must remain local'); } });
  assert.equal(result.content, content);
  assert.equal(result.verification.preservedOversizedChunks, 1);
  assert.equal(result.verification.applied, false);
});

test('trailing AI line comments cannot swallow the preserved PHP class frame', async () => {
  const content = `<?php\nuse SqlStudio\\Migrations\\Migration;\nuse SqlStudio\\Schema\\Blueprint;\nuse SqlStudio\\Schema\\Schema;\nreturn new class extends Migration { public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->id(); }); } /* ${'padding'.repeat(2500)} */ };`;
  const result = await formatWithAi(input(content, { format: 'php' }), { fetchImpl: async (_url, init) => {
    const value = JSON.parse(JSON.parse(init.body).messages[1].content).content;
    return reply(`${value} // trailing line comment`);
  } });
  assert.equal(result.verification.semanticEqual, true);
  assert.equal(convertPhp(result.content, { targetVersion: 16 }).sql, convertPhp(content, { targetVersion: 16 }).sql);
});

test('unterminated PHP comments are rejected before caching so retries can recover', async () => {
  const content = `<?php\nuse SqlStudio\\Migrations\\Migration;\nuse SqlStudio\\Schema\\Blueprint;\nuse SqlStudio\\Schema\\Schema;\nreturn new class extends Migration { public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->id(); }); } /* ${'padding'.repeat(2500)} */ };`;
  for (const suffix of [' /* unterminated', ' /** unterminated']) {
    const options = input(content, { format: 'php' });
    await assert.rejects(formatWithAi(options, { fetchImpl: async (_url, init) => reply(JSON.parse(JSON.parse(init.body).messages[1].content).content + suffix) }), { code: 'AI_SEMANTIC_CHANGE' });
    const result = await formatWithAi(options, { fetchImpl: echo });
    assert.equal(result.verification.requestedChunks, 1);
    assert.equal(result.verification.cachedChunks, 0);
  }
});

test('custom deadline covers a stalled response body as well as response headers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let bodyStarted;
  const started = new Promise(resolve => { bodyStarted = resolve; });
  const pending = formatWithAi(input('SELECT 1;', { ai: ai({ timeoutSeconds: 300 }) }), { fetchImpl: async (_url, { signal }) => new Response(new ReadableStream({
    start(controller) { signal.addEventListener('abort', () => controller.error(new Error('private body detail')), { once: true }); },
    pull() { bodyStarted(); },
  })) });
  await started;
  t.mock.timers.tick(300_000);
  await assert.rejects(pending, error => error.code === 'AI_TIMEOUT' && error.message.includes('1/1') && error.message.includes('300 秒') && !error.message.includes('private body detail'));
});

test('a later AI chunk timeout leaves existing SQL and manifest byte-identical', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-ai-large-'));
  t.after(async () => {
    assert.ok(path.resolve(root).startsWith(`${path.resolve(os.tmpdir())}${path.sep}studio-ai-large-`));
    await fs.rm(root, { recursive: true, force: true });
  });
  const inputDir = path.join(root, 'input'), outputDir = path.join(root, 'output');
  await fs.mkdir(inputDir);
  const content = `<?php\nuse SqlStudio\\Migrations\\Migration;\nuse SqlStudio\\Schema\\Blueprint;\nuse SqlStudio\\Schema\\Schema;\nreturn new class extends Migration { public function up(): void { ${[1, 2, 3].map(index => `Schema::create('table_${index}', static function (Blueprint $table) { $table->id(); $table->comment('${'note'.repeat(2300)}'); });`).join('\n')} } };`;
  await fs.writeFile(path.join(inputDir, 'example.php'), content);
  const options = { inputDir, outputDir, targetVersion: 16, guard: false };
  const initial = await convertDirectory(options);
  assert.equal(initial.ok, true);
  const names = (await fs.readdir(outputDir, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name);
  const before = new Map(await Promise.all(names.map(async name => [name, await fs.readFile(path.join(outputDir, name))])));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, started;
  const secondStarted = new Promise(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls++;
    if (calls === 1) return echo(url, init);
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('secret provider data')), { once: true });
      started();
    });
  });
  const pending = convertDirectory({ ...options, ai: ai({ enabled: true, timeoutSeconds: 30 }) });
  await secondStarted;
  t.mock.timers.tick(30_000);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.ok(result.diagnostics.some(item => item.code === 'AI_TIMEOUT' && item.message.includes('2/')));
  assert.deepEqual((await fs.readdir(outputDir, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name), [...before.keys()]);
  for (const [name, value] of before) assert.deepEqual(await fs.readFile(path.join(outputDir, name)), value);
});
