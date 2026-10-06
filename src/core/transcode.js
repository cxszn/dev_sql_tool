import PhpParser from 'php-parser';
import { createHash } from 'node:crypto';
import { parse as parse16 } from 'libpg-query-pg16';
import { parse as parse18 } from 'pgsql-parser';
import { convertPhp } from './converter.js';
import { normalizeTarget } from './dialects.js';
import { reverseSql } from './reverse.js';
import { reverseMysqlSql } from './mysql-reverse.js';
import { canonicalModel, parseSqlModel, ReverseError } from './sql-model.js';
import { canonicalMysqlModel, parseMysqlModel } from './mysql-model.js';
import { convertMysqlPatch, isMysqlPatchSource } from './mysql-patch.js';

export const TRANSCODE_VERSION = '0.7.0';
const phpParser = new PhpParser.Engine({ parser: { version: '8.3' }, ast: { withPositions: true } });
const parseModel = (source, dialect, version, schemaContext) => dialect === 'mysql' ? parseMysqlModel(source, version, { schemaContext }) : parseSqlModel(source, version, { schemaContext });
const canonical = (model, dialect) => dialect === 'mysql' ? canonicalMysqlModel(model) : canonicalModel(model);

/** 先证明源库往返一致，再经静态 PHP DSL 生成目标库 SQL；全过程不连接数据库。 */
export async function transcodeSql(source, { sourceDialect, sourceVersion, targetDialect, targetVersion, sourceName = 'source.sql', sourceContext } = {}) {
  if (sourceDialect === undefined || targetDialect === undefined) throw new ReverseError('UNSUPPORTED_DIALECT', 'SQL 互转必须明确选择来源及输出数据库类型');
  const input = normalizeTarget(sourceDialect, sourceVersion), output = normalizeTarget(targetDialect, targetVersion);
  // Incremental MySQL upgrade scripts often contain only INSERT/UPDATE DML;
  // their CREATE TABLE lives in another deployment artifact.  Keep ordinary
  // INSERT-only seed files strict (they still require schemaContext), while
  // update-bearing files use the dedicated token-aware patch converter.
  if (input.dialect === 'mysql' && output.dialect === 'postgresql' && isMysqlPatchSource(source)) {
    const patch = convertMysqlPatch(source, { targetVersion: output.targetVersion, sourceName });
    let parserVersion;
    try { parserVersion = (await (output.targetVersion === 16 ? parse16 : parse18)(patch.sql)).version; }
    catch { throw new ReverseError('TARGET_SQL_SYNTAX_ERROR', '生成的目标 PostgreSQL SQL 未通过对应版本语法解析，未输出文件'); }
    const warnings = [...patch.warnings, { code: 'CROSS_DATABASE_REVIEW_REQUIRED', message: '增量 DML 已完成静态字面量和目标 PostgreSQL 语法校验；目标表字段、约束、字符排序、时区和现有数据未连接数据库核实。' }];
    return {
      sql: patch.sql,
      warnings: [...new Map(warnings.map(warning => [JSON.stringify(warning), warning])).values()],
      summary: patch.summary,
      verification: {
        kind: 'cross-database', semanticEqual: null, syntaxValid: true,
        sourceDialect: input.dialect, sourceVersion: input.targetVersion,
        targetDialect: output.dialect, targetVersion: output.targetVersion,
        sourceParserVersion: patch.verification.parserVersion, parserVersion,
        sourceRoundTrip: patch.verification.sourceRoundTrip, databaseExecuted: false,
      },
    };
  }
  const reversed = await (input.dialect === 'mysql' ? reverseMysqlSql : reverseSql)(source, { targetVersion: input.targetVersion, sourceName, schemaContext: sourceContext, preserveStartingValues: true });
  if (reversed.verification?.semanticEqual !== true) throw new ReverseError('SOURCE_ROUNDTRIP_FAILED', '来源 SQL 未通过同库往返验证，不能继续转换');
  const original = await parseModel(source, input.dialect, input.targetVersion, sourceContext);
  const crossDatabase = input.dialect !== output.dialect;
  const adapted = crossDatabase ? adaptPhp(reversed.php, original.model, input.dialect) : { php: reversed.php, warnings: [] };
  const generated = convertPhp(adapted.php, { dialect: output.dialect, targetVersion: output.targetVersion, sourceName });
  // PostgreSQL has no column-level ON UPDATE clause.  For MySQL timestamp
  // columns we emit a small, deterministic trigger after conversion instead
  // of silently dropping the update-time behaviour from the source schema.
  if (output.dialect === 'postgresql' && adapted.postgresTriggers?.length) {
    generated.sql = appendPostgresTriggers(generated.sql, adapted.postgresTriggers);
  }
  let parserVersion;
  if (crossDatabase && output.dialect === 'postgresql') {
    // 目标仅校验语法，允许生成器已验证的 unsigned/enum CHECK，不要求逆向子集支持它们。
    try { parserVersion = (await (output.targetVersion === 16 ? parse16 : parse18)(generated.sql)).version; }
    catch { throw new ReverseError('TARGET_SQL_SYNTAX_ERROR', '生成的目标 PostgreSQL SQL 未通过对应版本语法解析，未输出文件'); }
  } else {
    const targetContext = crossDatabase && original.model.tables.some(table => table.reference)
      ? await targetSchemaContext(adapted.php, output, sourceName) : sourceContext;
    const target = await parseModel(generated.sql, output.dialect, output.targetVersion, targetContext);
    parserVersion = target.parserVersion;
    if (!crossDatabase) {
      // MySQL dumps may declare child tables and seed rows before their
      // foreign-key parents.  reverseMysqlSql records the exact stable order
      // it had to normalize; compare the source in that order while keeping
      // every other canonical field (including rows, constraints and drops)
      // strict.  Do not generally ignore ordering differences here: only the
      // explicitly reported normalization is allowed to affect comparison.
      const sourceCanonical = normalizeCanonicalOrder(canonical(original.model, input.dialect), reversed.verification?.orderNormalization);
      if (JSON.stringify(sourceCanonical) !== JSON.stringify(canonical(target.model, output.dialect))) {
        throw new ReverseError('TRANSCODE_SEMANTIC_MISMATCH', '同库跨版本的结构、选项或初始化数据发生变化，未输出文件');
      }
    }
  }
  const warnings = [...reversed.warnings, ...adapted.warnings, ...generated.warnings];
  if (crossDatabase) warnings.push({ code: 'CROSS_DATABASE_REVIEW_REQUIRED', message: '跨数据库转换已通过来源往返和目标语法校验；字符排序与唯一值比较、时间范围与时区、类型约束、自增及 DDL 事务行为仍需在目标库审查，不保证数据库语义完全等价。' });
  return {
    sql: generated.sql,
    warnings: [...new Map(warnings.map(warning => [JSON.stringify(warning), warning])).values()],
    summary: reversed.summary,
    verification: {
      kind: crossDatabase ? 'cross-database' : 'same-database', syntaxValid: true, semanticEqual: crossDatabase ? null : true,
      sourceDialect: input.dialect, sourceVersion: input.targetVersion, targetDialect: output.dialect, targetVersion: output.targetVersion,
      sourceParserVersion: original.parserVersion, parserVersion, sourceRoundTrip: reversed.verification, databaseExecuted: false,
    },
  };
}

