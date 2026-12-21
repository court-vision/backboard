import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";

import type { CompileOptions, ThemeOverrides } from "@d2lang/d2";

/**
 * Draws D2 diagrams (https://d2lang.com) for the docs, on the server, with D2's own WebAssembly
 * build, run in a process of its own. A diagram is drawn in the screen's look and handed to the page as an SVG picture, so a
 * doc never puts markup of its own on the page.
 */

/** A diagram that drew: the picture as a data URL, and its natural size in CSS pixels. */
export type Drawn = { ok: true; src: string; width: number; height: number };

/** One thing wrong with a diagram's source. `line` counts from 1 within the diagram. */
export type Problem = { line?: number; message: string };

/**
 * A diagram that did not draw. `source` is true when its source is at fault, and it then fails the
 * same way every time; otherwise the drawing failed on Backboard's side and may work on the next try.
 */
export type Undrawn = { ok: false; source: boolean; problems: Problem[] };

export type Drawing = Drawn | Undrawn;

/*
 * The screen's look for a diagram: the Neutral palette of globals.css. D2 colors every diagram from
 * one set of codes, and these are the ones it uses (read from its output, D2 v0.12):
 *   n1 text, and the lines of tables and classes; n2 the labels on connections; n4 a diamond;
 *   n5 a queue and a hexagon; n7 the background (the plate the diagram sits on), a cloud and a table's rows;
 *   b1 the lines of shapes and connections; b2 the header of a table or class; b3 a person;
 *   b4, b5 and b6 a container at the first, second and third level, and b6 a plain shape;
 *   aa2 the types in a table or class; aa4 a cylinder and a package; ab4 a page, a document and a step.
 * Every code is set, so the base themes (0 and 200) add nothing but their names.
 *
 * Light is the paper: ink lines on near-white shapes, containers a shade grayer. Dark is the
 * scoreboard's: a charcoal plate, and shapes a little lighter toward the middle, like the screen.
 * n7 is the page's --panel in each, so the plate the diagram is drawn on is the figure's own.
 */
export const LIGHT: ThemeOverrides = {
  n1: "#141517",
  n2: "#5f6267",
  n3: "#8a8d93",
  n4: "#d9d9d6",
  n5: "#e6e6e3",
  n6: "#ececea",
  n7: "#ffffff",
  b1: "#141517",
  b2: "#45474c",
  b3: "#d9d9d6",
  b4: "#f0f0ee",
  b5: "#f6f6f4",
  b6: "#fbfbfa",
  aa2: "#45474c",
  aa4: "#ececea",
  aa5: "#f4f4f2",
  ab4: "#ececea",
  ab5: "#f4f4f2",
};

export const DARK: ThemeOverrides = {
  n1: "#eeeeec",
  n2: "#a3a6ab",
  n3: "#8a8d93",
  n4: "#45474c",
  n5: "#3a3b40",
  n6: "#2e2f33",
  n7: "#222327",
  b1: "#d4d5d3",
  b2: "#b6b9be",
  b3: "#45474c",
  b4: "#2a2b2f",
  b5: "#303135",
  b6: "#36373c",
  aa2: "#b6b9be",
  aa4: "#34353a",
  aa5: "#2c2d31",
  ab4: "#34353a",
  ab5: "#2c2d31",
};

/**
 * How a diagram is drawn; the child adds the fonts (Geist, the screen's type). Options passed here
 * win over a diagram's own config, so a diagram cannot change the look. The layout engine is left
 * to D2 (dagre, unless the diagram names another), the one a thread that knows D2 expects.
 */
const OPTIONS: CompileOptions = {
  themeID: 0,
  darkThemeID: 200,
  themeOverrides: LIGHT,
  darkThemeOverrides: DARK,
  pad: 24,
  noXMLTag: true,
};

/*
 * D2 runs in a child process (scripts/draw-d2.mjs), not in the server. Its WebAssembly takes about
 * 200 MB while it runs, and a process the server started inside itself would not give all of that
 * back. The child starts on the first diagram and is let go a minute after the last, and its
 * memory goes with it. Drawings are kept (see draw), so it runs only when a diagram is new.
 * A drawing that takes too long is given up, and the child with it.
 */
const IDLE_MS = 60_000;
const TIMEOUT_MS = 15_000;
const SCRIPT = path.join(process.cwd(), "scripts", "draw-d2.mjs");

type Reply = { id: number; svg?: string; error?: string };

/** The child, and the drawings it owes. */
type Drawer = { child: ChildProcess; waiting: Map<number, (reply: Reply) => void>; idle: ReturnType<typeof setTimeout> | null };

let drawer: Drawer | null = null;
let nextId = 0;

