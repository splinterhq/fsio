// foreshock.io — local preview server.
//
// The site is plain static HTML: every file in public/ is served verbatim, with
// no templating, no build step and no runtime dependency on this server. It
// exists so you can read the pages in a browser before deploying them, and so
// `deno task dev` reloads as you edit.
//
// Nothing here is required in production — any static host will serve public/.

const ROOT = new URL("./public/", import.meta.url);
const PORT = Number(Deno.env.get("FS_PORT") ?? 8099);
const HOST = Deno.env.get("FS_HOST") ?? "127.0.0.1";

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
    // A real 404 page rather than an empty body: the deployed site has one, and
    // a missing local file should read the same way a missing remote one does.
    try {
      const body = await Deno.readFile(new URL("404.html", ROOT));
      return new Response(body, {
        status: 404,
        headers: { "content-type": MIME[".html"] },
      });
    } catch {
      return new Response("404", { status: 404 });
    }
  }
}

Deno.serve(
  { hostname: HOST, port: PORT },
  (req) => serve(new URL(req.url).pathname),
);

if (import.meta.main) {
  console.log(`foreshock.io preview  ->  http://${HOST}:${PORT}/`);
}
