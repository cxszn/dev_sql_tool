import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWithAi } from '../src/core/ai-format.js';
import { convertPhp } from '../src/core/converter.js';

let serial = 0;
const ai = overrides => ({ endpoint: 'https://ai.example.test/v1', model: `test-model-${++serial}`, apiKey: 'test-key-never-real', ...overrides });
const reply = (content, extra = {}) => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content }, ...extra }] }), { headers: { 'content-type': 'application/json' } });
const request = (content, candidate, options = {}) => formatWithAi({ content, format: 'postgresql', targetVersion: 16, ai: ai(), ...options }, { fetchImpl: async () => reply(candidate) });
const rejects = (content, candidate, options) => assert.rejects(request(content, candidate, options), { code: 'AI_SEMANTIC_CHANGE' });
const php = `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    public function up(): void { Schema::create('demo', static function (Blueprint $table) { $table->id(); $table->string('name')->default('原值'); }); }
};
`;

test('AI calls Chat Completions with bounded configuration and never sends API key in prompt', async () => {
  const configuration = ai({ instructions: '使用四空格缩进', apiKey: 'unique-api-secret' });
  const result = await formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 18, ai: configuration }, { fetchImpl: async (url, init) => {
    assert.equal(url, 'https://ai.example.test/v1/chat/completions');
    assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer unique-api-secret');
    assert.equal(init.signal.aborted, false);
    const body = JSON.parse(init.body);
    assert.equal(body.model, configuration.model); assert.equal(body.stream, false);
    assert.equal(body.temperature, undefined); assert.equal(body.messages.length, 2);
    assert.equal(JSON.parse(body.messages[1].content).instructions, '使用四空格缩进');
    assert.ok(!init.body.includes('unique-api-secret'));
    return reply('SELECT\n    1;');
  } });
  assert.equal(result.content, 'SELECT\n    1;\n');
  assert.equal(result.verification.method, 'sql-token-equality');
  assert.equal(result.verification.semanticEqual, true); assert.equal(result.verification.databaseExecuted, false);
});

test('endpoint accepts complete path, custom base, root and loopback HTTP only', async () => {
  for (const [endpoint, expected] of [
    ['https://host.test', 'https://host.test/v1/chat/completions'],
    ['https://host.test/custom/v3/', 'https://host.test/custom/v3/chat/completions'],
    ['https://host.test/v1/chat/completions/', 'https://host.test/v1/chat/completions'],
    ['http://localhost:1234/v1', 'http://localhost:1234/v1/chat/completions'],
    ['http://127.0.0.1:1234', 'http://127.0.0.1:1234/v1/chat/completions'],
    ['http://[::1]:1234/v1', 'http://[::1]:1234/v1/chat/completions'],
  ]) await formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: ai({ endpoint }) }, { fetchImpl: async url => { assert.equal(url, expected); return reply('SELECT 1;'); } });
});

test('invalid configuration is rejected before any network operation', async () => {
  let calls = 0;
  for (const override of [
    { endpoint: 'http://remote.test/v1' }, { endpoint: 'http://192.168.1.1/v1' },
    { endpoint: 'file:///etc/passwd' }, { endpoint: 'https://user:secret@host.test' },
    { endpoint: 'https://host.test/v1?key=secret' }, { endpoint: 'https://host.test/v1#secret' },
    { endpoint: 'not-url' }, { endpoint: 'https://host.test\\v1' },
    { model: '' }, { apiKey: '' }, { apiKey: 'key\nHeader:secret' },
    { instructions: 'x'.repeat(16 * 1024 + 1) },
    ...[0, 29, 301, 30.5, '120', null, NaN, Infinity].map(timeoutSeconds => ({ timeoutSeconds })),
  ]) await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: ai(override) }, { fetchImpl: async () => { calls++; return reply('SELECT 1;'); } }), { code: 'AI_CONFIG' });
  assert.equal(calls, 0);
});

test('input size and version validation happen before external request', async () => {
  const fetchImpl = () => { throw new Error('must not call'); };
  await assert.rejects(formatWithAi({ content: 'x'.repeat(32 * 1024 * 1024 + 1), format: 'mysql', targetVersion: '8.4', ai: ai() }, { fetchImpl }), { code: 'AI_LIMIT' });
  await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'mysql', targetVersion: 8, ai: ai() }, { fetchImpl }), { code: 'AI_CONFIG' });
  await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'sqlite', targetVersion: 3, ai: ai() }, { fetchImpl }), { code: 'AI_CONFIG' });
});

