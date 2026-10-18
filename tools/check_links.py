#!/usr/bin/env python3
"""Verify every internal link and asset reference resolves.

Defaults to the exported tree in dist/ rather than to public/, because public/
is the source: its pages carry `<!--#include nav.html-->` markers, so every
link in the site furniture would go unchecked. Run `deno task export` first,
or pass a directory explicitly.

Exits non-zero on anything broken, so it drops into CI unchanged.

Scope: local hrefs, srcs, and url() references in the stylesheet. External
URLs are collected and reported as a list but never fetched — a build must not
depend on the network, and a link-rot check is a separate job.
"""
import os
import re
import sys
from html.parser import HTMLParser
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, sys.argv[1] if len(sys.argv) > 1 else "dist")

ATTRS = ("href", "src")


class Refs(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []
        self.ids = set()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if "id" in a:
            self.ids.add(a["id"])
        for k in ATTRS:
            if k in a:
                self.refs.append(a[k])


def css_refs(path):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    return re.findall(r"url\(\s*['\"]?([^'\")]+)", text)


def main():
    if not os.path.isdir(PUB):
        print(f"{PUB} does not exist — run `deno task export` first.")
        return 2

    errors = []
    external = set()
    pages = 0
    assets = set()

    for dirpath, _, filenames in os.walk(PUB):
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, PUB)

            if fn.endswith(".html"):
                pages += 1
                p = Refs()
                with open(full, encoding="utf-8") as f:
                    p.feed(f.read())

                for ref in p.refs:
                    if ref.startswith(("http://", "https://", "mailto:", "//", "data:")):
                        if ref.startswith("http"):
                            external.add(ref)
                        continue

                    if ref.startswith("#"):
                        if ref[1:] not in p.ids:
                            errors.append(f"{rel}: anchor {ref} has no target on this page")
                        continue

                    # Root-relative paths are served from public/ by any host.
                    path = unquote(urlparse(ref).path).lstrip("/")
                    target = os.path.join(PUB, path)
                    assets.add(path)

                    if not os.path.exists(target):
                        errors.append(f"{rel}: {ref} -> missing ({path})")

            elif fn.endswith(".css"):
                for ref in css_refs(full):
                    if ref.startswith(("http", "data:", "#")):
                        continue
                    path = unquote(ref)
                    target = os.path.join(os.path.dirname(full), path)
                    assets.add(os.path.relpath(target, PUB))
                    if not os.path.exists(target):
                        errors.append(f"{rel}: url({ref}) -> missing")

    print(f"scanned {pages} pages")
    print(f"internal assets referenced: {len(assets)}")
    print(f"external URLs (not fetched): {len(external)}")

    if errors:
        print(f"\n{len(errors)} broken reference(s):")
        for e in errors:
            print(f"  {e}")
        return 1

    print("\nOK — every internal reference resolves")
    return 0


if __name__ == "__main__":
    sys.exit(main())
