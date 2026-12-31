const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const pages = fs.readdirSync(PUBLIC).filter((name) => name.endsWith('.html'));
// 연구 내용을 입력하는 화면. 광고 스크립트는 같은 페이지의 입력을 읽을 수 있으므로 넣지 않는다.
const AD_FREE = ['proposal.html'];
const adPages = pages.filter((name) => !AD_FREE.includes(name));

// ads.txt의 게시자 ID가 기준. 페이지마다 다른 ID가 섞이면 광고 수익이 엉뚱한 곳으로 간다.
const publisher = read('ads.txt').match(/^google\.com, (pub-\d+), DIRECT, f08c47fec0942fa0\s*$/m)?.[1];

test('ads.txt에 게시자 ID가 있다', () => {
  assert.match(String(publisher), /^pub-\d{16}$/);
});

for (const page of adPages) {
  test(`${page}: <head> 안에 애드센스 코드가 한 번만 있다`, () => {
    const html = read(page);
    const all = html.match(/<script[^>]*adsbygoogle\.js[^>]*><\/script>/g) || [];
    assert.strictEqual(all.length, 1);
    assert.ok(html.indexOf(all[0]) < html.indexOf('</head>'), '코드가 <head> 밖에 있음');
    assert.match(all[0], /\basync\b/);
    assert.match(all[0], /crossorigin="anonymous"/);
    assert.ok(all[0].includes(`src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-${publisher}"`));
  });
}

test('개인정보처리방침에 애드센스 필수 고지가 있다', () => {
  const html = read('privacy.html');
  assert.match(html, /이전에 방문한 기록/);
  assert.ok(html.includes('https://adssettings.google.com'), 'Google 맞춤 광고 해제 링크');
  assert.ok(html.includes('https://www.aboutads.info'), '제3자 광고 업체 해제 링크');
});

test('proposal.html: 외부 스크립트가 없고 CSP로도 막는다', () => {
  const html = read('proposal.html');
  assert.doesNotMatch(html, /adsbygoogle|googlesyndication/);
  const srcs = [...html.matchAll(/<script\b[^>]*>/g)].map(([tag]) => tag.match(/src="([^"]+)"/)?.[1]);
  assert.ok(srcs.length > 0);
  for (const src of srcs) assert.match(String(src), /^\/[\w-]+\.js\?v=/);
  const csp = html.indexOf(`<meta http-equiv="Content-Security-Policy" content="script-src 'self'"`);
  assert.ok(csp > 0 && csp < html.indexOf('<script'), 'CSP는 첫 스크립트보다 앞에 있어야 한다');
});

test('광고가 있는 페이지에는 신청서·연구과제 입력란이 없다', () => {
  for (const page of adPages) assert.doesNotMatch(read(page), /<textarea|type="file"/, page);
});

test('신청서 내용을 브라우저 저장소에 쓰지 않는다(홈의 광고 스크립트가 읽을 수 있다)', () => {
  for (const file of ['proposal.js', 'review.js', 'review-run.js', 'segments.js', 'diff.js']) {
    assert.doesNotMatch(read(file), /localStorage|indexedDB|sessionStorage\.setItem|document\.cookie/, file);
  }
});
