'use strict';
// External-connection gate (design 5.7): enable-tunnel.ps1 may continue only when every condition holds.
// User approval is NOT part of this function: it is the script's own Y/N after the gate passes.
const fs = require('node:fs');
const path = require('node:path');

const TOKEN_FILE_NAME = 'cloudflared-token.txt';
const DEFAULT_AGE_LIMIT_DAYS = 7;
const DAY_MS = 86400000;

// 07-test checks that must be strictly true (null = skipped does not count).
const REQUIRED_TEST_CHECKS = [
  ['gatewayAuth', 'Gateway 인증 검사 미통과'],
  ['unauthBlocked', '무인증 차단 검사 미통과'],
  ['outputValid', '서비스 모델 출력 검증 미통과'],
];

// 'ok' | 'unknown' (no usable finishedAt) | 'stale'
function ageStatus(finishedAt, limitDays, now) {
  const t = typeof finishedAt === 'string' ? Date.parse(finishedAt) : NaN;
  if (!Number.isFinite(t)) return 'unknown';
  return now - t > limitDays * DAY_MS ? 'stale' : 'ok';
}

// {benchmark, tests, cloudflaredTokenPresent, ageLimitDays=7, now=Date.now()} -> {ok, missing: string[]} (Korean, short).
function checkTunnelGate({ benchmark, tests, cloudflaredTokenPresent, ageLimitDays = DEFAULT_AGE_LIMIT_DAYS, now = Date.now() } = {}) {
  const missing = [];
  const isObj = (o) => o && typeof o === 'object';

  if (!isObj(benchmark)) {
    missing.push('벤치마크 결과 없음');
  } else {
    if (benchmark.passed !== true) missing.push('벤치마크 미통과');
    const a = ageStatus(benchmark.finishedAt, ageLimitDays, now);
    if (a === 'unknown') missing.push('벤치마크 완료 시각을 알 수 없음');
    else if (a === 'stale') missing.push(`벤치마크 결과가 ${ageLimitDays}일보다 오래됨`);
  }

  if (!isObj(tests)) {
    missing.push('테스트 결과 없음');
  } else {
    const a = ageStatus(tests.finishedAt, ageLimitDays, now);
    if (a === 'unknown') missing.push('테스트 완료 시각을 알 수 없음');
    else if (a === 'stale') missing.push(`테스트 결과가 ${ageLimitDays}일보다 오래됨`);
    const checks = isObj(tests.checks) ? tests.checks : {};
    for (const [key, reason] of REQUIRED_TEST_CHECKS) if (checks[key] !== true) missing.push(reason);
  }

  if (cloudflaredTokenPresent !== true) missing.push('cloudflared 토큰 파일 없음');
  return { ok: missing.length === 0, missing };
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

// Newest (by finishedAt) parseable benchmark-results.json and test-results.json under <reportsDir>\<ts>\. Unreadable files are skipped.
function findLatestResults(reportsDir) {
  const out = { benchmark: null, tests: null };
  let subs;
  try {
    subs = fs.readdirSync(reportsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return out;
  }
  const best = { benchmark: -Infinity, tests: -Infinity };
  for (const sub of subs) {
    for (const [slot, file] of [['benchmark', 'benchmark-results.json'], ['tests', 'test-results.json']]) {
      const j = readJsonSafe(path.join(reportsDir, sub, file));
      if (!j || typeof j !== 'object') continue;
      const t = Date.parse(j.finishedAt);
      const rank = Number.isFinite(t) ? t : -1e15; // no timestamp: lowest rank, still returned if it is the only one
      if (rank > best[slot]) {
        best[slot] = rank;
        out[slot] = j;
      }
    }
  }
  return out;
}

// Korean text for enable-tunnel.ps1 (the PowerShell source stays ASCII).
const TUNNEL_TEXT = {
  'gate-failed': '외부 연결 조건을 모두 만족하지 못했습니다. 아래 항목을 해결한 뒤 다시 실행하세요.',
  confirm: 'cloudflared를 Windows 서비스로 설치하고 Cloudflare 터널에 연결합니다. 이 PC가 외부(Cloudflare)로 연결됩니다. 계속할까요?',
  'confirm-disable': 'cloudflared Windows 서비스를 제거하고 터널 연결을 끊습니다. 계속할까요?',
  'not-admin': [
    '관리자 권한이 필요합니다. 자동으로 권한을 올리지 않습니다.',
    '시작 메뉴에서 PowerShell을 우클릭, "관리자 권한으로 실행"을 선택한 뒤 같은 명령을 다시 실행하세요.',
  ].join('\n'),
  'no-cloudflared': [
    'cloudflared가 설치되어 있지 않습니다. 자동 설치하지 않습니다. 아래 명령으로 직접 설치한 뒤 다시 실행하세요.',
    '  winget install --id Cloudflare.cloudflared',
  ].join('\n'),
  'token-note': '토큰은 화면과 로그에 출력하지 않습니다. 다만 cloudflared 서비스는 "tunnel run --token <토큰>"으로 등록되므로 토큰이 서비스 등록 정보(sc qc cloudflared)와 실행 중인 서비스의 명령줄에 남습니다. 혼자 쓰는 개인 PC에서는 허용할 수 있으며, 유출이 의심되면 Cloudflare 대시보드에서 토큰을 새로 만드세요.',
  'verify': [
    '확인 방법:',
    '  Get-Service cloudflared            (Status가 Running이면 정상)',
    '  Cloudflare 대시보드 > Zero Trust > Networks > Tunnels 에서 해당 터널이 HEALTHY인지 확인',
  ].join('\n'),
  'verify-disable': '확인 방법: Get-Service cloudflared 가 "찾을 수 없음" 오류를 내면 제거된 것입니다.',
};

module.exports = { checkTunnelGate, findLatestResults, TOKEN_FILE_NAME, DEFAULT_AGE_LIMIT_DAYS, TUNNEL_TEXT };
