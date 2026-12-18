// Word, PowerPoint and Excel exports (spec §8.1) as Office Open XML packages (ECMA-376), written from the
// standard. Stored ZIP entries are valid OPC packages. Pure: model in, bytes out.
import { parse, spansText } from './markdown.js';
import { storedZip, fromBase64 } from './zip.js';

const enc = new TextEncoder();
// XML 1.0 allows tab, LF, CR and #x20 upward; other control characters are dropped
const clean = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
const x = (s) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
const stamp = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
const speaker = (m, role) => (role === 'user' ? 'You' : m.provider.name);
const EMU_PX = 9525;
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = `${NS_R}/`;

/** Pixel size from a PNG, JPEG or GIF header, or null. */
export function imageSize(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return { w: (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0, h: (b[20] << 24 | b[21] << 16 | b[22] << 8 | b[23]) >>> 0 };
  if (b[0] === 0x47 && b[1] === 0x49) return { w: b[6] | b[7] << 8, h: b[8] | b[9] << 8 };
  if (b[0] === 0xFF && b[1] === 0xD8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xFF) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { w: b[i + 7] << 8 | b[i + 8], h: b[i + 5] << 8 | b[i + 6] };
      i += 2 + (b[i + 2] << 8 | b[i + 3]);
    }
  }
  return null;
}

// Markers become Markdown images (pictures) and plain names (files), so the reader sees them as spans.
function markdownOf(text) {
  return text.replace(/\[(image|visual|attached file|generated file): ([^\]\n]+)\]/g, (_all, kind, name) => (kind === 'image' || kind === 'visual'
    ? `![${name}](files/${encodeURIComponent(name)})` : `📎 ${name}`));
}

/** Pictures of the model usable in Office (PNG, JPEG, GIF), by name: { name, bytes, ext, size, width }. */
function pictures(m) {
  const out = new Map();
  for (const f of m.files || []) {
    if (!f.b64) continue;
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/gif': 'gif' }[(f.type || '').toLowerCase()];
    if (!ext) continue;
    const bytes = fromBase64(f.b64);
    const size = imageSize(bytes);
    if (size) out.set(f.name, { name: f.name, bytes, ext, size, width: f.width });
  }
  return out;
}
const pictureOf = (pics, src) => (src?.startsWith('files/') ? pics.get(decodeURIComponent(src.slice(6))) : null);

/** Display size in EMU: a visual's CSS width, else its pixels, at most maxW × maxH. */
function fit(p, maxW, maxH) {
  let w = (p.width || p.size.w) * EMU_PX;
  let h = w * (p.size.h / p.size.w);
  const k = Math.min(1, maxW / w, maxH / h);
  w = Math.round(w * k);
  h = Math.round(h * k);
  return { w, h };
}

