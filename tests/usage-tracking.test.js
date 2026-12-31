"use strict";

const {
  assert, createSharedBrowser, openTab, createFakeDocument, mountFeedSkeleton, createFeedCard,
} = require("./friend-notes-fixture");

const OWNER = "1001";
const DAY = "2026-10-06";
const NEXT = "2026-10-07";
const KEY = "weiboToolkit.usage.v1." + OWNER;
// Local calendar time and explicit timer delivery keep these independent of
// the runner's timezone, current date and scheduling.
function meter(browser = createSharedBrowser(), withFeed = false) {
  const { document, MutationObserver } = createFakeDocument();
  const feed = withFeed ? mountFeedSkeleton(document) : null;
  const timers = new Map();
  const observed = new Set();
  let now = new Date(2026, 9, 6, 23, 59, 45).getTime();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class IntersectionObserver {
    observe(card) { observed.add(card); }
    unobserve(card) { observed.delete(card); }
    disconnect() { observed.clear(); }
  }
  document.visibilityState = "visible";
  document.hasFocus = () => true;
  document.rectFor = () => ({ left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 });
  const tab = openTab(browser, [
    "start: () => { usageEnabledPreference = true; return startUsageTracking(true); }",
    "runUsageHeartbeat", "flushUsageState", "recordQualifiedUsagePost", "ensureUsageCurrentDay",
    "clearUsageStatisticsForOwner", "processUsageIntersections", "installUsageFeedTrackingForRoute",
    "showUsageStatistics", "showCorner: () => { usageCornerPreference = true; syncUsageCorner(); }",
    "disable: () => { usageEnabledPreference = false; stopUsageTracking(); }",
    "enableFiltering: () => { pageCleanupPreferences = { hideLatestRecommended: true }; installLatestFeedRecommendationFilter(); }",
    "extractUsagePostId", "LATEST_RECOMMENDED_HIDDEN_CLASS", "usage: () => usageState",
  ], {
    ownerUid: OWNER,
    context: {
      document, MutationObserver, IntersectionObserver, Date: Clock,
      window: { innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {} },
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
  });
  tab.location.pathname = withFeed ? "/" : "/settings";
  const p = tab.product;
  return {
    p, tab, browser, document, feed, timers, observed,
    advance: (ms) => { now += ms; },
    stored: () => JSON.parse(browser.storage.get(KEY) || "null"),
    async fire(ms) {
      for (const [fn, delay] of [...timers]) {
        if (ms !== delay || !timers.delete(fn)) continue;
        await fn();
      }
    },
  };
}

async function midnight() {
  for (const pending of ["seconds", "post", "none"]) {
    const v = meter();
    assert(v.p.start().ok, "meter started");
    v.advance(10000);
    if (pending === "seconds") assert(await v.p.runUsageHeartbeat(), "ten pending seconds");
    if (pending === "post") assert(await v.p.recordQualifiedUsagePost("PostOne"), "one pending post");
    v.advance(10000);
    assert(await v.p.recordQualifiedUsagePost("PostTwo"), pending + " must not stall the new day");
    assert((await v.p.flushUsageState()).ok, "new day saves");
    const state = v.stored();
    assert(state.currentDay.date === NEXT && state.currentDay.uniquePostIds.join() === "PostTwo",
      "yesterday's posts do not spill into today");
    const archived = state.days[DAY] || { activeSeconds: 0, uniquePosts: 0 };
    assert(archived.activeSeconds === (pending === "seconds" ? 10 : 0) &&
      archived.uniquePosts === (pending === "post" ? 1 : 0), "the old day is archived exactly once");
  }
}

async function midnightDisplay() {
  for (const paused of [false, true]) {
    const v = meter();
    v.p.start();
    await v.p.recordQualifiedUsagePost("OldOne");
    if (paused) {
      await v.p.flushUsageState();
      v.p.disable();
    }
    v.advance(20000);
    v.p.showUsageStatistics();
    const panel = v.document.body.querySelector(".wfr-body");
    assert(panel.querySelector(".wfr-kv-group").textContent.includes("0 条不同微博") &&
      panel.querySelector("details")?.textContent.includes(DAY),
      "today and history change at midnight even before a heartbeat or while tracking is off");
    if (!paused) {
      v.p.showCorner();
      assert(v.document.body.querySelector(".wfr-usage-corner").textContent.endsWith("0 条"),
        "a newly shown corner also uses today's date");
      assert(!v.stored() && v.p.usage().currentDay.date === DAY,
        "rendering must not change the date of unflushed activity");
      await v.p.flushUsageState();
      assert(v.stored().days[DAY].uniquePosts === 1, "the old post still flushes to yesterday");
    }
  }
}

async function localDateBehindStorage() {
  const v = meter();
  const tomorrow = { date: NEXT, activeSeconds: 720, uniquePostIds: ["Later1"] };
  const days = {};
  for (let i = 1; i <= 90; i++) {
    const date = new Date(Date.UTC(2026, 9, 6 - i)).toISOString().slice(0, 10);
    days[date] = { activeSeconds: 60, uniquePosts: 1 };
  }
  v.browser.storage.set(KEY, JSON.stringify({ version: 1, currentDay: tomorrow, days }));
  assert(v.p.start().ok, "a backup from a later local date can start tracking");
  v.p.showUsageStatistics();
  const today = () => v.document.body.querySelector(".wfr-kv-group").textContent;
  assert(today().includes("0 条不同微博"), "a later date is never displayed as today");
  v.advance(5000);
  assert(await v.p.runUsageHeartbeat() && await v.p.recordQualifiedUsagePost("Local1"),
    "the local date can accumulate activity while a later date is stored");
  assert((await v.p.flushUsageState()).ok, "an already full archive accepts a local day");
  await v.p.recordQualifiedUsagePost("Local2");
  await v.p.flushUsageState();
  const stored = v.stored();
  assert(JSON.stringify(stored.currentDay) === JSON.stringify(tomorrow) &&
    stored.days[DAY].activeSeconds === 5 && stored.days[DAY].uniquePosts === 2 &&
    Object.keys(stored.days).length === 90, "local increments preserve the later day and its exact IDs");
  v.p.showUsageStatistics();
  assert(today().includes("2 条不同微博"), "the projected date uses its own count");
  v.advance(12000);
  assert(await v.p.ensureUsageCurrentDay() && v.p.usage().currentDay.uniquePostIds.join() === "Later1",
    "the original IDs return when the clock catches up");
  await v.p.runUsageHeartbeat();
  await v.p.recordQualifiedUsagePost("Later2");
  v.advance(-15000);
  assert(await v.p.ensureUsageCurrentDay(), "a clock rollback can return to a previously archived date");
  assert(v.stored().currentDay.activeSeconds === 732 && v.stored().currentDay.uniquePostIds.join() === "Later1,Later2",
    "unflushed seconds and new IDs stay on their original date across a clock rollback");
  v.p.showUsageStatistics();
  assert(today().includes("2 条不同微博"), "count-only archives survive a second visit");
  const reopened = meter(v.browser);
  reopened.advance(20000);
  assert(reopened.p.start().ok && reopened.p.usage().currentDay.uniquePostIds.join() === "Later1,Later2",
    "both original and newly recorded IDs survive a reload on the stored date");
}

async function reopenedUsagePanel() {
  const a = meter();
  const b = meter(a.browser);
  a.p.start();
  b.p.start();
  b.p.showCorner();
  await a.p.recordQualifiedUsagePost("Shared1");
  await a.p.flushUsageState();
  for (const post of ["Shared1", "Local01"]) await b.p.recordQualifiedUsagePost(post);
  await a.p.recordQualifiedUsagePost("Remote1");
  await a.p.flushUsageState();
  b.p.showUsageStatistics();
  const today = () => b.document.body.querySelector(".wfr-kv-group").textContent;
  assert(today().includes("3 条不同微博") &&
    b.document.body.querySelector(".wfr-usage-corner").textContent.endsWith("3 条") &&
    a.stored().currentDay.uniquePostIds.length === 2,
    "opening the panel combines fresh storage with unflushed local posts without writing");
  b.p.disable();
  await b.p.flushUsageState();
  await a.p.recordQualifiedUsagePost("Remote2");
  await a.p.flushUsageState();
  b.p.showUsageStatistics();
  assert(today().includes("4 条不同微博"), "paused tracking still shows another tab's latest counts");
}

async function unverifiedWriteAcrossTabs() {
  for (const dropped of [false, true]) {
    const a = meter();
    const b = meter(a.browser);
    a.browser.storage.set(KEY, JSON.stringify({
      version: 1, currentDay: { date: DAY, activeSeconds: 10, uniquePostIds: [] }, days: {},
    }));
    a.p.start();
    b.p.start();
    a.advance(10000);
    await a.p.runUsageHeartbeat();
    a.browser.writeBehavior = () => {
      a.browser.failRead = (key) => key === KEY;
      return dropped ? "drop" : undefined;
    };
    assert(!(await a.p.flushUsageState()).ok, "the first write could not be verified");
    a.browser.writeBehavior = a.browser.failRead = null;
    await b.p.recordQualifiedUsagePost("Remote1");
    await b.p.flushUsageState();
    a.p.showUsageStatistics();
    assert(a.p.usage().currentDay.activeSeconds === 20 &&
      a.document.body.querySelector(".wfr-kv-group").textContent.includes("约 0 分钟"),
      "the pending ten seconds are not shown twice after another tab writes");
    a.advance(2000);
    await a.p.runUsageHeartbeat();
    await a.p.flushUsageState();
    assert(a.stored().currentDay.activeSeconds === 22 && a.stored().currentDay.uniquePostIds.join() === "Remote1",
      "another tab's post does not cause a lost acknowledgment to duplicate or drop seconds");
  }
}

async function delayedMidnightFlush() {
  const v = meter();
  v.p.start();
  await v.p.recordQualifiedUsagePost("OldOne");
  let release;
  v.browser.beforeGrant = () => new Promise((resolve) => { release = resolve; });
  const writing = v.p.flushUsageState();
  await new Promise(setImmediate);
  v.advance(10000);
  await v.p.runUsageHeartbeat();
  await v.p.recordQualifiedUsagePost("OldTwo");
  v.advance(10000);
  const reading = v.p.recordQualifiedUsagePost("Today");
  v.browser.beforeGrant = null;
  release();
  assert((await writing).ok && await reading, "the first new-day post waits for the old day");
  await v.p.flushUsageState();
  const state = v.stored();
  assert(state.days[DAY].activeSeconds === 10 && state.days[DAY].uniquePosts === 2 &&
    state.currentDay.activeSeconds === 0 && state.currentDay.uniquePostIds.join() === "Today",
    "activity during the wait belongs to the original day");
}

async function changedOwnerDuringFlush() {
  for (const event of ["post", "heartbeat"]) {
    const v = meter();
    v.p.start();
    await v.p.recordQualifiedUsagePost("OldOne");
    v.advance(20000);
    let release;
    v.browser.beforeGrant = () => new Promise((resolve) => { release = resolve; });
    const recording = event === "post" ? v.p.recordQualifiedUsagePost("OldTab") : v.p.runUsageHeartbeat();
    await new Promise(setImmediate);
    v.tab.ownerUid = "1002";
    v.advance(5000);
    assert(v.p.start().ok, "new account can start tracking");
    v.browser.beforeGrant = null;
    release();
    assert(!await recording, "a suspended " + event + " cannot resume for another account");
    v.advance(5000);
    assert(await v.p.runUsageHeartbeat(), "new account still receives its own heartbeat");
    assert(!v.p.usage().currentDay.uniquePostIds.length && v.p.usage().currentDay.activeSeconds === 5,
      "no post or heartbeat baseline leaks to the new owner");
  }
}

async function writeAcknowledgementLost() {
  const v = meter();
  v.p.start();
  v.advance(10000);
  await v.p.runUsageHeartbeat();
  v.browser.writeBehavior = () => "land-then-throw";
  await v.p.flushUsageState();
  v.browser.writeBehavior = null;
  await v.p.flushUsageState();
  assert(v.stored().currentDay.activeSeconds === 10, "a verified write is not added twice after an error");
}

async function lateTabAndStorageFailure() {
  const v = meter();
  v.p.start();
  v.advance(10000);
  await v.p.runUsageHeartbeat();
  await v.p.recordQualifiedUsagePost("SeenOnce");
  v.advance(10000);
  const today = { date: NEXT, activeSeconds: 60, uniquePostIds: ["Today01"] };
  v.browser.storage.set(KEY, JSON.stringify({
    version: 1, currentDay: today, days: { [DAY]: { activeSeconds: 5, uniquePosts: 1 } },
  }));
  v.browser.writeBehavior = () => "throw";
  assert(!await v.p.ensureUsageCurrentDay(), "failed writes retain pending data");
  v.browser.writeBehavior = null;
  assert(await v.p.ensureUsageCurrentDay(), "recovery resumes after an unavailable store");
  const state = v.stored();
  assert(JSON.stringify(state.currentDay) === JSON.stringify(today), "another tab's new day is not rolled backwards");
  assert(state.days[DAY].activeSeconds === 15 && state.days[DAY].uniquePosts === 1,
    "merge late seconds without double-counting an already archived post");
  await v.p.flushUsageState();
  assert(v.stored().days[DAY].activeSeconds === 15, "no duplicate credit after the retry");
}

async function delayedWriteVerification() {
  for (const dropped of [true, false]) {
    const v = meter();
    v.p.start();
    v.advance(10000);
    await v.p.runUsageHeartbeat();
    await v.p.recordQualifiedUsagePost("Earlier");
    v.browser.writeBehavior = (key) => {
      if (key !== KEY) return;
      v.browser.failRead = (k) => k === KEY;
      return dropped ? "drop" : undefined;
    };
    assert(!(await v.p.flushUsageState()).ok, "a read outage prevents a success claim");
    v.browser.writeBehavior = null;
    v.browser.failRead = null;
    v.advance(2000);
    await v.p.runUsageHeartbeat();
    await v.p.recordQualifiedUsagePost("Later");
    v.advance(5000);
    assert(await v.p.ensureUsageCurrentDay(), "the next locked read resolves the previous write");
    const old = v.stored().days[DAY];
    assert(old.activeSeconds === 12 && old.uniquePosts === 2,
      (dropped ? "missing" : "landed") + " write is reconciled once without losing newer activity");
  }
}

async function failedGenerationReadPreservesPending() {
  const v = meter();
  v.p.start();
  await v.p.recordQualifiedUsagePost("Before");
  const generation = "weiboToolkit.usageGeneration.v1." + OWNER;
  let failOnce = true;
  v.browser.failRead = (key) => {
    if (key !== generation || !v.browser.storage.has(key) || !failOnce) return false;
    failOnce = false;
    return true;
  };
  const cleared = await v.p.clearUsageStatisticsForOwner(OWNER);
  assert(!cleared.ok && !v.browser.storage.has(generation), "a failed generation check must not invalidate old pending data");
  await v.p.flushUsageState();
  assert(v.stored().currentDay.uniquePostIds.join() === "Before", "an aborted clear preserves unflushed activity");
}

async function clearingAndSignOut() {
  const a = meter();
  const b = meter(a.browser);
  const c = meter(a.browser);
  a.p.start();
  b.p.start();
  c.p.start();
  await b.p.recordQualifiedUsagePost("Before");
  await c.p.recordQualifiedUsagePost("Before");
  assert((await a.p.clearUsageStatisticsForOwner(OWNER)).ok, "statistics cleared");
  c.p.showCorner();
  assert(c.document.body.querySelector(".wfr-usage-corner").textContent.endsWith("0 条"),
    "opening the corner after a remote clear discards stale pending posts");
  await b.p.flushUsageState();
  assert(b.stored() === null, "clearing even an empty store invalidates old pending data");
  await b.p.recordQualifiedUsagePost("After");
  await b.p.flushUsageState();
  assert(b.stored().currentDay.uniquePostIds.join() === "After", "post-clear activity remains countable");
  b.tab.ownerUid = null;
  await b.fire(10000);
  assert(!b.timers.size, "sign-out cannot rearm the heartbeat or flush timers");
}

async function lateFeedHost() {
  const v = meter(createSharedBrowser(), true);
  const { body } = v.document;
  body.removeChild(v.feed.homeWrap);
  v.p.enableFiltering();
  v.p.start();
  for (let i = 0; i < 21; i++) await v.fire(250);
  const waiting = v.document.observers.filter((o) => o.targets.has(body));
  assert(waiting.length === 2 && waiting.every((o) => !o.targets.get(body).subtree) &&
    ![...v.timers.values()].includes(250), "both features can wait for a slow page shell without polling its descendants");
  const host = mountFeedSkeleton(v.document);
  const { card } = createFeedCard(v.document, { uid: "2001", bid: "LateCard" });
  host.scroller.append(card);
  for (const watcher of waiting) watcher.callback([{ target: body, addedNodes: [host.homeWrap] }]);
  assert(v.observed.has(card) && v.document.observers.filter((o) => o.targets.has(host.scroller)).length === 2,
    "a late page shell starts both feed filtering and the meter");
}

async function visibleCards() {
  const v = meter(createSharedBrowser(), true);
  const makeCard = (bid) => createFeedCard(v.document, { uid: "2001", bid }).card;
  const visible = makeCard("Visible1");
  const wrapper = v.document.createElement("div");
  wrapper.append(visible.children[0]);
  visible.append(wrapper);
  const hidden = makeCard("Hidden01");
  const late = makeCard("Collapsed");
  hidden.classList.add(v.p.LATEST_RECOMMENDED_HIDDEN_CLASS);
  v.feed.scroller.append(visible, hidden, late);
  v.p.start();
  assert(v.p.extractUsagePostId(visible) === "Visible1", "use the outer header across feed wrappers");
  v.p.processUsageIntersections([visible, hidden, late].map((target) => ({
    target, isIntersecting: true, intersectionRatio: 1,
  })));
  late.classList.add(v.p.LATEST_RECOMMENDED_HIDDEN_CLASS);
  await v.fire(800);
  assert(v.p.usage().currentDay.uniquePostIds.join() === "Visible1",
    "a collapsed card never counts, including one hidden during dwell");
  const observer = v.document.observers.find((o) => o.targets.has(v.feed.scroller));
  assert(observer.targets.get(v.feed.homeWrap)?.childList, "track replacement of the scroller");
  const replacement = v.document.createElement("div");
  replacement.id = "scroller";
  replacement.className = "vue-recycle-scroller";
  const next = makeCard("NextCard");
  replacement.append(next);
  v.feed.homeWrap.removeChild(v.feed.scroller);
  v.feed.homeWrap.append(replacement);
  observer.callback([{ target: v.feed.homeWrap, addedNodes: [replacement] }]);
  await v.fire(0);
  assert(v.observed.has(next) && !v.observed.has(visible), "only new feed cards remain observed");
  const watching = v.document.observers.find((o) => o.targets.has(replacement));
  v.feed.homeWrap.removeChild(replacement);
  watching.callback([{ target: v.feed.homeWrap, removedNodes: [replacement] }]);
  await v.fire(0);
  for (let i = 0; i < 21; i++) await v.fire(250);
  const waiting = v.document.observers.find((o) => o.targets.has(v.feed.homeWrap));
  assert(waiting && !v.observed.size, "a slow remount is watched without retaining old cards");
  v.feed.homeWrap.append(replacement);
  waiting.callback([{ target: v.feed.homeWrap, addedNodes: [replacement] }]);
  await v.fire(0);
  assert(v.observed.has(next), "a scroller that arrives after the initial retries is tracked");
  const moved = v.document.observers.find((o) => o.targets.has(replacement));
  const nested = v.document.createElement("section");
  v.feed.homeWrap.append(nested);
  nested.append(replacement);
  moved.callback([{ target: v.feed.homeWrap, addedNodes: [nested], removedNodes: [replacement] }]);
  await v.fire(0);
  assert(moved.targets.get(nested)?.childList, "the meter follows a moved scroller to its new parent");
}

(async () => {
  await midnight();
  await midnightDisplay();
  await localDateBehindStorage();
  await reopenedUsagePanel();
  await unverifiedWriteAcrossTabs();
  await delayedMidnightFlush();
  await changedOwnerDuringFlush();
  await writeAcknowledgementLost();
  await delayedWriteVerification();
  await lateTabAndStorageFailure();
  await failedGenerationReadPreservesPending();
  await clearingAndSignOut();
  await lateFeedHost();
  await visibleCards();
  console.log("usage rollover, reset and visibility invariants passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
