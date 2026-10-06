import test from 'node:test';
import assert from 'node:assert/strict';
import { reverseMysqlSql } from '../src/core/mysql-reverse.js';
import { canonicalMysqlModel, parseMysqlModel } from '../src/core/mysql-model.js';
import { convertPhp } from '../src/core/converter.js';

const source = `SET NAMES utf8mb4;
DROP TABLE IF EXISTS product;
CREATE TABLE product (
  id bigint(20) UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '编号',
  name varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT '名称',
  amount decimal(30,8) NULL DEFAULT 9007199254740993.12345678,
  status tinyint(1) NOT NULL DEFAULT 0,
  updated_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY(id), UNIQUE KEY product_name(name) COMMENT '唯一名称'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin ROW_FORMAT=DYNAMIC AUTO_INCREMENT=7 COMMENT='产品';
INSERT INTO product (id,name,amount,status,updated_at) VALUES
(1,'O''Reilly',9007199254740993.12345678,1,'2026-01-02 03:04:05.123'),
(3,'line\\nslash\\\\end',0.00000001,0,'2026-01-03 03:04:05.123');`;

for (const targetVersion of ['5.7', '8.0', '8.4']) test(`MySQL ${targetVersion} reverse preserves full supported schema and exact seeds`, async () => {
  const result = await reverseMysqlSql(source, { targetVersion });
  assert.equal(result.verification.semanticEqual, null);
  assert.equal(result.verification.normalizedSemanticEqual, true);
  assert.deepEqual(result.verification.normalizations, [{ table: 'product', column: 'id', originalStart: '7', generatedStart: '4' }]);
  assert.notEqual(result.verification.sourceHash, result.verification.generatedHash);
  assert.equal(result.verification.databaseExecuted, false);
  assert.deepEqual(result.summary, { tables: 1, columns: 5, sequences: 0, indexes: 1, foreignKeys: 0, seedRows: 2, drops: 1 });
  assert.match(result.php, /use SqlStudio\\Schema\\Blueprint/);
  assert.doesNotMatch(result.php, /startingValue/);
  assert.match(result.php, /9007199254740993\.12345678/);
  assert.match(result.php, /useCurrentOnUpdate\(\)/);
  assert.match(result.php, /rowFormat\('DYNAMIC'\)/);
});

test('BIGINT unsigned maximum and decimal precision never pass through Number', async () => {
  const result = await reverseMysqlSql('CREATE TABLE t(id BIGINT UNSIGNED NOT NULL PRIMARY KEY,n DECIMAL(40,20)); INSERT INTO t VALUES(18446744073709551615,0.12345678901234567890);', { targetVersion: '8.4' });
  assert.match(result.php, /18446744073709551615/);
  assert.match(result.php, /0\.1234567890123456789/);
  const { model } = parseMysqlModel('CREATE TABLE t(n decimal(40,20)); INSERT INTO t VALUES(1.00000000000000000001);', '8.0');
  assert.equal(model.tables[0].rows[0][0].value.value, '1.00000000000000000001');
});

test('backslash escapes and doubled quotes retain decoded bytes after fixed SQL_MODE wrapper', async () => {
  const sql = String.raw`CREATE TABLE t(id int primary key,s varchar(255)); INSERT INTO t VALUES(1,'O''Reilly\n\r\t\Z\\\%\_\q');`;
  const result = await reverseMysqlSql(sql, { targetVersion: '8.0' });
  const before = canonicalMysqlModel(parseMysqlModel(sql, '8.0').model);
  const after = canonicalMysqlModel(parseMysqlModel(convertPhp(result.php, { dialect: 'mysql', targetVersion: '8.0' }).sql, '8.0').model);
  assert.deepEqual(after, before);
  assert.equal(before.tables[0].rows[0][1].value.value, "O'Reilly\n\r\t\x1a\\\\%\\_q");
});

