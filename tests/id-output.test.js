import test from 'node:test';
import assert from 'node:assert/strict';
import { reverseSql } from '../src/core/reverse.js';
import { reverseMysqlSql } from '../src/core/mysql-reverse.js';
import { parseSqlModel } from '../src/core/sql-model.js';
import { parseMysqlModel } from '../src/core/mysql-model.js';
import { convertPhp } from '../src/core/converter.js';
import { transcodeSql } from '../src/core/transcode.js';

const pg = (type = 'int8', start = '4', rows = "INSERT INTO item VALUES(1,'one'),(3,'three');") => `CREATE SEQUENCE item_seq AS ${type} START WITH ${start};CREATE TABLE item(id ${type} NOT NULL DEFAULT nextval('item_seq'::regclass), title varchar(80), PRIMARY KEY(id));ALTER SEQUENCE item_seq OWNED BY item.id;COMMENT ON COLUMN item.id IS '编号';${rows}`;
const mysql = (type = 'BIGINT', start = '4', rows = "INSERT INTO item VALUES(1,'one'),(3,'three');") => `CREATE TABLE item(id ${type} NOT NULL AUTO_INCREMENT COMMENT '编号', title VARCHAR(80), PRIMARY KEY(id)) ENGINE=InnoDB AUTO_INCREMENT=${start};${rows}`;
const context = model => new Map(model.tables.map(table => [table.name, { table, sequences: model.sequences ?? [], indexes: model.indexes }]));

for (const targetVersion of [16, 18]) test(`PG${targetVersion} bigint id uses the short id method and omits a data-derived start`, async () => {
  const result = await reverseSql(pg(), { targetVersion });
  assert.match(result.php, /\$table->id\(\)->comment\('编号'\)/);
  assert.doesNotMatch(result.php, /bigIncrements|startingValue/);
  assert.equal(result.verification.semanticEqual, true);
  assert.match(convertPhp(result.php, { targetVersion }).sql, /START WITH 4/);
});

for (const targetVersion of ['5.7', '8.0', '8.4']) test(`MySQL ${targetVersion} bigint id uses the short id method while preserving unsigned`, async () => {
  const result = await reverseMysqlSql(mysql('BIGINT UNSIGNED'), { targetVersion });
  assert.match(result.php, /\$table->id\(\)->unsigned\(\)->comment\('编号'\)/);
  assert.doesNotMatch(result.php, /bigInteger|autoIncrement\(\)|startingValue/);
  assert.equal(result.verification.semanticEqual, true);
  assert.match(convertPhp(result.php, { dialect: 'mysql', targetVersion }).sql, /AUTO_INCREMENT=4/);
});

test('all generated PHP omits explicit counters including empty tables and counters above seed max', async () => {
  for (const [run, sql] of [[reverseSql, pg], [reverseMysqlSql, mysql]]) {
    const targetVersion = run === reverseSql ? 16 : '8.0';
    assert.doesNotMatch((await run(sql(undefined, '1', ''), { targetVersion })).php, /startingValue/);
    for (const [rows, expectedStart] of [['', '1'], [undefined, '4']]) {
      const result = await run(sql(undefined, '500', rows), { targetVersion });
      assert.doesNotMatch(result.php, /startingValue/);
      assert.equal(result.verification.semanticEqual, null);
      assert.equal(result.verification.normalizedSemanticEqual, true);
      assert.equal(result.verification.kind, 'normalized-auto-increment');
      assert.equal(result.verification.normalizations.length, 1);
      assert.equal(result.verification.normalizations[0].originalStart, '500');
      assert.equal(result.verification.normalizations[0].generatedStart, expectedStart);
      assert.ok(result.warnings.some(warning => warning.code === 'AUTO_INCREMENT_START_OMITTED'));
      const dialect = run === reverseSql ? 'postgresql' : 'mysql';
      const generated = convertPhp(result.php, { dialect, targetVersion }).sql;
      const model = dialect === 'postgresql' ? (await parseSqlModel(generated, targetVersion)).model : parseMysqlModel(generated, targetVersion).model;
      assert.equal(dialect === 'postgresql' ? model.sequences[0].start : model.tables[0].autoIncrement, expectedStart);
    }
  }
});

test('omitting a PG counter reports that implicit seed ids change with the new start', async () => {
  const result = await reverseSql(pg('int8', '500', "INSERT INTO item(title) VALUES('implicit');"), { targetVersion: 16 });
  assert.doesNotMatch(result.php, /startingValue/);
  assert.equal(result.verification.semanticEqual, null);
  assert.equal(result.verification.normalizedSemanticEqual, true);
  assert.match(result.warnings.find(warning => warning.code === 'AUTO_INCREMENT_START_OMITTED').message, /未显式指定 ID/);
  assert.match(convertPhp(result.php, { targetVersion: 16 }).sql, /START WITH 1/);
});

test('omitting the modifier cannot hide original counters outside column or sequence range', async () => {
  for (const source of [pg('int2', '40000', ''), pg('int2', '40000', '').replace('item_seq AS int2', 'item_seq AS int8'), pg('int8', '40000', '').replace('item_seq AS int8', 'item_seq AS int2')]) {
    await assert.rejects(() => reverseSql(source, { targetVersion:16 }), error => error.code === 'INVALID_STARTING_VALUE');
  }
  for (const [type, start] of [['TINYINT', '128'], ['TINYINT UNSIGNED', '256'], ['BIGINT', '9223372036854775808'], ['BIGINT UNSIGNED', '18446744073709551616']]) {
    await assert.rejects(() => reverseMysqlSql(mysql(type, start, ''), { targetVersion:'8.0' }), error => error.code === 'INVALID_STARTING_VALUE');
  }
  const boundary = await reverseMysqlSql(mysql('TINYINT UNSIGNED', '255', ''), { targetVersion:'8.0' });
  assert.equal(boundary.verification.normalizations[0].originalStart, '255');
  assert.doesNotMatch(boundary.php, /startingValue/);
});

