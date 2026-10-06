import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const directory = path.resolve(process.argv[2] ?? '');
const executable = path.join(directory, 'Migration SQL Studio.exe');
const generator = path.join(directory, 'resources', 'app', 'scripts', 'write-mcp-config.js');
const generated = spawnSync(executable, [generator, '--package-dir', directory], {
  encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
assert.equal(generated.status, 0, generated.stderr);
const configuration = JSON.parse(await fs.readFile(path.join(directory, 'MCP配置.json'), 'utf8')).mcpServers['migration-sql'];
assert.equal(configuration.command, executable);
assert.deepEqual(configuration.args, [path.join(directory, 'resources', 'app', 'src', 'mcp.js')]);
const cli = path.join(directory, 'resources/app/src/cli.js');
const result = spawnSync(configuration.command, [cli, 'capabilities'], {
  encoding: 'utf8', timeout: 20000, windowsHide: true, env: { ...process.env, ...configuration.env },
});
assert.equal(result.status, 0, result.stderr);
const capability = JSON.parse(result.stdout);
assert.deepEqual(capability.targetVersions, [16, 18]);
assert.equal(capability.version, '0.8.2');
const client = new Client({ name: 'packaged-runtime-test', version: '1.0.0' });
try {
  await client.connect(new StdioClientTransport({ ...configuration, stderr: 'pipe' }));
  const tools = await client.listTools();
  assert.equal(tools.tools.length, 12);
  const sdkDirectory = path.join(directory, 'resources/app/php-sdk');
  for (const name of ['Migrations/Migration.php', 'Schema/Schema.php', 'Schema/Blueprint.php', 'Schema/ColumnDefinition.php', 'Schema/ForeignKeyDefinition.php', 'Schema/ForeignIdColumnDefinition.php']) {
    assert.match(await fs.readFile(path.join(sdkDirectory, 'src', name), 'utf8'), /namespace SqlStudio/);
  }
  assert.match((await client.readResource({ uri: 'migration://ide-sdk' })).contents[0].text, /SqlStudio/);
  const template = await client.callTool({ name: 'migration_template', arguments: { id: 'yudao', targetVersion: 18 } });
  assert.notEqual(template.isError, true);
  assert.match(JSON.parse(template.content[0].text).sql, /PostgreSQL 18/);
  assert.match(JSON.parse(template.content[0].text).content, /use SqlStudio\\Migrations\\Migration;/);
  for (const targetVersion of [16, 18]) {
    const imported = await client.callTool({ name: 'migration_reverse_validate', arguments: {
      source: "CREATE TABLE reverse_smoke (id bigint PRIMARY KEY, note varchar(12)); INSERT INTO reverse_smoke VALUES (1, 'portable');", sourceName: 'reverse-smoke.sql', targetVersion,
    } });
    assert.notEqual(imported.isError, true, imported.content?.[0]?.text);
    const reversed = JSON.parse(imported.content[0].text);
    assert.equal(reversed.summary.tables, 1);
    assert.equal(reversed.summary.seedRows, 1);
    assert.equal(reversed.verification.semanticEqual, true);
    assert.match(reversed.php, /Schema::create\('reverse_smoke',/);
    assert.doesNotMatch(reversed.php, /Schema::create\('public\./);
    const normalizedReply = await client.callTool({ name: 'migration_reverse_validate', arguments: {
      source: "CREATE SEQUENCE brand_seq START WITH 4; CREATE TABLE brand(id int8 NOT NULL DEFAULT nextval('brand_seq'::regclass), PRIMARY KEY(id)); ALTER SEQUENCE brand_seq OWNED BY brand.id; COMMENT ON COLUMN brand.id IS '品牌编号';", targetVersion,
    } });
    assert.notEqual(normalizedReply.isError, true, normalizedReply.content?.[0]?.text);
    const normalized = JSON.parse(normalizedReply.content[0].text);
    assert.match(normalized.php, /\$table->id\(\)->comment\('品牌编号'\)/);
    assert.doesNotMatch(normalized.php, /->startingValue\(/);
    assert.equal(normalized.verification.semanticEqual, null);
    assert.equal(normalized.verification.normalizedSemanticEqual, true);
    assert.equal(normalized.verification.normalizations[0].generatedStart, '1');
    const seeded = await client.callTool({ name: 'migration_template', arguments: { id: 'seeded', targetVersion } });
    assert.notEqual(seeded.isError, true);
    const data = JSON.parse(seeded.content[0].text);
    assert.equal(data.summary.seedRows, 2);
    assert.equal(data.summary.destructive, false);
    assert.match(data.sql, /INSERT INTO/);
    assert.equal(data.sql.match(/INSERT INTO/g)?.length, 2);
    assert.match(data.sql, /CREATE SEQUENCE[^;]+START WITH 3;/);
    assert.match(data.sql, /"id" int8 NOT NULL/);
    assert.match(data.sql, /\n\s+PRIMARY KEY \("id"\)/);
    assert.doesNotMatch(data.sql, /setval\(|CHECK \("id"|CONSTRAINT[^\n]+PRIMARY KEY/i);
    assert.ok(!data.warnings.some(w => w.code === 'UNSIGNED_BIGINT_RANGE'));
    assert.doesNotMatch(data.sql, /DROP TABLE/);
    const rebuild = await client.callTool({ name: 'migration_validate', arguments: {
      source: data.content.replace('public bool $exists_drop = false', 'public bool $exists_drop = true'), targetVersion,
    } });
    assert.notEqual(rebuild.isError, true);
    const rebuilt = JSON.parse(rebuild.content[0].text);
    assert.equal(rebuilt.summary.destructive, true);
    assert.match(rebuilt.sql, /DROP TABLE IF EXISTS/);
    assert.match(rebuilt.sql, /CREATE SEQUENCE[^;]+START WITH 3;/);
    assert.doesNotMatch(rebuilt.sql, /setval\(/i);
  }
  assert.equal((await client.listResources()).resources.length, 3);
  assert.equal((await client.listPrompts()).prompts.length, 2);
  for (const targetVersion of ['5.7', '8.0', '8.4']) {
    const mysqlTemplate = await client.callTool({ name: 'migration_template', arguments: { id: 'seeded', dialect: 'mysql', targetVersion } });
    assert.notEqual(mysqlTemplate.isError, true, mysqlTemplate.content?.[0]?.text);
    const mysql = JSON.parse(mysqlTemplate.content[0].text);
    assert.ok(mysql.sql.startsWith(`-- MySQL ${targetVersion}`));
    assert.match(mysql.sql, /AUTO_INCREMENT/);
    assert.doesNotMatch(mysql.sql, /CREATE SEQUENCE/);
    const back = await client.callTool({ name: 'migration_reverse_validate', arguments: { source: mysql.sql, dialect: 'mysql', targetVersion } });
    assert.notEqual(back.isError, true, back.content?.[0]?.text);
    assert.equal(JSON.parse(back.content[0].text).verification.semanticEqual, true);
    const normalizedReply = await client.callTool({ name: 'migration_reverse_validate', arguments: {
      source: 'CREATE TABLE brand(id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY) ENGINE=InnoDB AUTO_INCREMENT=4;', dialect: 'mysql', targetVersion,
    } });
    assert.notEqual(normalizedReply.isError, true, normalizedReply.content?.[0]?.text);
    const normalized = JSON.parse(normalizedReply.content[0].text);
    assert.doesNotMatch(normalized.php, /->startingValue\(/);
    assert.equal(normalized.verification.semanticEqual, null);
    assert.equal(normalized.verification.normalizedSemanticEqual, true);
  }
  // 使用包内 MCP 实测新选择入口，避免只验证源码 API。
  await fs.mkdir('artifacts', { recursive: true });
  const selectionRoot = await fs.mkdtemp(path.resolve('artifacts', 'package-selection-'));
  const sourcePath = path.join(selectionRoot, 'single.php');
  await fs.writeFile(sourcePath, JSON.parse(template.content[0].text).content);
  const sqlOutput = path.join(selectionRoot, 'sql');
  const phpOutput = path.join(selectionRoot, 'php');
  const forwardFiles = await client.callTool({ name: 'migration_convert', arguments: { sourceFiles: [sourcePath], outputDir: sqlOutput, targetVersion: 18 } });
  assert.notEqual(forwardFiles.isError, true, forwardFiles.content?.[0]?.text);
  assert.equal(JSON.parse(forwardFiles.content[0].text).written, 1);
  const reverseDirectory = await client.callTool({ name: 'migration_reverse_convert', arguments: { inputDir: sqlOutput, outputDir: phpOutput, targetVersion: 18 } });
  assert.notEqual(reverseDirectory.isError, true, reverseDirectory.content?.[0]?.text);
  assert.equal(JSON.parse(reverseDirectory.content[0].text).written, 1);
  assert.ok(JSON.parse(reverseDirectory.content[0].text).files.every(file => file.verification.semanticEqual));
  const cross = await client.callTool({ name: 'migration_conversion_preview', arguments: {
    sourceFormat: 'postgresql', sourceVersion: 18, targetFormat: 'mysql', targetVersion: '8.4',
    inputDir: sqlOutput, outputDir: path.join(selectionRoot, 'mysql'),
  } });
  assert.notEqual(cross.isError, true, cross.content?.[0]?.text);
  assert.ok(JSON.parse(cross.content[0].text).files.every(file => file.verification.syntaxValid && file.verification.semanticEqual === null));
  assert.match(await fs.readFile(path.join(directory, 'resources/app/src/renderer/index.html'), 'utf8'), /workbench-state|type="module"/);
  await fs.access(path.join(directory, 'resources/app/src/renderer/workbench-state.js'));
  await fs.access(path.join(directory, 'resources/app/src/renderer/conversion-feedback.js'));
  const splitInput = path.join(selectionRoot, 'split-input');
  await fs.mkdir(splitInput);
  const splitSchema = path.join(splitInput, 'items.sql'), splitSeeds = path.join(splitInput, 'items-seeders.sql');
  await fs.writeFile(splitSchema, 'CREATE TABLE item (id bigint PRIMARY KEY, note text NOT NULL);');
  await fs.writeFile(splitSeeds, "INSERT INTO item VALUES(1, 'seed-only');");
  const split = await client.callTool({ name: 'migration_conversion_convert', arguments: {
    sourceFormat: 'postgresql', sourceVersion: 16, targetFormat: 'php',
    sourceFiles: [splitSeeds, splitSchema], outputDir: path.join(selectionRoot, 'split-php'),
  } });
  assert.notEqual(split.isError, true, split.content?.[0]?.text);
  const seedFile = JSON.parse(split.content[0].text).files.find(file => file.sourceName === 'items-seeders.sql');
  assert.equal(seedFile.summary.referenceTables, 1);
  assert.equal(seedFile.summary.tables, 0);
  assert.equal(seedFile.verification.semanticEqual, true);
  const seedSql = await client.callTool({ name: 'migration_validate', arguments: { source: seedFile.php, targetVersion: 16 } });
  assert.notEqual(seedSql.isError, true, seedSql.content?.[0]?.text);
  assert.match(JSON.parse(seedSql.content[0].text).sql, /INSERT INTO/);
  assert.doesNotMatch(JSON.parse(seedSql.content[0].text).sql, /CREATE TABLE|CREATE SEQUENCE|ALTER SEQUENCE|DROP TABLE/);
  assert.match(JSON.parse(template.content[0].text).content, /\$table->id\(\)/);
  const report = { version: capability.version, packagedDirectory: directory, generatedConfigMatchesDirectory: true, cli: 'passed', mcp: 'passed', reverse: 'passed-for-pg16-and-pg18', mysql: 'passed-for-5.7-8.0-8.4', crossDatabase: 'passed-with-explicit-difference-warning', seedAndRebuild: 'passed-for-pg16-and-pg18', fileAndDirectorySelection: 'passed', splitSeeders: 'passed-without-ddl', shortIdTemplate: 'passed', externalNodeRequired: false, desktopDialogs: 'not_automated' };
  await fs.writeFile(`artifacts/package-verification-${capability.version}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally { await client.close(); }
