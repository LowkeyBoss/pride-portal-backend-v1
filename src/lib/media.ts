/**
 * Cloudinary integration (server-side only).
 *
 * Architecture: the backend NEVER receives media bytes. Authenticated clients
 * request a short-lived signed upload grant from `POST /api/media/sign`,
 * upload directly to Cloudinary, then persist the resulting asset metadata
 * (URL + public ID) through the normal API. The API secret never leaves the
 * server, and stored URLs are validated to be genuine Cloudinary delivery URLs.
 */
import { createHash } from "crypto";
import { ApiError } from "@/lib/errors";
import { requireCloudinary } from "@/lib/env";

export const MEDIA_PURPOSES = ["avatar", "banner", "background", "media"] as const;
export type MediaPurpose = (typeof MEDIA_PURPOSES)[number];

/** Sign upload parameters exactly as Cloudinary's `api_sign_request` does. */
export function signUploadParams(params: Record<string, string>, apiSecret: string): string {
  const payload =
    Object.keys(params)
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join("&") + apiSecret;
  return createHash("sha1").update(payload).digest("hex");
}

export function mediaFolder(purpose: MediaPurpose): string {
  return `pridehaven/${purpose}`;
}

export type UploadGrant = {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  signature: string;
  uploadUrl: string;
};

/** Build a signed direct-upload grant. Throws 503 when Cloudinary is unconfigured. */
export function createUploadGrant(purpose: MediaPurpose): UploadGrant {
  const { cloudName, apiKey, apiSecret } = requireCloudinary();
  const timestamp = Math.floor(Date.now() / 1000);
  const folder = mediaFolder(purpose);
  const signature = signUploadParams({ folder, timestamp: String(timestamp) }, apiSecret);
  return {
    cloudName,
    apiKey,
    timestamp,
    folder,
    signature,
    uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
  };
}

/**
 * Assert that a stored media URL is a genuine HTTPS Cloudinary delivery URL.
 * When a cloud name is configured, the URL must belong to that cloud.
 * The backend never fetches user-supplied URLs — validation is purely lexical.
 */
export function assertCloudinaryUrl(raw: string, field = "`url`"): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ApiError("bad_request", `${field} must be a valid URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw new ApiError("bad_request", "Media URLs must use HTTPS.");
  }
  if (!/(^|\.)res\.cloudinary\.com$/.test(parsed.hostname)) {
    throw new ApiError("bad_request", "Media must be hosted on Cloudinary.");
  }
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  if (cloudName && !parsed.pathname.split("/").includes(cloudName)) {
    throw new ApiError("bad_request", "Media must belong to this portal's Cloudinary cloud.");
  }
  return parsed.toString();
}

/** Validate an optional Cloudinary public ID (path-safe, bounded length). */
export function assertPublicId(raw: string | undefined, field = "`publicId`"): string | null {
  if (raw === undefined) return null;
  if (!/^[A-Za-z0-9_./-]{1,200}$/.test(raw) || raw.includes("..")) {
    throw new ApiError("bad_request", `${field} is not a valid Cloudinary public ID.`);
  }
  return raw;
}