test('SQL whitespace and nonexecuting comments can change without changing string content', async () => {
  const content = `-- 原注释\nCREATE TABLE "demo" ("note" text DEFAULT '-- /* 不能更改 */');\nINSERT INTO "demo" VALUES ('O''Reilly\\path');`;
  const result = await request(content, `/* 新说明 */\r\nCREATE TABLE "demo" (\r\n    "note" text DEFAULT '-- /* 不能更改 */'\r\n);\r\nINSERT INTO "demo"\r\nVALUES ('O''Reilly\\path');`);
  assert.equal(result.verification.semanticEqual, true);
});

test('AI cannot alter literals, identifiers, constraints, statement ordering or session modes', async () => {
  for (const [before, after] of [
    ['SELECT 9007199254740993;', 'SELECT 9007199254740992;'],
    ["SELECT 'secret';", "SELECT 'other';"],
    ['SELECT "Name";', 'SELECT "name";'],
    ['CREATE TABLE t (n int CHECK (n > 0));', 'CREATE TABLE t (n int CHECK (n >= 0));'],
    ['SELECT 1; SELECT 2;', 'SELECT 2; SELECT 1;'],
    ['SET LOCAL standard_conforming_strings = on;', 'SET LOCAL standard_conforming_strings = off;'],
    ['SELECT 1;', 'SELECT 1; DROP TABLE t;'],
    ['SELECT 1;', 'SELECT 1; /*!80000 DROP TABLE t */'],
    ['SELECT 1;', 'SELECT /*+ MAX_EXECUTION_TIME(1) */ 1;'],
    ['SELECT 1;', 'SELECT 1;\n\\gexec'],
    ['SELECT 1;', 'SELECT 1;\nDELIMITER $$'],
  ]) await rejects(before, after);
});

test('executable comments and optimizer hints must be preserved exactly', async () => {
  const options = { format: 'mysql', targetVersion: '8.4' };
  await request('/*!80000 SET @a=1 */; SELECT 1;', '\n/*!80000 SET @a=1 */;\nSELECT 1;', options);
  await rejects('/*!80000 SET @a=1 */; SELECT 1;', '/*!80000 SET @a=2 */; SELECT 1;', options);
  await rejects('/*!80000 SET @a=1 */; SELECT 1;', 'SELECT 1;', options);
  await rejects('SELECT 1;', 'SELECT /*+ MAX_EXECUTION_TIME(1) */ 1;', options);
});

test('PG escape prefixes and dollar strings retain exact spelling and boundaries', async () => {
  for (const content of [String.raw`SELECT E'escaped\' -- quote';`, String.raw`SELECT U&'d\0061t';`, String.raw`SELECT U&"d\0061t";`, `SELECT $tag$-- ' /* raw */$tag$;`, `SELECT $$raw;\n'$$;`, `SELECT B'101', X'AB';`]) {
    assert.equal((await request(content, `/* format */\n${content}`)).verification.semanticEqual, true);
  }
  await rejects(String.raw`SELECT E'\x41';`, String.raw`SELECT E '\x41';`);
  await rejects(String.raw`SELECT U&'d\0061t';`, String.raw`SELECT U & 'd\0061t';`);
  await rejects('SELECT $$data$$;', 'SELECT $$other$$;');
  await rejects(`SELECT 'a'\n'b';`, `SELECT 'a' 'b';`);
  await rejects(`SELECT 'a'\n'b';`, `SELECT 'a'/* explanation */\n'b';`);
});

test('SQL comment lexer respects PostgreSQL nested comments, CR and non-SQL whitespace', async () => {
  await request('SELECT /* outer /* inner */ end */ 1;', 'SELECT 1;');
  await request('SELECT -- explanation\r1;', 'SELECT 1;');
  await rejects('SELECT 1;', 'SELECT\u00a01;');
  await rejects('SELECT 1;', 'SELECT\v1;');
  await rejects('SELECT 1- -2;', 'SELECT 1--2;');
  await rejects('SELECT 1 / * 2;', 'SELECT 1 /* 2;');
  await rejects('SELECT 1;', "SELECT 'unterminated;");
});

