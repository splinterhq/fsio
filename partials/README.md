# partials — the site furniture

The nav and the footer. One copy of each, shared by all 16 pages.

## How a page gets them

A page in `public/` carries a one-line marker where the furniture belongs:

```html
<!--#include nav.html-->
<!--#include footer.html-->
```

`tools/render.ts` resolves those. Two callers share it, so a page reads
identically everywhere:

- `main.ts` — the preview server (`deno task dev`) splices them in on the way
  out, so the browser shows the page that will really be deployed
- `tools/export.ts` — `deno task export` writes a rendered copy of the whole
  site into `dist/`, and **`dist/` is what you upload**

`public/` stays the source. Nothing a tool wrote is committed; `dist/` is
gitignored and rebuilt from scratch on every export.

## Editing

Edit `nav.html` or `footer.html`. There is no copy to update anywhere else, and
that is the entire point: the nav used to be pasted into 16 pages and drifted.
By the time this was consolidated, `index.html` had its own brand name and
copyright line, 11 of 16 pages were missing the Research Blog link, and three
pages marked the current nav item with a relative href. One file ends that.

Two rules, because the renderer cannot enforce them for you:

- **Every `href` is root-relative.** `/concepts/dace.html`, never
  `concepts/dace.html`. A relative href resolves differently from a page in
  another directory, and the nav appears on pages at two different depths.
- **Don't mark the current page yourself.** The renderer adds `.is-active` and
  `aria-current="page"` to whichever nav link matches the page's own URL, so
  writing it by hand gets you a page with two active items.

## Adding a page

Write it in `public/` with both markers where the furniture goes, add it to the
nav and/or footer here if it belongs there, and add its URL to
`public/sitemap.xml`. `deno task check` will tell you about anything you
forgot — including, via `tools/strip_furniture.py --check`, if you have
accidentally pasted a nav or footer back into a page by hand.
