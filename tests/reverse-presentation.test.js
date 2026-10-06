import test from 'node:test';
import assert from 'node:assert/strict';
import { hasNormalizedAutoIncrement, hasVerificationEvidence, verificationText, verificationSummaryText } from '../src/renderer/conversion-feedback.js';

const normalized = (changes = {}) => ({ verification: {
  kind: 'normalized-auto-increment', semanticEqual: null, normalizedSemanticEqual: true,
  normalizations: [{ table: 'public.product_brand', column: 'id', sequence: 'public.product_brand_seq', originalStart: '4', generatedStart: '1' }],
  ...changes,
} });
const exact = { verification: { semanticEqual: true } };
const cross = { verification: { kind: 'cross-database', semanticEqual: null, syntaxValid: true } };

test('accepted counter normalization is successful without claiming exact roundtrip equality', () => {
  const file = normalized();
  assert.equal(hasNormalizedAutoIncrement(file), true);
  assert.equal(hasVerificationEvidence(file), true);
  assert.equal(verificationText(file), '校验通过，自增起点已按模板重算');
  assert.equal(verificationSummaryText([exact, file]), '校验通过，自增起点已按模板重算');
});

test('incomplete normalization evidence remains unconfirmed', () => {
  for (const changes of [
    { kind: 'unknown' }, { semanticEqual: undefined }, { normalizedSemanticEqual: false },
    { normalizations: [] }, { normalizations: undefined }, { normalizations: {} },
  ]) {
    const file = normalized(changes);
    assert.equal(hasNormalizedAutoIncrement(file), false);
    assert.equal(hasVerificationEvidence(file), false);
    assert.equal(verificationText(file), '往返校验待核验');
    assert.equal(verificationSummaryText([exact, file]), '转换校验待完成');
  }
});

test('a failed semantic check overrides normalization and cross-database success hints', () => {
  for (const file of [normalized({ semanticEqual: false }), { verification: { ...cross.verification, semanticEqual: false } }]) {
    assert.equal(hasNormalizedAutoIncrement(file), false);
    assert.equal(hasVerificationEvidence(file), false);
    assert.equal(verificationText(file), '往返校验失败');
    assert.equal(verificationSummaryText([exact, normalized(), file]), '往返校验失败');
  }
});

test('exact and cross-database verification retain their existing scope labels', () => {
  assert.equal(verificationText(exact), '往返校验通过');
  assert.equal(verificationSummaryText([exact]), '往返校验通过');
  assert.equal(verificationText(cross), '目标语法校验通过，请审查跨库差异');
  assert.equal(verificationSummaryText([exact, normalized(), cross]), '目标语法校验通过，请审查跨库差异');
  assert.equal(verificationSummaryText([]), '转换校验待完成');
});
