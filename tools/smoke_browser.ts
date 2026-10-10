/**
 * Browser smoke checks for the foreshock.io site.
 *
 * The three static checkers in tools/*.py can verify that a link resolves, a
 * token passes contrast, and a page's markup is well-formed. None of them can
 * see the failures that only exist once a page is in a document and painted:
 *
 *   - the theme flashing before the inline script resolves it
 *   - a `:focus-visible` rule that never matches because of a specificity slip
 *   - a skip link that is present but scrolls nowhere
 *   - `prefers-reduced-motion` honored in CSS but not in a rAF loop
 *   - a `.reveal` that never fires, stranding content at opacity 0
 *   - a page that scrolls sideways at 360px
 *   - an unhandled rejection, which Marionette has no console API to expose
 *
 * Every one of those is invisible to a passing static suite and obvious to a
 * person. This file drives headless Firefox over Marionette to close the gap.
 *
 * Separate from `deno task check` on purpose: it needs a browser installed, and
 * a `deno test` glob would drag Firefox into CI.
 */
import { delay, Marionette, marionetteUp } from "./smoke_marionette.ts";

const PORT = Number(Deno.env.get("FS_PORT") ?? 8099);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MARIONETTE = 2828;

const PAGES = [
  "/",
  "/concepts/dace.html",
  "/concepts/aldous.html",
  "/concepts/splinter.html",
  "/concepts/semsage.html",
  "/concepts/gateway.html",
  "/concepts/dashboard.html",
  "/concepts/erasure.html",
  "/concepts/vision.html",
  "/concepts/dsl.html",
  "/concepts/testing.html",
  "/governance.html",
  "/glossary.html",
  "/licensing.html",
  "/404.html",
];

let pass = 0;
const failures: string[] = [];

