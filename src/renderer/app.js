'use strict';

import { FORMATS, createWorkbench, getDraft, updateDraft, changeEndpoint, switchDirection, conversionSelection, canConvert, parseSourceFiles } from './workbench-state.js';
import { parseAiTimeout, hasAppliedAi, aiScopeText, schemaScopeText, hasNormalizedAutoIncrement, hasVerificationEvidence, verificationText, verificationSummaryText } from './conversion-feedback.js';

const $ = (id) => document.getElementById(id);
const state = {
  info: null,
  busy: false,
  result: null,
  lastOperation: null,
  selectedFile: null,
  template: null,
  templateFormat: 'php',
  templateRequest: 0,
  savingTemplate: false,
  ideSdkPath: null,
  outputPath: null,
  toastTimer: null,
  workbench: createWorkbench(),
};
const reverseMetricLabels = [['tables', '表'], ['columns', '列'], ['sequences', '序列'], ['indexes', '索引'], ['foreignKeys', '外键'], ['seedRows', '初始数据'], ['drops', '删除声明']];
const pageDetails = {
  workspace: ['转换工作台', '用 PHP 编写结构与初始数据，转换为 PostgreSQL SQL。'],
  templates: ['迁移模板', '使用支持的 Schema 写法，编写可重复转换的 PHP 迁移。'],
  integration: ['AI 接入', '连接本地 MCP 服务，让 AI 按迁移规范编写、检查和转换。'],
};
const fileStatusLabels = {
  new: '待生成', pending: '待生成', ready: '待生成',
  unchanged: '未变更', skipped: '未变更', existing: '内容一致',
  changed: '待更新', replace: '待替换', updated: '已更新', written: '已生成', generated: '已生成',
  error: '转换失败', failed: '转换失败', blocked: '已阻断',
};

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = String(content);
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#icon-${name}`);
  svg.append(use);
  return svg;
}

function showNotice(message, kind = 'info') {
  const notice = $('notice');
  notice.textContent = message;
  notice.className = `notice ${kind}`;
  notice.hidden = !message;
  notice.setAttribute('role', kind === 'error' ? 'alert' : 'status');
}

function toast(message) {
  clearTimeout(state.toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  state.toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3000);
}

function messageOf(error) {
  return error && error.message ? error.message : String(error);
}

function operationStatus(message, busy = false) {
  const status = $('operation-status');
  status.lastElementChild.textContent = message;
  status.classList.toggle('busy', busy);
}

function setBusy(busy, message) {
  state.busy = busy;
  for (const control of $('conversion-form').querySelectorAll('input, select, textarea, button')) control.disabled = busy;
  $('ai-timeout').disabled = busy || !$('ai-enabled').checked;
  $('conversion-form').setAttribute('aria-busy', String(busy));
  $('preview-button').textContent = busy && message === '正在预览…' ? '正在预览…' : '预览转换';
  $('convert-button').lastElementChild.textContent = busy && message === '正在生成…' ? '正在生成…' : `生成 ${outputLanguage()}`;
  if (message) operationStatus(message, busy);
  if (!busy) $('operation-status').classList.remove('busy');
  updateFormatValidity();
  $('open-output').disabled = busy || !state.outputPath;
  for (const id of ['ide-sdk-project-dir', 'choose-ide-sdk-project', 'export-ide-sdk']) {
    $(id).disabled = busy || !state.info?.ideSdk || typeof window.studio?.exportIdeSdk !== 'function';
  }
  $('open-ide-sdk').disabled = busy || !state.ideSdkPath;
}

function setPage(page) {
  if (!pageDetails[page]) return;
  showNotice('');
  for (const button of document.querySelectorAll('[data-page]')) {
    const active = button.dataset.page === page;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const section of document.querySelectorAll('.page-view')) section.hidden = section.id !== `page-${page}`;
  $('page-title').textContent = pageDetails[page][0];
  $('page-description').textContent = page === 'workspace' ? workspaceDescription() : pageDetails[page][1];
  if (page === 'templates' && !state.template && state.info?.templates?.length) {
    loadTemplate(state.info.templates[0].id);
  }
}

function invalidatePreview() {
  state.result = null;
  state.lastOperation = null;
  state.selectedFile = null;
  state.outputPath = null;
  $('file-filter').value = '';
  $('diagnostics').hidden = true;
  $('reverse-analysis').hidden = true;
  $('open-output').disabled = true;
  renderFiles();
  renderSql();
  $('result-summary').replaceChildren(element('span', '', '设置已变更，请重新预览'));
  operationStatus('设置已变更，请重新预览');
  showNotice('');
}

function updateGuard() {
  const enabled = $('guard').checked;
  $('guard-description').textContent = enabled
    ? '对比上次成功转换记录；来源或输出文件被修改、删除时中断，新文件可追加。'
    : `关闭后允许重新生成；被替换的 ${outputLanguage()} 和旧记录会备份，不修改源文件。`;
  $('guard').closest('.guard-field').classList.toggle('guard-off', !enabled);
}

function isReverse() { return currentDraft().targetFormat === 'php'; }
function isSqlSource() { return currentDraft().sourceFormat !== 'php'; }
function outputLanguage() { return isReverse() ? 'PHP' : 'SQL'; }
function sourceLanguage() { return isSqlSource() ? 'SQL' : 'PHP'; }
function endpointLabel(side) {
  const draft = currentDraft();
  return `${FORMATS[draft[`${side}Format`]].label}${draft[`${side}Version`] ? ` ${draft[`${side}Version`]}` : ''}`;
}
function directionLabel() { return `${endpointLabel('source')} → ${endpointLabel('target')}`; }
function workspaceDescription() {
  return `${directionLabel()}，按所选格式与版本转换结构和初始数据。`;
}
function currentDraft() { return getDraft(state.workbench); }

