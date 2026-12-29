/**
 * Staff profile → Applications tab.
 *
 * Regression guard for the infinite loading loop. The loop was a chain:
 * the audited read commits to the demo store → every subscriber re-reads
 * (auth overrides, async cache) → the profile `useAsync` depended on the
 * `can` callback identity (which changed on every commit) → the page blanked to
 * its skeleton → the Applications tab unmounted and remounted → it read the
 * history again → commit. These tests pin the observable behaviour: the tab
 * settles, issue counts stay bounded, and every outcome state renders.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { counting, serviceRegistry } from "./helpers/dom.mjs";
import { renderPortalComponent } from "./helpers/portal-harness.mjs";

const PROFILE_FILE = "src/components/domain/staff-profile-view.tsx";

async function signedInServices() {
  const {services, load} = serviceRegistry();
  await services.authService.login("carlos", load("src/config/app.config.ts").APP_CONFIG.auth.demoPassword, false);
  return services;
}

/** Mounts the profile view with a counting applications service and opens its Applications tab. */
async function openProfile({ staffId, can = () => true, readOnly = false, open = true }) {
  const base = await signedInServices();
  const counts = {};
  const services = { ...base, applicationsService: counting("applications", base.applicationsService, counts) };
  const rendered = await renderPortalComponent(PROFILE_FILE, "StaffProfileView", {
    url: `https://portal.test/dashboard/directory/${staffId}`,
    props: { staffId },
    can,
    readOnly,
    services,
    settleMs: 800,
  });
  const findTab = (label) => [...rendered.container.querySelectorAll("button")].find((button) => (button.textContent ?? "").trim().startsWith(label));
  if (open) {
    const appeared = await rendered.waitFor(() => findTab("Applications"));
    assert.ok(appeared, `the Applications tab must be offered to a permitted viewer (rendered: ${rendered.text().slice(0, 120)})`);
    await rendered.click(() => findTab("Applications"));
    // The panel announces its own pending state with aria-busy; wait for it to settle.
    await rendered.waitFor(() => /Application history/.test(rendered.bodyText()) && !rendered.container.querySelector('[aria-busy="true"]'));
  }
  return { rendered, counts, historyCalls: () => counts["applications.getProfileHistory"] ?? 0 };
}

test("Applications tab settles: bounded reads, no remount loop, records render", async () => {
  const { rendered, counts, historyCalls } = await openProfile({ staffId: "PH-0011" });
  try {
    assert.deepEqual(rendered.errors, []);
    const firstSample = historyCalls();
    assert.ok(firstSample >= 1, "the tab must request the history");
    assert.ok(firstSample <= 3, `the tab must not refetch in a loop (issued ${firstSample} reads)`);

    // Steady state: three more seconds of store commits must not restart the request.
    await rendered.settle(3000, 6);
    assert.equal(historyCalls(), firstSample, "the tab must not re-issue the read once it has settled");
    assert.equal(counts["applications.setPrivacy"] ?? 0, 0, "viewing history must not write anything");

    const text = rendered.bodyText();
    assert.match(text, /Application history/);
    assert.doesNotMatch(text, /Loading application history/, "the loading state must resolve");
    assert.doesNotMatch(text, /data-render-error/);
    // PH-0011 opted in to sharing and has two linked demo responses.
    const list = rendered.container.querySelector('[aria-label*="application history"]');
    assert.ok(list, "the linked responses must render in a labelled list");
    assert.equal(list.getAttribute("aria-label"), "2 application history records");
    assert.match(text, /Accepted/, "each record shows its status");
    assert.match(text, /Events & Programs Crew/, "each record shows its source form");
  } finally {
    await rendered.cleanup();
  }
});

test("Applications tab shows the empty state for a member with no linked responses", async () => {
  const { rendered, historyCalls } = await openProfile({ staffId: "PH-0001" });
  try {
    assert.deepEqual(rendered.errors, []);
    assert.match(rendered.bodyText(), /No linked application history/);
    assert.equal(rendered.bodyText().includes("Loading application history"), false);
    assert.ok(historyCalls() <= 3, "the empty result must not trigger a refetch loop");
  } finally {
    await rendered.cleanup();
  }
});

test("Applications tab explains a privacy refusal instead of loading forever", async () => {
  // The service refuses with the documented privacy code when the profile owner
  // has not opted in and the viewer has no audited bypass permission.
  const base = await signedInServices();
  const counts = {};
  const refused = new Error("This staff member has not enabled application history on their profile.");
  refused.code = "privacy_restricted";
  const services = { ...base, applicationsService: counting("applications", { ...base.applicationsService, getProfileHistory: async () => { throw refused; } }, counts) };
  const rendered = await renderPortalComponent(PROFILE_FILE, "StaffProfileView", { url: "https://portal.test/dashboard/directory/PH-0002", props: { staffId: "PH-0002" }, services, settleMs: 800 });
  try {
    const findTab = () => [...rendered.container.querySelectorAll("button")].find((button) => (button.textContent ?? "").trim().startsWith("Applications"));
    await rendered.waitFor(findTab);
    await rendered.click(findTab);
    await rendered.waitFor(() => /not shared/.test(rendered.bodyText()));
    assert.deepEqual(rendered.errors, []);
    assert.match(rendered.bodyText(), /Application history is not shared/);
    assert.match(rendered.bodyText(), /Recheck access/, "a refusal offers an explicit recheck instead of spinning");
    assert.equal(rendered.bodyText().includes("Loading application history"), false);
    assert.ok((counts["applications.getProfileHistory"] ?? 0) <= 3, "a refused read must settle");
  } finally {
    await rendered.cleanup();
  }
});

test("Impersonation never requests the history and explains why", async () => {
  const { rendered, historyCalls } = await openProfile({ staffId: "PH-0011", readOnly: true });
  try {
    assert.deepEqual(rendered.errors, []);
    assert.equal(historyCalls(), 0, "read-only impersonation must not request response data at all");
    assert.match(rendered.bodyText(), /hidden during impersonation/);
  } finally {
    await rendered.cleanup();
  }
});

test("Reopening the tab after a route change re-reads once and settles", async () => {
  const { rendered, historyCalls } = await openProfile({ staffId: "PH-0009" });
  try {
    assert.deepEqual(rendered.errors, []);
    const settled = historyCalls();
    assert.ok(settled >= 1 && settled <= 3, `first visit must settle (issued ${settled})`);
    const overview = rendered.container.querySelectorAll("button")[0];
    await rendered.click(() => overview);
    await rendered.settle(300, 2);
    const applications = [...rendered.container.querySelectorAll("button")].find((button) => (button.textContent ?? "").trim().startsWith("Applications"));
    await rendered.click(() => applications);
    await rendered.waitFor(() => /Application history/.test(rendered.bodyText()));
    assert.ok(historyCalls() <= 6, `returning to the tab must not loop (issued ${historyCalls()})`);
    assert.match(rendered.bodyText(), /application history/i);
  } finally {
    await rendered.cleanup();
  }
});
