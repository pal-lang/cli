/**
 * What a run showed: a pass-through wrapper on `process.stdout.write` and `process.stderr.write`. Every chunk goes to
 * the stream unchanged, with its arguments and its return value; a copy is kept for the command log up to a cap.
 */

/** The bytes of a stream kept whole; past it, the first `HEAD` bytes and the last `TAIL` bytes are kept. */
export const STREAM_CAP = 200 * 1024;
const HEAD_SHARE = 0.75;

/** A stream as the command log stores it. */
export interface StreamRecord {
  /** Exact, whatever is kept. */
  bytes: number;
  lines: number;
  /** As shown, terminal escape codes removed; when cut, the first `kept_head` bytes. */
  text: string;
  /** When cut: the last `kept_tail` bytes, as shown. */
  tail?: string;
  cut: { kept_head: number; kept_tail: number; sha256: string } | null;
}

/** Terminal escape codes: CSI sequences (colour) and OSC sequences (links). */
// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export function withoutEscapes(text: string): string {
  return text.replace(ESCAPES, "");
}

interface Hash { update(data: Uint8Array): Hash; copy(): Hash; digest(encoding: "hex"): string }

export class Captured {
  readonly #cap: number;
  readonly #head: number;
  readonly #tail: number;
  /** Every chunk while the stream is within the cap; once past it, the head. */
  #kept: Buffer[] = [];
  #keptBytes = 0;
  /** Past the cap: the last chunks, at least `#tail` bytes of them. */
  #ring: Buffer[] = [];
  #ringBytes = 0;
  #bytes = 0;
  #newlines = 0;
  #last = 0;
  #hash: Hash | null = null;

  constructor(cap = STREAM_CAP) {
    this.#cap = cap;
    this.#head = Math.floor(cap * HEAD_SHARE);
    this.#tail = cap - this.#head;
  }

  /** One chunk as `write` received it. */
  take(chunk: unknown, encoding?: unknown): void {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk, typeof encoding === "string" && Buffer.isEncoding(encoding) ? encoding : "utf8")
      : chunk instanceof Uint8Array ? Buffer.from(chunk) : null;
    if (!buffer || buffer.length === 0) return;
    this.#bytes += buffer.length;
    for (let at = buffer.indexOf(10); at !== -1; at = buffer.indexOf(10, at + 1)) this.#newlines++;
    this.#last = buffer[buffer.length - 1]!;
    if (this.#hash) {
      this.#hash.update(buffer);
      this.#push(buffer);
      return;
    }
    this.#kept.push(buffer);
    this.#keptBytes += buffer.length;
    if (this.#keptBytes <= this.#cap) return;
    // Past the cap: hash what came so far, keep the head and a ring of the tail.
    const crypto = process.getBuiltinModule("node:crypto") as { createHash(name: string): Hash };
    const all = Buffer.concat(this.#kept);
    this.#hash = crypto.createHash("sha256").update(all);
    this.#kept = [all.subarray(0, this.#head)];
    this.#keptBytes = this.#head;
    this.#push(all.subarray(this.#head));
  }

  #push(buffer: Buffer): void {
    this.#ring.push(buffer);
    this.#ringBytes += buffer.length;
    while (this.#ring.length > 1 && this.#ringBytes - this.#ring[0]!.length >= this.#tail) this.#ringBytes -= this.#ring.shift()!.length;
  }

  record(): StreamRecord {
    const lines = this.#newlines + (this.#bytes > 0 && this.#last !== 10 ? 1 : 0);
    const head = Buffer.concat(this.#kept);
    if (!this.#hash) return { bytes: this.#bytes, lines, text: withoutEscapes(head.toString("utf8")), cut: null };
    const ring = Buffer.concat(this.#ring);
    const tail = ring.subarray(Math.max(0, ring.length - this.#tail));
    const sha256 = this.#hash.copy().digest("hex");
    return { bytes: this.#bytes, lines, text: withoutEscapes(head.toString("utf8")), tail: withoutEscapes(tail.toString("utf8")),
      cut: { kept_head: head.length, kept_tail: tail.length, sha256 } };
  }
}

/** Puts the pass-through wrapper on a stream: the chunk, its arguments and the return value are the stream's own. */
export function capture(stream: NodeJS.WriteStream, into: Captured): void {
  const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
  stream.write = ((chunk: unknown, ...rest: unknown[]) => {
    try {
      into.take(chunk, rest[0]);
    } catch {
      // Logging never reaches the command.
    }
    return write(chunk, ...rest);
  }) as typeof stream.write;
}

/**
 * Wraps `process.stdout` or `process.stderr` when it is first used: a stream no code uses is never opened for the log
 * (opening one costs about a millisecond). Returns whether it was opened, and the stream then.
 */
export function captureWhenOpened(name: "stdout" | "stderr", into: Captured): () => NodeJS.WriteStream | null {
  const descriptor = Object.getOwnPropertyDescriptor(process, name);
  const get = descriptor?.get;
  if (!get || !descriptor.configurable) {
    const stream = process[name];
    capture(stream, into);
    return () => stream;
  }
  let stream: NodeJS.WriteStream | null = null;
  Object.defineProperty(process, name, {
    configurable: true,
    enumerable: descriptor.enumerable ?? true,
    get() {
      if (!stream) {
        stream = get.call(process) as NodeJS.WriteStream;
        capture(stream, into);
      }
      return stream;
    },
  });
  return () => stream;
}
