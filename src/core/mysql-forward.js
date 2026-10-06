/** MySQL SQL 从静态 PHP 中间模型生成；不依赖 PostgreSQL SQL 文本。 */
export const MYSQL_COMPILER_VERSION = '0.7.0';
export const MYSQL_INTEGER_KINDS = {
  biginteger: { type: 'int8', min: '-9223372036854775808', max: '9223372036854775807', unsignedMax: '18446744073709551615' },
  integer: { type: 'int4', min: '-2147483648', max: '2147483647', unsignedMax: '4294967295' },
  mediuminteger: { type: 'int4', min: '-8388608', max: '8388607', unsignedMax: '16777215' },
  smallinteger: { type: 'int2', min: '-32768', max: '32767', unsignedMax: '65535' },
  tinyinteger: { type: 'int2', min: '-128', max: '127', unsignedMax: '255' },
};

export function mysqlColumnType(column, { fail, warn, quote }) {
  const type = column.dslType;
  if (column.bit) return `BIT(${column.bitLength})`;
  if (type === 'year') return 'YEAR';
  if (column.integer) return `${({ biginteger: 'BIGINT', integer: 'INT', mediuminteger: 'MEDIUMINT', smallinteger: 'SMALLINT', tinyinteger: 'TINYINT' })[column.integer]}${column.unsigned ? ' UNSIGNED' : ''}`;
  if (['string', 'char'].includes(type)) return `${type === 'string' ? 'VARCHAR' : 'CHAR'}(${column.length})`;
  if (['decimal', 'unsigneddecimal'].includes(type)) return `DECIMAL(${column.precision}, ${column.scale})${column.unsigned ? ' UNSIGNED' : ''}`;
  if (['float', 'double', 'real'].includes(type)) return `${type === 'float' ? 'FLOAT' : 'DOUBLE'}${column.unsigned ? ' UNSIGNED' : ''}`;
  if (['timestamp', 'datetime', 'time'].includes(type)) return `${type.toUpperCase()}${column.temporalPrecision === null ? '' : `(${column.temporalPrecision})`}`;
  if (type === 'jsonb') { warn('MYSQL_JSONB_AS_JSON', 'MySQL 不提供 jsonb；按原生 JSON 生成', column.node); return 'JSON'; }
  if (type === 'uuid') return 'CHAR(36)';
  if (type === 'ipaddress') return 'VARCHAR(45)';
  if (type === 'macaddress') return 'CHAR(17)';
  if (type === 'boolean') return 'BOOLEAN';
  if (type === 'enum') return `ENUM(${column.enum.map(quote).join(', ')})`;
  if (type === 'binary') return column.binaryLength === undefined ? 'BLOB' : `BINARY(${column.binaryLength})`;
  if (type === 'varbinary') return `VARBINARY(${column.binaryLength})`;
  if (['text', 'tinytext', 'mediumtext', 'longtext', 'blob', 'tinyblob', 'mediumblob', 'longblob', 'date', 'json'].includes(type)) return type.toUpperCase();
  fail('UNSUPPORTED_MYSQL_TYPE', `MySQL 不支持字段类型 ${type}`, column.node);
}

/** 验证表级选项，并保留用户显式声明；省略的字符集/排序规则沿用目标库。 */
function tableOptions(ctx, { fail, q, quote }) {
  const result = [];
  if (ctx.engine !== undefined) {
    if (ctx.engine.toLowerCase() !== 'innodb') fail('UNSUPPORTED_MYSQL_ENGINE', '当前仅支持 InnoDB 引擎，不能静默改变源引擎', ctx.node);
    result.push('ENGINE=InnoDB');
  } else if (ctx.create) result.push('ENGINE=InnoDB');
  for (const [field, keyword] of [['charset', 'DEFAULT CHARACTER SET'], ['collation', 'COLLATE']]) if (ctx[field] !== undefined) {
    if (!/^[A-Za-z0-9_]+$/.test(ctx[field])) fail('INVALID_MYSQL_OPTION', `${field} 只接受字母、数字和下划线`, ctx.node);
    result.push(`${keyword}=${q(ctx[field])}`);
  }
  if (ctx.rowformat !== undefined) {
    if (!['DYNAMIC', 'COMPACT', 'REDUNDANT', 'COMPRESSED', 'DEFAULT'].includes(ctx.rowformat.toUpperCase())) fail('INVALID_MYSQL_OPTION', '不支持该 InnoDB ROW_FORMAT', ctx.node);
    result.push(`ROW_FORMAT=${ctx.rowformat.toUpperCase()}`);
  }
  if (ctx.comment !== undefined) result.push(`COMMENT=${quote(ctx.comment)}`);
  return result;
}

