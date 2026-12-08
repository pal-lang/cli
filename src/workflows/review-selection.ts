export type SelectionKind = "c" | "w" | "r";

export function reviewSelections(entries: readonly { kind: SelectionKind; digest: string }[]) {
  const ids = [...new Set(entries.map(({ kind, digest }) => `${kind}-${digest}`))].sort();
  const tokens = new Map(ids.map((id, index) => {
    let length = 14;
    while (length < id.length && [ids[index - 1], ids[index + 1]].some((other) => other?.startsWith(id.slice(0, length)))) {
      length += 4;
    }
    return [id, id.slice(0, length)] as const;
  }));
  return {
    display(kind: SelectionKind, digest: string) {
      const selectionId = `${kind}-${digest}`;
      return { selectionId, select: tokens.get(selectionId) ?? selectionId };
    },
    resolve(input: string, kinds: readonly SelectionKind[]) {
      if (/^[a-f0-9]{64}$/.test(input)) return input;
      if (!/^[cwr]-[a-f0-9]{12,64}$/.test(input)) throw new Error("Invalid or stale review selection: the current item ids are listed by review of the same scope with --details (pal-cli review . --details for the workspace).");
      const matches = ids.filter((id) => id.startsWith(input));
      if (matches.length > 1) {
        throw new Error(`Ambiguous review selection. Inspect scoped review and choose ${matches.map((id) => tokens.get(id)).join(", ")}.`);
      }
      const id = matches[0];
      if (id && (id === input || tokens.get(id) === input) && !kinds.includes(id[0] as SelectionKind)) {
        throw new Error(id[0] === "w"
          ? `${input} is a wording: the human agrees to it (approve, with the scope of the review), or refer it with --disposition needs-human-review. preserved and fixed close code items.`
          : `${input} is a code item: close it with --disposition preserved or fixed.`);
      }
      if (!id || (id !== input && tokens.get(id) !== input) || !kinds.includes(id[0] as SelectionKind)) {
        throw new Error("Invalid or stale review selection: the current item ids are listed by review of the same scope with --details (pal-cli review . --details for the workspace).");
      }
      return id.slice(2);
    },
  };
}
