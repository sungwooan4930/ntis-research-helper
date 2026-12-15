// lib/outbound-ip.js — 서버가 시작할 때 나가는 공인 IP를 로그에 남긴다.
// NTIS Open API는 등록된 IP만 받고 Render 무료 플랜의 나가는 IP는 고정이 아니므로, 바뀌면 로그에서 바로 보이게 한다.
// NTIS_ALLOWED_IPS(쉼표 구분)를 설정하면 목록에 없는 IP일 때 경고한다. 서버 동작에는 영향을 주지 않는다.

async function logOutboundIp({
  fetchImpl = fetch,
  log = console.log,
  warn = console.warn,
  allowed = process.env.NTIS_ALLOWED_IPS || '',
} = {}) {
  let ip = null;
  try {
    const r = await fetchImpl('https://api.ipify.org?format=json', { signal: AbortSignal.timeout(8000) });
    const d = r && r.ok ? await r.json() : null;
    ip = d && typeof d.ip === 'string' ? d.ip : null;
  } catch (e) {
    ip = null;
  }
  if (!ip) {
    warn('[startup] outbound IP: 확인 실패');
    return null;
  }
  log(`[startup] outbound IP: ${ip}`);
  const list = String(allowed).split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length && !list.includes(ip)) {
    warn(`[startup] outbound IP ${ip} is not in NTIS_ALLOWED_IPS — NTIS 검색이 차단될 수 있습니다. NTIS에 IP 변경 신청이 필요합니다.`);
  }
  return ip;
}

module.exports = { logOutboundIp };
