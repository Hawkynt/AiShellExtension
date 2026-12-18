// Word, PowerPoint and Excel exports (spec §8.1): Office Open XML packages. Structure is checked here; the
// files are also opened in LibreOffice by hand when the writers change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { toDocx, toPptx, toXlsx, imageSize } from '../extension/src/domain/office.js';

// 2×3 red PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEUlEQVR4nGP4z8DAwMDAwAAADgEB/6zZw0EAAAAASUVORK5CYII=';

const model = () => ({
  provider: { id: 'chatgpt', name: 'ChatGPT' }, title: 'Sales & <review>', url: 'https://chatgpt.com/c/1', model: 'gpt-5',
  exported: new Date(Date.UTC(2026, 11, 18, 9, 5)),
  turns: [
    { role: 'user', text: 'Chart the sales\u0007 please [attached file: data.csv]' },
    { role: 'assistant', text: '# Result\n\nSales **grew** _a lot_ ~~not~~ `x<1` [docs](https://x.y).\n\n- one\n  - nested\n- [x] two\n\n1. a\n2. b\n\n> quoted\n\n```py\nprint(1)\n```\n\n| Region | Sales |\n|---|--:|\n| North | 1200.5 |\n| South | 900 |\n\n[visual: visual-1.png]\n\n---\nEnd.' },
  ],
  files: [{ name: 'visual-1.png', image: true, type: 'image/png', b64: PNG, width: 200 }, { name: 'data.csv', type: 'text/csv', b64: 'YQ==' }],
});

// Unpacks with python (stdlib), checks every XML part parses, answers { names, xml: { name: text } }.
function unpack(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'office-'));
  try {
    writeFileSync(join(dir, 'x.zip'), bytes);
    const out = execFileSync('python3', ['-I', '-c', `
import zipfile, json, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
xml_parts = {}
for n in z.namelist():
    if n.endswith('.xml') or n.endswith('.rels'):
        data = z.read(n).decode('utf-8'); xml.dom.minidom.parseString(data); xml_parts[n] = data
print(json.dumps({'names': z.namelist(), 'xml': xml_parts}))`, join(dir, 'x.zip')]);
    return JSON.parse(out.toString());
  } finally { rmSync(dir, { recursive: true }); }
}

test('image sizes are read from PNG, JPEG and GIF headers', () => {
  assert.deepEqual(imageSize(Buffer.from(PNG, 'base64')), { w: 2, h: 3 });
  const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 5, 0, 7, 0]);
  assert.deepEqual(imageSize(gif), { w: 5, h: 7 });
  const jpeg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 0, 0, 0xFF, 0xC0, 0, 11, 8, 0, 9, 0, 6, 3, 0, 0, 0]);
  assert.deepEqual(imageSize(jpeg), { w: 6, h: 9 });
});

test('the Word file is a package with styles, numbering, the text and the image', () => {
  const { names, xml } = unpack(toDocx(model()));
  for (const n of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml', 'word/media/image1.png']) assert.ok(names.includes(n), n);
  const doc = xml['word/document.xml'];
  for (const part of ['Sales &amp; &lt;review&gt;', '<w:pStyle w:val="Heading2"/>', '>ChatGPT<', '<w:b/>', '<w:i/>', '<w:strike/>', 'x&lt;1', 'w:hyperlink', '<w:numPr>',
    '<w:ilvl w:val="1"/>', '☑', 'w:val="Code"', 'print(1)', '<w:tbl>', '1200.5', 'r:embed="rId', 'w:val="Quote"', '<w:pBdr>', 'data.csv']) assert.ok(doc.includes(part), part);
  assert.ok(!doc.includes('\u0007'), 'control characters are dropped');
  assert.equal((doc.match(/<w:gridCol /g) || []).length, 2, 'a grid column per table column');
  assert.match(xml['word/_rels/document.xml.rels'], /Target="https:\/\/x\.y" TargetMode="External"/);
  assert.match(doc, /<wp:extent cx="1905000" cy="2857500"\/>/, 'a visual keeps its CSS width: 200 px');
});

test('the PowerPoint file has a title slide, text slides and a slide per picture', () => {
  const { names, xml } = unpack(toPptx(model()));
  for (const n of ['ppt/presentation.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/theme/theme1.xml', 'ppt/slides/slide1.xml', 'ppt/media/image1.png']) assert.ok(names.includes(n), n);
  const slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  assert.ok(slides.length >= 4, `${slides.length} slides`);
  assert.equal((xml['ppt/presentation.xml'].match(/<p:sldId /g) || []).length, slides.length);
  assert.ok(xml['ppt/slides/slide1.xml'].includes('Sales &amp; &lt;review&gt;'));
  const all = slides.map((n) => xml[n]).join('');
  for (const part of ['>You<', '>ChatGPT<', 'b="1"', 'print(1)', 'Consolas', '<a:buChar', '<p:pic>', 'North']) assert.ok(all.includes(part), part);
  for (const n of slides) assert.ok(xml[`ppt/slides/_rels/${n.split('/').pop()}.rels`].includes('slideLayout1.xml'));
});

test('the Excel file has the conversation and every table on its own sheet, numbers as numbers', () => {
  const { names, xml } = unpack(toXlsx(model()));
  for (const n of ['xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) assert.ok(names.includes(n), n);
  assert.match(xml['xl/workbook.xml'], /name="Conversation".*name="Table 1"/s);
  assert.ok(xml['xl/worksheets/sheet1.xml'].includes('>ChatGPT<'));
  assert.ok(xml['xl/worksheets/sheet1.xml'].includes('data.csv'), 'files of a turn are listed');
  const t = xml['xl/worksheets/sheet2.xml'];
  assert.ok(t.includes('>Region</t>') && t.includes('>North</t>'));
  assert.ok(t.includes('<v>1200.5</v>') && t.includes('<v>900</v>'));
});
