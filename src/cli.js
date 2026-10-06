import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { workspaceStorage } from './core/workspace.js';
import { normalizeTarget } from './core/dialects.js';
import { capabilities, getTemplate, writeTemplate, previewDirectory, convertDirectory, validatePhp, previewReverse, convertReverse, validateSql, exportIdeSdk, previewConversion, convertConversion } from './api.js';

const HELP = `Migration SQL Studio

  node src/cli.js preview --input <目录> --output <目录> --pg-version 16|18 [--config <JSON文件>] [--no-guard] [--json]
  node src/cli.js convert --input <目录> --output <目录> --pg-version 16|18 [--config <JSON文件>] [--no-guard] [--json]
  node src/cli.js validate --file <PHP文件> --pg-version 16|18 [--config <JSON文件>] [--json]
  node src/cli.js template --id generic|yudao|rules|seeded [--table <表名>] [--out <新PHP文件>] [--json]
  node src/cli.js capabilities
  node src/cli.js ide-sdk --output <项目目录> [--input <迁移目录>] [--json]
  node src/cli.js reverse-validate --file <SQL文件> --pg-version 16|18 [--json]
  node src/cli.js reverse-preview --files <JSON路径清单> --output <目录> --pg-version 16|18 [--no-guard] [--json]
  node src/cli.js reverse-convert --files <JSON路径清单> --output <目录> --pg-version 16|18 [--no-guard] [--json]
  node src/cli.js convert --input <目录> --output <目录> --dialect mysql --mysql-version 5.7|8.0|8.4 [--json]
  node src/cli.js preview --input <目录> --output <目录> --source-format postgresql --source-version 16 --target-format mysql --target-version 8.4 [--json]
  node src/cli.js convert --files <JSON路径清单> --output <目录> --source-format mysql --source-version 8.4 --target-format php [--json]

默认预检测 PHP 与 SQL 是否被修改；关闭预检测会在覆盖前保留备份。
preview / convert / reverse-preview / reverse-convert 均支持 --input 目录或 --files JSON路径清单，二选一。
目录递归转换并保留子目录；文件清单可列出一个或多个对应方向的绝对文件路径。
数据库命令可选 --dialect postgresql|mysql；MySQL 必须同时指定 --mysql-version 5.7|8.0|8.4。
preview / convert 可独立设置 --source-format 与 --target-format（php|postgresql|mysql），SQL 一侧必须明确提供对应版本；不要与旧方言参数混用。
转换命令可选 --ai-config <JSON文件>，字段为 enabled、endpoint、model、apiKey、instructions、timeoutSeconds（每块30–300秒，默认120）；大文件仅分块发送结构，初始化数据原样本地保留，再做整篇复核。
API Key 可省略并通过 STUDIO_AI_API_KEY 环境变量提供；不要将密钥写入命令行或提交配置文件。
所有操作只生成文件，不执行 PHP，不连接数据库。
退出码：0 成功；1 转换/预检失败；2 参数或文件错误。
`;

// JSON 解析器的原始错误可能包含配置片段，统一消息避免泄露密钥。
async function readJson(file, label) {
  let content;
  try { content = await fs.readFile(file, 'utf8'); }
  catch { throw new Error(`${label}文件无法读取。`); }
  try { return JSON.parse(content); }
  catch { throw new Error(`${label}必须是有效 JSON。`); }
}

function legacyTarget(options, template = false) {
  const dialect = options['--dialect'] ?? 'postgresql';
  if (dialect === 'mysql') {
    if (options['--pg-version']) throw new Error('MySQL 请使用 --mysql-version，不能同时指定 --pg-version。');
    if (!options['--mysql-version']) throw new Error('必须显式指定 --mysql-version 5.7、8.0 或 8.4。');
    return normalizeTarget(dialect, options['--mysql-version']);
  }
  if (options['--mysql-version']) throw new Error('--mysql-version 必须与 --dialect mysql 一起使用。');
  if (!options['--pg-version'] && !template) throw new Error('必须显式指定 --pg-version 16 或 18。');
  return normalizeTarget(dialect, options['--pg-version'] ? Number(options['--pg-version']) : 16);
}

