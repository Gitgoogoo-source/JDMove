// 把待写入的总表记录追加到 <总表文件夹>/上架总表.xlsx：先读出文件里原有的工作表，原样保留，再在总表后面加新行
import { readXlsxSheets } from '../shared/xlsx-read.js';
import { patchXlsxTextCells } from '../shared/xlsx-edit.js';
import { buildXlsx } from '../shared/xlsx-write.js';
import { MASTER_FILE_NAME, masterNameCell, mergeMasterRows, masterSheetSpec, pickMasterSheet } from '../shared/master-sheet.js';

const withFileLock = (fn) => globalThis.navigator?.locks ? navigator.locks.request('jdmove-master-workbook', fn) : fn();

/** 读出总表文件的全部工作表；文件还不存在时返回 [] */
async function readExisting(dir) {
  let handle;
  try {
    handle = await dir.getFileHandle(MASTER_FILE_NAME);
  } catch (e) {
    if (e?.name === 'NotFoundError') return { sheets: [], bytes: null };
    throw e;
  }
  const bytes = new Uint8Array(await (await handle.getFile()).arrayBuffer());
  if (!bytes.length) return { sheets: [], bytes };
  try {
    return { sheets: await readXlsxSheets(bytes), bytes };
  } catch (e) {
    // 读不了时不能覆盖：否则原来的总表就没了
    throw new Error(`${MASTER_FILE_NAME} 读不出来（${e.message}），没有写入，请检查这个文件是不是损坏了`);
  }
}

async function writeFile(dir, data, original) {
  const file = await dir.getFileHandle(MASTER_FILE_NAME, { create: true });
  const current = await file.getFile();
  if (current.size !== (original?.length ?? 0) ||
      (original?.length && new Uint8Array(await current.arrayBuffer()).some((byte, index) => byte !== original[index]))) {
    throw new Error('上架总表在写入前发生了变化，请重新核对');
  }
  const writable = await file.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (err) {
    await writable.abort?.().catch(() => {});
    throw err;
  }
}

function existingName(book, sku) {
  const master = pickMasterSheet(book.sheets);
  if (!master) throw new Error('找不到上架总表工作表');
  if (master.error) throw new Error(master.error);
  return { master, cell: masterNameCell(master.rows, sku) };
}

export async function readMasterName(dir, sku) {
  return existingName(await readExisting(dir), sku).cell.name;
}

/** 用户确认后按 SKU 更新名称。写入前核对预览值，避免覆盖另一处刚做的名称编辑。 */
export function updateMasterName(dir, { sku, previousName, name }) {
  return withFileLock(async () => {
    if (!name?.trim()) throw new Error('京麦商品名称为空');
    const book = await readExisting(dir);
    const { master, cell } = existingName(book, sku);
    if (cell.name === name) return false;
    if (cell.name !== previousName) throw new Error('总表里的名称已变化，请重新核对');
    const updated = await patchXlsxTextCells(book.bytes, master.name, [{ ...cell, name }]);
    await writeFile(dir, updated, book.bytes);
    return true;
  });
}

/**
 * @param {FileSystemDirectoryHandle} dir 总表所在的文件夹
 * @param {import('../shared/master-sheet.js').MasterRecord[]} records 待写入的记录
 * @returns {Promise<{added: string[], updated: string[], duplicate: string[], file: string, rows: number}>}
 */
export function appendMasterFile(dir, records) {
  return withFileLock(async () => {
    const { sheets, bytes } = await readExisting(dir);
    const unreadable = sheets.find((s) => s.error);
    if (unreadable) throw new Error(`${MASTER_FILE_NAME} 的工作表「${unreadable.name}」读不出来（${unreadable.error}），没有写入`);
    const master = pickMasterSheet(sheets);
    const merged = mergeMasterRows(master?.rows ?? [], records);
    if (merged.added.length) {
      const spec = masterSheetSpec(merged.header, merged.body);
      const others = sheets.map((s) => (s === master ? spec : { name: s.name, rows: s.rows, hidden: s.hidden }));
      await writeFile(dir, buildXlsx(master ? others : [spec, ...others]), bytes);
    } else if (merged.updated.length) {
      const cells = merged.updated.map((record) => ({ ...masterNameCell(master.rows, record.sku), name: record.name }));
      await writeFile(dir, await patchXlsxTextCells(bytes, master.name, cells), bytes);
    }
    return {
      added: merged.added,
      updated: merged.updated.map((record) => record.id),
      duplicate: merged.duplicate,
      file: `${dir.name}/${MASTER_FILE_NAME}`,
      rows: merged.body.length,
    };
  });
}
