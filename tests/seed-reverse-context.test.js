import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSqlModel, canonicalModel, ReverseError } from '../src/core/sql-model.js';
import { parseMysqlModel, canonicalMysqlModel } from '../src/core/mysql-model.js';
import { reverseSql } from '../src/core/reverse.js';
import { reverseMysqlSql } from '../src/core/mysql-reverse.js';
import { convertPhp } from '../src/core/converter.js';

const pgSchema = `CREATE SEQUENCE item_seq START WITH 1;
CREATE TABLE item(id int8 NOT NULL DEFAULT nextval('item_seq'::regclass), title varchar(80) DEFAULT 'untitled', amount numeric(30,8), PRIMARY KEY(id));
ALTER SEQUENCE item_seq OWNED BY item.id;
CREATE INDEX item_title ON item(title);
COMMENT ON TABLE item IS '条目';
INSERT INTO item VALUES(90,'provider-only',1.5);`;
const mysqlSchema = `CREATE TABLE item(id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, title VARCHAR(80) DEFAULT 'untitled', amount DECIMAL(30,8), INDEX item_title(title)) ENGINE=InnoDB AUTO_INCREMENT=1 COMMENT='条目';
INSERT INTO item VALUES(90,'provider-only',1.5);`;
const source = "INSERT INTO item VALUES(1,'独立种子',9007199254740993.12345678);\nINSERT INTO item(id,title) VALUES(2,'第二行');";
const catalog = model => new Map(model.tables.map(table => [table.name, { table, sequences: model.sequences ?? [], indexes: model.indexes, sourceName: 'schema.sql' }]));

