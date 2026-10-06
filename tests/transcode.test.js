import test from 'node:test';
import assert from 'node:assert/strict';
import { transcodeSql } from '../src/core/transcode.js';
import { parseSqlModel } from '../src/core/sql-model.js';
import { parseMysqlModel } from '../src/core/mysql-model.js';

const pgToMysql = { sourceDialect: 'postgresql', sourceVersion: 16, targetDialect: 'mysql', targetVersion: '8.4' };
const mysqlToPg = { sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'postgresql', targetVersion: 16 };
const serial = (columnType = 'int8', sequenceType = columnType) => `
DROP TABLE IF EXISTS demo;
DROP SEQUENCE IF EXISTS demo_seq;
CREATE SEQUENCE demo_seq AS ${sequenceType} START WITH 4;
CREATE TABLE demo(id ${columnType} NOT NULL DEFAULT nextval('demo_seq'::regclass), title varchar(120), PRIMARY KEY(id));
ALTER SEQUENCE demo_seq OWNED BY demo.id;
INSERT INTO demo VALUES(1,'第一条'),(3,'第三条');`;

for (const targetVersion of ['5.7', '8.0', '8.4']) test(`PostgreSQL owned sequence converts to MySQL ${targetVersion} AUTO_INCREMENT`, async () => {
  const result = await transcodeSql(serial(), { ...pgToMysql, targetVersion, sourceName: 'demo.sql' });
  assert.match(result.sql, /AUTO_INCREMENT=4/);
  assert.match(result.sql, /DROP TABLE IF EXISTS `demo`/);
  assert.doesNotMatch(result.sql, /DROP SEQUENCE|CREATE SEQUENCE|nextval/);
  assert.equal(result.summary.seedRows, 2);
  assert.equal(result.verification.kind, 'cross-database');
  assert.equal(result.verification.semanticEqual, null);
  assert.equal(result.verification.syntaxValid, true);
  assert.equal(result.verification.sourceRoundTrip.semanticEqual, true);
  assert.equal(result.verification.databaseExecuted, false);
  assert.equal(result.verification.targetVersion, targetVersion);
  assert.ok(result.warnings.some(warning => warning.code === 'POSTGRES_SEQUENCE_DROP_OMITTED'));
  assert.ok(result.warnings.some(warning => warning.code === 'CROSS_DATABASE_REVIEW_REQUIRED'));
});

for (const targetVersion of [16, 18]) test(`MySQL storage options are deliberately omitted for PostgreSQL ${targetVersion}`, async () => {
  const result = await transcodeSql(`
CREATE TABLE demo (
  id bigint NOT NULL AUTO_INCREMENT,
  title varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin COMMENT '字符排序选项',
  PRIMARY KEY(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin ROW_FORMAT=DYNAMIC AUTO_INCREMENT=4 COMMENT='示例';
INSERT INTO demo VALUES(1,'原始内容'),(3,'charset collation');`, { ...mysqlToPg, targetVersion });
  const { model } = await parseSqlModel(result.sql, targetVersion);
  assert.equal(model.sequences[0].start, '4');
  assert.equal(model.tables[0].comment, '示例');
  assert.equal(model.tables[0].columns[1].comment, '字符排序选项');
  assert.equal(model.tables[0].rows[1][1].value.value, 'charset collation');
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_STORAGE_OPTION_OMITTED'));
  assert.equal(result.verification.sourceRoundTrip.semanticEqual, true);
  assert.equal(result.verification.targetVersion, targetVersion);
  assert.ok(result.verification.parserVersion >= targetVersion * 10000);
});

test('AST adaptation preserves method-like text, Chinese comments and exact large seed values', async () => {
  const payload = "中文 charset('utf8mb4') ->collation('x'); Schema::dropSequence('demo_seq'); 😀";
  const quote = value => `'${value.replaceAll("'", "''")}'`;
  const result = await transcodeSql(`CREATE TABLE demo(id int8 NOT NULL PRIMARY KEY,title varchar(200)); COMMENT ON COLUMN demo.title IS ${quote(payload)}; INSERT INTO demo VALUES(9007199254740993,${quote(payload)});`, pgToMysql);
  const { model } = parseMysqlModel(result.sql, '8.4');
  assert.equal(model.tables[0].columns[1].comment, payload);
  assert.equal(model.tables[0].rows[0][0].value.value, '9007199254740993');
  assert.equal(model.tables[0].rows[0][1].value.value, payload);
});

test('final chained charset modifier keeps the statement semicolon and data literals', async () => {
  const result = await transcodeSql("CREATE TABLE demo(title varchar(100) COLLATE utf8mb4_bin); INSERT INTO demo VALUES('collation charset rowFormat');", mysqlToPg);
  assert.match(result.sql, /'collation charset rowFormat'/);
  assert.equal(result.verification.syntaxValid, true);
});

