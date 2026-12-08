/** Content identities shared by worklists and the project record. No file I/O. */
import { createHash } from "node:crypto";
import type { UnitLine } from "./units.js";

export function contentHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export const intentAcceptId = (slug: string): string => `intent:${slug}`;
export const stageAcceptId = (key: string): string => `stage:${key}`;
export const anchorAcceptId = (file: string, owner: string | null, name: string): string => `anchor:${file}&${owner ?? ""}&${name}`;
export const palAcceptId = (decl: string): string => `pal:${decl}`;
export const textHash = (lines: readonly UnitLine[]): string => contentHash(lines.map((line) => line.text));
