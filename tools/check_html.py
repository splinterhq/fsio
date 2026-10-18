#!/usr/bin/env python3
"""Structural checks on the site HTML.

Defaults to the exported tree in dist/ rather than to public/, because public/
is the source: its pages carry `<!--#include nav.html-->` markers, so checking
them raw would silently skip every link and every id in the site furniture —
the exact coverage this file exists to provide. Run `deno task export` first,
or pass a directory explicitly.

Not a full validator — this checks the specific ways a hand-written static site
actually breaks:

  - unbalanced tags
  - duplicate `id` attributes within a page (breaks every #anchor)
  - <img> without alt
  - internal hrefs to an #anchor that no element on the page carries
  - <a target="_blank"> without rel="noopener"
  - a <title> and a meta description on every page
  - headings out of order (an h3 directly after an h1 jumps a level)
  - deprecated presentational attributes

Exits non-zero on any finding.
"""
import os
import re
import sys
from collections import Counter
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, sys.argv[1] if len(sys.argv) > 1 else "dist")

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input",
        "link", "meta", "param", "source", "track", "wbr"}

BAD_ATTRS = {"align", "bgcolor", "border", "cellpadding", "cellspacing",
             "valign", "hspace", "vspace", "nowrap"}


class Doc(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.errors = []
        self.ids = []
        self.ids_seen = Counter()
        self.imgs_no_alt = 0
        self.blank_no_noopener = []
        self.headings = []
        self.title = None
        self.meta_description = None
        self.has_lang = False
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)

        if tag == "html":
            self.has_lang = bool(a.get("lang"))
        if tag == "title":
            self.in_title = True
        if tag == "meta" and a.get("name", "").lower() == "description":
            self.meta_description = a.get("content")

        if "id" in a:
            self.ids_seen[a["id"]] += 1
        if tag == "img" and "alt" not in a:
            self.imgs_no_alt += 1
        if tag == "a" and a.get("target") == "_blank":
            rel = a.get("rel", "")
            if "noopener" not in rel:
                self.blank_no_noopener.append(a.get("href", "?"))

        for k in a:
            if k in BAD_ATTRS:
                self.errors.append(f'presentational attribute {k} on <{tag}>')

        if re.fullmatch(r"h[1-6]", tag):
            self.headings.append(int(tag[1]))

        if tag not in VOID:
            self.stack.append((tag, self.getpos()))

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if tag == "title":
            self.in_title = False
        if not self.stack:
            self.errors.append(f"stray </{tag}>")
            return
        open_tag, pos = self.stack[-1]
        if open_tag == tag:
            self.stack.pop()
        else:
            # Find it deeper; if present, the intervening tags are unclosed.
            for i in range(len(self.stack) - 1, -1, -1):
                if self.stack[i][0] == tag:
                    for t, _ in self.stack[i + 1:]:
                        self.errors.append(f"<{t}> opened at line {_} never closed")
                    del self.stack[i:]
                    return
            self.errors.append(f"stray </{tag}> at line {self.getpos()[0]}")

    def handle_data(self, data):
        if self.in_title and self.title is None and data.strip():
            self.title = data.strip()


def check(path, rel):
    with open(path, encoding="utf-8") as f:
        src = f.read()

    d = Doc()
    d.feed(src)
    d.close()

    for tag, pos in d.stack:
        d.errors.append(f"<{tag}> opened at line {pos[0]} never closed")

    problems = list(d.errors)

    for id_, n in d.ids_seen.items():
        if n > 1:
            problems.append(f'duplicate id="{id_}" ({n}x) — breaks every #anchor to it')

    for href in d.blank_no_noopener:
        problems.append(f'target="_blank" without rel=noopener: {href}')

    if d.imgs_no_alt:
        problems.append(f"{d.imgs_no_alt} <img> without alt")

    if not d.has_lang:
        problems.append("<html> has no lang attribute")

    if not d.title:
        problems.append("no <title>")
    elif len(d.title) > 70:
        problems.append(f"<title> is {len(d.title)} chars (over 70; truncates in results)")

    if not d.meta_description:
        problems.append("no meta description")
    elif len(d.meta_description) > 175:
        problems.append(f"meta description is {len(d.meta_description)} chars (over 175)")

    for h in d.headings:
        pass
    prev = 0
    for h in d.headings:
        if prev and h > prev + 1:
            problems.append(f"heading jumps h{prev} -> h{h}")
        prev = h

    # Anchors
    for href in re.findall(r'href="#([^"]+)"', src):
        if href and href not in d.ids_seen:
            problems.append(f'href="#{href}" has no matching id on this page')

    for p in problems:
        print(f"  {rel}: {p}")
    return len(problems)


def main():
    if not os.path.isdir(PUB):
        print(f"{PUB} does not exist — run `deno task export` first.")
        return 2

    total = 0
    pages = 0
    for dirpath, _, filenames in os.walk(PUB):
        for fn in sorted(filenames):
            if not fn.endswith(".html"):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, PUB)
            pages += 1
            total += check(full, rel)

    print(f"\nscanned {pages} pages, {total} finding(s)")
    return 1 if total else 0


if __name__ == "__main__":
    sys.exit(main())
