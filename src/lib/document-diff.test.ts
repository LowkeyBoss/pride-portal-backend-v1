import { describe, expect, it } from "vitest";
import { lineDiff } from "@/lib/document-diff";

describe("lineDiff", () => {
  it("reports stable, removed and added lines with consistent statistics", () => {
    expect(lineDiff("one\ntwo\nthree", "one\nnew\nthree\nfour")).toEqual({
      lines: [
        { kind: "same", text: "one" },
        { kind: "removed", text: "two" },
        { kind: "added", text: "new" },
        { kind: "same", text: "three" },
        { kind: "added", text: "four" },
      ],
      added: 2,
      removed: 1,
    });
  });

  it("bounds work for long line lists while preserving a valid diff", () => {
    const result = lineDiff(Array(501).fill("old").join("\n"), "new");
    expect(result.added).toBe(1);
    expect(result.removed).toBe(501);
    expect(result.lines[0]).toEqual({ kind: "removed", text: "old" });
    expect(result.lines.at(-1)).toEqual({ kind: "added", text: "new" });
  });
});
