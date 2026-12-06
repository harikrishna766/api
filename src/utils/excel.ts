/**
 * Reads the rows of a bulk-upload Excel file (.xlsx).
 * Row 1 holds the column names (see templates/); every later non-empty row is one record.
 */
import ExcelJS from 'exceljs';
import { ApiError } from './index';

export interface ExcelRow {
  /** Row number as Excel shows it (header is row 1), for error messages. */
  rowNumber: number;
  /** Column name -> trimmed cell text. Empty cells are left out. */
  values: Record<string, string>;
}

export interface ReadSheetOptions {
  /** Columns the header row must contain. */
  required: readonly string[];
  /** Further columns that are read when present. Any other column is ignored. */
  optional?: readonly string[];
  /** Read this sheet when it exists, otherwise the first sheet. */
  sheetName?: string;
  maxRows: number;
}

const invalid = (field: string, message: string) => ApiError.badRequest('Validation failed', [{ field, message }]);

/** "Department Name " / "department_name" -> "department_name". */
const normaliseHeader = (value: string) => value.trim().toLowerCase().replace(/[\s-]+/g, '_');

export const readSheetRows = async (buffer: Buffer, options: ReadSheetOptions): Promise<ExcelRow[]> => {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw invalid('file', 'File could not be read. Upload an .xlsx file saved from Excel, LibreOffice or Google Sheets');
  }

  const sheet = (options.sheetName && workbook.getWorksheet(options.sheetName)) || workbook.worksheets[0];
  if (!sheet) throw invalid('file', 'The file has no sheets');

  // Header row: column number -> column name.
  const known = new Set([...options.required, ...(options.optional ?? [])]);
  const columns = new Map<number, string>();
  sheet.getRow(1).eachCell((cell, col) => {
    const name = normaliseHeader(cell.text ?? '');
    if (known.has(name) && ![...columns.values()].includes(name)) columns.set(col, name);
  });
  const missing = options.required.filter((name) => ![...columns.values()].includes(name));
  if (missing.length > 0) {
    throw invalid(
      'file',
      `Row 1 must contain the column(s): ${missing.join(', ')}. Download the template and keep its header row`,
    );
  }

  const rows: ExcelRow[] = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const values: Record<string, string> = {};
    for (const [col, name] of columns) {
      const text = (row.getCell(col).text ?? '').trim();
      if (text !== '') values[name] = text;
    }
    if (Object.keys(values).length === 0) continue; // blank row
    rows.push({ rowNumber: r, values });
    if (rows.length > options.maxRows) {
      throw invalid('file', `Too many rows: at most ${options.maxRows} records per file`);
    }
  }
  if (rows.length === 0) throw invalid('file', 'The file has no data rows below the header');
  return rows;
};
