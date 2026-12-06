/**
 * A minimal, streaming Excel (.xlsx) writer.
 *
 * An .xlsx file is a ZIP archive of XML parts. This writer emits the handful of parts a
 * workbook needs and streams the single worksheet through DEFLATE row by row, so memory
 * stays flat no matter how many rows are written.
 *
 * Cell conventions:
 * - numbers are numeric cells, booleans are boolean cells;
 * - strings are inline strings in text format, so `"007"` stays text (and stays text when
 *   someone edits the cell in Excel);
 * - arrays and objects are their compact JSON text;
 * - `null` and absent properties leave the cell empty.
 *
 * There is no shared-strings table: it would have to be complete before the first row
 * could be written, which is incompatible with streaming.
 */

import { Zip, ZipDeflate } from 'fflate';
import type { JsonObject } from '../json.js';
import { BaseWriter, ColumnNames, ownValue, preview } from './shared.js';
import type { Column, Sink, TableWriter, WriterOptions } from './types.js';

/** Excel's grid: 1 048 576 rows (one of them our header) by 16 384 columns. */
const MAX_ROWS = 1_048_576;
/** The most records one sheet can hold: every row but the header row. */
export const XLSX_MAX_RECORDS = MAX_ROWS - 1;
const MAX_COLUMNS = 16_384;
/** The most characters one cell can hold. */
const MAX_CELL_CHARS = 32_767;
/** fflate streams classic ZIP (no ZIP64): no part and no offset may reach 4 GiB. */
const ZIP_MAX_BYTES = 0xffff_ffff;
/** Characters of worksheet XML gathered before they are compressed. */
const XML_CHUNK = 1 << 18;
/**
 * DEFLATE effort. Worksheet XML is so repetitive that a low level already shrinks it about
 * ninefold; higher levels buy a few percent for much more time.
 */
const DEFLATE_LEVEL = 3;
/** A fixed timestamp for the archive entries, so equal tables give byte-identical files. */
const ZIP_TIME = new Date(1980, 0, 1);

/** Cell styles defined in styles.xml (indexes into cellXfs). */
const STYLE_HEADER = 1;
const STYLE_TEXT = 2;

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE_PREFIX = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

const CONTENT_TYPES =
  `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  `<Override PartName="/xl/workbook.xml" ContentType="${TYPE_PREFIX}.sheet.main+xml"/>` +
  `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPE_PREFIX}.worksheet+xml"/>` +
  `<Override PartName="/xl/styles.xml" ContentType="${TYPE_PREFIX}.styles+xml"/>` +
  '</Types>';

const ROOT_RELS =
  `${XML_HEAD}<Relationships xmlns="${NS_PACKAGE_REL}">` +
  `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
  '</Relationships>';

const WORKBOOK_RELS =
  `${XML_HEAD}<Relationships xmlns="${NS_PACKAGE_REL}">` +
  `<Relationship Id="rId1" Type="${NS_REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
  `<Relationship Id="rId2" Type="${NS_REL}/styles" Target="styles.xml"/>` +
  '</Relationships>';

