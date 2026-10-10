/**
 * A very small Marionette client, because Deno ships no WebDriver client and
 * the smoke checks below need exactly one dependency worth having: a real
 * browser.
 *
 * Firefox speaks Marionette on 127.0.0.1:2828: frames are `<byteLen>:<json>`
 * where the json is `[type, msgId, command, params]`. That is the whole
 * protocol surface this file needs.
 *
 * Vendored from semsage's Shunt Studio harness, trimmed to the surface used
 * here. Its reasoning applies unchanged: the static checks in tools/*.py cannot
 * see anything that only goes wrong once the pages are in a document — a
 * selector that matches nothing, a focus ring that never paints, a theme that
 * flashes, a canvas that throws.
 *
 * Not a general-purpose driver. No waits, no element refs, no session juggling.
 */

const COLON = 0x3a; // ':'
const decoder = new TextDecoder();

export class Marionette {
  #sock: Deno.Conn;
  #buf = new Uint8Array(0);
  #id = 0;
  #pending = new Map<number, (v: unknown) => void>();
  #onHandshake: (m: unknown) => void = () => {};

  private constructor(sock: Deno.Conn) {
    this.#sock = sock;
    const stream = sock.readable;
    (async () => {
      try {
        for await (const chunk of stream) this.#feed(chunk);
      } catch {
        // Socket closed under us at teardown. Nothing to report.
      }
    })();
  }

  /** Connect to an already-listening Marionette port, waiting for it to appear. */
  static async connect(port = 2828, tries = 60): Promise<Marionette> {
    let last: unknown;
    for (let i = 0; i < tries; i++) {
      try {
        const m = new Marionette(await Deno.connect({ hostname: "127.0.0.1", port }));
        await m.#awaitHandshake();
        return m;
      } catch (e) {
        last = e;
        await delay(500);
      }
    }
    throw new Error(`marionette never answered on 127.0.0.1:${port}: ${last}`);
  }

  #awaitHandshake(): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("handshake timeout")), 20000);
      this.#onHandshake = (m) => {
        if (m && typeof m === "object" && "marionetteProtocol" in m) {
          clearTimeout(t);
          resolve();
        }
      };
    });
  }

  #feed(chunk: Uint8Array) {
    const merged = new Uint8Array(this.#buf.length + chunk.length);
    merged.set(this.#buf);
    merged.set(chunk, this.#buf.length);
    this.#buf = merged;

    // Frame arithmetic has to stay in BYTES. The length prefix counts bytes,
    // and payloads here contain multi-byte UTF-8 (a button is "⇩ Save block"),
    // so decoding first and indexing the decoded string silently desyncs the
    // stream and then every later reply hangs.
    for (;;) {
      const colon = this.#buf.indexOf(COLON);
      if (colon < 0) return;
      const len = Number(decoder.decode(this.#buf.subarray(0, colon)));
      if (!Number.isFinite(len)) throw new Error("unparseable frame header");
      const start = colon + 1;
      if (this.#buf.length < start + len) return; // frame still arriving
      const payload = decoder.decode(this.#buf.subarray(start, start + len));
      this.#buf = this.#buf.slice(start + len);

      let msg: unknown;
      try {
        msg = JSON.parse(payload);
      } catch {
        continue;
      }
      if (Array.isArray(msg) && msg.length === 4) {
        const [, id, , result] = msg as [number, number, unknown, unknown];
        const done = this.#pending.get(id);
        if (done) {
          this.#pending.delete(id);
          done(result);
        }
      } else {
        this.#onHandshake(msg);
      }
    }
  }

  send(command: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = ++this.#id;
    const body = JSON.stringify([0, id, command, params]);
    const bytes = new TextEncoder().encode(body);
    this.#sock.write(new TextEncoder().encode(`${bytes.length}:`));
    this.#sock.write(bytes);
    return new Promise((resolve, reject) => {
      this.#pending.set(id, (v) => {
        const e = v as { error?: unknown; message?: unknown };
        if (e && typeof e === "object" && "error" in e) {
          reject(new Error(`${command}: ${e.error} ${e.message ?? ""}`));
        } else resolve(v);
      });
      setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`${command} timed out`));
      }, 60000);
    });
  }

  async newSession(): Promise<void> {
    await this.send("WebDriver:NewSession", { capabilities: {} });
    await this.send("WebDriver:SetTimeouts", { script: 20000, page: 45000, implicit: 0 });
  }

  goto(url: string): Promise<unknown> {
    return this.send("WebDriver:Navigate", { url });
  }

  /**
   * Run a script in the page and return its value.
   *
   * Marionette wraps every result in `{value: ...}`. Unwrapping happens here
   * rather than in each caller, because a caller that forgets reads the
   * envelope and concludes the page is empty.
   */
  async js<T = unknown>(script: string, args: unknown[] = []): Promise<T> {
    const r = (await this.send("WebDriver:ExecuteScript", {
      script,
      args,
      sandbox: null,
      newSandbox: false,
    })) as { value?: T };
    return (r.value === undefined ? (r as T) : r.value);
  }

  /**
   * Trap exceptions, rejections, console.error and console.warn in the page so
   * they can be read back at the end. Marionette has no console API, and an
   * unhandled rejection is otherwise invisible — which is exactly how the
   * `host is not defined` bug in the save path survived 55 passing tests.
   */
  trapErrors(): Promise<unknown> {
    return this.js(`
      window.__errs = [];
      if (!window.__trapped) {
        window.__trapped = true;
        addEventListener("error", (e) =>
          window.__errs.push("error: " + (e.message || e.error) +
            " @" + (e.filename || "?") + ":" + (e.lineno || 0)));
        addEventListener("unhandledrejection", (e) =>
          window.__errs.push("rejection: " + (e.reason && e.reason.message || e.reason)));
        for (const level of ["error", "warn"]) {
          const orig = console[level].bind(console);
          console[level] = (...a) => {
            window.__errs.push("console." + level + ": " + a.map(String).join(" "));
            orig(...a);
          };
        }
      }
      return 1;
    `);
  }

  errors(): Promise<string[]> {
    return this.js<string[]>("return window.__errs || []");
  }

  /** Poll until `probe` returns something truthy, or give up. */
  async until(probe: string, label: string, ms = 15000): Promise<void> {
    const deadline = Date.now() + ms;
    for (;;) {
      if (await this.js<boolean>(`return !!(${probe})`)) return;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await delay(150);
    }
  }

  close(): void {
    try {
      this.#sock.close();
    } catch {
      // already gone
    }
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** True when something is already listening on the Marionette port. */
export async function marionetteUp(port = 2828): Promise<boolean> {
  try {
    const c = await Deno.connect({ hostname: "127.0.0.1", port });
    c.close();
    return true;
  } catch {
    return false;
  }
}