/**
 * Apply only the ordering changes explicitly recorded by a reverse compiler.
 * Unknown or missing names remain visible to the canonical comparison, so an
 * accidental table/data loss cannot be hidden by the normalization step.
 */
function normalizeCanonicalOrder(value, normalization) {
  if (!normalization || typeof normalization !== 'object') return value;
  let result = value;
  if (Array.isArray(normalization.tables)) {
    const byName = new Map(value.tables.map(table => [table.name, table]));
    const tables = [];
    for (const name of normalization.tables) {
      const table = byName.get(name);
      if (table) { tables.push(table); byName.delete(name); }
      else tables.push(name);
    }
    // Keep names absent from the explicit list in their original order.  They
    // therefore remain observable as an added/removed table in comparison.
    tables.push(...byName.values());
    result = { ...result, tables };
  }
  if (Array.isArray(normalization.drops)) {
    const byName = new Map(value.drops.map(drop => [drop.name, drop]));
    const drops = [];
    for (const name of normalization.drops) {
      const drop = byName.get(name);
      if (drop) { drops.push(drop); byName.delete(name); }
      else drops.push(name);
    }
    // Preserve source drops omitted from the explicit normalization list so a
    // malformed record cannot make a DROP disappear from strict comparison.
    drops.push(...byName.values());
    result = { ...result, drops };
  }
  if (Array.isArray(normalization.dataOrder)) {
    const remaining = new Map();
    for (const name of value.dataOrder) remaining.set(name, (remaining.get(name) ?? 0) + 1);
    const dataOrder = [];
    for (const name of normalization.dataOrder) {
      const count = remaining.get(name) ?? 0;
      // Preserve an unknown normalization entry in the comparison value so a
      // malformed compiler record cannot make a missing source table vanish.
      dataOrder.push(name);
      if (count > 0) remaining.set(name, count - 1);
    }
    for (const name of value.dataOrder) {
      const count = remaining.get(name) ?? 0;
      if (count > 0) { dataOrder.push(name); remaining.set(name, count - 1); }
    }
    result = { ...result, dataOrder };
  }
  return result;
}