for (const [sourceVersion, targetVersion] of [[16, 18], [18, 16]]) test(`PostgreSQL ${sourceVersion} to ${targetVersion} proves canonical equality`, async () => {
  const result = await transcodeSql(serial(), { sourceDialect: 'postgresql', sourceVersion, targetDialect: 'postgresql', targetVersion });
  assert.equal(result.verification.semanticEqual, true);
  assert.equal(result.verification.kind, 'same-database');
  assert.match(result.sql, /CREATE SEQUENCE/);
});

for (const [sourceVersion, targetVersion] of [['5.7', '8.4'], ['8.4', '8.0'], ['8.0', '5.7']]) test(`MySQL ${sourceVersion} to ${targetVersion} proves canonical equality`, async () => {
  const result = await transcodeSql("CREATE TABLE demo(id bigint NOT NULL AUTO_INCREMENT,title varchar(80) NULL,PRIMARY KEY(id)) ENGINE=InnoDB AUTO_INCREMENT=4; INSERT INTO demo VALUES(3,'a');", { sourceDialect: 'mysql', sourceVersion, targetDialect: 'mysql', targetVersion });
  assert.equal(result.verification.semanticEqual, true);
  assert.equal(result.verification.kind, 'same-database');
  assert.match(result.sql, /AUTO_INCREMENT=4/);
});

test('MySQL newer descending index cannot silently downgrade to 5.7', async () => {
  await assert.rejects(() => transcodeSql('CREATE TABLE demo(id int NOT NULL); CREATE INDEX demo_id ON demo(id DESC);', { sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'mysql', targetVersion: '5.7' }), error => ['UNSUPPORTED_MYSQL_VERSION', 'UNSUPPORTED_VERSION_FEATURE'].includes(error.code));
});

test('isolated sequence drops and mismatched sequence widths fail closed', async () => {
  await assert.rejects(() => transcodeSql('DROP SEQUENCE IF EXISTS other_seq; CREATE TABLE demo(id int4);', pgToMysql), error => error.code === 'CROSS_DATABASE_SEQUENCE_DROP_UNSUPPORTED');
  for (const [column, sequence] of [['int4', 'int8'], ['int8', 'int4']]) {
    await assert.rejects(() => transcodeSql(serial(column, sequence), pgToMysql), error => error.code === 'CROSS_DATABASE_SEQUENCE_RANGE');
  }
});

test('MySQL ON UPDATE becomes an explicit PostgreSQL trigger', async () => {
  const result = await transcodeSql('CREATE TABLE demo(updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP);', mysqlToPg);
  assert.match(result.sql, /CREATE OR REPLACE FUNCTION "public"\."__sqlstudio_touch_[0-9a-f]{16}"\(\)/);
  assert.match(result.sql, /NEW\."updated_at" := CURRENT_TIMESTAMP/);
  assert.match(result.sql, /CREATE TRIGGER "__sqlstudio_touch_[0-9a-f]{16}_trg"/);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_ON_UPDATE_TRIGGER'));
  assert.equal(result.verification.syntaxValid, true);
});

test('cross-database qualified namespaces require an explicit mapping', async () => {
  await assert.rejects(() => transcodeSql('CREATE TABLE custom.demo(id int4);', pgToMysql), error => error.code === 'CROSS_DATABASE_NAMESPACE_UNSUPPORTED');
  await assert.rejects(() => transcodeSql('CREATE TABLE custom.demo(id int);', mysqlToPg), error => error.code === 'CROSS_DATABASE_NAMESPACE_UNSUPPORTED');
});

test('PostgreSQL timestamp/time microseconds and real width survive target adaptation', async () => {
  const result = await transcodeSql("CREATE TABLE demo(created_at timestamp NOT NULL,t time NOT NULL,amount real); INSERT INTO demo VALUES('2026-01-01 01:02:03.123456','01:02:03.654321',1.25);", pgToMysql);
  assert.match(result.sql, /`created_at` DATETIME\(6\)/);
  assert.match(result.sql, /`t` TIME\(6\)/);
  assert.match(result.sql, /`amount` FLOAT/);
  assert.match(result.sql, /2026-01-01 01:02:03\.123456/);
  assert.ok(result.warnings.some(warning => warning.code === 'POSTGRES_TEMPORAL_AS_MYSQL'));
});

