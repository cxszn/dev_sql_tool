import test from 'node:test';
import assert from 'node:assert/strict';
import { convertPhp } from '../src/core/converter.js';

const migration = (up, data, members = '') => `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    ${members}
    public function up(): void { ${up} }
    public function data(): array { return ${data}; }
};`;
const declaration = (table = 'demo', extra = '') => `Schema::seed('${table}', static function (Blueprint $table) {
    $table->bigIncrements('id')->startingValue(1)->comment('编号');
    $table->string('name', 40)->comment('名称');
    $table->bigInteger('parent_id')->nullable();
    $table->comment('参考结构');
    $table->uniqueIndex(['name'], 'shared_name_index');
    $table->indexComment('shared_name_index', '唯一名称');
    ${extra}
});`;
const targets = [{ dialect: 'postgresql', targetVersion: 16 }, { dialect: 'postgresql', targetVersion: 18 }, ...['5.7', '8.0', '8.4'].map(targetVersion => ({ dialect: 'mysql', targetVersion }))];

for (const target of targets) {
  test(`reference seeds emit only data and preserve exact IDs for ${target.dialect} ${target.targetVersion}`, () => {
    const out = convertPhp(migration(declaration(), "['demo' => [['id' => 9007199254740993, 'name' => '记录', 'parent_id' => null]] ]"), target);
    assert.match(out.sql, /INSERT INTO/);
    assert.match(out.sql, /9007199254740993/);
    assert.doesNotMatch(out.sql, /CREATE |ALTER |DROP |COMMENT ON|setval|AUTO_INCREMENT=/);
    assert.deepEqual(out.summary, { seedRows: 1, destructive: false, creates: 0, referenceTables: 1 });
    assert.ok(out.warnings.some(warning => warning.code === 'SEED_EXISTING_TABLE_UNVERIFIED'));
  });

  test(`reference metadata stays isolated from SQL object scopes for ${target.dialect} ${target.targetVersion}`, () => {
    const out = convertPhp(migration(declaration('first_table') + declaration('second_table'), "['first_table' => [['id' => 1, 'name' => 'a']], 'second_table' => [['id' => 2, 'name' => 'b']]]"), target);
    assert.equal(out.summary.referenceTables, 2);
    assert.equal(out.summary.seedRows, 2);
    assert.doesNotMatch(out.sql, /CREATE |ALTER |DROP /);
  });

  test(`reference seeds validate data without assuming an empty table for ${target.dialect} ${target.targetVersion}`, () => {
    const source = declaration('demo', "$table->foreign('parent_id', 'self_parent')->references('id')->on('demo');");
    const out = convertPhp(migration(source, "['demo' => [['id' => 20, 'name' => 'child', 'parent_id' => 10]]]"), target);
    assert.equal(out.summary.seedRows, 1, 'existing self-parent must not be treated as missing');
    for (const [data, code] of [
      ["['demo' => [['name' => 'missing id']]]", 'SEED_REFERENCE_AUTO_ID_REQUIRED'],
      ["['demo' => [['id' => 1]]]", 'SEED_REQUIRED_COLUMN'],
      ["['demo' => [['id' => 1, 'name' => 'a', 'unknown' => 2]]]", 'SEED_UNKNOWN_COLUMN'],
      ["['demo' => [['id' => 1, 'name' => 'a'], ['id' => 1, 'name' => 'b']]]", 'SEED_DUPLICATE_KEY'],
      ["['demo' => [['id' => 9223372036854775808, 'name' => 'a']]]", 'SEED_OUT_OF_RANGE'],
    ]) assert.throws(() => convertPhp(migration(declaration(), data), target), { code });
  });
}

test('reference declarations reject mixed lifecycle, unkeyed data and destructive callbacks', () => {
  const data = "['demo' => [['id' => 1, 'name' => 'a']]]";
  const create = "Schema::create('demo', static function (Blueprint $table) { $table->bigInteger('id'); $table->string('name'); });";
  for (const source of [create + declaration(), declaration() + create, declaration() + declaration()]) {
    assert.throws(() => convertPhp(migration(source, data), targets[0]), { code: 'DUPLICATE_SEED_REFERENCE' });
  }
  assert.throws(() => convertPhp(migration(declaration(), data, 'public bool $exists_drop = true;'), targets[0]), { code: 'AMBIGUOUS_EXISTS_DROP' });
  assert.throws(() => convertPhp(migration(declaration(), "[['id' => 1, 'name' => 'a']]"), targets[0]), { code: 'AMBIGUOUS_SEED_TARGET' });
  for (const command of ["$table->dropColumn('name');", "$table->renameColumn('name', 'title');", "$table->dropIndex('shared_name_index');"]) {
    assert.throws(() => convertPhp(migration(declaration('demo', command), data), targets[0]), { code: 'INVALID_OPERATION' });
  }
});

test('MySQL reference auto columns retain signed and unsigned ranges', () => {
  const source = declaration().replace("bigIncrements('id')", "bigInteger('id')->unsigned()->autoIncrement()");
  const out = convertPhp(migration(source, "['demo' => [['id' => 18446744073709551615, 'name' => 'maximum']]]"), targets.at(-1));
  assert.match(out.sql, /18446744073709551615/);
  assert.doesNotMatch(out.sql, /AUTO_INCREMENT=/);
});

test('reference metadata does not consume object names in unrelated CREATE output', () => {
  const create = "Schema::create('new_table', static function (Blueprint $table) { $table->integer('id'); $table->index('id', 'shared_name_index'); });";
  for (const up of [declaration() + create, create + declaration()]) {
    const out = convertPhp(migration(up, "['demo' => [['id' => 1, 'name' => 'a']]]"), targets[0]);
    assert.equal((out.sql.match(/CREATE TABLE/g) ?? []).length, 1);
    assert.match(out.sql, /CREATE TABLE "public"\."new_table"/);
    assert.doesNotMatch(out.sql, /CREATE TABLE "public"\."demo"|CREATE SEQUENCE|COMMENT ON/);
    assert.equal(out.summary.creates, 1);
    assert.equal(out.summary.referenceTables, 1);
  }
});

test('reference seed accepts an explicit maximum id without changing or exhausting a sequence', () => {
  const source = migration(declaration(), "['demo' => [['id' => 9223372036854775807, 'name' => 'maximum']]]");
  const out = convertPhp(source, targets[0]);
  assert.match(out.sql, /9223372036854775807/);
  assert.doesNotMatch(out.sql, /SEQUENCE|setval/);
});

test('reference seed does not reject existing self references that require database comparison', () => {
  const up = "Schema::seed('dated', static function (Blueprint $table) { $table->date('day')->primary(); $table->date('parent_day')->nullable(); $table->foreign('parent_day')->references('day')->on('dated'); });";
  const out = convertPhp(migration(up, "['dated' => [['day' => '2026-09-24', 'parent_day' => '2026-09-01']]]"), targets[0]);
  assert.equal(out.summary.seedRows, 1);
  assert.ok(out.warnings.some(warning => warning.code === 'SEED_EXISTING_TABLE_UNVERIFIED'));
});