for (const version of [16, 18]) test(`PG${version} standalone seeds preserve referenced schema without emitting DDL or provider rows`, async () => {
  const provider = await parseSqlModel(pgSchema, version), before = structuredClone(provider.model), schemaContext = catalog(provider.model);
  const result = await reverseSql(source, { targetVersion: version, sourceName: 'seed.sql', schemaContext });
  assert.equal(result.summary.referenceTables, 1);
  assert.equal(result.summary.createdTables, 0);
  for (const field of ['tables', 'columns', 'indexes', 'sequences', 'foreignKeys']) assert.equal(result.summary[field], 0);
  assert.equal(result.summary.referenceColumns, 3);
  assert.equal(result.summary.seedRows, 2);
  assert.match(result.php, /Schema::seed\('item'/);
  assert.doesNotMatch(result.php, /Schema::create|provider-only/);
  assert.match(result.php, /\$table->id\(\)/);
  assert.doesNotMatch(result.php, /startingValue/);
  assert.deepEqual(provider.model, before);
  const sql = convertPhp(result.php, { targetVersion: version }).sql;
  assert.doesNotMatch(sql, /CREATE TABLE|CREATE SEQUENCE|DROP TABLE|ALTER SEQUENCE|COMMENT ON|CREATE INDEX/);
  assert.equal((sql.match(/INSERT INTO/g) ?? []).length, 2);
  assert.deepEqual(canonicalModel((await parseSqlModel(sql, version, { schemaContext })).model), canonicalModel((await parseSqlModel(source, version, { schemaContext })).model));
});

for (const version of ['5.7', '8.0', '8.4']) test(`MySQL ${version} standalone seeds preserve codec and referenced options without DDL`, async () => {
  const provider = parseMysqlModel(mysqlSchema, version), before = structuredClone(provider.model), schemaContext = catalog(provider.model);
  const result = await reverseMysqlSql(source, { targetVersion: version, sourceName: 'seed.sql', schemaContext });
  assert.equal(result.summary.referenceTables, 1);
  assert.equal(result.summary.createdTables, 0);
  for (const field of ['tables', 'columns', 'indexes', 'sequences', 'foreignKeys']) assert.equal(result.summary[field], 0);
  assert.equal(result.summary.referenceColumns, 3);
  assert.equal(result.summary.seedRows, 2);
  assert.match(result.php, /Schema::seed\('item'/);
  assert.doesNotMatch(result.php, /Schema::create|provider-only/);
  assert.deepEqual(provider.model, before);
  const sql = convertPhp(result.php, { dialect: 'mysql', targetVersion: version }).sql;
  assert.doesNotMatch(sql, /CREATE TABLE|DROP TABLE|CREATE INDEX/);
  assert.equal((sql.match(/INSERT INTO/g) ?? []).length, 2);
  assert.deepEqual(canonicalMysqlModel(parseMysqlModel(sql, version, { schemaContext }).model), canonicalMysqlModel(parseMysqlModel(source, version, { schemaContext }).model));
});

test('standalone seeds without context explain how to include table definitions and retain INSERT line', async () => {
  for (const version of [16, 18]) await assert.rejects(() => parseSqlModel('\n\nINSERT INTO missing VALUES(1);', version), error => error.code === 'UNRESOLVED_SQL_TABLE' && error.message.includes('CREATE TABLE') && error.line === 3);
  for (const version of ['5.7', '8.0', '8.4']) assert.throws(() => parseMysqlModel('\n\nINSERT INTO missing VALUES(1);', version), error => error.code === 'UNRESOLVED_SQL_TABLE' && error.message.includes('CREATE TABLE') && error.line === 3);
});

test('external references never authorize ALTER, COMMENT, index creation, or a drop then seed lifecycle', async () => {
  const pgContext = catalog((await parseSqlModel(pgSchema, 16)).model);
  for (const ddl of ['ALTER TABLE item ADD PRIMARY KEY(id);', "COMMENT ON TABLE item IS 'changed';", 'CREATE INDEX other ON item(title);', "ALTER SEQUENCE item_seq OWNED BY item.id;"])
    await assert.rejects(() => parseSqlModel(`${source}\n${ddl}`, 16, { schemaContext: pgContext }));
  await assert.rejects(() => parseSqlModel(`DROP TABLE item;${source}`, 16, { schemaContext: pgContext }));
  await assert.rejects(() => parseSqlModel(`DROP SEQUENCE item_seq;${source}`, 16, { schemaContext: pgContext }));
  const mysqlContext = catalog(parseMysqlModel(mysqlSchema, '8.0').model);
  for (const ddl of ['ALTER TABLE item ADD PRIMARY KEY(id);', 'CREATE INDEX other ON item(title);'])
    assert.throws(() => parseMysqlModel(`${source}\n${ddl}`, '8.0', { schemaContext: mysqlContext }));
  assert.throws(() => parseMysqlModel(`DROP TABLE item;${source}`, '8.0', { schemaContext: mysqlContext }));
});

test('source INSERT column names must exist in the actual provider schema', async () => {
  const pgContext = catalog((await parseSqlModel(pgSchema, 16)).model);
  await assert.rejects(() => parseSqlModel('INSERT INTO item(unknown) VALUES(1);', 16, { schemaContext: pgContext }), error => error.code === 'UNSUPPORTED_SQL_COLUMN');
  const mysqlContext = catalog(parseMysqlModel(mysqlSchema, '8.0').model);
  assert.throws(() => parseMysqlModel('INSERT INTO item(unknown) VALUES(1);', '8.0', { schemaContext: mysqlContext }), error => error.code === 'UNSUPPORTED_SQL_VALUE');
});

test('ambiguous context retains the source INSERT line without leaking row literals', async () => {
  class AmbiguousContext extends Map { get() { throw new ReverseError('AMBIGUOUS_SQL_TABLE_CONTEXT', '表结构存在歧义'); } }
  const schemaContext = new AmbiguousContext();
  await assert.rejects(() => parseSqlModel("\n\nINSERT INTO item VALUES('private-data');", 16, { schemaContext }), error => error.code === 'AMBIGUOUS_SQL_TABLE_CONTEXT' && error.line === 3 && !error.message.includes('private-data'));
  assert.throws(() => parseMysqlModel("\n\nINSERT INTO item VALUES('private-data');", '8.0', { schemaContext }), error => error.code === 'AMBIGUOUS_SQL_TABLE_CONTEXT' && error.line === 3 && !error.message.includes('private-data'));
});

test('PG context preserves typed defaults, bytes, boolean values and INSERT table order', async () => {
  const { model } = await parseSqlModel("CREATE TABLE first_table(id int8 PRIMARY KEY,payload bytea,enabled boolean DEFAULT false);CREATE TABLE second_table(id int4 PRIMARY KEY, label varchar(80));", 18);
  const schemaContext = catalog(model);
  const result = await reverseSql("INSERT INTO second_table VALUES(1,'先插入');INSERT INTO first_table VALUES(9007199254740993,decode('00ff','hex'),true);", { targetVersion: 18, schemaContext });
  assert.equal(result.summary.referenceTables, 2);
  assert.equal(result.summary.tables, 0);
  const converted = await parseSqlModel(convertPhp(result.php, { targetVersion: 18 }).sql, 18, { schemaContext });
  assert.deepEqual(converted.model.dataOrder, ['public.second_table', 'public.first_table']);
  assert.deepEqual(converted.model.tables[1].rows[0].map(field => field.value), [{ kind: 'number', value: '9007199254740993' }, { kind: 'string', value: '\\x00ff' }, { kind: 'boolean', value: true }]);
});

test('MySQL reference seeds preserve fixed SQL_MODE, binary bytes and literal CRLF', async () => {
  const schemaContext = catalog(parseMysqlModel("CREATE TABLE item(id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, payload BLOB, title VARCHAR(80)) ENGINE=InnoDB;", '8.4').model);
  const wrappedSource = "SET @sqlstudio_saved_sql_mode = @@SESSION.sql_mode;\nSET SESSION sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'NO_BACKSLASH_ESCAPES', 'NO_AUTO_VALUE_ON_ZERO');\nSET NAMES utf8mb4;\nINSERT INTO item VALUES(0,X'00ff','line1\r\nline2\\path');\nSET SESSION sql_mode = @sqlstudio_saved_sql_mode;";
  const result = await reverseMysqlSql(wrappedSource, { targetVersion: '8.4', schemaContext });
  const forward = convertPhp(result.php, { dialect: 'mysql', targetVersion: '8.4' });
  assert.doesNotMatch(forward.sql, /CREATE TABLE/);
  const output = parseMysqlModel(forward.sql, '8.4', { schemaContext });
  assert.equal(output.model.tables[0].rows[0][0].value.value, '0');
  assert.equal(output.model.tables[0].rows[0][1].value.value, '00ff');
  assert.equal(output.model.tables[0].rows[0][2].value.value, 'line1\r\nline2\\path');
});

test('mixed local definitions and seed references count only the locally created objects', async () => {
  const pgContext = catalog((await parseSqlModel(pgSchema, 16)).model);
  const pgResult = await reverseSql(`CREATE TABLE local_table(id int4 PRIMARY KEY);${source}INSERT INTO local_table VALUES(1);`, { targetVersion: 16, schemaContext: pgContext });
  assert.equal(pgResult.summary.tables, 1);
  assert.equal(pgResult.summary.columns, 1);
  assert.equal(pgResult.summary.referenceTables, 1);
  assert.equal(pgResult.summary.indexes, 0);
  assert.equal(pgResult.summary.seedRows, 3);
  const mysqlContext = catalog(parseMysqlModel(mysqlSchema, '8.0').model);
  const mysqlResult = await reverseMysqlSql(`CREATE TABLE local_table(id INT PRIMARY KEY) ENGINE=InnoDB;${source}INSERT INTO local_table VALUES(1);`, { targetVersion: '8.0', schemaContext: mysqlContext });
  assert.equal(mysqlResult.summary.tables, 1);
  assert.equal(mysqlResult.summary.columns, 1);
  assert.equal(mysqlResult.summary.referenceTables, 1);
  assert.equal(mysqlResult.summary.indexes, 0);
  assert.equal(mysqlResult.summary.seedRows, 3);
});

test('local CREATE TABLE remains authoritative over a context entry with the same name', async () => {
  const schemaContext = new Map();
  schemaContext.get = () => { throw new Error('context must not be consulted'); };
  const pg = await reverseSql("CREATE TABLE item(value text);INSERT INTO item VALUES('local');", { targetVersion: 18, schemaContext });
  assert.equal(pg.summary.tables, 1);
  assert.equal(pg.summary.referenceTables, undefined);
  const mysql = await reverseMysqlSql("CREATE TABLE item(value TEXT) ENGINE=InnoDB;INSERT INTO item VALUES('local');", { targetVersion: '8.4', schemaContext });
  assert.equal(mysql.summary.tables, 1);
  assert.equal(mysql.summary.referenceTables, undefined);
});

test('PG reference table cannot share a relation name with a sequence created in the source', async () => {
  const schemaContext = catalog((await parseSqlModel('CREATE TABLE x_seq(id int4 PRIMARY KEY);', 16)).model);
  const sql = "CREATE SEQUENCE x_seq;CREATE TABLE x(id int8 NOT NULL DEFAULT nextval('x_seq'),PRIMARY KEY(id));ALTER SEQUENCE x_seq OWNED BY x.id;INSERT INTO x_seq VALUES(1);";
  for (const targetVersion of [16, 18]) await assert.rejects(() => reverseSql(sql, { targetVersion, schemaContext }), error => error.code === 'UNSUPPORTED_LIFECYCLE');
});

test('PG references and local indexes share a relation namespace in either declaration order', async () => {
  const tableContext = catalog((await parseSqlModel('CREATE TABLE occupied(id int4 PRIMARY KEY);', 16)).model);
  for (const sql of [
    'CREATE TABLE local_table(id int4 PRIMARY KEY);CREATE INDEX occupied ON local_table(id);INSERT INTO occupied VALUES(1);',
    'CREATE TABLE local_table(id int4 PRIMARY KEY);INSERT INTO occupied VALUES(1);CREATE INDEX occupied ON local_table(id);',
  ]) await assert.rejects(() => reverseSql(sql, { targetVersion: 16, schemaContext: tableContext }), error => error.code === 'UNSUPPORTED_LIFECYCLE');
  const indexContext = catalog((await parseSqlModel('CREATE TABLE referenced(id int4 PRIMARY KEY);CREATE INDEX occupied ON referenced(id);', 16)).model);
  for (const sql of [
    'CREATE TABLE occupied(id int4);INSERT INTO referenced VALUES(1);',
    'INSERT INTO referenced VALUES(1);CREATE TABLE occupied(id int4);',
  ]) await assert.rejects(() => reverseSql(sql, { targetVersion: 16, schemaContext: indexContext }), error => error.code === 'UNSUPPORTED_LIFECYCLE');
});
