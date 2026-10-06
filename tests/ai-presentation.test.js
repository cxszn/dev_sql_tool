import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAiTimeout, hasAppliedAi, aiScopeText, schemaScopeText } from '../src/renderer/conversion-feedback.js';

test('AI timeout accepts bounded whole seconds and rejects invalid input', () => {
  for (const value of ['30', '120', '300']) assert.equal(parseAiTimeout(value), Number(value));
  for (const value of ['', '29', '301', '120.5', 'invalid', Infinity]) {
    assert.throws(() => parseAiTimeout(value), /30～300/);
  }
});

test('locally preserved output is not counted as applied AI', () => {
  const file = { aiVerification: { passed: true, applied: false, strategy: 'structure-chunks', requestedChunks: 0, cachedChunks: 0 } };
  assert.equal(hasAppliedAi(file), false);
  assert.equal(aiScopeText(file), '原文已保留，无需 AI 请求；本地复核通过');
});

test('AI scope separates reviewed chunks from untouched data and oversized structures', () => {
  const file = { verification: { ai: {
    passed: true, applied: true, strategy: 'structure-chunks', totalChunks: 4,
    requestedChunks: 2, cachedChunks: 1, preservedDataBytes: 1887437, preservedOversizedChunks: 1,
  } } };
  assert.equal(hasAppliedAi(file), true);
  assert.equal(aiScopeText(file), 'AI：结构 3 块已复核；初始化数据 1.8 MiB 本地保留；超大结构 1 段原样保留');
});

test('legacy whole-file AI verification remains visible', () => {
  const file = { aiVerification: { passed: true } };
  assert.equal(hasAppliedAi(file), true);
  assert.equal(aiScopeText(file), 'AI 输出已复核');
});

test('absent or failed AI evidence never reports success', () => {
  assert.equal(hasAppliedAi({}), false);
  assert.equal(aiScopeText({}), '');
  const file = { verification: { ai: { passed: false, applied: true } } };
  assert.equal(hasAppliedAi(file), false);
  assert.equal(aiScopeText(file), 'AI 输出复核未通过');
});

test('preserved content sizes use readable binary units', () => {
  const scope = (preservedDataBytes) => aiScopeText({ aiVerification: { passed: true, applied: false, preservedDataBytes } });
  assert.match(scope(300), /300 B 本地保留/);
  assert.match(scope(8192), /8 KiB 本地保留/);
  assert.match(scope(1048576), /1 MiB 本地保留/);
});

test('seed-only outputs show their schema source rather than claiming table creation', () => {
  const file = { summary: { createdTables: 0, referenceTables: 9, seedRows: 1867 }, schemaDependencies: [{ sourceName: 'mall-structure.sql' }] };
  assert.equal(schemaScopeText(file), '只写入数据，结构参考：mall-structure.sql');
});

test('mixed output is not labelled data-only and long dependency lists have a compact label', () => {
  const file = { summary: { createdTables: 2, referenceTables: 1, seedRows: 3 }, schemaDependencies: [{ sourceName: 'a.sql' }, { sourcePath: 'W:\\sql\\b.sql' }] };
  assert.equal(schemaScopeText(file), '结构参考：a.sql、b.sql');
  assert.equal(schemaScopeText(file, true), '结构参考：2 个来源文件');
  assert.equal(schemaScopeText({ summary: { createdTables: 0, seedRows: 100 } }), '');
});
