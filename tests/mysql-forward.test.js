import test from 'node:test';
import assert from 'node:assert/strict';
import { convertPhp } from '../src/core/converter.js';

const php = (up, data = '') => `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
 public function up(): void { ${up} }
 ${data ? `public function data(): array { return ${data}; }` : ''}
};`;
const create = (body, data = '') => php(`Schema::create('demo', static function (Blueprint $table) { ${body} });`, data);
const convert = (source, targetVersion = '8.4') => convertPhp(source, { dialect: 'mysql', targetVersion });
const rejected = (source, code, version) => assert.throws(() => convert(source, version), error => error.code === code);

test('MySQL versions are explicit and PostgreSQL remains the default dialect', () => {
  for (const version of ['5.7', '8.0', '8.4']) assert.match(convert(create('$table->id();'), version).sql, new RegExp(`MySQL ${version}`));
  for (const version of [undefined, 8, '9.0', 16]) assert.throws(() => convertPhp(create('$table->id();'), { dialect: 'mysql', targetVersion: version }), error => error.code === 'UNSUPPORTED_VERSION');
  assert.match(convertPhp(create('$table->id();'), { targetVersion: 16 }).sql, /CREATE SEQUENCE/);
});

test('MySQL emits native auto increment and full unsigned bigint without PostgreSQL syntax', () => {
  const result = convert(create("$table->bigIncrements('id')->unsigned()->startingValue('18446744073709551614'); $table->unsignedBigInteger('limit')->default('18446744073709551615');"));
  assert.match(result.sql, /`id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT/);
  assert.match(result.sql, /AUTO_INCREMENT=18446744073709551614/);
  assert.match(result.sql, /`limit` BIGINT UNSIGNED NOT NULL DEFAULT 18446744073709551615/);
  assert.doesNotMatch(result.sql, /public|SEQUENCE|OWNED BY|nextval|BEGIN;|COMMIT;|CHECK/);
  assert.deepEqual(result.tables, ['demo']);
  assert.ok(!result.warnings.some(warning => warning.code.startsWith('UNSIGNED_')));
});

test('MySQL preserves native tiny/medium integers and ordinary signed auto increments', () => {
  const result = convert(create("$table->tinyIncrements('id'); $table->mediumInteger('n')->default(-8388608); $table->unsignedMediumInteger('u')->default(16777215);"));
  assert.match(result.sql, /`id` TINYINT NOT NULL AUTO_INCREMENT/);
  assert.match(result.sql, /`n` MEDIUMINT NOT NULL DEFAULT -8388608/);
  assert.match(result.sql, /`u` MEDIUMINT UNSIGNED NOT NULL DEFAULT 16777215/);
  rejected(create("$table->tinyInteger('n')->default(128);"), 'DEFAULT_OUT_OF_RANGE');
});

test('MySQL seeded auto increment uses max plus one and keeps explicit zero and row order', () => {
  const result = convert(create("$table->id(); $table->string('name');", "[['id'=>0,'name'=>'zero'],['id'=>8,'name'=>'eight'],['name'=>'auto']]"));
  assert.match(result.sql, /AUTO_INCREMENT=9/);
  assert.match(result.sql, /NO_AUTO_VALUE_ON_ZERO/);
  assert.match(result.sql, /VALUES \(0, 'zero'\);[\s\S]*VALUES \(8, 'eight'\);[\s\S]*VALUES \('auto'\);/);
  assert.equal(result.summary.seedRows, 3);
  rejected(create("$table->id()->startingValue(2);", "[['id'=>3]]"), 'SEED_SEQUENCE_COLLISION');
});

test('MySQL enforces one auto field and available native integer range', () => {
  rejected(create("$table->id(); $table->integer('second')->autoIncrement();"), 'MYSQL_MULTIPLE_AUTO_INCREMENT');
  rejected(create("$table->tinyIncrements('id');", "[['id'=>127]]"), 'SEED_SEQUENCE_EXHAUSTED');
  rejected(create("$table->integer('n')->startingValue(3);"), 'INVALID_STARTING_VALUE');
});

test('MySQL retains text widths, datetime precision, enum and inline comments', () => {
  const result = convert(create("$table->comment('表注释'); $table->tinyText('tiny')->nullable(); $table->mediumText('medium'); $table->longText('long'); $table->dateTime('created_at', 6)->useCurrent()->comment('创建'); $table->enum('state', ['new','done'])->default('new');"));
  for (const type of ['TINYTEXT', 'MEDIUMTEXT', 'LONGTEXT', 'DATETIME(6)', "ENUM('new', 'done')"]) assert.ok(result.sql.includes(type));
  assert.match(result.sql, /DEFAULT CURRENT_TIMESTAMP\(6\) COMMENT '创建'/);
  assert.match(result.sql, /COMMENT='表注释'/);
  assert.doesNotMatch(result.sql, /COMMENT ON/);
});

test('MySQL charset, collation, engine, row format and current on update are retained', () => {
  const result = convert(create("$table->engine('InnoDB'); $table->charset('utf8mb4'); $table->collation('utf8mb4_bin'); $table->rowFormat('DYNAMIC'); $table->string('name')->charset('utf8mb4')->collation('utf8mb4_bin'); $table->timestamp('updated',3)->useCurrent()->useCurrentOnUpdate();"));
  assert.match(result.sql, /CHARACTER SET `utf8mb4` COLLATE `utf8mb4_bin`/);
  assert.match(result.sql, /DEFAULT CURRENT_TIMESTAMP\(3\) ON UPDATE CURRENT_TIMESTAMP\(3\)/);
  assert.match(result.sql, /ENGINE=InnoDB DEFAULT CHARACTER SET=`utf8mb4` COLLATE=`utf8mb4_bin` ROW_FORMAT=DYNAMIC/);
  rejected(create("$table->engine('MyISAM'); $table->id();"), 'UNSUPPORTED_MYSQL_ENGINE');
  rejected(create("$table->string('name')->useCurrentOnUpdate();"), 'INVALID_MODIFIER');
});

test('MySQL safe literal wrapper preserves backslashes and quotes in defaults and comments', () => {
  const result = convert(create("$table->string('path')->default('C:\\\\new\\\\file')->comment('O\\'Reilly');"));
  assert.match(result.sql, /NO_BACKSLASH_ESCAPES/);
  assert.match(result.sql, /DEFAULT 'C:\\new\\file'/);
  assert.match(result.sql, /COMMENT 'O''Reilly'/);
  assert.match(result.sql, /SET SESSION sql_mode = @sqlstudio_saved_sql_mode;\n$/);
});

test('MySQL bit and binary types preserve exact values and length checks', () => {
  const result = convert(create("$table->bit('flags',64)->default('18446744073709551615'); $table->binary('fixed',2); $table->varBinary('variable',8); $table->blob('payload'); $table->binary('other',null)->nullable();", "[['flags'=>18446744073709551615,'fixed'=>'\\xABCD','variable'=>'\\x00ff','payload'=>'\\x']]"));
  assert.match(result.sql, /BIT\(64\) NOT NULL DEFAULT 18446744073709551615/);
  assert.match(result.sql, /BINARY\(2\)/); assert.match(result.sql, /VARBINARY\(8\)/);
  assert.match(result.sql, /X'ABCD', X'00ff', X''/);
  rejected(create("$table->bit('b',3)->default(8);"), 'DEFAULT_OUT_OF_RANGE');
  rejected(create("$table->varBinary('b',1);", "[['b'=>'\\xAABB']]"), 'SEED_INVALID_VALUE');
});

test('MySQL rejects unsupported cross-dialect and version-specific semantics', () => {
  rejected(create("$table->id()->sequenceType('int8');"), 'UNSUPPORTED_MYSQL_FEATURE');
  rejected(php("Schema::dropSequenceIfExists('demo_seq');"), 'UNSUPPORTED_MYSQL_FEATURE');
  rejected(create("$table->timestampTz('at');"), 'UNSUPPORTED_MYSQL_FEATURE');
  rejected(create("$table->integer('x'); $table->uniqueIndex(['x'],'partial',['x'=>1]);"), 'UNSUPPORTED_MYSQL_FEATURE');
  rejected(create("$table->integer('x'); $table->index(['x'=>'desc'],'idx');"), 'UNSUPPORTED_MYSQL_VERSION', '5.7');
  rejected(create("$table->integer('x'); $table->primary('x','custom_name');"), 'MYSQL_PRIMARY_NAME');
  assert.match(convert(create("$table->integer('x'); $table->primary('x','PRIMARY');")).sql, /PRIMARY KEY \(`x`\)/);
});

test('MySQL decimals and text/json defaults reject unsupported ranges without silent widening', () => {
  rejected(create("$table->decimal('n',66,2);"), 'INVALID_ARGUMENTS');
  rejected(create("$table->decimal('n',65,31);"), 'INVALID_ARGUMENTS');
  for (const type of ['text', 'json', 'blob']) rejected(create(`$table->${type}('value')->default('x');`), 'UNSUPPORTED_MYSQL_DEFAULT');
  assert.match(convert(create("$table->json('value')->nullable()->default(null);")).sql, /JSON NULL DEFAULT NULL/);
  rejected(create("$table->string('name')->default(null);"), 'INVALID_DEFAULT');
  assert.ok(convert(create("$table->jsonb('value');")).warnings.some(warning => warning.code === 'MYSQL_JSONB_AS_JSON'));
});

test('MySQL indexes are table scoped and preserve inline index comments', () => {
  const source = php("Schema::create('one',function(Blueprint $table){$table->integer('x');$table->index('x','shared');$table->indexComment('shared','索引');}); Schema::create('two',function(Blueprint $table){$table->integer('x');$table->index('x','shared');});");
  assert.match(convert(source).sql, /KEY `shared` \(`x`\) COMMENT '索引'/);
  rejected(create("$table->integer('x');$table->index('x','same');$table->index('x','same');"), 'DUPLICATE_OBJECT');
});

test('MySQL foreign actions and seed requirements remain validated', () => {
  rejected(create("$table->integer('parent');$table->foreign('parent')->references('id')->on('parents')->onDelete('SET DEFAULT');"), 'UNSUPPORTED_MYSQL_FEATURE');
  rejected(create("$table->integer('parent');$table->foreign('parent')->references('id')->on('parents')->nullOnDelete();"), 'INVALID_FOREIGN');
  assert.match(convert(create("$table->integer('parent')->nullable();$table->foreign('parent')->references('id')->on('parents')->nullOnDelete();")).sql, /REFERENCES `parents` \(`id`\) ON DELETE SET NULL/);
});

test('MySQL 5.7 unknown column rename fails closed and declared columns use CHANGE COLUMN', () => {
  rejected(php("Schema::table('demo',function(Blueprint $table){$table->renameColumn('old','new');});"), 'UNSUPPORTED_MYSQL_VERSION', '5.7');
  const source = php("Schema::create('demo',function(Blueprint $table){$table->string('old',40)->comment('保留');});Schema::table('demo',function(Blueprint $table){$table->renameColumn('old','new');});");
  assert.match(convert(source,'5.7').sql, /CHANGE COLUMN `old` `new` VARCHAR\(40\) NOT NULL COMMENT '保留'/);
  assert.match(convert(source,'8.0').sql, /RENAME COLUMN `old` TO `new`/);
});

test('MySQL-only declarations fail explicitly when PostgreSQL is selected', () => {
  for (const body of ["$table->engine('InnoDB');$table->id();", "$table->string('x')->charset('utf8mb4');", "$table->timestamp('x')->useCurrentOnUpdate();", "$table->bit('x');"]) assert.throws(() => convertPhp(create(body), { targetVersion: 16 }));
});

test('MySQL empty seed row has dialect-correct default insert syntax', () => {
  assert.match(convert(create('$table->id();', '[[]]')).sql, /INSERT INTO `demo` \(\) VALUES \(\);/);
});

test('MySQL charset compatibility and version boundaries reject misleading declarations', () => {
  rejected(create("$table->charset('latin1');$table->collation('utf8mb4_bin');$table->id();"), 'MYSQL_COLLATION_CHARSET_MISMATCH');
  rejected(create("$table->collation('utf8mb4_0900_ai_ci');$table->id();"), 'UNSUPPORTED_MYSQL_VERSION', '5.7');
  rejected(create("$table->charset('unknown');$table->id();"), 'UNSUPPORTED_MYSQL_CHARSET');
  assert.match(convert(create("$table->charset('utf8');$table->collation('utf8mb3_general_ci');$table->id();")).sql, /utf8mb3_general_ci/);
});

test('MySQL addColumn length options use actual MySQL binary and bit types', () => {
  const result = convert(create("$table->addColumn('bit','b',['length'=>4])->default(15);$table->addColumn('varBinary','v',['length'=>9]);$table->addColumn('binary','blob',['length'=>null])->nullable();"));
  assert.match(result.sql, /BIT\(4\)/); assert.match(result.sql, /VARBINARY\(9\)/); assert.match(result.sql, /`blob` BLOB NULL/);
});

test('MySQL byte-size checks reject multibyte tinytext overflow and oversized blob seeds', () => {
  rejected(create("$table->tinyText('v');", `[['v'=>'${'中'.repeat(86)}']]`), 'SEED_INVALID_VALUE');
  rejected(create("$table->tinyBlob('v');", `[['v'=>'\\x${'aa'.repeat(256)}']]`), 'SEED_INVALID_VALUE');
});

test('MySQL index lifecycle permits drop/recreate and remains table scoped after rename', () => {
  const result = convert(php("Schema::create('one',function(Blueprint $table){$table->integer('x');$table->index('x','shared');});Schema::rename('one','two');Schema::table('two',function(Blueprint $table){$table->dropIndex('shared');$table->index('x','shared');});"));
  assert.match(result.sql, /ALTER TABLE `one` RENAME TO `two`;/);
  assert.match(result.sql, /DROP INDEX `shared`;[\s\S]*ADD KEY `shared`/);
});

test('MySQL timestamp bounds and unrepresentable inet prefixes fail instead of truncating', () => {
  rejected(create("$table->timestamp('at');", "[['at'=>'2040-01-01 00:00:00']]"), 'SEED_INVALID_VALUE');
  rejected(create("$table->ipAddress('address');", "[['address'=>'192.168.0.1/24']]"), 'SEED_INVALID_VALUE');
  assert.match(convert(create("$table->dateTime('at');", "[['at'=>'2040-01-01 00:00:00']]")).sql, /2040-01-01/);
});

test('MySQL rejects known integer foreign key signedness mismatches and duplicate foreign symbols', () => {
  rejected(create("$table->id();$table->foreignId('parent')->nullable()->constrained('demo');"), 'MYSQL_FOREIGN_TYPE_MISMATCH');
  const source = php("Schema::create('one',function(Blueprint $table){$table->integer('x');$table->foreign('x','same_fk')->references('id')->on('external');});Schema::create('two',function(Blueprint $table){$table->integer('x');$table->foreign('x','same_fk')->references('id')->on('external');});");
  rejected(source, 'DUPLICATE_OBJECT');
});

test('MySQL TIME duration values retain native range rather than PostgreSQL clock range', () => {
  const result = convert(create("$table->time('duration',3);", "[['duration'=>'-72:12:34.125']]"));
  assert.match(result.sql, /'-72:12:34.125'/);
  rejected(create("$table->time('duration',3);", "[['duration'=>'839:00:00']]"), 'SEED_INVALID_VALUE');
  rejected(create("$table->time('duration',0);", "[['duration'=>'10:00:00.1']]"), 'SEED_INVALID_VALUE');
});

test('MySQL ordinary text NUL fails explicitly and binary zero remains representable', () => {
  rejected(create("$table->string('s');", "[['s'=>'\0']]"), 'INVALID_LITERAL');
  assert.match(convert(create("$table->blob('s');", "[['s'=>'\\x00']]")).sql, /X'00'/);
});

test('MySQL text/blob/json indexes fail closed until prefix or expression syntax is modeled', () => {
  for (const type of ['text', 'blob', 'json']) rejected(create(`$table->${type}('v')->index();`), 'UNSUPPORTED_MYSQL_INDEX');
});

test('MySQL 5.7 TIMESTAMP requires explicit nullability or a usable default', () => {
  rejected(create("$table->timestamp('at');"), 'MYSQL_TIMESTAMP_DEFAULT_REQUIRED', '5.7');
  rejected(create("$table->timestamp('at')->useCurrentOnUpdate();"), 'MYSQL_TIMESTAMP_DEFAULT_REQUIRED', '5.7');
  assert.match(convert(create("$table->timestamp('at')->nullable();"), '5.7').sql, /TIMESTAMP\(0\) NULL DEFAULT NULL/);
  assert.match(convert(create("$table->timestamp('at')->useCurrent();"), '5.7').sql, /TIMESTAMP\(0\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(convert(create("$table->timestamp('at')->default('2026-01-01 00:00:00');"), '5.7').sql, /DEFAULT '2026-01-01 00:00:00'/);
});

test('MySQL UTF-8 output explicitly sets the connection character set inside the fixed wrapper', () => {
  const result = convert(create("$table->string('名称')->default('中文');"));
  assert.match(result.sql, /NO_AUTO_VALUE_ON_ZERO'\);\nSET NAMES utf8mb4;/);
  assert.match(result.sql, /`名称` VARCHAR\(255\) NOT NULL DEFAULT '中文'/);
});
