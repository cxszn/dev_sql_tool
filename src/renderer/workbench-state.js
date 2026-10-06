export const FORMATS = {
  php: { label: 'PHP', versions: [] },
  postgresql: { label: 'PostgreSQL', versions: [16, 18] },
  mysql: { label: 'MySQL', versions: ['5.7', '8.0', '8.4'] },
};

const emptyDraft = () => ({ inputMode: 'directory', inputDir: '', sourceFilesText: '', outputDir: '', guard: true, configText: '{}' });
const validFormat = (value, fallback) => Object.hasOwn(FORMATS, value) ? value : fallback;
const versionFor = (format, version) => FORMATS[format].versions.find((item) => String(item) === String(version)) ?? (format === 'mysql' ? '8.4' : format === 'postgresql' ? 16 : undefined);
const draftKey = (draft) => `${draft.sourceFormat}:${draft.sourceVersion ?? ''}>${draft.targetFormat}:${draft.targetVersion ?? ''}`;
const activate = (workbench, draft) => ({ activeKey: draftKey(draft), drafts: { ...workbench.drafts, [draftKey(draft)]: draft } });

/** 旧版 direction/dialect/targetVersion 设置升级为左右独立格式和版本。 */
export function createWorkbench(defaults = {}) {
  const reverse = defaults.direction === 'reverse';
  const dialect = validFormat(defaults.dialect, 'postgresql');
  const sourceFormat = validFormat(defaults.sourceFormat, reverse ? dialect : 'php');
  const targetFormat = validFormat(defaults.targetFormat, reverse ? 'php' : dialect);
  const draft = {
    ...emptyDraft(), sourceFormat, targetFormat,
    sourceVersion: versionFor(sourceFormat, defaults.sourceVersion ?? (reverse ? defaults.targetVersion : undefined)),
    targetVersion: versionFor(targetFormat, defaults.targetVersion),
    inputMode: defaults.inputMode === 'files' || (!defaults.inputMode && defaults.sourceFiles?.length) ? 'files' : 'directory',
    inputDir: defaults.inputDir || '',
    sourceFilesText: Array.isArray(defaults.sourceFiles) ? defaults.sourceFiles.join('\n') : '',
    outputDir: defaults.outputDir || '',
    guard: typeof defaults.guard === 'boolean' ? defaults.guard : true,
    configText: defaults.config ? JSON.stringify(defaults.config, null, 2) : '{}',
  };
  return activate({ drafts: {} }, draft);
}

export function getDraft(workbench) { return workbench.drafts[workbench.activeKey]; }

export function updateDraft(workbench, patch) {
  return activate(workbench, { ...getDraft(workbench), ...patch });
}

/** 每个格式与版本组合保存草稿；切换来源格式后不复用原格式的文件列表。 */
export function changeEndpoint(workbench, side, patch) {
  const current = getDraft(workbench);
  const format = validFormat(patch.format, current[`${side}Format`]);
  const version = versionFor(format, patch.version ?? (format === current[`${side}Format`] ? current[`${side}Version`] : undefined));
  const next = { ...current, [`${side}Format`]: format, [`${side}Version`]: version };
  const saved = workbench.drafts[draftKey(next)];
  if (saved) return activate(workbench, saved);
  if (side === 'source' && format !== current.sourceFormat) next.sourceFilesText = '';
  return activate(workbench, next);
}

/** 首次交换格式、版本和目录；文件清单属于原来源，必须另行选择。 */
export function switchDirection(workbench) {
  const current = getDraft(workbench);
  const next = {
    ...emptyDraft(), sourceFormat: current.targetFormat, sourceVersion: current.targetVersion,
    targetFormat: current.sourceFormat, targetVersion: current.sourceVersion,
    inputMode: current.inputMode, inputDir: current.outputDir,
    outputDir: current.inputMode === 'directory' ? current.inputDir : '', guard: current.guard,
  };
  return activate(workbench, draftKey(next) === workbench.activeKey ? next : workbench.drafts[draftKey(next)] || next);
}

export function conversionSelection(draft) {
  return {
    sourceFormat: draft.sourceFormat, targetFormat: draft.targetFormat,
    ...(draft.sourceFormat !== 'php' ? { sourceVersion: draft.sourceVersion } : {}),
    ...(draft.targetFormat !== 'php' ? { targetVersion: draft.targetVersion } : {}),
  };
}

export function canConvert(draft) { return draft.sourceFormat !== 'php' || draft.targetFormat !== 'php'; }

export function parseSourceFiles(text) {
  return text.split(/\r?\n/).map((line) => {
    const value = line.trim();
    return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).trim() : value;
  }).filter(Boolean);
}
