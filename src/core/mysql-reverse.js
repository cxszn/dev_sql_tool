import { createHash } from 'node:crypto';
import { convertPhp } from './converter.js';
import { PHP_IMPORTS } from './php-contract.js';
import { ReverseError } from './sql-model.js';
import { canonicalMysqlModel, parseMysqlModel } from './mysql-model.js';
import { planReverseStarts } from './reverse-start-policy.js';

export const MYSQL_REVERSE_VERSION = '0.8.2';
export const MYSQL_REVERSE_CAPABILITIES = Object.freeze({
  targetVersions: ['5.7', '8.0', '8.4'],
  format: '每份 MySQL SQL 输出一个匿名 SqlStudio Migration PHP 文件',
  statements: ['CREATE TABLE', 'DROP TABLE', 'CREATE INDEX', 'CREATE UNIQUE INDEX', 'ALTER TABLE ADD', 'INSERT VALUES', 'INSERT IGNORE VALUES', 'SET NAMES utf8mb4', 'SET FOREIGN_KEY_CHECKS = 0/1（必须成对出现）', 'BEGIN', 'START TRANSACTION', 'COMMIT'],
  validation: '精确字面量解析 → PHP → MySQL → 结构、选项、注释、索引、外键、删除和逐行数据比较',
  seedFiles: '独立 INSERT 文件可使用同批次明确 CREATE TABLE 结构作为参考，输出 Schema::seed；参考表不会重新创建',
  seedConflictPolicy: 'INSERT IGNORE 生成 Blueprint::ignoreSeed()，MySQL 输出 INSERT IGNORE，PostgreSQL 输出 ON CONFLICT DO NOTHING',
  autoIncrementStarts: '生成的 PHP 不含 startingValue；按 data() 重算起点。若与来源不同，报告 normalizedSemanticEqual:true 与起点差异，不声明完整语义等价',
  limitations: ['只静态解析，不执行 PHP、SQL 或连接数据库', '无包装源 SQL 按标准反斜杠转义解释；省略 ENGINE 视为 InnoDB 并警告', '普通文本 NUL 明确拒绝；BLOB 零字节使用十六进制字面量完整保留', '只识别本工具完整 SQL_MODE 保存/恢复包装；其他 SET、可执行注释、未知语句会阻止输出', '自增字段必须为 id 单字段整数主键；初始化数据必须明确提供正整数 id', 'TEXT/BLOB/JSON 非 NULL 默认值、CHECK、表达式/前缀索引、分区和动态查询暂不支持', 'Navicat 的 FOREIGN_KEY_CHECKS 必须是成对的 0→1 区间，事务包装只作导出控制提示；DDL 与 INSERT 可以交错，外键依赖会稳定重排建表声明；DROP 会按子表优先稳定重排，循环、未声明结构或已知未删除子表依赖会阻断；当种子表之间存在依赖时，数据分组也会按父表优先稳定重排', '5.7 拒绝 DESC 索引与 0900 排序规则', '5.7 TIMESTAMP 必须显式 NULL 或 NOT NULL + DEFAULT，不能推测服务器隐式规则'],
});

