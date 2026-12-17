#!/usr/bin/env python3
"""Build audit-docs/Returns_Fraud_Agent_Project_Guide.docx from PROJECT_GUIDE.md.

Standard library only (a .docx is a zip of XML). Mermaid blocks are rendered with
diagram.py to SVG, then to PNG with headless Google Chrome, and embedded as images.
Run from anywhere:  python3 audit-docs/tools/build_docx.py
"""
import os
import re
import struct
import subprocess
import sys
import tempfile
import zipfile
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)  # audit-docs
sys.path.insert(0, HERE)
import diagram  # noqa: E402

CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
# Usage: build_docx.py [input.md] [output.docx] [document title]
MD = os.path.join(ROOT, sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, 'PROJECT_GUIDE.md')
OUT = os.path.join(ROOT, sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, 'Returns_Fraud_Agent_Project_Guide.docx')
DOC_TITLE = sys.argv[3] if len(sys.argv) > 3 else 'Returns Fraud Agent: project guide and audit test plan'
SEVERITY_FILL = {'Critical': ('B91C1C', 'FFFFFF'), 'High': ('EA580C', 'FFFFFF'), 'Medium': ('FACC15', '1F2937'),
                 'Low': ('BFDBFE', '1F2937'), 'Info': ('E5E7EB', '1F2937')}
MIRO = os.path.join(ROOT, 'miro-ready')
os.makedirs(MIRO, exist_ok=True)

TITLES = {
    '01-architecture': 'Figure 1. System architecture',
    '02a-scoring-request-checks': 'Figure 2. Scoring one return, part 1: request checks',
    '02b-scoring-and-outcome': 'Figure 3. Scoring one return, part 2: scoring and outcome',
    '03-authentication': 'Figure 4. Signing in: accounts, MFA, QR, Google',
    '04-rms-webhook': 'Figure 5. Return arrives from a returns platform (webhook)',
    '05-event-ingestion': 'Figure 6. Events from POS, gift card and money order systems',
    '06-analyst-review': 'Figure 7. Analyst reviews a flagged return',
    '07-merchant-tenants': 'Figure 8. Merchant onboarding and API keys',
    '08-alerts': 'Figure 9. Alerts',
    '09-policy-rules': 'Figure 10. Changing the rules (policy)',
    '10-ghost-returns-and-images': 'Figure 11. Ghost returns and evidence images',
    '11-audit-workflow': 'Figure 12. How the audit runs',
}

PAGE_W_IN = 7.0     # text width in inches (Letter, 0.75in margins)
MAX_H_IN = 8.7      # max picture height in inches