/** 仅在内存中建立目标库参考结构；种子数据与任何合成 DDL 都不会成为输出文件内容。 */
async function targetSchemaContext(php, output, sourceName) {
  const edits = [], referenceNames = new Set();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    if (node.kind === 'method' && node.name?.name?.toLowerCase() === 'data') {
      // 不把种子记录用于建表模拟，避免错误重算起点或按空表检查既有外键数据。
      edits.push({ start: node.loc.start.offset, end: node.loc.end.offset, text: '' });
      return;
    }
    if (node.kind === 'call' && node.what?.kind === 'staticlookup' && node.what.offset?.name?.toLowerCase() === 'seed') {
      const name = node.arguments[0]?.value;
      if (typeof name !== 'string') throw new ReverseError('CROSS_DATABASE_ADAPTATION_FAILED', '目标参考结构缺少明确表名');
      referenceNames.add(output.dialect === 'mysql' ? name : name.includes('.') ? name : `public.${name}`);
      edits.push({ start: node.what.offset.loc.start.offset, end: node.what.offset.loc.end.offset, text: 'create' });
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'loc') visit(child);
  };
  visit(phpParser.parseCode(php));
  let schemaPhp = php;
  for (const edit of edits.sort((left, right) => right.start - left.start)) schemaPhp = `${schemaPhp.slice(0, edit.start)}${edit.text}${schemaPhp.slice(edit.end)}`;
  const schema = convertPhp(schemaPhp, { dialect: output.dialect, targetVersion: output.targetVersion, sourceName });
  const { model } = await parseModel(schema.sql, output.dialect, output.targetVersion);
  return new Map(model.tables.filter(table => referenceNames.has(table.name)).map(table => [table.name, {
    table, sequences: (model.sequences ?? []).filter(sequence => sequence.ownedBy?.table === table.name),
    indexes: model.indexes.filter(index => index.table === table.name),
  }]));
}

