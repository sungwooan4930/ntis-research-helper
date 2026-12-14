'use strict';

// 개인정보 라우팅 정책. privacyVerified/enabled는 호출 시점에 읽는다(캐시 없음).

function privacyModeFor(task, { allowCloud } = {}) {
  if (task === 'keywords') return 'public_keywords';
  return allowCloud === true ? 'cloud_allowed' : 'local_only';
}

function selectProviders(descriptors, { task, privacyMode }) {
  return descriptors.filter((d) => {
    if (!d.enabled) return false;
    if (task && d.capabilities && d.capabilities[task] === false) return false;
    if (d.id === 'local') return true;
    if (privacyMode === 'cloud_allowed') return d.privacyVerified === true;
    if (privacyMode === 'public_keywords') return true;
    return false;
  });
}

module.exports = { privacyModeFor, selectProviders };
