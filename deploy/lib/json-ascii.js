'use strict';
// JSON.stringify with every non-ASCII character as a \uXXXX escape: Windows PowerShell 5.1 reads BOM-less files as ANSI,
// so result files must survive that (the escaped text is still valid JSON and decodes to the same strings).
function jsonAscii(obj) {
  return JSON.stringify(obj, null, 2).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
module.exports = { jsonAscii };
