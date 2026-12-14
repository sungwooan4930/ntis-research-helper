'use strict';

// Gateway API Key 인증. 길이·내용 차이를 노출하지 않도록 sha256 다이제스트를 timingSafeEqual로 비교한다.

const crypto = require('crypto');

const digest = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest();

function isAuthorized(header, apiKey) {
  if (typeof apiKey !== 'string' || apiKey === '') return false;
  if (typeof header !== 'string') return false;
  const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header);
  if (!m) return false;
  return crypto.timingSafeEqual(digest(m[1]), digest(apiKey));
}

// onFail(res): 오류 응답 작성 함수(서버에서 공통 오류 형식으로 주입)
function requireAuth(apiKey, onFail) {
  return (req, res, next) => {
    if (isAuthorized(req.headers.authorization, apiKey)) return next();
    return onFail(res);
  };
}

module.exports = { isAuthorized, requireAuth };