for (const sourceDialect of ['postgresql', 'mysql']) for (const targetDialect of ['postgresql', 'mysql']) {
  test(`${sourceDialect} to ${targetDialect} SQL preserves counters that PHP output deliberately omits`, async () => {
    const sourceVersion = sourceDialect === 'postgresql' ? 16 : '8.0';
    const targetVersion = targetDialect === 'postgresql' ? 18 : '8.4';
    const source = (sourceDialect === 'postgresql' ? pg : mysql)(undefined, '500', '');
    const result = await transcodeSql(source, { sourceDialect, sourceVersion, targetDialect, targetVersion });
    const model = targetDialect === 'postgresql' ? (await parseSqlModel(result.sql, targetVersion)).model : parseMysqlModel(result.sql, targetVersion).model;
    assert.equal(targetDialect === 'postgresql' ? model.sequences[0].start : model.tables[0].autoIncrement, '500');
    assert.equal(result.verification.sourceRoundTrip.semanticEqual, true);
    assert.ok(!result.warnings.some(warning => warning.code === 'AUTO_INCREMENT_START_OMITTED'));
  });
}

test('data-derived starts use precise bigint math including numeric-string seeds', async () => {
  const rows = "INSERT INTO item VALUES('9007199254740993','large');";
  for (const [run, sql] of [[reverseSql, pg], [reverseMysqlSql, mysql]]) {
    const targetVersion = run === reverseSql ? 18 : '8.4';
    const result = await run(sql(undefined, '9007199254740994', rows), { targetVersion });
    assert.doesNotMatch(result.php, /startingValue/);
    assert.equal(result.verification.semanticEqual, true);
  }
});

test('PG implicit ids use the same explicit-max rule as the forward seed planner', async () => {
  const rows = "INSERT INTO item(title) VALUES('implicit');INSERT INTO item VALUES(3,'explicit');";
  const result = await reverseSql(pg('int8', '4', rows), { targetVersion: 16 });
  assert.doesNotMatch(result.php, /startingValue/);
  assert.equal(result.verification.semanticEqual, true);
});

test('smaller integer widths and non-auto or differently named bigint columns stay explicit', async () => {
  const small = await reverseSql(pg('int2'), { targetVersion: 16 });
  assert.match(small.php, /smallIncrements\('id'\)/);
  assert.doesNotMatch(small.php, /->id\(/);
  const int = await reverseMysqlSql(mysql('INT'), { targetVersion: '8.4' });
  assert.match(int.php, /integer\('id'\)->autoIncrement\(\)/);
  assert.doesNotMatch(int.php, /->id\(/);
  const pgPlain = await reverseSql('CREATE TABLE item(code int8 PRIMARY KEY,id int8);', { targetVersion: 16 });
  assert.match(pgPlain.php, /bigInteger\('code'\)/);
  assert.match(pgPlain.php, /bigInteger\('id'\)/);
  const mysqlPlain = await reverseMysqlSql('CREATE TABLE item(code BIGINT PRIMARY KEY,id BIGINT) ENGINE=InnoDB;', { targetVersion: '8.0' });
  assert.match(mysqlPlain.php, /bigInteger\('code'\)/);
  assert.match(mysqlPlain.php, /bigInteger\('id'\)/);
  await assert.rejects(() => reverseSql(pg().replace(/\bid\b/g, 'code'), { targetVersion: 16 }), error => error.code === 'UNSUPPORTED_SQL_SEQUENCE');
  await assert.rejects(() => reverseMysqlSql(mysql().replace(/\bid\b/g, 'code'), { targetVersion: '8.0' }), error => error.code === 'UNSUPPORTED_SQL_CONSTRAINT');
});

test('PG non-default sequence types remain explicit alongside the short id method', async () => {
  const source = pg('int8', '1', '').replace('item_seq AS int8', 'item_seq AS int4');
  const result = await reverseSql(source, { targetVersion: 18 });
  assert.match(result.php, /id\(\)->sequenceType\('int4'\)/);
  assert.doesNotMatch(result.php, /startingValue/);
});

test('reference schemas omit the non-emitted sequence start while preserving seed-only output', async () => {
  const pgContext = context((await parseSqlModel(pg('int8', '500', ''), 16)).model);
  const pgResult = await reverseSql("INSERT INTO item VALUES(3,'seed');", { targetVersion: 16, schemaContext: pgContext });
  assert.match(pgResult.php, /Schema::seed/);
  assert.match(pgResult.php, /->id\(\)/);
  assert.doesNotMatch(pgResult.php, /startingValue/);
  assert.doesNotMatch(convertPhp(pgResult.php, { targetVersion: 16 }).sql, /CREATE SEQUENCE|CREATE TABLE/);
  const mysqlContext = context(parseMysqlModel(mysql('BIGINT UNSIGNED', '500', ''), '8.0').model);
  const mysqlResult = await reverseMysqlSql("INSERT INTO item VALUES(3,'seed');", { targetVersion: '8.0', schemaContext: mysqlContext });
  assert.match(mysqlResult.php, /Schema::seed/);
  assert.match(mysqlResult.php, /->id\(\)->unsigned\(\)/);
  assert.doesNotMatch(mysqlResult.php, /startingValue/);
  assert.doesNotMatch(convertPhp(mysqlResult.php, { dialect: 'mysql', targetVersion: '8.0' }).sql, /CREATE TABLE|AUTO_INCREMENT=/);
});
