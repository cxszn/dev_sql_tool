import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as converter from './core/converter.js';
import * as reverse from './core/reverse.js';
import * as mysqlReverse from './core/mysql-reverse.js';
import { normalizeTarget, DIALECTS } from './core/dialects.js';
import { previewDirectory, convertDirectory, workspaceStorage } from './core/workspace.js';
import { previewReverse, convertReverse } from './core/reverse-workspace.js';
import { previewTranscode, convertTranscode } from './core/transcode-workspace.js';
import { transcodeSql } from './core/transcode.js';
import { IDE_SDK } from './core/ide-sdk.js';
export { exportIdeSdk } from './core/ide-sdk.js';
export { previewDirectory, convertDirectory } from './core/workspace.js';
export { previewReverse, convertReverse } from './core/reverse-workspace.js';

export const APP_ROOT = fileURLToPath(new URL('../', import.meta.url));
export const VERSION = '0.8.2';
export const TEMPLATES = [
  { id: 'generic', name: '通用业务表', description: '字段、默认值、注释与索引；从一张新表开始。', table: 'demo_item' },
  { id: 'yudao', name: '芋道审计与租户', description: 'creator / create_time / updater / update_time / deleted / tenant_id。', table: 'demo_audit' },
  { id: 'rules', name: '动态配置表名', description: '对应原始 rules 迁移；通过 JSON 显式提供配置。' },
  { id: 'seeded', name: '初始化数据与重建开关', description: '用 data() 填充初始数据；exists_drop 默认关闭。', table: 'demo_seed' },
];
export const TOOLS = [
  { name: 'migration_conversion_preview', description: '按左右独立PHP/PostgreSQL/MySQL格式与版本预览；支持目录或单多文件，不写输出' },
  { name: 'migration_conversion_convert', description: '按左右格式预检后写出PHP或SQL，跨库明确报告差异，默认开启文件保护' },
  { name: 'migration_export_ide_sdk', description: '在项目目录下导出 SqlStudio PHP IDE 提示包，保留已有不同内容；必须放在迁移输入目录之外' },
  { name: 'migration_capabilities', description: '读取当前转换器支持的方法与限制' },
  { name: 'migration_template', description: '获取 PHP 模板与 SQL 示例，不写文件' },
  { name: 'migration_validate', description: '静态校验一段 PHP 并返回 SQL，不执行 PHP' },
  { name: 'migration_preview', description: '预检 PHP 目录或明确选择的一个/多个 PHP 文件并返回 SQL，不写文件' },
  { name: 'migration_convert', description: '预检后生成 SQL 和哈希清单；默认开启文件保护' },
  { name: 'migration_write_template', description: '把内置模板保存为新 PHP 文件；已有文件会拒绝' },
  { name: 'migration_reverse_validate', description: '将 PostgreSQL 或 MySQL SQL 转为 PHP 并校验往返语义，不写文件' },
  { name: 'migration_reverse_preview', description: '预览 SQL 目录或选择的一个/多个 SQL 文件转为同名 PHP，检查双向转换与文件变更' },
  { name: 'migration_reverse_convert', description: '校验后生成同名 PHP 文件，默认保护已有文件并保留覆盖备份' },
];

export function capabilities() {
  return {
    version: VERSION,
    compilerVersion: converter.COMPILER_VERSION,
    dialects: DIALECTS,
    ideSdk: { namespace: IDE_SDK.namespace, version: IDE_SDK.version, executesPhp: false },
    inputSelection: { forward: ['directory', 'files'], reverse: ['directory', 'files'], files: '一个或多个绝对文件路径；与 inputDir 互斥。同名输出冲突时中断。', directory: '递归转换并保留子目录；SQL 输入目录排除嵌套的 PHP 输出目录。' },
    ...converter.CAPABILITIES,
    reverse: { version: reverse.REVERSE_VERSION, ...reverse.REVERSE_CAPABILITIES },
    mysqlReverse: { version: mysqlReverse.MYSQL_REVERSE_VERSION, ...mysqlReverse.MYSQL_REVERSE_CAPABILITIES },
    ai: { optional: true, interfaces: ['desktop', 'cli'], protocol: 'OpenAI-compatible Chat Completions', apiKeyStorage: 'session-only', inputLimitBytes: 32 * 1024 * 1024, chunkBytes: 16 * 1024, timeoutSeconds: { default: 120, min: 30, max: 300 }, largeFiles: '完整结构语句分块，INSERT/data()原样保留本地；超大单条结构明确报告保留', verification: '逐块及整篇一致性复核；失败整批不写出，默认关闭' },
    executesPhp: false,
    executesSql: false,
    guard: '比较上次成功转换的 PHP 与 SQL 哈希；任一修改或删除阻断，新文件可追加。',
    supportedTemplateExtensions: ['data()', 'exists_drop'],
    unsupportedTemplateExtensions: [],
    validation: '静态转换不是目标数据库实际导入验收。',
  };
}

