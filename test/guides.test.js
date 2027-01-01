const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const SITE = 'https://ntis-research-helper.onrender.com/';
const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const pages = fs.readdirSync(PUBLIC).filter((name) => name.endsWith('.html'));
const guides = pages.filter((name) => name.startsWith('guide-'));
// 법령·제도를 설명하는 글. 바뀌는 내용이므로 근거와 확인한 날짜를 반드시 밝힌다.
const RULES = ['guide-project-limit.html', 'guide-research-budget.html', 'guide-trl.html', 'guide-iris-apply.html', 'guide-objection.html'];
const pick = (html, re) => html.match(re)?.[1];

test('제도 안내 글 5편이 있다', () => {
  for (const name of RULES) assert.ok(guides.includes(name), name);
});

test('모든 안내 글이 모음 페이지와 사이트맵에 있다', () => {
  const hub = read('guides.html');
  const sitemap = read('sitemap.xml');
  assert.ok(sitemap.includes(`<loc>${SITE}guides.html</loc>`));
  for (const name of guides) {
    assert.ok(hub.match(/<main[\s\S]*<\/main>/)[0].includes(`href="/${name}"`), `모음 페이지에 없음: ${name}`);
    assert.ok(sitemap.includes(`<loc>${SITE}${name}</loc>`), `사이트맵에 없음: ${name}`);
  }
});

test('모든 페이지에서 모음 페이지로 갈 수 있다', () => {
  for (const name of pages) assert.ok(read(name).includes('href="/guides.html"'), name);
});

test('안내 글의 제목·설명은 서로 다르고 구조화 데이터와 맞는다', () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const name of guides) {
    const html = read(name);
    const h1 = pick(html, /<h1>([^<]+)<\/h1>/);
    const description = pick(html, /<meta name="description" content="([^"]+)"/);
    const data = JSON.parse(pick(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/));
    assert.strictEqual(pick(html, /<title>([^<]+)<\/title>/), `${h1} · NTIS 과제 도우미`, name);
    assert.strictEqual(data.headline, h1, name);
    assert.strictEqual(data.description, description, name);
    assert.strictEqual(pick(html, /<meta property="og:url" content="([^"]+)"/), SITE + name);
    titles.add(h1);
    descriptions.add(description);
  }
  assert.strictEqual(titles.size, guides.length);
  assert.strictEqual(descriptions.size, guides.length);
});

for (const name of RULES) {
  test(`${name}: 근거 자료와 확인한 날짜를 밝힌다`, () => {
    const html = read(name);
    assert.ok(html.includes(`<link rel="canonical" href="${SITE}${name}" />`));
    const modified = JSON.parse(pick(html, /<script type="application\/ld\+json">([\s\S]*?)<\/script>/)).dateModified;
    assert.match(modified, /^\d{4}-\d{2}-\d{2}$/);
    const [y, m, d] = modified.split('-').map(Number);
    assert.ok(html.includes(`${y}년 ${m}월 ${d}일에 확인`), '화면의 확인 날짜와 dateModified가 달라짐');
    const sources = pick(html, /<h2>근거 자료<\/h2>([\s\S]*?)<\/section>/);
    assert.ok((sources.match(/<a href="https:\/\//g) || []).length >= 2, '근거 링크 부족');
  });
}

test('사이트 안 링크가 모두 실제 파일을 가리킨다', () => {
  for (const name of pages) {
    for (const [, href] of read(name).matchAll(/<a\b[^>]*href="(\/[^"#?]*)/g)) {
      assert.ok(fs.existsSync(path.join(PUBLIC, href === '/' ? 'index.html' : href)), `${name} → ${href}`);
    }
  }
});