function updateFormatValidity() {
  const invalid = !canConvert(currentDraft());
  $('format-error').hidden = !invalid;
  for (const id of ['source-format', 'target-format']) {
    $(id).setAttribute('aria-invalid', String(invalid));
    if (invalid) $(id).setAttribute('aria-describedby', 'format-error');
    else $(id).removeAttribute('aria-describedby');
  }
  $('preview-button').disabled = state.busy || invalid;
  $('convert-button').disabled = state.busy || invalid;
}

function saveDraft() {
  state.workbench = updateDraft(state.workbench, {
    inputMode: $('input-mode-files').checked ? 'files' : 'directory',
    inputDir: $('input-dir').value, sourceFilesText: $('source-files').value,
    outputDir: $('output-dir').value,
    guard: $('guard').checked, configText: $('config-json').value,
  });
}

function renderWorkbench() {
  const draft = currentDraft();
  const reverse = isReverse();
  const files = draft.inputMode === 'files';
  $('input-mode-directory').checked = !files;
  $('input-mode-files').checked = files;
  $('input-directory-field').hidden = files;
  $('input-files-field').hidden = !files;
  $('input-dir').value = draft.inputDir;
  $('input-dir').title = draft.inputDir;
  $('source-files').value = draft.sourceFilesText;
  $('output-dir').value = draft.outputDir;
  $('output-dir').title = draft.outputDir;
  for (const side of ['source', 'target']) {
    const format = draft[`${side}Format`];
    $(`${side}-format`).value = format;
    $(`${side}-version-field`).hidden = format === 'php';
    $(`${side}-version`).replaceChildren(...FORMATS[format].versions.map((version) => {
      const option = element('option', '', version);
      option.value = String(version);
      return option;
    }));
    $(`${side}-version`).value = String(draft[`${side}Version`] ?? '');
  }
  $('guard').checked = draft.guard;
  $('config-json').value = draft.configText;
  $('input-dir').required = !files;
  $('source-files').required = files;
  $('direction-caption').textContent = directionLabel();
  $('switch-direction').setAttribute('aria-label', `交换来源和输出，切换为 ${endpointLabel('target')} 转 ${endpointLabel('source')}`);
  $('switch-direction').title = '交换两侧格式、版本和目录；保留各组合设置';
  $('input-dir-label').textContent = isSqlSource() ? 'SQL 来源文件夹' : 'Migrations 文件夹';
  $('source-files-label').textContent = `${sourceLanguage()} 来源文件`;
  $('input-dir').placeholder = isSqlSource() ? '选择包含 SQL 的文件夹' : '选择包含 PHP migration 的文件夹';
  $('source-files').placeholder = `每行一个 .${sourceLanguage().toLowerCase()} 文件的绝对路径，可选择一个或多个文件`;
  $('choose-source-files').lastElementChild.textContent = `选择 ${sourceLanguage()} 文件`;
  $('output-dir-label').textContent = `${outputLanguage()} 输出文件夹`;
  $('output-dir').placeholder = `选择 ${outputLanguage()} 文件保存位置`;
  $('source-hint').textContent = files
    ? '每行一个绝对路径，可手动增删；重新选择会替换列表。'
    : `递归读取文件夹中的 .${sourceLanguage().toLowerCase()} 文件。`;
  $('output-hint').textContent = reverse
    ? `${files ? '' : '保留子目录。'}一份 .sql 对应同名 .php；多表结构和初始化数据保留在同一个迁移中。`
    : isSqlSource() ? `${files ? '按原文件名输出。' : '保留子目录与原文件名。'}生成 ${endpointLabel('target')} SQL，请使用独立输出目录。`
      : `${files ? '按文件名输出，' : '保留子目录与原文件名，'}移除开头的 migrations. 前缀，将 .php 改为 .sql。`;
  $('advanced-config').hidden = isSqlSource();
  $('config-error').hidden = true;
  $('config-json').removeAttribute('aria-invalid');
  $('convert-button').lastElementChild.textContent = `生成 ${outputLanguage()}`;
  $('file-panel-title').textContent = isSqlSource() ? 'SQL 来源文件' : '迁移文件';
  $('file-panel-title').closest('section').setAttribute('aria-label', `${sourceLanguage()} 来源文件列表`);
  $('file-filter').setAttribute('aria-label', `搜索 ${sourceLanguage()} 来源文件`);
  $('preview-language').textContent = outputLanguage();
  $('preview-panel').setAttribute('aria-label', `${outputLanguage()} 预览`);
  $('sql-preview').setAttribute('aria-label', `${outputLanguage()} 源码`);
  $('sql-empty').querySelector('.code-empty-symbol').textContent = reverse ? '<?php' : '</>';
  $('sql-empty').querySelector('h3').textContent = reverse ? '把现有 SQL 变成可维护的迁移' : '生成前，先看清每一条 SQL';
  $('sql-empty').querySelector('p').textContent = reverse ? '预览保留结构与初始数据，同时校验 SQL → PHP → SQL 的语义。'
    : isSqlSource() ? '按两侧数据库版本转换，查看目标 SQL 和兼容性提示后再生成。' : '预览会解析 PHP 并检查文件变更，结果将在这里显示。';
  $('sql-empty').querySelector('.code-empty-note').textContent = directionLabel();
  if (!$('page-workspace').hidden) $('page-description').textContent = workspaceDescription();
  updateInputCount();
  updateGuard();
  updateFormatValidity();
}

function updateInputCount() {
  const count = parseSourceFiles($('source-files').value).length;
  $('input-count').textContent = count ? `已列出 ${count} 个 ${sourceLanguage()} 文件` : '可选单个或多个文件';
}