test('text NUL is explicitly rejected with line while BLOB zero byte is preserved', async () => {
  await assert.rejects(() => reverseMysqlSql(String.raw`CREATE TABLE t(s varchar(20)); INSERT INTO t VALUES('a\0b');`, { targetVersion: '8.0' }), error => error.code === 'MYSQL_TEXT_NUL_UNSUPPORTED' && error.line === 1);
  const result = await reverseMysqlSql("CREATE TABLE t(b BLOB); INSERT INTO t VALUES(X'00');", { targetVersion: '8.0' });
  assert.match(result.php, /\\\\x00/);
  assert.equal(result.verification.semanticEqual, true);
});

test('omitted engine is an explicit InnoDB assumption diagnostic', async () => {
  const result = await reverseMysqlSql('CREATE TABLE t(a int);', { targetVersion: '8.0' });
  assert.equal(result.warnings.filter(warning => warning.code === 'MYSQL_DEFAULT_ENGINE_ASSUMED').length, 1);
  const explicit = await reverseMysqlSql('CREATE TABLE t(a int) ENGINE=InnoDB;', { targetVersion: '8.0' });
  assert.ok(!explicit.warnings.some(warning => warning.code === 'MYSQL_DEFAULT_ENGINE_ASSUMED'));
});

test('binary literal hex and UTF-8 blob strings preserve bytes', async () => {
  const result = await reverseMysqlSql("CREATE TABLE t(id int primary key,a BLOB,b VARBINARY(16),c BINARY(2)); INSERT INTO t VALUES(1,X'00ff',0x6162,'ab');", { targetVersion: '8.0' });
  assert.match(result.php, /\\\\x00ff/);
  assert.match(result.php, /\\\\x6162/);
  assert.equal(result.verification.semanticEqual, true);
});

test('MySQL bit, enum, text and blob families retain their types', async () => {
  const result = await reverseMysqlSql("CREATE TABLE t(id int primary key, b BIT(8) DEFAULT b'00101',e ENUM('yes','no') NOT NULL DEFAULT 'yes',a TINYTEXT,c MEDIUMTEXT,d LONGTEXT,f TINYBLOB,g MEDIUMBLOB,h LONGBLOB,y YEAR); INSERT INTO t(id,b,e,y) VALUES(1,b'00101','no',2026);", { targetVersion: '8.0' });
  assert.match(result.php, /bit\('b', 8\)/);
  assert.match(result.php, /enum\('e', \['yes', 'no'\]\)/);
  assert.match(result.php, /tinyBlob/);
  assert.equal(result.verification.semanticEqual, true);
});

test('foreign keys, index order and comments retain semantics', async () => {
  const sql = "CREATE TABLE p(id int NOT NULL PRIMARY KEY); CREATE TABLE c(id int NOT NULL PRIMARY KEY,pid int NULL,CONSTRAINT fk_cp FOREIGN KEY(pid) REFERENCES p(id) ON DELETE SET NULL ON UPDATE CASCADE); CREATE INDEX c_pid ON c(pid DESC) COMMENT '倒序'; INSERT INTO p VALUES(1); INSERT INTO c VALUES(2,1);";
  const result = await reverseMysqlSql(sql, { targetVersion: '8.4' });
  assert.equal(result.summary.foreignKeys, 1);
  assert.match(result.php, /'pid' => 'desc'/);
  assert.match(result.php, /onDelete\('SET NULL'\)->onUpdate\('CASCADE'\)/);
  assert.match(result.php, /indexComment\('c_pid', '倒序'\)/);
});

test('FOREIGN_KEY_CHECKS requires one matched 0 to 1 interval before relaxing dump ordering', async () => {
  const valid = `SET FOREIGN_KEY_CHECKS = 0;
CREATE TABLE child (id int NOT NULL, parent_id int NOT NULL, PRIMARY KEY (id), CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id));
CREATE TABLE parent (id int NOT NULL, PRIMARY KEY (id));
SET FOREIGN_KEY_CHECKS = 1;`;
  assert.equal((await reverseMysqlSql(valid, { targetVersion: '8.4' })).verification.semanticEqual, true);

  const invalid = [
    'SET FOREIGN_KEY_CHECKS = 1; CREATE TABLE item (id int PRIMARY KEY);',
    'SET FOREIGN_KEY_CHECKS = 0; SET FOREIGN_KEY_CHECKS = 0; CREATE TABLE item (id int PRIMARY KEY); SET FOREIGN_KEY_CHECKS = 1;',
    'SET FOREIGN_KEY_CHECKS = 0; CREATE TABLE item (id int PRIMARY KEY); SET FOREIGN_KEY_CHECKS = 1; SET FOREIGN_KEY_CHECKS = 1;',
    'SET FOREIGN_KEY_CHECKS = 0; CREATE TABLE item (id int PRIMARY KEY);',
  ];
  for (const sql of invalid) {
    await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '8.4' }), error => error.code === 'UNSUPPORTED_LIFECYCLE' && Number.isInteger(error.line));
  }
  for (const sql of [
    'SET FOREIGN_KEY_CHECKS = TRUE; CREATE TABLE item (id int PRIMARY KEY);',
    'SET FOREIGN_KEY_CHECKS = 01; CREATE TABLE item (id int PRIMARY KEY);',
  ]) {
    await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '8.4' }), error => error.code === 'UNSUPPORTED_SQL_OPTION');
  }
});

