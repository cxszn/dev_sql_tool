import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMysqlModel } from '../src/core/mysql-model.js';

test('accepts Navicat session controls, per-table transactions and deferred foreign keys', () => {
  const sql = `SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;
DROP TABLE IF EXISTS child;
CREATE TABLE child (
  id int NOT NULL,
  parent_id int,
  PRIMARY KEY (id) USING BTREE,
  CONSTRAINT child_parent FOREIGN KEY (parent_id) REFERENCES parent (id)
);
BEGIN;
INSERT INTO child (id, parent_id) VALUES (1, 7);
COMMIT;
DROP TABLE IF EXISTS parent;
CREATE TABLE parent (
  id int NOT NULL,
  PRIMARY KEY (id) USING BTREE
);
SET FOREIGN_KEY_CHECKS = 1;`;
  const result = parseMysqlModel(sql, '8.4');
  assert.deepEqual(result.model.tables.map(table => table.name), ['child', 'parent']);
  assert.deepEqual(result.model.tables[0].constraints.find(value => value.kind === 'foreign').table, 'parent');
  assert.equal(result.model.tables[0].rows.length, 1);
  assert.equal(result.model.controls.filter(value => value.kind === 'transaction').length, 2);
  assert.equal(result.model.controls.filter(value => value.kind === 'foreign_key_checks').length, 2);
  assert.ok(result.warnings.some(value => value.code === 'MYSQL_FOREIGN_KEY_CHECKS_IGNORED'));
});

test('retains INSERT IGNORE conflict policy without mixing it with regular inserts', () => {
  const result = parseMysqlModel(`CREATE TABLE item (id int PRIMARY KEY);
INSERT IGNORE INTO item (id) VALUES (1), (2);`, '8.4');
  const owner = result.model.tables[0];
  assert.equal(owner.insertIgnore, true);
  assert.deepEqual(owner.insertBatches.map(batch => ({ ignore: batch.ignore, count: batch.count })), [{ ignore: true, count: 2 }]);
  assert.deepEqual(result.model.insertBatches.map(batch => ({ table: batch.table, ignore: batch.ignore, count: batch.count })), [{ table: 'item', ignore: true, count: 2 }]);
  assert.ok(result.warnings.some(value => value.code === 'MYSQL_INSERT_IGNORE'));
  assert.throws(() => parseMysqlModel(`CREATE TABLE item (id int PRIMARY KEY);
INSERT INTO item (id) VALUES (1);
INSERT IGNORE INTO item (id) VALUES (2);`, '8.4'), error => error.code === 'UNSUPPORTED_SQL_VALUE');
});
