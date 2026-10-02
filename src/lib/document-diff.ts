export type DiffLine = { kind: "added" | "removed" | "same"; text: string };

/** Bounded line diff. For very large files, emits a valid delete/add diff without quadratic work. */
export function lineDiff(fromText: string, toText: string): { lines: DiffLine[]; added: number; removed: number } {
  const from = fromText.split(/\r?\n/);
  const to = toText.split(/\r?\n/);
  if (from.length > 500 || to.length > 500) {
    return {
      lines: [
        ...from.map((text) => ({ kind: "removed" as const, text })),
        ...to.map((text) => ({ kind: "added" as const, text })),
      ],
      added: to.length,
      removed: from.length,
    };
  }

  const columns = to.length + 1;
  const lcs = new Uint16Array((from.length + 1) * columns);
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      const index = i * columns + j;
      lcs[index] = from[i] === to[j]
        ? lcs[(i + 1) * columns + j + 1] + 1
        : Math.max(lcs[(i + 1) * columns + j], lcs[i * columns + j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  while (i < from.length && j < to.length) {
    if (from[i] === to[j]) {
      lines.push({ kind: "same", text: from[i] });
      i++;
      j++;
    } else if (lcs[(i + 1) * columns + j] >= lcs[i * columns + j + 1]) {
      lines.push({ kind: "removed", text: from[i++] });
      removed++;
    } else {
      lines.push({ kind: "added", text: to[j++] });
      added++;
    }
  }
  while (i < from.length) {
    lines.push({ kind: "removed", text: from[i++] });
    removed++;
  }
  while (j < to.length) {
    lines.push({ kind: "added", text: to[j++] });
    added++;
  }
  return { lines, added, removed };
}
