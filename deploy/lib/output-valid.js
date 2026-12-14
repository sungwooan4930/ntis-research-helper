'use strict';
// 07-test checks.outputValid for one normal task response: HTTP 200, provider local, schema valid, request id present.
// Hanzi is deliberately NOT part of it (it stays in scenario evidence and in quality / qualityOk / quality.gate), so a PC
// without the Korean LoRA can still pass the functional update gate.
function outputRowValid(row) {
  return !!row && row.status === 200 && row.provider === 'local' && row.schemaOk === true && row.hasRequestId === true;
}
module.exports = { outputRowValid };