function startDrawer(): Drawer {
  const child = fork(/* turbopackIgnore: true */ SCRIPT, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const self: Drawer = { child, waiting: new Map(), idle: null };
  child.on("message", (reply: Reply) => {
    const done = self.waiting.get(reply.id);
    self.waiting.delete(reply.id);
    done?.(reply);
  });
  const gone = (why: string) => {
    if (drawer === self) drawer = null;
    if (self.idle) clearTimeout(self.idle);
    for (const [id, done] of self.waiting) done({ id, error: why });
    self.waiting.clear();
  };
  child.on("error", (error) => gone(`the drawing process failed: ${error.message}`));
  child.on("exit", (code, signal) => gone(`the drawing process stopped (${signal ?? `code ${code}`})`));
  return self;
}

/** Sends one source to the child and waits for its answer. */
function ask(source: string, options: CompileOptions): Promise<Reply> {
  drawer ??= startDrawer();
  const self = drawer;
  if (self.idle) clearTimeout(self.idle);
  self.idle = null;
  // While it owes a drawing, the child keeps the server's process running; idle, it does not.
  self.child.ref();
  self.child.channel?.ref?.();
  const id = nextId++;
  return new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => {
      self.waiting.delete(id);
      resolve({ id, error: TIMED_OUT });
      // Whatever it was stuck on, a fresh child starts on the next diagram.
      if (drawer === self) drawer = null;
      self.child.kill();
    }, TIMEOUT_MS);
    self.waiting.set(id, (reply) => {
      clearTimeout(timer);
      resolve(reply);
      if (self.waiting.size === 0 && drawer === self) {
        self.idle = setTimeout(() => {
          if (self.waiting.size > 0) return;
          if (drawer === self) drawer = null;
          // Disconnecting tells the child to finish and exit.
          if (self.child.connected) self.child.disconnect();
        }, IDLE_MS);
        self.idle.unref?.();
        self.child.unref();
        self.child.channel?.unref?.();
      }
    });
    self.child.send({ id, source, options }, (error) => {
      if (error) self.waiting.get(id)?.({ id, error: `the drawing process could not be reached: ${error.message}` });
    });
  });
}

const TIMED_OUT = `It took longer than ${TIMEOUT_MS / 1000} seconds to draw.`;

/**
 * The problems in a source D2 refused. D2 rejects with a JSON list of errors, each with a message
 * like "index:3:7: connection missing destination". Anything else is not about the source.
 */
export function sourceProblems(message: string): Problem[] | null {
  let list: unknown;
  try {
    list = JSON.parse(message);
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length === 0) return null;
  const problems: Problem[] = [];
  for (const entry of list) {
    const text = typeof entry?.errmsg === "string" ? entry.errmsg : null;
    if (!text) return null;
    const match = /^[^:\s]*:(\d+):\d+:\s*([\s\S]*)$/.exec(text);
    problems.push(match ? { line: Number(match[1]), message: match[2].trim() } : { message: text.trim() });
  }
  return problems;
}

/** The SVG's natural size, from the viewBox D2 gives the outer element. */
export function svgSize(svg: string): { width: number; height: number } | null {
  const match = /<svg\b[^>]*\bviewBox="([-\d.]+)\s+([-\d.]+)\s+([\d.]+)\s+([\d.]+)"/.exec(svg);
  if (!match) return null;
  const width = Math.ceil(Number(match[3]));
  const height = Math.ceil(Number(match[4]));
  return width > 0 && height > 0 ? { width, height } : null;
}

async function render(source: string): Promise<Drawing> {
  const reply = await ask(source, OPTIONS);
  if (reply.svg !== undefined) {
    const size = svgSize(reply.svg);
    if (!size) return { ok: false, source: false, problems: [{ message: "D2 drew it, but the picture has no size." }] };
    return { ok: true, src: `data:image/svg+xml;base64,${Buffer.from(reply.svg).toString("base64")}`, ...size };
  }
  const message = reply.error ?? "no answer";
  const problems = sourceProblems(message);
  if (problems) return { ok: false, source: true, problems };
  if (message !== TIMED_OUT) console.error("backboard diagrams: D2 failed:", message);
  return { ok: false, source: false, problems: [{ message: message === TIMED_OUT ? message : `D2 failed on Backboard's side: ${message}.` }] };
}

/*
 * Drawings by source. A doc's diagrams are drawn again only when their source changes (or after a
 * restart), so a page view of a doc already seen costs nothing. Only an outcome that will not
 * change is kept: a picture, or a source D2 refused.
 */
const KEPT = 300;
const drawings = new Map<string, Promise<Drawing>>();

/** Draws one diagram from its D2 source. Never rejects. */
export function draw(source: string): Promise<Drawing> {
  const kept = drawings.get(source);
  if (kept) {
    drawings.delete(source);
    drawings.set(source, kept);
    return kept;
  }
  const drawing = render(source);
  drawings.set(source, drawing);
  while (drawings.size > KEPT) drawings.delete(drawings.keys().next().value as string);
  void drawing.then((result) => {
    if (!result.ok && !result.source && drawings.get(source) === drawing) drawings.delete(source);
  });
  return drawing;
}
