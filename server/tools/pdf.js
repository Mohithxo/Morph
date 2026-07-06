import fs from "fs";
import path from "path";
import { safeResolve, assertNotSensitive } from "../safemode/guard.js";
import { extractTextFromFile } from "./files.js";

/** Convert a txt/md/docx/csv/json document to a simple PDF. */
export async function convertToPdf(source, destination) {
  const src = safeResolve(source);
  assertNotSensitive(src);
  let dst = destination
    ? safeResolve(destination)
    : safeResolve(source.replace(/\.[^.]+$/, "") + ".pdf");
  if (!dst.toLowerCase().endsWith(".pdf")) dst += ".pdf";

  const text = await extractTextFromFile(src);
  const { default: PDFDocument } = await import("pdfkit");

  fs.mkdirSync(path.dirname(dst), { recursive: true });
  await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 54 });
    const ws = fs.createWriteStream(dst);
    doc.pipe(ws);
    doc.fontSize(16).text(path.basename(src), { underline: true });
    doc.moveDown();
    doc.fontSize(11).text(text || "(empty document)", { lineGap: 2 });
    doc.end();
    ws.on("finish", resolve);
    ws.on("error", reject);
  });
  return `Converted ${src} → ${dst}`;
}
