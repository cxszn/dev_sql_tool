import fs from 'node:fs/promises';
import path from 'node:path';
import { transcodeSql, TRANSCODE_VERSION } from './transcode.js';
import { normalizeTarget } from './dialects.js';
import { workspaceStorage } from './workspace.js';
import { buildSchemaCatalog, sourceSchemaContext, validSchemaDependencies } from './schema-context.js';

const { assertSafePath, snapshot, validRelative, sha, identity, isHash, fail, diagnostic } = workspaceStorage;
const MANIFEST = '.sql-transcode-manifest.json';
const FILE_LIMIT = 32 * 1024 * 1024;
const BATCH_LIMIT = 128 * 1024 * 1024;
const sqlName = sourceName => sourceName;
const relativeName = (root, file) => path.relative(root, file).split(path.sep).join('/');

function contains(parent, child) {
  const relative = path.relative(identity(parent), identity(child));
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function checkInputIdle(directory) {
  try { await workspaceStorage.checkIdle(directory); }
  catch (error) {
    if (['RECOVERY_REQUIRED', 'WORKSPACE_LOCKED'].includes(error.code)) {
      error.message = 'SQL 输入目录正在生成或存在未完成事务，请先结束或恢复对应转换，再读取 SQL 文件。';
      error.file = directory;
    }
    throw error;
  }
}

async function checkSourceIdle(sourceFiles) {
  const checked = new Set();
  for (const source of sourceFiles) {
    for (let directory = path.dirname(source); ; directory = path.dirname(directory)) {
      if (!checked.has(identity(directory))) {
        await checkInputIdle(directory);
        checked.add(identity(directory));
      }
      if (directory === path.dirname(directory)) break;
    }
  }
}

async function scanSql(inputDir, outputDir, folder = '') {
  const directory = path.join(inputDir, ...folder.split('/'));
  await assertSafePath(directory);
  if (!folder) {
    // 选择现有 SQL 工作区的子目录时，其发布事务仍记录在上级工作区。
    for (let ancestor = path.dirname(inputDir); ; ancestor = path.dirname(ancestor)) {
      await checkInputIdle(ancestor);
      if (ancestor === path.dirname(ancestor)) break;
    }
  }
  await checkInputIdle(directory);
  const sources = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const name = folder ? `${folder}/${entry.name}` : entry.name;
    const absolute = path.join(inputDir, ...name.split('/'));
    if (entry.isSymbolicLink()) fail('UNSAFE_PATH', 'SQL 输入目录包含符号链接或 junction。', name);
    if (entry.isDirectory()) {
      if (identity(absolute) === identity(outputDir) || ['.migration-sql-backups', '.migration-sql-transactions'].includes(entry.name.toLowerCase())) continue;
      sources.push(...await scanSql(inputDir, outputDir, name));
    } else if (/\.sql$/i.test(entry.name)) {
      if (!entry.isFile() || !validRelative(name)) fail('INVALID_SOURCE_NAME', 'SQL 路径无法安全映射为 Windows SQL 文件。', name);
      await assertSafePath(absolute);
      sources.push(absolute);
    }
  }
  return sources.sort();
}

async function checkSourceSizes(sourceFiles) {
  let total = 0;
  for (const sourcePath of sourceFiles) {
    await assertSafePath(sourcePath);
    let stat;
    try { stat = await fs.lstat(sourcePath); } catch (error) {
      if (error.code === 'ENOENT') fail('SOURCE_DELETED', '选中的 SQL 文件不存在或已被删除。', sourcePath);
      throw error;
    }
    if (!stat.isFile()) fail('INVALID_SOURCE', '请选择普通 SQL 文件。', sourcePath);
    if (stat.size > FILE_LIMIT) fail('SOURCE_TOO_LARGE', '单份 SQL 文件不得超过 32 MiB。', sourcePath);
    total += stat.size;
    if (total > BATCH_LIMIT) fail('BATCH_TOO_LARGE', '选中的 SQL 文件总大小不得超过 128 MiB。');
  }
}

