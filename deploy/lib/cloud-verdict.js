'use strict';
// cloudFallback verdict from the executed (non-skipped) cloud scenario records [{status}], status = pass|fail|unverified.
// Fail closed: a null record or any status outside pass|fail|unverified makes the verdict false.
// Any FAIL wins (false, even beside unverified records). Otherwise any unverified record means no verdict (null, with a
// skipped[] reason added by the caller). Otherwise: true only if at least one scenario really passed. No records -> null.
function cloudFallbackVerdict(records) {
  const rs = records || [];
  if (!rs.length) return null;
  const known = new Set(['pass', 'fail', 'unverified']);
  if (rs.some((r) => !(r && known.has(r.status)))) return false;
  if (rs.some((r) => r.status === 'fail')) return false;
  if (rs.some((r) => r.status === 'unverified')) return null;
  return rs.some((r) => r.status === 'pass');
}
module.exports = { cloudFallbackVerdict };
