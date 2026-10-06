import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import PhpParser from 'php-parser';
import { CAPABILITIES, convertPhp } from '../src/core/converter.js';

const root = new URL('../php-sdk/', import.meta.url);
const parser = new PhpParser.Engine({ parser: { version: '8.0', extractDoc: true }, ast: { withPositions: true, withSource: true } });
const paths = ['Migrations/Migration', 'Schema/Schema', 'Schema/Blueprint', 'Schema/ColumnDefinition', 'Schema/ForeignIdColumnDefinition', 'Schema/ForeignKeyDefinition'];
const declarations = new Map();
for (const name of paths) {
  const source = await fs.readFile(new URL(`src/${name}.php`, root), 'utf8');
  const ast = parser.parseCode(source, `${name}.php`);
  const namespace = ast.children.find(node => node.kind === 'namespace');
  const definition = namespace.children.find(node => node.kind === 'class');
  declarations.set(name.split('/').at(-1), { source, ast, namespace, definition, methods: new Map(definition.body.filter(node => node.kind === 'method').map(node => [node.name.name, node])) });
}
const methodNames = name => [...declarations.get(name).methods.keys()].filter(name => !name.startsWith('__')).sort();
const normalize = names => [...new Set(names)].sort();
const method = (name, member) => declarations.get(name).methods.get(member);