/** 仅接受已知基础字符集；更细的服务器自定义排序规则仍需数据库确认。 */
function validateCharacterOptions(owner, inheritedCharset, { targetVersion, fail }) {
  const charset = owner.charset?.toLowerCase(), collation = owner.collation?.toLowerCase();
  if (charset && !['utf8mb4', 'utf8', 'utf8mb3', 'latin1', 'ascii', 'binary'].includes(charset)) fail('UNSUPPORTED_MYSQL_CHARSET', '当前支持字符集 utf8mb4、utf8/utf8mb3、latin1、ascii 或 binary', owner.node);
  if (!collation) return;
  if (!/^[a-z0-9_]+$/.test(collation)) fail('INVALID_MYSQL_OPTION', 'collation 只接受字母、数字和下划线', owner.node);
  if (targetVersion === '5.7' && collation.includes('_0900_')) fail('UNSUPPORTED_MYSQL_VERSION', 'MySQL 5.7 不支持 0900 排序规则', owner.node);
  const effective = charset ?? inheritedCharset?.toLowerCase();
  if (effective) {
    const prefix = collation === 'binary' ? 'binary' : collation.split('_')[0];
    const normalized = value => value === 'utf8mb3' ? 'utf8' : value;
    if (normalized(prefix) !== normalized(effective)) fail('MYSQL_COLLATION_CHARSET_MISMATCH', '排序规则与字段或表的字符集不匹配', owner.node);
  }
}

