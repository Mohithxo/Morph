import path from "path";
import fs from "fs";
import { config } from "../config.js";

/** Capture the screen into SAFE_DIR/screenshots and return web + fs paths. */
export async function takeScreenshot() {
  const screenshot = (await import("screenshot-desktop")).default;
  const dir = path.join(config.SAFE_DIR, "screenshots");
  fs.mkdirSync(dir, { recursive: true });
  const name = `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
  const abs = path.join(dir, name);
  await screenshot({ filename: abs });
  return { abs, url: `/safe/screenshots/${encodeURIComponent(name)}` };
}
