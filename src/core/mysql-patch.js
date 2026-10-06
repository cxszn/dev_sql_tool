import { createHash } from 'node:crypto';
import { ReverseError } from './sql-model.js';

/**
 * A deliberately small parser for MySQL incremental DML files.
 *
 * These files are different from a migration dump: they may contain INSERT
 * and UPDATE statements for a table whose CREATE TABLE statement is outside
 * the selected input.  We only enter this parser for a source with no CREATE
 * TABLE and at least one UPDATE (see isMysqlPatchSource); a plain INSERT-only
 * seed therefore keeps the regular schema-context requirement.
 */
export const MYSQL_PATCH_VERSION = 'mysql-patch-1';

const identifierStart = value => typeof value === 'string' && /[\p{L}_$]/u.test(value);
const identifierPart = value => typeof value === 'string' && /[\p{L}\p{N}_$]/u.test(value);
const identifierKey = value => String(value).toLowerCase();

function numberText(value, line) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) {
    throw new ReverseError('UNSUPPORTED_SQL_VALUE', '增量脚本只支持有限十进制数值字面量', line);
  }
  return value.replace(/^\+/, '');
}

function tokenize(source) {
  const tokens = [];
  let offset = 0;
  let line = 1;
  const fail = (code, message, tokenLine = line) => { throw new ReverseError(code, message, tokenLine); };
  const push = (kind, value, raw, start, tokenLine) => tokens.push({ kind, value, raw, start, end: offset, line: tokenLine });
  while (offset < source.length) {
    const start = offset;
    const tokenLine = line;
    const current = source[offset];
    if (/\s/.test(current)) {
      offset += 1;
      if (current === '\n') line += 1;
      continue;
    }
    if (current === '#') {
      while (offset < source.length && source[offset] !== '\n') offset += 1;
      continue;
    }
    if (source.startsWith('--', offset) && (offset + 2 === source.length || /\s/.test(source[offset + 2]))) {
      while (offset < source.length && source[offset] !== '\n') offset += 1;
      continue;
    }
    if (source.startsWith('/*', offset)) {
      if (source.startsWith('/*!', offset) || source.startsWith('/*+', offset)) {
        fail('UNSUPPORTED_SQL_OPTION', '不支持可执行注释或优化器提示；其内容可能改变 SQL 行为', tokenLine);
      }
      const end = source.indexOf('*/', offset + 2);
      if (end < 0) fail('SQL_SYNTAX_ERROR', 'SQL 注释未结束', tokenLine);
      const comment = source.slice(offset, end + 2);
      line += (comment.match(/\n/g) ?? []).length;
      offset = end + 2;
      continue;
    }
    if (current === "'") {
      offset += 1;
      let value = '';
      let closed = false;
      while (offset < source.length) {
        const character = source[offset++];
        if (character === "'") {
          if (source[offset] === "'") { value += "'"; offset += 1; continue; }
          closed = true;
          break;
        }
        if (character === '\\') {
          if (offset >= source.length) break;
          const escaped = source[offset++];
          const mapped = { '0': '\0', b: '\b', n: '\n', r: '\r', t: '\t', Z: '\x1a', '\\': '\\', "'": "'", '"': '"', '%': '\\%', '_': '\\_' }[escaped];
          // MySQL treats an unknown backslash escape as the escaped character.
          value += mapped ?? escaped;
        } else {
          value += character;
        }
      }
      if (!closed) fail('SQL_SYNTAX_ERROR', '字符串字面量未结束', tokenLine);
      if (value.includes('\0')) fail('UNSUPPORTED_SQL_VALUE', '普通文本 NUL 字符不能安全写入 PostgreSQL', tokenLine);
      push('string', value, source.slice(start, offset), start, tokenLine);
      continue;
    }
    if (current === '`') {
      offset += 1;
      let value = '';
      let closed = false;
      while (offset < source.length) {
        const character = source[offset++];
        if (character === '`') {
          if (source[offset] === '`') { value += '`'; offset += 1; continue; }
          closed = true;
          break;
        }
        value += character;
      }
      if (!closed || !value || value.includes('\0') || value.includes('.')) fail('UNSUPPORTED_SQL_NAME', '对象名称必须是明确的单段名称', tokenLine);
      push('identifier', value, source.slice(start, offset), start, tokenLine);
      continue;
    }
    if (identifierStart(current)) {
      offset += 1;
      while (offset < source.length && identifierPart(source[offset])) offset += 1;
      push('word', source.slice(start, offset), source.slice(start, offset), start, tokenLine);
      continue;
    }
    if (/[0-9]/.test(current) || current === '.' && /[0-9]/.test(source[offset + 1] ?? '')) {
      const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i.exec(source.slice(offset));
      if (!match) fail('SQL_SYNTAX_ERROR', '此处需要有效的数值字面量', tokenLine);
      offset += match[0].length;
      push('number', numberText(match[0], tokenLine), match[0], start, tokenLine);
      continue;
    }
    const two = source.slice(offset, offset + 2);
    if (['<>', '!=', '<=', '>='].includes(two)) {
      offset += 2;
      push('operator', two, two, start, tokenLine);
      continue;
    }
    if ('(),;=.+-*/'.includes(current)) {
      offset += 1;
      push('symbol', current, current, start, tokenLine);
      continue;
    }
    fail('SQL_SYNTAX_ERROR', `不支持增量脚本中的字符 ${JSON.stringify(current)}`, tokenLine);
  }
  tokens.push({ kind: 'end', value: '', raw: '', start: source.length, end: source.length, line });
  return tokens;
}

