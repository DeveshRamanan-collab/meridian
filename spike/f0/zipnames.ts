/**
 * Which entry of an Apple Health `export.zip` is the main XML. Used on the directory the
 * zip reader returns (test 3b) and on the listing `unzip -l` prints (test 3). The name is
 * used to address the entry and is never written to the report.
 */
export function pickExportXml<T extends { name: string; size: number }>(entries: T[]): T | null {
  const exact = entries.find((entry) => entry.name === "apple_health_export/export.xml");
  if (exact) return exact;
  const xml = entries
    .filter((entry) => !entry.name.endsWith("/") && /\.xml$/i.test(entry.name) && !/cda/i.test(entry.name))
    .sort((a, b) => b.size - a.size);
  return xml[0] ?? null;
}