export function emitMysqlContext(ctx, api) {
  const { targetVersion, fail, warn, q, qualified, quote, sql, defaultSql, seedValueSql, constraint, planSeed, knownTables, completeTables, objects, objectKinds, objectColumns, existsDrop, dropProperty } = api;
  const indexKey = name => `${ctx.key}\0${name}`;
  validateCharacterOptions(ctx, undefined, api);
  const known = new Map([...(knownTables.get(ctx.key) ?? []), ...ctx.columns.map(column => [column.name, column])]);
  const autoColumns = ctx.columns.filter(column => column.auto);
  if (autoColumns.length > 1) fail('MYSQL_MULTIPLE_AUTO_INCREMENT', 'MySQL 每张表只允许一个 AUTO_INCREMENT 字段', autoColumns[1].node);
  for (const column of ctx.columns) {
    validateCharacterOptions(column, ctx.charset, api);
    if (targetVersion === '5.7' && column.dslType === 'timestamp' && !column.nullable && column.default === undefined && !column.current) fail('MYSQL_TIMESTAMP_DEFAULT_REQUIRED', 'MySQL 5.7 TIMESTAMP 必须明确 nullable() 或提供 default()/useCurrent()，避免依赖服务器隐式默认值及 ON UPDATE 行为', column.node);
    if (column.auto && (column.nullable || column.bit || column.dslType === 'year')) fail('INVALID_MODIFIER', 'AUTO_INCREMENT 必须是非空整数主键，不能用于 BIT/YEAR', column.node);
    if (column.current && column.default !== undefined || column.auto && (column.default !== undefined || column.current)) fail('CONFLICTING_DEFAULT', '自增、default() 与 useCurrent() 默认值不能冲突', column.node);
    if (column.explicitStart !== undefined && !column.auto) fail('INVALID_STARTING_VALUE', 'startingValue() 仅用于自增字段', column.node);
    column.sqlType = mysqlColumnType(column, api);
    if (column.dslType === 'uuid') column.length = 36;
    if (column.dslType === 'ipaddress') column.length = 45;
    if (column.dslType === 'macaddress') column.length = 17;
    if (column.default !== undefined && column.default !== null && /^(?:TINYTEXT|TEXT|MEDIUMTEXT|LONGTEXT|TINYBLOB|BLOB|MEDIUMBLOB|LONGBLOB|JSON)$/.test(column.sqlType)) fail('UNSUPPORTED_MYSQL_DEFAULT', 'TEXT/BLOB/JSON 非 NULL 默认值依赖 MySQL 小版本表达式语义；当前请省略', column.node);
    if (column.default === null && !column.nullable) fail('INVALID_DEFAULT', 'MySQL NOT NULL 字段不能 DEFAULT NULL', column.node);
    if (column.default !== undefined) {
      column.defaultLiteral = defaultSql(column, column.default);
      if (column.default !== null && (column.temporal || ['date', 'json', 'jsonb', 'uuid', 'inet', 'macaddr', 'bytea'].includes(column.type))) column.defaultLiteral = seedValueSql(column, column.default, column.node);
    }
    for (const index of column.indexes.filter(index => index.kind === 'primary')) constraint(ctx, index.kind, [column.name], index.name, index.node);
    if (column.auto) {
      const bounds = MYSQL_INTEGER_KINDS[column.integer];
      column.sequenceLimit = BigInt(column.unsigned ? bounds.unsignedMax : bounds.max);
      column.sequenceStart = column.explicitStart ?? 1n;
      if (column.sequenceStart > column.sequenceLimit) fail('INVALID_STARTING_VALUE', 'startingValue() 超出自增字段范围', column.node);
      const primary = ctx.constraints.find(item => item.kind === 'primary');
      if (primary && (primary.columns.length !== 1 || primary.columns[0] !== column.name)) fail('MYSQL_AUTO_PRIMARY', '当前 AUTO_INCREMENT 必须对应相同的单字段主键', primary.node);
      if (!primary) constraint(ctx, 'primary', [column.name], undefined, column.node);
    }
    for (const index of column.indexes.filter(index => index.kind !== 'primary')) constraint(ctx, index.kind, [column.name], index.name, index.node);
  }
  ctx.seedPlan = ctx.create ? planSeed(ctx) : { rowCount: 0, statements: [] };
  if (ctx.seedPlan.rowCount && ctx.constraints.some(item => ['unique', 'uniqueindex', 'primary'].includes(item.kind) && item.columns.some(name => ['string', 'char', 'text', 'tinytext', 'mediumtext', 'longtext', 'enum'].includes(known.get(name)?.dslType)))) warn('MYSQL_COLLATION_UNVERIFIED', '种子数据仅做字面量唯一性检查；MySQL 排序规则的大小写、重音及尾空格等价性需导入时验证', ctx.node);
  const columnDefinition = column => {
    let value = `${q(column.name)} ${column.sqlType}`;
    for (const [field, keyword] of [['charset', 'CHARACTER SET'], ['collation', 'COLLATE']]) if (column[field] !== undefined) {
      if (!/^[A-Za-z0-9_]+$/.test(column[field])) fail('INVALID_MYSQL_OPTION', `${field} 只接受字母、数字和下划线`, column.node);
      value += ` ${keyword} ${q(column[field])}`;
    }
    value += column.nullable ? ' NULL' : ' NOT NULL';
    const now = `CURRENT_TIMESTAMP${column.temporalPrecision ? `(${column.temporalPrecision})` : ''}`;
    if (column.auto) value += ' AUTO_INCREMENT';
    else if (column.current) value += ` DEFAULT ${now}`;
    else if (column.default !== undefined) value += ` DEFAULT ${column.defaultLiteral}`;
    else if (column.dslType === 'timestamp') value += column.nullable ? ' DEFAULT NULL' : '';
    if (column.currentOnUpdate) value += ` ON UPDATE ${now}`;
    if (column.comment !== undefined) value += ` COMMENT ${quote(column.comment)}`;
    return value;
  };
  const definitions = ctx.columns.map(columnDefinition), commands = [];
  for (const command of ctx.commands) {
    if (command.kind === 'dropcolumns') {
      for (const name of command.columns) {
        if (completeTables.has(ctx.key) && !known.has(name)) fail('UNKNOWN_COLUMN', `删除了不存在的字段 ${name}`, command.node);
        commands.push(`ALTER TABLE ${qualified(ctx.parts)} DROP COLUMN ${q(name)};`); known.delete(name);
      }
      continue;
    }
    if (command.kind === 'renamecolumn') {
      if (completeTables.has(ctx.key) && !known.has(command.from)) fail('UNKNOWN_COLUMN', `重命名了不存在的字段 ${command.from}`, command.node);
      if (known.has(command.to)) fail('DUPLICATE_COLUMN', `重命名目标字段 ${command.to} 已存在`, command.node);
      if (targetVersion === '5.7') {
        if (!known.has(command.from)) fail('UNSUPPORTED_MYSQL_VERSION', 'MySQL 5.7 重命名需要完整列定义；当前文件未声明该字段，无法安全 CHANGE COLUMN', command.node);
        commands.push(`ALTER TABLE ${qualified(ctx.parts)} CHANGE COLUMN ${q(command.from)} ${columnDefinition({ ...known.get(command.from), name: command.to })};`);
      } else commands.push(`ALTER TABLE ${qualified(ctx.parts)} RENAME COLUMN ${q(command.from)} TO ${q(command.to)};`);
      if (known.has(command.from)) { known.set(command.to, { ...known.get(command.from), name: command.to }); known.delete(command.from); }
      for (const [object, owner] of objects) if (owner === ctx.key) objectColumns.set(object, objectColumns.get(object).map(name => name === command.from ? command.to : name));
      continue;
    }
    if (command.kind === 'dropconstraint') {
      commands.push(`ALTER TABLE ${qualified(ctx.parts)} DROP ${command.constraintKind === 'primary' ? 'PRIMARY KEY' : command.constraintKind === 'foreign' ? `FOREIGN KEY ${q(command.name)}` : `INDEX ${q(command.name)}`};`);
      continue;
    }
    if (ctx.create || completeTables.has(ctx.key)) for (const name of command.columns) if (!known.has(name)) fail('UNKNOWN_COLUMN', `索引或约束引用了不存在的字段 ${name}`, command.node);
    for (const name of command.columns) {
      const column = known.get(name);
      if (column && /^(?:TINYTEXT|TEXT|MEDIUMTEXT|LONGTEXT|TINYBLOB|BLOB|MEDIUMBLOB|LONGBLOB|JSON)$/.test(column.sqlType)) fail('UNSUPPORTED_MYSQL_INDEX', 'MySQL TEXT/BLOB 索引需要前缀长度，JSON 需要表达式/生成列索引；当前 DSL 不支持，不能直接建立完整列索引或外键', command.node);
    }
    if (command.kind === 'primary') for (const name of command.columns) if (known.get(name)?.nullable) fail('INVALID_PRIMARY', `主键字段 ${name} 不能 nullable()`, command.node);
    if (command.kind === 'foreign' && (command.ondelete === 'SET NULL' || command.onupdate === 'SET NULL')) for (const name of command.columns) if (known.has(name) && !known.get(name).nullable) fail('INVALID_FOREIGN', `SET NULL 外键字段 ${name} 必须 nullable()`, command.node);
    if (command.kind === 'foreign') {
      const referenced = command.on.join('\0') === ctx.key ? known : knownTables.get(command.on.join('\0'));
      if (referenced) for (let i = 0; i < command.columns.length; i++) {
        const localColumn = known.get(command.columns[i]), parentColumn = referenced.get(command.references[i]);
        if (!parentColumn) fail('UNKNOWN_COLUMN', `外键引用了不存在的字段 ${command.references[i]}`, command.node);
        if (localColumn?.integer && parentColumn.integer && (localColumn.integer !== parentColumn.integer || Boolean(localColumn.unsigned) !== Boolean(parentColumn.unsigned))) fail('MYSQL_FOREIGN_TYPE_MISMATCH', 'MySQL 外键两侧的整数类型及 unsigned 必须一致', command.node);
      }
    }
    const columns = command.columns.map((name, i) => `${q(name)}${command.directions?.[i] ? ` ${command.directions[i]}` : ''}`).join(', ');
    let definition;
    if (command.kind === 'primary') definition = `PRIMARY KEY (${columns})`;
    else if (['unique', 'uniqueindex', 'index'].includes(command.kind)) {
      definition = `${command.kind === 'index' ? '' : 'UNIQUE '}KEY ${q(command.name)} (${columns})`;
      const comment = ctx.indexComments.find(item => item.name === command.name);
      if (comment) definition += ` COMMENT ${quote(comment.comment)}`;
    } else {
      definition = `CONSTRAINT ${q(command.name)} FOREIGN KEY (${columns}) REFERENCES ${qualified(command.on)} (${command.references.map(q).join(', ')})${command.ondelete ? ` ON DELETE ${command.ondelete}` : ''}${command.onupdate ? ` ON UPDATE ${command.onupdate}` : ''}`;
    }
    if (ctx.create) definitions.push(definition);
    else commands.push(`ALTER TABLE ${qualified(ctx.parts)} ADD ${definition};`);
  }
  for (const comment of ctx.indexComments) {
    const kind = objectKinds.get(indexKey(comment.name));
    if (!['index', 'uniqueindex', 'unique'].includes(kind) || !ctx.commands.some(command => command.name === comment.name)) fail('INVALID_INDEX_COMMENT', 'MySQL 索引注释必须与当前操作中新建的普通/唯一索引一起声明', comment.node);
  }
  const options = tableOptions(ctx, api);
  if (ctx.reference) return;
  if (ctx.create) {
    if (existsDrop) {
      sql.push(`-- 危险操作：exists_drop=true，将删除目标表及全部数据。\nDROP TABLE IF EXISTS ${qualified(ctx.parts)};`);
      warn('DESTRUCTIVE_OPERATION', `exists_drop=true：SQL 将删除表 ${qualified(ctx.parts)} 及其全部数据；请审查后执行`, dropProperty.property);
    }
    if (autoColumns.length) options.push(`AUTO_INCREMENT=${autoColumns[0].sequenceStart}`);
    sql.push(`CREATE TABLE ${qualified(ctx.parts)} (\n  ${definitions.join(',\n  ')}\n)${options.length ? ` ${options.join(' ')}` : ''};`);
  } else {
    for (const definition of definitions) sql.push(`ALTER TABLE ${qualified(ctx.parts)} ADD COLUMN ${definition};`);
    if (options.length) sql.push(`ALTER TABLE ${qualified(ctx.parts)} ${options.join(', ')};`);
    if (autoColumns.length) sql.push(`ALTER TABLE ${qualified(ctx.parts)} AUTO_INCREMENT=${autoColumns[0].sequenceStart};`);
  }
  sql.push(...commands);
  knownTables.set(ctx.key, known);
  if (ctx.create) completeTables.add(ctx.key);
}

export function mysqlSqlDocument(statements, targetVersion, sourceName) {
  return `-- MySQL ${targetVersion} | Migration SQL Studio ${MYSQL_COMPILER_VERSION}\n-- Source: ${sourceName}\n-- MySQL DDL 隐式提交，不能依赖事务回滚。脚本以 UTF-8 编码并将连接字符集设为 utf8mb4。\nSET @sqlstudio_saved_sql_mode = @@SESSION.sql_mode;\nSET SESSION sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'NO_BACKSLASH_ESCAPES', 'NO_AUTO_VALUE_ON_ZERO');\nSET NAMES utf8mb4;\n\n${statements.join('\n\n')}\n\nSET SESSION sql_mode = @sqlstudio_saved_sql_mode;\n`;
}