test('FOREIGN_KEY_CHECKS dump drops are stably reordered child first for PostgreSQL', async () => {
  const sql = `SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS parent;
DROP TABLE IF EXISTS child;
CREATE TABLE child (id int NOT NULL, parent_id int NOT NULL, PRIMARY KEY (id), CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id));
CREATE TABLE parent (id int NOT NULL, PRIMARY KEY (id));
SET FOREIGN_KEY_CHECKS = 1;`;
  const result = await reverseMysqlSql(sql, { targetVersion: '8.4' });
  assert.deepEqual(result.verification.orderNormalization.drops, ['child', 'parent']);
  assert.ok(result.warnings.some(warning => warning.code === 'MYSQL_DROP_REORDERED_FOR_DEPENDENCIES'));
  assert.ok(result.php.indexOf("Schema::dropIfExists('child')") < result.php.indexOf("Schema::dropIfExists('parent')"));
});

test('DROP tables outside the declared batch are rejected because dependencies cannot be verified', async () => {
  const sql = `SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS external_table;
CREATE TABLE known (id int NOT NULL PRIMARY KEY);
SET FOREIGN_KEY_CHECKS = 1;`;
  await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '8.0' }), error => error.code === 'UNRESOLVED_DROP_DEPENDENCY');
});

test('dropping a known parent while a declared child remains is rejected', async () => {
  const sql = `SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS parent;
CREATE TABLE child (id int NOT NULL, parent_id int NOT NULL, PRIMARY KEY (id), CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id));
CREATE TABLE parent (id int NOT NULL PRIMARY KEY);
SET FOREIGN_KEY_CHECKS = 1;`;
  await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '8.0' }), error => error.code === 'UNRESOLVED_DROP_DEPENDENCY');
});

test('automatic start accounts for explicit seed ids and reports omitted large counters precisely', async () => {
  const result = await reverseMysqlSql('CREATE TABLE t(id bigint unsigned NOT NULL AUTO_INCREMENT,PRIMARY KEY(id)) AUTO_INCREMENT=2; INSERT INTO t VALUES(5);', { targetVersion: '8.0' });
  assert.match(result.php, /\$table->id\(\)->unsigned\(\)/);
  assert.doesNotMatch(result.php, /startingValue/);
  assert.equal(result.verification.semanticEqual, true);
  const large = await reverseMysqlSql('CREATE TABLE t(id bigint unsigned NOT NULL AUTO_INCREMENT,PRIMARY KEY(id)) AUTO_INCREMENT=9007199254740993;', { targetVersion: '8.0' });
  assert.doesNotMatch(large.php, /startingValue/);
  assert.equal(large.verification.semanticEqual, null);
  assert.deepEqual(large.verification.normalizations, [{ table: 't', column: 'id', originalStart: '9007199254740993', generatedStart: '1' }]);
});

test('version-specific features are rejected for 5.7 and retained in 8.x', async () => {
  for (const sql of ['CREATE TABLE t(a int,KEY a_desc(a DESC));', 'CREATE TABLE t(a varchar(10)) COLLATE=utf8mb4_0900_ai_ci;']) {
    await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '5.7' }), error => error.code === 'UNSUPPORTED_VERSION_FEATURE');
    assert.equal((await reverseMysqlSql(sql, { targetVersion: '8.0' })).verification.semanticEqual, true);
  }
});