function contentTypes(overrides, exts) {
  const img = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif' };
  return `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${
    [...exts].map((e) => `<Default Extension="${e}" ContentType="${img[e]}"/>`).join('')}${
    overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
}
const rels = (list) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
  list.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${x(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
const core = (m) => `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(m.title || '')}</dc:title><dc:creator>${x(m.provider.name)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${iso(m.exported || new Date())}</dcterms:created></cp:coreProperties>`;
const pkgRels = (main) => rels([{ id: 'rId1', type: `${REL}officeDocument`, target: main },
  { id: 'rId2', type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', target: 'docProps/core.xml' }]);
const zip = (files) => storedZip(files.map(([name, data]) => ({ name, bytes: typeof data === 'string' ? enc.encode(data) : data })));

// ---------------------------------------------------------------------------------------------------
// Word

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const TEXT_W = (11906 - 2 * 1134) * 635; // A4 text width in EMU

const W_STYLES = `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/></w:rPr></w:style>
${[1, 2, 3, 4, 5, 6].map((l) => `<w:style w:type="paragraph" w:styleId="Heading${l}"><w:name w:val="heading ${l}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="${l <= 2 ? 360 : 240}" w:after="120"/><w:outlineLvl w:val="${l - 1}"/></w:pPr><w:rPr><w:b/>${l === 2 ? '<w:color w:val="59636E"/>' : ''}<w:sz w:val="${[36, 26, 28, 26, 24, 22][l - 1]}"/></w:rPr></w:style>`).join('')}
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567"/></w:pPr><w:rPr><w:i/><w:color w:val="59636E"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="EFF1F3"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="D0D7DE"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

const level = (l, fmt, text) => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (l + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;

function wordWriter(m) {
  const pics = pictures(m);
  const relList = [{ id: 'rId1', type: `${REL}styles`, target: 'styles.xml' }, { id: 'rId2', type: `${REL}numbering`, target: 'numbering.xml' }];
  const media = [];
  const exts = new Set();
  const mediaRel = new Map();
  const nums = []; // ordered lists: [numId, start]
  let drawing = 0;

  const relFor = (type, target, external) => { const id = `rId${relList.length + 1}`; relList.push({ id, type, target, external }); return id; };
  const pictureRun = (p) => {
    if (!mediaRel.has(p.name)) {
      const file = `image${media.length + 1}.${p.ext}`;
      media.push([`word/media/${file}`, p.bytes]);
      exts.add(p.ext);
      mediaRel.set(p.name, relFor(`${REL}image`, `media/${file}`));
    }
    const { w, h } = fit(p, TEXT_W, 8 * 914400);
    const id = ++drawing;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:docPr id="${id}" name="Picture ${id}" descr="${x(p.name)}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${x(p.name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${mediaRel.get(p.name)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };
  const run = (s, extra = {}) => {
    if (s.br) return '<w:r><w:br/></w:r>';
    if (s.img) {
      const p = pictureOf(pics, s.img.src);
      return p ? pictureRun(p) : run({ text: `[${s.img.alt}]` });
    }
    const st = { ...s, ...extra };
    const rPr = [st.link ? '<w:rStyle w:val="Hyperlink"/>' : st.code ? '<w:rStyle w:val="CodeChar"/>' : '', st.b ? '<w:b/>' : '', st.i ? '<w:i/>' : '', st.s ? '<w:strike/>' : ''].join('');
    const r = `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${x(st.text)}</w:t></w:r>`;
    return st.link && /^(https?:|mailto:)/.test(st.link) ? `<w:hyperlink r:id="${relFor(`${REL}hyperlink`, st.link, true)}">${r}</w:hyperlink>` : r;
  };
  const runs = (spans, extra) => spans.map((s) => run(s, extra)).join('');
  const para = (inner, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`;
  const style = (s) => `<w:pStyle w:val="${s}"/>`;

  function blocks(list, ctx = { quote: false, depth: 0 }) {
    return list.map((b) => {
      const q = ctx.quote ? style('Quote') : '';
      switch (b.type) {
        case 'heading': return para(runs(b.spans), style(`Heading${Math.min(6, b.level + 2)}`));
        case 'para': return para(runs(b.spans), q);
        case 'code': return b.text.split('\n').map((l) => para(`<w:r><w:t xml:space="preserve">${x(l)}</w:t></w:r>`, style('Code'))).join('') + para('');
        case 'hr': return para('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D0D7DE"/></w:pBdr>');
        case 'quote': return blocks(b.blocks, { ...ctx, quote: true });
        case 'list': {
          let numId = 1;
          if (b.ordered) { numId = nums.length + 2; nums.push([numId, b.start]); }
          const lvl = Math.min(2, ctx.depth);
          return b.items.map((it) => {
            const box = it.task === null ? '' : run({ text: it.task ? '☑ ' : '☐ ' });
            return para(box + runs(it.spans), `${q}<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${numId}"/></w:numPr>`) + blocks(it.blocks, { ...ctx, depth: ctx.depth + 1 });
          }).join('');
        }
        case 'table': {
          const cols = Math.max(b.head.length, ...b.rows.map((r) => r.length));
          const cw = Math.floor((11906 - 2 * 1134) / Math.max(1, cols));
          const jc = (k) => (b.align[k] === 'right' ? '<w:jc w:val="right"/>' : b.align[k] === 'center' ? '<w:jc w:val="center"/>' : '');
          const row = (cells, head) => `<w:tr>${head ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({ length: cols }, (_v, k) => `<w:tc><w:tcPr><w:tcW w:w="${cw}" w:type="dxa"/></w:tcPr>${para(runs(cells[k] || [], head ? { b: true } : {}), `<w:spacing w:after="0"/>${jc(k)}`)}</w:tc>`).join('')}</w:tr>`;
          return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${cw}"/>`.repeat(cols)}</w:tblGrid>${row(b.head, true)}${b.rows.map((r) => row(r)).join('')}</w:tbl>${para('')}`;
        }
        default: return '';
      }
    }).join('');
  }

  const meta = [m.url && `Source: ${m.url}`, m.model && `Model: ${m.model}`, `Exported: ${stamp(m.exported || new Date())}`].filter(Boolean);
  const body = [
    para(run({ text: m.title || `${m.provider.name} conversation` }), style('Title')),
    ...meta.map((l) => para(`<w:r><w:rPr><w:color w:val="59636E"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${x(l)}</w:t></w:r>`)),
    ...m.turns.map((t) => para(run({ text: speaker(m, t.role) }), style('Heading2')) + blocks(parse(markdownOf(t.text)))),
  ].join('');
  const document = `${XML}<w:document ${W_NS}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const numbering = `${XML}<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${level(0, 'bullet', '•')}${level(1, 'bullet', '◦')}${level(2, 'bullet', '▪')}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%2.')}${level(2, 'lowerRoman', '%3.')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${
    nums.map(([id, start]) => `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`;
  return zip([
    ['[Content_Types].xml', contentTypes([['/word/document.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'],
      ['/word/styles.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'],
      ['/word/numbering.xml', 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml']], exts)],
    ['_rels/.rels', pkgRels('word/document.xml')],
    ['docProps/core.xml', core(m)],
    ['word/document.xml', document],
    ['word/styles.xml', W_STYLES],
    ['word/numbering.xml', numbering],
    ['word/_rels/document.xml.rels', rels(relList)],
    ...media,
  ]);
}

/** The chat as a Word document. */
export const toDocx = (m) => wordWriter(m);

// ---------------------------------------------------------------------------------------------------
// PowerPoint

const P_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const SW = 12192000;
const SH = 6858000;
const MARGIN = 457200;
const LINES_PER_SLIDE = 14;
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="AI Shell"><a:themeElements><a:clrScheme name="AI Shell"><a:dk1><a:srgbClr val="1F2328"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="59636E"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="E8833A"/></a:accent1><a:accent2><a:srgbClr val="2E7D32"/></a:accent2><a:accent3><a:srgbClr val="0563C1"/></a:accent3><a:accent4><a:srgbClr val="8250DF"/></a:accent4><a:accent5><a:srgbClr val="C62828"/></a:accent5><a:accent6><a:srgbClr val="59636E"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="8250DF"/></a:folHlink></a:clrScheme><a:fontScheme name="AI Shell"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="AI Shell"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[6350, 12700, 19050].map((w) => `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const MASTER = `${XML}<p:sldMaster ${P_NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
const LAYOUT = `${XML}<p:sldLayout ${P_NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

function pptWriter(m) {
  const pics = pictures(m);
  const slides = []; // { shapes: [xml], rels: [] }
  const media = [];
  const exts = new Set();
  const mediaFile = new Map();
  let slide = null;
  let used = 0;

  const newSlide = (title) => {
    slide = { shapes: [], rels: [{ id: 'rId1', type: `${REL}slideLayout`, target: '../slideLayouts/slideLayout1.xml' }], paras: [], title };
    slides.push(slide);
    used = 0;
  };
  const rel = (type, target, external) => { const id = `rId${slide.rels.length + 1}`; slide.rels.push({ id, type, target, external }); return id; };
  const textBox = (id, name, y, h, parasXml, size) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${MARGIN}" y="${y}"/><a:ext cx="${SW - 2 * MARGIN}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0"><a:normAutofit/></a:bodyPr><a:lstStyle/>${parasXml || `<a:p><a:endParaRPr lang="en-US" sz="${size}"/></a:p>`}</p:txBody></p:sp>`;
  const rPr = (s, size, mono) => {
    const link = s.link && /^(https?:|mailto:)/.test(s.link) ? `<a:hlinkClick r:id="${rel(`${REL}hyperlink`, s.link, true)}"/>` : '';
    // every run names its font: LibreOffice otherwise carries a previous run's font forward
    const font = `<a:latin typeface="${mono || s.code ? 'Consolas' : 'Calibri'}"/>`;
    return `<a:rPr lang="en-US" sz="${size}"${s.b ? ' b="1"' : ''}${s.i ? ' i="1"' : ''}${s.s ? ' strike="sngStrike"' : ''} dirty="0">${font}${link}</a:rPr>`;
  };
  const runsXml = (spans, size, mono) => spans.map((s) => (s.br ? '<a:br/>' : `<a:r>${rPr(s, size, mono)}<a:t>${x(s.img ? `[${s.img.alt}]` : s.text)}</a:t></a:r>`)).join('');
  const flush = () => { if (slide && slide.paras.length) { slide.shapes.push(textBox(3, 'Body', 1143000, SH - 1143000 - MARGIN, slide.paras.join(''), 1600)); slide.paras = []; } };
  const lines = (spans, perLine) => Math.max(1, Math.ceil(spansText(spans).length / perLine) + spans.filter((s) => s.br).length);
  const addPara = (title, xml, n) => {
    if (!slide || slide.title !== title || used + n > LINES_PER_SLIDE) { flush(); newSlide(title); }
    slide.paras.push(xml);
    used += n;
  };
  const addPicture = (title, p) => {
    flush();
    newSlide(title);
    if (!mediaFile.has(p.name)) {
      const file = `image${media.length + 1}.${p.ext}`;
      media.push([`ppt/media/${file}`, p.bytes]);
      exts.add(p.ext);
      mediaFile.set(p.name, file);
    }
    const id = rel(`${REL}image`, `../media/${mediaFile.get(p.name)}`);
    const { w, h } = fit({ ...p, width: Math.max(p.width || 0, p.size.w) }, SW - 2 * MARGIN, SH - 1143000 - MARGIN);
    slide.shapes.push(`<p:pic><p:nvPicPr><p:cNvPr id="4" name="${x(p.name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${Math.round((SW - w) / 2)}" y="${1143000}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`);
    slide = { ...slide }; // pictures stand alone: the next text starts a new slide
    slides[slides.length - 1] = slide;
    used = LINES_PER_SLIDE;
  };

  function walk(title, list, depth = 0, quote = false) {
    for (const b of list) {
      const mark = (s) => s.img && pictureOf(pics, s.img.src);
      if ((b.type === 'para' || b.type === 'heading') && b.spans.some(mark)) {
        const text = b.spans.filter((s) => !mark(s));
        if (spansText(text).trim()) walk(title, [{ ...b, spans: text }], depth, quote);
        for (const s of b.spans.filter(mark)) addPicture(title, mark(s));
        continue;
      }
      switch (b.type) {
        case 'heading': addPara(title, `<a:p>${runsXml(b.spans.map((s) => ({ ...s, b: true })), 2000)}</a:p>`, 1); break;
        case 'para': addPara(title, `<a:p><a:pPr${quote ? ' marL="342900"' : ''}><a:spcBef><a:spcPts val="600"/></a:spcBef></a:pPr>${runsXml(b.spans.map((s) => (quote ? { ...s, i: true } : s)), 1600)}</a:p>`, lines(b.spans, 95)); break;
        case 'code': for (const l of b.text.split('\n')) addPara(title, `<a:p><a:pPr marL="228600"/><a:r><a:rPr lang="en-US" sz="1200" dirty="0"><a:latin typeface="Consolas"/></a:rPr><a:t>${x(l)}</a:t></a:r></a:p>`, 1); break;
        case 'hr': break;
        case 'quote': walk(title, b.blocks, depth, true); break;
        case 'list': b.items.forEach((it, k) => {
          const bullet = b.ordered ? `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="${b.start + k}"/>` : '<a:buFont typeface="Arial"/><a:buChar char="•"/>';
          const box = it.task === null ? [] : [{ text: it.task ? '☑ ' : '☐ ' }];
          addPara(title, `<a:p><a:pPr marL="${342900 * (depth + 1)}" indent="-285750">${bullet}</a:pPr>${runsXml([...box, ...it.spans], 1600)}</a:p>`, lines(it.spans, 90));
          walk(title, it.blocks, depth + 1, quote);
        }); break;
        case 'table': // tables reach PowerPoint as images (the exporter draws them); a leftover one becomes text rows
          addPara(title, `<a:p>${runsXml(b.head.flatMap((c, k) => [...(k ? [{ text: ' | ' }] : []), ...c.map((s) => ({ ...s, b: true }))]), 1400)}</a:p>`, 1);
          for (const r of b.rows) addPara(title, `<a:p>${runsXml(r.flatMap((c, k) => [...(k ? [{ text: ' | ' }] : []), ...c]), 1400)}</a:p>`, 1);
          break;
        default:
      }
    }
  }

  // title slide
  newSlide(null);
  const meta = [m.url && `Source: ${m.url}`, m.model && `Model: ${m.model}`, `Exported: ${stamp(m.exported || new Date())}`].filter(Boolean);
  slide.shapes.push(textBox(2, 'Title', 2286000, 1143000, `<a:p><a:pPr algn="ctr"/>${runsXml([{ text: m.title || `${m.provider.name} conversation`, b: true }], 4000)}</a:p>`, 4000));
  slide.shapes.push(textBox(3, 'Subtitle', 3543300, 1143000, meta.map((l) => `<a:p><a:pPr algn="ctr"/>${runsXml([{ text: l }], 1400)}</a:p>`).join(''), 1400));
  used = LINES_PER_SLIDE;
  for (const t of m.turns) walk(speaker(m, t.role), parse(markdownOf(t.text)));
  flush();

  const files = [];
  slides.forEach((s, k) => {
    const title = s.title ? textBox(2, 'Title', MARGIN, 571500, `<a:p>${runsXml([{ text: s.title, b: true }], 2400)}</a:p>`, 2400) : '';
    files.push([`ppt/slides/slide${k + 1}.xml`, `${XML}<p:sld ${P_NS}><p:cSld><p:spTree>${GROUP}${title}${s.shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`]);
    files.push([`ppt/slides/_rels/slide${k + 1}.xml.rels`, rels(s.rels)]);
  });
  const presentation = `${XML}<p:presentation ${P_NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_s, k) => `<p:sldId id="${256 + k}" r:id="rId${k + 3}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${SW}" cy="${SH}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  const presRels = rels([{ id: 'rId1', type: `${REL}slideMaster`, target: 'slideMasters/slideMaster1.xml' }, { id: 'rId2', type: `${REL}theme`, target: 'theme/theme1.xml' },
    ...slides.map((_s, k) => ({ id: `rId${k + 3}`, type: `${REL}slide`, target: `slides/slide${k + 1}.xml` }))]);
  return zip([
    ['[Content_Types].xml', contentTypes([['/ppt/presentation.xml', 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'],
      ['/ppt/slideMasters/slideMaster1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml'],
      ['/ppt/slideLayouts/slideLayout1.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml'],
      ['/ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'],
      ...slides.map((_s, k) => [`/ppt/slides/slide${k + 1}.xml`, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml'])], exts)],
    ['_rels/.rels', pkgRels('ppt/presentation.xml')],
    ['docProps/core.xml', core(m)],
    ['ppt/presentation.xml', presentation],
    ['ppt/_rels/presentation.xml.rels', presRels],
    ['ppt/slideMasters/slideMaster1.xml', MASTER],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', rels([{ id: 'rId1', type: `${REL}slideLayout`, target: '../slideLayouts/slideLayout1.xml' }, { id: 'rId2', type: `${REL}theme`, target: '../theme/theme1.xml' }])],
    ['ppt/slideLayouts/slideLayout1.xml', LAYOUT],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels([{ id: 'rId1', type: `${REL}slideMaster`, target: '../slideMasters/slideMaster1.xml' }])],
    ['ppt/theme/theme1.xml', THEME],
    ...files,
    ...media,
  ]);
}

/** The chat as a PowerPoint presentation. */
export const toPptx = (m) => pptWriter(m);

// ---------------------------------------------------------------------------------------------------
// Excel

const X_STYLES = `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

const colName = (k) => { let s = ''; for (let n = k + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const NUMBER = /^-?\d{1,15}(\.\d+)?$/;

function sheet(rows, widths) {
  const cell = (v, r, k, s) => {
    const ref = `${colName(k)}${r + 1}`;
    const str = String(v ?? '');
    if (NUMBER.test(str.trim()) && s !== 1) return `<c r="${ref}"><v>${str.trim()}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${s ? ` s="${s}"` : ''}><is><t xml:space="preserve">${x(str.slice(0, 32767))}</t></is></c>`;
  };
  return `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${
    widths.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${
    rows.map((row, r) => `<row r="${r + 1}">${row.map((v, k) => cell(v, r, k, r === 0 ? 1 : (widths[k] > 40 ? 2 : 0))).join('')}</row>`).join('')}</sheetData></worksheet>`;
}

/** The chat as an Excel workbook: the conversation and each of its tables. */
export function toXlsx(m) {
  const conv = [['Turn', 'Speaker', 'Text', 'Files']];
  const tables = [];
  const find = (list) => { for (const b of list) { if (b.type === 'table') tables.push(b); if (b.blocks) find(b.blocks); if (b.items) b.items.forEach((it) => find(it.blocks)); } };
  m.turns.forEach((t, k) => {
    const files = [...t.text.matchAll(/\[(?:image|visual|attached file|generated file): ([^\]\n]+)\]/g)].map((f) => f[1]);
    conv.push([String(k + 1), speaker(m, t.role), t.text, files.join(', ')]);
    find(parse(t.text));
  });
  const sheets = [['Conversation', sheet(conv, [6, 12, 100, 30])]];
  tables.forEach((t, k) => {
    const rows = [t.head.map(spansText), ...t.rows.map((r) => r.map(spansText))];
    const widths = rows[0].map((_c, c) => Math.min(60, Math.max(8, ...rows.map((r) => (r[c] || '').length + 2))));
    sheets.push([`Table ${k + 1}`, sheet(rows, widths)]);
  });
  const workbook = `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_R}"><sheets>${
    sheets.map(([name], k) => `<sheet name="${x(name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`;
  const wbRels = rels([...sheets.map((_s, k) => ({ id: `rId${k + 1}`, type: `${REL}worksheet`, target: `worksheets/sheet${k + 1}.xml` })),
    { id: `rId${sheets.length + 1}`, type: `${REL}styles`, target: 'styles.xml' }]);
  return zip([
    ['[Content_Types].xml', contentTypes([['/xl/workbook.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'],
      ['/xl/styles.xml', 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'],
      ...sheets.map((_s, k) => [`/xl/worksheets/sheet${k + 1}.xml`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml'])], new Set())],
    ['_rels/.rels', pkgRels('xl/workbook.xml')],
    ['docProps/core.xml', core(m)],
    ['xl/workbook.xml', workbook],
    ['xl/_rels/workbook.xml.rels', wbRels],
    ['xl/styles.xml', X_STYLES],
    ...sheets.map(([, xml], k) => [`xl/worksheets/sheet${k + 1}.xml`, xml]),
  ]);
}
