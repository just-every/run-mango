const exportDate = /[-_. ]*(?<!\d)(?:19|20)\d\d[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01])(?:[-_. t]?[0-2]\d[-_.:]?[0-5]\d(?:[-_.:]?[0-5]\d)?z?)?(?!\d)/g;

/** The list a source stands for. A tool puts the day of the export in the file's name and a browser adds
 * a copy number; every other difference in the name is another list. */
export function listOf(sourceKey: string) {
  const list = sourceKey.toLowerCase().replace(/ ?\(\d+\)(?=\.csv$)/, '').replace(exportDate, '');
  return /(^|[:/])(\.csv)?$/.test(list) ? sourceKey : list;
}
