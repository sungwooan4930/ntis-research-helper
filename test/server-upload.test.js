'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../server');

async function upload(name, data) {
  const server = await new Promise((r) => { const s = createApp({ orchestrator: {} }).listen(0, '127.0.0.1', () => r(s)); });
  try {
    const form = new FormData();
    form.append('file', new Blob([data]), name);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/upload`, { method: 'POST', body: form });
    return { status: res.status, json: await res.json() };
  } finally { server.closeAllConnections(); server.close(); }
}

// 쪽마다 한 줄이 있는 최소 PDF
function makePdf(lines) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  lines.forEach((line, i) => {
    const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}

test('upload: 20,000자까지 읽고 잘렸으면 알려 준다', async () => {
  const { status, json } = await upload('긴글.txt', '가'.repeat(25000));
  assert.strictEqual(status, 200);
  assert.strictEqual(json.text, '가'.repeat(20000));
  assert.deepStrictEqual([json.length, json.truncated, json.totalLength], [20000, true, 25000]);
});

test('upload: 한도 안의 파일은 그대로', async () => {
  const text = `제목\r\n\r\n${'나'.repeat(9000)}`;
  const { json } = await upload('a.txt', text);
  assert.strictEqual(json.text, text);
  assert.deepStrictEqual([json.length, json.truncated, json.totalLength], [9006, false, 9006]);
});

test('upload: 이모지 중간에서 자르지 않는다', async () => {
  const { json } = await upload('a.txt', `가${'😀'.repeat(20000)}`);
  assert.strictEqual(json.text, `가${'😀'.repeat(19999)}`);
  assert.strictEqual(json.length, 20000);
});

test('upload: PDF 쪽 표시를 본문에 넣지 않는다', async () => {
  const { status, json } = await upload('a.pdf', makePdf(['First page body text', 'Second page body text']));
  assert.strictEqual(status, 200);
  assert.ok(json.text.includes('First page body text') && json.text.includes('Second page body text'));
  assert.ok(!/-- ?\d+ of \d+ ?--/.test(json.text), json.text);
});