function selectedFormats(options) {
  if (['--dialect', '--pg-version', '--mysql-version'].some(flag => flag in options)) throw new Error('左右格式参数不能与 --dialect、--pg-version 或 --mysql-version 混用。');
  const result = {};
  for (const side of ['source', 'target']) {
    const format = options[`--${side}-format`];
    if (!['php', 'postgresql', 'mysql'].includes(format)) throw new Error(`必须指定 --${side}-format php、postgresql 或 mysql。`);
    result[`${side}Format`] = format;
    const version = options[`--${side}-version`];
    if (format === 'php') {
      if (version !== undefined) throw new Error(`PHP 一侧不需要 --${side}-version。`);
    } else {
      if (!version) throw new Error(`SQL 一侧必须指定 --${side}-version。`);
      result[`${side}Version`] = normalizeTarget(format, format === 'postgresql' ? Number(version) : version).targetVersion;
    }
  }
  return result;
}

export async function runCli(argv = process.argv.slice(2)) {
  if (!argv.length || argv.includes('--help') || argv[0] === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  const [command, ...args] = argv;
  const dialectFlags = ['--dialect', '--pg-version', '--mysql-version'];
  const selectionFlags = ['--input', '--files', '--output', '--no-guard', '--ai-config', '--json'];
  const commandFlags = {
    capabilities: [],
    'ide-sdk': ['--output', '--input', '--json'],
    template: ['--id', '--table', '--out', ...dialectFlags, '--json'],
    validate: ['--file', ...dialectFlags, '--config', '--json'],
    preview: [...selectionFlags, ...dialectFlags, '--config', '--source-format', '--source-version', '--target-format', '--target-version'],
    convert: [...selectionFlags, ...dialectFlags, '--config', '--source-format', '--source-version', '--target-format', '--target-version'],
    'reverse-validate': ['--file', ...dialectFlags, '--json'],
    'reverse-preview': [...selectionFlags, ...dialectFlags],
    'reverse-convert': [...selectionFlags, ...dialectFlags],
  };
  const options = {};
  let apiKey;
  const redact = value => {
    if (typeof value === 'string') return apiKey ? value.replaceAll(apiKey, '[REDACTED]') : value;
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'apiKey').map(([key, item]) => [key, redact(item)]));
    return value;
  };
  try {
    if (!commandFlags[command]) throw new Error(`未知命令 ${command}，使用 --help 查看。`);
    for (let i = 0; i < args.length; i++) {
      const key = args[i];
      if (!commandFlags[command].includes(key) || key in options) throw new Error(`未知或重复参数 ${key}`);
      if (['--json', '--no-guard'].includes(key)) options[key] = true;
      else {
        const value = args[++i];
        if (!value || value.startsWith('--')) throw new Error(`参数 ${key} 缺少值。`);
        options[key] = value;
      }
    }
    let result;
    if (command === 'capabilities') result = capabilities();
    else if (command === 'ide-sdk') {
      if (!options['--output']) throw new Error('必须指定 --output 项目目录。');
      result = await exportIdeSdk({ outputDir: path.resolve(options['--output']), inputDir: options['--input'] ? path.resolve(options['--input']) : undefined });
    }
    else if (command === 'template') {
      const templateOptions = { tableName: options['--table'], ...legacyTarget(options, true) };
      result = options['--out']
        ? await writeTemplate({ id: options['--id'] ?? 'generic', outputPath: path.resolve(options['--out']), ...templateOptions })
        : await getTemplate(options['--id'] ?? 'generic', templateOptions);
      if (!options['--out'] && !options['--json']) { process.stdout.write(result.content); return 0; }
    } else {
      const formats = ['--source-format', '--source-version', '--target-format', '--target-version'].some(flag => flag in options) ? selectedFormats(options) : undefined;
      const target = formats ? undefined : legacyTarget(options);
      const config = options['--config'] ? await readJson(options['--config'], '配置') : {};
      if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('配置 JSON 必须是对象。');
      let ai;
      if (options['--ai-config']) {
        ai = await readJson(options['--ai-config'], 'AI 配置');
        if (!ai || Array.isArray(ai) || typeof ai !== 'object') throw new Error('AI 配置 JSON 必须是对象。');
        if (ai.enabled !== undefined && typeof ai.enabled !== 'boolean') throw new Error('AI 配置 enabled 必须为布尔值。');
        ai = { ...ai, apiKey: ai.apiKey ?? process.env.STUDIO_AI_API_KEY };
        if (typeof ai.apiKey === 'string') apiKey = ai.apiKey;
      }
      if (command === 'reverse-validate') {
        if (!options['--file']) throw new Error('缺少 --file。');
        const file = path.resolve(options['--file']);
        const snapshot = await workspaceStorage.snapshot(file, 32 * 1024 * 1024);
        if (!snapshot.bytes) throw new Error('SQL 文件不存在。');
        let source;
        try { source = new TextDecoder('utf-8', { fatal: true }).decode(snapshot.bytes); }
        catch { throw new Error('SQL 文件不是有效的 UTF-8，请先明确转换文件编码。'); }
        result = await validateSql({ source, sourceName: file, ...target });
      } else if (command === 'validate') {
        if (!options['--file']) throw new Error('缺少 --file。');
        const file = path.resolve(options['--file']);
        result = validatePhp({ source: await fs.readFile(file, 'utf8'), sourceName: file, ...target, config });
      } else {
        if (!options['--output'] || Boolean(options['--input']) === Boolean(options['--files'])) throw new Error('必须指定 --output，并在 --input 目录与 --files JSON路径清单之间二选一。');
        let selection;
        if (options['--files']) {
          const sourceFiles = await readJson(options['--files'], '文件清单');
          if (!Array.isArray(sourceFiles) || !sourceFiles.length || sourceFiles.some(file => typeof file !== 'string' || !path.isAbsolute(file))) throw new Error('--files 清单必须是非空的文件绝对路径 JSON 数组。');
          selection = { sourceFiles };
        } else selection = { inputDir: path.resolve(options['--input']) };
        const method = formats ? (command === 'preview' ? previewConversion : convertConversion)
          : { preview: previewDirectory, convert: convertDirectory, 'reverse-preview': previewReverse, 'reverse-convert': convertReverse }[command];
        result = await method({
          ...selection, outputDir: path.resolve(options['--output']),
          ...(formats ?? target), config, guard: !options['--no-guard'], ...(ai ? { ai } : {}),
        });
      }
    }
    result = redact(result);
    if (options['--json'] || command === 'capabilities') process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else if (result.ok === false) {
      for (const item of result.diagnostics) process.stderr.write(`${item.file ?? ''}${item.line ? ':' + item.line : ''} [${item.code}] ${item.message}\n`);
    } else if (command === 'ide-sdk') {
      process.stdout.write(`IDE 提示包${result.skipped ? '已存在且一致' : '已导出'}：${result.path}\n`);
    } else if (result.files) {
      process.stdout.write(`${command.endsWith('preview') ? '预检' : '转换'}成功：${result.files.length} 个文件，写入 ${result.written ?? 0}，跳过 ${result.skipped ?? 0}。\n`);
      for (const file of result.files) {
        process.stdout.write(`${file.sourceName} → ${file.outputName} [${file.status}]\n`);
        for (const warning of file.warnings ?? []) process.stdout.write(`  提示：${warning.message}\n`);
      }
      if (result.backupDir) process.stdout.write(`备份：${result.backupDir}\n`);
    } else process.stdout.write(result.sql ?? result.php ?? JSON.stringify(result, null, 2) + '\n');
    return result.ok === false ? 1 : 0;
  } catch (error) {
    const message = redact(error.message);
    const result = { ok: false, diagnostics: [{ code: 'CLI_ARGUMENT', message }] };
    (options['--json'] ? process.stdout : process.stderr).write(options['--json'] ? JSON.stringify(result) + '\n' : message + '\n');
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await runCli();
}
