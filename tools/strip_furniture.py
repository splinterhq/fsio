#!/usr/bin/env python3
"""Swap the copy-pasted nav and footer on every page for include markers.

One-time migration, kept in the repo because the check it leaves behind is worth
keeping: it fails if a page ever grows its own <nav class="nav"> or
<footer class="footer"> again. The whole point of partials/ is that there is
one nav; a second one is the drift coming back.

    python3 tools/strip_furniture.py            # rewrite public/*.html
    python3 tools/strip_furniture.py --check    # exit 1 if anything is left
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUB = os.path.join(ROOT, "public")

# The block, from its opening tag to the matching close, whatever it contains.
BLOCKS = [
    ("nav", re.compile(
        r'[ \t]*<nav class="nav" aria-label="Main">.*?</nav>[ \t]*\n',
        re.DOTALL)),
    ("footer", re.compile(
        r'[ \t]*<footer class="footer">.*?</footer>[ \t]*\n',
        re.DOTALL)),
]


def pages():
    for dirpath, _, filenames in os.walk(PUB):
        for fn in sorted(filenames):
            if fn.endswith(".html"):
                full = os.path.join(dirpath, fn)
                yield full, os.path.relpath(full, PUB)


def main():
    check_only = "--check" in sys.argv[1:]
    dirty = []

    for full, rel in pages():
        with open(full, encoding="utf-8") as f:
            src = f.read()

        out = src
        for name, pattern in BLOCKS:
            marker = f"<!--#include {name}.html-->\n"
            out, n = pattern.subn(marker, out)
            if n > 1:
                print(f"  {rel}: {n} <{name}> blocks — expected at most 1")

        if out == src:
            continue
        dirty.append(rel)
        if not check_only:
            with open(full, "w", encoding="utf-8") as f:
                f.write(out)

    if check_only:
        if dirty:
            print(f"{len(dirty)} page(s) still carry their own furniture:")
            for rel in dirty:
                print(f"  {rel}")
            return 1
        print("OK — every page includes partials/")
        return 0

    print(f"rewrote {len(dirty)} page(s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