test('explicit PostgreSQL temporal precision is retained', async () => {
  const result = await transcodeSql('CREATE TABLE demo(created_at timestamp(3),t time(0));', pgToMysql);
  assert.match(result.sql, /DATETIME\(3\)/);
  assert.match(result.sql, /TIME\(0\)/);
});

test('MySQL FLOAT maps to PostgreSQL real without widening', async () => {
  const result = await transcodeSql('CREATE TABLE demo(amount float); INSERT INTO demo VALUES(1.25);', mysqlToPg);
  assert.match(result.sql, /"amount" real/);
  assert.doesNotMatch(result.sql, /double precision/);
});

test('MySQL table-scoped duplicate index names are scoped for PostgreSQL', async () => {
  const result = await transcodeSql(`
CREATE TABLE one(id int NOT NULL PRIMARY KEY, value int);
CREATE TABLE two(id int NOT NULL PRIMARY KEY, value int);
CREATE INDEX idx_value ON one(value) COMMENT 'one index';
CREATE INDEX idx_value ON two(value) COMMENT 'two index';`, mysqlToPg);
  assert.match(result.sql, /CREATE INDEX "one__idx_value" ON "public"\."one"/);
  assert.match(result.sql, /CREATE INDEX "two__idx_value" ON "public"\."two"/);
  assert.match(result.sql, /COMMENT ON INDEX "public"\."one__idx_value" IS 'one index'/);
  assert.match(result.sql, /COMMENT ON INDEX "public"\."two__idx_value" IS 'two index'/);
  assert.equal(result.warnings.filter(warning => warning.code === 'MYSQL_INDEX_NAME_SCOPED_FOR_POSTGRES').length, 2);
});

test('MySQL dump seed groups follow foreign-key parents before PostgreSQL immediate constraints', async () => {
  const source = `SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS child;
CREATE TABLE child (id int NOT NULL, parent_id int NOT NULL, PRIMARY KEY (id), CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id));
BEGIN;
INSERT INTO child (id, parent_id) VALUES (1, 7);
COMMIT;
DROP TABLE IF EXISTS parent;
CREATE TABLE parent (id int NOT NULL, PRIMARY KEY (id));
BEGIN;
INSERT INTO parent (id) VALUES (7);
COMMIT;
SET FOREIGN_KEY_CHECKS = 1;`;
  const result = await transcodeSql(source, mysqlToPg);
  const all = [...result.sql.matchAll(/INSERT INTO "public"\."([^"]+)"/g)].map(match => match[1]);
  const order = all.filter((name, index) => index === 0 || name !== all[index - 1]);
  assert.deepEqual(order, ['parent', 'child']);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_SEED_REORDERED_FOR_DEPENDENCIES'));
  assert.equal(result.verification.syntaxValid, true);
});

