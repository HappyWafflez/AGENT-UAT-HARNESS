import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export async function writeReport(outputDir, report) {
  await mkdir(outputDir, { recursive: true });
  const file = path.join(outputDir, "report.json");
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}
