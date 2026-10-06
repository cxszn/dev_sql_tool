export const DIALECTS = Object.freeze({
  postgresql: { label: 'PostgreSQL', versions: [16, 18], defaultVersion: 16 },
  mysql: { label: 'MySQL', versions: ['5.7', '8.0', '8.4'], defaultVersion: '8.4' },
});

/** 未声明方言的旧调用继续按 PostgreSQL 校验；版本必须明确提供。 */
export function normalizeTarget(dialect = 'postgresql', targetVersion) {
  if (!Object.hasOwn(DIALECTS, dialect)) {
    const error = new Error('数据库类型只支持 postgresql 或 mysql。');
    error.code = 'UNSUPPORTED_DIALECT'; throw error;
  }
  const version = dialect === 'mysql' && typeof targetVersion === 'number' ? (targetVersion === 8 ? '8.0' : String(targetVersion)) : targetVersion;
  if (!DIALECTS[dialect].versions.includes(version)) {
    const error = new Error(`${DIALECTS[dialect].label} 版本必须明确选择 ${DIALECTS[dialect].versions.join('、')}。`);
    error.code = 'UNSUPPORTED_VERSION'; throw error;
  }
  return { dialect, targetVersion: version };
}

export function validTarget(dialect, targetVersion) {
  try { normalizeTarget(dialect, targetVersion); return true; } catch { return false; }
}
