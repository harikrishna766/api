/**
 * Rebuilds the bulk-upload Excel templates in templates/ from src/constants/bulk-templates.ts.
 * Run: npm run templates
 */
import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { BULK_TEMPLATES, BulkTemplate } from '../constants/bulk-templates';

const OUT_DIR = path.resolve(process.cwd(), 'templates');
const DATA_ROWS_WITH_DROPDOWN = 1000;

const build = async (template: BulkTemplate): Promise<string> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'School Management API';

  // ---- data sheet: header row only
  const sheet = workbook.addWorksheet(template.sheetName, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = template.columns.map((c) => ({ header: c.name, key: c.name, width: c.width }));
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  template.columns.forEach((c, i) => {
    header.getCell(i + 1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: c.required ? 'FF1F4E78' : 'FF5B9BD5' },
    };
    header.getCell(i + 1).note = c.rules;
  });
  template.columns.forEach((c, i) => {
    const col = sheet.getColumn(i + 1);
    col.numFmt = '@'; // text, so codes like 001 keep their zeros
    if (!c.allowed) return;
    for (let r = 2; r <= DATA_ROWS_WITH_DROPDOWN + 1; r += 1) {
      sheet.getCell(r, i + 1).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`"${c.allowed.join(',')}"`],
        showErrorMessage: true,
        errorTitle: 'Invalid value',
        error: `Use one of: ${c.allowed.join(', ')}`,
      };
    }
  });

  // ---- instructions sheet
  const help = workbook.addWorksheet('Instructions');
  help.columns = [
    { header: 'Column', key: 'name', width: 22 },
    { header: 'Required', key: 'required', width: 10 },
    { header: 'Rules', key: 'rules', width: 70 },
    { header: 'Example', key: 'example', width: 22 },
  ];
  help.getRow(1).font = { bold: true };
  template.columns.forEach((c) =>
    help.addRow({ name: c.name, required: c.required ? 'Yes' : 'No', rules: c.rules, example: c.example }),
  );
  help.addRow([]);
  const defaultInstructions = [
    `Fill one ${template.label.replace(/s$/, '')} per row on the "${template.sheetName}" sheet, starting at row 2.`,
    'Keep row 1 (the column names) as it is. Blank rows are skipped.',
    'Every record is saved as active (status A).',
    'Names must be unique within the school (case-insensitive), also against records that already exist.',
    'The whole file is checked first: if any row has an error, nothing is saved and every error is listed with its row number.',
    'Save as .xlsx before uploading.',
  ];
  const instructions = template.instructions ?? defaultInstructions;
  instructions.forEach((line) => help.addRow([line]));

  const file = path.join(OUT_DIR, template.fileName);
  await workbook.xlsx.writeFile(file);
  return file;
};

const main = async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const template of Object.values(BULK_TEMPLATES)) {
    console.log(`written ${path.relative(process.cwd(), await build(template))}`);
  }
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
