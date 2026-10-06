import MysqlParser from 'node-sql-parser/build/mysql.js';
import { ReverseError } from './sql-model.js';

export const MYSQL_PARSER_VERSION = 'node-sql-parser-5.4.0/mysql+lossless-lexer-1';
const versions = ['5.7', '8.0', '8.4'];
const integerTypes = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'bigint', 'year', 'bit']);
const numericTypes = new Set([...integerTypes, 'decimal', 'float', 'double']);
const parser = new MysqlParser.Parser();

/** 数值始终以十进制文本传递，避免 BIGINT 和 DECIMAL 经 JavaScript Number 舍入。 */
function numberText(value) {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match || !`${match[2]}${match[3] ?? ''}`.length) throw new ReverseError('UNSUPPORTED_SQL_VALUE', '数值不是有限十进制字面量');
  const exponent = Number(match[4] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 10000) throw new ReverseError('UNSUPPORTED_SQL_VALUE', '数值指数超出可验证范围');
  let digits = `${match[2]}${match[3] ?? ''}`, point = match[2].length + exponent;
  if (point < 0) { digits = '0'.repeat(-point) + digits; point = 0; }
  if (point > digits.length) digits += '0'.repeat(point - digits.length);
  const whole = digits.slice(0, point).replace(/^0+/, '') || '0', fraction = digits.slice(point).replace(/0+$/, '');
  return `${match[1] === '-' && (whole !== '0' || fraction) ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** 独立词法层保留字符串转义及精确数字；不依赖第三方 AST 的 number 值。 */
function tokenize(source, noBackslashEscapes = false) {
  const tokens = []; let offset = 0, line = 1;
  const fail = message => { throw new ReverseError('SQL_SYNTAX_ERROR', message, line); };
  while (offset < source.length) {
    const rest = source.slice(offset), start = offset, tokenLine = line;
    if (/\s/.test(source[offset])) { if (source[offset++] === '\n') line++; continue; }
    if (rest.startsWith('#') || /^--(?:\s|$)/.test(rest)) { while (offset < source.length && source[offset] !== '\n') offset++; continue; }
    if (rest.startsWith('/*')) {
      if (/^\/\*[!+]/.test(rest)) throw new ReverseError('UNSUPPORTED_SQL_OPTION', '不支持可执行注释或优化器提示；其内容可能改变 SQL 行为', line);
      const end = source.indexOf('*/', offset + 2); if (end < 0) fail('SQL 注释未结束');
      line += source.slice(offset, end + 2).split('\n').length - 1; offset = end + 2; continue;
    }
    if (source[offset] === '`' || source[offset] === "'" || source[offset] === '"') {
      const quote = source[offset++]; let value = '', closed = false;
      if (quote === '"') throw new ReverseError('UNSUPPORTED_SQL_MODE', '双引号含义取决于 ANSI_QUOTES；请用反引号标识符或单引号字符串', line);
      while (offset < source.length) {
        const char = source[offset++]; if (char === '\n') line++;
        if (char === quote) { if (source[offset] === quote) { value += quote; offset++; } else { closed = true; break; } }
        else if (char === '\\' && quote === "'" && !noBackslashEscapes) {
          if (offset === source.length) fail('SQL 字符串未结束');
          const next = source[offset++]; if (next === '\n') line++;
          value += ({ '0': '\0', b: '\b', n: '\n', r: '\r', t: '\t', Z: '\x1a', '%': '\\%', '_': '\\_' })[next] ?? next;
        } else value += char;
      }
      if (!closed) fail('SQL 引号未结束');
      if (quote === "'" && value.includes('\0')) throw new ReverseError('MYSQL_TEXT_NUL_UNSUPPORTED', '普通文本中的 NUL 不支持可移植转换；二进制零字节请使用 BLOB 与十六进制字面量', tokenLine);
      tokens.push({ kind: quote === '`' ? 'identifier' : 'string', value, raw: source.slice(start, offset), line: tokenLine, start, end: offset }); continue;
    }
    const hex = /^0x([0-9a-f]+)/i.exec(rest);
    if (hex) { offset += hex[0].length; tokens.push({ kind: 'binary', value: hex[1].length % 2 ? `0${hex[1]}` : hex[1], raw: hex[0], line }); continue; }
    const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (numeric) { offset += numeric[0].length; tokens.push({ kind: 'number', value: numeric[0], raw: numeric[0], line }); continue; }
    const word = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(rest);
    if (word) { offset += word[0].length; tokens.push({ kind: 'word', value: word[0], raw: word[0], line, start, end: offset }); continue; }
    if ('(),.;=+-'.includes(source[offset])) { const value = source[offset++]; tokens.push({ kind: 'symbol', value, raw: value, line }); continue; }
    fail('SQL 含不支持的符号或字面量');
  }
  tokens.push({ kind: 'end', value: '', raw: '', line }); return tokens;
}