function changeDirection() {
  if (state.busy) return;
  saveDraft();
  state.workbench = switchDirection(state.workbench);
  renderWorkbench();
  invalidatePreview();
  operationStatus(`已切换为 ${directionLabel()}，请检查路径并预览`);
  if (currentDraft().inputMode === 'files' && !parseSourceFiles(currentDraft().sourceFilesText).length) {
    showNotice(`请选择一个或多个 ${sourceLanguage()} 文件，并填写 ${outputLanguage()} 输出文件夹。另一方向的设置已保留。`);
  }
}

function changeFormat(side, kind) {
  if (state.busy) return;
  const value = $(`${side}-${kind}`).value;
  saveDraft();
  state.workbench = changeEndpoint(state.workbench, side, { [kind]: value });
  renderWorkbench();
  invalidatePreview();
  if (side === 'source' && currentDraft().inputMode === 'files' && !parseSourceFiles(currentDraft().sourceFilesText).length) {
    showNotice(`来源格式已更改，请选择 ${endpointLabel('source')} 文件。其他组合的文件列表已保留。`);
  }
}

function readOptions() {
  saveDraft();
  const draft = currentDraft();
  if (!canConvert(draft)) throw new Error('PHP → PHP 无需转换，请将一侧选择为 PostgreSQL 或 MySQL。');
  const options = { ...conversionSelection(draft), outputDir: draft.outputDir.trim(), guard: draft.guard };
  if (draft.inputMode === 'files') {
    options.sourceFiles = parseSourceFiles(draft.sourceFilesText);
    if (!options.sourceFiles.length) {
      $('source-files').focus();
      throw new Error(`请选择一个或多个 ${sourceLanguage()} 文件，或每行填写一个绝对路径。`);
    }
    const seen = new Set();
    const extension = `.${sourceLanguage().toLowerCase()}`;
    for (const file of options.sourceFiles) {
      if (!/^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+[\\/])/i.test(file) || !file.toLowerCase().endsWith(extension)) {
        $('source-files').focus();
        throw new Error(`${sourceLanguage()} 文件需使用以 ${extension} 结尾的 Windows 绝对路径：${file}`);
      }
      const key = file.replaceAll('/', '\\').toLocaleLowerCase();
      if (seen.has(key)) { $('source-files').focus(); throw new Error(`列表中重复填写了文件：${file}`); }
      seen.add(key);
    }
  } else {
    options.inputDir = draft.inputDir.trim();
    if (!options.inputDir) { $('input-dir').focus(); throw new Error(`请选择或填写 ${sourceLanguage()} 来源文件夹。`); }
  }
  if (!options.outputDir) { $('output-dir').focus(); throw new Error(`请选择或填写 ${outputLanguage()} 输出文件夹。`); }
  if (!isSqlSource()) {
    try {
      options.config = JSON.parse(draft.configText);
      if (options.config === null || typeof options.config !== 'object' || Array.isArray(options.config)) throw new Error('配置必须是 JSON 对象。');
    } catch (error) {
      $('config-error').textContent = `配置 JSON 无效：${messageOf(error)}`;
      $('config-error').hidden = false;
      $('config-json').setAttribute('aria-invalid', 'true');
      $('advanced-config').open = true;
      $('config-json').focus();
      throw new Error('请修正动态配置映射中的 JSON。');
    }
    $('config-error').hidden = true;
    $('config-json').removeAttribute('aria-invalid');
  }
  if ($('ai-enabled').checked) {
    if (!$('ai-endpoint').value.trim() || !$('ai-model').value.trim()) {
      $('ai-settings').open = true;
      (!$('ai-endpoint').value.trim() ? $('ai-endpoint') : $('ai-model')).focus();
      throw new Error('开启 AI 辅助输出后，请填写接口地址和模型名称。');
    }
    let timeoutSeconds;
    try { timeoutSeconds = parseAiTimeout($('ai-timeout').value); }
    catch (error) {
      $('ai-settings').open = true;
      $('ai-timeout').setAttribute('aria-invalid', 'true');
      $('ai-timeout').focus();
      throw error;
    }
    $('ai-timeout').removeAttribute('aria-invalid');
    options.ai = {
      enabled: true, endpoint: $('ai-endpoint').value.trim(), model: $('ai-model').value.trim(),
      apiKey: $('ai-api-key').value, instructions: $('ai-instructions').value.trim(),
      timeoutSeconds,
    };
  }
  return options;
}

async function chooseDirectory(kind, fieldId) {
  if (state.busy) return;
  const status = $('operation-status').lastElementChild.textContent;
  let changed = false;
  setBusy(true, '正在选择文件夹…');
  try {
    const path = await window.studio.chooseDirectory(kind);
    if (path) {
      $(fieldId).value = path;
      $(fieldId).title = path;
      saveDraft();
      invalidatePreview();
      changed = true;
    }
  } catch (error) { showNotice(`无法选择文件夹：${messageOf(error)}`, 'error'); }
  finally { setBusy(false, changed ? '路径已更新，请重新预览' : status); }
}

async function chooseSourceFiles() {
  if (state.busy) return;
  const status = $('operation-status').lastElementChild.textContent;
  let changed = false;
  setBusy(true, `正在选择 ${sourceLanguage()} 文件…`);
  try {
    const files = await window.studio.chooseSourceFiles(sourceLanguage().toLowerCase());
    if (Array.isArray(files) && files.length) {
      $('source-files').value = files.join('\n');
      saveDraft();
      updateInputCount();
      invalidatePreview();
      changed = true;
    }
  } catch (error) { showNotice(`无法选择文件：${messageOf(error)}。也可以手动填写文件路径。`, 'error'); }
  finally { setBusy(false, changed ? '文件列表已更新，请重新预览' : status); }
}