/** Three cell formats: 0 general, 1 bold text (header), 2 text. Number format 49 is "@". */
const STYLES =
  `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

/**
 * Anything that cannot be written into XML text as it is: markup characters, the carriage
 * return (which XML parsers would otherwise turn into a line feed), characters XML 1.0
 * forbids even as character references (most control characters, U+FFFE/U+FFFF, unpaired
 * surrogates), and text that looks like one of SpreadsheetML's own `_xHHHH_` escapes.
 */
const NEEDS_ESCAPING = /[&<>\r\u0000-\u0008\u000B\u000C\u000E-\u001F\u{FFFE}\u{FFFF}\uD800-\uDFFF]|_x[0-9A-Fa-f]{4}_/u;
const ESCAPE_LOOKALIKE = /_(?=x[0-9A-Fa-f]{4}_)/g;
const FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u{FFFE}\u{FFFF}\uD800-\uDFFF]/gu;
const MARKUP = /[&<>\r]/g;
const MARKUP_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '\r': '&#13;' };
/** White space a reader may trim or collapse unless told to preserve it: at either end, doubled, or a tab or line break. */
const FRAGILE_SPACE = /^ | $| {2}|[\t\n\r]/;

/**
 * Escape a string for XML text content. What XML cannot hold at all is written with
 * SpreadsheetML's `_xHHHH_` escape (which Excel, LibreOffice and SheetJS decode), and a
 * literal `_xHHHH_` in the text has its underscore escaped so it is not mistaken for one.
 */
function escapeText(value: string): string {
  if (!NEEDS_ESCAPING.test(value)) return value;
  return value
    .replace(ESCAPE_LOOKALIKE, '_x005F_')
    .replace(FORBIDDEN, (char) => `_x${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}_`)
    .replace(MARKUP, (char) => MARKUP_ESCAPES[char]!);
}

/** `A`, `B`, …, `Z`, `AA`, … for a zero-based column position. */
function columnLetters(position: number): string {
  let letters = '';
  for (let n = position + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

/** What Excel does not accept in a sheet name: its reserved punctuation, and anything XML cannot hold. */
const SHEET_NAME_FORBIDDEN = /[:\\/?*[\]\u0000-\u001F\u{FFFE}\u{FFFF}\uD800-\uDFFF]/u;

/** Excel's rules for a sheet name. */
function checkSheetName(name: string): string {
  const valid =
    name.length >= 1 &&
    name.length <= 31 &&
    !SHEET_NAME_FORBIDDEN.test(name) &&
    !name.startsWith("'") &&
    !name.endsWith("'") &&
    name.toLowerCase() !== 'history'; // reserved by Excel
  if (!valid) {
    throw new RangeError(
      `Invalid Excel sheet name ${JSON.stringify(name)}: it needs 1 to 31 characters, none of : \\ / ? * [ ] ` +
        'or control characters, no apostrophe at either end, and it cannot be "History".',
    );
  }
  return name;
}

const ATTRIBUTE_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

/** Escape a string for a double-quoted XML attribute. */
function escapeAttribute(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ATTRIBUTE_ESCAPES[char]!);
}

/** `<cols>`: widths that fit the header text, so the sheet is readable when it opens. */
function columnWidths(names: readonly string[]): string {
  if (names.length === 0) return '';
  const width = (name: string): number => Math.min(40, Math.max(10, name.length + 3));
  let xml = '<cols>';
  for (let start = 0; start < names.length; ) {
    const w = width(names[start]!);
    let end = start;
    while (end + 1 < names.length && width(names[end + 1]!) === w) end++;
    xml += `<col min="${start + 1}" max="${end + 1}" width="${w}" customWidth="1"/>`;
    start = end + 1;
  }
  return `${xml}</cols>`;
}

const encoder = new TextEncoder();

class XlsxWriter extends BaseWriter {
  private readonly columns: ColumnNames;
  /** Column letters by position. */
  private readonly letters: readonly string[];
  private readonly zip: Zip;
  private readonly sheet: ZipDeflate;
  /** Compressed archive bytes not yet handed to the sink. */
  private pending: Uint8Array[] = [];
  private zipError: Error | null = null;
  /** Worksheet XML not yet compressed. */
  private xml: string;
  private sheetBytes = 0;
  private archiveBytes = 0;

  constructor(sink: Sink, columns: readonly Column[], options: WriterOptions) {
    super(sink);
    this.columns = new ColumnNames(columns);
    const { names } = this.columns;
    if (names.length > MAX_COLUMNS) {
      const count = names.length.toLocaleString('en-US');
      throw new RangeError(`Excel sheets hold at most 16,384 columns and this table has ${count}; use Parquet or CSV instead.`);
    }
    const sheetName = checkSheetName(options.sheetName ?? 'data');
    this.letters = names.map((_, position) => columnLetters(position));

    this.zip = new Zip((error, chunk) => {
      if (error) this.zipError ??= error;
      else if (chunk.length > 0) this.pending.push(chunk);
    });
    const workbook =
      `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
      '<bookViews><workbookView/></bookViews>' +
      `<sheets><sheet name="${escapeAttribute(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
      '</workbook>';
    this.addPart('[Content_Types].xml').push(encoder.encode(CONTENT_TYPES), true);
    this.addPart('_rels/.rels').push(encoder.encode(ROOT_RELS), true);
    this.addPart('xl/workbook.xml').push(encoder.encode(workbook), true);
    this.addPart('xl/_rels/workbook.xml.rels').push(encoder.encode(WORKBOOK_RELS), true);
    this.addPart('xl/styles.xml').push(encoder.encode(STYLES), true);
    this.sheet = this.addPart('xl/worksheets/sheet1.xml');

    // The <dimension> element is left out on purpose: it would need the final row count.
    this.xml =
      `${XML_HEAD}<worksheet xmlns="${NS_MAIN}">` +
      '<sheetViews><sheetView tabSelected="1" workbookViewId="0">' +
      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
      '</sheetView></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/>' +
      columnWidths(names) +
      '<sheetData><row r="1">';
    names.forEach((name, position) => {
      this.xml += this.textCell(`${this.letters[position]!}1`, this.checkLength(name, 0, name), STYLE_HEADER);
    });
    this.xml += '</row>';
  }

  protected async append(rows: readonly JsonObject[]): Promise<void> {
    const { names, inherited } = this.columns;
    const { letters } = this;
    const width = names.length;
    for (let i = 0; i < rows.length; i++) {
      if (this.rows + 2 > MAX_ROWS) {
        throw new RangeError(
          'Excel sheets hold at most 1,048,575 data rows; use Parquet or CSV for larger datasets.',
        );
      }
      const row = rows[i]!;
      const rowNumber = this.rows + 2; // the header is row 1
      let xml = `<row r="${rowNumber}">`;
      let present = 0;
      for (let c = 0; c < width; c++) {
        const value = inherited[c] ? ownValue(row, names[c]!) : row[names[c]!];
        if (value === undefined) continue;
        present++;
        if (value === null) continue;
        const ref = letters[c]! + rowNumber;
        switch (typeof value) {
          case 'string':
            xml += this.textCell(ref, this.checkLength(value, this.rows + 1, names[c]!), STYLE_TEXT);
            break;
          case 'number':
            if (!Number.isFinite(value)) throw this.unwritable(names[c]!, value);
            xml += `<c r="${ref}"><v>${value}</v></c>`;
            break;
          case 'boolean':
            xml += `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
            break;
          case 'object':
            xml += this.textCell(ref, this.checkLength(JSON.stringify(value), this.rows + 1, names[c]!), STYLE_TEXT);
            break;
          default:
            throw this.unwritable(names[c]!, value);
        }
      }
      if (present !== Object.keys(row).length) this.columns.rejectExtraKeys(row, this.rows + 1);
      this.xml += `${xml}</row>`;
      this.rows++;
      if (this.xml.length >= XML_CHUNK) {
        this.compress(false);
        await this.drain();
      }
    }
  }

  protected async finish(): Promise<void> {
    this.xml += '</sheetData></worksheet>';
    this.compress(true);
    this.zip.end();
    if (this.zipError) throw this.zipError;
    await this.drain();
  }

  /** Start a new archive entry. Entries are written in the order they are added. */
  private addPart(path: string): ZipDeflate {
    const part = new ZipDeflate(path, { level: DEFLATE_LEVEL });
    part.mtime = ZIP_TIME;
    this.zip.add(part);
    return part;
  }

  /** Compress the worksheet XML gathered so far. */
  private compress(final: boolean): void {
    const bytes = encoder.encode(this.xml);
    this.xml = '';
    this.sheetBytes += bytes.length;
    if (this.sheetBytes > ZIP_MAX_BYTES) throw this.tooLarge();
    this.sheet.push(bytes, final);
    if (this.zipError) throw this.zipError;
  }

  /** Hand the compressed bytes produced so far to the sink, as one chunk. */
  private async drain(): Promise<void> {
    const chunks = this.pending;
    if (chunks.length === 0) return;
    this.pending = [];
    let length = 0;
    for (const chunk of chunks) length += chunk.length;
    this.archiveBytes += length;
    if (this.archiveBytes > ZIP_MAX_BYTES) throw this.tooLarge();
    let merged = chunks[0]!;
    if (chunks.length > 1) {
      merged = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
    }
    const pending = this.sink.write(merged);
    if (pending !== undefined) await pending;
  }

  private textCell(ref: string, text: string, style: number): string {
    const space = FRAGILE_SPACE.test(text) ? ' xml:space="preserve"' : '';
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t${space}>${escapeText(text)}</t></is></c>`;
  }

  private checkLength(text: string, record: number, column: string): string {
    if (text.length > MAX_CELL_CHARS) {
      const name = JSON.stringify(column);
      const where = record === 0 ? `The name of column ${name}` : `Record ${record}, column ${name}`;
      throw new RangeError(
        `${where} has ${text.length.toLocaleString('en-US')} characters; an Excel cell holds at most 32,767. ` +
          'Use Parquet, JSON or CSV for this table.',
      );
    }
    return text;
  }

  private tooLarge(): RangeError {
    return new RangeError(
      'This table is too large for an .xlsx file (more than 4 GB of worksheet data); use Parquet or CSV instead.',
    );
  }

  private unwritable(column: string, value: unknown): TypeError {
    return new TypeError(
      `Record ${this.rows + 1}, column ${JSON.stringify(column)}: ${preview(value)} is not a JSON value and cannot be written.`,
    );
  }
}

/** A writer for an Excel workbook with one worksheet. */
export function createXlsxWriter(sink: Sink, columns: readonly Column[], options: WriterOptions = {}): TableWriter {
  return new XlsxWriter(sink, columns, options);
}
