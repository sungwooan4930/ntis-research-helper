const { test } = require('node:test');
const assert = require('node:assert');
const { logOutboundIp } = require('../lib/outbound-ip');

const fakeFetch = (ip) => async () => ({ ok: true, json: async () => ({ ip }) });

test('나가는 IP를 로그에 남긴다', async () => {
  const logs = [];
  const ip = await logOutboundIp({ fetchImpl: fakeFetch('74.220.48.29'), log: (m) => logs.push(m), warn: (m) => logs.push('W ' + m), allowed: '' });
  assert.strictEqual(ip, '74.220.48.29');
  assert.deepStrictEqual(logs, ['[startup] outbound IP: 74.220.48.29']);
});

test('NTIS_ALLOWED_IPS에 없으면 경고한다', async () => {
  const logs = [];
  await logOutboundIp({ fetchImpl: fakeFetch('74.220.56.7'), log: (m) => logs.push(m), warn: (m) => logs.push('W ' + m), allowed: '74.220.48.29, 165.132.82.131' });
  assert.ok(logs.some((m) => m.startsWith('W ') && m.includes('74.220.56.7') && m.includes('NTIS')));
});

test('목록에 있으면 경고하지 않는다', async () => {
  const logs = [];
  await logOutboundIp({ fetchImpl: fakeFetch('74.220.48.29'), log: (m) => logs.push(m), warn: (m) => logs.push('W ' + m), allowed: '74.220.48.29,165.132.82.131' });
  assert.ok(!logs.some((m) => m.startsWith('W ')));
});

test('조회 실패는 서버를 멈추지 않고 한 줄만 남긴다', async () => {
  const logs = [];
  const ip = await logOutboundIp({ fetchImpl: async () => { throw new Error('down'); }, log: (m) => logs.push(m), warn: (m) => logs.push('W ' + m), allowed: '' });
  assert.strictEqual(ip, null);
  assert.deepStrictEqual(logs, ['W [startup] outbound IP: 확인 실패']);
});