test('MySQL same-database comparison accepts only recorded foreign-key order normalization', async () => {
  const source = `SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS child;
CREATE TABLE child (id int NOT NULL, parent_id int NOT NULL, PRIMARY KEY (id), CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id));
INSERT INTO child (id, parent_id) VALUES (1, 7);
DROP TABLE IF EXISTS parent;
CREATE TABLE parent (id int NOT NULL, PRIMARY KEY (id));
INSERT INTO parent (id) VALUES (7);
SET FOREIGN_KEY_CHECKS = 1;`;
  const result = await transcodeSql(source, {
    sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'mysql', targetVersion: '8.0', sourceName: 'child-parent.sql',
  });
  assert.equal(result.verification.kind, 'same-database');
  assert.equal(result.verification.semanticEqual, true);
  assert.deepEqual(result.verification.sourceRoundTrip.orderNormalization, {
    tables: ['parent', 'child'],
    dataOrder: ['parent', 'child'],
  });
  assert.match(result.sql, /CREATE TABLE `parent`/);
  assert.ok(result.sql.indexOf('CREATE TABLE `parent`') < result.sql.indexOf('CREATE TABLE `child`'));
  const seeds = [...result.sql.matchAll(/INSERT INTO `([^`]+)`/g)].map(match => match[1]);
  assert.deepEqual(seeds, ['parent', 'child']);
});

test('MySQL same-database comparison applies recorded child-first DROP normalization', async () => {
  const source = `SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS parent;
DROP TABLE IF EXISTS child;
CREATE TABLE child (id int NOT NULL, parent_id int NOT NULL, PRIMARY KEY (id), CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id));
CREATE TABLE parent (id int NOT NULL, PRIMARY KEY (id));
SET FOREIGN_KEY_CHECKS = 1;`;
  const result = await transcodeSql(source, {
    sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'mysql', targetVersion: '8.0', sourceName: 'drop-order.sql',
  });
  assert.equal(result.verification.kind, 'same-database');
  assert.equal(result.verification.semanticEqual, true);
  assert.deepEqual(result.verification.sourceRoundTrip.orderNormalization.drops, ['child', 'parent']);
  assert.ok(result.sql.indexOf('DROP TABLE IF EXISTS `child`') < result.sql.indexOf('DROP TABLE IF EXISTS `parent`'));
});

test('renamed MySQL indexes avoid generated PostgreSQL relation names and later source names', async () => {
  const result = await transcodeSql(`
CREATE TABLE idx(id int NOT NULL AUTO_INCREMENT PRIMARY KEY, value int);
CREATE TABLE other(id int NOT NULL PRIMARY KEY, value int);
CREATE TABLE third(id int NOT NULL PRIMARY KEY, value int);
CREATE INDEX u ON idx(value);
CREATE INDEX u ON other(value);
CREATE INDEX idx__u ON third(value);
CREATE INDEX idx_seq ON third(value);
CREATE INDEX idx_pkey ON third(value);`, mysqlToPg);
  assert.match(result.sql, /CREATE INDEX "idx__u__[0-9a-f]{12}" ON "public"\."idx"/);
  assert.match(result.sql, /CREATE INDEX "other__u" ON "public"\."other"/);
  assert.match(result.sql, /CREATE INDEX "idx__u" ON "public"\."third"/);
  assert.match(result.sql, /CREATE INDEX "third__idx_seq" ON "public"\."third"/);
  assert.match(result.sql, /CREATE INDEX "third__idx_pkey" ON "public"\."third"/);
});

test('MySQL BIT(1), text/blob families map to PostgreSQL types with explicit warnings', async () => {
  const result = await transcodeSql("CREATE TABLE demo(flag bit(1) NOT NULL DEFAULT b'0', payload blob, raw varbinary(16), note tinytext); INSERT INTO demo VALUES(b'1', X'CAFE', X'BEEF', 'ok');", mysqlToPg);
  assert.match(result.sql, /"flag" boolean NOT NULL DEFAULT FALSE/);
  assert.match(result.sql, /"payload" bytea/);
  assert.match(result.sql, /"raw" bytea/);
  assert.match(result.sql, /"note" text/);
  assert.match(result.sql, /VALUES \(TRUE, '\\xcafe', '\\xbeef', 'ok'\)/);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_BIT_AS_BOOLEAN'));
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_BINARY_SIZE_OMITTED'));
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_TEXT_SIZE_OMITTED'));
});

test('MySQL BIT wider than one bit fails closed for PostgreSQL', async () => {
  await assert.rejects(() => transcodeSql('CREATE TABLE demo(flags bit(2));', mysqlToPg), error => error.code === 'CROSS_DATABASE_BIT_WIDTH_UNSUPPORTED');
});

test('MySQL timestamp needs source timezone when exporting literal time values', async () => {
  await assert.rejects(() => transcodeSql("CREATE TABLE demo(at timestamp NOT NULL); INSERT INTO demo VALUES('2026-01-01 12:00:00');", mysqlToPg), error => error.code === 'CROSS_DATABASE_TIMESTAMP_TIMEZONE_REQUIRED');
  const result = await transcodeSql('CREATE TABLE demo(at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP);', mysqlToPg);
  assert.match(result.sql, /timestamp\(0\) with time zone/);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_TIMESTAMP_AS_TIMESTAMPTZ'));
});

test('target PostgreSQL syntax verification accepts generated numeric and enum checks', async () => {
  const result = await transcodeSql("CREATE TABLE demo(flag tinyint UNSIGNED NOT NULL,state enum('active','inactive') NOT NULL); INSERT INTO demo VALUES(255,'active');", mysqlToPg);
  assert.match(result.sql, /CHECK/);
  assert.equal(result.verification.syntaxValid, true);
  assert.equal(result.verification.semanticEqual, null);
});

test('unsupported source SQL and target types never report success', async () => {
  await assert.rejects(() => transcodeSql('CREATE TABLE demo(id int4); UPDATE demo SET id=1;', pgToMysql), error => error.code === 'UNSUPPORTED_SQL_STATEMENT');
  await assert.rejects(() => transcodeSql('CREATE TABLE demo(at timestamptz);', pgToMysql), error => error.code === 'UNSUPPORTED_MYSQL_FEATURE');
  await assert.rejects(() => transcodeSql('CREATE TABLE demo(id int4);', { ...pgToMysql, sourceVersion: undefined }), error => error.code === 'UNSUPPORTED_VERSION');
  await assert.rejects(() => transcodeSql('CREATE TABLE demo(id int4);', { ...pgToMysql, sourceDialect: undefined }), error => error.code === 'UNSUPPORTED_DIALECT');
});
