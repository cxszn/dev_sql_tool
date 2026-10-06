import test from 'node:test';
import assert from 'node:assert/strict';
import { transcodeSql } from '../src/core/transcode.js';
import { convertMysqlPatch, isMysqlPatchSource } from '../src/core/mysql-patch.js';

const options = { sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'postgresql', targetVersion: 16, sourceName: 'upgrade/report.sql' };

test('MySQL update-bearing incremental file converts without an external schema', async () => {
  const source = `INSERT IGNORE INTO \`fms_report_template\` (\`id\`, \`name\`, \`formula\`, \`remark\`) VALUES (1, '资产', '[{"x":1}]', NULL), (2, '负债', '[]', NULL);\nUPDATE \`fms_report_template\` SET \`formula\` = '[{"x":2}]' WHERE \`id\` = 1 AND \`formula\` = '[{"x":1}]';`;
  assert.equal(isMysqlPatchSource(source), true);
  const result = await transcodeSql(source, options);
  assert.equal(result.verification.kind, 'cross-database');
  assert.equal(result.verification.semanticEqual, null);
  assert.equal(result.verification.syntaxValid, true);
  assert.equal(result.verification.sourceRoundTrip.semanticEqual, true);
  assert.equal(result.summary.seedRows, 2);
  assert.equal(result.summary.updates, 1);
  assert.match(result.sql, /INSERT INTO "fms_report_template" \("id", "name", "formula", "remark"\)/);
  assert.match(result.sql, /ON CONFLICT DO NOTHING;/);
  assert.match(result.sql, /UPDATE "fms_report_template"\nSET "formula" = '\[\{"x":2\}\]'\nWHERE "id" = 1\n    AND "formula" = '\[\{"x":1\}\]';/);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_PATCH_SCHEMA_UNRESOLVED'));
});

test('patch parser preserves escaped MySQL strings and negative values', () => {
  const result = convertMysqlPatch("UPDATE `demo` SET `title` = 'a\\\\b\\'c', `amount` = -1.25 WHERE `id` = +2;", { targetVersion: 18, sourceName: 'demo.sql' });
  assert.match(result.sql, /SET "title" = 'a\\b''c',\n    "amount" = -1\.25/);
  assert.match(result.sql, /WHERE "id" = 2;/);
});

test('patch parser preserves MySQL pattern escapes', () => {
  const source = "UPDATE `demo` SET `title` = 'a\\%b\\_c' WHERE `id` = 1;";
  const result = convertMysqlPatch(source, { targetVersion: 16, sourceName: 'pattern.sql' });
  assert.match(result.sql, /SET "title" = 'a\\%b\\_c'/);
});

test('patch parser accepts Unicode identifiers and treats duplicate names case-insensitively', async () => {
  const result = convertMysqlPatch('UPDATE 商品表 SET 名称 = \'ok\' WHERE 编号 = 1;', { targetVersion: 16, sourceName: 'unicode.sql' });
  assert.match(result.sql, /UPDATE "商品表"\nSET "名称" = 'ok'\nWHERE "编号" = 1;/);
  await assert.rejects(() => transcodeSql('UPDATE demo SET Name = 1, name = 2 WHERE id = 3;', options), error => error.code === 'UNSUPPORTED_SQL_STATEMENT');
});

test('plain INSERT-only seed remains schema-context strict', async () => {
  assert.equal(isMysqlPatchSource("INSERT IGNORE INTO `demo` (`id`) VALUES (1);"), false);
  await assert.rejects(() => transcodeSql("INSERT IGNORE INTO `demo` (`id`) VALUES (1);", options), error => error.code === 'UNRESOLVED_SQL_TABLE');
});

test('UPDATE without a static WHERE is rejected', async () => {
  await assert.rejects(() => transcodeSql('UPDATE demo SET id = 1;', options), error => error.code === 'UNSUPPORTED_SQL_STATEMENT');
  await assert.rejects(() => transcodeSql('UPDATE demo SET id = 1, id = 2 WHERE id = 3;', options), error => error.code === 'UNSUPPORTED_SQL_STATEMENT');
});

test('qualified patch names are preserved with a namespace warning', async () => {
  const result = await transcodeSql('UPDATE `legacy_db`.`demo` SET `title` = \'ok\' WHERE `id` = 1;', options);
  assert.match(result.sql, /UPDATE "legacy_db"\."demo"/);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_PATCH_NAMESPACE_UNRESOLVED'));
});

test('patch-source detection scans large quoted JSON without regex backtracking', () => {
  const json = `{"text":"${'\\\\\\\'UPDATE '.repeat(8000)}"}`;
  const source = `INSERT INTO \`demo\` (\`payload\`) VALUES ('${json}');`;
  assert.equal(isMysqlPatchSource(source), false);
});
