// Draws D2 diagrams for Backboard's server (src/lib/d2.ts), in a process of its own so that the
// memory D2's WebAssembly takes goes back to the machine when this process exits. The server sends
// { id, source, options } and gets back { id, svg } or { id, error }, the error being D2's own
// message. It exits when the server lets go of it (disconnects).
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import { D2 } from "@d2lang/d2";

// The type is the screen's: Geist. Only this script reads the geist package: the page gets the font
// from next/font.
const FONT_FILES = {
  fontRegular: "Geist-Regular.ttf",
  fontItalic: "Geist-Italic.ttf",
  fontBold: "Geist-Bold.ttf",
  fontSemibold: "Geist-SemiBold.ttf",
};

/** Reads Geist. Without it a diagram is still drawn, in D2's own type. */
async function loadFonts() {
  try {
    const require = createRequire(path.join(process.cwd(), "package.json"));
    const entries = await Promise.all(
      Object.entries(FONT_FILES).map(async ([key, file]) => [key, new Uint8Array(await readFile(require.resolve(`geist/fonts/geist-sans/${file}`)))]),
    );
    return Object.fromEntries(entries);
  } catch (error) {
    console.error("backboard diagrams: Geist could not be read, so diagrams use D2's own type", error);
    return {};
  }
}

const d2 = new D2();
const fonts = loadFonts();

process.on("message", async ({ id, source, options }) => {
  try {
    const svg = await d2.renderSVG(source, { ...options, ...(await fonts) });
    process.send?.({ id, svg });
  } catch (error) {
    process.send?.({ id, error: error instanceof Error ? error.message : String(error) });
  }
});

process.on("disconnect", () => {
  void d2.dispose().finally(() => process.exit(0));
});
