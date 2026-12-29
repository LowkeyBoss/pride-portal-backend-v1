import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { browserDom, iconStub, mount, serviceRegistry } from "./helpers/dom.mjs";
import { loader } from "./helpers/load-ts.mjs";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const gif = "https://example.org/account-loop.gif";
const video = "https://example.org/account-film.mp4";

/** Run the real theme, auth, login, public backdrop and dashboard renderer
 * together; only Next routing/icons are stubbed. Route changes keep the root
 * ThemeProvider mounted, exactly as they do in the application. */
function scenario(services, config, initialRoute = "/") {
  let navigate = () => {};
  let dashboardTheme = null;
  const router = { replace: (path) => navigate(path), push: (path) => navigate(path), back() {}, refresh() {} };
  const load = loader({ stubs: {
    "next/navigation": { useRouter: () => router, useSearchParams: () => new URLSearchParams(), usePathname: () => "/dashboard" },
    "next/link": ({ children, ...props }) => React.createElement("a", props, children),
    "lucide-react": iconStub(),
    "@/services": services,
    "@/config/app.config": config,
  } });
  const theme = load("src/providers/theme-provider.tsx");
  const { AuthProvider, useAuth } = load("src/providers/auth-provider.tsx");
  const { ToastProvider } = load("src/components/ui/toast.tsx");
  const { LoginClient } = load("src/app/login-client.tsx");
  const { AmbientBackground } = load("src/components/domain/logo.tsx");
  const { PublicLoginBackground } = load("src/components/domain/public-login-background.tsx");
  const { LOGIN_BACKGROUND } = load("src/config/login-background.ts");

  function Readout() {
    const { appearance } = theme.useTheme();
    return React.createElement("output", { "data-root-appearance": appearance.backgroundId, "data-root-motion": String(appearance.reduceMotion) });
  }
  function Dashboard() {
    const auth = useAuth();
    const currentTheme = theme.useTheme();
    if (auth.status !== "authenticated") return React.createElement("div", { "data-checking": true });
    dashboardTheme = currentTheme;
    return React.createElement("div", { "data-dashboard": true },
      React.createElement(AmbientBackground),
      React.createElement("button", { type: "button", onClick: () => void auth.logout().then(() => router.replace("/")) }, "Sign out"),
    );
  }
  function App() {
    const [route, setRoute] = React.useState(initialRoute);
    navigate = setRoute;
    return React.createElement(theme.ThemeProvider, null,
      React.createElement(ToastProvider, null,
        React.createElement(Readout),
        route === "/" ? React.createElement(AuthProvider, { autoValidate: true }, React.createElement(LoginClient))
          : React.createElement(AuthProvider, { dashboardAppearance: true }, React.createElement(Dashboard)),
      ),
    );
  }
  return { App, load, theme, LOGIN_BACKGROUND, PublicLoginBackground, getDashboardTheme: () => dashboardTheme };
}

function assertPublic(r, dom, loginImages, privateSources) {
  const rootAppearance = r.container.querySelector("[data-root-appearance]");
  if (rootAppearance) {
    assert.equal(rootAppearance.getAttribute("data-root-appearance"), "aurora");
    assert.equal(rootAppearance.getAttribute("data-root-motion"), "false");
  }
  assert.equal(dom.document.documentElement.dataset.reduceMotion, "false");
  assert.equal(dom.document.documentElement.dataset.effects, "enabled");
  assert.equal(dom.document.documentElement.dataset.density, "comfortable");
  const backdrop = r.container.querySelector("[data-public-login-image]");
  assert.ok(backdrop, "the public route renders its configured login image");
  assert.ok(loginImages.includes(backdrop.getAttribute("data-public-login-image")), "the image comes from the public configuration");
  assert.ok(r.container.querySelector("[data-public-login-aurora]"), "public aurora is independently configured");
  for (const source of privateSources) assert.equal(r.html().includes(source), false, `public HTML must not contain ${source}`);
}

async function signIn(r) {
  await r.click(() => [...r.container.querySelectorAll("button")].find((button) => button.textContent === "Fill demo credentials"));
  await r.submit(r.container.querySelector("form"));
  assert.ok(await r.waitFor(() => !!r.container.querySelector("[data-dashboard]")), "login navigates to the authenticated portal");
}