async function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_OPTIONS', '请选择 SQL 文件夹或 SQL 文件。');
  const folderMode = raw.inputDir !== undefined;
  if (folderMode && raw.sourceFiles !== undefined) fail('INVALID_INPUT_MODE', 'SQL 文件夹与 SQL 文件列表只能选择一种。');
  if (folderMode && (typeof raw.inputDir !== 'string' || !path.isAbsolute(raw.inputDir))) fail('INVALID_PATH', '输入目录必须为绝对路径。');
  if (!folderMode && (!Array.isArray(raw.sourceFiles) || raw.sourceFiles.length === 0)) fail('EMPTY_INPUT', '请至少选择一份 SQL 文件；不会覆盖现有基线。');
  if (typeof raw.outputDir !== 'string' || !path.isAbsolute(raw.outputDir)) fail('INVALID_PATH', '输出目录必须为绝对路径。');
  const sourceTarget = normalizeTarget(raw.sourceDialect, raw.sourceVersion);
  const outputTarget = normalizeTarget(raw.targetDialect, raw.targetVersion);
  if (raw.guard !== undefined && typeof raw.guard !== 'boolean') fail('INVALID_GUARD', 'guard 必须为布尔值。');
  const inputDir = folderMode ? path.resolve(raw.inputDir) : null;
  const outputDir = path.resolve(raw.outputDir);
  if (inputDir) {
    if (contains(outputDir, inputDir) || contains(inputDir, outputDir)) fail('OVERLAPPING_DIRECTORIES', 'SQL 输入与输出目录必须独立，不能相同或互为父子目录。');
    await assertSafePath(inputDir);
    if (!(await fs.stat(inputDir)).isDirectory()) fail('INVALID_PATH', 'SQL 输入路径必须为目录。', inputDir);
  }
  await assertSafePath(outputDir);
  try {
    if (!(await fs.stat(outputDir)).isDirectory()) fail('INVALID_PATH', '输出路径必须为目录。', outputDir);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const suppliedFiles = inputDir ? await scanSql(inputDir, outputDir) : raw.sourceFiles;
  if (!suppliedFiles.length) fail('EMPTY_INPUT', 'SQL 文件夹中没有可转换的 SQL 文件；不会覆盖现有基线。');
  const sourceFiles = [];
  const identities = new Set();
  const names = new Set();
  for (const supplied of suppliedFiles) {
    if (typeof supplied !== 'string' || !path.isAbsolute(supplied) || !/\.sql$/i.test(supplied)) fail('INVALID_SOURCE', '每个输入都必须为绝对路径的 .sql 文件。');
    const sourcePath = path.resolve(supplied);
    if (contains(outputDir, sourcePath)) fail('OVERLAPPING_DIRECTORIES', 'SQL 输入文件不能位于输出目录中，以免覆盖源文件。', sourcePath);
    const sourceName = inputDir ? relativeName(inputDir, sourcePath) : path.basename(sourcePath);
    const outputName = sqlName(sourceName);
    if (!validRelative(sourceName) || !validRelative(outputName)) fail('INVALID_SOURCE_NAME', '文件名无法安全映射为 Windows SQL 文件。', sourcePath);
    if (identities.has(identity(sourcePath)) || names.has(outputName.toLowerCase())) fail('OUTPUT_COLLISION', '选中的 SQL 文件具有重复名称或 Windows 大小写冲突。', sourcePath);
    identities.add(identity(sourcePath));
    names.add(outputName.toLowerCase());
    sourceFiles.push(sourcePath);
  }
  sourceFiles.sort();
  await checkSourceIdle(sourceFiles);
  return {
    sourceFiles, inputDir, outputDir,
    sourceDialect: sourceTarget.dialect, sourceVersion: sourceTarget.targetVersion,
    targetDialect: outputTarget.dialect, targetVersion: outputTarget.targetVersion,
    guard: raw.guard ?? true, ai: raw.ai,
  };
}