async function runConversion(mode) {
  if (state.busy) return;
  let options;
  try { options = readOptions(); }
  catch (error) { showNotice(messageOf(error), 'error'); return; }
  showNotice('');
  setBusy(true, mode === 'preview' ? '正在预览…' : '正在生成…');
  try {
    const method = mode === 'preview' ? 'previewConversion' : 'convertConversion';
    const result = await window.studio[method](options);
    if (!result || typeof result.ok !== 'boolean' || !Array.isArray(result.files)) throw new Error('转换引擎返回了无法识别的结果。');
    state.result = result;
    state.lastOperation = mode;
    const previous = state.selectedFile;
    state.selectedFile = result.files.find((file) => (file.sourcePath || file.sourceName) === (previous?.sourcePath || previous?.sourceName)) || result.files[0] || null;
    state.outputPath = mode === 'convert' && result.ok ? options.outputDir : null;
    $('file-filter').value = '';
    const requestedCount = options.sourceFiles?.length ?? result.files.length;
    if (isSqlSource()) renderReverseSummary(result, mode, requestedCount);
    else renderSummary(result, mode);
    renderFiles();
    renderSql();
    const verificationDiagnostics = [];
    if (isSqlSource() && result.ok) for (const file of result.files) {
      if (!hasVerificationEvidence(file)) verificationDiagnostics.push({
        code: file.verification?.semanticEqual === false ? 'ROUNDTRIP_MISMATCH' : 'ROUNDTRIP_UNCONFIRMED',
        message: file.verification?.semanticEqual === false ? '往返语义校验失败，请检查转换结果。' : '未收到完整的转换校验证据，请检查结果。',
        severity: file.verification?.semanticEqual === false ? 'error' : 'warning', file: file.sourceName,
      });
      if (!hasReverseSummary(file)) verificationDiagnostics.push({ code: 'SUMMARY_UNCONFIRMED', message: '转换统计不完整，表、列、序列、索引、外键、初始数据或删除声明数量待核验。', severity: 'warning', file: file.sourceName });
    }
    renderDiagnostics({ ...result, diagnostics: [...(result.diagnostics || []), ...verificationDiagnostics] });
    const verified = result.files.length > 0 && result.files.length === requestedCount && result.files.every((file) => hasVerificationEvidence(file) && hasReverseSummary(file));
    const crossDatabase = result.files.some((file) => file.verification?.kind === 'cross-database');
    const normalizedAutoIncrement = result.files.some(hasNormalizedAutoIncrement);
    const verificationMessage = verificationSummaryText(result.files);
    if (!result.ok) {
      showNotice('转换已中断。请根据下方诊断处理相关文件后重试；不支持的语法不会被跳过。', 'error');
      operationStatus('已中断，请处理诊断');
    } else if (mode === 'preview') {
      operationStatus(!result.files.length ? `未找到 ${sourceLanguage()} 文件` : isSqlSource()
        ? (verified ? `预览完成，${verificationMessage}；尚未写入文件` : '预览已返回，部分统计或转换校验待核验')
        : '预览完成，尚未写入文件');
      if (!result.files.length) showNotice(`没有可转换的 ${sourceLanguage()} 文件，请检查输入路径或文件列表。`);
      else if (isSqlSource() && !verified) showNotice('尚未获得全部文件的完整统计与转换校验证据，请检查结果与诊断。');
      else if (crossDatabase) showNotice('目标语法校验通过，请审查跨库差异；此结果不表示数据库运行行为完全相同。');
      else if (normalizedAutoIncrement) showNotice('PHP 已省略原始自增起点，回编 SQL 将根据本文件数据重新计算；缺省 ID 的实际取值可能变化，请查看下方提示。尚未执行任何 SQL。');
      else if (result.files.some((file) => file.summary?.destructive || file.summary?.drops > 0)) showNotice('预览涉及已有对象的删除或变更，请检查下方具体提示。本工具尚未执行任何 SQL。');
    } else {
      const message = `${outputLanguage()} 输出完成：写入 ${result.written ?? '未知'} 个，跳过 ${result.skipped ?? '未知'} 个文件。${isSqlSource() ? (verified ? `${verificationMessage}。` : '统计或转换校验尚未全部确认，请检查结果。') : ''}尚未执行到数据库。`;
      showNotice(result.backupDir ? `${message} 备份目录：${result.backupDir}` : message, !crossDatabase && !normalizedAutoIncrement && (!isSqlSource() || verified) ? 'success' : 'info');
      operationStatus(`${outputLanguage()} 文件已生成${isSqlSource() ? (verified ? `，${verificationMessage}` : '，请检查校验状态') : ''}`);
    }
  } catch (error) {
    invalidatePreview();
    $('result-summary').replaceChildren(element('span', '', '操作未完成'));
    operationStatus('操作未完成，请查看错误信息');
    showNotice(`操作失败：${messageOf(error)}`, 'error');
  } finally { setBusy(false); }
}

function renderSummary(result, mode) {
  const warningCount = result.files.reduce((count, file) => count + (file.warnings?.length || 0), 0);
  const values = [[result.files.length, '个文件']];
  const seedRows = result.files.reduce((count, file) => count + (file.summary?.seedRows || 0), 0);
  const destructiveFiles = result.files.filter((file) => file.summary?.destructive).length;
  if (seedRows) values.push([seedRows, '条待插入数据']);
  if (destructiveFiles) values.push([destructiveFiles, '个含删除/变更']);
  if (mode === 'convert' && result.ok) values.push([result.written || 0, '已写入'], [result.skipped || 0, '跳过']);
  if (warningCount) values.push([warningCount, '条提示']);
  const aiCount = result.files.filter(hasAppliedAi).length;
  if (aiCount) values.push([aiCount, '个 AI 输出已复核']);
  if (!result.ok) values.push([result.diagnostics?.length || 1, '项问题']);
  $('result-summary').replaceChildren(...values.map(([count, label]) => {
    const item = element('span');
    item.append(element('strong', '', count), document.createTextNode(label));
    return item;
  }));
}