async function signOut(r) {
  await r.click(() => [...r.container.querySelectorAll("button")].find((button) => button.textContent === "Sign out"));
  assert.ok(await r.waitFor(() => !!r.container.querySelector("[data-public-login-image]")), "logout navigates to the public login");
}

test("direct unauthenticated Login/Home and 404 ignore cached account backgrounds in light/dark and normal/reduced motion", async () => {
  const rootLayout = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(rootLayout, /K\.appearance/,
    "the all-routes pre-hydration script must not apply account appearance to public HTML");
  const { services, load: serviceLoad } = serviceRegistry();
  const config = serviceLoad("src/config/app.config.ts");
  for (const [mode, reduced] of [["dark", false], ["light", true]]) {
    const dom = browserDom("https://portal.test/");
    let r;
    let notFound;
    let protectedAttempt;
    let loads = 0;
    try {
      dom.window.localStorage.setItem("ph.theme", mode);
      dom.window.localStorage.setItem("ph.appearance-owner", "PH-0001");
      dom.window.localStorage.setItem("ph.appearance", JSON.stringify({ backgroundId: "custom", backgroundImage: image,
        animatedBackground: { enabled: true, source: "video", mediaUrl: video, fit: "contain", position: "17% 83%" },
        reduceMotion: true, density: "compact", effects: "disabled" }));
      dom.window.matchMedia = (query) => ({ matches: reduced && query === "(prefers-reduced-motion: reduce)", media: query,
        addEventListener() {}, removeEventListener() {} });
      const observed = { ...services, settingsService: { ...services.settingsService, load: async () => { loads++; return null; } } };
      const direct = scenario(observed, config, "/dashboard");
      protectedAttempt = await mount(React.createElement(direct.App), { settleMs: 180, steps: 2 });
      assert.equal(protectedAttempt.container.querySelector("[data-dashboard]"), null, "unauthenticated portal content stays hidden");
      assert.equal(protectedAttempt.html().includes(image) || protectedAttempt.html().includes(video), false);
      assert.equal(loads, 0, "direct unauthenticated portal access never fetches appearance");
      await protectedAttempt.unmount();
      protectedAttempt = null;
      const app = scenario(observed, config);
      r = await mount(React.createElement(app.App), { settleMs: 300, steps: 3 });
      assertPublic(r, dom, app.LOGIN_BACKGROUND.images, [image, video]);
      assert.equal(loads, 0, "public route never loads account settings, even with a cached owner");
      dom.window.dispatchEvent(new dom.window.Event("focus"));
      await r.settle(100, 1);
      assert.equal(loads, 0, "public focus does not request dashboard settings");
      assert.equal(dom.document.documentElement.classList.contains("dark"), mode === "dark");
      assert.ok([...r.container.querySelectorAll("[data-public-login-aurora] span")].every((element) =>
        element.className.includes("motion-reduce:animate-none")), "OS reduced motion can stop the public aurora without account preferences");
      assert.deepEqual(r.errors, []);

      await r.unmount();
      r = null;
      const NotFound = app.load("src/app/not-found.tsx").default;
      notFound = await mount(React.createElement(app.theme.ThemeProvider, null, React.createElement(NotFound)), { settleMs: 150, steps: 2 });
      assertPublic(notFound, dom, app.LOGIN_BACKGROUND.images, [image, video]);
      assert.equal(loads, 0, "404 also uses no account settings");
      assert.deepEqual(notFound.errors, []);
    } finally {
      if (r) await r.unmount();
      if (notFound) await notFound.unmount();
      if (protectedAttempt) await protectedAttempt.unmount();
      dom.restore();
    }
  }
});

