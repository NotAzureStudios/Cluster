import {
  GRID_DEFAULT_COL_WIDTH, GRID_DEFAULT_ROW_HEIGHT, GridCalculator, gridAddress, impliedGridFormat, isGridError, parseGridCellKey, parseGridInput, renameGridSheetInFormula,
  type GridCellStyle, type GridDocument, type GridNumberFormat,
} from "@cluster/shared";
import { createStoredZip } from "../../core/xlsx-workbook.js";

// A grid as an Excel workbook: every sheet, its values and formulas (with
// their last results, so the file opens filled in), formatting, column
// widths, row heights and frozen panes.

function xml(value: unknown) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Excel's own number format codes for ours. */
function numberFormatCode(format: GridNumberFormat | null, decimals: number | undefined) {
  const digits = (count: number) => count > 0 ? `.${"0".repeat(count)}` : "";
  switch (format) {
    case "number": return `#,##0${digits(decimals ?? 2)}`;
    case "currency": return `"$"#,##0${digits(decimals ?? 2)}`;
    case "percent": return `0${digits(decimals ?? 0)}%`;
    case "date": return "yyyy-mm-dd";
    case "text": return "@";
    default: return decimals !== undefined ? `0${digits(decimals)}` : null;
  }
}

class Styles {
  private fonts = ["<font><sz val=\"11\"/><name val=\"Calibri\"/><family val=\"2\"/></font>"];
  private fills = ["<fill><patternFill patternType=\"none\"/></fill>", "<fill><patternFill patternType=\"gray125\"/></fill>"];
  private borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>"];
  private formats = new Map<string, number>();
  private xfs = ["<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"];
  private known = new Map<string, number>();

  private index(list: string[], entry: string) {
    const found = list.indexOf(entry);
    if (found >= 0) return found;
    list.push(entry);
    return list.length - 1;
  }