function renderFiles() {
  const files = state.result?.files || [];
  const filter = $('file-filter').value.trim().toLocaleLowerCase();
  const filtered = files.filter((file) => `${file.sourceName} ${file.sourcePath || ''} ${file.outputName}`.toLocaleLowerCase().includes(filter));
  $('file-count').textContent = files.length;
  $('file-filter').disabled = !files.length;
  $('file-empty').hidden = filtered.length > 0;
  $('file-list').hidden = !filtered.length;
  $('file-empty').querySelector('p').textContent = files.length ? '没有匹配的文件' : '还没有转换记录';
  $('file-empty').querySelector('span').textContent = files.length ? '试试其他文件名或清空搜索' : '选择文件夹或文件后点击「预览转换」';
  $('file-list').replaceChildren(...filtered.map((file) => {
    const item = element('li');
    const button = element('button', 'file-item');
    button.type = 'button';
    button.classList.toggle('selected', file === state.selectedFile);
    button.setAttribute('aria-pressed', String(file === state.selectedFile));
    button.title = file.sourcePath || file.sourceName;
    const body = element('div');
    const metadata = element('div', 'file-meta');
    const statusClass = ['unchanged', 'skipped', 'existing'].includes(file.status) ? 'unchanged'
      : ['error', 'failed', 'blocked'].includes(file.status) ? 'failed' : '';
    const completed = state.lastOperation === 'convert' && state.result.ok;
    const statusLabel = completed && file.status === 'new' ? '已生成'
      : completed && file.status === 'replace' ? '已更新'
        : fileStatusLabels[file.status] || file.status || '已解析';
    metadata.append(element('span', `file-state ${statusClass}`, statusLabel));
    if (file.summary?.seedRows) metadata.append(element('span', '', `${file.summary.seedRows} 条初始数据`));
    if (file.summary?.destructive) metadata.append(element('span', 'file-state failed', '含删除/变更'));
    if (file.warnings?.length) metadata.append(element('span', 'file-warning-count', `${file.warnings.length} 条提示`));
    body.append(element('span', 'file-name', file.sourceName), metadata);
    if (isSqlSource()) body.append(element('span', `file-verification ${file.verification?.semanticEqual === true ? 'verified' : file.verification?.semanticEqual === false ? 'failed' : 'unverified'}`, verificationText(file)));
    const schemaScope = schemaScopeText(file, true);
    if (schemaScope) {
      const scope = element('span', 'file-processing', schemaScope);
      scope.title = schemaScopeText(file);
      body.append(scope);
    }
    const aiScope = aiScopeText(file);
    if (aiScope) body.append(element('span', 'file-processing', aiScope));
    button.append(icon('file'), body);
    button.addEventListener('click', () => {
      state.selectedFile = file;
      for (const entry of $('file-list').querySelectorAll('button')) {
        const selected = entry === button;
        entry.classList.toggle('selected', selected);
        entry.setAttribute('aria-pressed', String(selected));
      }
      renderSql();
    });
    item.append(button);
    return item;
  }));
  $('file-panel-footer').textContent = files.length
    ? `${filtered.length} / ${files.length} 个文件 · 结构与初始数据`
    : isReverse() ? '每份 SQL 生成一个 PHP migration' : isSqlSource() ? '按所选数据库与版本生成 SQL' : '支持 up()、静态 data() 与 exists_drop';
}

function renderSql() {
  const file = state.selectedFile;
  const content = file?.[isReverse() ? 'php' : 'sql'];
  const hasContent = typeof content === 'string' && content.length > 0;
  $('sql-preview').hidden = !hasContent;
  $('sql-empty').hidden = hasContent;
  // 只渲染选中文件，避免整批大型初始数据同时进入 DOM。
  $('sql-content').textContent = hasContent ? content : '';
  $('sql-filename').textContent = file?.outputName || '预览';
  $('sql-filename').title = file?.outputName || '';
  $('sql-source').textContent = file?.sourceName || '尚未选择文件';
  $('sql-source').title = file?.sourcePath || file?.sourceName || '';
  let lines = 0;
  if (hasContent) {
    lines = 1;
    for (let index = 0; index < content.length - 1; index++) if (content.charCodeAt(index) === 10) lines++;
  }
  $('sql-line-count').textContent = hasContent ? `${lines.toLocaleString('zh-CN')} 行 · UTF-8` : 'UTF-8';
  $('copy-sql').disabled = !hasContent;
  const processingDetails = file ? [schemaScopeText(file), aiScopeText(file)].filter(Boolean) : [];
  $('selected-details').hidden = !file || (!isSqlSource() && !processingDetails.length);
  $('selected-details').replaceChildren();
  if (isSqlSource() && file) {
    const details = [['tables', '表'], ['columns', '列'], ['sequences', '序列'], ['indexes', '索引'], ['seedRows', '条初始数据']]
      .map(([key, label]) => Number.isInteger(file.summary?.[key]) ? `${file.summary[key].toLocaleString('zh-CN')} ${label}` : `${label}待核验`);
    $('selected-details').replaceChildren(element('span', '', details.join(' · ')), element('span', '', verificationText(file)));
  }
  for (const detail of processingDetails) $('selected-details').append(element('span', 'processing-detail', detail));
  $('sql-preview').scrollTop = 0;
  $('sql-preview').scrollLeft = 0;
}