# ---------------------------------------------------------------- diagrams
def render_png(name, mmd_text):
    direction, nodes, edges = diagram.parse(mmd_text)
    svg, w, h = diagram.render(direction, nodes, edges, TITLES[name].split('. ', 1)[1])
    svg_path = os.path.join(MIRO, name + '.svg')
    png_path = os.path.join(MIRO, name + '.png')
    open(svg_path, 'w', encoding='utf-8').write(svg)
    with tempfile.TemporaryDirectory() as td:
        page = os.path.join(td, 'p.html')
        open(page, 'w', encoding='utf-8').write(
            "<html><body style='margin:0;background:#fff'>" + svg + '</body></html>')
        subprocess.run([
            CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars',
            '--force-device-scale-factor=2', f'--window-size={int(w)},{int(h)}',
            f'--screenshot={png_path}', 'file://' + page,
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    with open(png_path, 'rb') as f:
        head = f.read(24)
    pw, ph = struct.unpack('>II', head[16:24])
    return png_path, pw, ph


# ---------------------------------------------------------------- xml helpers
def run(text, bold=False, italic=False, code=False, color=None, size=None):
    props = ''
    if code:
        props += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:shd w:val="clear" w:color="auto" w:fill="EEF1F6"/>'
    if bold:
        props += '<w:b/>'
    if italic:
        props += '<w:i/>'
    if color:
        props += f'<w:color w:val="{color}"/>'
    if size:
        props += f'<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>'
    rpr = f'<w:rPr>{props}</w:rPr>' if props else ''
    return f'<w:r>{rpr}<w:t xml:space="preserve">{escape(text)}</w:t></w:r>'


INLINE = re.compile(r'(\*\*.+?\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))')


def inline_runs(text, **base):
    out = []
    for part in INLINE.split(text):
        if not part:
            continue
        if part.startswith('**') and part.endswith('**'):
            out.append(run(part[2:-2], **{**base, 'bold': True}))
        elif part.startswith('`') and part.endswith('`'):
            out.append(run(part[1:-1], **{**base, 'code': True}))
        elif part.startswith('['):
            m = re.match(r'\[([^\]]+)\]\(([^)]+)\)', part)
            out.append(run(m.group(1) if m else part, **base))
        else:
            out.append(run(part, **base))
    return ''.join(out)


def para(content_xml, style=None, extra_ppr=''):
    ppr = ''
    if style:
        ppr += f'<w:pStyle w:val="{style}"/>'
    ppr += extra_ppr
    return f'<w:p><w:pPr>{ppr}</w:pPr>{content_xml}</w:p>'


class Doc:
    def __init__(self):
        self.body = []
        self.media = []       # (zip name, path)
        self.num_instances = []  # numIds for ordered lists
        self.next_num = 3     # 1 = bullets, 2 = reserved; ordered lists start at 3
        self.img_id = 0

    def heading(self, level, text):
        style = {1: 'Title', 2: 'Heading1', 3: 'Heading2'}.get(level, 'Heading3')
        self.body.append(para(inline_runs(text), style))

    def paragraph(self, text):
        self.body.append(para(inline_runs(text)))

    def bullet(self, text, level):
        ppr = f'<w:numPr><w:ilvl w:val="{min(level, 2)}"/><w:numId w:val="1"/></w:numPr>'
        self.body.append(para(inline_runs(text), 'ListParagraph', ppr))

    def numbered(self, text, num_id):
        ppr = f'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="{num_id}"/></w:numPr>'
        self.body.append(para(inline_runs(text), 'ListParagraph', ppr))

    def new_numbering(self):
        nid = self.next_num
        self.next_num += 1
        self.num_instances.append(nid)
        return nid

    def code(self, lines):
        for i, ln in enumerate(lines):
            self.body.append(para(run(ln if ln else ' ', code=False), 'CodeBlock'))

    def rule(self):
        self.body.append(para('', None,
                              '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C7D2FE"/></w:pBdr>'
                              '<w:spacing w:before="60" w:after="120"/>'))

    def table(self, rows):
        header, body = rows[0], rows[1:]
        ncol = len(header)
        total = 10080
        weights = []
        for c in range(ncol):
            m = max(len(re.sub(r'[`*]', '', r[c])) if c < len(r) else 0 for r in rows)
            weights.append(min(max(m, 8), 46) + 6)
        s = sum(weights)
        widths = [int(total * w / s) for w in weights]
        grid = ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths)
        borders = ''.join(
            f'<w:{b} w:val="single" w:sz="4" w:space="0" w:color="C9D1E3"/>'
            for b in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'))
        xml = [f'<w:tbl><w:tblPr><w:tblW w:w="{total}" w:type="dxa"/><w:tblBorders>{borders}</w:tblBorders>'
               f'<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="50" w:type="dxa"/><w:left w:w="90" w:type="dxa"/>'
               f'<w:bottom w:w="50" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>'
               f'<w:tblGrid>{grid}</w:tblGrid>']

        def cell(text, w, fill, bold=False, color=None):
            runs = inline_runs(text, bold=bold, color=color, size=19)
            return (f'<w:tc><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="{fill}"/>'
                    f'</w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>{runs}</w:p></w:tc>')

        xml.append('<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>' + ''.join(
            cell(header[c], widths[c], '1F3A8A', True, 'FFFFFF') for c in range(ncol)) + '</w:tr>')
        for i, r in enumerate(body):
            fill = 'F3F6FF' if i % 2 == 0 else 'FFFFFF'
            def body_cell(c):
                text = r[c] if c < len(r) else ''
                key = re.sub(r'[*`]', '', text).strip()
                if key in SEVERITY_FILL:
                    sev_fill, sev_color = SEVERITY_FILL[key]
                    return cell(key, widths[c], sev_fill, True, sev_color)
                return cell(text, widths[c], fill)
            cells = ''.join(body_cell(c) for c in range(ncol))
            xml.append(f'<w:tr><w:trPr><w:cantSplit/></w:trPr>{cells}</w:tr>')
        xml.append('</w:tbl>')
        self.body.append(''.join(xml))
        self.body.append(para('', None, '<w:spacing w:before="0" w:after="80"/>'))

    def image(self, png_path, pw, ph, caption):
        self.img_id += 1
        rid = f'rIdImg{self.img_id}'
        zname = f'media/image{self.img_id}.png'
        self.media.append((zname, png_path, rid))
        css_w, css_h = pw / 2, ph / 2
        wi, hi = css_w / 96, css_h / 96
        scale = min(1.0, PAGE_W_IN / wi, MAX_H_IN / hi)
        cx, cy = int(wi * scale * 914400), int(hi * scale * 914400)
        n = self.img_id
        drawing = (
            f'<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
            f'<wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{n}" name="Flow {n}" descr="{escape(caption)}"/>'
            f'<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>'
            f'<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
            f'<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            f'<pic:nvPicPr><pic:cNvPr id="{n}" name="flow{n}.png"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
            f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
            f'<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
            f'</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>')
        self.body.append(para(drawing, None,
                              '<w:keepNext/><w:jc w:val="center"/><w:spacing w:before="120" w:after="40"/>'))
        self.body.append(para(run(caption, italic=True, color='5B6270', size=18), None,
                              '<w:jc w:val="center"/><w:spacing w:before="0" w:after="200"/>'))


# ---------------------------------------------------------------- markdown -> doc
def convert():
    lines = open(MD, encoding='utf-8').read().split('\n')
    doc = Doc()
    i = 0
    cur_num = None
    while i < len(lines):
        ln = lines[i]
        if ln.startswith('```'):
            lang = ln[3:].strip()
            j = i + 1
            block = []
            while j < len(lines) and not lines[j].startswith('```'):
                block.append(lines[j])
                j += 1
            i = j + 1
            cur_num = None
            if lang == 'mermaid':
                name = block[0].replace('%% flow:', '').strip()
                png, pw, ph = render_png(name, '\n'.join(block[1:]))
                doc.image(png, pw, ph, TITLES[name])
            else:
                doc.code(block)
            continue
        if ln.startswith('|'):
            rows = []
            while i < len(lines) and lines[i].startswith('|'):
                cells = [c.strip() for c in lines[i].strip().strip('|').split('|')]
                if not all(re.fullmatch(r':?-{2,}:?', c) for c in cells):
                    rows.append(cells)
                i += 1
            doc.table(rows)
            cur_num = None
            continue
        mi = re.match(r'^!\[(.*)\]\((.*)\)\s*$', ln)
        if mi:
            img_path = mi.group(2) if os.path.isabs(mi.group(2)) else os.path.join(ROOT, mi.group(2))
            with open(img_path, 'rb') as fh:
                head = fh.read(24)
            pw, ph = struct.unpack('>II', head[16:24])
            doc.image(img_path, pw, ph, mi.group(1))
            i += 1
            cur_num = None
            continue
        m = re.match(r'^(#{1,4}) (.*)', ln)
        if m:
            doc.heading(len(m.group(1)), m.group(2))
            cur_num = None
            i += 1
            continue
        if ln.strip() == '---':
            doc.rule()
            i += 1
            continue
        m = re.match(r'^(\s*)- (.*)', ln)
        if m:
            doc.bullet(re.sub(r'^\[ \] ', '\u2610  ', m.group(2)), len(m.group(1)) // 2)
            cur_num = None
            i += 1
            continue
        m = re.match(r'^(\d+)\. (.*)', ln)
        if m:
            if cur_num is None:
                cur_num = doc.new_numbering()
            doc.numbered(m.group(2), cur_num)
            i += 1
            continue
        if ln.strip() == '':
            i += 1
            continue
        doc.paragraph(ln.strip())
        cur_num = None
        i += 1
    return doc


# ---------------------------------------------------------------- package parts
W_NS = ('xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"')

STYLES = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="110" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:pBdr><w:bottom w:val="single" w:sz="18" w:space="6" w:color="2563EB"/></w:pBdr><w:spacing w:before="0" w:after="200"/></w:pPr>
<w:rPr><w:b/><w:color w:val="1F3A8A"/><w:sz w:val="48"/><w:szCs w:val="48"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="3" w:color="93C5FD"/></w:pBdr><w:spacing w:before="360" w:after="140"/><w:outlineLvl w:val="0"/></w:pPr>
<w:rPr><w:b/><w:color w:val="1D4ED8"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="260" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
<w:rPr><w:b/><w:color w:val="7C3AED"/><w:sz w:val="27"/><w:szCs w:val="27"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr>
<w:rPr><w:b/><w:color w:val="0F766E"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>
<w:pPr><w:spacing w:after="50"/><w:contextualSpacing/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/>
<w:pPr><w:shd w:val="clear" w:color="auto" w:fill="EEF2F7"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="6" w:color="2563EB"/></w:pBdr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="160" w:right="120"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:cs="Menlo"/><w:color w:val="0F172A"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>
</w:styles>'''


def numbering_xml(num_ids):
    def lvl(i, fmt, text, left, hang, font=None):
        rpr = f'<w:rPr><w:rFonts w:ascii="{font}" w:hAnsi="{font}" w:hint="default"/></w:rPr>' if font else ''
        return (f'<w:lvl w:ilvl="{i}"><w:start w:val="1"/><w:numFmt w:val="{fmt}"/><w:lvlText w:val="{text}"/>'
                f'<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="{left}" w:hanging="{hang}"/></w:pPr>{rpr}</w:lvl>')
    bullets = (lvl(0, 'bullet', '•', 500, 260) + lvl(1, 'bullet', '◦', 900, 260) +
               lvl(2, 'bullet', '▪', 1300, 260))
    ordered = lvl(0, 'decimal', '%1.', 500, 320)
    nums = '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
    for nid in num_ids:
        nums += (f'<w:num w:numId="{nid}"><w:abstractNumId w:val="1"/>'
                 f'<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>')
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f'<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>{bullets}</w:abstractNum>'
            f'<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>{ordered}</w:abstractNum>'
            f'{nums}</w:numbering>')


def build():
    doc = convert()
    sect = ('<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>'
            '<w:pgMar w:top="1000" w:right="1080" w:bottom="1000" w:left="1080" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr>')
    document = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W_NS}><w:body>'
                + ''.join(doc.body) + sect + '</w:body></w:document>')
    content_types = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                     '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                     '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                     '<Default Extension="xml" ContentType="application/xml"/>'
                     '<Default Extension="png" ContentType="image/png"/>'
                     '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                     '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
                     '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
                     '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
                     '</Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
            '</Relationships>')
    doc_rels = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                '<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>']
    for zname, _, rid in doc.media:
        doc_rels.append(f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="{zname}"/>')
    doc_rels.append('</Relationships>')
    core = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
            f'<dc:title>{escape(DOC_TITLE)}</dc:title></cp:coreProperties>')

    with zipfile.ZipFile(OUT, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', content_types)
        z.writestr('_rels/.rels', rels)
        z.writestr('docProps/core.xml', core)
        z.writestr('word/document.xml', document)
        z.writestr('word/styles.xml', STYLES)
        z.writestr('word/numbering.xml', numbering_xml(doc.num_instances))
        z.writestr('word/_rels/document.xml.rels', ''.join(doc_rels))
        for zname, path, _ in doc.media:
            z.write(path, 'word/' + zname)
    print('wrote', OUT, 'with', len(doc.media), 'images')


if __name__ == '__main__':
    build()