test('numeric and parameter boundaries cannot be merged into invalid or different SQL', async () => {
  await rejects('CREATE TABLE t(x int DEFAULT 0 NOT NULL);', 'CREATE TABLE t(x int DEFAULT 0NOT NULL);');
  await rejects('CREATE SEQUENCE s START WITH 1 INCREMENT BY 1;', 'CREATE SEQUENCE s START WITH 1INCREMENT BY 1;');
  await rejects("SELECT 1 E'a';", "SELECT 1E'a';");
  await rejects('SELECT $1;', 'SELECT $ 1;');
  await rejects("CREATE TABLE t(x int DEFAULT 0 COMMENT '说明');", "CREATE TABLE t(x int DEFAULT 0COMMENT '说明');", { format: 'mysql', targetVersion: '8.4' });
});

test('MySQL lexer respects non-backslash strings, backticks, prefixes and hash comments', async () => {
  const options = { format: 'mysql', targetVersion: '5.7' };
  const content = "SELECT 'slash\\', 'doubled''quote', `a``b`, X'41', _utf8mb4'中文';";
  await request(content, `# comment\n${content}`, options);
  await rejects(content, content.replace("'slash\\'", "'slash/'"), options);
  await rejects("SELECT X'41';", "SELECT X '41';", options);
  await rejects('SELECT COUNT(*);', 'SELECT COUNT (*);', options);
  await rejects('SELECT 1--2;', 'SELECT 1-- 2;', options);
  await request('SELECT 1; -- comment\n', 'SELECT 1; # new comment\n', options);
  await rejects('SELECT 1;', '-- comment\rSELECT 1;\n', options);
  await request('SELECT 1;', '-- comment\r\nSELECT 1;\n', options);
  await rejects('SELECT @@SESSION.sql_mode;', 'SELECT @@ SESSION.sql_mode;', options);
});

test('full deterministic PostgreSQL and MySQL output can be formatted without altering SQL modes or seeds', async () => {
  for (const [dialect, targetVersion] of [['postgresql', 16], ['postgresql', 18], ['mysql', '5.7'], ['mysql', '8.0'], ['mysql', '8.4']]) {
    const { sql } = convertPhp(php, { dialect, targetVersion });
    const result = await request(sql, sql.replaceAll('\n', '\r\n'), { format: dialect, targetVersion });
    assert.equal(result.verification.semanticEqual, true);
    if (dialect === 'mysql') await rejects(sql, sql.replace('NO_AUTO_VALUE_ON_ZERO', ''), { format: dialect, targetVersion });
  }
});

test('PHP formatting preserves tokens and independently regenerates identical SQL', async () => {
  const candidate = php.replace('    public function', '  // 初始化结构\n  public function').replaceAll('; ', ';\n');
  const result = await request(php, candidate, { format: 'php', validationDialect: 'postgresql', validationVersion: 16 });
  assert.equal(result.verification.method, 'php-tokens-and-identical-sql');
  assert.equal(result.verification.semanticEqual, true);
  await rejects(php, php.replace("'原值'", "'改值'"), { format: 'php' });
  await rejects(php, php.replace('public function up()', "public function ignored() { system('x'); } public function up()"), { format: 'php' });
  const mysql = await request(php, candidate, { format: 'php', validationDialect: 'mysql', validationVersion: '8.4' });
  assert.equal(mysql.verification.targetVersion, '8.4');
});

test('PHP source must already pass deterministic conversion before being transmitted', async () => {
  let called = false;
  await assert.rejects(formatWithAi({ content: '<?php system("x");', format: 'php', ai: ai() }, { fetchImpl: () => { called = true; } }), { code: 'AI_CONFIG' });
  assert.equal(called, false);
});

test('accepts only a single fenced result or raw code; never extracts arbitrary explanatory passages', async () => {
  assert.equal((await request('SELECT 1;', '```sql\nSELECT 1;\n```')).content, 'SELECT 1;\n');
  await assert.rejects(request('SELECT 1;', '```sql\nSELECT 1;\n```\nExplanation'), { code: 'AI_RESPONSE' });
  await rejects('SELECT 1;', 'Here is your code:\n```sql\nSELECT 1;\n```');
  await assert.rejects(request('SELECT 1;', '```sql\nSELECT 1;\n```\n```sql\nSELECT 2;\n```'), { code: 'AI_RESPONSE' });
});