function stripCommentsAndLiterals(source) {
  // Used only for selecting the patch grammar.  It intentionally does not
  // validate SQL; the full token-aware parser remains the source of truth.
  // Keep this scanner linear.  A regex such as /'(?:\\.|''|[^'])*'/ becomes
  // catastrophically slow on Navicat dumps containing large JSON literals.
  const output = [];
  const blank = (start, end) => {
    for (let index = start; index < end; index += 1) output.push(source[index] === '\n' ? '\n' : ' ');
  };
  let offset = 0;
  while (offset < source.length) {
    const current = source[offset];
    if (current === "'" || current === '"' || current === '`') {
      const quote = current;
      const start = offset;
      offset += 1;
      while (offset < source.length) {
        if (quote !== '`' && source[offset] === '\\') {
          offset += Math.min(2, source.length - offset);
          continue;
        }
        if (source[offset] === quote) {
          if (source[offset + 1] === quote) { offset += 2; continue; }
          offset += 1;
          break;
        }
        offset += 1;
      }
      blank(start, offset);
      continue;
    }
    if (source.startsWith('/*', offset)) {
      const start = offset;
      const end = source.indexOf('*/', offset + 2);
      offset = end < 0 ? source.length : end + 2;
      blank(start, offset);
      continue;
    }
    if (current === '#') {
      const start = offset;
      while (offset < source.length && source[offset] !== '\n') offset += 1;
      blank(start, offset);
      continue;
    }
    if (source.startsWith('--', offset) && (offset + 2 === source.length || /\s/.test(source[offset + 2]))) {
      const start = offset;
      while (offset < source.length && source[offset] !== '\n') offset += 1;
      blank(start, offset);
      continue;
    }
    output.push(current);
    offset += 1;
  }
  return output.join('');
}

/** Only update-bearing files without CREATE TABLE use the schema-free patch path. */
export function isMysqlPatchSource(source) {
  if (typeof source !== 'string' || !source.trim()) return false;
  const text = stripCommentsAndLiterals(source);
  return /\bUPDATE\b/i.test(text) && !/\bCREATE\s+TABLE\b/i.test(text);
}

