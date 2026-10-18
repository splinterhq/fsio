// Render the deployable tree.
//
//     deno task export
//
// public/ is the source: hand-written pages, hand-written assets, and one-line
// `<!--#include nav.html-->` markers where the shared furniture goes. This
// walks it and writes a flat copy into dist/ with those markers resolved —
// that directory, not public/, is what you upload to a static host.
//
// Nothing here writes back into public/, so the working tree stays exactly what
// you edited: no generated markup in git, no build artifacts to confuse with
// source. dist/ is gitignored and rebuilt from scratch every run.
//
// The nav's active item is decided per page, from the URL each file is served
// at, so dist/concepts/aldous.html marks Aldous and dist/index.html marks
// nothing.

import { renderPage } from "./render.ts";

const ROOT = new URL("../public/", import.meta.url);
const PARTIALS = new URL("../partials/", import.meta.url);
const OUT = new URL(
  "../" + (Deno.env.get("FS_OUT") ?? "dist") + "/",
  import.meta.url,
);

async function loadPartial(name: string): Promise<string> {
  return await Deno.readTextFile(new URL(name, PARTIALS));
}

/** Every file under ROOT, as paths relative to it, in a stable order. */
async function* walk(rel = ""): AsyncGenerator<string> {
  for await (const entry of Deno.readDir(new URL(rel, ROOT))) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory) yield* walk(path);
    else if (entry.isFile) yield path;
  }
}

async function main() {
  await Deno.remove(OUT, { recursive: true }).catch((err) => {
    if (!(err instanceof Deno.errors.NotFound)) throw err;
  });

  let pages = 0;
  let assets = 0;

  for await (const path of walk()) {
    const dest = new URL(path, OUT);
    await Deno.mkdir(new URL(".", dest), { recursive: true });

    if (!path.endsWith(".html")) {
      await Deno.copyFile(new URL(path, ROOT), dest);
      assets++;
      continue;
    }

    const src = await Deno.readTextFile(new URL(path, ROOT));
    // The url a page is served at: public/index.html is the site root.
    const url = path === "index.html" ? "/" : `/${path}`;
    const html = await renderPage({ name: path, url, src }, loadPartial);
    await Deno.writeTextFile(dest, html);
    pages++;
  }

  const dir = OUT.pathname.replace(/\/$/, "");
  console.log(
    `exported ${pages} page(s) + ${assets} asset(s) to ${dir}/ — upload that`,
  );
}

if (import.meta.main) {
  await main();
}