test('truncated, refused, tool and missing content responses are rejected', async () => {
  for (const extra of [
    { finish_reason: 'length' }, { finish_reason: 'content_filter' },
    { message: { content: 'SELECT 1;', refusal: 'no' } },
    { message: { content: 'SELECT 1;', tool_calls: [{}] } },
    { message: { content: 'SELECT 1;', function_call: {} } },
    { message: { content: [] } }, { message: {} },
  ]) await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: ai() }, { fetchImpl: async () => reply('SELECT 1;', extra) }), { code: 'AI_RESPONSE' });
});

test('HTTP and transport errors do not expose response body, API key or provider error messages', async () => {
  const configuration = ai({ apiKey: 'sensitive-api-key' });
  for (const fetchImpl of [async () => new Response('sensitive-api-key source data', { status: 401 }), async () => { throw new Error('sensitive-api-key source data'); }]) {
    await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: configuration }, { fetchImpl }), error => {
      assert.ok(['AI_HTTP', 'AI_NETWORK'].includes(error.code));
      assert.ok(!error.message.includes('sensitive-api-key')); assert.ok(!error.message.includes('source data'));
      return true;
    });
  }
});

test('response size limit covers Content-Length and chunked payloads; invalid JSON stays private', async () => {
  for (const fetchImpl of [
    async () => new Response('small body', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }),
    async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)),
  ]) await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: ai() }, { fetchImpl }), { code: 'AI_LIMIT' });
  await assert.rejects(formatWithAi({ content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: ai() }, { fetchImpl: async () => new Response('provider leaked secret') }), error => error.code === 'AI_RESPONSE' && !error.message.includes('provider leaked secret'));
});

test('verified results are reused for preview and generate, without exposing mutable cached metadata', async () => {
  const input = { content: 'SELECT 1;', format: 'postgresql', targetVersion: 16, ai: ai() };
  let calls = 0;
  const fetchImpl = async () => { calls++; return reply('SELECT\n1;'); };
  const first = await formatWithAi(input, { fetchImpl }); first.verification.semanticEqual = false;
  const second = await formatWithAi(input, { fetchImpl });
  assert.equal(calls, 1); assert.equal(second.verification.cached, true); assert.equal(second.verification.semanticEqual, true);
  for (const changed of [
    { content: 'SELECT 2;' }, { targetVersion: 18 },
    { ai: { ...input.ai, instructions: 'two spaces' } }, { ai: { ...input.ai, apiKey: 'other-key' } },
    { ai: { ...input.ai, endpoint: 'https://other.test/v1' } }, { ai: { ...input.ai, model: 'another-model' } },
  ]) {
    await formatWithAi({ ...input, ...changed }, { fetchImpl: async () => { calls++; return reply(changed.content ?? 'SELECT 1;'); } });
  }
  assert.equal(calls, 7);
});

test('cache evicts oldest result after 256 distinct entries', async () => {
  const configuration = ai();
  const first = { content: 'SELECT 900;', format: 'postgresql', targetVersion: 16, ai: configuration };
  await formatWithAi(first, { fetchImpl: async () => reply(first.content) });
  for (let i = 0; i < 256; i++) await formatWithAi({ ...first, content: `SELECT ${i};` }, { fetchImpl: async () => reply(`SELECT ${i};`) });
  let calls = 0;
  const result = await formatWithAi(first, { fetchImpl: async () => { calls++; return reply(first.content); } });
  assert.equal(calls, 1); assert.equal(result.verification.cached, false);
});

test('cache expires after 15 minutes rather than treating an old preview as current', async t => {
  const now = Date.now(); let elapsed = 0;
  t.mock.method(Date, 'now', () => now + elapsed);
  const input = { content: 'SELECT 707;', format: 'postgresql', targetVersion: 16, ai: ai() };
  let calls = 0;
  const fetchImpl = async () => { calls++; return reply(input.content); };
  await formatWithAi(input, { fetchImpl });
  elapsed = 15 * 60 * 1000 + 1;
  const result = await formatWithAi(input, { fetchImpl });
  assert.equal(calls, 2); assert.equal(result.verification.cached, false);
});

test('default 120-second deadline aborts request and reports no provider or key details', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let aborted = false;
  const pending = formatWithAi({ content: 'SELECT 818;', format: 'postgresql', targetVersion: 16, ai: ai() }, { fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('private provider response')); }, { once: true });
  }) });
  t.mock.timers.tick(120_000);
  await assert.rejects(pending, error => error.code === 'AI_TIMEOUT' && !error.message.includes('private provider response'));
  assert.equal(aborted, true);
});
