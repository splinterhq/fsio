// Include resolution for the site furniture: nav, footer.
//
// The pages in public/ stay hand-written and stay the source of truth. The
// shared parts live once, in partials/, and reach a page through a one-line
// marker:
//
//     <!--#include nav.html-->
//
// Two callers share this module so a page reads identically everywhere:
// main.ts renders on the way out of the preview server, and tools/export.ts
// renders into the deployable tree. Neither writes back into public/ — there
// is no generated markup in git, only the source of it.

/** Supplies the text of one partial, by file name. */
export type PartialLoader = (name: string) => Promise<string>;

export interface Page {
  /** Path of the page within public/, for error messages: "concepts/dace.html". */
  name: string;
  /** URL the page is being served at: "/concepts/dace.html". */
  url: string;
  /** Raw HTML, straight off disk. */
  src: string;
}

// A marker on a line of its own: <!--#include nav.html-->. Anchored per-line
// so one mentioned inside prose, a code sample or a comment cannot fire by
// accident.
const INCLUDE = /^[ \t]*<!--#include +([A-Za-z0-9._-]+)\s*-->[ \t]*$/gm;

// The same thing, without the syntax. Nothing but a failed substitution should
// ever leave one of these in a page, so finding one afterwards is an error —
// see renderPage.
const ANY_MARKER = /<!--#include/;

// Only the nav marks the current page, and it does so with this exact opening
// tag. Matching on the tag rather than the href alone means a body link that
// happens to point at the current page is never mistaken for a nav item.
const NAV_LINK = /<a class="nav__link" href="([^"]+)">/g;

/**
 * Replace every include marker with its partial.
 *
 * Both failure modes here are loud, on purpose. An unknown or unreadable
 * partial is an error rather than a silently missing nav, and so is a marker
 * that survives the substitution: a typo in one, or a regex that has stopped
 * matching the syntax, both produce a page that looks fine in the tree and
 * ships without a header. A resolver that fails quietly is worse than no
 * resolver at all, because the breakage is invisible until a reader hits it.
 */
export async function renderPage(
  page: Page,
  load: PartialLoader,
): Promise<string> {
  const files = new Map<string, Promise<string>>();

  const text = async (name: string): Promise<string> => {
    let file = files.get(name);
    if (file === undefined) {
      file = load(name);
      files.set(name, file);
    }
    return await file;
  };

  let failed = false;

  // Read every partial the page asks for first, then splice. String.replace has
  // no async callback, so this cannot be one pass — but a page includes at most
  // a couple of parts, and an unreadable one has to fail the whole page anyway.
  const bodies = await Promise.all(
    [...page.src.matchAll(INCLUDE)].map((m) =>
      text(m[1]).catch((err) => {
        failed = true;
        console.error(
          `  ${page.name}: cannot include ${m[1]} — ${err.message}`,
        );
        return "";
      })
    ),
  );

  if (failed) throw new Error(`unresolved include in ${page.name}`);

  let next = 0;
  // The partial's own trailing newline is dropped: the marker's line already
  // ends one, and keeping both leaves a blank line above every footer.
  const out = page.src.replace(
    INCLUDE,
    () => bodies[next++].replace(/\n$/, ""),
  );

  if (ANY_MARKER.test(out)) {
    throw new Error(
      `${page.name}: an include marker survived rendering — ` +
        `check the marker syntax and that partials/ holds the file it names`,
    );
  }

  return markActive(out, page.url);
}

/** URLs that should count as "this page", for the current page's nav item. */
function isCurrent(href: string, url: string): boolean {
  if (href === url) return true;
  // The homepage is served at "/" but lives in the tree as index.html.
  return url === "/" && href === "/index.html";
}

/**
 * Mark the nav item for the page being served.
 *
 * Done here rather than by hand in each partial copy: the pages had drifted to
 * using relative hrefs on some and absolute on others, and .is-active is a
 * detail of "where am I", not of the nav.
 */
function markActive(html: string, url: string): string {
  return html.replace(
    NAV_LINK,
    (tag, href: string) =>
      isCurrent(href, url)
        ? `<a class="nav__link is-active" href="${href}" aria-current="page">`
        : tag,
  );
}