const phpString = value => `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const list = values => `[${values.map(phpString).join(', ')}]`;
const literal = value => {
  if (value.kind === 'null') return 'null';
  if (value.kind === 'number') return value.value;
  if (value.kind === 'string') return phpString(value.value);
  if (value.kind === 'binary') return phpString(`\\x${value.value}`);
  throw new ReverseError('UNSUPPORTED_SQL_VALUE', '表达式不能作为 PHP 静态字面量');
};
const methods = {
  tinyint: 'tinyInteger', smallint: 'smallInteger', mediumint: 'mediumInteger', int: 'integer', bigint: 'bigInteger', year: 'year', bit: 'bit',
  varchar: 'string', char: 'char', decimal: 'decimal', float: 'float', double: 'double',
  tinytext: 'tinyText', text: 'text', mediumtext: 'mediumText', longtext: 'longText',
  tinyblob: 'tinyBlob', blob: 'blob', mediumblob: 'mediumBlob', longblob: 'longBlob', binary: 'binary', varbinary: 'varBinary',
  timestamp: 'timestamp', datetime: 'dateTime', time: 'time', date: 'date', json: 'json', enum: 'enum',
};

/** 将 MySQL SQL 转换为可编辑的自有 DSL，并在返回前完成同版本完整往返比较。 */
export async function reverseMysqlSql(source, { targetVersion, sourceName = 'source.sql', schemaContext, preserveStartingValues = false } = {}) {
  const { model, parserVersion, warnings } = parseMysqlModel(source, targetVersion, { schemaContext });
  const tableOrder = orderTablesForForeignKeys(model.tables);
  if (tableOrder.reordered) warnings.push({
    code: 'MYSQL_DDL_REORDERED_FOR_DEPENDENCIES',
    message: '源文件中的外键表声明顺序依赖 FOREIGN_KEY_CHECKS；已按外键依赖稳定重排建表声明，初始化数据分组另按父表优先处理。',
  });
  if (tableOrder.cycle) throw new ReverseError('UNSUPPORTED_LIFECYCLE', '外键依赖存在循环，当前 Migration DSL 无法在建表后补充循环约束；请拆分表结构或先移除循环外键');
  const seedOrder = orderSeedDataForForeignKeys(model.tables, model.dataOrder);
  if (seedOrder.cycle) throw new ReverseError('UNSUPPORTED_LIFECYCLE', '带初始化数据的外键依赖存在循环，当前 Migration DSL 无法把即时外键安全延后；请拆分数据批次或先移除循环外键');
  if (seedOrder.reordered) {
    model.dataOrder = seedOrder.names;
    warnings.push({
      code: 'MYSQL_SEED_REORDERED_FOR_DEPENDENCIES',
      message: `源文件的初始化数据依赖外键且顺序为子表在前；已按父表优先稳定重排数据分组：${seedOrder.original.join('、')} → ${seedOrder.names.join('、')}。`,
    });
  }
  const dropOrder = orderDropsForForeignKeys(model.tables, model.drops);
  if (dropOrder.missing.length) {
    throw new ReverseError('UNRESOLVED_DROP_DEPENDENCY', `DROP 表 ${dropOrder.missing.join('、')} 未在本文件声明 CREATE TABLE；无法核实 PostgreSQL 即时外键依赖，请将完整结构纳入同一批次后重试`);
  }
  if (dropOrder.blocked.length) {
    const details = dropOrder.blocked.map(({ parent, children }) => `${parent} ← ${children.join('、')}`).join('；');
    throw new ReverseError('UNRESOLVED_DROP_DEPENDENCY', `DROP 表存在本批次仍保留的已知子表依赖（${details}）；请同时删除子表或先处理外键后重试`);
  }
  if (dropOrder.cycle) throw new ReverseError('UNSUPPORTED_LIFECYCLE', 'DROP 表的外键依赖存在循环，当前 Migration DSL 无法安全按子表优先删除；请拆分删除批次或先移除循环外键');
  if (dropOrder.reordered) {
    model.drops = dropOrder.drops;
    warnings.push({
      code: 'MYSQL_DROP_REORDERED_FOR_DEPENDENCIES',
      message: `源文件的 DROP 表顺序不满足 PostgreSQL 即时外键约束；已按本批已声明外键稳定重排为子表优先：${dropOrder.original.join('、')} → ${dropOrder.names.join('、')}。数据库中未声明的外部表依赖未连接核实，请审查后执行。`,
    });
  } else if (model.drops.length) {
    warnings.push({
      code: 'MYSQL_DROP_DEPENDENCIES_UNVERIFIED',
      message: 'DROP 表仅按本文件声明的外键依赖核对并保持顺序；数据库中未声明的外部表依赖未连接核实，请审查后执行。',
    });
  }
  const policy = planReverseStarts(model, 'mysql', preserveStartingValues);
  const orderNormalization = {};
  if (tableOrder.reordered) orderNormalization.tables = tableOrder.tables.map(owner => owner.name);
  if (seedOrder.reordered) orderNormalization.dataOrder = seedOrder.names;
  if (dropOrder.reordered) orderNormalization.drops = dropOrder.names;
  const description = model.tables.some(owner => owner.reference) ? '声明本文件结构及数据参考；Schema::seed 只校验数据，不创建或修改参考表。' : '保留 MySQL 表结构、注释、索引和明确声明的删除操作。';
  const lines = ['<?php', '', 'declare(strict_types=1);', '', ...PHP_IMPORTS, '', 'return new class extends Migration {', `    /** ${description} */`, '    public function up(): void', '    {'];
  for (const drop of model.drops) lines.push(`        Schema::${drop.ifExists ? 'dropIfExists' : 'drop'}(${phpString(drop.name)});`);
  if (model.drops.length) lines.push('');
  for (const owner of tableOrder.tables) {
    lines.push(`        Schema::${owner.reference ? 'seed' : 'create'}(${phpString(owner.name)}, static function (Blueprint $table) {`);
    // INSERT IGNORE 是初始化数据的语义，而不是表结构选项。放在闭包开头，
    // 让自己的 Blueprint DSL 将该标记绑定到本表，随后由目标方言编译器选择
    // INSERT IGNORE（MySQL）或 ON CONFLICT DO NOTHING（PostgreSQL）。
    if (owner.insertIgnore) lines.push('            $table->ignoreSeed();');
    for (const [method, value] of Object.entries(owner.options)) lines.push(`            $table->${method}(${phpString(value)});`);
    if (owner.comment !== null) lines.push(`            $table->comment(${phpString(owner.comment)});`);
    for (const column of owner.columns) {
      const shortId = column.auto && column.type.name === 'bigint' && column.name === 'id';
      const args = shortId ? [] : [phpString(column.name), ...column.type.modifiers];
      if (column.type.allowed) args.push(list(column.type.allowed));
      let call = `$table->${shortId ? 'id' : methods[column.type.name]}(${args.join(', ')})`;
      if (column.unsigned) call += '->unsigned()';
      if (column.auto) {
        if (!shortId) call += '->autoIncrement()';
        // 仅 SQL → SQL 的内部表示保留原起点，交付的 PHP 一律省略。
        if (preserveStartingValues && !owner.reference) call += `->startingValue(${phpString(owner.autoIncrement)})`;
      }
      if (column.nullable) call += '->nullable()';
      if (column.default?.kind === 'current_timestamp') call += '->useCurrent()';
      else if (column.default !== undefined) call += `->default(${literal(column.default)})`;
      if (column.onUpdate) call += '->useCurrentOnUpdate()';
      if (column.charset !== null) call += `->charset(${phpString(column.charset)})`;
      if (column.collation !== null) call += `->collation(${phpString(column.collation)})`;
      if (column.comment !== null) call += `->comment(${phpString(column.comment)})`;
      lines.push(`            ${call};`);
    }
    for (const constraint of owner.constraints) {
      if (constraint.kind === 'primary' && owner.columns.some(column => column.auto)) continue;
      const args = [list(constraint.columns)]; if (constraint.name) args.push(phpString(constraint.name));
      let call = `$table->${constraint.kind}(${args.join(', ')})`;
      if (constraint.kind === 'foreign') call += `->references(${list(constraint.references)})->on(${phpString(constraint.table)})->onDelete(${phpString(constraint.onDelete)})->onUpdate(${phpString(constraint.onUpdate)})`;
      lines.push(`            ${call};`);
    }
    for (const index of model.indexes.filter(index => index.table === owner.name)) {
      const indexColumns = index.columns.some(column => column.direction === 'desc') ? `[${index.columns.map(column => `${phpString(column.name)} => ${phpString(column.direction)}`).join(', ')}]` : list(index.columns.map(column => column.name));
      lines.push(`            $table->${index.unique ? 'uniqueIndex' : 'index'}(${indexColumns}, ${phpString(index.name)});`);
      if (index.comment !== null) lines.push(`            $table->indexComment(${phpString(index.name)}, ${phpString(index.comment)});`);
    }
    lines.push('        });', '');
  }
  if (lines.at(-1) === '') lines.pop(); lines.push('    }');
  if (model.dataOrder.length) {
    lines.push('', '    /** 保留逐表初始化记录及精确的 BIGINT、DECIMAL 字面量。 */', '    public function data(): array', '    {', '        return [');
    for (const tableName of model.dataOrder) {
      const owner = model.tables.find(owner => owner.name === tableName);
      lines.push(`            ${phpString(tableName)} => [`);
      for (const row of owner.rows) lines.push(`                [${row.map(field => `${phpString(field.column)} => ${literal(field.value)}`).join(', ')}],`);
      lines.push('            ],');
    }
    lines.push('        ];', '    }');
  }
  lines.push('};', ''); const php = lines.join('\n');
  let forward;
  try { forward = convertPhp(php, { dialect: 'mysql', targetVersion, sourceName: `${sourceName}.php` }); }
  catch (error) { throw new ReverseError('REVERSE_FORWARD_VALIDATION_FAILED', `生成的 PHP${error.line ? ` 第 ${error.line} 行` : ''}未通过转换校验（${error.code ?? 'UNKNOWN'}）；未输出文件`); }
  const regenerated = parseMysqlModel(forward.sql, targetVersion, { schemaContext });
  const originalCanonical = canonicalMysqlModel(policy.expected);
  // DDL may have been topologically reordered to satisfy inline foreign-key
  // creation.  Compare table definitions in the source order while retaining
  // dataOrder and every other canonical field, so an intentional dependency
  // reorder does not look like a schema mutation.
  const generatedCanonical = alignCanonicalTableOrder(canonicalMysqlModel(regenerated.model), originalCanonical.tables.map(table => table.name), tableOrder.reordered);
  const originalText = JSON.stringify(originalCanonical), generatedText = JSON.stringify(generatedCanonical);
  if (originalText !== generatedText) throw new ReverseError('REVERSE_SEMANTIC_MISMATCH', `MySQL 往返语义校验不一致：${difference(originalCanonical, generatedCanonical)}；未输出文件`);
  const createdTables = model.tables.filter(owner => !owner.reference), referenceTables = model.tables.filter(owner => owner.reference);
  const referenceNames = new Set(referenceTables.map(owner => owner.name));
  const summary = { tables: createdTables.length, columns: createdTables.reduce((sum, table) => sum + table.columns.length, 0), sequences: 0, indexes: model.indexes.filter(index => !referenceNames.has(index.table)).length, foreignKeys: createdTables.reduce((sum, table) => sum + table.constraints.filter(value => value.kind === 'foreign').length, 0), seedRows: model.tables.reduce((sum, table) => sum + table.rows.length, 0), drops: model.drops.length };
  if (referenceTables.length) {
    summary.referenceTables = referenceTables.length;
    summary.referenceColumns = referenceTables.reduce((total, owner) => total + owner.columns.length, 0);
    summary.createdTables = createdTables.length;
  }
  return { php, warnings: [...policy.warnings, ...warnings, ...forward.warnings], summary, verification: { ...policy.verification, parserVersion, targetVersion, converterVersion: MYSQL_REVERSE_VERSION, sourceHash: createHash('sha256').update(JSON.stringify(canonicalMysqlModel(model))).digest('hex'), generatedHash: createHash('sha256').update(generatedText).digest('hex'), databaseExecuted: false, ...(Object.keys(orderNormalization).length ? { orderNormalization } : {}) } };
}

/**
 * Navicat/MySQL dumps may create a child before its referenced parent while
 * FOREIGN_KEY_CHECKS is disabled.  The generated Migration creates inline
 * foreign keys, so parent tables must be emitted first for the source
 * round-trip parser and for an executable migration.  Keep the original
 * order among otherwise independent tables to avoid needless churn.
 */
function orderTablesForForeignKeys(tables) {
  const owners = tables.filter(owner => !owner.reference);
  const index = new Map(owners.map((owner, position) => [owner.name, position]));
  const indegree = new Map(owners.map(owner => [owner.name, 0]));
  const dependents = new Map(owners.map(owner => [owner.name, new Set()]));
  for (const owner of owners) {
    const dependencies = new Set(owner.constraints.filter(constraint => constraint.kind === 'foreign' && constraint.table !== owner.name && index.has(constraint.table)).map(constraint => constraint.table));
    for (const dependency of dependencies) {
      indegree.set(owner.name, indegree.get(owner.name) + 1);
      dependents.get(dependency).add(owner.name);
    }
  }
  const queue = owners.filter(owner => indegree.get(owner.name) === 0).map(owner => owner.name);
  const orderedNames = [];
  while (queue.length) {
    // The smallest original position gives a deterministic stable order.
    queue.sort((left, right) => index.get(left) - index.get(right));
    const current = queue.shift(); orderedNames.push(current);
    for (const dependent of dependents.get(current)) {
      const next = indegree.get(dependent) - 1; indegree.set(dependent, next);
      if (next === 0) queue.push(dependent);
    }
  }
  if (orderedNames.length !== owners.length) return { tables, reordered: false, cycle: true };
  const ordered = [], created = new Set(orderedNames);
  for (const name of orderedNames) ordered.push(tables.find(owner => owner.name === name));
  // Reference owners have no DDL and are intentionally kept after actual
  // creates; their keyed data still follows model.dataOrder below.
  ordered.push(...tables.filter(owner => !created.has(owner.name)));
  return { tables: ordered, reordered: ordered.some((owner, position) => owner !== tables[position]), cycle: false };
}

/**
 * MySQL dumps commonly disable FOREIGN_KEY_CHECKS while writing child rows
 * before their parents.  PostgreSQL constraints in the generated migration
 * are immediate, so data groups with both sides present must follow the same
 * stable parent-first order as their DDL.  Rows inside each table remain
 * byte-for-byte in source order; self-references are still checked by the
 * PHP compiler.
 */
function orderSeedDataForForeignKeys(tables, dataOrder) {
  const owners = new Map(tables.map(owner => [owner.name, owner]));
  const original = dataOrder.filter(name => owners.has(name));
  const index = new Map(original.map((name, position) => [name, position]));
  const indegree = new Map(original.map(name => [name, 0]));
  const dependents = new Map(original.map(name => [name, new Set()]));
  for (const childName of original) {
    const owner = owners.get(childName);
    const dependencies = new Set(owner.constraints
      .filter(constraint => constraint.kind === 'foreign' && constraint.table !== childName && index.has(constraint.table))
      .map(constraint => constraint.table));
    for (const dependency of dependencies) {
      indegree.set(childName, indegree.get(childName) + 1);
      dependents.get(dependency).add(childName);
    }
  }
  const queue = original.filter(name => indegree.get(name) === 0);
  const names = [];
  while (queue.length) {
    queue.sort((left, right) => index.get(left) - index.get(right));
    const current = queue.shift();
    names.push(current);
    for (const dependent of dependents.get(current)) {
      const next = indegree.get(dependent) - 1;
      indegree.set(dependent, next);
      if (next === 0) queue.push(dependent);
    }
  }
  return { original, names, reordered: names.length === original.length && names.some((name, position) => name !== original[position]), cycle: names.length !== original.length };
}

/**
 * PostgreSQL checks table dependencies when DROP TABLE runs.  MySQL dumps may
 * emit parent tables before children while FOREIGN_KEY_CHECKS=0, so a
 * generated migration must use the reverse dependency order for drops.  Only
 * tables declared by this dump are considered: an omitted table is an
 * unresolved external dependency and is rejected before emitting PHP.
 */
function orderDropsForForeignKeys(tables, drops) {
  const owners = new Map(tables.filter(owner => !owner.reference).map(owner => [owner.name, owner]));
  const original = drops.map(drop => drop.name);
  const dropped = new Set(original);
  const missing = original.filter(name => !owners.has(name));
  const blockedByParent = new Map();
  for (const owner of owners.values()) {
    for (const constraint of owner.constraints.filter(value => value.kind === 'foreign' && value.table !== owner.name)) {
      if (!dropped.has(constraint.table)) continue;
      if (!dropped.has(owner.name)) {
        const children = blockedByParent.get(constraint.table) ?? [];
        children.push(owner.name); blockedByParent.set(constraint.table, children);
      }
    }
  }
  const blocked = [...blockedByParent.entries()].map(([parent, children]) => ({ parent, children: [...new Set(children)] }));
  if (missing.length || blocked.length) return { original, names: original, drops, missing: [...new Set(missing)], blocked, reordered: false, cycle: false };
  const index = new Map(original.map((name, position) => [name, position]));
  const indegree = new Map(original.map(name => [name, 0]));
  const dependents = new Map(original.map(name => [name, new Set()]));
  // Child -> parent edges produce child-first topological order.  Ignore
  // self-references: PostgreSQL can drop a self-referencing table directly.
  for (const childName of original) {
    const owner = owners.get(childName);
    const parents = new Set(owner.constraints
      .filter(value => value.kind === 'foreign' && value.table !== childName && dropped.has(value.table))
      .map(value => value.table));
    for (const parent of parents) {
      indegree.set(parent, indegree.get(parent) + 1);
      dependents.get(childName).add(parent);
    }
  }
  const queue = original.filter(name => indegree.get(name) === 0);
  const names = [];
  while (queue.length) {
    queue.sort((left, right) => index.get(left) - index.get(right));
    const current = queue.shift(); names.push(current);
    for (const parent of dependents.get(current)) {
      const next = indegree.get(parent) - 1; indegree.set(parent, next);
      if (next === 0) queue.push(parent);
    }
  }
  if (names.length !== original.length) return { original, names, drops, missing: [], blocked: [], reordered: false, cycle: true };
  const byName = new Map(drops.map(drop => [drop.name, drop]));
  const ordered = names.map(name => byName.get(name));
  return { original, names, drops: ordered, missing: [], blocked: [], reordered: names.some((name, position) => name !== original[position]), cycle: false };
}

function alignCanonicalTableOrder(canonical, sourceNames, reordered) {
  if (!reordered) return canonical;
  const byName = new Map(canonical.tables.map(table => [table.name, table]));
  const tables = [];
  for (const name of sourceNames) {
    const table = byName.get(name);
    if (table) { tables.push(table); byName.delete(name); }
  }
  // Keep missing/extra tables visible to the semantic comparison instead of
  // hiding them in an order-normalization helper.
  tables.push(...byName.values());
  return { ...canonical, tables };
}

/** 差异仅返回结构路径，禁止将源记录内容拼入错误信息。 */
function difference(left, right, path = '$') {
  if (JSON.stringify(left) === JSON.stringify(right)) return null;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return path;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) { const value = difference(left[key], right[key], `${path}.${key}`); if (value) return value; }
  return path;
}