test('unknown options, expressions and session commands fail closed', async () => {
  for (const sql of [
    "SET sql_mode=''; CREATE TABLE t(a int);",
    '/*!40101 SET NAMES utf8mb4 */; CREATE TABLE t(a int);',
    'CREATE TABLE t(a int CHECK(a>0));',
    'CREATE TABLE t(a int) ENGINE=MyISAM;',
    "CREATE TABLE t(a JSON DEFAULT '{}');",
    'CREATE TABLE t(a int GENERATED ALWAYS AS (1));',
    'CREATE TABLE t(a int); INSERT INTO t VALUES(1) ON DUPLICATE KEY UPDATE a=2;',
    'CREATE TABLE t(a int); UPDATE t SET a=1;',
    'CREATE TABLE t(a varchar(255), KEY a_prefix(a(10)));',
    'CREATE TABLE t(a int ZEROFILL);',
    'CREATE TABLE IF NOT EXISTS t(a int);',
    'CREATE TABLE t(a int); INSERT INTO t VALUES(SECRET_VALUE(123));',
  ]) await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '8.0' }), error => Boolean(error.code) && !error.message.includes('SECRET_VALUE'));
});

test('ambiguous auto ids and destructive reordering cannot be silently normalized', async () => {
  for (const sql of [
    'CREATE TABLE t(id int AUTO_INCREMENT PRIMARY KEY); INSERT INTO t VALUES(0);',
    'CREATE TABLE t(id int AUTO_INCREMENT PRIMARY KEY); INSERT INTO t VALUES(NULL);',
    'CREATE TABLE t(id int AUTO_INCREMENT PRIMARY KEY,s int); INSERT INTO t(s) VALUES(1);',
    'CREATE TABLE t(a int); DROP TABLE q; CREATE TABLE q(a int);',
    'CREATE TABLE t(a int); INSERT INTO t VALUES(1); CREATE TABLE q(a int);',
    'CREATE TABLE t(a int); CREATE TABLE q(a int); INSERT INTO t VALUES(1); INSERT INTO q VALUES(2); INSERT INTO t VALUES(3);',
  ]) await assert.rejects(() => reverseMysqlSql(sql, { targetVersion: '8.0' }), error => Boolean(error.code));
});

test('malformed input diagnostics never contain source string contents', async () => {
  await assert.rejects(() => reverseMysqlSql("CREATE TABLE t(a varchar(20)); INSERT INTO t VALUES('PRIVATE_VALUE'", { targetVersion: '8.0' }), error => !error.message.includes('PRIVATE_VALUE') && Boolean(error.code));
});

test('SQL_MODE wrapper is accepted only as a complete exact pair', async () => {
  const result = await reverseMysqlSql('CREATE TABLE t(id int primary key);', { targetVersion: '8.0' });
  const sql = convertPhp(result.php, { dialect: 'mysql', targetVersion: '8.0' }).sql;
  assert.equal((await reverseMysqlSql(sql, { targetVersion: '8.0' })).verification.semanticEqual, true);
  await assert.rejects(() => reverseMysqlSql(sql.replace('NO_AUTO_VALUE_ON_ZERO', 'ANSI_QUOTES'), { targetVersion: '8.0' }), error => Boolean(error.code));
  await assert.rejects(() => reverseMysqlSql(sql.replace('SET SESSION sql_mode = @sqlstudio_saved_sql_mode;', ''), { targetVersion: '8.0' }), error => Boolean(error.code));
});

test('known NO_AUTO_VALUE_ON_ZERO contract preserves explicit auto zero', async () => {
  const initial = await reverseMysqlSql('CREATE TABLE t(id int AUTO_INCREMENT PRIMARY KEY); INSERT INTO t VALUES(1);', { targetVersion: '8.0' });
  const php = initial.php.replace("'id' => 1", "'id' => 0");
  const sql = convertPhp(php, { dialect: 'mysql', targetVersion: '8.0' }).sql;
  const result = await reverseMysqlSql(sql, { targetVersion: '8.0' });
  assert.match(result.php, /'id' => 0/);
  assert.equal(result.verification.semanticEqual, true);
});