export function validatePhp({ source, sourceName = 'migration.php', dialect = 'postgresql', targetVersion, config = {} }) {
  try {
    if (typeof source !== 'string' || Buffer.byteLength(source) > 32 * 1024 * 1024) {
      throw new Error('PHP 内容必须是字符串，且不超过 32 MiB。');
    }
    return { ok: true, ...converter.convertPhp(source, { sourceName, ...normalizeTarget(dialect, targetVersion), config }) };
  } catch (error) {
    return { ok: false, diagnostics: [{ code: error.code ?? 'INVALID_PHP', file: sourceName, line: error.line, message: error.message }] };
  }
}

/** 只读转换 SQL 文本，并返回可追踪的解析或往返校验诊断。 */
export async function validateSql({ source, sourceName = 'schema.sql', dialect = 'postgresql', targetVersion }) {
  try {
    if (typeof source !== 'string' || Buffer.byteLength(source) > 32 * 1024 * 1024) throw new Error('SQL 内容必须是字符串，且不超过 32 MiB。');
    const target = normalizeTarget(dialect, targetVersion);
    return { ok: true, ...await (dialect === 'mysql' ? mysqlReverse.reverseMysqlSql : reverse.reverseSql)(source, { sourceName, ...target }) };
  } catch (error) {
    return { ok: false, diagnostics: [{ code: error.code ?? 'INVALID_SQL', file: sourceName, line: error.line, message: error.message }] };
  }
}

/** 统一工作台的格式分流，保留原方向入口用于已有 CLI/MCP 客户端。 */
function conversionRoute(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('请选择来源与输出格式。');
  const { sourceFormat, targetFormat, sourceVersion, targetVersion, ...options } = raw;
  const formats = ['php', 'postgresql', 'mysql'];
  if (!formats.includes(sourceFormat) || !formats.includes(targetFormat)) throw new Error('来源和输出格式只支持 php、postgresql、mysql。');
  if (sourceFormat === 'php' && targetFormat === 'php') throw new Error('PHP → PHP 不需要格式转换，请选择一种 SQL 输出格式。');
  if (sourceFormat === 'php') return { kind: 'forward', options: { ...options, ...normalizeTarget(targetFormat, targetVersion) } };
  const source = normalizeTarget(sourceFormat, sourceVersion);
  if (targetFormat === 'php') return { kind: 'reverse', options: { ...options, ...source } };
  const target = normalizeTarget(targetFormat, targetVersion);
  return { kind: 'transcode', options: { ...options, sourceDialect: source.dialect, sourceVersion: source.targetVersion, targetDialect: target.dialect, targetVersion: target.targetVersion } };
}

async function conversion(raw, write) {
  try {
    const route = conversionRoute(raw);
    const methods = write ? { forward: convertDirectory, reverse: convertReverse, transcode: convertTranscode }
      : { forward: previewDirectory, reverse: previewReverse, transcode: previewTranscode };
    return await methods[route.kind](route.options);
  } catch (error) {
    return { ...workspaceStorage.result(), diagnostics: [{ code: error.code ?? 'INVALID_FORMAT', message: error.message }] };
  }
}

export const previewConversion = options => conversion(options, false);
export const convertConversion = options => conversion(options, true);

