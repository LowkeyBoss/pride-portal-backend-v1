import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/errors";
import { assertCloudinaryUrl, assertPublicId, MEDIA_PURPOSES, signUploadParams } from "@/lib/media";

const savedCloud = process.env.CLOUDINARY_CLOUD_NAME;
afterEach(() => {
  if (savedCloud === undefined) delete process.env.CLOUDINARY_CLOUD_NAME;
  else process.env.CLOUDINARY_CLOUD_NAME = savedCloud;
});

describe("signUploadParams", () => {
  it("is deterministic and order-independent", () => {
    const a = signUploadParams({ folder: "pridehaven/avatar", timestamp: "123" }, "secret");
    const b = signUploadParams({ timestamp: "123", folder: "pridehaven/avatar" }, "secret");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{40}$/);
  });

  it("changes when any signed field changes", () => {
    const base = signUploadParams({ folder: "pridehaven/avatar", timestamp: "123" }, "secret");
    expect(signUploadParams({ folder: "pridehaven/other", timestamp: "123" }, "secret")).not.toBe(base);
    expect(signUploadParams({ folder: "pridehaven/avatar", timestamp: "124" }, "secret")).not.toBe(base);
  });
});

describe("media purposes", () => {
  it("covers avatar, banner, background, and media", () => {
    expect([...MEDIA_PURPOSES].sort()).toEqual(["avatar", "background", "banner", "media"]);
  });
});

describe("assertCloudinaryUrl", () => {
  it("accepts genuine Cloudinary delivery URLs", () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    const url = "https://res.cloudinary.com/demo/image/upload/v1/sample.jpg";
    expect(assertCloudinaryUrl(url)).toBe(url);
  });

  it("rejects non-HTTPS, non-Cloudinary, and malformed URLs", () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    expect(() => assertCloudinaryUrl("http://res.cloudinary.com/demo/x.jpg")).toThrow(ApiError);
    expect(() => assertCloudinaryUrl("https://evil.example/x.jpg")).toThrow(ApiError);
    expect(() => assertCloudinaryUrl("https://res.cloudinary.com.evil.example/x.jpg")).toThrow(ApiError);
    expect(() => assertCloudinaryUrl("not a url")).toThrow(ApiError);
  });

  it("pins to the configured cloud when set", () => {
    process.env.CLOUDINARY_CLOUD_NAME = "mycloud";
    expect(() =>
      assertCloudinaryUrl("https://res.cloudinary.com/other/image/upload/x.jpg"),
    ).toThrow(ApiError);
    expect(assertCloudinaryUrl("https://res.cloudinary.com/mycloud/image/upload/x.jpg")).toContain(
      "mycloud",
    );
  });
});

describe("assertPublicId", () => {
  it("accepts safe public ids and rejects traversal", () => {
    expect(assertPublicId("pridehaven/avatar/abc123")).toBe("pridehaven/avatar/abc123");
    expect(assertPublicId(undefined)).toBeNull();
    expect(() => assertPublicId("../escape")).toThrow(ApiError);
    expect(() => assertPublicId("a".repeat(201))).toThrow(ApiError);
  });
});
