import test from 'node:test';
import assert from 'node:assert/strict';
import { convertPhp } from '../src/core/converter.js';

const php = (body, rows = "[['id' => 1, 'name' => 'one'], ['id' => 1, 'name' => 'duplicate']]") => `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    public function up(): void {
        Schema::create('demo', static function (Blueprint $table) {
            $table->id();
            $table->string('name');
            ${body}
        });
    }
    public function data(): array { return ${rows}; }
};`;

test('ignoreSeed maps duplicate seed rows to each target dialect conflict syntax', () => {
  const source = php('$table->ignoreSeed();');
  const mysql = convertPhp(source, { dialect: 'mysql', targetVersion: '8.4' });
  assert.match(mysql.sql, /INSERT IGNORE INTO `demo`/);
  assert.equal(mysql.sql.match(/INSERT IGNORE INTO `demo`/g)?.length, 2);
  assert.doesNotMatch(mysql.sql, /ON CONFLICT/);

  const postgres = convertPhp(source, { targetVersion: 16 });
  assert.match(postgres.sql, /INSERT INTO "public"\."demo" .*ON CONFLICT DO NOTHING;/);
  assert.equal(postgres.sql.match(/ON CONFLICT DO NOTHING/g)?.length, 2);
  assert.doesNotMatch(postgres.sql, /INSERT IGNORE/);
});

test('without ignoreSeed regular INSERT remains strict and table alterations cannot opt into it', () => {
  const ordinary = php('');
  assert.throws(() => convertPhp(ordinary, { dialect: 'mysql', targetVersion: '8.4' }), error => error.code === 'SEED_DUPLICATE_KEY');
  const invalid = `<?php
use SqlStudio\\Migrations\\Migration;
use SqlStudio\\Schema\\Blueprint;
use SqlStudio\\Schema\\Schema;
return new class extends Migration {
    public function up(): void { Schema::table('demo', static function (Blueprint $table) { $table->ignoreSeed(); }); }
};`;
  assert.throws(() => convertPhp(invalid, { targetVersion: 16 }), error => error.code === 'INVALID_OPERATION');
});

test('ignoreSeed accepts no chain or arguments and is available in the IDE capability contract', async () => {
  const { CAPABILITIES } = await import('../src/core/converter.js');
  assert.ok(CAPABILITIES.tableMethods.includes('ignoreSeed'));
  assert.throws(() => convertPhp(php('$table->ignoreSeed(true);'), { targetVersion: 16 }), error => error.code === 'INVALID_ARGUMENTS');
  assert.throws(() => convertPhp(php('$table->ignoreSeed()->comment(\'x\');'), { targetVersion: 16 }), error => error.code === 'UNSUPPORTED_MODIFIER');
});