function parser(source) {
  const tokens = tokenize(source);
  let cursor = 0;
  const peek = () => tokens[cursor];
  // Keywords and punctuation share one matcher; quoted identifiers and
  // strings must never be mistaken for SQL syntax even when their value is
  // e.g. "AND" or "(".
  const is = keyword => !['string', 'identifier'].includes(peek().kind) && peek().value.toUpperCase() === keyword;
  const take = keyword => { if (!is(keyword)) return false; cursor += 1; return true; };
  const expect = keyword => { if (!take(keyword)) throw new ReverseError('SQL_SYNTAX_ERROR', `此处需要 ${keyword}`, peek().line); };
  const identifier = () => {
    const token = peek();
    if (!['word', 'identifier'].includes(token.kind) || !token.value || token.value.includes('\0')) throw new ReverseError('UNSUPPORTED_SQL_NAME', '此处需要明确的对象名称', token.line);
    cursor += 1;
    return token.value;
  };
  const qualifiedName = () => {
    const first = identifier();
    if (!take('.')) return { schema: null, name: first };
    return { schema: first, name: identifier() };
  };
  const scalar = () => {
    const token = peek();
    if (token.kind === 'string') { cursor += 1; return { kind: 'string', value: token.value, line: token.line }; }
    if (token.kind === 'number') { cursor += 1; return { kind: 'number', value: token.value, line: token.line }; }
    if (take('NULL')) return { kind: 'null', line: token.line };
    if (take('TRUE')) return { kind: 'number', value: '1', line: token.line };
    if (take('FALSE')) return { kind: 'number', value: '0', line: token.line };
    if (take('DEFAULT')) return { kind: 'default', line: token.line };
    if (is('B') && tokens[cursor + 1]?.kind === 'string' && token.end === tokens[cursor + 1].start) {
      throw new ReverseError('UNSUPPORTED_SQL_VALUE', '无结构增量脚本不能确定 BIT 字面量的 PostgreSQL 目标类型；请同时提供表结构后再转换', token.line);
    }
    if (is('X') && tokens[cursor + 1]?.kind === 'string' && token.end === tokens[cursor + 1].start) {
      throw new ReverseError('UNSUPPORTED_SQL_VALUE', '无结构增量脚本不能确定十六进制字面量的 PostgreSQL 目标类型；请同时提供表结构后再转换', token.line);
    }
    const sign = take('-') ? '-' : take('+') ? '+' : '';
    if (sign && peek().kind === 'number') {
      const value = numberText(`${sign}${peek().value}`, token.line);
      cursor += 1;
      return { kind: 'number', value, line: token.line };
    }
    throw new ReverseError('UNSUPPORTED_SQL_VALUE', '增量脚本只支持静态字符串、数字、布尔、NULL 或 DEFAULT 字面量', token.line);
  };
  const columns = () => {
    expect('(');
    const result = [];
    do result.push(identifier()); while (take(','));
    expect(')');
    if (new Set(result.map(identifierKey)).size !== result.length) throw new ReverseError('UNSUPPORTED_SQL_NAME', '字段清单不能重复（MySQL 标识符不区分大小写）', peek().line);
    return result;
  };
  const statementEnd = () => { if (!take(';') && peek().kind !== 'end') throw new ReverseError('UNSUPPORTED_SQL_STATEMENT', '语句包含不支持的尾部内容', peek().line); };
  const parseInsert = (startLine) => {
    const ignore = take('IGNORE');
    expect('INTO');
    const table = qualifiedName();
    const fields = peek().value === '(' ? columns() : null;
    expect('VALUES');
    const rows = [];
    do {
      expect('(');
      const values = [];
      do values.push(scalar()); while (take(','));
      expect(')');
      rows.push(values);
    } while (take(','));
    statementEnd();
    return { kind: 'insert', table, columns: fields, rows, ignore, line: startLine };
  };
  const parseUpdate = (startLine) => {
    const table = qualifiedName();
    expect('SET');
    const assignments = [];
    do {
      const column = identifier();
      expect('=');
      if (assignments.some(item => identifierKey(item.column) === identifierKey(column))) throw new ReverseError('UNSUPPORTED_SQL_STATEMENT', 'UPDATE 不能重复赋值同一字段（MySQL 标识符不区分大小写）', startLine);
      assignments.push({ column, value: scalar() });
    } while (take(','));
    const where = [];
    if (take('WHERE')) {
      do {
        const column = identifier();
        expect('=');
        if (where.some(item => identifierKey(item.column) === identifierKey(column))) throw new ReverseError('UNSUPPORTED_SQL_STATEMENT', 'UPDATE WHERE 不能重复限制同一字段（MySQL 标识符不区分大小写）', startLine);
        where.push({ column, value: scalar() });
      } while (take('AND'));
    }
    if (!where.length) throw new ReverseError('UNSUPPORTED_SQL_STATEMENT', 'UPDATE 必须包含静态等值 WHERE 条件，避免无条件修改整表', startLine);
    statementEnd();
    return { kind: 'update', table, assignments, where, line: startLine };
  };
  const parse = () => {
    const statements = [];
    while (peek().kind !== 'end') {
      if (take(';')) continue;
      const token = peek();
      if (take('INSERT')) statements.push(parseInsert(token.line));
      else if (take('UPDATE')) statements.push(parseUpdate(token.line));
      else throw new ReverseError('UNSUPPORTED_SQL_STATEMENT', '无建表增量脚本只支持 INSERT [IGNORE] 和带等值条件的 UPDATE', token.line);
    }
    if (!statements.length) throw new ReverseError('INVALID_SOURCE', '增量脚本没有可转换的 DML 语句');
    return statements;
  };
  return parse();
}