function renderDiagnostics(result, prefix = '') {
  const items = [];
  for (const diagnostic of result.diagnostics || []) {
    items.push({ ...diagnostic, level: diagnostic.severity || (result.ok ? 'warning' : 'error') });
  }
  for (const file of result.files) {
    for (const warning of file.warnings || []) {
      items.push({ ...warning, file: file.sourceName, level: 'warning' });
    }
  }
  const hasErrors = items.some((item) => item.level === 'error');
  $(`${prefix}diagnostics`).hidden = !items.length;
  $(`${prefix}diagnostics`).classList.toggle('has-errors', hasErrors);
  $(`${prefix}diagnostics-title`).textContent = hasErrors ? '需要处理的问题' : '转换提示';
  $(`${prefix}diagnostic-list`).replaceChildren(...items.map((diagnostic) => {
    const row = element('li', `diagnostic-item ${diagnostic.level}`);
    const body = element('div', 'diagnostic-body');
    body.append(document.createTextNode(diagnostic.message || '未知诊断'));
    if (diagnostic.code) body.append(element('span', 'diagnostic-code', diagnostic.code));
    if (diagnostic.file || diagnostic.line) {
      const location = [diagnostic.file, diagnostic.line ? `第 ${diagnostic.line} 行` : ''].filter(Boolean).join(' · ');
      body.append(element('div', 'diagnostic-location', location));
    }
    row.append(element('span', 'diagnostic-level', diagnostic.level === 'error' ? '错误' : '提示'), body);
    return row;
  }));
}

function hasReverseSummary(file) {
  return reverseMetricLabels.every(([key]) => Number.isInteger(file.summary?.[key]) && file.summary[key] >= 0);
}

function renderReverseSummary(result, mode, requestedCount) {
  const files = result.files;
  const values = [[`${files.length}/${requestedCount}`, '个已解析文件']];
  const aiCount = files.filter(hasAppliedAi).length;
  if (aiCount) values.push([aiCount, '个 AI 输出已复核']);
  if (mode === 'convert' && result.ok) values.push([result.written ?? '—', '已写入'], [result.skipped ?? '—', '跳过']);
  if (!result.ok) values.push([result.diagnostics?.length || 1, '项问题']);
  $('result-summary').replaceChildren(...values.map(([count, label]) => {
    const item = element('span');
    item.append(element('strong', '', count), document.createTextNode(label));
    return item;
  }));
  $('reverse-metrics').replaceChildren(...reverseMetricLabels.map(([key, label]) => {
    const complete = files.length > 0 && files.every((file) => Number.isInteger(file.summary?.[key]) && file.summary[key] >= 0);
    const metric = element('div');
    metric.append(element('dt', '', label), element('dd', complete ? '' : 'metric-unknown', complete
      ? files.reduce((total, file) => total + file.summary[key], 0).toLocaleString('zh-CN') : '待核验'));
    return metric;
  }));
  const crossDatabase = files.some((file) => file.verification?.kind === 'cross-database');
  const normalizedAutoIncrement = files.some(hasNormalizedAutoIncrement);
  const passed = files.filter(hasVerificationEvidence).length;
  const failed = files.filter((file) => file.verification?.semanticEqual === false).length;
  const verified = requestedCount > 0 && passed === requestedCount && files.length === requestedCount;
  const summaryComplete = files.length > 0 && files.every(hasReverseSummary);
  $('reverse-verification').textContent = verified ? `${verificationSummaryText(files)} · ${passed} 个文件${summaryComplete ? '' : ' · 统计待核验'}`
    : failed ? `往返校验失败 · ${failed} 个文件` : `转换校验待完成 · ${passed}/${requestedCount} 个通过`;
  $('reverse-verification').className = `verification-state ${verified && summaryComplete && !crossDatabase && !normalizedAutoIncrement ? 'verified' : failed ? 'failed' : 'unverified'}`;
  $('verification-description').textContent = crossDatabase
    ? '校验目标 SQL 语法；未连接数据库，不保证跨库运行行为完全一致。'
    : normalizedAutoIncrement ? '除原始自增起点外的结构和显式数据已核对；回编时重新计算起点，缺省 ID 的实际取值可能变化。未连接数据库。'
      : '校验转换前后的受支持语义；不代表实际数据库导入。';
  $('reverse-analysis').hidden = false;
}

async function copyText(text, label) {
  if (!text) return;
  try {
    if (typeof window.studio?.writeClipboard === 'function') await window.studio.writeClipboard(text);
    else await navigator.clipboard.writeText(text);
    toast(`${label}已复制`);
  } catch (error) {
    showNotice(`无法复制${label}：${messageOf(error)}。可以直接选中源码手动复制。`, 'error');
  }
}

function renderTemplateList(templates) {
  $('template-count').textContent = templates.length;
  $('template-list-empty').hidden = templates.length > 0;
  $('template-list-empty').textContent = '没有可用模板。';
  $('template-list').replaceChildren(...templates.map((template) => {
    const item = element('li');
    const button = element('button', 'template-item');
    button.type = 'button';
    button.dataset.templateId = template.id;
    button.setAttribute('aria-pressed', 'false');
    button.append(element('strong', '', template.name), element('span', '', template.description));
    button.addEventListener('click', () => loadTemplate(template.id));
    item.append(button);
    return item;
  }));
}

