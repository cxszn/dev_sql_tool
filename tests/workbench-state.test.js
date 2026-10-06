import test from 'node:test';
import assert from 'node:assert/strict';
import { FORMATS, createWorkbench, getDraft, updateDraft, changeEndpoint, switchDirection, conversionSelection, canConvert, parseSourceFiles } from '../src/renderer/workbench-state.js';

test('旧版文件夹默认设置可升级为双向工作台，首次反向交换目录', () => {
  const workbench = createWorkbench({ inputDir: 'W:\\project\\migration', outputDir: 'W:\\project\\sql', targetVersion: 18, guard: false, config: { table: 'rules' } });
  const reverse = switchDirection(workbench);
  assert.equal(getDraft(reverse).sourceFormat, 'postgresql');
  assert.equal(getDraft(reverse).targetFormat, 'php');
  assert.equal(getDraft(reverse).inputDir, 'W:\\project\\sql');
  assert.equal(getDraft(reverse).outputDir, 'W:\\project\\migration');
  assert.equal(getDraft(reverse).sourceVersion, 18);
  assert.equal(getDraft(reverse).targetVersion, undefined);
  assert.equal(getDraft(reverse).guard, false);
  assert.equal(getDraft(reverse).configText, '{}');
  assert.equal(getDraft(switchDirection(reverse)).sourceFormat, 'php');
  assert.deepEqual(getDraft(switchDirection(reverse)), getDraft(workbench));
});

test('方向切换恢复各自草稿，包括输入模式、未提交的配置和 PG 版本', () => {
  let workbench = createWorkbench({ inputDir: 'W:\\php', outputDir: 'W:\\sql' });
  workbench = updateDraft(workbench, { configText: '{"unfinished":', inputMode: 'files', sourceFilesText: 'W:\\php\\one.php' });
  const forward = getDraft(workbench);
  workbench = switchDirection(workbench);
  workbench = updateDraft(workbench, { inputMode: 'directory', inputDir: 'W:\\other-sql', outputDir: 'W:\\other-php' });
  const reverse = getDraft(workbench);
  workbench = switchDirection(workbench);
  assert.deepEqual(getDraft(workbench), forward);
  workbench = switchDirection(workbench);
  assert.deepEqual(getDraft(workbench), reverse);
});

test('从文件模式反转不会把 PHP 列表当成 SQL 输入或输出文件夹', () => {
  const original = createWorkbench({ inputMode: 'files', sourceFiles: ['W:\\first.php', 'W:\\second.php'], inputDir: 'W:\\unused', outputDir: 'W:\\sql' });
  const reverse = getDraft(switchDirection(original));
  assert.equal(reverse.inputMode, 'files');
  assert.equal(reverse.sourceFilesText, '');
  assert.equal(reverse.outputDir, '');
  assert.equal(reverse.inputDir, 'W:\\sql');
  assert.equal(getDraft(original).sourceFilesText, 'W:\\first.php\nW:\\second.php');
});

test('反向启动和单文件默认配置恢复到正确方向', () => {
  const workbench = createWorkbench({ direction: 'reverse', sourceFiles: ['W:\\table.sql'], outputDir: 'W:\\migration' });
  assert.equal(getDraft(workbench).sourceFormat, 'postgresql');
  assert.equal(getDraft(workbench).targetFormat, 'php');
  assert.equal(getDraft(workbench).inputMode, 'files');
  assert.deepEqual(parseSourceFiles(getDraft(workbench).sourceFilesText), ['W:\\table.sql']);
  assert.equal(Object.keys(workbench.drafts).length, 1);
});

test('文件夹与文件模式草稿相互保留，带空格和中文的单多文件路径完整解析', () => {
  let workbench = createWorkbench({ inputDir: 'W:\\项目\\migration' });
  workbench = updateDraft(workbench, { inputMode: 'files', sourceFilesText: '"W:\\项目 A\\one.php"\r\n\r\n W:\\项目 B\\two.php ' });
  workbench = updateDraft(workbench, { inputMode: 'directory' });
  assert.equal(getDraft(workbench).inputDir, 'W:\\项目\\migration');
  assert.deepEqual(parseSourceFiles(getDraft(workbench).sourceFilesText), ['W:\\项目 A\\one.php', 'W:\\项目 B\\two.php']);
});

test('新格式配置保留独立的 PG 与 MySQL 版本，交换时版本随格式移动', () => {
  const workbench = createWorkbench({ sourceFormat: 'mysql', sourceVersion: '5.7', targetFormat: 'postgresql', targetVersion: 18, inputDir: 'W:\\mysql', outputDir: 'W:\\pg' });
  const reversed = switchDirection(workbench);
  assert.deepEqual(conversionSelection(getDraft(reversed)), { sourceFormat: 'postgresql', sourceVersion: 18, targetFormat: 'mysql', targetVersion: '5.7' });
  assert.equal(getDraft(reversed).inputDir, 'W:\\pg');
  assert.equal(getDraft(reversed).outputDir, 'W:\\mysql');
  assert.deepEqual(getDraft(switchDirection(reversed)), getDraft(workbench));
});

