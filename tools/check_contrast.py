#!/usr/bin/env python3
"""Audit the design system's colour tokens for contrast, in BOTH modes.

Reads the real token values out of assets/fs.css rather than a duplicated list,
so it cannot drift from what the browser renders. The dark block is parsed from
the `[data-theme='dark']` rule; the light block is the base `:root`.

Every text/background pair the stylesheet actually paints is checked. Pairs are
declared here rather than discovered, because deciding that "this token is body
text" is a semantic judgement a script cannot make — and getting it wrong is the
whole failure this tool exists to catch.

Thresholds: 4.5:1 for body text (WCAG AA), 3:1 for large text and UI borders.
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Defaults to the exported tree, like the other two checkers, so one `check`
# run reads one consistent set of files. The CSS is copied verbatim, so this
# reads the same either way.
CSS = os.path.join(
    ROOT, sys.argv[1] if len(sys.argv) > 1 else "dist", "assets", "fs.css"
)

BLOCK = r"\{([^{}]*)\}"


def parse_tokens(css, selector_re):
    """Return the --name: value pairs inside the first rule matching selector_re."""
    for m in re.finditer(r"([^{}]+)" + BLOCK, css):
        # The capture runs from the previous `}` all the way to this `{`, so it
        # carries the tail of whatever came before — a comment banner, blank
        # lines. Only the text after the last comment terminator and the last
        # newline is this rule's own selector. Matching on the raw capture
        # never fires, because the banner is always in there first.
        sel = m.group(1).rsplit("*/", 1)[-1].strip().splitlines()[-1].strip()
        if re.search(selector_re, sel):
            out = {}
            for name, val in re.findall(r"(--[\w-]+)\s*:\s*([^;]+);", m.group(2)):
                out[name] = val.strip()
            return out
    return {}


def resolve(value, tokens):
    """Resolve a token value to a hex colour, following one level of var()."""
    v = value.strip()
    m = re.match(r"var\(--([\w-]+)\)", v)
    if m:
        v = tokens.get(m.group(1), v)
    return v.strip()


def to_rgb(color):
    color = color.strip()
    if color.startswith("#"):
        h = color[1:]
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        if len(h) >= 6:
            return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
    m = re.match(r"rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)", color)
    if m:
        return tuple(int(float(m.group(i))) for i in (1, 2, 3))
    raise ValueError(f"cannot parse colour {color!r}")


def alpha_of(color):
    m = re.match(r"rgba?\([^)]*?[,/\s]+([\d.]+)\s*\)$", color.strip())
    if m and color.strip().startswith("rgba"):
        return float(m.group(1))
    return 1.0


def flatten(fg, bg):
    """Composite a possibly-translucent foreground onto an opaque background."""
    a = alpha_of(fg)
    f = to_rgb(fg)
    b = to_rgb(bg)
    if a >= 1:
        return f
    return tuple(round(f[i] * a + b[i] * (1 - a)) for i in range(3))


def luminance(rgb):
    def lin(c):
        c = c / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def ratio(fg, bg):
    lf, lb = luminance(flatten(fg, bg)), luminance(to_rgb(bg))
    hi, lo = max(lf, lb), min(lf, lb)
    return (hi + 0.05) / (lo + 0.05)


# (foreground token, background token, minimum ratio, what it is used for)
PAIRS = [
    ("--text",        "--bg",        4.5, "body text on page"),
    ("--text",        "--bg-2",      4.5, "body text on alt surface"),
    ("--text",        "--surface",   4.5, "body text on card"),
    ("--text",        "--surface-2", 4.5, "body text on inset"),
    ("--text",        "--surface-3", 4.5, "body text on deepest inset"),
    ("--muted",       "--bg",        4.5, "lead / secondary text"),
    ("--muted",       "--surface",   4.5, "lead on card"),
    ("--muted",       "--surface-2", 4.5, "lead on inset"),
    ("--muted",       "--surface-3", 4.5, "lead on deepest inset"),
    ("--dim",         "--bg",        4.5, "labels"),
    ("--dim",         "--surface",   4.5, "labels on card"),
    ("--dim",         "--surface-2", 4.5, "labels on inset"),
    ("--dim",         "--surface-3", 4.5, "labels on deepest inset"),
    ("--accent",      "--bg",        4.5, "link text"),
    ("--accent",      "--surface",   4.5, "link on card"),
    ("--accent",      "--surface-2", 4.5, "link on inset"),
    ("--accent",      "--surface-3", 4.5, "link on deepest inset"),
    ("--accent-ink",  "--accent",    4.5, "text on an accent fill (button)"),
    ("--ok",          "--bg",        4.5, "status 'works today'"),
    ("--ok",          "--surface-2", 4.5, "status on inset"),
    ("--warn",        "--bg",        4.5, "status 'roadmap'"),
    ("--warn",        "--surface-2", 4.5, "status on inset"),
    ("--trace",       "--bg",        3.0, "seismograph trace (graphic)"),
    ("--trace",       "--surface-2", 3.0, "trace on inset"),
    # Interactive control boundaries only. --border / --border-strong are
    # decorative hairlines (card edges, table rules, separators) and are
    # deliberately NOT checked: WCAG 1.4.11 exempts purely decorative
    # boundaries, and raising them to 3:1 would make every card look
    # outlined. --border-ui is the token that carries the requirement, and it
    # is the only border token checked here — because it is the only one whose
    # job is to make a control findable.
    ("--border-ui",    "--bg",        3.0, "control boundary on page"),
    ("--border-ui",    "--surface",   3.0, "control boundary on card"),
    ("--border-ui",    "--surface-2", 3.0, "control boundary on inset"),
    ("--border-ui",    "--surface-3", 3.0, "control boundary on deepest inset"),
]


def audit(mode_label, tokens):
    print(f"\n=== {mode_label} ===")
    fails = 0
    for fg_name, bg_name, minimum, use in PAIRS:
        fg_raw = resolve(tokens.get(fg_name, "?"), tokens)
        bg_raw = resolve(tokens.get(bg_name, "?"), tokens)
        try:
            r = ratio(fg_raw, bg_raw)
        except ValueError as e:
            print(f"  ?? {fg_name} on {bg_name}: {e}")
            fails += 1
            continue
        ok = r >= minimum
        if not ok:
            fails += 1
        mark = "ok  " if ok else "FAIL"
        print(f"  {mark} {r:5.2f}:1  (min {minimum})  {fg_name} on {bg_name} — {use}")
    return fails


def main():
    if not os.path.isfile(CSS):
        print(f"{CSS} does not exist — run `deno task export` first.")
        return 2

    with open(CSS, encoding="utf-8") as f:
        css = f.read()

    light = parse_tokens(css, r"^:root\s*$")
    dark = parse_tokens(css, r"^:root\[data-theme='dark'\]$")

    if not light or not dark:
        print("could not parse both token blocks from fs.css")
        return 2

    fails = audit("LIGHT (base :root)", light)
    fails += audit("DARK ([data-theme='dark'])", dark)

    print()
    if fails:
        print(f"{fails} pair(s) below threshold.")
        return 1
    print(f"All {len(PAIRS)} pairs pass in both modes.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