async function loadTemplate(id) {
  const request = ++state.templateRequest;
  $('template-preview').setAttribute('aria-busy', 'true');
  $('template-content').textContent = '正在读取模板…';
  $('save-template').disabled = true;
  $('copy-template').disabled = true;
  $('template-sql-tab').disabled = true;
  try {
    const template = await window.studio.getTemplate(id);
    if (request !== state.templateRequest) return;
    if (!template || typeof template.content !== 'string') throw new Error('模板内容不可用。');
    state.template = template;
    state.templateFormat = 'php';
    $('template-name').textContent = template.name;
    $('template-description').textContent = template.description || '可复制源码或另存为 PHP migration。';
    $('save-template').disabled = state.savingTemplate;
    $('copy-template').disabled = false;
    $('template-sql-tab').disabled = !template.sql;
    for (const button of $('template-list').querySelectorAll('button')) {
      const selected = button.dataset.templateId === template.id;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    renderTemplateContent();
  } catch (error) {
    if (request !== state.templateRequest) return;
    state.template = null;
    $('template-content').textContent = '模板未能加载，请重新选择模板。';
    showNotice(`读取模板失败：${messageOf(error)}`, 'error');
  } finally {
    if (request === state.templateRequest) $('template-preview').setAttribute('aria-busy', 'false');
  }
}

function renderTemplateContent() {
  if (!state.template) return;
  const sql = state.templateFormat === 'sql';
  $('template-content').textContent = sql ? state.template.sql : state.template.content;
  $('template-format-label').textContent = sql
    ? `SQL · PostgreSQL ${state.template.targetVersion || 16} 示例`
    : 'PHP · 静态解析';
  $('copy-template').lastChild.textContent = sql ? '复制 SQL' : '复制源码';
  for (const button of document.querySelectorAll('[data-template-format]')) {
    const selected = button.dataset.templateFormat === state.templateFormat;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  $('template-preview').setAttribute('aria-labelledby', sql ? 'template-sql-tab' : 'template-php-tab');
  $('template-preview').scrollTop = 0;
  $('template-preview').scrollLeft = 0;
}

async function saveTemplate() {
  if (!state.template || state.savingTemplate || $('save-template').disabled) return;
  state.savingTemplate = true;
  $('save-template').disabled = true;
  try {
    const result = await window.studio.saveTemplate({ id: state.template.id });
    if (result?.path) showNotice(`模板已保存：${result.path}`, 'success');
  } catch (error) {
    showNotice(`保存模板失败：${messageOf(error)}`, 'error');
  } finally {
    state.savingTemplate = false;
    $('save-template').disabled = !state.template;
  }
}

async function chooseIdeSdkProject() {
  if (state.busy) return;
  setBusy(true);
  try {
    const directory = await window.studio.chooseDirectory('ide-sdk');
    if (directory) {
      $('ide-sdk-project-dir').value = directory;
      $('ide-sdk-project-dir').title = directory;
    }
  } catch (error) {
    showNotice(messageOf(error), 'error');
  } finally { setBusy(false); }
}

async function exportIdeSdk() {
  if (state.busy) return;
  const outputDir = $('ide-sdk-project-dir').value.trim();
  if (!outputDir) {
    $('ide-sdk-project-dir').focus();
    showNotice('请选择或填写项目目录，以便导出 IDE 提示包。', 'error');
    return;
  }
  setBusy(true);
  $('ide-sdk-panel').setAttribute('aria-busy', 'true');
  $('export-ide-sdk').lastElementChild.textContent = '正在导出…';
  showNotice('');
  try {
    saveDraft();
    const draft = currentDraft();
    const inputDir = draft.sourceFormat === 'php' && draft.inputMode === 'directory' ? draft.inputDir.trim()
      : draft.targetFormat === 'php' ? draft.outputDir.trim() : '';
    const result = await window.studio.exportIdeSdk({ outputDir, ...(inputDir ? { inputDir } : {}) });
    if (!result?.ok || typeof result.path !== 'string') throw new Error(result?.message || '提示包未能导出。');
    state.ideSdkPath = result.path;
    $('ide-sdk-output-path').textContent = result.path;
    $('ide-sdk-result-label').textContent = `提示包已导出 · SqlStudio ${result.version || state.info.ideSdk.version}`;
    $('ide-sdk-result').hidden = false;
    showNotice('IDE 提示包已导出。请在 IDE 中将提示包与迁移文件纳入同一项目索引。', 'success');
  } catch (error) {
    showNotice(`导出 IDE 提示包失败：${messageOf(error)}`, 'error');
  } finally {
    $('export-ide-sdk').lastElementChild.textContent = '导出提示包';
    $('ide-sdk-panel').setAttribute('aria-busy', 'false');
    setBusy(false);
  }
}

function renderIntegration(info) {
  const config = typeof info.mcpConfig === 'string' ? info.mcpConfig : JSON.stringify(info.mcpConfig, null, 2);
  $('mcp-config').textContent = config || '宿主未提供 MCP 配置。';
  $('copy-mcp').disabled = !config;
  const tools = Array.isArray(info.tools) ? info.tools : [
    { name: '预览与文件检查', description: '读取迁移并生成预览，报告文件与行号诊断。' },
    { name: 'PHP 与 SQL 格式转换', description: '按 PostgreSQL / MySQL 版本转换，写入前执行完整预检。' },
    { name: '迁移模板与编写提示', description: '读取受支持的模板和迁移编写规范。' },
  ];
  $('mcp-tools-empty').hidden = tools.length > 0;
  $('mcp-tools').replaceChildren(...tools.map((tool) => {
    const item = element('li');
    item.append(element('strong', '', tool.name), element('span', '', tool.description));
    return item;
  }));
  const skillsPath = info.skillsPath || '';
  $('skills-path').textContent = skillsPath || '宿主未提供技能目录。';
  $('copy-skills').disabled = !skillsPath;
  const agentPath = info.agentPath || info.agentsPath || '';
  $('agents-row').hidden = !agentPath;
  $('agents-path').textContent = agentPath;
  $('agents-row').querySelector('.resource-label').textContent = info.agentPath ? '智能体提示词文件' : '智能体提示词目录';
}

function bindEvents() {
  for (const button of document.querySelectorAll('[data-page]')) button.addEventListener('click', () => setPage(button.dataset.page));
  $('choose-input').addEventListener('click', () => chooseDirectory(isSqlSource() ? 'reverse-input' : 'input', 'input-dir'));
  $('choose-output').addEventListener('click', () => chooseDirectory(isReverse() ? 'reverse-output' : 'output', 'output-dir'));
  $('switch-direction').addEventListener('click', changeDirection);
  $('choose-source-files').addEventListener('click', chooseSourceFiles);
  $('conversion-form').addEventListener('submit', (event) => { event.preventDefault(); runConversion('preview'); });
  $('convert-button').addEventListener('click', () => runConversion('convert'));
  for (const side of ['source', 'target']) for (const kind of ['format', 'version']) {
    $(`${side}-${kind}`).addEventListener('change', () => changeFormat(side, kind));
  }
  for (const input of $('conversion-form').querySelectorAll('input, textarea')) input.addEventListener('input', () => {
    if (state.busy) return;
    saveDraft();
    if (input.type === 'text') input.title = input.value;
    if (input.name === 'inputMode') renderWorkbench();
    updateInputCount();
    invalidatePreview();
  });
  $('guard').addEventListener('change', updateGuard);
  $('ai-enabled').addEventListener('change', () => {
    const enabled = $('ai-enabled').checked;
    $('ai-settings').hidden = !enabled;
    $('ai-disclosure').hidden = !enabled;
    $('ai-timeout').disabled = state.busy || !enabled;
    if (enabled) $('ai-settings').open = true;
  });
  $('ai-timeout').addEventListener('input', () => $('ai-timeout').removeAttribute('aria-invalid'));
  $('config-json').addEventListener('input', () => {
    $('config-error').hidden = true;
    $('config-json').removeAttribute('aria-invalid');
  });
  $('file-filter').addEventListener('input', renderFiles);
  $('copy-sql').addEventListener('click', () => copyText(state.selectedFile?.[isReverse() ? 'php' : 'sql'], outputLanguage()));
  $('wrap-sql').addEventListener('click', () => {
    const wrap = $('sql-preview').classList.toggle('wrap');
    $('wrap-sql').setAttribute('aria-pressed', String(wrap));
  });
  $('open-output').addEventListener('click', async () => {
    if (!state.outputPath || state.busy) return;
    $('open-output').disabled = true;
    try { await window.studio.openOutput(state.outputPath); }
    catch (error) { showNotice(`无法打开输出目录：${messageOf(error)}`, 'error'); }
    finally { $('open-output').disabled = !state.outputPath || state.busy; }
  });
  $('save-template').addEventListener('click', saveTemplate);
  $('choose-ide-sdk-project').addEventListener('click', chooseIdeSdkProject);
  $('export-ide-sdk').addEventListener('click', exportIdeSdk);
  $('open-ide-sdk').addEventListener('click', async () => {
    if (!state.ideSdkPath || state.busy) return;
    $('open-ide-sdk').disabled = true;
    try { await window.studio.openOutput(state.ideSdkPath); }
    catch (error) { showNotice(`无法打开提示包目录：${messageOf(error)}`, 'error'); }
    finally { $('open-ide-sdk').disabled = !state.ideSdkPath || state.busy; }
  });
  $('copy-template').addEventListener('click', () => {
    const text = state.templateFormat === 'sql' ? state.template?.sql : state.template?.content;
    copyText(text, state.templateFormat === 'sql' ? 'SQL 示例' : 'PHP 模板');
  });
  for (const button of document.querySelectorAll('[data-template-format]')) {
    button.addEventListener('click', () => {
      state.templateFormat = button.dataset.templateFormat;
      renderTemplateContent();
    });
    button.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const target = event.key === 'Home' ? $('template-php-tab')
        : event.key === 'End' ? $('template-sql-tab')
          : button.id === 'template-php-tab' ? $('template-sql-tab') : $('template-php-tab');
      if (!target.disabled) { target.click(); target.focus(); }
    });
  }
  $('copy-mcp').addEventListener('click', () => copyText($('mcp-config').textContent, 'MCP 连接配置'));
  $('copy-skills').addEventListener('click', () => copyText(state.info?.skillsPath, '技能目录路径'));
  $('copy-agents').addEventListener('click', () => copyText(state.info?.agentPath || state.info?.agentsPath, '智能体提示词路径'));
}

