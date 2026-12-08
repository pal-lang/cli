/**
 * Request and correlation ids. A request id (`rid`) names one trigger: in the command log, one run of pal-cli. A
 * correlation id (`corr`) names a flow: it is the request id of the request that started the flow, so a request that
 * starts one has `corr` equal to its own `rid`. Both are ULIDs made by the same generator as the hub contract's ids.
 * An id taken from outside (an environment variable) is a label only: it grants nothing and never names a file.
 */
import { ulid } from "@pal-lang/sdk/hub";

/** Which rule bound a record's correlation id (the first that applies, in this order). */
export type CorrBy = "named" | "flag" | "env" | "active" | "own";

/** The ids every record carries. */
export interface Trace {
  rid: string;
  corr: string;
  corrBy: CorrBy;
  /** The request that caused this one, when one is known (`PAL_PARENT_REQUEST_ID` for a command run). */
  parent: string | null;
  /** The command as the parser resolved it (`hub task`), once known. */
  command?: string | null;
}

/** A new request id. */
export function newRid(): string {
  return ulid();
}

/** An id from outside is used only in this shape: 8 to 64 letters, digits, `_` or `-`. */
export function wellFormed(id: unknown): id is string {
  return typeof id === "string" && /^[0-9A-Za-z_-]{8,64}$/.test(id);
}

let current: Trace | null = null;

/** The ids of the run in progress in this process; `null` when no run is logged (a test calling a command directly). */
export function currentTrace(): Trace | null {
  return current;
}

export function setCurrentTrace(trace: Trace | null): void {
  current = trace;
}
