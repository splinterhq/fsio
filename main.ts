// foreshock.io — local preview server.
//
// The site is plain static HTML: every file in public/ is served verbatim, with
// no build step and no runtime dependency on this server. It exists so you can
// read the pages in a browser before deploying them, and so
// `deno task dev` reloads as you edit.
//
// The one thing that is not verbatim is the site furniture. The nav and footer
// live once, in partials/, and each page carries a `<!--#include nav.html-->`
// marker where they belong; this server splices them in on the way out, so a
// preview is the page a browser will really get. `deno task export` does the
// same thing into dist/ for deployment. Editing public/*.html directly still
// works exactly as before — the includes are an addition, not a migration.
//
// Nothing here is required in production — any static host will serve the
// exported tree.

import { renderPage } from "./tools/render.ts";

const ROOT = new URL("./public/", import.meta.url);
const PARTIALS = new URL("./partials/", import.meta.url);
const PORT = Number(Deno.env.get("FS_PORT") ?? 8099);
const HOST = Deno.env.get("FS_HOST") ?? "127.0.0.1";

/**
 * Read one partial. Read per request rather than cached in a module variable:
 * the whole point of `deno task dev` is that an edit to partials/nav.html is
 * visible on the next reload, and these files are a few kilobytes.
 */
async function loadPartial(name: string): Promise<string> {
  return await Deno.readTextFile(new URL(name, PARTIALS));
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

function mimeOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot === -1
    ? "application/octet-stream"
    : (MIME[path.slice(dot)] ?? "application/octet-stream");
}

/**
 * Serve one page of HTML: the file on disk, with its includes resolved.
 *
 * `path` is the file's location within public/ with no leading slash
 * ("concepts/dace.html"); `url` is the address it was asked for, which is not
 * the same string — one file answers to both `/` and `/index.html`, and the
 * nav marks its active item from the url.
 */
async function serveHtml(path: string, url: string): Promise<Response> {
  const src = await Deno.readTextFile(new URL(path, ROOT));
  const html = await renderPage({ name: path, url, src }, loadPartial);
  return new Response(html, {
    headers: {
      "content-type": MIME[".html"],
      // The preview is a moving target: the HTML, the CSS and the partials all
      // change under you, and a cached page hides the edit you just made.
      "cache-control": "no-store",
    },
  });
}

async function serve(pathname: string): Promise<Response> {
  // Reject traversal before touching the filesystem. `new URL()` already
  // normalises `..` segments, so this is belt-and-braces rather than the
  // primary defence.
  let rel = decodeURIComponent(pathname);
  if (rel.includes("\0")) return new Response("Bad request", { status: 400 });
  if (rel.endsWith("/")) rel += "index.html";

  const file = new URL("." + rel, ROOT);
  if (!file.pathname.startsWith(ROOT.pathname)) {
    return new Response("Bad request", { status: 400 });
  }

  if (rel.endsWith(".html")) {
    try {
      return await serveHtml(rel.slice(1), pathname);
    } catch {
      return notFound();
    }
  }

  try {
    const stat = await Deno.stat(file);
    if (!stat.isFile) throw new TypeError("not a file");
    const body = await Deno.readFile(file);
    return new Response(body, {
      headers: {
        "content-type": mimeOf(file.pathname),
        "cache-control": "no-store",
      },
    });
  } catch {
    return notFound();
  }
}

/** A real 404 page rather than an empty body. */
async function notFound(): Promise<Response> {
  // The deployed site has one, and a missing local file should read the same
  // way a missing remote one does. Rendered with its own url, not the one that
  // was asked for: the nav should not light up a page the reader never reached.
  try {
    const res = await serveHtml("404.html", "/404.html");
    return new Response(res.body, { status: 404, headers: res.headers });
  } catch {
    return new Response("404", { status: 404 });
  }
}

Deno.serve(
  { hostname: HOST, port: PORT },
  (req) => serve(new URL(req.url).pathname),
);

if (import.meta.main) {
  console.log(`foreshock.io preview  ->  http://${HOST}:${PORT}/`);
}
