export const selectionHeaders = ['Contact ID', 'Name', 'Email Address', 'Phone', 'Email Marketing Status', 'SMS Marketing Status'];
export const selectionPropertyEncoding = '__mango_selection_property_json';

export function isSelectionCsv(headers: string[]) {
  return headers.includes('__mango_csv_encoding') &&
    selectionHeaders.every((header, index) => headers[index]?.trim().toLowerCase() === header.toLowerCase());
}