function parseManifest(bytes) {
  if (!bytes) return null;
  let saved;
  try { saved = JSON.parse(bytes.toString('utf8')); } catch { fail('INVALID_MANIFEST', 'SQL 转码基线无法解析，已停止以保护现有文件。'); }
  if (!saved || ![1, 2].includes(saved.schemaVersion) || saved.direction !== 'transcode' || typeof saved.compilerVersion !== 'string'
    || !Array.isArray(saved.entries) || !saved.entries.length) fail('INVALID_MANIFEST', 'SQL 转码基线版本、方向或格式不正确。');
  try {
    const source = normalizeTarget(saved.sourceDialect, saved.sourceVersion);
    const target = normalizeTarget(saved.targetDialect, saved.targetVersion);
    if (source.dialect !== saved.sourceDialect || source.targetVersion !== saved.sourceVersion
      || target.dialect !== saved.targetDialect || target.targetVersion !== saved.targetVersion) throw new Error('Noncanonical dialect/version');
  } catch { fail('INVALID_MANIFEST', 'SQL 转码基线的源或目标数据库类型与版本无效。'); }
  if (saved.schemaVersion === 2 && (typeof saved.inputRoot !== 'string' || !path.isAbsolute(saved.inputRoot)
    || path.resolve(saved.inputRoot) !== saved.inputRoot)) fail('INVALID_MANIFEST', 'SQL 转码目录基线的输入根目录不正确。');
  const sources = new Set();
  const outputs = new Set();
  for (const entry of saved.entries) {
    if (!entry || typeof entry.sourcePath !== 'string' || !path.isAbsolute(entry.sourcePath)
      || path.resolve(entry.sourcePath) !== entry.sourcePath || !/\.sql$/i.test(entry.sourcePath)
      || !validRelative(entry.sourceName) || entry.sourceName !== (saved.schemaVersion === 2 ? relativeName(saved.inputRoot, entry.sourcePath) : path.basename(entry.sourcePath))
      || !validRelative(entry.outputName) || entry.outputName !== sqlName(entry.sourceName)
      || !isHash(entry.sourceHash) || !isHash(entry.outputHash)
      || sources.has(identity(entry.sourcePath)) || outputs.has(entry.outputName.toLowerCase())) fail('INVALID_MANIFEST', 'SQL 转码基线包含无效、重复或越界的路径映射。');
    sources.add(identity(entry.sourcePath));
    outputs.add(entry.outputName.toLowerCase());
  }
  if (!validSchemaDependencies(saved.entries)) fail('INVALID_MANIFEST', 'SQL 转码基线包含无效或未登记的结构依赖。');
  return saved;
}