async function initialize() {
  bindEvents();
  if (!window.studio) {
    setBusy(true, '本地转换服务未连接');
    showNotice('未连接本地宿主。请通过桌面软件或项目提供的本地预览服务打开此页面。', 'error');
    $('template-list-empty').textContent = '本地宿主未连接，无法读取模板。';
    $('mcp-config').textContent = '本地宿主未连接。';
    $('skills-path').textContent = '本地宿主未连接。';
    return;
  }
  setBusy(true, '正在加载本地配置…');
  try {
    const info = await window.studio.getInfo();
    state.info = info;
    $('app-version').textContent = info.version || '—';
    $('ide-sdk-version').textContent = info.ideSdk ? `${info.ideSdk.namespace} ${info.ideSdk.version}` : '提示包不可用';
    state.workbench = createWorkbench(info.defaults || {});
    renderWorkbench();
    renderFiles();
    renderSql();
    renderTemplateList(Array.isArray(info.templates) ? info.templates : []);
    renderIntegration(info);
    setBusy(false, `先预览结果，再生成 ${outputLanguage()} 文件`);
  } catch (error) {
    setBusy(false, '本地配置加载失败');
    showNotice(`无法读取本地配置：${messageOf(error)}`, 'error');
    $('template-list-empty').textContent = '模板列表未能加载，请重新启动应用。';
    $('mcp-config').textContent = '配置未能加载。';
    $('skills-path').textContent = '路径未能加载。';
  }
}

initialize();