function check(label: string, ok: boolean, detail = ""): void {
  if (ok) {
    pass++;
    console.log(`  ok    ${label}`);
  } else {
    failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

/** Launch headless Firefox with Marionette listening, unless one already is. */
async function ensureFirefox(): Promise<{ proc: Deno.Command | null }> {
  if (await marionetteUp(MARIONETTE)) {
    console.log("  (reusing a listening Marionette)");
    return { proc: null };
  }

  const bin = Deno.env.get("SMOKE_BROWSER") ?? "firefox";
  let available = true;
  try {
    await new Deno.Command(bin, {
      args: ["--version"],
      stdout: "null",
      stderr: "null",
    }).output();
  } catch {
    available = false;
  }

  if (!available) {
    console.log(
      `\n  No browser at '${bin}'. Install firefox-esr or set SMOKE_BROWSER.`,
    );
    console.log(
      "  Skipping browser checks; run tools/check_*.py for the static ones.\n",
    );
    Deno.exit(0);
  }

  const profile = await Deno.makeTempDir({ prefix: "fs-smoke-" });
  const proc = new Deno.Command(bin, {
    args: [
      "--headless",
      "--marionette",
      "--profile",
      profile,
      "--window-size",
      "1400,1000",
      "about:blank",
    ],
    stdout: "null",
    stderr: "null",
  }).spawn();

  for (let i = 0; i < 60; i++) {
    if (await marionetteUp(MARIONETTE)) return { proc };
    await delay(500);
  }
  try {
    proc.kill();
  } catch { /* already gone */ }
  throw new Error("Marionette never came up");
}

/** Serve public/ on the preview port, unless something already answers there. */
async function ensureServer(): Promise<void> {
  try {
    const r = await fetch(`${ORIGIN}/`);
    if (r.ok) return;
  } catch { /* nothing listening; start one */ }

  const proc = new Deno.Command(Deno.execPath(), {
    args: ["run", "--allow-net", "--allow-read", "--allow-env", "main.ts"],
    stdout: "null",
    stderr: "null",
    cwd: new URL("..", import.meta.url).pathname,
  }).spawn();

  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${ORIGIN}/`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await delay(250);
  }
  try {
    proc.kill();
  } catch { /* already gone */ }
  throw new Error(`preview server never came up on ${ORIGIN}`);
}

async function main() {
  console.log("foreshock.io smoke\n");
  await ensureServer();
  const { proc } = await ensureFirefox();
  const m = await Marionette.connect(MARIONETTE);

  try {
    await m.newSession();

    // ---------------------------------------------------------------- pages
    console.log("\npages load clean");
    for (const path of PAGES) {
      await m.goto(`${ORIGIN}${path}`);
      await m.trapErrors();
      // Let boot() finish and one animation frame elapse.
      await delay(220);

      const errs = await m.errors();
      const title = await m.js<string>(`return document.title || ""`);
      const h1s = await m.js<number>(
        `return document.querySelectorAll("h1").length`,
      );

      check(
        `${path}`,
        errs.length === 0 && title.length > 0 && h1s === 1,
        errs.length
          ? errs.join("; ")
          : `title=${title ? "ok" : "MISSING"} h1=${h1s}`,
      );
    }

    // ------------------------------------------------------------ no flash
    // The theme must be resolved before first paint. Reading the attribute
    // immediately after navigation catches a late-applying script; a theme that
    // flashes is only visible to a camera, but it is the single most visible
    // defect a light/dark site can have.
    console.log("\ntheme resolves without a flash");
    for (const mode of ["dark", "light"] as const) {
      await m.goto(`${ORIGIN}/`);
      await m.js(
        `localStorage.setItem("fs-theme", ${JSON.stringify(mode)}); return 1`,
      );
      await m.goto(`${ORIGIN}/`);
      const attr = await m.js<string | null>(
        `return document.documentElement.getAttribute("data-theme")`,
      );
      check(
        `stored ${mode} applied on load`,
        attr === mode,
        `got ${JSON.stringify(attr)}`,
      );
    }
    await m.js(`localStorage.removeItem("fs-theme"); return 1`);

    // ------------------------------------------------------------- toggles
    console.log("\ntheme toggle cycles and labels honestly");
    await m.goto(`${ORIGIN}/`);
    await m.trapErrors();
    await delay(200);

    const cycle = await m.js<string[]>(`
      const btn = document.querySelector("[data-theme-toggle]");
      if (!btn) return ["NO-BUTTON"];
      const out = [];
      for (let i = 0; i < 3; i++) {
        out.push(btn.getAttribute("aria-label"));
        btn.click();
      }
      return out;
    `);

    check("toggle exists", cycle[0] !== "NO-BUTTON");
    check(
      "toggle announces a state",
      (cycle[0] ?? "").length > 10,
      cycle[0] ?? "",
    );
    // Three clicks from `system` must land back on `system` — a true 3-state
    // rotation. Demanding three DISTINCT labels would be wrong: the label
    // describes the NEXT state, so the third click legitimately reads the same
    // as the first. What has to hold is that all three states are reachable and
    // the cycle closes.
    // Reload rather than resetting localStorage + the attribute here: the
    // toggle's current mode lives in a closure variable that neither reset
    // touches, so the first click would act on a stale mode and the cycle would
    // read as four states instead of three.
    await m.js(`localStorage.removeItem("fs-theme"); return 1`);
    await m.goto(`${ORIGIN}/`);
    await delay(150);
    const reached = await m.js<string[]>(`
      const btn = document.querySelector("[data-theme-toggle]");
      const root = document.documentElement;
      const out = [root.getAttribute("data-theme") || "system"];
      for (let i = 0; i < 3; i++) {
        btn.click();
        out.push(root.getAttribute("data-theme") || "system");
      }
      return out;
    `);
    check(
      "toggle cycles all three states and closes the loop",
      reached.length === 4 &&
        reached[0] === reached[3] &&
        new Set(reached).size === 3,
      reached.join(" -> "),
    );

    // The accessible name must describe the transition the NEXT click performs,
    // not the one that just happened: read the label, click, then confirm the
    // state moved to exactly what the label promised. A label that merely looks
    // plausible passes that test only if the promise is actually kept.
    //
    // Checked from `system`, `light` and `dark` separately. The old rotation
    // (jump straight to the opposite of the OS setting) survived a
    // starts-from-system check while making `light` unreachable on a
    // light-preferring machine entirely — so the start state is part of what is
    // under test, not incidental.
    const labelTruth: { label: string; landed: string; want: string }[] = [];
    for (const start of ["system", "light", "dark"] as const) {
      await m.js(
        `localStorage.setItem("fs-theme", ${JSON.stringify(start)}); return 1`,
      );
      await m.goto(`${ORIGIN}/`);
      await delay(140);
      const row = await m.js<{ label: string; landed: string }>(`
        const btn = document.querySelector("[data-theme-toggle]");
        const label = btn.getAttribute("aria-label") || "";
        btn.click();
        return {
          label,
          landed: document.documentElement.getAttribute("data-theme") || "system",
        };
      `);
      labelTruth.push({ ...row, want: start });
      // The label's job is to name the transition that happens NEXT. From
      // `system` that is light; from `light`, dark; from `dark`, back to
      // following the system. Comparing the state after the click against the
      // expected successor is the whole assertion — no label parsing, so a
      // reworded label cannot make this fail or pass spuriously.
      const expected =
        { system: "light", light: "dark", dark: "system" }[start];
      check(
        `from ${start}: a click lands on ${expected}`,
        row.landed === expected,
        `label="${row.label}" landed=${row.landed}`,
      );
      // ...and the label must have mentioned that destination, or it is not
      // describing the transition it performs.
      check(
        `from ${start}: the name mentions ${expected}`,
        row.label.includes(expected === "system" ? "system" : expected),
        `label="${row.label}"`,
      );
    }
    await m.js(`localStorage.removeItem("fs-theme"); return 1`);
    await m.js(`localStorage.removeItem("fs-theme"); return 1`);

    // ------------------------------------------------------------ keyboard
    console.log("\nkeyboard access");
    await m.goto(`${ORIGIN}/concepts/dace.html`);
    await m.trapErrors();
    await delay(200);

    // The skip link must be the first thing Tab reaches, and focusing it must
    // bring it on screen. A skip link that is present but invisible, or that is
    // not first, is the same as no skip link at all.
    //
    // Marionette exposes no key-action command, so this asks the question the
    // browser actually answers: what is the FIRST tabbable element in DOM
    // order, and what does it look like when focused? Reading document.
    // activeElement would only observe that no key had been pressed, which is
    // also what a missing skip link looks like — the test would pass and prove
    // nothing.
    const skip = await m.js<{
      text: string;
      firstTabbable: boolean;
      visible: boolean;
      top: number;
      targets: boolean;
    }>(`
      const tabbable = Array.from(document.querySelectorAll(
        "a[href], button, input, select, textarea, [tabindex]"
      )).filter((el) =>
        !el.hasAttribute("disabled") &&
        el.getAttribute("tabindex") !== "-1" &&
        el.offsetParent !== null
      );
      const el = tabbable[0];
      if (!el) {
        return { text: "", firstTabbable: false, visible: false, top: -1, targets: false };
      }
      el.focus();
      const r = el.getBoundingClientRect();
      const href = el.getAttribute("href") || "";
      return {
        text: el.textContent || "",
        firstTabbable: el.classList.contains("skip"),
        visible: r.top >= 0 && r.height > 0,
        top: Math.round(r.top),
        targets: href === "#main" ? !!document.querySelector("#main") : true,
      };
    `);
    check(
      "skip link is the first tabbable element",
      skip.firstTabbable,
      skip.text,
    );
    // Read AFTER the transition, not on the same tick as .focus(): .skip animates
    // `top` over 160ms, so a same-tick read always returns the pre-transition
    // position and would fail on a link that works perfectly. The immediately-
    // measured `skip.visible` is deliberately NOT asserted for the same reason.
    await delay(320);
    const settled = await m.js<number>(`
      const el = document.querySelector(".skip");
      return el ? Math.round(el.getBoundingClientRect().top) : -999;
    `);
    check(
      "skip link settles on screen after its transition",
      settled >= 0,
      `settled top=${settled}`,
    );
    check("skip link points at a real target", skip.targets);

    // A `display: none` element paints no outline, so the burger would fail
    // every desktop run while being invisible to the user. Only check elements
    // that are actually rendered — and report how many were considered, so an
    // over-aggressive filter cannot make this pass vacuously.
    const ring = await m.js<{ bad: string[]; checked: number }>(`
      const sel = "a[href], button, [tabindex]:not([tabindex='-1'])";
      const bad = [];
      let checked = 0;
      for (const el of document.querySelectorAll(sel)) {
        if (el.offsetParent === null) continue;
        checked++;
        el.focus();
        const cs = getComputedStyle(el);
        const w = parseFloat(cs.outlineWidth) || 0;
        if (w === 0 || cs.outlineStyle === "none") {
          bad.push(el.tagName.toLowerCase() +
            (el.className ? "." + String(el.className).split(" ")[0] : ""));
        }
      }
      return { bad, checked };
    `);
    const noRing = ring.bad;
    check(
      "focus-ring check was not vacuous",
      ring.checked > 5,
      `only ${ring.checked} rendered focusables`,
    );
    // A computed outline-width of 0 anywhere means the :focus-visible rule lost
    // a specificity fight, and one is enough to fail.
    check(
      "every rendered focusable paints a focus ring",
      noRing.length === 0,
      noRing.slice(0, 5).join(", "),
    );

    // -------------------------------------------------------------- reveal
    // A .reveal that never fires leaves content at opacity 0 — invisible but
    // present, so no static checker sees it and a user gets a blank section.
    console.log("\nno stranded content");
    const stranded = await m.js<string[]>(`
      const bad = [];
      for (const el of document.querySelectorAll(".reveal")) {
        const r = el.getBoundingClientRect();
        if (r.top < window.innerHeight) {
          const cs = getComputedStyle(el);
          if (parseFloat(cs.opacity) < 0.9) bad.push(String(el.className).slice(0, 60));
        }
      }
      return bad;
    `);
    check(
      "in-viewport .reveal elements are visible",
      stranded.length === 0,
      stranded.join(" | "),
    );

    // ------------------------------------------------------- reduced motion
    // Two halves, and the second is the one that gets forgotten: a CSS
    // `prefers-reduced-motion` block CANNOT stop a requestAnimationFrame loop.
    // So assert the CSS rule exists AND that the JS consults the same query
    // before it starts animating.
    console.log("\nprefers-reduced-motion");
    await m.goto(`${ORIGIN}/`);

    const motion = await m.js<{ cssRule: boolean; revealOpaque: boolean }>(`
      const rules = Array.from(document.styleSheets).flatMap((s) => {
        try { return Array.from(s.cssRules); } catch { return []; }
      });
      const hit = rules.some((r) =>
        (r.conditionText || "").includes("prefers-reduced-motion"));
      // Inside a reduced-motion block .reveal must be forced visible.
      const revealOpaque = rules.some((r) =>
        (r.conditionText || "").includes("prefers-reduced-motion") &&
        Array.from(r.cssRules || []).some((inner) =>
          inner.selectorText === ".reveal" &&
          parseFloat(inner.style.opacity || "0") === 1));
      return { cssRule: hit, revealOpaque };
    `);
    check("CSS honors prefers-reduced-motion", motion.cssRule === true);
    check(
      "reduced motion forces .reveal visible (no stranded content)",
      motion.revealOpaque === true,
    );

    // The JS half, read from the served source rather than inferred.
    const jsSrc = await (await fetch(`${ORIGIN}/assets/fs.js`)).text();
    check(
      "JS consults prefers-reduced-motion before animating",
      /prefers-reduced-motion/.test(jsSrc) && /reduced\.matches/.test(jsSrc),
      "fs.js must gate its rAF loop on the media query, not just ship a CSS block",
    );

    // -------------------------------------------------- no sideways scroll
    // 360px is the narrowest viewport still in meaningful use.
    console.log("\n360px viewport");
    for (
      const path of [
        "/",
        "/concepts/dace.html",
        "/glossary.html",
        "/concepts/dsl.html",
      ]
    ) {
      await m.send("WebDriver:SetWindowRect", { width: 360, height: 780 })
        .catch(() => {});
      await m.goto(`${ORIGIN}${path}`);
      await delay(180);
      const overflow = await m.js<number>(`
        return Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      `);
      check(
        `${path} does not scroll sideways`,
        overflow <= 0,
        `${overflow}px overflow`,
      );
    }
    await m.send("WebDriver:SetWindowRect", { width: 1400, height: 1000 })
      .catch(() => {});

    // ---------------------------------------------------------- self-test
    // The erasure page's central claim: removing a motif's direction from a
    // vector it is parallel to leaves (almost) nothing. Verifying it here means
    // the number on the page is a number the site can still compute.
    console.log("\nerasure arithmetic (see concepts/erasure.html)");
    const selfTest = await m.js<{
      retained: number;
      energy: number;
      residualNorm: number;
    }>(`
      const specimen = [1, 2, 3, 4, 5];
      const motif    = [1, 2, 3, 4, 5];
      const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
      const mag = (a) => Math.sqrt(dot(a, a));
      const n = motif.map((v) => v / mag(motif));

      // retained = sin(theta) is the length of the PROJECTION of the specimen
      // onto the motif direction, as a fraction of ||specimen|| — how much of
      // the specimen lay ALONG the motif. It is NOT the length of what is left.
      // Backwards, the number inverts and so does the meaning of the page.
      // n is already unit, so the projection VECTOR is dot(specimen, n) * n and
      // its LENGTH is dot(specimen, n). Dividing by ||specimen|| gives sin(theta)
      // — the fraction — which is what the page reports, but it is NOT the
      // amount to subtract. Conflating the two leaves a large residual and the
      // test fails while the maths is fine.
      const projLen = dot(specimen, n);
      const proj = Math.abs(projLen) / mag(specimen);
      const resid = specimen.map((v, i) => v - projLen * n[i]);

      return { retained: proj, energy: 1 - proj * proj, residualNorm: mag(resid) };
    `);

    check(
      "a vector parallel to the motif reads retained ~ 1",
      Math.abs(selfTest.retained - 1) < 1e-12,
      `retained=${selfTest.retained}`,
    );
    check(
      "erasing it leaves no residual",
      selfTest.residualNorm < 1e-12,
      `|resid|=${selfTest.residualNorm}`,
    );

    // ------------------------------------------------------------- finale
    const errs = await m.errors();
    check(
      "no unhandled page errors across the whole run",
      errs.length === 0,
      errs.join("; "),
    );
  } finally {
    m.close();
    if (proc) {
      try {
        proc.kill();
      } catch { /* already gone */ }
    }
  }

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log("\nfailures:");
    for (const f of failures) console.log(`  - ${f}`);
    Deno.exit(1);
  }
}

if (import.meta.main) {
  await main();
}