test("login/logout cycles keep account library, custom, GIF, video and saved presets off public pages but restore them on the portal and refresh", async () => {
  const dom = browserDom("https://portal.test/");
  const prototype = dom.window.HTMLMediaElement.prototype;
  const play = prototype.play;
  const pause = prototype.pause;
  prototype.play = () => Promise.resolve();
  prototype.pause = () => {};
  const { services, load: serviceLoad } = serviceRegistry();
  const config = serviceLoad("src/config/app.config.ts");
  let loads = 0;
  const observed = { ...services, settingsService: { ...services.settingsService,
    load: async () => { loads++; return services.settingsService.load(); },
  } };
  let app = scenario(observed, config);
  let r;
  try {
    r = await mount(React.createElement(app.App), { settleMs: 180, steps: 2 });
    assertPublic(r, dom, app.LOGIN_BACKGROUND.images, [image, gif, video]);
    assert.equal(loads, 0);
    const { DEFAULT_APPEARANCE } = app.load("src/lib/types.ts");
    const { appearanceForSavedBackground, backgroundEffectsFrom } = app.load("src/lib/background-presets.ts");
    const curated = app.load("src/config/backgrounds.ts").LIBRARY_BACKGROUNDS[0];
    const savedUrl = "https://example.org/my-keepsake.png";
    let saved;
    const cases = [
      { name: "curated", patch: { backgroundId: curated.id, backgroundImage: null, animatedBackground: DEFAULT_APPEARANCE.animatedBackground }, source: curated.image },
      { name: "legacy custom", patch: { backgroundId: "custom", backgroundImage: image, backgroundFit: "contain", backgroundPosition: "25% 75%" }, source: image },
      { name: "GIF", patch: { backgroundId: "aurora", animatedBackground: { enabled: true, source: "gif", mediaUrl: gif, fit: "contain", position: "20% 80%" } }, source: gif },
      { name: "video", patch: { animatedBackground: { enabled: true, source: "video", mediaUrl: video, fit: "contain", position: "17% 83%" } }, source: video },
      { name: "saved preset", patch: null, source: savedUrl },
    ];

    for (const entry of cases) {
      const previousLoads = loads;
      await signIn(r);
      assert.ok(await r.waitFor(() => loads > previousLoads), `account settings load on ${entry.name} login`);
      const currentTheme = app.getDashboardTheme();
      if (entry.name === "saved preset") {
        await act(async () => {
          saved = await services.backgroundsService.create({ name: "My keepsake", kind: "image", mediaUrl: savedUrl,
            fit: "contain", position: "8% 92%", effects: backgroundEffectsFrom(DEFAULT_APPEARANCE) });
        });
        entry.patch = appearanceForSavedBackground(saved, currentTheme.appearance);
      }
      await act(async () => { await currentTheme.saveAppearance({ ...entry.patch,
        selectedBackgroundId: entry.name === "saved preset" ? saved.id : null,
        reduceMotion: false, effects: "enabled",
      }); });
      assert.ok(r.html().includes(entry.source), `${entry.name} appears on the authenticated dashboard`);
      if (entry.name === "legacy custom") {
        const media = r.container.querySelector(`img[src="${image}"]`);
        assert.ok(media.className.includes("object-contain"));
        assert.equal(media.style.objectPosition, "25% 75%");
      }
      if (entry.name === "video") {
        const media = r.container.querySelector("video");
        assert.ok(media.className.includes("object-contain"));
        assert.equal(media.style.objectPosition, "17% 83%");
        await act(async () => { currentTheme.setReduceMotion(true); });
        assert.equal(r.container.querySelector("video")?.autoplay, false, "reduced motion pauses video without erasing its selection");
      }
      if (entry.name === "GIF") {
        await act(async () => { currentTheme.setReduceMotion(true); });
        assert.equal(r.container.querySelector(`img[src="${gif}"]`), null, "reduced motion hides GIFs without erasing their selection");
      }
      const accountSettings = dom.window.localStorage.getItem("ph.user-settings");
      const cache = dom.window.localStorage.getItem("ph.appearance");
      assert.ok(cache, "the dashboard preference stays cached for this account");
      if (entry.name === "curated") assert.equal(JSON.parse(cache).backgroundId, curated.id, "curated choices persist by stable ID, not copied URL");
      else assert.ok(cache.includes(entry.source));
      await signOut(r);
      assertPublic(r, dom, app.LOGIN_BACKGROUND.images, [image, gif, video, curated.image, savedUrl]);
      assert.equal(dom.window.localStorage.getItem("ph.appearance"), cache, "logout does not delete account appearance");
      assert.equal(dom.window.localStorage.getItem("ph.user-settings"), accountSettings, "logout does not delete saved account settings");
      const publicLoads = loads;
      dom.window.dispatchEvent(new dom.window.Event("focus"));
      await r.settle(100, 1);
      assert.equal(loads, publicLoads, "public focus cannot reload account settings after logout");
    }

    // A full refresh on a protected route restores the same saved preset from
    // per-account service storage, with only its owner's cache eligible to flash.
    await signIn(r);
    assert.ok(await r.waitFor(() => r.html().includes(savedUrl)));
    await r.unmount();
    r = null;
    app = scenario(observed, config, "/dashboard");
    r = await mount(React.createElement(app.App), { settleMs: 300, steps: 3 });
    assert.ok(await r.waitFor(() => r.html().includes(savedUrl)), "protected-route refresh restores the saved background");
    assert.equal(dom.window.localStorage.getItem("ph.appearance-owner"), "PH-0001");
    let collection;
    await act(async () => { collection = await services.backgroundsService.list(); });
    assert.ok(collection.some((entry) => entry.id === saved.id), "the preset still exists in the demo persistence service");
    assert.deepEqual(r.errors, []);
  } finally {
    if (r) await r.unmount();
    prototype.play = play;
    prototype.pause = pause;
    dom.restore();
  }
});

