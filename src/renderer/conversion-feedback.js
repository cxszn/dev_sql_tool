export function parseAiTimeout(value) {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 30 || seconds > 300) {
    throw new Error('每块超时需填写 30～300 秒之间的整数。');
  }
  return seconds;
}

function aiVerification(file) {
  return file.verification?.ai || file.aiVerification;
}

export function hasAppliedAi(file) {
  const verification = aiVerification(file);
  return verification?.passed === true && verification.applied !== false;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes >= 1024 * 1024 ? 'MiB' : 'KiB';
  const amount = bytes / (unit === 'MiB' ? 1024 * 1024 : 1024);
  return `${Number(amount.toFixed(1))} ${unit}`;
}

export function aiScopeText(file) {
  const verification = aiVerification(file);
  if (!verification) return '';
  if (verification.passed !== true) return 'AI 输出复核未通过';
  const pieces = [];
  if (verification.applied === false) pieces.push('原文已保留，无需 AI 请求', '本地复核通过');
  else if (verification.strategy === 'structure-chunks') {
    const reviewed = (verification.requestedChunks || 0) + (verification.cachedChunks || 0);
    pieces.push(`AI：结构 ${reviewed} 块已复核`);
  } else pieces.push('AI 输出已复核');
  if (verification.preservedDataBytes > 0) pieces.push(`初始化数据 ${formatBytes(verification.preservedDataBytes)} 本地保留`);
  if (verification.preservedOversizedChunks > 0) pieces.push(`超大结构 ${verification.preservedOversizedChunks} 段原样保留`);
  return pieces.join('；');
}

export function schemaScopeText(file, compact = false) {
  const dependencies = file.schemaDependencies || [];
  if (!dependencies.length) return '';
  const names = dependencies.map((dependency) => dependency.sourceName || dependency.sourcePath?.split(/[\\/]/).at(-1)).filter(Boolean);
  const source = compact && names.length > 1 ? `${names.length} 个来源文件` : names.join('、');
  const dataOnly = file.summary?.createdTables === 0 && file.summary?.seedRows > 0;
  return `${dataOnly ? '只写入数据，' : ''}结构参考：${source || '所选结构文件'}`;
}

export function hasNormalizedAutoIncrement(file) {
  const verification = file.verification;
  return verification?.kind === 'normalized-auto-increment'
    && verification.semanticEqual === null
    && verification.normalizedSemanticEqual === true
    && Array.isArray(verification.normalizations)
    && verification.normalizations.length > 0;
}

export function hasVerificationEvidence(file) {
  return file.verification?.semanticEqual === true || hasNormalizedAutoIncrement(file)
    || (file.verification?.semanticEqual !== false && file.verification?.kind === 'cross-database' && file.verification.syntaxValid === true);
}

export function verificationText(file) {
  if (file.verification?.semanticEqual === false) return '往返校验失败';
  if (hasNormalizedAutoIncrement(file)) return '校验通过，自增起点已按模板重算';
  if (file.verification?.kind === 'cross-database') return file.verification.syntaxValid === true ? '目标语法校验通过，请审查跨库差异' : '目标语法校验待核验';
  if (file.verification?.semanticEqual === true) return '往返校验通过';
  return '往返校验待核验';
}

export function verificationSummaryText(files) {
  if (files.some(file => file.verification?.semanticEqual === false)) return '往返校验失败';
  if (!files.length || !files.every(hasVerificationEvidence)) return '转换校验待完成';
  if (files.some(file => file.verification?.kind === 'cross-database')) return '目标语法校验通过，请审查跨库差异';
  if (files.some(hasNormalizedAutoIncrement)) return '校验通过，自增起点已按模板重算';
  return '往返校验通过';
}
