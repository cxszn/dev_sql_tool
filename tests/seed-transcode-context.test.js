import test from 'node:test';
import assert from 'node:assert/strict';
import { transcodeSql } from '../src/core/transcode.js';
import { canonicalModel, parseSqlModel } from '../src/core/sql-model.js';
import { canonicalMysqlModel, parseMysqlModel } from '../src/core/mysql-model.js';

const pgSchema = `CREATE SEQUENCE demo_seq AS int8 START WITH 1;
CREATE TABLE demo(id int8 NOT NULL DEFAULT nextval('demo_seq'::regclass), title varchar(200), amount numeric(30,9), PRIMARY KEY(id));
ALTER SEQUENCE demo_seq OWNED BY demo.id;`;
const mysqlSchema = 'CREATE TABLE demo(id bigint NOT NULL AUTO_INCREMENT,title varchar(200) NULL,amount decimal(30,9) NULL,PRIMARY KEY(id)) ENGINE=InnoDB AUTO_INCREMENT=1;';
const payload = "中文 😀 Schema::seed('demo'); CREATE TABLE 不应执行";
const quote = value => `'${value.replaceAll("'", "''")}'`;
const seeds = `INSERT INTO demo (id,title,amount) VALUES (9007199254740993,${quote(payload)},12345678901234567890.123456789),(9007199254740994,'第二条',NULL);`;
const parser = (source, dialect, version, schemaContext) => dialect === 'mysql' ? parseMysqlModel(source, version, { schemaContext }) : parseSqlModel(source, version, { schemaContext });
const canonical = (model, dialect) => dialect === 'mysql' ? canonicalMysqlModel(model) : canonicalModel(model);
const context = model => new Map(model.tables.map(table => [table.name, {
  table, sequences: (model.sequences ?? []).filter(sequence => sequence.ownedBy?.table === table.name),
  indexes: model.indexes.filter(index => index.table === table.name),
}]));
const onlyData = sql => {
  assert.doesNotMatch(sql, /^\s*(?:CREATE|ALTER|DROP|TRUNCATE)\b/im);
  assert.doesNotMatch(sql, /\b(?:setval|restart)\s*\(/i);
  assert.equal((sql.match(/^INSERT INTO /gm) ?? []).length, 2);
};

for (const [sourceVersion, targetVersion] of [[16, 16], [16, 18], [18, 16], [18, 18]]) {
  test(`PostgreSQL ${sourceVersion}→${targetVersion} seeder uses schema context without emitting DDL or resetting its sequence`, async () => {
    const sourceContext = context((await parseSqlModel(pgSchema, sourceVersion)).model);
    const before = JSON.stringify([...sourceContext]);
    const result = await transcodeSql(seeds, { sourceDialect: 'postgresql', sourceVersion, targetDialect: 'postgresql', targetVersion, sourceContext });
    onlyData(result.sql);
    assert.equal(result.summary.seedRows, 2);
    assert.equal(result.verification.semanticEqual, true);
    const original = await parseSqlModel(seeds, sourceVersion, { schemaContext: sourceContext });
    const generated = await parseSqlModel(result.sql, targetVersion, { schemaContext: sourceContext });
    assert.deepEqual(canonicalModel(generated.model), canonicalModel(original.model));
    assert.equal(generated.model.sequences[0].start, '1');
    assert.equal(JSON.stringify([...sourceContext]), before);
  });
}

for (const targetVersion of ['5.7', '8.0', '8.4']) test(`MySQL 8.4→${targetVersion} seeder preserves exact values and emits no AUTO_INCREMENT reset`, async () => {
  const sourceContext = context(parseMysqlModel(mysqlSchema, '8.4').model);
  const before = JSON.stringify([...sourceContext]);
  const result = await transcodeSql(seeds, { sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'mysql', targetVersion, sourceContext });
  onlyData(result.sql);
  assert.doesNotMatch(result.sql, /AUTO_INCREMENT\s*=/i);
  assert.equal(result.verification.semanticEqual, true);
  const original = parseMysqlModel(seeds, '8.4', { schemaContext: sourceContext });
  const generated = parseMysqlModel(result.sql, targetVersion, { schemaContext: sourceContext });
  assert.deepEqual(canonicalMysqlModel(generated.model), canonicalMysqlModel(original.model));
  assert.equal(JSON.stringify([...sourceContext]), before);
});

for (const [sourceDialect, sourceVersion, targetDialect, targetVersion, sourceSchema, targetSchema] of [
  ['postgresql', 16, 'mysql', '8.4', pgSchema, mysqlSchema],
  ['postgresql', 18, 'mysql', '5.7', pgSchema, mysqlSchema],
  ['mysql', '8.4', 'postgresql', 16, mysqlSchema, pgSchema],
  ['mysql', '8.4', 'postgresql', 18, mysqlSchema, pgSchema],
]) test(`${sourceDialect} ${sourceVersion}→${targetDialect} ${targetVersion} seeder emits only the current file's rows`, async () => {
  const sourceContext = context((await parser(sourceSchema, sourceDialect, sourceVersion)).model);
  const result = await transcodeSql(seeds, { sourceDialect, sourceVersion, targetDialect, targetVersion, sourceContext });
  onlyData(result.sql);
  assert.equal(result.verification.sourceRoundTrip.semanticEqual, true);
  assert.equal(result.verification.syntaxValid, true);
  assert.equal(result.verification.semanticEqual, null);
  const targetContext = context((await parser(targetSchema, targetDialect, targetVersion)).model);
  const generated = await parser(result.sql, targetDialect, targetVersion, targetContext);
  const values = canonical(generated.model, targetDialect).tables[0].rows;
  assert.deepEqual(values.map(row => row.find(field => field.column === 'id').value.value), ['9007199254740993', '9007199254740994']);
  assert.equal(values[0].find(field => field.column === 'title').value.value, payload);
  assert.equal(values[0].find(field => field.column === 'amount').value.value, '12345678901234567890.123456789');
  assert.equal(values[1].find(field => field.column === 'amount').value.kind, 'null');
  assert.ok(result.warnings.some(warning => warning.code === 'CROSS_DATABASE_REVIEW_REQUIRED'));
  assert.ok(!result.warnings.some(warning => ['POSTGRES_SEQUENCE_DROP_OMITTED', 'POSTGRES_SEQUENCE_AS_AUTO_INCREMENT'].includes(warning.code)));
});

test('MySQL unsigned and enum reference columns keep the existing PostgreSQL target syntax-check path', async () => {
  const sourceContext = context(parseMysqlModel("CREATE TABLE demo(id bigint NOT NULL PRIMARY KEY,flag tinyint UNSIGNED NOT NULL,state enum('active','inactive') NOT NULL) ENGINE=InnoDB;", '8.4').model);
  const result = await transcodeSql("INSERT INTO demo VALUES(1,255,'active'),(2,0,'inactive');", { sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'postgresql', targetVersion: 16, sourceContext });
  onlyData(result.sql);
  assert.equal(result.verification.syntaxValid, true);
  assert.match(result.sql, /255, 'active'/);
});

test('unknown seed tables still fail and namespace, timestamp, and independent sequence width restrictions remain', async () => {
  const options = { sourceDialect: 'postgresql', sourceVersion: 16, targetDialect: 'mysql', targetVersion: '8.4' };
  await assert.rejects(() => transcodeSql(seeds, options), error => error.code === 'UNRESOLVED_SQL_TABLE');
  const sourceContext = context((await parseSqlModel(pgSchema.replace('AS int8', 'AS int4'), 16)).model);
  await assert.rejects(() => transcodeSql('INSERT INTO demo VALUES(2,\'row\',NULL);', { ...options, sourceContext }), error => error.code === 'CROSS_DATABASE_SEQUENCE_RANGE');
  const namespaced = context((await parseSqlModel('CREATE TABLE custom.demo(id int4);', 16)).model);
  await assert.rejects(() => transcodeSql('INSERT INTO custom.demo VALUES(1);', { ...options, sourceContext: namespaced }), error => error.code === 'CROSS_DATABASE_NAMESPACE_UNSUPPORTED');
  const timestampContext = context(parseMysqlModel('CREATE TABLE demo(at timestamp NOT NULL) ENGINE=InnoDB;', '8.4').model);
  await assert.rejects(() => transcodeSql("INSERT INTO demo VALUES('2026-01-01 12:00:00');", { sourceDialect: 'mysql', sourceVersion: '8.4', targetDialect: 'postgresql', targetVersion: 16, sourceContext: timestampContext }), error => error.code === 'CROSS_DATABASE_TIMESTAMP_TIMEZONE_REQUIRED');
});

test('mixed local DDL and external seed references emit only the declared local table', async () => {
  const sourceContext = context((await parseSqlModel(pgSchema, 16)).model);
  const result = await transcodeSql(`CREATE TABLE audit(id int4 NOT NULL PRIMARY KEY); ${seeds} INSERT INTO audit VALUES(1);`, {
    sourceDialect: 'postgresql', sourceVersion: 16, targetDialect: 'mysql', targetVersion: '8.4', sourceContext,
  });
  assert.match(result.sql, /CREATE TABLE `audit`/);
  assert.doesNotMatch(result.sql, /CREATE TABLE `demo`|DROP TABLE|AUTO_INCREMENT\s*=/);
  assert.equal((result.sql.match(/^INSERT INTO /gm) ?? []).length, 3);
  const schemaContext = context(parseMysqlModel(mysqlSchema, '8.4').model);
  const { model } = parseMysqlModel(result.sql, '8.4', { schemaContext });
  assert.deepEqual(model.tables.map(table => [table.name, Boolean(table.reference), table.rows.length]), [['audit', false, 1], ['demo', true, 2]]);
  assert.equal(result.summary.tables, 1);
  assert.equal(result.summary.referenceTables, 1);
});

test('external sequence metadata never authorizes discarding an explicit independent sequence DROP', async () => {
  const sourceContext = context((await parseSqlModel(pgSchema, 16)).model);
  await assert.rejects(() => transcodeSql(`DROP SEQUENCE demo_seq; ${seeds}`, {
    sourceDialect: 'postgresql', sourceVersion: 16, targetDialect: 'mysql', targetVersion: '8.4', sourceContext,
  }), error => error.code === 'UNSUPPORTED_LIFECYCLE');
});