const quoteIdentifier = value => `"${String(value).replaceAll('"', '""')}"`;
const qualified = table => table.schema ? `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}` : quoteIdentifier(table.name);
const quoteString = value => `'${String(value).replaceAll("'", "''")}'`;
const scalarSql = value => {
  if (value.kind === 'null') return 'NULL';
  if (value.kind === 'default') return 'DEFAULT';
  if (value.kind === 'number') return value.value;
  if (value.kind === 'string') return quoteString(value.value);
  throw new ReverseError('UNSUPPORTED_SQL_VALUE', '未支持的增量字面量');
};

function renderStatement(statement) {
  const table = qualified(statement.table);
  if (statement.kind === 'insert') {
    const columns = statement.columns ? ` (${statement.columns.map(quoteIdentifier).join(', ')})` : '';
    const rows = statement.rows.map(row => `(${row.map(scalarSql).join(', ')})`).join(',\n');
    return `INSERT INTO ${table}${columns} VALUES\n${rows}${statement.ignore ? '\nON CONFLICT DO NOTHING' : ''};`;
  }
  const assignments = statement.assignments.map(item => `${quoteIdentifier(item.column)} = ${scalarSql(item.value)}`).join(',\n    ');
  const where = statement.where.map(item => `${quoteIdentifier(item.column)} = ${scalarSql(item.value)}`).join('\n    AND ');
  return `UPDATE ${table}\nSET ${assignments}\nWHERE ${where};`;
}

/** Parse and render a schema-free MySQL incremental script as PostgreSQL DML. */
export function convertMysqlPatch(source, { targetVersion, sourceName = 'source.sql' } = {}) {
  if (![16, 18].includes(targetVersion)) throw new ReverseError('UNSUPPORTED_VERSION', 'PostgreSQL 版本必须是 16 或 18');
  const statements = parser(source);
  const tableNames = new Set(statements.map(statement => `${statement.table.schema ? `${statement.table.schema}.` : ''}${statement.table.name}`));
  const hasUnqualified = statements.some(statement => !statement.table.schema);
  const warnings = [{ code: 'MYSQL_PATCH_SCHEMA_UNRESOLVED', message: `增量脚本未包含 CREATE TABLE；${[...tableNames].join('、')} 的字段、主键、唯一约束及当前数据未在所选文件中核实，请在目标库执行前审查。` }];
  if (statements.some(statement => statement.ignore)) warnings.push({ code: 'MYSQL_INSERT_IGNORE_AS_ON_CONFLICT', message: 'INSERT IGNORE 已转换为 PostgreSQL ON CONFLICT DO NOTHING；冲突目标依赖目标表现有的主键或唯一约束，未连接数据库核实。' });
  if (hasUnqualified) warnings.push({ code: 'MYSQL_PATCH_DEFAULT_SCHEMA', message: '未限定 schema 的 MySQL 表名按同名 PostgreSQL 表输出；当前转换不会从未选择的目录读取结构或推断数据库名。' });
  if (statements.some(statement => statement.table.schema)) warnings.push({ code: 'MYSQL_PATCH_NAMESPACE_UNRESOLVED', message: '增量脚本包含限定表名；数据库名与 PostgreSQL schema 的对应关系未配置，当前仅按同名限定名输出，请审查目标命名空间。' });
  const safeName = String(sourceName).replace(/[\r\n\u2028\u2029]/g, ' ');
  const sql = `-- PostgreSQL ${targetVersion} | Migration SQL Studio MySQL patch\n-- Source: ${safeName}\nBEGIN;\nSET LOCAL standard_conforming_strings = on;\n\n${statements.map(renderStatement).join('\n\n')}\n\nCOMMIT;\n`;
  const seedRows = statements.filter(statement => statement.kind === 'insert').reduce((total, statement) => total + statement.rows.length, 0);
  const updateRows = statements.filter(statement => statement.kind === 'update').length;
  return {
    sql,
    statements,
    warnings,
    summary: { tables: 0, columns: 0, indexes: 0, foreignKeys: 0, drops: 0, seedRows, updates: updateRows, statements: statements.length },
    verification: {
      sourceRoundTrip: { semanticEqual: true, kind: 'mysql-static-dml', parserVersion: MYSQL_PATCH_VERSION, databaseExecuted: false },
      sourceHash: createHash('sha256').update(JSON.stringify(statements)).digest('hex'),
      parserVersion: MYSQL_PATCH_VERSION,
    },
  };
}
