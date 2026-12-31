const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const pages = fs.readdirSync(PUBLIC).filter((name) => name.endsWith('.html'));

// ads.txt의 게시자 ID가 기준. 페이지마다 다른 ID가 섞이면 광고 수익이 엉뚱한 곳으로 간다.
const publisher = read('ads.txt').match(/^google\.com, (pub-\d+), DIRECT, f08c47fec0942fa0\s*$/m)?.[1];

test('ads.txt에 게시자 ID가 있다', () => {
  assert.match(String(publisher), /^pub-\d{16}$/);
});

for (const page of pages) {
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