/** 只编辑已通过往返验证的 PHP 调用节点，不改 SQL 文本、注释或业务字面值。 */
function adaptPhp(php, model, sourceDialect) {
  const mysqlSource = sourceDialect === 'mysql', warnings = [], edits = [], postgresTriggers = [];
  const hasLocalOnUpdate = mysqlSource && model.tables.some(table => !table.reference && table.columns.some(column => column.onUpdate));
  const fail = (code, message, node) => { throw new ReverseError(code, message, node?.loc?.start.line); };
  const namespaceNames = [
    ...model.tables.map(table => table.name), ...model.drops.map(drop => drop.name),
    ...model.tables.flatMap(table => table.constraints.filter(constraint => constraint.kind === 'foreign').map(constraint => constraint.table)),
  ];
  if (namespaceNames.some(name => mysqlSource ? name.includes('.') : !name.startsWith('public.'))) {
    fail('CROSS_DATABASE_NAMESPACE_UNSUPPORTED', '跨库转换暂不自动映射 PostgreSQL schema 与 MySQL database；请先明确对象命名空间映射');
  }
  if (mysqlSource) {
    for (const table of model.tables) for (const column of table.columns.filter(column => column.type.name === 'timestamp')) {
      if (column.default?.kind === 'string' || table.rows.some(row => row.some(field => field.column === column.name && field.value.kind === 'string'))) {
        fail('CROSS_DATABASE_TIMESTAMP_TIMEZONE_REQUIRED', 'MySQL TIMESTAMP 字面值依赖导出会话时区；未指定来源时区，不能推断 PostgreSQL timestamptz 的准确时间点');
      }
    }
  }
  const allowedSequenceDrops = new Set();
  if (!mysqlSource) {
    for (const sequence of model.sequences) {
      const owner = model.tables.find(table => table.name === sequence.ownedBy?.table);
      const column = owner?.columns.find(column => column.name === sequence.ownedBy.column && column.default?.kind === 'nextval' && column.default.value === sequence.name);
      if (!column || sequence.type !== column.type.name) fail('CROSS_DATABASE_SEQUENCE_RANGE', '序列类型与自增字段宽度不一致，MySQL AUTO_INCREMENT 不能保留其独立范围');
      if (!owner.reference) allowedSequenceDrops.add(sequence.name);
    }
    for (const drop of model.drops.filter(drop => drop.kind === 'sequence')) {
      if (!allowedSequenceDrops.has(drop.name)) fail('CROSS_DATABASE_SEQUENCE_DROP_UNSUPPORTED', '不能移除未知或独立序列的 DROP；只支持本文件创建且归属自增主键的序列');
    }
    if (allowedSequenceDrops.size) warnings.push({ code: 'POSTGRES_SEQUENCE_AS_AUTO_INCREMENT', message: '已将归属本表整数主键的 PostgreSQL 序列映射为 MySQL AUTO_INCREMENT，并保留起始值；两者并发分配、显式 ID 写入及重置语义不同。' });
  }
  const ast = phpParser.parseCode(php);
  const warn = (code, message, node) => warnings.push({ code, message, ...(node?.loc?.start.line ? { line: node.loc.start.line } : {}) });
  const removeStatement = node => edits.push({ start: node.loc.start.offset, end: node.loc.end.offset });
  const replaceNode = (node, text) => edits.push({ start: node.loc.start.offset, end: node.loc.end.offset, text });
  const phpString = value => `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

  // MySQL scopes an index name to its table, while PostgreSQL scopes it to
  // the whole schema.  The reverse PHP is deliberately dialect-neutral and
  // therefore retains source names until this cross-dialect adaptation step.
  // Build a deterministic per-table rename map only for names which would
  // collide in PostgreSQL (including a relation-name collision).  Comments
  // are rewritten through the same map so COMMENT ON INDEX still addresses
  // the generated object.
  const indexRename = new Map(), indexRenameWarnings = new Set();
  if (mysqlSource && model.indexes?.length) {
    const counts = new Map();
    for (const index of model.indexes) counts.set(index.name, (counts.get(index.name) ?? 0) + 1);
    const relationNames = new Set(model.tables.map(table => table.name));
    // PostgreSQL puts tables, indexes and sequences in one relation
    // namespace.  Reserve names which the PG compiler creates implicitly so
    // a source index cannot collide with <table>_seq or <table>_pkey either.
    const relationObjects = new Set(relationNames);
    const defaultPrimaryName = table => {
      const label = '_pkey';
      const budget = 63 - Buffer.byteLength(label);
      let prefix = '', bytes = 0;
      for (const character of table) {
        const length = Buffer.byteLength(character);
        if (bytes + length > budget) break;
        prefix += character; bytes += length;
      }
      return `${prefix}${label}`;
    };
    for (const table of model.tables) {
      if (table.columns.some(column => column.auto)) relationObjects.add(`${table.name}_seq`);
      if (table.constraints.some(constraint => constraint.kind === 'primary')) relationObjects.add(defaultPrimaryName(table.name));
    }
    const needsRename = index => (counts.get(index.name) ?? 0) > 1
      || relationNames.has(index.name) || relationObjects.has(index.name) || byteLength(index.name) > 63;
    const byteLength = value => Buffer.byteLength(value, 'utf8');
    const trimBytes = (value, max) => {
      let result = value;
      while (byteLength(result) > max) result = result.slice(0, -1);
      return result;
    };
    const stableName = (table, name, salt = '') => {
      const base = `${table}__${name}`;
      if (!salt && byteLength(base) <= 63) return base;
      const digest = createHash('sha256').update(`${table}\0${name}\0${salt}`).digest('hex').slice(0, 12);
      const suffix = `__${digest}`;
      return `${trimBytes(base, 63 - byteLength(suffix))}${suffix}`;
    };
    // Keep every index that can remain unchanged reserved before assigning a
    // renamed candidate.  This prevents an earlier table__index candidate
    // from colliding with a later source index that already has that name.
    const used = new Set(model.indexes.filter(index => !needsRename(index)).map(index => index.name));
    for (const object of relationObjects) used.add(object);
    for (const index of model.indexes) {
      const key = `${index.table}\0${index.name}`;
      const rename = needsRename(index);
      if (!rename) continue;
      let candidate = stableName(index.table, index.name);
      let salt = 0;
      while (used.has(candidate)) candidate = stableName(index.table, index.name, String(++salt));
      used.add(candidate);
      if (candidate !== index.name) indexRename.set(key, candidate);
    }
  }
  const tableRanges = [];
  const collectTableRanges = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) collectTableRanges(child); return; }
    if (node.kind === 'call' && node.what?.kind === 'staticlookup'
      && node.what.what?.kind === 'name'
      && ['create', 'seed'].includes(node.what.offset?.name?.toLowerCase())
      && node.arguments?.[0]?.kind === 'string' && node.arguments?.[1]?.kind === 'closure') {
      const closure = node.arguments[1];
      tableRanges.push({ start: closure.loc.start.offset, end: closure.loc.end.offset, table: node.arguments[0].value });
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'loc') collectTableRanges(child);
  };
  collectTableRanges(ast);
  const tableAt = offset => tableRanges.find(range => offset >= range.start && offset <= range.end)?.table;
  const indexNameArgument = (node, method) => {
    if (method === 'index' || method === 'uniqueindex') return node.arguments?.[1];
    if (method === 'indexcomment') return node.arguments?.[0];
    return null;
  };
  const adaptIndexName = (node, method) => {
    if (!mysqlSource || !['index', 'uniqueindex', 'indexcomment'].includes(method)) return;
    const argument = indexNameArgument(node, method);
    if (!argument || argument.kind !== 'string') return;
    const table = tableAt(node.loc.start.offset);
    if (!table) return;
    const target = indexRename.get(`${table}\0${argument.value}`);
    if (!target) return;
    replaceNode(argument, phpString(target));
    const warningKey = `${table}\0${argument.value}`;
    if (!indexRenameWarnings.has(warningKey)) {
      indexRenameWarnings.add(warningKey);
      warn('MYSQL_INDEX_NAME_SCOPED_FOR_POSTGRES', `MySQL 索引 ${table}.${argument.value} 按表作用域命名；PostgreSQL 索引名在 schema 内必须全局唯一，已改名为 ${target}，索引注释同步改名。`, node);
    }
  };
  const removeSecondArgument = node => {
    // Reverse output uses a literal length as the second argument for MySQL
    // BIT/BINARY/VARBINARY.  PostgreSQL's boolean/bytea DSL methods have no
    // fixed-width argument; remove the comma and that literal as one edit.
    const first = node.arguments?.[0], second = node.arguments?.[1];
    if (first?.loc?.end?.offset !== undefined && second?.loc?.end?.offset !== undefined) edits.push({ start: first.loc.end.offset, end: second.loc.end.offset });
  };
  const removeModifier = node => {
    // php-parser 将最外层 call 的分号计入位置；保留语句终止符。
    let end = node.loc.end.offset;
    if (php[end - 1] === ';') end--;
    edits.push({ start: node.what.what.loc.end.offset, end });
  };
  const visit = (node, parent) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child, parent); return; }
    if (node.kind === 'call') {
      const method = node.what?.offset?.name?.toLowerCase();
      adaptIndexName(node, method);
      if (mysqlSource && node.what?.kind === 'propertylookup') {
        if (node.what.what.kind === 'variable' && method === 'float') replaceNode(node.what.offset, 'real');
        if (node.what.what.kind === 'variable' && method === 'timestamp') {
          replaceNode(node.what.offset, 'timestampTz');
          warn('MYSQL_TIMESTAMP_AS_TIMESTAMPTZ', 'MySQL TIMESTAMP 已映射为 PostgreSQL timestamp with time zone；请确认源库与目标库的会话时区及应用时间显示规则。', node);
        }
        if (node.what.what.kind === 'variable' && method === 'bit') {
          const length = node.arguments?.[1];
          if (length && (length.kind !== 'number' || !/^1$/.test(String(length.value)))) fail('CROSS_DATABASE_BIT_WIDTH_UNSUPPORTED', 'MySQL BIT 只有 BIT(1) 可静态映射为 PostgreSQL boolean；BIT(n>1) 需要明确的目标整数/位串设计', node);
          replaceNode(node.what.offset, 'boolean');
          removeSecondArgument(node);
          warn('MYSQL_BIT_AS_BOOLEAN', 'MySQL BIT(1) 已映射为 PostgreSQL boolean；0/1 默认值和种子值会输出为 FALSE/TRUE。', node);
        }
        if (node.what.what.kind === 'variable' && ['tinytext', 'mediumtext', 'longtext'].includes(method)) {
          replaceNode(node.what.offset, 'text');
          warn('MYSQL_TEXT_SIZE_OMITTED', `MySQL ${method.toUpperCase()} 已映射为 PostgreSQL text；目标字段不再保留 MySQL 的字节容量上限。`, node);
        }
        if (node.what.what.kind === 'variable' && ['tinyblob', 'blob', 'mediumblob', 'longblob', 'binary', 'varbinary'].includes(method)) {
          replaceNode(node.what.offset, 'binary');
          removeSecondArgument(node);
          warn('MYSQL_BINARY_SIZE_OMITTED', `MySQL ${method.toUpperCase()} 已映射为 PostgreSQL bytea；目标字段不再保留 MySQL 的定长或字节容量上限。`, node);
        }
        if (method === 'usecurrentonupdate') {
          // The source model records the affected table/columns.  Remove only
          // this MySQL-specific modifier from the intermediate DSL; the
          // corresponding PostgreSQL trigger is added to the final document
          // below.  Keeping the call in the PHP would make the PG compiler
          // reject an otherwise valid migration.
          removeModifier(node);
          warn(hasLocalOnUpdate ? 'MYSQL_ON_UPDATE_TRIGGER' : 'MYSQL_ON_UPDATE_REFERENCE', hasLocalOnUpdate
            ? 'MySQL ON UPDATE CURRENT_TIMESTAMP 已转换为 PostgreSQL 行级更新触发器；触发器会在其他字段变化且应用未显式改写该时间字段时更新时间，请确认应用的时间与更新规则。'
            : '引用表的 MySQL ON UPDATE CURRENT_TIMESTAMP 未在本文件创建触发器；目标数据库需确认既有表已具备等价更新规则。', node);
        }
        if (['engine', 'charset', 'collation', 'rowformat'].includes(method)) {
          if (node.what.what.kind === 'variable' && parent?.kind === 'expressionstatement') removeStatement(parent);
          else if (['charset', 'collation'].includes(method) && node.what.what.kind === 'call') removeModifier(node);
          else fail('CROSS_DATABASE_OPTION_UNSUPPORTED', 'MySQL 存储选项不在允许静态移除的调用位置', node);
          warn('MYSQL_STORAGE_OPTION_OMITTED', '目标 PostgreSQL 不使用 MySQL 的引擎、字符集、排序规则或行格式选项；已移除该选项，必须审查目标字符排序及唯一约束的等价性。', node);
        }
      } else if (!mysqlSource && node.what?.kind === 'staticlookup' && ['dropsequence', 'dropsequenceifexists'].includes(method)) {
        const name = node.arguments[0]?.kind === 'string' && node.arguments[0].value;
        const fullName = name && (name.includes('.') ? name : `public.${name}`);
        if (parent?.kind !== 'expressionstatement' || !allowedSequenceDrops.has(fullName)) fail('CROSS_DATABASE_SEQUENCE_DROP_UNSUPPORTED', '序列删除不能安全映射到 MySQL 自增表', node);
        removeStatement(parent);
        warn('POSTGRES_SEQUENCE_DROP_OMITTED', '已移除属于本文件自增主键的 DROP SEQUENCE；MySQL 自增计数随表管理，目标文件不包含独立序列删除操作。', node);
      } else if (!mysqlSource && node.what?.kind === 'propertylookup' && method === 'sequencetype') {
        // 上面的模型已证明序列与列宽一致；保留显式起点，仅去掉 PostgreSQL 专属声明。
        removeModifier(node);
      } else if (!mysqlSource && node.what?.kind === 'propertylookup' && node.what.what.kind === 'variable') {
        if (method === 'real') replaceNode(node.what.offset, 'float');
        if (['timestamp', 'time'].includes(method)) {
          if (method === 'timestamp') replaceNode(node.what.offset, 'dateTime');
          const precision = node.arguments[1];
          if (precision?.kind === 'nullkeyword') replaceNode(precision, '6');
          else if (!precision) edits.push({ start: node.arguments[0].loc.end.offset, end: node.arguments[0].loc.end.offset, text: ', 6' });
          warn('POSTGRES_TEMPORAL_AS_MYSQL', 'PostgreSQL 无时区 timestamp/time 按 MySQL DATETIME/TIME 输出，无显式精度时保留六位小数；目标类型可表示范围与日期运算规则仍需审查。', node);
        }
      }
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'loc') visit(child, node);
  };
  visit(ast);
  let result = php, boundary = php.length;
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    if (edit.start < 0 || edit.end > boundary || edit.start > edit.end) fail('CROSS_DATABASE_ADAPTATION_FAILED', 'PHP 适配节点位置冲突，未输出文件');
    result = `${result.slice(0, edit.start)}${edit.text ?? ''}${result.slice(edit.end)}`;
    boundary = edit.start;
  }
  if (mysqlSource) {
    for (const table of model.tables.filter(table => !table.reference)) {
      const columns = table.columns.filter(column => column.onUpdate).map(column => column.name);
      if (columns.length) postgresTriggers.push({ table: table.name, columns });
    }
  }
  return { php: result, warnings, postgresTriggers };
}

const pgIdentifier = value => `"${String(value).replaceAll('"', '""')}"`;
const pgQualified = name => {
  const parts = String(name).split('.');
  return parts.length === 2 ? `${pgIdentifier(parts[0])}.${pgIdentifier(parts[1])}` : pgIdentifier(name);
};

/** Append trigger DDL inside the generated PostgreSQL transaction. */
function appendPostgresTriggers(sql, triggers) {
  const marker = /\nCOMMIT;\s*$/;
  const statements = triggers.map(({ table, columns }) => {
    const digest = createHash('sha256').update(`${table}\0${columns.join('\0')}`).digest('hex').slice(0, 16);
    const functionName = `__sqlstudio_touch_${digest}`;
    const triggerName = `__sqlstudio_touch_${digest}_trg`;
    const qualifiedTable = pgQualified(table.includes('.') ? table : `public.${table}`);
    const qualifiedFunction = `${pgIdentifier('public')}.${pgIdentifier(functionName)}`;
    const assignments = columns.map(column => `  IF NEW.${pgIdentifier(column)} IS NOT DISTINCT FROM OLD.${pgIdentifier(column)} AND NEW IS DISTINCT FROM OLD THEN\n    NEW.${pgIdentifier(column)} := CURRENT_TIMESTAMP;\n  END IF;`).join('\n');
    return `CREATE OR REPLACE FUNCTION ${qualifiedFunction}()\nRETURNS trigger\nLANGUAGE plpgsql\nAS $sqlstudio$\nBEGIN\n${assignments}\n  RETURN NEW;\nEND;\n$sqlstudio$;\n\nCREATE TRIGGER ${pgIdentifier(triggerName)}\nBEFORE UPDATE ON ${qualifiedTable}\nFOR EACH ROW\nEXECUTE FUNCTION ${qualifiedFunction}();`;
  }).join('\n\n');
  if (!marker.test(sql)) throw new ReverseError('TARGET_SQL_ASSEMBLY_FAILED', '生成的 PostgreSQL SQL 缺少事务结束标记，无法安全加入 ON UPDATE 触发器');
  return sql.replace(marker, `\n\n${statements}\n\nCOMMIT;\n`);
}
