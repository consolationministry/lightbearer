// Real file generators for the prayer request export. Every format below is a
// genuine file of that type: CSV, TSV/TXT, JSON, HTML, XLSX (OOXML zip),
// DOCX (OOXML zip), ODS (OpenDocument zip) and PDF (JPEG page image in a PDF
// container, rendered from the browser so Yoruba and other unicode survives).
// Nothing is produced by renaming another format.

const encoder = new TextEncoder();

function escXml(value) {
  return String(value == null ? "" : value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]));
}

function escHtml(value) {
  return String(value == null ? "" : value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function crc32(bytes) {
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

// Minimal store-only zip writer (entry order preserved, so ODS can put its
// uncompressed mimetype first as the format requires).
function zipStore(files, type) {
  const local = [], central = [];
  let offset = 0;
  for (const [path, content] of files) {
    const name = encoder.encode(path);
    const data = typeof content === "string" ? encoder.encode(content) : content;
    const crc = crc32(data);
    const head = new Uint8Array(30 + name.length);
    const view = new DataView(head.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, name.length, true);
    head.set(name, 30);
    local.push(head, data);
    const dir = new Uint8Array(46 + name.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0x0800, true);
    dv.setUint16(10, 0, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, data.length, true);
    dv.setUint32(24, data.length, true);
    dv.setUint16(28, name.length, true);
    dv.setUint32(42, offset, true);
    dir.set(name, 46);
    central.push(dir);
    offset += head.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...local, ...central, end], { type: type || "application/zip" });
}

function quoteCsv(value) {
  return '"' + String(value == null ? "" : value).replaceAll('"', '""') + '"';
}

export function prayerCsv(table) {
  // BOM keeps Excel from mangling non-ASCII characters on Windows.
  return "\uFEFF" + [table.headers, ...table.rows].map(row => row.map(quoteCsv).join(",")).join("\r\n");
}

export function prayerText(table) {
  return [table.headers, ...table.rows]
    .map(row => row.map(value => String(value == null ? "" : value).replace(/[\t\r\n]+/g, " ")).join("\t"))
    .join("\r\n");
}

export function prayerJson(table, meta) {
  const info = meta || {};
  const headers = table.headers;
  const records = table.rows.map(row => {
    const item = {
      sn: Number(row[0]),
      userId: row[1],
      prayerRequest: row[2]
    };
    headers.forEach((header, index) => {
      if (index < 3) return;
      const key = header.toLowerCase();
      if (key.startsWith("name")) item.name = row[index];
      else if (key.startsWith("email")) item.email = row[index];
      else if (key.startsWith("phone")) item.phone = row[index];
      else if (key.startsWith("date")) item.dateSubmitted = row[index];
      else item[key] = row[index];
    });
    return item;
  });
  return JSON.stringify({
    title: info.title || "Prayer requests",
    generatedAt: info.generatedAt || new Date().toISOString(),
    total: table.rows.length,
    columns: headers,
    requests: records
  }, null, 2);
}

export function prayerHtml(table, meta) {
  const info = meta || {};
  const head = table.headers.map(header => "<th>" + escHtml(header) + "</th>").join("");
  const body = table.rows.map(row => "<tr>" + row.map((cell, index) =>
    index === 2
      ? '<td class="prayer-cell">' + escHtml(cell) + "</td>"
      : "<td>" + escHtml(cell) + "</td>"
  ).join("") + "</tr>").join("");
  const summary = table.rows.length + (table.rows.length === 1 ? " request" : " requests");
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>" + escHtml(info.title || "Prayer requests") + "</title>" +
    "<style>" +
    "body{margin:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#1f1325;background:#fff}" +
    "h1{margin:0 0 6px;font-size:22px;letter-spacing:-.02em}p.meta{margin:0 0 18px;color:#6b6375;font-size:13px}" +
    "table{width:100%;border-collapse:collapse;font-size:13px}th{text-align:left;text-transform:uppercase;letter-spacing:.06em;font-size:10px;color:#6b6375;border-bottom:2px solid #e3d9ea;padding:8px 10px}" +
    "td{border-bottom:1px solid #eee6f3;padding:9px 10px;vertical-align:top}td.prayer-cell{white-space:pre-wrap;min-width:280px}" +
    "footer{margin-top:18px;color:#8a7b92;font-size:11px}@media print{body{margin:0}thead{display:table-header-group}tr{break-inside:avoid}}" +
    "</style></head><body><h1>" + escHtml(info.title || "Prayer requests") + "</h1>" +
    '<p class="meta">' + escHtml(summary) + (info.generatedAt ? " &middot; generated " + escHtml(info.generatedAt) : "") + "</p>" +
    "<table><thead><tr>" + head + "</tr></thead><tbody>" + body + "</tbody></table>" +
    "<footer>Lightbearer church admin &middot; private prayer requests</footer></body></html>";
}

const colName = index => {
  let name = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
};

function xlsxCell(value, ref) {
  return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + escXml(value) + "</t></is></c>";
}

export function prayerXlsx(table) {
  const all = [table.headers, ...table.rows];
  const sheetRows = all.map((row, ri) => '<row r="' + (ri + 1) + '">' + row.map((value, ci) => xlsxCell(value, colName(ci) + (ri + 1))).join("") + "</row>").join("");
  const last = colName(Math.max(0, table.headers.length - 1));
  const widths = table.headers.map((header, index) => {
    const key = header.toLowerCase();
    if (index === 0) return 6;
    if (key === "user id") return 38;
    if (index === 2) return 70;
    if (key.startsWith("date")) return 20;
    return 26;
  });
  const cols = widths.map((width, index) => '<col min="' + (index + 1) + '" max="' + (index + 1) + '" width="' + width + '" customWidth="1"/>').join("");
  return zipStore([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Prayer Requests" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ["xl/styles.xml", '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>'],
    ["xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:' + last + all.length + '"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>' + cols + "</cols><sheetData>" + sheetRows + '</sheetData><autoFilter ref="A1:' + last + all.length + '"/></worksheet>']
  ], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}

function wordInline(value) {
  return escXml(value).replace(/\r?\n/g, "<w:br/>");
}

export function prayerDocx(table, meta) {
  const info = meta || {};
  const widths = table.headers.map((header, index) => {
    const key = header.toLowerCase();
    if (index === 0) return 700;
    if (key === "user id") return 3000;
    if (index === 2) return 5200;
    if (key.startsWith("date")) return 1700;
    return 2200;
  });
  const cell = (value, index) => '<w:tc><w:tcPr><w:tcW w:w="' + widths[index] + '" w:type="dxa"/><w:vAlign w:val="top"/></w:tcPr>' +
    '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:t xml:space="preserve">' + wordInline(value) + "</w:t></w:r></w:p></w:tc>";
  const row = (values, header) => '<w:tr>' + (header ? "<w:trPr><w:tblHeader/></w:trPr>" : "") + values.map(cell).join("") + "</w:tr>";
  const borders = '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="C9BBD6"/><w:left w:val="single" w:sz="4" w:color="C9BBD6"/><w:bottom w:val="single" w:sz="4" w:color="C9BBD6"/><w:right w:val="single" w:sz="4" w:color="C9BBD6"/><w:insideH w:val="single" w:sz="4" w:color="C9BBD6"/><w:insideV w:val="single" w:sz="4" w:color="C9BBD6"/></w:tblBorders>';
  const tableXml = "<w:tbl><w:tblPr><w:tblW w:w=\"0\" w:type=\"auto\"/><w:tblLayout w:type=\"fixed\"/>" + borders + "</w:tblPr><w:tblGrid>" +
    widths.map(width => '<w:gridCol w:w="' + width + '"/>').join("") + "</w:tblGrid>" +
    row(table.headers, true) + table.rows.map(values => row(values, false)).join("") + "</w:tbl>";
  const summary = table.rows.length + (table.rows.length === 1 ? " request" : " requests");
  return zipStore([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ["word/document.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      '<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="30"/></w:rPr><w:t xml:space="preserve">' + wordInline(info.title || "Prayer requests") + "</w:t></w:r></w:p>" +
      '<w:p><w:pPr><w:spacing w:after="200"/></w:pPr><w:r><w:rPr><w:color w:val="6B6375"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">' + wordInline(summary + (info.generatedAt ? " - generated " + info.generatedAt : "")) + "</w:t></w:r></w:p>" +
      tableXml +
      '<w:p><w:pPr><w:spacing w:before="240"/></w:pPr><w:r><w:rPr><w:color w:val="8A7B92"/><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">Lightbearer church admin - private prayer requests</w:t></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr></w:body></w:document>']
  ], "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
}

function odsCell(value) {
  return '<table:table-cell office:value-type="string"><text:p>' + escXml(value).replace(/\r?\n/g, "</text:p><text:p>") + "</text:p></table:table-cell>";
}

export function prayerOds(table, meta) {
  const info = meta || {};
  const rows = [table.headers, ...table.rows].map(row => "<table:table-row>" + row.map(odsCell).join("") + "</table:table-row>").join("");
  const content = '<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.2">' +
    '<office:body><office:spreadsheet><table:table table:name="Prayer Requests">' +
    '<table:table-column table:number-columns-repeated="' + Math.min(1024, table.headers.length) + '"/>' + rows +
    "</table:table></office:spreadsheet></office:body></office:document-content>";
  const styles = '<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" office:version="1.2"><office:styles/></office:document-styles>';
  const metaXml = '<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" office:version="1.2"><office:meta><meta:title>' + escXml(info.title || "Prayer requests") + "</meta:title></office:meta></office:document-meta>";
  const manifest = '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
    '<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>' +
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
    '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>' +
    '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>' +
    "</manifest:manifest>";
  return zipStore([
    ["mimetype", "application/vnd.oasis.opendocument.spreadsheet"],
    ["content.xml", content],
    ["styles.xml", styles],
    ["meta.xml", metaXml],
    ["META-INF/manifest.xml", manifest]
  ], "application/vnd.oasis.opendocument.spreadsheet");
}

// ---- PDF ----
// Pages arrive as { width, height, jpeg } where width/height are PDF points and
// jpeg is the encoded page image. The PDF itself is assembled byte by byte so
// no library is needed and the file is a real, well-formed PDF 1.4.

function pdfText(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return bytes;
}

export function buildPrayerPdf(pages, meta) {
  const info = meta || {};
  const chunks = [];
  const offsets = [];
  let length = 0;
  const push = value => {
    const bytes = typeof value === "string" ? pdfText(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  };
  const startObject = number => {
    offsets[number] = length;
    push(number + " 0 obj\n");
  };
  push("%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n");
  const count = pages.length;
  startObject(1);
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  startObject(2);
  const kids = pages.map((page, index) => 3 + index * 3 + " 0 R").join(" ");
  push("<< /Type /Pages /Count " + count + " /Kids [" + kids + "] >>\nendobj\n");
  pages.forEach((page, index) => {
    const pageObj = 3 + index * 3;
    const contentObj = pageObj + 1;
    const imageObj = pageObj + 2;
    startObject(pageObj);
    push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + page.width + " " + page.height + "] /Resources << /XObject << /Im0 " + imageObj + " 0 R >> >> /Contents " + contentObj + " 0 R >>\nendobj\n");
    const stream = "q\n" + page.width + " 0 0 " + page.height + " 0 0 cm\n/Im0 Do\nQ\n";
    startObject(contentObj);
    push("<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream\nendobj\n");
    startObject(imageObj);
    push("<< /Type /XObject /Subtype /Image /Width " + page.pixelWidth + " /Height " + page.pixelHeight +
      " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + page.jpeg.length + " >>\nstream\n");
    push(page.jpeg);
    push("\nendstream\nendobj\n");
  });
  const infoObj = 3 + count * 3;
  startObject(infoObj);
  push("<< /Title (" + String(info.title || "Prayer requests").replace(/[()\\]/g, "\\$&").replace(/[^\x20-\x7e]/g, "?") + ") /Producer (Lightbearer admin) /Creator (Lightbearer admin) >>\nendobj\n");
  const total = infoObj + 1;
  const xrefOffset = length;
  let xref = "xref\n0 " + total + "\n0000000000 65535 f \n";
  for (let i = 1; i < total; i++) {
    xref += String(offsets[i] || 0).padStart(10, "0") + " 00000 n \n";
  }
  push(xref);
  push("trailer\n<< /Size " + total + " /Root 1 0 R /Info " + infoObj + " 0 R >>\nstartxref\n" + xrefOffset + "\n%%EOF\n");
  return new Blob(chunks, { type: "application/pdf" });
}

const PDF_COLUMNS = [
  { key: "sn", header: "SN", weight: 5, align: "left" },
  { key: "id", header: "User ID", weight: 24, align: "left" },
  { key: "request", header: "Prayer Request", weight: 42, align: "left" },
  { key: "contact", header: "Contact", weight: 19, align: "left" },
  { key: "date", header: "Date submitted", weight: 12, align: "left" }
];

function pdfColumns(table) {
  const hasContact = table.headers.some(header => /^(name|email|phone)$/i.test(header));
  const hasDate = table.headers.some(header => /^date/i.test(header));
  const columns = PDF_COLUMNS.filter(column => column.key !== "contact" || hasContact).filter(column => column.key !== "date" || hasDate);
  return { columns, hasContact, hasDate };
}

function wrapText(ctx, text, width) {
  const lines = [];
  String(text == null ? "" : text).split(/\r?\n/).forEach(paragraph => {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      return;
    }
    let line = "";
    words.forEach(word => {
      const attempt = line ? line + " " + word : word;
      if (ctx.measureText(attempt).width <= width || !line) line = attempt;
      else {
        lines.push(line);
        line = word;
      }
    });
    if (line) lines.push(line);
  });
  return lines.length ? lines : [""];
}

function cellValue(row, columns, key) {
  if (key === "contact") {
    const parts = [];
    columns.forEach((column, index) => {
      if (/^(name|email|phone)$/i.test(column.header)) parts.push(String(row[index] || ""));
    });
    return parts.filter(Boolean).join(" / ");
  }
  const index = columns.findIndex(column => column.key === key);
  return index >= 0 ? String(row[index] || "") : "";
}

// Renders the table onto A4 landscape canvases (2x for crisp print) and hands
// the JPEG pages to buildPrayerPdf.
export async function prayerPdfBlob(table, meta) {
  const info = meta || {};
  const scale = 2;
  const pageW = 842 * scale;
  const pageH = 595 * scale;
  const margin = 46 * scale;
  const usable = pageW - margin * 2;
  const { columns } = pdfColumns(table);
  const totalWeight = columns.reduce((sum, column) => sum + column.weight, 0);
  const widths = columns.map(column => (usable * column.weight) / totalWeight);
  const bodyFont = 8.4 * scale;
  const headFont = 7.6 * scale;
  const lineHeight = 11.6 * scale;
  const cellPad = 5 * scale;
  const pages = [];

  const makeCanvas = () => {
    const canvas = document.createElement("canvas");
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageW, pageH);
    ctx.textBaseline = "top";
    return { canvas, ctx };
  };

  let current = makeCanvas();
  let y = margin;

  const drawHeaderRow = () => {
    const ctx = current.ctx;
    ctx.fillStyle = "#f4effa";
    ctx.fillRect(margin, y, usable, 24 * scale);
    ctx.fillStyle = "#4a3b57";
    ctx.font = "bold " + headFont + "px Helvetica, Arial, sans-serif";
    let x = margin;
    columns.forEach((column, index) => {
      ctx.fillText(column.header.toUpperCase(), x + cellPad, y + 8 * scale);
      x += widths[index];
    });
    y += 24 * scale;
  };

  const startPage = first => {
    const ctx = current.ctx;
    if (first) {
      ctx.fillStyle = "#1f1325";
      ctx.font = "bold " + 17 * scale + "px Helvetica, Arial, sans-serif";
      ctx.fillText("Prayer Requests", margin, y);
      y += 24 * scale;
      ctx.fillStyle = "#6b6375";
      ctx.font = (8.8 * scale) + "px Helvetica, Arial, sans-serif";
      ctx.fillText(String(info.title || ""), margin, y);
      y += 15 * scale;
      ctx.fillText(table.rows.length + (table.rows.length === 1 ? " request" : " requests") + (info.generatedAt ? " - generated " + info.generatedAt : ""), margin, y);
      y += 22 * scale;
    } else {
      ctx.fillStyle = "#6b6375";
      ctx.font = (8 * scale) + "px Helvetica, Arial, sans-serif";
      ctx.fillText(String(info.title || "Prayer requests"), margin, y);
      y += 16 * scale;
    }
    drawHeaderRow();
  };

  startPage(true);

  table.rows.forEach((row, rowIndex) => {
    current.ctx.font = (bodyFont) + "px Helvetica, Arial, sans-serif";
    const cellLines = columns.map((column, index) => wrapText(current.ctx, cellValue(row, table.headers, column.key), widths[index] - cellPad * 2));
    const lineCount = Math.max(...cellLines.map(lines => lines.length));
    const rowHeight = lineCount * lineHeight + cellPad * 2;
    if (y + rowHeight > pageH - margin - 16 * scale) {
      pages.push(current);
      current = makeCanvas();
      y = margin;
      startPage(false);
      current.ctx.font = (bodyFont) + "px Helvetica, Arial, sans-serif";
    }
    const ctx = current.ctx;
    if (rowIndex % 2 === 1) {
      ctx.fillStyle = "#faf7fd";
      ctx.fillRect(margin, y, usable, rowHeight);
    }
    ctx.fillStyle = "#241a2c";
    let x = margin;
    cellLines.forEach((lines, index) => {
      ctx.fillStyle = index === 2 ? "#241a2c" : "#4a3b57";
      lines.forEach((line, lineIndex) => {
        ctx.fillText(line, x + cellPad, y + cellPad + lineIndex * lineHeight);
      });
      x += widths[index];
    });
    ctx.strokeStyle = "#ece3f2";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(margin, y + rowHeight);
    ctx.lineTo(margin + usable, y + rowHeight);
    ctx.stroke();
    y += rowHeight;
  });

  const footer = () => {
    const ctx = current.ctx;
    ctx.fillStyle = "#8a7b92";
    ctx.font = (7.6 * scale) + "px Helvetica, Arial, sans-serif";
    ctx.fillText("Lightbearer church admin - private prayer requests", margin, pageH - margin + 8 * scale);
    ctx.fillText("Page " + (pages.length + 1), pageW - margin - 40 * scale, pageH - margin + 8 * scale);
  };
  footer();
  pages.push(current);

  const encoded = await Promise.all(pages.map(page => new Promise((resolve, reject) => {
    page.canvas.toBlob(blob => {
      if (!blob) {
        reject(new Error("The PDF page could not be rendered."));
        return;
      }
      blob.arrayBuffer().then(buffer => resolve({
        width: 842,
        height: 595,
        pixelWidth: page.canvas.width,
        pixelHeight: page.canvas.height,
        jpeg: new Uint8Array(buffer)
      }), reject);
    }, "image/jpeg", 0.92);
  })));

  return buildPrayerPdf(encoded, info);
}

// ---- delivery ----

const FILE_TYPES = {
  csv: { mime: "text/csv;charset=utf-8", extension: "csv" },
  txt: { mime: "text/plain;charset=utf-8", extension: "txt" },
  json: { mime: "application/json;charset=utf-8", extension: "json" },
  html: { mime: "text/html;charset=utf-8", extension: "html" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", extension: "xlsx" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", extension: "docx" },
  ods: { mime: "application/vnd.oasis.opendocument.spreadsheet", extension: "ods" },
  pdf: { mime: "application/pdf", extension: "pdf" }
};

export const PRAYER_EXPORT_FORMATS = [
  { id: "csv", label: "CSV", detail: "Comma separated, opens anywhere", extension: "csv" },
  { id: "xlsx", label: "Excel", detail: "Workbook (.xlsx)", extension: "xlsx" },
  { id: "pdf", label: "PDF", detail: "Print ready (.pdf)", extension: "pdf" },
  { id: "docx", label: "Word", detail: "Document (.docx)", extension: "docx" },
  { id: "ods", label: "OpenDocument", detail: "Spreadsheet (.ods)", extension: "ods" },
  { id: "html", label: "HTML", detail: "Web page (.html)", extension: "html" },
  { id: "json", label: "JSON", detail: "Structured data (.json)", extension: "json" },
  { id: "txt", label: "Text", detail: "Tab separated (.txt)", extension: "txt" }
];

export function prayerFileType(format) {
  return FILE_TYPES[format] || FILE_TYPES.csv;
}

export async function buildPrayerExport(format, table, meta) {
  if (format === "csv") return new Blob([prayerCsv(table)], { type: FILE_TYPES.csv.mime });
  if (format === "txt") return new Blob([prayerText(table)], { type: FILE_TYPES.txt.mime });
  if (format === "json") return new Blob([prayerJson(table, meta)], { type: FILE_TYPES.json.mime });
  if (format === "html") return new Blob([prayerHtml(table, meta)], { type: FILE_TYPES.html.mime });
  if (format === "xlsx") return prayerXlsx(table);
  if (format === "docx") return prayerDocx(table, meta);
  if (format === "ods") return prayerOds(table, meta);
  if (format === "pdf") return prayerPdfBlob(table, meta);
  throw new Error("That export format is not supported.");
}

export function downloadPrayerFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// Print through a hidden same-origin frame so the admin page keeps its state.
export function printPrayerHtml(html) {
  const existing = document.getElementById("prayer-print-frame");
  if (existing) existing.remove();
  const frame = document.createElement("iframe");
  frame.id = "prayer-print-frame";
  frame.setAttribute("aria-hidden", "true");
  frame.style.position = "fixed";
  frame.style.right = "0";
  frame.style.bottom = "0";
  frame.style.width = "0";
  frame.style.height = "0";
  frame.style.border = "0";
  document.body.append(frame);
  const win = frame.contentWindow;
  win.document.open();
  win.document.write(html);
  win.document.close();
  const fire = () => {
    try {
      win.focus();
      win.print();
    } catch (error) {
      /* the browser blocked printing; the export buttons still work */
    }
    setTimeout(() => frame.remove(), 60000);
  };
  if (win.document.readyState === "complete") setTimeout(fire, 120);
  else frame.addEventListener("load", () => setTimeout(fire, 120), { once: true });
}