async function prepare(options, report) {
  await checkSourceSizes(options.sourceFiles);
  const snapshots = new Map();
  const snapshotLimits = new Map(options.sourceFiles.map(source => [source, FILE_LIMIT]));
  let sourceBytes = 0;
  const track = async target => {
    if (!snapshots.has(target)) {
      const isSource = snapshotLimits.has(target);
      const limit = isSource ? Math.min(FILE_LIMIT, BATCH_LIMIT - sourceBytes) : undefined;
      let saved;
      try { saved = await snapshot(target, limit); } catch (error) {
        if (isSource && limit < FILE_LIMIT && error.code === 'SOURCE_TOO_LARGE') fail('BATCH_TOO_LARGE', '读取期间 SQL 总大小超过 128 MiB，整批中断。');
        throw error;
      }
      if (isSource) sourceBytes += saved.bytes?.length || 0;
      snapshots.set(target, saved);
    }
    return snapshots.get(target);
  };
  const previous = await track(path.join(options.outputDir, MANIFEST));
  const manifest = parseManifest(previous.bytes);
  const selected = new Map(options.sourceFiles.map(source => [identity(source), source]));
  const previousEntries = new Map(manifest?.entries.map(entry => [entry.outputName.toLowerCase(), entry]) || []);
  if (manifest && options.guard) {
    if (manifest.sourceDialect !== options.sourceDialect || manifest.sourceVersion !== options.sourceVersion
      || manifest.targetDialect !== options.targetDialect || manifest.targetVersion !== options.targetVersion
      || manifest.compilerVersion !== TRANSCODE_VERSION) report.diagnostics.push({ code: 'BASELINE_OPTIONS_CHANGED', message: '源或目标数据库类型、版本或 SQL 转码器版本已改变；请选择新输出目录，或关闭预检测以备份后重新生成。' });
    if ((manifest.schemaVersion === 2) !== Boolean(options.inputDir)
      || (options.inputDir && manifest.schemaVersion === 2 && identity(manifest.inputRoot) !== identity(options.inputDir))) report.diagnostics.push({ code: 'BASELINE_INPUT_CHANGED', message: '输入方式或 SQL 输入根目录与已记录基线不同；请选择新输出目录，或关闭预检测以备份后重新生成。' });
    for (const entry of manifest.entries) {
      const selectedPath = selected.get(identity(entry.sourcePath));
      // 清单只能检查本次明确选中的源文件，不能通过被篡改的绝对路径扩大读取范围。
      if (!selectedPath) {
        report.diagnostics.push({ code: 'SOURCE_NOT_SELECTED', message: '已登记的 SQL 未包含在当前选择中；保持预检测时须继续选择全部已登记文件。', file: entry.sourceName });
        continue;
      }
      const selectedName = options.inputDir ? relativeName(options.inputDir, selectedPath) : path.basename(selectedPath);
      if (entry.outputName !== sqlName(selectedName)) {
        report.diagnostics.push({ code: 'BASELINE_INPUT_CHANGED', message: '已登记的 SQL 路径映射改变；请选择新输出目录，或关闭预检测以备份后重新生成。', file: entry.sourceName });
        continue;
      }
      const source = await track(selectedPath);
      if (source.hash !== entry.sourceHash) report.diagnostics.push({ code: source.hash ? 'SOURCE_CHANGED' : 'SOURCE_DELETED', message: source.hash ? '已转换的 SQL 文件被修改，整批中断。' : '已转换的 SQL 文件被删除，整批中断。', file: entry.sourceName });
      const output = await track(path.join(options.outputDir, entry.outputName));
      if (output.hash !== entry.outputHash) report.diagnostics.push({ code: output.hash ? 'OUTPUT_CHANGED' : 'OUTPUT_DELETED', message: output.hash ? '已生成的 SQL 文件被修改，整批中断。' : '已生成的 SQL 文件被删除，整批中断。', file: entry.outputName });
    }
  }
  // 同批文件先读取为固定快照，再建立结构目录，数据文件可排在结构文件之前。
  const sources = [];
  for (const sourcePath of options.sourceFiles) {
    const sourceName = options.inputDir ? relativeName(options.inputDir, sourcePath) : path.basename(sourcePath);
    const source = await track(sourcePath);
    if (!source.bytes) fail('SOURCE_DELETED', '读取期间 SQL 文件被删除，整批中断。', sourceName);
    const item = { sourcePath, sourceName, sourceHash: source.hash };
    try {
      item.text = new TextDecoder('utf-8', { fatal: true }).decode(source.bytes);
    } catch { item.error = { code: 'UNSUPPORTED_ENCODING', message: 'SQL 文件必须为有效 UTF-8；请明确转换编码后再试。' }; }
    sources.push(item);
  }
  const catalog = await buildSchemaCatalog(sources, options.sourceDialect, options.sourceVersion);
  const entries = [];
  for (const source of sources) {
    const { sourcePath, sourceName } = source;
    const outputName = sqlName(sourceName);
    try {
      if (catalog.errors.has(sourcePath)) throw catalog.errors.get(sourcePath);
      const context = sourceSchemaContext(catalog, sourcePath);
      const converted = await transcodeSql(source.text, {
        sourceDialect: options.sourceDialect, sourceVersion: options.sourceVersion,
        targetDialect: options.targetDialect, targetVersion: options.targetVersion, sourceName, sourceContext: context.schemaContext,
      });
      const sameDialect = options.sourceDialect === options.targetDialect;
      if (typeof converted.sql !== 'string' || !converted.sql
        || converted.verification?.syntaxValid !== true || converted.verification?.sourceRoundTrip?.semanticEqual !== true
        || converted.verification.kind !== (sameDialect ? 'same-database' : 'cross-database')
        || converted.verification.semanticEqual !== (sameDialect ? true : null)) fail('TRANSCODE_VERIFICATION_FAILED', 'SQL 转码的源语义或目标语法验证未通过，禁止输出。', sourceName);
      let sql = converted.sql;
      let aiVerification;
      if (options.ai?.enabled) {
        const { formatWithAi } = await import('./ai-format.js');
        const formatted = await formatWithAi({ content: sql, format: options.targetDialect, targetVersion: options.targetVersion, sourceName, ai: options.ai });
        if (typeof formatted.content !== 'string' || !formatted.content || formatted.verification?.semanticEqual !== true) fail('AI_VERIFICATION_FAILED', 'AI 排版结果未通过语义验证，禁止输出。', sourceName);
        sql = formatted.content;
        aiVerification = { passed: true, ...formatted.verification };
      }
      const output = await track(path.join(options.outputDir, outputName));
      const outputHash = sha(sql);
      const schemaDependencies = context.dependencies();
      const dependencyFields = schemaDependencies.length ? { schemaDependencies } : {};
      report.files.push({ sourceName, sourcePath, outputName, sql, ...dependencyFields, status: output.hash === outputHash ? 'unchanged' : output.hash ? 'replace' : 'new', warnings: [...(converted.warnings || []), ...context.warnings()], summary: converted.summary, verification: { ...converted.verification, ...(schemaDependencies.length ? { dependencies: schemaDependencies } : {}) }, ...(aiVerification ? { aiVerification } : {}) });
      entries.push({ sourcePath, sourceName, outputName, sourceHash: source.sourceHash, outputHash, ...dependencyFields });
      if (options.guard && output.hash && output.hash !== outputHash) {
        const recorded = previousEntries.get(outputName.toLowerCase());
        if (!recorded) report.diagnostics.push({ code: 'UNREGISTERED_OUTPUT', message: '未登记的 SQL 内容与生成结果不同，整批中断。', file: outputName });
        else if (recorded.outputHash === output.hash) report.diagnostics.push({ code: 'COMPILER_OUTPUT_CHANGED', message: '已有基线生成了不同 SQL 内容；请选择新目录，或关闭预检测以备份后重新生成。', file: outputName });
      }
    } catch (error) {
      report.diagnostics.push({ ...diagnostic(error), file: sourceName });
    }
  }
  return {
    direction: 'transcode', options, snapshots, snapshotLimits,
    verify: async () => {
      if (options.inputDir && JSON.stringify(await scanSql(options.inputDir, options.outputDir)) !== JSON.stringify(options.sourceFiles)) fail('CONCURRENT_CHANGE', '转换期间 SQL 文件夹中的文件列表变化，整批中断，请重新运行。');
      await checkSourceIdle(options.sourceFiles);
      await checkSourceSizes(options.sourceFiles);
    },
    manifestBytes: Buffer.from(`${JSON.stringify({
      schemaVersion: options.inputDir ? 2 : 1, direction: 'transcode', compilerVersion: TRANSCODE_VERSION,
      ...(options.inputDir ? { inputRoot: options.inputDir } : {}),
      sourceDialect: options.sourceDialect, sourceVersion: options.sourceVersion,
      targetDialect: options.targetDialect, targetVersion: options.targetVersion, entries,
    }, null, 2)}\n`),
  };
}