export async function validateTranscode({ source, sourceName = 'schema.sql', ...options }) {
  try {
    if (typeof source !== 'string' || Buffer.byteLength(source) > 32 * 1024 * 1024) throw new Error('SQL 必须是最多 32 MiB 的文本。');
    return { ok: true, ...await transcodeSql(source, { sourceName, ...options }) };
  } catch (error) { return { ok: false, diagnostics: [{ code: error.code ?? 'INVALID_SQL', file: sourceName, line: error.line, message: error.message }] }; }
}

export async function getTemplate(id, { tableName, dialect = 'postgresql', targetVersion = DIALECTS[dialect]?.defaultVersion } = {}) {
  const item = TEMPLATES.find((template) => template.id === id);
  if (!item) throw new Error(`未知模板，请使用 ${TEMPLATES.map((template) => template.id).join('、')}。`);
  let content = await fs.readFile(path.join(APP_ROOT, 'templates', `${id}.php`), 'utf8');
  if (tableName !== undefined) {
    if (!item.table) throw new Error('rules 模板使用配置表名，请通过 permission.database.table 指定。');
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(tableName)) throw new Error('表名须为小写字母开头的字母、数字和下划线，最多 40 字符。');
    content = content.replace(`Schema::create('${item.table}'`, `Schema::create('${tableName}'`)
      .replace(`Schema::dropIfExists('${item.table}'`, `Schema::dropIfExists('${tableName}'`);
  }
  const config = id === 'rules' ? { 'permission.database.table': 'rules' } : {};
  const result = validatePhp({ source: content, sourceName: `${id}.php`, dialect, targetVersion, config });
  if (!result.ok) throw new Error(`内置模板校验失败：${result.diagnostics.map((d) => d.message).join('；')}`);
  return { ...item, content, sql: result.sql, warnings: result.warnings, summary: result.summary, dialect, targetVersion, config };
}

// 模板写入只创建新文件，并拒绝路径中的链接，避免误写另一个工程。
export async function writeTemplate({ id, outputPath, tableName, dialect = 'postgresql', targetVersion = DIALECTS[dialect]?.defaultVersion }) {
  if (typeof outputPath !== 'string' || !path.isAbsolute(outputPath) || !/\.php$/i.test(outputPath)) {
    throw new Error('模板输出必须是绝对路径且以 .php 结尾。');
  }
  const destination = path.normalize(outputPath);
  if (process.platform === 'win32' && /[<>:"|?*]/.test(destination.slice(path.parse(destination).root.length))) {
    throw new Error('模板输出包含无效的 Windows 文件名字符。');
  }
  if (destination.slice(path.parse(destination).root.length).split(path.sep).some((part) =>
    /[ .]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('模板路径不能使用 Windows 保留设备名或以空格、句点结尾。');
  }
  for (let dir = path.dirname(destination); ; dir = path.dirname(dir)) {
    const stat = await fs.lstat(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('模板父目录必须是已存在的普通目录，不能使用符号链接。');
    if (dir === path.dirname(dir)) break;
  }
  const template = await getTemplate(id, { tableName, dialect, targetVersion });
  await fs.writeFile(destination, template.content, { encoding: 'utf8', flag: 'wx' });
  return { ok: true, path: destination };
}

export function getInfo({ executable = process.execPath, packaged = false } = {}) {
  return {
    version: VERSION,
    appPath: APP_ROOT,
    ideSdk: IDE_SDK,
    templates: TEMPLATES,
    tools: TOOLS,
    skillsPath: path.join(APP_ROOT, 'skills', 'migration-sql'),
    agentPath: path.join(APP_ROOT, 'agents', 'migration-author.md'),
    mcpConfig: {
      mcpServers: {
        'migration-sql': {
          command: executable,
          args: [path.join(APP_ROOT, 'src', 'mcp.js')],
          ...(packaged ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
        },
      },
    },
    defaults: { direction: 'forward', sourceFormat: 'php', targetFormat: 'postgresql', inputMode: 'directory', inputDir: '', sourceFiles: [], outputDir: '', targetVersion: 16, guard: true, config: {} },
  };
}
