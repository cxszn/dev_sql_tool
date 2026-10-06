import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSchemaCatalog, sourceSchemaContext } from '../src/core/schema-context.js';
import { parseMysqlModel } from '../src/core/mysql-model.js';

const provider = policy => `CREATE TABLE \`demo\` (\`id\` int NOT NULL, PRIMARY KEY (\`id\`));
INSERT ${policy ? 'IGNORE ' : ''}INTO \`demo\` (\`id\`) VALUES (1);`;

test('schema catalog ignores provider INSERT conflict policy for external seeds', async () => {
  const sources = [
    { sourcePath: 'C:/selected/regular.sql', sourceName: 'regular.sql', sourceHash: 'a'.repeat(64), text: provider(false) },
    { sourcePath: 'C:/selected/ignore.sql', sourceName: 'ignore.sql', sourceHash: 'b'.repeat(64), text: provider(true) },
  ];
  const catalog = await buildSchemaCatalog(sources, 'mysql', '8.4');
  assert.equal(catalog.errors.size, 0);
  assert.equal(catalog.tables.get('demo')?.length, 2);
  assert.equal(new Set(catalog.tables.get('demo').map(item => item.fingerprint)).size, 1);

  const context = sourceSchemaContext(catalog, 'C:/selected/upgrade.sql');
  const table = context.schemaContext.get('demo').table;
  assert.equal('insertIgnore' in table, false);
  assert.equal('insertBatches' in table, false);
  assert.deepEqual(context.dependencies().map(item => item.sourceName), ['ignore.sql', 'regular.sql']);

  const seed = parseMysqlModel('INSERT IGNORE INTO `demo` (`id`) VALUES (2);', '8.4', { schemaContext: context.schemaContext });
  assert.equal(seed.model.tables[0].reference, true);
  assert.equal(seed.model.tables[0].insertIgnore, true);
});
