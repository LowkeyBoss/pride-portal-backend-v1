/** Verification scripts can send credentials. Accept only a literal loopback origin,
 * not a remotely resolving DNS name, userinfo, a query token, or an arbitrary URL. */
export function localTestOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("A loopback test origin is required");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("A credential-free loopback test origin is required");
  }
  return url.origin;
}
