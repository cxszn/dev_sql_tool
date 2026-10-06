import path from 'node:path';
import { parseSqlModel, canonicalModel, ReverseError } from './sql-model.js';
import { parseMysqlModel, canonicalMysqlModel } from './mysql-model.js';

const identity = value => path.resolve(value).toLowerCase();

/** 只登记当前批次中可独立严格解析的结构，不从邻居路径或历史清单补读文件。 */
export async function buildSchemaCatalog(sources, dialect, version) {
  const tables = new Map(), errors = new Map();
  for (const source of sources) {
    if (source.error) { errors.set(source.sourcePath, source.error); continue; }
    try {
      const { model } = await (dialect === 'mysql' ? parseMysqlModel(source.text, version) : parseSqlModel(source.text, version));
      for (const table of model.tables) {
        if (table.reference) continue;
        // 目录项只保存用于校验数据文件的结构元数据。MySQL 的 INSERT 冲突
        // 策略属于 provider 自身的数据语句，带入引用结构会把外部
        // INSERT IGNORE 错判为混用策略；批次边界同样只是源文件诊断信息。
        const { insertIgnore: _insertIgnore, insertBatches: _insertBatches, ...schemaTable } = table;
        const entry = {
          table: { ...schemaTable, rows: [] },
          sequences: (model.sequences ?? []).filter(sequence => sequence.ownedBy?.table === table.name),
          indexes: model.indexes.filter(index => index.table === table.name),
          sourcePath: source.sourcePath, sourceName: source.sourceName, sourceHash: source.sourceHash,
        };
        const fragment = { tables: [entry.table], sequences: entry.sequences, indexes: entry.indexes, drops: [], dataOrder: [] };
        const canonical = dialect === 'mysql' ? canonicalMysqlModel(fragment) : canonicalModel(fragment);
        const fingerprint = JSON.stringify(canonical);
        if (!tables.has(table.name)) tables.set(table.name, []);
        tables.get(table.name).push({ entry, fingerprint });
      }
    } catch (error) {
      // 无结构的 INSERT 可在第二阶段通过本批 provider 解析；其他原始错误仍由调用方报告。
      if (error.code !== 'UNRESOLVED_SQL_TABLE') errors.set(source.sourcePath, error);
    }
  }
  return { tables, errors };
}

/** 每份源文件独立选择结构；只有确切的同目录 xxx-seeders.sql → xxx.sql 具有优先级。 */
export function sourceSchemaContext(catalog, sourcePath) {
  const pairedPath = /-seeders\.sql$/i.test(path.basename(sourcePath)) ? identity(sourcePath.replace(/-seeders\.sql$/i, '.sql')) : null;
  const used = new Map(), warnings = new Map();
  class SelectedContext extends Map {
    get(name) {
      const providers = super.get(name);
      if (!providers) return undefined;
      const paired = pairedPath ? providers.filter(provider => identity(provider.entry.sourcePath) === pairedPath) : [];
      const matches = paired.length ? paired : providers;
      if (new Set(matches.map(provider => provider.fingerprint)).size !== 1) {
        throw new ReverseError('AMBIGUOUS_SQL_TABLE_CONTEXT', `表 ${name} 在本批文件中具有不同结构，无法确定 INSERT 对应哪一份；请只选择所需结构，或按同目录 xxx.sql 与 xxx-seeders.sql 精确配对。`);
      }
      const dependencies = matches.map(({ entry }) => ({ sourcePath: entry.sourcePath, sourceName: entry.sourceName, sourceHash: entry.sourceHash }));
      for (const dependency of dependencies) used.set(identity(dependency.sourcePath), dependency);
      const code = paired.length ? 'SQL_SCHEMA_CONTEXT_PAIRED' : 'SQL_SCHEMA_CONTEXT_USED';
      const message = paired.length
        ? `已按同目录 xxx-seeders.sql → xxx.sql 约定引用结构文件 ${dependencies[0].sourceName}；所引用结构仅用于校验数据，不额外生成其建表或删表操作。`
        : `已引用同批结构文件 ${dependencies.map(dependency => dependency.sourceName).join('、')}；所引用结构仅用于校验数据，不额外生成其建表或删表操作。`;
      warnings.set(`${code}:${dependencies.map(dependency => dependency.sourcePath).join('|')}`, { code, message });
      return { ...matches[0].entry, dependencies };
    }
  }
  const schemaContext = new SelectedContext(catalog.tables);
  return {
    schemaContext,
    dependencies: () => [...used.values()].sort((left, right) => left.sourcePath.localeCompare(right.sourcePath)),
    warnings: () => [...warnings.values()],
  };
}

/** 依赖清单仅保存已有源条目的身份及哈希；历史清单不能扩大下次读取范围。 */
export function validSchemaDependencies(entries) {
  const sources = new Map(entries.map(entry => [identity(entry.sourcePath), entry]));
  for (const entry of entries) {
    if (entry.schemaDependencies === undefined) continue;
    if (!Array.isArray(entry.schemaDependencies)) return false;
    const seen = new Set();
    for (const dependency of entry.schemaDependencies) {
      if (!dependency || typeof dependency.sourcePath !== 'string') return false;
      const key = identity(dependency.sourcePath), source = sources.get(key);
      if (!source || seen.has(key) || dependency.sourcePath !== source.sourcePath
        || dependency.sourceName !== source.sourceName || dependency.sourceHash !== source.sourceHash
        || Object.keys(dependency).some(key => !['sourcePath', 'sourceName', 'sourceHash'].includes(key))) return false;
      seen.add(key);
    }
  }
  return true;
}