test('SDK declares six PHP 8.0 types with PSR-4 and no framework or runtime dependencies', async () => {
  const composer = JSON.parse(await fs.readFile(new URL('composer.json', root), 'utf8'));
  assert.equal(composer.autoload['psr-4']['SqlStudio\\'], 'src/');
  assert.deepEqual(composer.require, { php: '>=8.0' });
  for (const [name, entry] of declarations) {
    assert.equal(`${entry.namespace.name}\\${name}`, `SqlStudio\\${paths.find(path => path.endsWith(`/${name}`)).replaceAll('/', '\\')}`);
    assert.doesNotMatch(entry.source, /Hyperf|Illuminate|__call(?:Static)?\s*\(/);
    assert.equal(entry.namespace.children.filter(node => node.kind !== 'class').length, 0, 'no executable top-level code or global helper');
    for (const member of entry.methods.values()) {
      if (member.isAbstract) continue;
      assert.equal(member.body.children.length, 1);
      assert.equal(member.body.children[0].kind, 'throw', `${name}::${member.name.name} must fail closed when executed`);
      assert.equal(member.body.children[0].what.what.name.replace(/^\\/, ''), 'LogicException');
    }
  }
});

test('SDK method inventory covers actual capabilities without magic fallbacks', () => {
  assert.deepEqual(methodNames('Schema'), normalize(CAPABILITIES.schemaMethods));
  assert.deepEqual(methodNames('Blueprint'), normalize([...CAPABILITIES.columnMethods, ...CAPABILITIES.macros, ...CAPABILITIES.tableMethods, ...CAPABILITIES.mysql.columnMethods, ...CAPABILITIES.mysql.tableMethods]));
  assert.deepEqual(methodNames('ColumnDefinition'), normalize([...CAPABILITIES.columnModifiers, ...CAPABILITIES.mysql.columnModifiers]));
  assert.deepEqual(methodNames('ForeignKeyDefinition'), normalize(CAPABILITIES.foreignModifiers));
  assert.deepEqual(methodNames('ForeignIdColumnDefinition'), ['constrained']);
  assert.deepEqual(methodNames('Migration'), ['data', 'up']);
});

test('SDK chain types distinguish column, constrained foreign key and void macros', () => {
  for (const name of [...CAPABILITIES.columnMethods, ...CAPABILITIES.mysql.columnMethods]) assert.equal(method('Blueprint', name).type.name, name === 'foreignId' ? 'ForeignIdColumnDefinition' : 'ColumnDefinition');
  assert.equal(method('Blueprint', 'foreign').type.name, 'ForeignKeyDefinition');
  assert.equal(method('Blueprint', 'addColumn').type.name, 'ColumnDefinition');
  assert.equal(method('ForeignIdColumnDefinition', 'constrained').type.name, 'ForeignKeyDefinition');
  for (const name of [...CAPABILITIES.columnModifiers, ...CAPABILITIES.mysql.columnModifiers]) assert.equal(method('ColumnDefinition', name).type.name, 'static');
  for (const name of CAPABILITIES.mysql.tableMethods) assert.equal(method('Blueprint', name).type.name, 'void');
  for (const name of CAPABILITIES.foreignModifiers) assert.equal(method('ForeignKeyDefinition', name).type.name, 'static');
  for (const name of CAPABILITIES.macros) assert.equal(method('Blueprint', name).type.name, ['softDeletes', 'softDeletesTz', 'rememberToken'].includes(name) ? 'ColumnDefinition' : 'void');
});

test('SDK preserves meaningful precision, optional argument and bigint contracts', () => {
  const precision = method('Blueprint', 'timestamp').arguments[1];
  assert.equal(precision.name.name, 'precision');
  assert.equal(precision.nullable, true);
  assert.equal(precision.value.value, '0');
  assert.deepEqual(method('ColumnDefinition', 'startingValue').arguments[0].type.types.map(type => type.name), ['int', 'string']);
  assert.equal(method('Blueprint', 'uniqueIndex').arguments[1].value, null, 'index name is a required argument even though its value can be null');
  assert.match(declarations.get('Blueprint').source, /non-empty-array<string, 'asc'\|'desc'>/);
  assert.match(declarations.get('Blueprint').source, /non-empty-array<string, scalar\|null>/);
  assert.match(declarations.get('Migration').source, /list<array<string, scalar\|null>>\|array<string, list<array<string, scalar\|null>>>/);
  assert.match(declarations.get('Schema').source, /Closure\(Blueprint\): void/);
  assert.match(declarations.get('ColumnDefinition').source, /仅位置参数/);
  assert.match(declarations.get('Blueprint').source, /仅字段创建方法支持命名参数/);
});

test('SDK explains seed as a static existing-table reference without DDL or sequence changes', () => {
  const seed = method('Schema', 'seed');
  assert.equal(seed.isStatic, true);
  assert.equal(seed.type.name, 'void');
  assert.deepEqual(seed.arguments.map(argument => argument.name.name), ['table', 'callback']);
  assert.equal(seed.arguments[0].type.name, 'string');
  assert.equal(seed.arguments[1].type.name, '\\Closure');
  const docs = seed.leadingComments.map(comment => comment.value).join('\n');
  assert.match(docs, /不创建\/修改表/);
  assert.match(docs, /不调整序列与 AUTO_INCREMENT/);
  assert.match(docs, /自增字段必须显式提供种子值/);
  assert.match(CAPABILITIES.seedData.scope, /Schema::seed/);
});

test('portable IDE workspace indexes the common parent and permits large migration files', async () => {
  const workspace = JSON.parse(await fs.readFile(new URL('sql-studio.code-workspace', root), 'utf8'));
  assert.deepEqual(workspace.folders, [{ path: '..' }]);
  assert.equal(workspace.settings['intelephense.files.maxSize'], 33554432);
  assert.equal(workspace.settings['intelephense.environment.phpVersion'], '8.0.0');
  const exclude = workspace.settings['intelephense.files.exclude'];
  assert.ok(exclude.includes('**/.migration-sql-backups/**'));
  assert.ok(exclude.includes('**/.migration-sql-transactions/**'));
  assert.ok(exclude.includes('**/node_modules/**'));
  assert.equal(exclude.some(pattern => pattern.includes('sql-studio-sdk') || pattern.includes('src')), false);
});

test('MySQL SDK declares actual parameter contracts and dialect restrictions', async () => {
  const composer = JSON.parse(await fs.readFile(new URL('composer.json', root), 'utf8'));
  assert.equal(composer.version, '0.8.2');
  for (const name of CAPABILITIES.mysql.tableMethods) {
    const args = method('Blueprint', name).arguments;
    assert.equal(args.length, 1);
    assert.equal(args[0].type.name, 'string');
    assert.equal(args[0].value, null);
  }
  for (const name of ['charset', 'collation']) {
    const args = method('ColumnDefinition', name).arguments;
    assert.equal(args.length, 1);
    assert.equal(args[0].type.name, 'string');
    assert.equal(args[0].value, null);
  }
  const bitLength = method('Blueprint', 'bit').arguments[1];
  assert.equal(bitLength.name.name, 'length');
  assert.equal(bitLength.type.name, 'int');
  assert.equal(bitLength.value.value, '1');
  const binaryLength = method('Blueprint', 'binary').arguments[1];
  assert.equal(binaryLength.nullable, true);
  assert.equal(binaryLength.type.name, 'int');
  assert.equal(binaryLength.value.kind, 'nullkeyword');
  const varbinaryLength = method('Blueprint', 'varBinary').arguments[1];
  assert.equal(varbinaryLength.type.name, 'int');
  assert.equal(varbinaryLength.nullable, false);
  assert.equal(varbinaryLength.value, null, 'VARBINARY length is required');
  const onUpdate = method('ColumnDefinition', 'useCurrentOnUpdate').arguments[0];
  assert.equal(onUpdate.name.name, 'value');
  assert.equal(onUpdate.type.name, 'bool');
  assert.equal(onUpdate.value.value, true);
  for (const [className, names] of [
    ['Blueprint', [...CAPABILITIES.mysql.columnMethods, ...CAPABILITIES.mysql.tableMethods]],
    ['ColumnDefinition', CAPABILITIES.mysql.columnModifiers],
  ]) {
    for (const name of names) {
      const docs = method(className, name).leadingComments.map(comment => comment.value).join('\n');
      assert.match(docs, /仅 MySQL/);
      assert.match(docs, /PostgreSQL 目标拒绝转换/);
    }
  }
});

test('SDK MySQL example converts for every documented MySQL target version', async () => {
  const readme = await fs.readFile(new URL('README.md', root), 'utf8');
  const example = [...readme.matchAll(/```php\r?\n([\s\S]*?)```/g)].map(match => match[1]).find(source => source.includes("$table->engine('InnoDB')"));
  assert.ok(example, 'the MySQL authoring example must exist');
  const php = String.raw`<?php
use SqlStudio\Migrations\Migration;
use SqlStudio\Schema\Blueprint;
use SqlStudio\Schema\Schema;
return new class extends Migration {
    public function up(): void {
        ${example}
    }
};`;
  for (const targetVersion of CAPABILITIES.mysql.targetVersions) {
    const result = convertPhp(php, { dialect: 'mysql', targetVersion });
    assert.match(result.sql, /CREATE TABLE `product_brand`/);
    assert.match(result.sql, /ENGINE=InnoDB/);
    assert.match(result.sql, /ON UPDATE CURRENT_TIMESTAMP/);
  }
  assert.throws(() => convertPhp(php, { dialect: 'postgresql', targetVersion: 16 }), { code: 'UNSUPPORTED_DIALECT_FEATURE' });
});
