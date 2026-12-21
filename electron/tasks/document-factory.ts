import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { zipSync, strToU8 } from 'fflate';
import PDFDocument from 'pdfkit';
import PptxGenJS from 'pptxgenjs';

type Cell = string | number | boolean | null;
export type DocumentInput = { format: 'docx' | 'xlsx' | 'pptx' | 'pdf'; path?: string; title: string; content?: string; rows?: Cell[][]; formulas?: Array<{ cell: string; formula: string }>; slides?: Array<{ title: string; body: string }> };

export async function createDocument(input: DocumentInput): Promise<Buffer> {
  if (input.format === 'docx') {
    const children = [new Paragraph({ text: input.title, heading: HeadingLevel.TITLE }), ...(input.content ?? '').split(/\n\s*\n/).filter(Boolean).map((text) => new Paragraph({ children: [new TextRun(text)] }))];
    return Packer.toBuffer(new Document({ sections: [{ children }] }));
  }
  if (input.format === 'pdf') return createPdf(input.title, input.content ?? '');
  if (input.format === 'xlsx') return createWorkbook(input);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'YLW';
  pptx.subject = input.title;
  const slides = input.slides?.length ? input.slides : [{ title: input.title, body: input.content ?? '' }];
  for (const item of slides) {
    const slide = pptx.addSlide();
    slide.addText(item.title, { x: .7, y: .5, w: 11.8, h: .8, fontFace: 'Aptos Display', fontSize: 30, bold: true, color: '17365D', breakLine: false });
    slide.addText(item.body, { x: .8, y: 1.65, w: 11.3, h: 4.8, fontFace: 'Aptos', fontSize: 19, color: '26364A', breakLine: false, valign: 'top', margin: .08, paraSpaceAfter: 12, fit: 'shrink' });
  }
  return Buffer.from(await pptx.write({ outputType: 'nodebuffer', compression: true }) as Uint8Array);
}

function createWorkbook(input: DocumentInput): Buffer {
  const rows = input.rows?.length ? input.rows : [[input.title]];
  const formulas = new Map((input.formulas ?? []).map((item) => [item.cell.toUpperCase(), item.formula.replace(/^=/, '')]));
  const xmlRows = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((value, columnIndex) => {
    const ref = `${columnName(columnIndex + 1)}${rowIndex + 1}`;
    const formula = formulas.get(ref);
    if (formula) return `<c r="${ref}"><f>${xml(formula)}</f><v></v></c>`;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"${rowIndex === 0 ? ' s="1"' : ''}><v>${value}</v></c>`;
    if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
    const text = String(value ?? '');
    return `<c r="${ref}" t="inlineStr"${rowIndex === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(text)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><calcPr calcMode="auto" fullCalcOnLoad="1"/><sheets><sheet name="${xml(input.title.slice(0, 31) || 'Sheet1')}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    'xl/styles.xml': strToU8('<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Aptos"/></font><font><b/><sz val="11"/><name val="Aptos"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/></cellXfs></styleSheet>'),
    'xl/worksheets/sheet1.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xmlRows}</sheetData></worksheet>`),
  };
  return Buffer.from(zipSync(files, { level: 6 }));
}

function createPdf(title: string, content: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ margin: 64, compress: false, info: { Title: title, Creator: 'YLW' } });
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('error', reject);
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.font('Helvetica-Bold').fontSize(22).fillColor('#17365D').text(title, { align: 'left' });
    pdf.moveDown().font('Helvetica').fontSize(11).fillColor('#222222').text(content, { lineGap: 4, paragraphGap: 8 });
    pdf.end();
  });
}

function xml(value: string): string { return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
function columnName(value: number): string { let output = ''; while (value > 0) { value -= 1; output = String.fromCharCode(65 + value % 26) + output; value = Math.floor(value / 26); } return output; }