test("sign-out clears the rendered appearance before the network finishes and ignores late loads or another user's cache", async () => {
  const dom = browserDom("https://portal.test/");
  const { services, load: serviceLoad } = serviceRegistry();
  const config = serviceLoad("src/config/app.config.ts");
  const pendingLoads = [];
  let releaseLogout;
  const observed = { ...services,
    settingsService: { ...services.settingsService,
      load: () => new Promise((resolve) => { pendingLoads.push(resolve); }),
    },
    authService: { ...services.authService,
      logout: async () => {
        await new Promise((resolve) => { releaseLogout = resolve; });
        await services.authService.logout();
      },
    },
  };
  const app = scenario(observed, config);
  let r;
  try {
    dom.window.localStorage.setItem("ph.appearance-owner", "PH-0002");
    dom.window.localStorage.setItem("ph.appearance", JSON.stringify({ backgroundId: "custom", backgroundImage: video }));
    r = await mount(React.createElement(app.App), { settleMs: 140, steps: 2 });
    await signIn(r);
    assert.ok(await r.waitFor(() => pendingLoads.length === 1));
    assert.equal(r.html().includes(video), false, "another account's cached background is not shown during login");

    await act(async () => { await app.getDashboardTheme().saveAppearance({ backgroundId: "custom", backgroundImage: image,
      reduceMotion: true, density: "compact", effects: "disabled" }); });
    assert.ok(r.html().includes(image));
    assert.equal(dom.document.documentElement.dataset.reduceMotion, "true");
    await act(async () => {
      r.container.querySelector("[data-dashboard] button").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(r.container.querySelector("[data-root-appearance]").getAttribute("data-root-appearance"), "aurora");
    assert.equal(r.html().includes(image), false, "dashboard image is removed before sign-out resolves");
    assert.equal(dom.document.documentElement.dataset.reduceMotion, "false");
    assert.ok(r.container.querySelector("[data-dashboard]"), "network sign-out is still pending");
    await act(async () => { releaseLogout(); });
    assert.ok(await r.waitFor(() => !!r.container.querySelector("[data-public-login-image]")));
    const cached = dom.window.localStorage.getItem("ph.appearance");
    assert.ok(cached.includes(image), "the cached preference was not deleted");
    await act(async () => { pendingLoads[0]({ appearance: { backgroundId: "custom", backgroundImage: video,
      reduceMotion: true, effects: "disabled" } }); });
    assertPublic(r, dom, app.LOGIN_BACKGROUND.images, [image, video]);
    assert.equal(dom.window.localStorage.getItem("ph.appearance"), cached, "late response did not overwrite saved account data");

    // Sign in as a second user. The cache still belongs to the first account;
    // the protected page must wait for the second user's service settings.
    await r.click(() => [...r.container.querySelectorAll("button")].find((button) => button.textContent === "Fill demo credentials"));
    await r.type(r.container.querySelector("#identifier"), "amai");
    await r.submit(r.container.querySelector("form"));
    assert.ok(await r.waitFor(() => pendingLoads.length === 2));
    assert.equal(r.html().includes(image), false, "a new account does not inherit the previous account's cached image");
    await act(async () => { pendingLoads[1](null); });
    assert.equal(r.container.querySelector("[data-root-appearance]").getAttribute("data-root-appearance"), "aurora");
    assert.deepEqual(r.errors, []);
  } finally {
    if (r) await r.unmount();
    dom.restore();
  }
});