test('multi-table drop is rejected because single-table DSL changes statement atomicity', async () => {
  await assert.rejects(() => reverseMysqlSql('DROP TABLE a,b; CREATE TABLE t(id int);', { targetVersion: '8.0' }), error => error.code === 'UNSUPPORTED_LIFECYCLE');
});

test('approximate exponent literals are never silently rewritten as exact decimal literals', async () => {
  const sql = 'CREATE TABLE t(v DOUBLE NOT NULL) ENGINE=InnoDB; INSERT INTO t(v) VALUES(9007199254740993e0);';
  const result = await reverseMysqlSql(sql, { targetVersion: '8.4' });
  assert.match(result.php, /9007199254740993e0/);
  const generated = convertPhp(result.php, { dialect: 'mysql', targetVersion: '8.4' }).sql;
  assert.match(generated, /VALUES \(9007199254740993e0\)/);
  assert.notDeepEqual(canonicalMysqlModel(parseMysqlModel(sql, '8.4').model), canonicalMysqlModel(parseMysqlModel(sql.replace('9007199254740993e0', '9007199254740993'), '8.4').model));
  await assert.rejects(() => reverseMysqlSql(sql.replace('DOUBLE', 'BIGINT'), { targetVersion: '8.4' }), error => error.code === 'REVERSE_FORWARD_VALIDATION_FAILED');
});

test('literal CRLF bytes survive both raw and fixed-wrapper inputs', async () => {
  const sql = "CREATE TABLE t(v VARCHAR(20) NOT NULL) ENGINE=InnoDB; INSERT INTO t(v) VALUES ('first\r\nsecond');";
  const raw = await reverseMysqlSql(sql, { targetVersion: '8.0' });
  const wrapped = convertPhp(raw.php, { dialect: 'mysql', targetVersion: '8.0' }).sql;
  assert.match(wrapped, /first\r\nsecond/);
  const result = await reverseMysqlSql(wrapped, { targetVersion: '8.0' });
  assert.match(result.php, /first\r\nsecond/);
  assert.deepEqual(canonicalMysqlModel(parseMysqlModel(wrapped, '8.0').model), canonicalMysqlModel(parseMysqlModel(sql, '8.0').model));
});

test('MySQL 5.7 timestamp definitions cannot depend on implicit server rules', async () => {
  for (const column of ['TIMESTAMP', 'TIMESTAMP NOT NULL', 'TIMESTAMP DEFAULT CURRENT_TIMESTAMP', 'TIMESTAMP NOT NULL ON UPDATE CURRENT_TIMESTAMP']) {
    await assert.rejects(() => reverseMysqlSql(`CREATE TABLE t(id INT PRIMARY KEY, modified ${column});`, { targetVersion: '5.7' }), error => error.code === 'MYSQL_IMPLICIT_TIMESTAMP');
  }
  for (const column of ['TIMESTAMP NULL', 'TIMESTAMP NULL DEFAULT NULL', 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP', 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP']) {
    assert.equal((await reverseMysqlSql(`CREATE TABLE t(id INT PRIMARY KEY, modified ${column});`, { targetVersion: '5.7' })).verification.semanticEqual, true);
  }
});

test('UTF-8 source connection contract remains explicit in regenerated SQL', async () => {
  const result = await reverseMysqlSql("SET NAMES utf8mb4; CREATE TABLE t(s VARCHAR(50)) CHARACTER SET utf8mb4; INSERT INTO t(s) VALUES('中文🙂');", { targetVersion: '8.0' });
  const generated = convertPhp(result.php, { dialect: 'mysql', targetVersion: '8.0' }).sql;
  assert.match(generated, /SET NAMES utf8mb4;/);
  assert.match(generated, /中文🙂/);
});

test('equivalent table option ordering does not create a false semantic mismatch', async () => {
  const result = await reverseMysqlSql('CREATE TABLE t(a int) ROW_FORMAT=DYNAMIC COLLATE=utf8mb4_bin DEFAULT CHARSET=utf8mb4 ENGINE=InnoDB;', { targetVersion: '8.0' });
  assert.equal(result.verification.semanticEqual, true);
});