/** 解析受支持的 MySQL DDL/INSERT 子集；未知选项直接阻止输出，不跳过语句。 */
export function parseMysqlModel(source, targetVersion, { schemaContext } = {}) {
  if (!versions.includes(targetVersion)) throw new ReverseError('UNSUPPORTED_VERSION', 'MySQL 版本必须明确指定为 5.7、8.0 或 8.4');
  if (typeof source !== 'string' || !source.trim()) throw new ReverseError('INVALID_SOURCE', 'SQL 源码不能为空');
  // 只识别本工具的完整保存/恢复包装；一般 SET SQL_MODE 仍由严格语法拒绝。
  const wrapperStart = "SET @sqlstudio_saved_sql_mode = @@SESSION.sql_mode;\nSET SESSION sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'NO_BACKSLASH_ESCAPES', 'NO_AUTO_VALUE_ON_ZERO');";
  const wrapperEnd = 'SET SESSION sql_mode = @sqlstudio_saved_sql_mode;';
  const header = /^(?:\s|--[^\n]*\n)*/.exec(source)[0], body = source.slice(header.length);
  const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = new RegExp(`^${wrapperStart.split('\n').map(escapePattern).join('\\r?\\n')}`).exec(body)?.[0];
  const wrapped = Boolean(prefix) && body.trimEnd().endsWith(wrapperEnd);
  // 仅移除已验证的包装行；保留 SQL 字面量内实际 CR/LF 字节。
  if (wrapped) source = `${header}${prefix.replace(/[^\r\n]/g, '')}${body.slice(prefix.length, body.lastIndexOf(wrapperEnd))}`;
  const tokens = tokenize(source, wrapped); let cursor = 0;
  const peek = () => tokens[cursor], is = text => peek().kind !== 'string' && peek().kind !== 'identifier' && peek().value.toUpperCase() === text;
  const take = text => { if (!is(text)) return false; cursor++; return true; };
  const fail = (code, message) => { throw new ReverseError(code, message, peek().line); };
  const expect = text => { if (!take(text)) fail('SQL_SYNTAX_ERROR', `此处需要 ${text}`); };
  const identifier = () => { const token = peek(); if (!['word', 'identifier'].includes(token.kind)) fail('UNSUPPORTED_SQL_NAME', '此处需要明确的对象名称'); cursor++; if (!token.value || token.value.includes('\0') || token.value.includes('.')) fail('UNSUPPORTED_SQL_NAME', '名称不能包含空值、NUL 或点号'); return token.value; };
  const name = () => { const first = identifier(); return take('.') ? `${first}.${identifier()}` : first; };
  const text = () => { if (peek().kind !== 'string') fail('UNSUPPORTED_SQL_VALUE', '此处需要单引号字符串'); return tokens[cursor++].value; };
  const positive = () => { if (peek().kind !== 'number' || !/^\d+$/.test(peek().value)) fail('UNSUPPORTED_SQL_OPTION', '选项需要正整数字面量'); return BigInt(tokens[cursor++].value).toString(); };
  const scalar = () => {
    if (peek().kind === 'binary') return { kind: 'binary', value: tokens[cursor++].value.toLowerCase() };
    if (peek().kind === 'string') return { kind: 'string', value: text() };
    if (take('NULL')) return { kind: 'null' };
    if (take('TRUE')) return { kind: 'number', value: '1' };
    if (take('FALSE')) return { kind: 'number', value: '0' };
    if (is('B') && tokens[cursor + 1]?.kind === 'string' && peek().end === tokens[cursor + 1].start) { cursor++; const bits = text(); if (!/^[01]+$/.test(bits)) fail('UNSUPPORTED_SQL_VALUE', 'BIT 字面量无效'); return { kind: 'number', value: BigInt(`0b${bits}`).toString() }; }
    if (is('X') && tokens[cursor + 1]?.kind === 'string' && peek().end === tokens[cursor + 1].start) { cursor++; const hex = text(); if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) fail('UNSUPPORTED_SQL_VALUE', '二进制字面量无效'); return { kind: 'binary', value: hex.toLowerCase() }; }
    const sign = take('-') ? '-' : take('+') ? '+' : '';
    if (peek().kind !== 'number') fail('UNSUPPORTED_SQL_VALUE', '只支持静态字符串、数字、布尔或 NULL 字面量');
    const raw = sign + tokens[cursor++].value;
    // MySQL 的 e/E 字面量属于近似值，不能展开为精确 DECIMAL 字面量。
    return /e/i.test(raw) ? { kind: 'number', value: raw.toLowerCase().replace(/^\+/, ''), approximate: true } : { kind: 'number', value: numberText(raw) };
  };
  const current = precision => {
    expect('CURRENT_TIMESTAMP');
    let value = 0; if (take('(')) { value = Number(positive()); expect(')'); }
    if (value !== precision) fail('UNSUPPORTED_SQL_VALUE', 'CURRENT_TIMESTAMP 精度必须与字段精度一致');
    return { kind: 'current_timestamp' };
  };
  const columns = (directions = false) => {
    expect('('); const result = [];
    do { const value = { name: identifier(), direction: 'asc' }; if (take('DESC')) value.direction = 'desc'; else take('ASC'); if (!directions && value.direction === 'desc') fail('UNSUPPORTED_SQL_CONSTRAINT', '主键或约束列不支持 DESC'); if (value.direction === 'desc' && targetVersion === '5.7') fail('UNSUPPORTED_VERSION_FEATURE', 'MySQL 5.7 不支持真实降序索引'); result.push(value); } while (take(','));
    expect(')'); if (new Set(result.map(value => value.name)).size !== result.length) fail('UNSUPPORTED_SQL_CONSTRAINT', '索引或约束重复引用字段'); return result;
  };
  // `controls`/`insertBatches` are deliberately kept outside the canonical
  // schema.  Navicat exports wrap each table in BEGIN/COMMIT and temporarily
  // disable FOREIGN_KEY_CHECKS; those controls are import hints rather than
  // table semantics.  INSERT IGNORE, however, is retained as per-batch
  // metadata so a cross-dialect caller can choose an explicit conflict policy.
  const model = { tables: [], indexes: [], drops: [], dataOrder: [], controls: [], insertBatches: [] }, tables = new Map(), warnings = [];
  const ownerOf = tableName => { const owner = tables.get(tableName); if (!owner || owner.reference) fail('UNSUPPORTED_LIFECYCLE', 'DDL 语句引用的表必须已在本文件创建；外部结构只可用于 INSERT 数据校验'); return owner; };
  const insertOwner = tableName => {
    if (tables.has(tableName)) return tables.get(tableName);
    let context;
    try { context = schemaContext?.get(tableName); }
    catch (error) { if (error instanceof ReverseError && !error.line) error.line = peek().line; throw error; }
    if (!context) fail('UNRESOLVED_SQL_TABLE', `INSERT 引用的表 ${tableName} 缺少结构；请同时选入包含对应 CREATE TABLE 的结构 SQL 文件`);
    if (context.table?.name !== tableName || context.table.reference) fail('INVALID_SCHEMA_CONTEXT', 'INSERT 的结构上下文必须来自同名 CREATE TABLE');
    if (model.drops.some(drop => drop.name === tableName)) fail('UNSUPPORTED_LIFECYCLE', '不能先删除外部引用表，再使用结构参考插入数据');
    const owner = structuredClone({ ...context.table, rows: [], insertBatches: [], insertIgnore: undefined }); owner.reference = true;
    model.indexes.push(...structuredClone((context.indexes ?? []).filter(index => index.table === tableName)));
    tables.set(tableName, owner); model.tables.push(owner); return owner;
  };
  const collation = () => { const value = identifier().toLowerCase(); if (targetVersion === '5.7' && value.includes('_0900_')) fail('UNSUPPORTED_VERSION_FEATURE', 'MySQL 5.7 不支持 0900 排序规则'); return value; };
  const action = () => { if (take('CASCADE')) return 'CASCADE'; if (take('RESTRICT')) return 'RESTRICT'; if (take('NO')) { expect('ACTION'); return 'RESTRICT'; } if (take('SET')) { expect('NULL'); return 'SET NULL'; } fail('UNSUPPORTED_SQL_CONSTRAINT', '外键动作不受支持'); };
  const indexOptions = index => {
    if (take('USING')) { expect('BTREE'); }
    if (take('COMMENT')) index.comment = text();
    return index;
  };
  const definition = owner => {
    let constraintName = null;
    if (take('CONSTRAINT')) constraintName = identifier();
    if (take('PRIMARY')) {
      expect('KEY'); if (take('USING')) expect('BTREE');
      const names = columns().map(value => value.name);
      // Navicat emits both `PRIMARY KEY USING BTREE (...)` and the more
      // common `PRIMARY KEY (...) USING BTREE`; BTREE is MySQL's default and
      // carries no portable schema information, but accepting either form is
      // necessary for lossless parsing of real exports.
      if (take('USING')) expect('BTREE');
      if (constraintName) fail('UNSUPPORTED_SQL_CONSTRAINT', 'MySQL 主键名称固定为 PRIMARY，请移除自定义 CONSTRAINT 名称');
      owner.constraints.push({ kind: 'primary', columns: names }); return;
    }
    if (take('FOREIGN')) {
      expect('KEY'); if (!is('(')) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键索引名称不能无损表达，请使用 CONSTRAINT 名称');
      const names = columns().map(value => value.name); expect('REFERENCES');
      const table = name(), references = columns().map(value => value.name); let onDelete = 'RESTRICT', onUpdate = 'RESTRICT'; const seen = new Set();
      while (take('ON')) { const kind = take('DELETE') ? 'delete' : take('UPDATE') ? 'update' : null; if (!kind || seen.has(kind)) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键动作重复或不受支持'); seen.add(kind); if (kind === 'delete') onDelete = action(); else onUpdate = action(); }
      if (!constraintName) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键必须明确指定 CONSTRAINT 名称，避免数据库自动命名改变');
      // A Navicat dump normally has FOREIGN_KEY_CHECKS=0 and is free to emit
      // a child table before its parent.  Defer that one ordering check until
      // the complete file has been read; without the dump control, retain the
      // strict parent-first contract used by hand-written migration SQL.
      if (table !== owner.name && !tables.has(table) && !dumpMode) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键引用表必须先创建');
      owner.constraints.push({ kind: 'foreign', name: constraintName, columns: names, table, references, onDelete, onUpdate }); return;
    }
    const unique = take('UNIQUE');
    if (unique || is('KEY') || is('INDEX')) {
      if (!take('KEY')) take('INDEX');
      const indexName = !is('(') && !is('USING') ? identifier() : constraintName;
      if (take('USING')) expect('BTREE');
      const values = columns(true), index = { table: owner.name, name: indexName ?? values[0].name, unique, columns: values, comment: null };
      if (constraintName && indexName && constraintName !== indexName) fail('UNSUPPORTED_SQL_CONSTRAINT', '约束名与索引名不同，不能无损表达');
      model.indexes.push(indexOptions(index)); return;
    }
    if (constraintName) fail('UNSUPPORTED_SQL_CONSTRAINT', '不支持该 CONSTRAINT 类型');
    const columnName = identifier(); let typeName = identifier().toLowerCase();
    typeName = ({ integer: 'int', numeric: 'decimal', dec: 'decimal', bool: 'tinyint', boolean: 'tinyint', real: 'double' })[typeName] ?? typeName;
    const supported = [...numericTypes, 'char', 'varchar', 'binary', 'varbinary', 'tinytext', 'text', 'mediumtext', 'longtext', 'tinyblob', 'blob', 'mediumblob', 'longblob', 'timestamp', 'datetime', 'date', 'time', 'json', 'enum'];
    if (!supported.includes(typeName)) fail('UNSUPPORTED_SQL_TYPE', `不支持 MySQL 类型 ${typeName}`);
    if (typeName === 'double') take('PRECISION');
    let modifiers = [], allowed;
    if (take('(')) { if (typeName === 'enum') { allowed = []; do { allowed.push(text()); } while (take(',')); } else { do { modifiers.push(positive()); } while (take(',')); } expect(')'); }
    if (integerTypes.has(typeName) && !['bit', 'year'].includes(typeName)) { if (modifiers.length > 1) fail('UNSUPPORTED_SQL_TYPE', '整数显示宽度无效'); modifiers = []; }
    else if (typeName === 'year') { if (modifiers.length && modifiers[0] !== '4') fail('UNSUPPORTED_SQL_TYPE', '仅支持 YEAR(4)'); modifiers = []; }
    else if (typeName === 'decimal') { if (!modifiers.length) modifiers = ['10', '0']; else if (modifiers.length === 1) modifiers.push('0'); if (modifiers.length !== 2) fail('UNSUPPORTED_SQL_TYPE', 'DECIMAL 精度无效'); }
    else if (['timestamp', 'datetime', 'time'].includes(typeName)) { if (!modifiers.length) modifiers = ['0']; if (modifiers.length !== 1 || Number(modifiers[0]) > 6) fail('UNSUPPORTED_SQL_TYPE', '时间精度必须为 0–6'); }
    else if (['char', 'binary', 'bit'].includes(typeName)) { if (!modifiers.length) modifiers = ['1']; if (modifiers.length !== 1) fail('UNSUPPORTED_SQL_TYPE', '类型长度无效'); }
    else if (['varchar', 'varbinary'].includes(typeName)) { if (modifiers.length !== 1) fail('UNSUPPORTED_SQL_TYPE', '类型必须提供长度'); }
    else if (modifiers.length) fail('UNSUPPORTED_SQL_TYPE', '该类型的参数目前不能无损表达');
    if (typeName === 'enum' && !allowed?.length) fail('UNSUPPORTED_SQL_TYPE', 'ENUM 必须提供枚举值');
    const column = { name: columnName, type: { name: typeName, modifiers, ...(allowed ? { allowed } : {}) }, unsigned: false, nullable: true, auto: false, comment: null, charset: null, collation: null, onUpdate: false };
    const seen = new Set();
    while (!is(',') && !is(')') && peek().kind !== 'end') {
      const key = peek().value.toUpperCase(); if (seen.has(key)) fail('UNSUPPORTED_SQL_OPTION', '字段选项重复'); seen.add(key);
      if (take('UNSIGNED')) { if (!numericTypes.has(typeName)) fail('UNSUPPORTED_SQL_TYPE', 'UNSIGNED 仅支持数值类型'); column.unsigned = true; }
      else if (take('NOT')) { expect('NULL'); column.nullable = false; }
      else if (take('NULL')) column.nullable = true;
      else if (take('DEFAULT')) column.default = is('CURRENT_TIMESTAMP') ? current(Number(modifiers[0] ?? 0)) : scalar();
      else if (take('AUTO_INCREMENT')) { column.auto = true; column.nullable = false; }
      else if (take('COMMENT')) column.comment = text();
      else if (take('CHARACTER')) { expect('SET'); column.charset = identifier().toLowerCase(); }
      else if (take('CHARSET')) column.charset = identifier().toLowerCase();
      else if (take('COLLATE')) column.collation = collation();
      else if (take('ON')) { expect('UPDATE'); current(Number(modifiers[0] ?? 0)); column.onUpdate = true; }
      else if (take('PRIMARY')) { expect('KEY'); owner.constraints.push({ kind: 'primary', columns: [columnName] }); column.nullable = false; }
      else if (take('UNIQUE')) { take('KEY'); model.indexes.push({ table: owner.name, name: columnName, unique: true, columns: [{ name: columnName, direction: 'asc' }], comment: null }); }
      else fail('UNSUPPORTED_SQL_OPTION', '字段包含不支持的选项');
    }
    if ((typeName.includes('text') || typeName.includes('blob') || typeName === 'json') && column.default && column.default.kind !== 'null') fail('UNSUPPORTED_VERSION_FEATURE', 'TEXT/BLOB/JSON 非 NULL 默认值需要精确补丁版本，目前不支持');
    if (targetVersion === '5.7' && typeName === 'timestamp' && !(column.nullable && seen.has('NULL') || !column.nullable && seen.has('NOT') && seen.has('DEFAULT'))) fail('MYSQL_IMPLICIT_TIMESTAMP', 'MySQL 5.7 TIMESTAMP 必须显式 NULL，或显式 NOT NULL 且提供 DEFAULT，避免依赖服务器隐式时间戳规则');
    if (column.default?.kind === 'current_timestamp' && !['timestamp', 'datetime'].includes(typeName) || column.onUpdate && !['timestamp', 'datetime'].includes(typeName)) fail('UNSUPPORTED_SQL_TYPE', 'CURRENT_TIMESTAMP 只支持 TIMESTAMP/DATETIME');
    if (column.auto && !integerTypes.has(typeName)) fail('UNSUPPORTED_SQL_TYPE', '自增字段必须为整数类型');
    owner.columns.push(column);
  };
  let hasSeed = false, dumpMode = false, transactionDepth = 0;
  // FOREIGN_KEY_CHECKS is a session switch, not a permanent dump marker.  A
  // valid Navicat wrapper must open the relaxed ordering window with `0` and
  // close it with `1`; otherwise child-first DDL/data ordering would remain
  // enabled after the source has supposedly restored checks.
  let foreignKeyChecksDisabledAt = null;
  let warnedForeignChecks = false, warnedTransaction = false;
  while (peek().kind !== 'end') {
    if (take(';')) continue;
    const start = cursor;
    if (take('SET')) {
      if (take('NAMES')) {
        const encoding = identifier().toLowerCase(); if (encoding !== 'utf8mb4') fail('UNSUPPORTED_SQL_OPTION', '仅支持 SET NAMES utf8mb4 的 UTF-8 输入契约');
        if (is('COLLATE')) fail('UNSUPPORTED_SQL_OPTION', 'SET NAMES COLLATE 会改变连接语义，目前不支持');
      } else if (take('FOREIGN_KEY_CHECKS')) {
        // Navicat disables FK checks around a dump so tables may be created
        // in dependency order rather than parent-first.  The generated
        // migration creates every table before its constraints are applied,
        // so the session toggle itself has no portable output.  Keep a
        // diagnostic record instead of treating it as SET NAMES and failing
        // with the misleading "此处需要 NAMES" message.
        expect('='); const flag = peek(); const value = scalar();
        if (flag.kind !== 'number' || !['0', '1'].includes(flag.value) || value.kind !== 'number') fail('UNSUPPORTED_SQL_OPTION', 'FOREIGN_KEY_CHECKS 只支持字面量 0 或 1');
        const line = tokens[start].line;
        if (value.value === '0') {
          if (dumpMode) throw new ReverseError('UNSUPPORTED_LIFECYCLE', 'FOREIGN_KEY_CHECKS 已为 0，不能重复关闭；需要先恢复为 1', line);
          dumpMode = true;
          foreignKeyChecksDisabledAt = line;
        } else {
          if (!dumpMode) throw new ReverseError('UNSUPPORTED_LIFECYCLE', 'FOREIGN_KEY_CHECKS = 1 没有匹配的 FOREIGN_KEY_CHECKS = 0', line);
          dumpMode = false;
          foreignKeyChecksDisabledAt = null;
        }
        model.controls.push({ kind: 'foreign_key_checks', value: value.value, line });
        if (!warnedForeignChecks) {
          warnings.push({ code: 'MYSQL_FOREIGN_KEY_CHECKS_IGNORED', message: '导出文件的 FOREIGN_KEY_CHECKS 会话开关不写入迁移；目标迁移会先创建完整表结构再写入约束', line });
          warnedForeignChecks = true;
        }
      } else {
        fail('SQL_SYNTAX_ERROR', 'SET 仅支持 NAMES utf8mb4 或 FOREIGN_KEY_CHECKS = 0/1');
      }
    } else if (take('BEGIN') || take('START')) {
      if (tokens[start].value.toUpperCase() === 'START') expect('TRANSACTION');
      if (transactionDepth) fail('UNSUPPORTED_SQL_OPTION', '不支持嵌套事务包装');
      transactionDepth = 1;
      model.controls.push({ kind: 'transaction', action: 'begin', line: tokens[start].line });
      if (!warnedTransaction) {
        warnings.push({ code: 'MYSQL_TRANSACTION_IGNORED', message: '导出文件的事务包装不写入迁移；迁移执行事务由目标运行时管理', line: tokens[start].line });
        warnedTransaction = true;
      }
    } else if (take('COMMIT')) {
      if (!transactionDepth) fail('SQL_SYNTAX_ERROR', 'COMMIT 没有匹配的 BEGIN');
      transactionDepth = 0;
      model.controls.push({ kind: 'transaction', action: 'commit', line: tokens[start].line });
    } else if (take('DROP')) {
      expect('TABLE'); let ifExists = false; if (take('IF')) { expect('EXISTS'); ifExists = true; }
      const table = name();
      if (!dumpMode && (model.tables.length || hasSeed)) fail('UNSUPPORTED_LIFECYCLE', 'DROP TABLE 必须在全部建表和初始化数据之前');
      if (tables.has(table)) fail('UNSUPPORTED_LIFECYCLE', '不能删除已在当前文件解析的表；请将 DROP 放在该表 CREATE 前');
      if (model.drops.some(drop => drop.name === table)) fail('UNSUPPORTED_LIFECYCLE', '同一文件不能重复删除同一张表');
      model.drops.push({ kind: 'table', name: table, ifExists });
      if (is(',')) fail('UNSUPPORTED_LIFECYCLE', '多表 DROP 的原子性不能表示为独立 Schema::drop，请逐条提供删除语句');
    } else if (take('CREATE')) {
      const unique = take('UNIQUE');
      if (take('INDEX')) {
        const indexName = identifier(); if (take('USING')) expect('BTREE'); expect('ON'); const table = name(); const owner = ownerOf(table);
        if (hasSeed) fail('UNSUPPORTED_LIFECYCLE', '初始化数据后的索引创建不能提前执行');
        const index = { table: owner.name, name: indexName, unique, columns: columns(true), comment: null }; model.indexes.push(indexOptions(index));
      } else {
        if (unique) fail('SQL_SYNTAX_ERROR', 'UNIQUE 后需要 INDEX'); expect('TABLE');
        if (hasSeed && !dumpMode) fail('UNSUPPORTED_LIFECYCLE', '所有建表操作必须在初始化数据之前');
        const table = name(); if (tables.has(table)) fail('UNSUPPORTED_LIFECYCLE', '同一文件重复建表');
        const owner = { name: table, columns: [], constraints: [], rows: [], insertBatches: [], options: { engine: 'InnoDB' }, comment: null, autoIncrement: null };
        expect('('); do { definition(owner); } while (take(',')); expect(')');
        const seen = new Set();
        while (!is(';') && peek().kind !== 'end') {
          take(','); take('DEFAULT'); const option = identifier().toUpperCase(); if (seen.has(option)) fail('UNSUPPORTED_SQL_OPTION', '表选项重复'); seen.add(option); take('=');
          if (option === 'ENGINE') { const engine = identifier().toUpperCase(); if (engine !== 'INNODB') fail('UNSUPPORTED_SQL_OPTION', '当前只支持 InnoDB 引擎'); owner.options.engine = 'InnoDB'; }
          else if (option === 'AUTO_INCREMENT') owner.autoIncrement = positive();
          else if (option === 'CHARSET') owner.options.charset = identifier().toLowerCase();
          else if (option === 'CHARACTER') { expect('SET'); take('='); owner.options.charset = identifier().toLowerCase(); }
          else if (option === 'COLLATE') owner.options.collation = collation();
          else if (option === 'ROW_FORMAT') owner.options.rowFormat = identifier().toUpperCase();
          else if (option === 'COMMENT') owner.comment = text();
          else fail('UNSUPPORTED_SQL_OPTION', `不支持表选项 ${option}`);
        }
        if (!owner.columns.length || new Set(owner.columns.map(column => column.name)).size !== owner.columns.length) fail('UNSUPPORTED_SQL_NAME', '表必须有字段且字段名不能重复');
        const primary = owner.constraints.filter(constraint => constraint.kind === 'primary'); if (primary.length > 1) fail('UNSUPPORTED_SQL_CONSTRAINT', '重复主键');
        for (const columnName of primary[0]?.columns ?? []) { const column = owner.columns.find(column => column.name === columnName); if (!column) fail('UNSUPPORTED_SQL_CONSTRAINT', '主键字段不存在'); column.nullable = false; }
        const auto = owner.columns.filter(column => column.auto);
        if (auto.length > 1 || auto.length && (auto[0].name !== 'id' || primary.length !== 1 || primary[0].columns.length !== 1 || primary[0].columns[0] !== 'id')) fail('UNSUPPORTED_SQL_CONSTRAINT', '当前自增字段必须为 id 单字段整数主键');
        if (owner.autoIncrement !== null && !auto.length) fail('UNSUPPORTED_SQL_OPTION', 'AUTO_INCREMENT 表选项需要自增字段');
        for (const column of owner.columns) if (column.auto && column.default !== undefined) fail('UNSUPPORTED_SQL_OPTION', '自增字段不能同时有显式 DEFAULT');
        if (!seen.has('ENGINE')) warnings.push({ code: 'MYSQL_DEFAULT_ENGINE_ASSUMED', message: `表 ${owner.name} 未声明 ENGINE，按本工具的 InnoDB 契约转换；请确认原环境默认引擎`, line: tokens[start].line });
        model.tables.push(owner); tables.set(table, owner);
      }
    } else if (take('ALTER')) {
      expect('TABLE'); const owner = ownerOf(name()); if (hasSeed) fail('UNSUPPORTED_LIFECYCLE', '数据后的 ALTER TABLE 不能提前执行'); expect('ADD'); definition(owner);
    } else if (take('INSERT')) {
      // INSERT IGNORE is common in incremental seed/upgrade dumps. Keep the
      // per-statement policy instead of silently turning it into a regular
      // INSERT; target dialects can map it to an explicit conflict clause and
      // the PHP reverse DSL can preserve it with ignoreSeed().
      const ignore = take('IGNORE');
      expect('INTO'); const owner = insertOwner(name()); hasSeed = true;
      if (model.dataOrder.at(-1) !== owner.name) { if (model.dataOrder.includes(owner.name)) fail('UNSUPPORTED_LIFECYCLE', '不支持交错写回先前表的初始化数据'); model.dataOrder.push(owner.name); }
      const names = is('(') ? columns().map(value => value.name) : owner.columns.map(column => column.name);
      if (names.some(name => !owner.columns.some(column => column.name === name))) fail('UNSUPPORTED_SQL_VALUE', 'INSERT 字段不在建表结构中');
      expect('VALUES');
      const batch = { table: owner.name, ignore, start: owner.rows.length, count: 0, line: tokens[start].line };
      do { expect('('); const values = []; do { values.push(scalar()); } while (take(',')); expect(')'); if (values.length !== names.length) fail('UNSUPPORTED_SQL_VALUE', 'INSERT 字段和值的数量不一致'); owner.rows.push(names.map((column, index) => ({ column, value: values[index] }))); batch.count++; } while (take(','));
      owner.insertBatches ??= [];
      if (owner.insertIgnore !== undefined && owner.insertIgnore !== ignore) fail('UNSUPPORTED_SQL_VALUE', '同一张表不能混用 INSERT 与 INSERT IGNORE；请拆分为独立文件或统一冲突策略');
      owner.insertIgnore = ignore;
      owner.insertBatches.push({ ignore: batch.ignore, start: batch.start, count: batch.count, line: batch.line });
      model.insertBatches.push(batch);
      if (ignore) warnings.push({ code: 'MYSQL_INSERT_IGNORE', message: `INSERT IGNORE ${owner.name} 的冲突忽略策略已保留为批次元数据；目标方言需显式映射`, line: batch.line });
    } else fail('UNSUPPORTED_SQL_STATEMENT', '仅支持明确的 CREATE/DROP/INDEX/ALTER ADD/INSERT [IGNORE] VALUES、SET NAMES/FOREIGN_KEY_CHECKS 及事务包装');
    if (!take(';') && peek().kind !== 'end') fail('UNSUPPORTED_SQL_OPTION', '语句包含不支持的尾部选项');
    // Session controls and transaction wrappers are intentionally handled by
    // the lossless grammar above; node-sql-parser validates DDL/DML only.
    const controlStatement = ['SET', 'BEGIN', 'START', 'COMMIT'].includes(tokens[start].value.toUpperCase());
    if (!controlStatement) {
      const statementTokens = tokens.slice(start, cursor);
      // 上游无法配置 NO_BACKSLASH_ESCAPES；此模式下使用已严格解析的 token 验证结构。
      const compatibleStatement = statementTokens.map((token, index) => {
        const raw = wrapped && token.kind === 'string' ? `'${token.value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'` : token.raw;
        const previous = statementTokens[index - 1], adjacentLiteral = previous?.kind === 'word' && /^[bx]$/i.test(previous.value) && token.kind === 'string' && previous.end === token.start;
        return `${index && !adjacentLiteral ? ' ' : ''}${raw}`;
      }).join('');
      try { parser.astify(compatibleStatement); } catch { fail('SQL_SYNTAX_ERROR', 'MySQL 语法校验失败，请检查该语句'); }
    }
  }
  if (transactionDepth) fail('SQL_SYNTAX_ERROR', 'BEGIN 没有匹配的 COMMIT');
  if (dumpMode) throw new ReverseError('UNSUPPORTED_LIFECYCLE', 'FOREIGN_KEY_CHECKS = 0 没有匹配的 FOREIGN_KEY_CHECKS = 1', foreignKeyChecksDisabledAt);
  if (!model.tables.length) fail('INVALID_SOURCE', 'SQL 中必须至少包含一张可转换的表');
  // Foreign-key targets may be declared later in a dump when checks are
  // disabled.  Validate the completed catalog now so a typo cannot be
  // silently carried into generated SQL.
  for (const owner of model.tables) for (const constraint of owner.constraints.filter(value => value.kind === 'foreign')) {
    const target = tables.get(constraint.table);
    if (!target || target.reference) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键引用表必须在当前文件声明；外部结构只可用于 INSERT 数据校验');
    if (constraint.columns.length !== constraint.references.length) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键字段与引用字段数量不一致');
    for (const column of constraint.columns) if (!owner.columns.some(value => value.name === column)) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键字段不存在');
    for (const column of constraint.references) if (!target.columns.some(value => value.name === column)) fail('UNSUPPORTED_SQL_CONSTRAINT', '外键引用字段不存在');
  }
  for (const owner of model.tables) {
    // Make the policy explicit for tables without data as well, so a
    // generated round-trip has a stable canonical shape.
    owner.insertIgnore ??= false;
    owner.insertBatches ??= [];
    const primary = owner.constraints.filter(constraint => constraint.kind === 'primary');
    if (primary.length > 1) fail('UNSUPPORTED_SQL_CONSTRAINT', '同一表不能重复声明主键');
    for (const name of primary[0]?.columns ?? []) {
      const column = owner.columns.find(column => column.name === name);
      if (!column) fail('UNSUPPORTED_SQL_CONSTRAINT', '主键引用了不存在的字段'); column.nullable = false;
    }
    for (const column of owner.columns) if (['binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob'].includes(column.type.name)) {
      const binary = value => value?.kind === 'string' ? { kind: 'binary', value: Buffer.from(value.value, 'utf8').toString('hex') } : value;
      if (column.default !== undefined) column.default = binary(column.default);
      for (const row of owner.rows) for (const field of row) if (field.column === column.name) field.value = binary(field.value);
    }
    for (const index of model.indexes.filter(index => index.table === owner.name)) if (index.columns.some(value => !owner.columns.some(column => column.name === value.name))) fail('UNSUPPORTED_SQL_CONSTRAINT', '索引引用了不存在的字段');
    const auto = owner.columns.find(column => column.auto);
    if (auto) {
      let next = BigInt(owner.autoIncrement ?? '1');
      for (const row of owner.rows) {
        const value = row.find(field => field.column === auto.name)?.value;
        if (!value || !['number', 'string'].includes(value.kind) || !/^\d+$/.test(value.value) || !wrapped && BigInt(value.value) === 0n) fail('UNSUPPORTED_SQL_VALUE', '自增种子必须包含明确的正整数 id；零值只接受本工具完整 NO_AUTO_VALUE_ON_ZERO 包装，避免隐式分配改变语义');
        if (BigInt(value.value) >= next) next = BigInt(value.value) + 1n;
      }
      owner.autoIncrement = next.toString();
    }
  }
  return { model, parserVersion: MYSQL_PARSER_VERSION, warnings };
}