test('SQL 同库跨版本支持独立选择与交换，不混淆版本类型', () => {
  const workbench = createWorkbench({ sourceFormat: 'mysql', sourceVersion: '5.7', targetFormat: 'mysql', targetVersion: '8.4' });
  const reversed = switchDirection(workbench);
  assert.deepEqual(conversionSelection(getDraft(reversed)), { sourceFormat: 'mysql', sourceVersion: '8.4', targetFormat: 'mysql', targetVersion: '5.7' });
  assert.equal(getDraft(createWorkbench({ sourceFormat: 'postgresql', sourceVersion: '18', targetFormat: 'postgresql', targetVersion: '16' })).sourceVersion, 18);
});

test('新选数据库使用合法默认版本，PHP 请求不携带数据库版本', () => {
  let workbench = changeEndpoint(createWorkbench(), 'target', { format: 'mysql' });
  assert.deepEqual(conversionSelection(getDraft(workbench)), { sourceFormat: 'php', targetFormat: 'mysql', targetVersion: '8.4' });
  workbench = switchDirection(workbench);
  assert.deepEqual(conversionSelection(getDraft(workbench)), { sourceFormat: 'mysql', sourceVersion: '8.4', targetFormat: 'php' });
  assert.deepEqual(FORMATS.mysql.versions, ['5.7', '8.0', '8.4']);
  assert.deepEqual(FORMATS.postgresql.versions, [16, 18]);
});

test('格式切换保留各组合文件草稿，来源格式改变清空不匹配文件', () => {
  const original = createWorkbench({ sourceFiles: ['W:\\migration.php'], outputDir: 'W:\\sql' });
  let workbench = changeEndpoint(original, 'target', { format: 'mysql' });
  assert.equal(getDraft(workbench).sourceFilesText, 'W:\\migration.php');
  workbench = changeEndpoint(workbench, 'source', { format: 'postgresql' });
  assert.equal(getDraft(workbench).sourceFilesText, '');
  workbench = updateDraft(workbench, { sourceFilesText: 'W:\\pg.sql' });
  const pgInput = getDraft(workbench);
  workbench = changeEndpoint(workbench, 'source', { format: 'mysql' });
  assert.equal(getDraft(workbench).sourceFilesText, '');
  workbench = changeEndpoint(workbench, 'source', { format: 'postgresql' });
  assert.deepEqual(getDraft(workbench), pgInput);
  workbench = changeEndpoint(workbench, 'source', { format: 'php' });
  workbench = changeEndpoint(workbench, 'target', { format: 'postgresql' });
  assert.deepEqual(getDraft(workbench), getDraft(original));
});

test('版本草稿独立保存路径和未完成配置，原状态不被修改', () => {
  const original = createWorkbench({ inputDir: 'W:\\php', outputDir: 'W:\\pg16' });
  let workbench = changeEndpoint(original, 'target', { version: '18' });
  workbench = updateDraft(workbench, { outputDir: 'W:\\pg18', configText: '{"unfinished":' });
  const pg18 = getDraft(workbench);
  workbench = changeEndpoint(workbench, 'target', { version: '16' });
  assert.deepEqual(getDraft(workbench), getDraft(original));
  assert.equal(getDraft(original).outputDir, 'W:\\pg16');
  workbench = changeEndpoint(workbench, 'target', { version: '18' });
  assert.deepEqual(getDraft(workbench), pg18);
});

test('同格式同版本交换仍交换目录，文件清单不会冒充交换后的源文件', () => {
  const workbench = createWorkbench({ sourceFormat: 'mysql', sourceVersion: '8.0', targetFormat: 'mysql', targetVersion: '8.0', inputDir: 'W:\\input', outputDir: 'W:\\output' });
  const swapped = getDraft(switchDirection(workbench));
  assert.equal(swapped.inputDir, 'W:\\output');
  assert.equal(swapped.outputDir, 'W:\\input');
  const files = updateDraft(workbench, { inputMode: 'files', sourceFilesText: 'W:\\input\\one.sql' });
  assert.equal(getDraft(switchDirection(files)).sourceFilesText, '');
});

test('兼容早期 MySQL dialect 配置及 reverse 使用 targetVersion 的约定', () => {
  const reverse = getDraft(createWorkbench({ direction: 'reverse', dialect: 'mysql', targetVersion: '5.7' }));
  assert.deepEqual(conversionSelection(reverse), { sourceFormat: 'mysql', sourceVersion: '5.7', targetFormat: 'php' });
  const forward = getDraft(createWorkbench({ dialect: 'mysql', targetVersion: '8.0' }));
  assert.deepEqual(conversionSelection(forward), { sourceFormat: 'php', targetFormat: 'mysql', targetVersion: '8.0' });
});

test('只有 PHP → PHP 组合禁止转换，SQL 同库与跨库组合保留', () => {
  for (const sourceFormat of Object.keys(FORMATS)) for (const targetFormat of Object.keys(FORMATS)) {
    const workbench = createWorkbench({ sourceFormat, targetFormat });
    assert.equal(canConvert(getDraft(workbench)), sourceFormat !== 'php' || targetFormat !== 'php', `${sourceFormat} → ${targetFormat}`);
  }
});

test('工作台默认设置和格式草稿不会保存 AI 密钥', () => {
  const workbench = createWorkbench({ ai: { enabled: true, apiKey: 'test-secret-not-for-storage', model: 'test-model' } });
  assert.equal(JSON.stringify(switchDirection(workbench)).includes('test-secret-not-for-storage'), false);
  assert.equal(Object.hasOwn(getDraft(workbench), 'ai'), false);
});