  /** The style index for a cell, made the first time it's needed. */
  of(style: GridCellStyle | undefined, format: GridNumberFormat | null) {
    const code = numberFormatCode(format, style?.dp);
    if (!style && !code) return 0;
    const key = JSON.stringify([style || {}, code]);
    const known = this.known.get(key);
    if (known !== undefined) return known;
    const font = style && (style.b || style.i || style.u || style.s || style.color || style.size)
      ? this.index(this.fonts, `<font>${style.b ? "<b/>" : ""}${style.i ? "<i/>" : ""}${style.s ? "<strike/>" : ""}${style.u ? "<u/>" : ""}<sz val="${style.size ? Math.round(style.size * 0.85) : 11}"/>${style.color ? `<color rgb="FF${style.color.slice(1).toUpperCase()}"/>` : ""}<name val="Calibri"/><family val="2"/></font>`)
      : 0;
    const fill = style?.fill ? this.index(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${style.fill.slice(1).toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const edge = (name: string, on: boolean) => on ? `<${name} style="thin"><color auto="1"/></${name}>` : `<${name}/>`;
    const border = style?.bd ? this.index(this.borders, `<border>${edge("left", style.bd.includes("l"))}${edge("right", style.bd.includes("r"))}${edge("top", style.bd.includes("t"))}${edge("bottom", style.bd.includes("b"))}<diagonal/></border>`) : 0;
    let numFmt = 0;
    if (code === "@") numFmt = 49;
    else if (code) { numFmt = this.formats.get(code) ?? 164 + this.formats.size; this.formats.set(code, numFmt); }
    const align = style && (style.h || style.v || style.wrap)
      ? `<alignment${style.h ? ` horizontal="${style.h}"` : ""}${style.v ? ` vertical="${style.v === "middle" ? "center" : style.v}"` : ""}${style.wrap ? " wrapText=\"1\"" : ""}/>` : "";
    const xf = `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"${numFmt ? " applyNumberFormat=\"1\"" : ""}${font ? " applyFont=\"1\"" : ""}${fill ? " applyFill=\"1\"" : ""}${border ? " applyBorder=\"1\"" : ""}${align ? " applyAlignment=\"1\">" + align + "</xf>" : "/>"}`;
    this.xfs.push(xf);
    const index = this.xfs.length - 1;
    this.known.set(key, index);
    return index;
  }

  toXml() {
    const formats = [...this.formats.entries()].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${xml(code)}"/>`).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${formats ? `<numFmts count="${this.formats.size}">${formats}</numFmts>` : ""}`
      + `<fonts count="${this.fonts.length}">${this.fonts.join("")}</fonts><fills count="${this.fills.length}">${this.fills.join("")}</fills><borders count="${this.borders.length}">${this.borders.join("")}</borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

/** Sheet names Excel accepts: 31 characters, no []:*?/\, unique ignoring case. */
function excelSheetNames(doc: GridDocument) {
  const used = new Set<string>();
  return doc.sheets.map((sheet, index) => {
    let base = sheet.name.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31) || `Sheet${index + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

export function gridToXlsx(doc: GridDocument, now = new Date()) {
  const calc = new GridCalculator(doc, now);
  const styles = new Styles();
  const names = excelSheetNames(doc);
  const renamed = doc.sheets.map((sheet, index) => [sheet.name, names[index]] as const).filter(([from, to]) => from !== to);
  const sheets = doc.sheets.map((sheet, sheetIndex) => {
    const rows = new Map<number, string[]>();
    const keys = Object.keys(sheet.cells).map((key) => parseGridCellKey(key)!).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let lastRow = 0, lastCol = 0;
    for (const [row, col] of keys) {
      const cell = sheet.cells[`${row}:${col}`];
      const ref = gridAddress(row, col);
      const raw = cell.v;
      const format = cell.s?.fmt || impliedGridFormat(raw);
      const style = styles.of(cell.s, format && format !== "general" ? format : null);
      const s = style ? ` s="${style}"` : "";
      let out: string;
      if (!raw) out = `<c r="${ref}"${s}/>`;
      else if (raw.startsWith("=") && raw.length > 1 && cell.s?.fmt !== "text") {
        let formula = raw.slice(1);
        for (const [from, to] of renamed) formula = renameGridSheetInFormula(formula, sheet.name, from, to);
        const value = calc.value(sheet.id, row, col);
        const f = `<f>${xml(formula)}</f>`;
        if (typeof value === "number" && Number.isFinite(value)) out = `<c r="${ref}"${s}>${f}<v>${value}</v></c>`;
        else if (typeof value === "boolean") out = `<c r="${ref}"${s} t="b">${f}<v>${value ? 1 : 0}</v></c>`;
        else if (isGridError(value)) out = `<c r="${ref}"${s} t="e">${f}<v>${xml(value.error === "#CYCLE!" ? "#REF!" : value.error)}</v></c>`;
        else out = `<c r="${ref}"${s} t="str">${f}<v>${xml(value ?? "")}</v></c>`;
      } else {
        const parsed = cell.s?.fmt === "text" ? { kind: "text" as const, value: raw.startsWith("'") ? raw.slice(1) : raw } : parseGridInput(raw);
        if (parsed.kind === "number") out = `<c r="${ref}"${s}><v>${parsed.value}</v></c>`;
        else if (parsed.kind === "boolean") out = `<c r="${ref}"${s} t="b"><v>${parsed.value ? 1 : 0}</v></c>`;
        else {
          const text = parsed.kind === "text" ? parsed.value : "";
          const preserve = /^\s|\s$|\n/.test(text) ? " xml:space=\"preserve\"" : "";
          out = `<c r="${ref}"${s} t="inlineStr"><is><t${preserve}>${xml(text)}</t></is></c>`;
        }
      }
      if (!rows.has(row)) rows.set(row, []);
      rows.get(row)!.push(out);
      lastRow = Math.max(lastRow, row);
      lastCol = Math.max(lastCol, col);
    }
    for (const key of Object.keys(sheet.rowHeights || {})) if (!rows.has(Number(key))) rows.set(Number(key), []);
    const body = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([row, cells]) => {
      const height = sheet.rowHeights?.[row];
      return `<row r="${row + 1}"${height ? ` ht="${(height * 0.75).toFixed(2)}" customHeight="1"` : ""}>${cells.join("")}</row>`;
    }).join("");
    const cols = Object.entries(sheet.colWidths || {}).map(([index, width]) => Number(index)).sort((a, b) => a - b)
      .map((index) => `<col min="${index + 1}" max="${index + 1}" width="${((sheet.colWidths![index] ?? GRID_DEFAULT_COL_WIDTH) / 7).toFixed(2)}" customWidth="1"/>`).join("");
    const freeze = sheet.freeze && (sheet.freeze.rows || sheet.freeze.cols)
      ? `<pane${sheet.freeze.cols ? ` xSplit="${sheet.freeze.cols}"` : ""}${sheet.freeze.rows ? ` ySplit="${sheet.freeze.rows}"` : ""} topLeftCell="${gridAddress(sheet.freeze.rows, sheet.freeze.cols)}" activePane="${sheet.freeze.rows && sheet.freeze.cols ? "bottomRight" : sheet.freeze.rows ? "bottomLeft" : "topRight"}" state="frozen"/>` : "";
    const tab = sheet.color ? `<sheetPr><tabColor rgb="FF${sheet.color.slice(1).toUpperCase()}"/></sheetPr>` : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${tab}<dimension ref="A1:${gridAddress(lastRow, lastCol)}"/>`
      + `<sheetViews><sheetView workbookViewId="0"${sheetIndex === 0 ? " tabSelected=\"1\"" : ""}>${freeze}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="${(GRID_DEFAULT_ROW_HEIGHT * 0.75).toFixed(2)}"/>`
      + `${cols ? `<cols>${cols}</cols>` : ""}<sheetData>${body}</sheetData></worksheet>`;
  });
  const overrides = sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("");
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names.map((name, index) => `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  return createStoredZip([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rootRels, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbook, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(workbookRels, "utf8") },
    // Styles are only known once every sheet has been written.
    { name: "xl/styles.xml", data: Buffer.from(styles.toXml(), "utf8") },
    ...sheets.map((sheetXml, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: Buffer.from(sheetXml, "utf8") })),
  ]);
}