/** 比较实际可表示的结构和每行数据；仅归一化 MySQL 等价的默认值与数字文本。 */
export function canonicalMysqlModel(model) {
  const typed = (value, column) => {
    if (value === undefined || value.kind === 'null') return value;
    if (value.approximate) return value;
    if (numericTypes.has(column.type.name) && ['number', 'string'].includes(value.kind)) return { kind: 'number', value: numberText(value.value) };
    return value;
  };
  return {
    tables: model.tables.map(owner => {
      // Batch boundaries and source line numbers are diagnostics only.  The
      // conflict policy is canonicalized through insertIgnore so compilers
      // may emit one INSERT per row without creating a false mismatch.
      const { insertBatches: _insertBatches, ...canonicalOwner } = owner;
      return { ...canonicalOwner,
      options: Object.fromEntries(Object.entries(owner.options).sort(([left], [right]) => left.localeCompare(right))),
      columns: owner.columns.map(column => ({ ...column, default: column.default === undefined && column.nullable ? { kind: 'null' } : typed(column.default, column) })),
      constraints: [...owner.constraints].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
      rows: owner.rows.map(row => row.map(field => ({ ...field, value: typed(field.value, owner.columns.find(column => column.name === field.column)) }))),
      };
    }),
    indexes: [...model.indexes].sort((left, right) => `${left.table}.${left.name}`.localeCompare(`${right.table}.${right.name}`)),
    drops: model.drops, dataOrder: model.dataOrder,
  };
}