export async function previewTranscode(rawOptions) {
  const report = workspaceStorage.result();
  try {
    const options = await normalize(rawOptions);
    await workspaceStorage.checkIdle(options.outputDir);
    await prepare(options, report);
    report.ok = report.diagnostics.length === 0;
    report.skipped = report.files.filter(file => file.status === 'unchanged').length;
  } catch (error) { report.diagnostics.push(diagnostic(error)); }
  return report;
}

export async function convertTranscode(rawOptions) {
  const report = workspaceStorage.result();
  let release;
  try {
    const options = await normalize(rawOptions);
    await fs.mkdir(options.outputDir, { recursive: true });
    await assertSafePath(options.outputDir);
    release = await workspaceStorage.acquireLock(options.outputDir);
    await workspaceStorage.recover(options.outputDir, false, 'transcode');
    const plan = await prepare(options, report);
    if (report.diagnostics.length) return report;
    await workspaceStorage.commit(plan, report);
    report.ok = true;
    report.written = report.files.filter(file => file.status !== 'unchanged').length;
    report.skipped = report.files.length - report.written;
  } catch (error) { report.diagnostics.push(diagnostic(error)); }
  finally {
    if (release) {
      try { await release(); } catch (error) { report.ok = false; report.diagnostics.push(diagnostic(error)); }
    }
  }
  return report;
}
