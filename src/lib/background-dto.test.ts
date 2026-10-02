import { describe, expect, it } from "vitest";
import { savedBackgroundDto } from "@/lib/background-dto";

const row = {
  id: "bg-1",
  name: "Aurora",
  kind: "image",
  url: "https://res.cloudinary.com/example/image/upload/aurora.jpg",
  fit: "cover",
  position: "center center",
  effects: { blur: 0, opacity: 0.8 },
  createdAt: new Date("2026-10-01T12:00:00.000Z"),
  updatedAt: new Date("2026-10-01T12:00:00.000Z"),
};

describe("savedBackgroundDto", () => {
  it("returns exactly the saved-background frontend fields", () => {
    expect(savedBackgroundDto(row)).toEqual({
      id: "bg-1",
      name: "Aurora",
      kind: "image",
      mediaUrl: row.url,
      fit: "cover",
      position: "center center",
      effects: { blur: 0, opacity: 0.8 },
      createdAt: "2026-10-01T12:00:00.000Z",
      updatedAt: "2026-10-01T12:00:00.000Z",
    });
  });

  it("rejects invalid persisted rows instead of sending unsupported entities", () => {
    expect(() => savedBackgroundDto({ ...row, kind: "background" })).toThrow(/invalid kind/);
    expect(() => savedBackgroundDto({ ...row, effects: { $set: { x: 1 } } })).toThrow(/invalid effects/);
    expect(() => savedBackgroundDto({ ...row, createdAt: "not a date" })).toThrow(/invalid createdAt/);
  });
});
