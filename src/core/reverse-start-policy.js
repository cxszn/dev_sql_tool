import { ReverseError } from './sql-model.js';

/** PHP 模板省略自增起点；只归一化这一差异，其余结构与数据仍参与完整比较。 */
export function planReverseStarts(model, dialect, preserveStartingValues) {
  const expected = structuredClone(model), normalizations = [], warnings = [];
  if (!preserveStartingValues) for (const owner of expected.tables) {
    if (owner.reference) continue;
    const column = owner.columns.find(column => dialect === 'mysql' ? column.auto : column.default?.kind === 'nextval');
    if (!column) continue;
    const sequence = dialect === 'postgresql' ? expected.sequences.find(sequence => sequence.name === column.default.value) : null;
    const originalStart = sequence ? sequence.start : owner.autoIncrement;
    const bits = { int2: 16, int4: 32, int8: 64, tinyint: 8, smallint: 16, mediumint: 24, int: 32, bigint: 64 };
    let limit = (1n << BigInt(bits[column.type.name] - (dialect === 'mysql' && column.unsigned ? 0 : 1))) - 1n;
    if (sequence) {
      const sequenceLimit = (1n << BigInt(bits[sequence.type] - 1)) - 1n;
      if (sequenceLimit < limit) limit = sequenceLimit;
    }
    if (BigInt(originalStart) < 1n || BigInt(originalStart) > limit) {
      throw new ReverseError('INVALID_STARTING_VALUE', `${owner.name}.${column.name} 原始自增起点超出字段或序列范围，不能通过省略起点修复无效源定义`);
    }
    let start = 1n;
    for (const row of owner.rows) {
      const value = row.find(field => field.column === column.name)?.value;
      if (!value) continue;
      if (!['number', 'string'].includes(value.kind) || !/^[+-]?\d+$/.test(value.value)) {
        throw new ReverseError('UNSUPPORTED_SQL_VALUE', '自增字段的显式 ID 必须是整数字面量');
      }
      const next = BigInt(value.value) + 1n;
      if (next > start) start = next;
    }
    const generatedStart = start.toString();
    if (originalStart === generatedStart) continue;
    if (sequence) sequence.start = generatedStart;
    else owner.autoIncrement = generatedStart;
    normalizations.push({ table: owner.name, column: column.name, ...(sequence ? { sequence: sequence.name } : {}), originalStart, generatedStart });
    const implicit = owner.rows.some(row => !row.some(field => field.column === column.name));
    warnings.push({ code: 'AUTO_INCREMENT_START_OMITTED', message: `${owner.name}.${column.name} 已省略原自增起点 ${originalStart}；按当前 data() 的最大显式 ID 加 1 重算为 ${generatedStart}（无数据时从 1 开始）。${implicit ? '未显式指定 ID 的记录将按新起点分配。' : ''}` });
  }
  return { expected, warnings, verification: {
    ...(normalizations.length ? { kind: 'normalized-auto-increment' } : {}),
    semanticEqual: normalizations.length ? null : true, normalizedSemanticEqual: true, normalizations,
  } };
}
