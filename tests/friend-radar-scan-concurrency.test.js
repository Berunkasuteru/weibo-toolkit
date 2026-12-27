"use strict";

const {
  assert, radarKey, followerKey, sessionHomeResponse, createSharedBrowser, openTab, createFakeDocument, findButton,
} = require("./friend-notes-fixture");

const OWNER = "1001";
const SUBJECT = "2001";

const pageResponse = (screenName) => ({
  ok: true,
  status: 200,
  url: "https://weibo.com/ajax/friendships/friends",
  headers: { get: () => "application/json; charset=utf-8" },
  text: async () =>
    JSON.stringify({
      ok: 1,
      users: [
        {
          id: Number(SUBJECT),
          idstr: SUBJECT,
          screen_name: screenName,
          following: true,
          follow_me: false,
          remark: "",
        },
      ],
      total_number: 1,
      previous_cursor: 0,
      next_cursor: 0,
    }),
});

// Existing pagination fixtures model a matching session by default.
// Stale-tab tests below control the page and server accounts independently.
function openScanTab(browser, names, options) {
  const { fetch: list, ...context } = options.context;
  const tab = openTab(browser, names, { ...options, context: {
    ...context,
    fetch: (href, init) => href === "https://weibo.com/"
      ? sessionHomeResponse(tab.ownerUid) : list(href, init),
  } });
  return tab;
}

async function staleTabSession() {
  for (const domain of ["radar", "followers"]) {
    const browser = createSharedBrowser();
    const radar = domain === "radar";
    const key = radar ? radarKey(OWNER) : followerKey(OWNER);
    const pending = "weiboToolkit.followerRemovalPending.v1." + OWNER;
    const guard = "weiboToolkit.followerRemovalGuard.v1." + OWNER;
    const requests = [];
    let session = OWNER;
    let switchDuringList = false;
    const tab = openTab(browser, ["performUpdate", "performFollowerUpdate"], {
      ownerUid: OWNER, context: {
        AbortController,
        setTimeout: (fn, ms) => setTimeout(fn, ms === 500 ? 0 : ms),
        fetch(href, init) {
          if (href === "https://weibo.com/") {
            requests.push("session");
            assert(init.method === "GET" && init.credentials === "same-origin" && init.cache === "no-store" &&
              init.redirect === "manual" && init.signal, "session check is fresh, abortable and cannot follow a redirect");
            return sessionHomeResponse(session);
          }
          const url = new URL(href);
          requests.push("page");
          assert(url.pathname === "/ajax/friendships/friends" && url.searchParams.get("uid") === OWNER,
            "the request must never be retargeted to the other user");
          if (switchDuringList) session = "1002";
          // Both accounts follow the same person. Only the session reveals the switch.
          if (radar || url.searchParams.get("page") === "1") return pageResponse(session === OWNER ? "原昵称" : "新昵称");
          return { ...pageResponse(""), text: async () => JSON.stringify({
            ok: 1, users: [], previous_cursor: 1, next_cursor: 0, next_page: 0, total_number: 1,
          }) };
        },
      },
    });
    const run = () => radar ? tab.product.performUpdate() : tab.product.performFollowerUpdate();
    const baseline = await run();
    assert(baseline.ok && browser.storage.has(key), domain + ": establish a valid snapshot");
    browser.storage.set(pending, JSON.stringify({ schemaVersion: 1, ownerUid: OWNER,
      pending: { "2002": { confirmedAt: Date.now() } } }));
    browser.storage.set(guard, JSON.stringify({ ownerUid: OWNER, uids: ["2003"], capturedAt: new Date().toISOString() }));
    const before = [...browser.storage];
    const writes = browser.writes.length;
    for (const during of [false, true]) {
      requests.length = 0;
      session = during ? OWNER : "1002";
      switchDuringList = during;
      const result = await run();
      assert(!result.ok && result.failureKind === "ACCOUNT_CHANGED_DURING_SCAN" && tab.ownerUid === OWNER,
        domain + ": stale $CONFIG must not authorize a " + (during ? "mid-scan" : "pre-scan") + " account change");
      assert(requests.join() === (during ? radar ? "session,page,session" : "session,page,page,session" : "session"),
        domain + ": verify before collecting and again after the last page");
      assert(browser.writes.length === writes && JSON.stringify([...browser.storage]) === JSON.stringify(before),
        "no snapshots, events or removal markers can change under another session");
    }
  }
}

async function unreadableSession() {
  const home = sessionHomeResponse(OWNER);
  const html = await home.text();
  const withBody = (body) => ({ ...home, text: async () => body });
  const browser = createSharedBrowser();
  let response;
  let pages = 0;
  const tab = openTab(browser, ["performUpdate", "performFollowerUpdate"], {
    ownerUid: OWNER, context: { AbortController, fetch(href) {
      if (href === home.url) return response;
      pages += 1;
      return pageResponse("不能使用旧页面的账号");
    } },
  });
  for (response of [
    { ...home, status: 403, ok: false }, { ...home, redirected: true },
    { ...home, url: "https://other.invalid/" }, { ...home, headers: { get: () => "text/plain" } },
    withBody("<html>登录验证</html>"), withBody(html.replace('"user"', '"other"')),
    withBody(html.replace('"idstr":"1001"', '"idstr":"1002"')),
    withBody(html.replace('"uid":"1001"', '"uid":"1002"')),
    withBody(html.replace('"id":1001', '"id":null')), withBody(html + html),
    withBody(html.replace('"id":1001', '"id":notJSON()')),
    { ...home, text: async () => { throw new Error("failed while reading the body"); } },
  ]) {
    const result = await tab.product.performUpdate();
    assert(!result.ok && !pages && !browser.writes.length, "never accept an unverified session or fall back to the page");
  }
  let checks = 0;
  const after = openTab(browser, ["performFollowerUpdate"], { ownerUid: OWNER, context: {
    AbortController, fetch(href) {
      if (href === home.url) return ++checks === 1 ? home : withBody("<html>访客</html>");
      return { ...pageResponse(""), text: async () => JSON.stringify({
        ok: 1, users: [], previous_cursor: 0, next_cursor: 0, total_number: 0,
      }) };
    },
  } });
  const failed = await after.product.performFollowerUpdate();
  assert(failed.failureKind === "SESSION_UNVERIFIED" && checks === 2 && !browser.writes.length,
    "even a valid zero snapshot requires a verified session at the end");
}

async function cancelSessionCheck() {
  for (const radar of [true, false]) {
    for (const final of [false, true]) {
      const browser = createSharedBrowser();
      const cancel = new AbortController();
      let checks = 0;
      let pages = 0;
      const tab = openTab(browser, ["performUpdate", "performFollowerUpdate"], { ownerUid: OWNER, context: {
        AbortController, fetch(href, init) {
          if (href !== "https://weibo.com/") {
            pages += 1;
            return radar ? pageResponse("取消") : { ...pageResponse(""), text: async () => JSON.stringify({
              ok: 1, users: [], previous_cursor: 0, next_cursor: 0, total_number: 0,
            }) };
          }
          if (++checks === 1 && final) return sessionHomeResponse(OWNER);
          return { ...sessionHomeResponse(OWNER), text: () => new Promise((_, reject) => {
            init.signal.addEventListener("abort", () => reject(new Error("aborted")));
            cancel.abort();
          }) };
        },
      } });
      const args = [() => cancel.signal.aborted, { cancelSignal: cancel.signal }];
      const result = await (radar ? tab.product.performUpdate(null, null, ...args) : tab.product.performFollowerUpdate(null, ...args));
      assert(result.failureKind === (radar ? "RADAR_SCAN_CANCELLED" : "FOLLOWER_SCAN_CANCELLED") &&
        pages === Number(final) && !browser.writes.length, "cancellation during the session read stays a cancellation");
    }
  }
}

async function sessionBetweenStages() {
  const browser = createSharedBrowser();
  const { document, MutationObserver } = createFakeDocument();
  let checks = 0;
  let lists = 0;
  const tab = openTab(browser, ["updateAllNow"], { ownerUid: OWNER, context: {
    AbortController, document, MutationObserver, fetch(href) {
      if (href === "https://weibo.com/") return sessionHomeResponse(++checks <= 2 ? OWNER : "1002");
      lists += 1;
      return pageResponse("已验证的第一步");
    },
  } });
  await tab.product.updateAllNow();
  assert(checks === 3 && lists === 1 && browser.storage.has(radarKey(OWNER)) &&
    !browser.storage.has(followerKey(OWNER)) && document.body.textContent.includes("一键全部更新部分完成") &&
    document.body.textContent.includes("刷新微博"), "stage two cannot borrow stage one's identity");
}

async function automaticSessionCheck() {
  for (const domain of ["friendRadar", "followerSnapshot"]) {
    const browser = createSharedBrowser();
    const radar = domain === "friendRadar";
    const method = radar ? "checkAutomaticUpdate" : "checkAutomaticFollowerUpdate";
    const prefix = "weiboToolkit." + domain;
    browser.storage.set(prefix + ".autoInterval.v1." + OWNER, 24);
    if (radar) browser.storage.set(radarKey(OWNER), JSON.stringify({
      schemaVersion: 1, ownerUid: OWNER, events: [],
      latestSnapshot: {
        capturedAt: "2020-01-01T00:00:00.000Z", reportedTotal: 1, visibleCount: 1, unresolvedRelationCount: 0,
        records: [{ uid: SUBJECT, screenName: "旧记录", following: true, followsMe: false, remark: "" }],
      },
    }));
    let session = "1002";
    let checks = 0;
    let lists = 0;
    const { document, MutationObserver } = createFakeDocument();
    const tab = openTab(browser, [method, "installToolkitLauncher"], { ownerUid: OWNER, context: {
      document, MutationObserver, AbortController, setTimeout: () => 1, clearTimeout() {},
      fetch(href) {
        if (href === "https://weibo.com/") {
          checks += 1;
          return sessionHomeResponse(session);
        }
        lists += 1;
        session = "1002";
        return radar ? pageResponse("新记录") : { ...pageResponse(""), text: async () => JSON.stringify({
          ok: 1, users: [], previous_cursor: 0, next_cursor: 0, total_number: 0,
        }) };
      },
    } });
    const before = browser.storage.get(radar ? radarKey(OWNER) : followerKey(OWNER));
    tab.product.installToolkitLauncher();
    const stale = await tab.product[method]();
    assert(stale.failureKind === "ACCOUNT_CHANGED_DURING_SCAN" && !lists && !browser.writes.length,
      domain + ": a stale page cannot consume the real owner's automatic update cooldown");
    assert(document.body.textContent.includes("刷新微博"), domain + ": a stale tab must tell the user how to recover");
    session = OWNER;
    const changed = await tab.product[method]();
    const attempt = browser.storage.get(prefix + ".autoAttempt.v1." + OWNER);
    const outcome = browser.storage.get(prefix + ".autoOutcome.v1." + OWNER);
    assert(changed.failureKind === "ACCOUNT_CHANGED_DURING_SCAN" && lists === 1 && checks === 3 &&
      browser.storage.get(radar ? radarKey(OWNER) : followerKey(OWNER)) === before &&
      attempt && outcome?.attemptedAt === attempt && outcome.failureKind === changed.failureKind,
      domain + ": a started scan keeps its own failure metadata but cannot overwrite the snapshot");
    const retry = await tab.product[method]();
    assert(retry.reason === "ATTEMPT_COOLDOWN" && checks === 3 && lists === 1, "cooldown still precedes network reads");
  }
}

async function sessionReadTimeout() {
  const browser = createSharedBrowser();
  let expire;
  const tab = openTab(browser, ["performUpdate"], { ownerUid: OWNER, context: {
    AbortController, setTimeout(fn) { expire = fn; return fn; }, clearTimeout() { expire = null; },
    fetch(href, init) {
      assert(href === "https://weibo.com/", "timeout must precede every list request");
      return new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("abort")));
        expire();
      });
    },
  } });
  const result = await tab.product.performUpdate();
  assert(result.reason === "REQUEST_TIMEOUT" && result.requestsMade === 0 && expire === null &&
    !browser.writes.length, "a stalled identity request times out and releases its timer without touching the list");
}

// A tab whose list request is answered only when the test says so.
function openScanningTab(browser) {
  let answer;
  const requested = new Promise((resolve) => {
    answer = resolve;
  });
  let pending;
  const tab = openScanTab(browser, ["performUpdate", "loadState"], {
    ownerUid: OWNER,
    context: {
      AbortController,
      fetch: (_url, init) => {
        requested.started = true;
        return new Promise((resolve, reject) => {
          pending = resolve;
          if (init && init.signal) {
            if (init.signal.aborted) {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
              return;
            }
            init.signal.addEventListener(
              "abort",
              () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              },
              { once: true }
            );
          }
          answer();
        });
      },
    },
  });
  return {
    tab,
    requested,
    respond: (screenName) => pending(pageResponse(screenName)),
  };
}

const storedState = (browser) => JSON.parse(browser.storage.get(radarKey(OWNER)));

function followerScanner(browser, reply) {
  return openScanTab(browser, [
    "performFollowerUpdate", "loadFollowerState", "clearFollowerEvents", "isValidFollowerStoredSnapshot",
    "recordConfirmedFollowerRemoval",
  ], {
    ownerUid: OWNER,
    context: {
      AbortController,
      setTimeout: (fn, ms) => setTimeout(fn, ms === 500 ? 0 : ms),
      fetch: async (url) => ({
        ...pageResponse(""),
        text: async () => JSON.stringify(await reply(Number(new URL(url).searchParams.get("page")))),
      }),
    },
  });
}

function pageLockFallback() {
  const browser = createSharedBrowser();
  browser.locksAvailable = false;
  const lockFrom = (origin) => openTab(browser, ["pageLockManager"], { ownerUid: OWNER, context: {
    window: { location: { origin }, navigator: { locks: browser.lockManager } },
  } }).product.pageLockManager();
  assert(lockFrom("https://weibo.com") === browser.lockManager, "same-origin window locks remain usable through the wrapper");
  assert(lockFrom("https://other.invalid") === null, "a lock from a different origin cannot protect this page");
}

function snapshotWriteReadback() {
  const browser = createSharedBrowser();
  const p = openTab(browser, ["persistState", "persistFollowerState"], { ownerUid: OWNER }).product;
  for (const [key, save] of [[radarKey(OWNER), p.persistState], [followerKey(OWNER), p.persistFollowerState]]) {
    browser.storage.set(key, "old");
    browser.writeBehavior = () => "drop";
    const dropped = save(OWNER, { test: true }, "old");
    assert(!dropped.ok && dropped.failureKind === "PERSISTENCE_ERROR" && dropped.unchanged &&
      browser.storage.get(key) === "old", "a silently dropped write is a verified storage failure");
    browser.writeBehavior = () => {
      browser.storage.set(key, "newer");
      return "drop";
    };
    const raced = save(OWNER, { test: true }, "old");
    assert(!raced.ok && raced.failureKind === "CONCURRENT_MODIFICATION" && browser.storage.get(key) === "newer",
      "a different readback still signals a concurrent edit");
  }
}

async function zeroFollowerEvidence() {
  const browser = createSharedBrowser();
  const empty = { ok: 1, users: [], previous_cursor: 0, next_cursor: 0, total_number: 0 };
  let data = empty;
  const { product: p } = followerScanner(browser, () => data);
  const result = await p.performFollowerUpdate();
  assert(result.ok && result.baselineCreated && result.requestsMade === 1 &&
    result.snapshot.uniqueRecordCount === 0 && p.loadFollowerState(OWNER).ok,
    "an explicit zero with terminal cursors is a usable empty baseline");
  const original = browser.storage.get(followerKey(OWNER));
  for (const change of [{ total_number: undefined }, { total_number: 5 }, { followers_count: 2 },
    { previous_cursor: 1 }, { next_cursor: 1 }, { next_page: 2 }, { display_total_number: "bad" }, { has_filtered_fans: true },
    { has_filtered_fans: 1 }, { use_sink_stragety: "true" }]) {
    data = { ...empty, ...change };
    assert(!(await p.performFollowerUpdate()).ok && browser.storage.get(followerKey(OWNER)) === original,
      "a contradictory or unexplained empty page cannot replace the baseline");
  }
  const invalid = JSON.parse(original).latestSnapshot;
  invalid.totalNumber = null;
  assert(!p.isValidFollowerStoredSnapshot(invalid), "a backup needs the same zero evidence");
}

async function followerEventEditDuringScan() {
  const browser = createSharedBrowser();
  let duringRequest;
  let fan = 2001;
  const { product: p } = followerScanner(browser, async (page) => {
    if (page === 1 && duringRequest) await duringRequest();
    const flags = { ok: 1, has_filtered_fans: false, use_sink_stragety: false };
    if (fan === null) return { ...flags, users: [], previous_cursor: 0, next_cursor: 0, total_number: 0 };
    return page === 1
      ? { ...flags, users: [{ id: fan, idstr: String(fan) }], previous_cursor: 0, next_cursor: 1 }
      : { ...flags, users: [], previous_cursor: 1, next_cursor: 0 };
  });
  assert((await p.performFollowerUpdate()).ok, "baseline");
  fan = 2002;
  const second = await p.performFollowerUpdate();
  assert(second.ok && second.newEvents.length === 2, "events to clear");
  duringRequest = () => p.clearFollowerEvents(OWNER, second.newEvents.map((event) => event.id));
  fan = 2003;
  const third = await p.performFollowerUpdate();
  assert(third.ok && p.loadFollowerState(OWNER).state.events.length === 2,
    "clearing old events does not cancel the scan or resurrect the cleared entries");
  const key = followerKey(OWNER);
  duringRequest = () => {
    const changed = JSON.parse(browser.storage.get(key));
    changed.latestSnapshot.records[0].screenName = "concurrent";
    browser.storage.set(key, JSON.stringify(changed));
  };
  const conflict = await p.performFollowerUpdate();
  assert(conflict.failureKind === "CONCURRENT_MODIFICATION" && browser.storage.get(key).includes("concurrent"),
    "replacing snapshot content still cancels the stale scan");
  duringRequest = null;
  await p.recordConfirmedFollowerRemoval(OWNER, "2003", Date.now());
  fan = null;
  const last = await p.performFollowerUpdate();
  assert(last.ok && last.newEvents.length === 0 && !browser.storage.has("weiboToolkit.followerRemovalPending.v1." + OWNER),
    "removing the last fan consumes confirmation without an invented disappearance event");
}

async function manualAndAutomaticShareLock() {
  for (const operation of ["updateNow", "updateFollowersNow", "updateAllNow"]) {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    let release;
    const started = new Promise((resolve) => {
      release = { signal: resolve };
    });
    const a = openScanTab(browser, [operation], { ownerUid: OWNER, context: {
      document, MutationObserver, AbortController,
      fetch: () => new Promise((resolve, reject) => { release.finish = reject; release.signal(); }),
    } });
    browser.storage.set("weiboToolkit.followerSnapshot.autoInterval.v1." + OWNER, 24);
    const b = openTab(browser, ["checkAutomaticFollowerUpdate"], { ownerUid: OWNER, context: { AbortController } });
    const manual = a.product[operation]();
    await started;
    const result = await b.product.checkAutomaticFollowerUpdate();
    release.finish(new Error("simulated request failure"));
    await manual;
    assert(result.reason === "LOCK_NOT_ACQUIRED" && browser.fetchCalls === 0 &&
      !browser.storage.has("weiboToolkit.followerSnapshot.autoAttempt.v1." + OWNER),
      operation + " prevents a second tab from starting or recording an automatic scan");
  }
}

async function automaticProgressIsOwnerScoped() {
  for (const domain of ["friendRadar", "followerSnapshot"]) {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    const radar = domain === "friendRadar";
    const p = radar ? "checkAutomaticUpdate" : "checkAutomaticFollowerUpdate";
    browser.storage.set("weiboToolkit." + domain + ".autoInterval.v1." + OWNER, 24);
    if (radar) browser.storage.set(radarKey(OWNER), JSON.stringify({
      schemaVersion: 1, ownerUid: OWNER, events: [],
      latestSnapshot: {
        capturedAt: "2020-01-01T00:00:00.000Z", reportedTotal: 1, visibleCount: 1, unresolvedRelationCount: 0,
        records: [{ uid: SUBJECT, screenName: "旧记录", following: true, followsMe: false, remark: "" }],
      },
    }));
    let finish;
    const tab = openScanTab(browser, ["installToolkitLauncher", "showToolkitHome", p], {
      ownerUid: OWNER, context: {
        document, MutationObserver, AbortController, setTimeout: () => 1, clearTimeout() {},
        fetch: () => new Promise((_, reject) => { finish = reject; }),
      },
    });
    tab.product.installToolkitLauncher();
    const update = tab.product[p]();
    await new Promise(setImmediate);
    tab.product.showToolkitHome();
    assert(finish && document.body.textContent.includes("后台自动更新正在进行"), "the initiating account sees its own progress");
    tab.ownerUid = "1002";
    tab.product.showToolkitHome();
    const during = document.body.textContent;
    const blocked = findButton(document.body, "一键全部更新").disabled;
    finish(new Error("simulated failure"));
    await update;
    assert(blocked && !/自动更新中|正在自动更新|自动更新正在进行/.test(during) &&
      !document.body.textContent.includes("自动更新失败") && !findButton(document.body, "一键全部更新").disabled,
      domain + ": the next account cannot inherit progress or outcomes on Home or the launcher");
  }
}

async function manualScanCompletionRefreshesHome() {
  for (const module of ["radar", "followers"]) {
    for (const outcome of ["success", "failure", "cancel", "other-view"]) {
      const browser = createSharedBrowser();
      const { document, MutationObserver } = createFakeDocument();
      let answer;
      let rejectRequest;
      let requests = 0;
      const tab = openScanTab(browser, [
        "updateNow", "updateFollowersNow", "closePanel", "showToolkitHome", "showFriendNotesManager",
        "takeUnseenRadarResult", "takeUnseenFollowerResult",
      ], { ownerUid: OWNER, context: {
        document, MutationObserver, AbortController,
        setTimeout: (callback, ms) => setTimeout(callback, ms === 500 ? 0 : ms),
        fetch: (_href, options) => {
          requests += 1;
          if (requests > 1) return Promise.resolve({
            ok: true, status: 200, headers: { get: () => "application/json" },
            text: async () => JSON.stringify({ ok: 1, users: [], previous_cursor: 1, next_cursor: 0, next_page: 0 }),
          });
          return new Promise((resolve, reject) => {
            answer = resolve;
            rejectRequest = reject;
            options.signal.addEventListener("abort", () => {
              const error = new Error("Aborted");
              error.name = "AbortError";
              reject(error);
            }, { once: true });
          });
        },
      } });
      const run = module === "radar" ? tab.product.updateNow() : tab.product.updateFollowersNow();
      // Let the manual scan acquire the account lock before resolving its request.
      await new Promise((resolve) => setImmediate(resolve));
      assert(requests === 1, "the first page is in flight");
      let cancellation;
      if (outcome === "cancel") cancellation = findButton(document.body, "取消").click();
      tab.product.closePanel();
      if (outcome === "other-view") tab.product.showFriendNotesManager();
      else tab.product.showToolkitHome();
      const oldRoot = document.body.querySelector(".wfr-overlay");
      const otherLabel = module === "radar" ? "更新粉丝快照" : "立即更新";
      if (outcome !== "other-view") assert(findButton(oldRoot, otherLabel).disabled, "the other scan is blocked while the manual scan runs");
      if (outcome === "success") {
        if (module === "radar") answer(pageResponse("扫描昵称"));
        else answer({
          ok: true, status: 200, headers: { get: () => "application/json" },
          text: async () => JSON.stringify({
            ok: 1, users: [{ id: 2001, idstr: "2001", screen_name: "粉丝" }],
            previous_cursor: 0, next_cursor: 1, next_page: 2,
          }),
        });
      } else if (outcome !== "cancel") rejectRequest(new Error("simulated read failure"));
      await cancellation;
      await run;
      if (outcome === "other-view") {
        assert(document.body.contains(oldRoot) && oldRoot.textContent.includes("还没有友人档案"),
          "manual completion must not replace a different panel");
      } else {
        assert(!findButton(document.body, "立即更新").disabled && !findButton(document.body, "更新粉丝快照").disabled,
          `${module} ${outcome}: completion re-enables both Home update buttons`);
      }
      const result = module === "radar" ? tab.product.takeUnseenRadarResult(OWNER) : tab.product.takeUnseenFollowerResult(OWNER);
      assert(outcome === "cancel" ? result === null : result !== null && result.ok === (outcome === "success"),
        "refreshing Home preserves the manual outcome and keeps cancellations quiet");
    }
  }
}

async function totalNumberDriftAndCeiling() {
  const mkPage = (users, total, prevCursor, nextCursor) => ({
    ok: true,
    status: 200,
    url: "https://weibo.com/ajax/friendships/friends",
    headers: { get: () => "application/json; charset=utf-8" },
    text: async () => JSON.stringify({
      ok: 1,
      users: users.map(([uid, screenName]) => ({
        id: Number(uid), idstr: uid, screen_name: screenName,
        following: true, follow_me: true, remark: "",
      })),
      total_number: total,
      previous_cursor: prevCursor,
      next_cursor: nextCursor,
    }),
  });

  // Upward total_number drift across valid pages succeeds with changed flag.
  {
    const browser = createSharedBrowser();
    let page = 0;
    const tab = openScanTab(browser, ["performUpdate", "MAX_REQUESTS", "FOLLOWER_MAX_DATA_PAGES"], {
      ownerUid: OWNER,
      context: {
        AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 750 ? 0 : ms),
        fetch: async () => {
          page += 1;
          return page === 1
            ? mkPage([["2001", "甲"]], 2, 0, 2)
            : mkPage([["2002", "乙"]], 3, 2, 0);
        },
      },
    });
    assert(
      tab.product.MAX_REQUESTS === 500 && tab.product.FOLLOWER_MAX_DATA_PAGES === 500,
      "both following and follower safety ceilings are raised to 500 pages"
    );
    const result = await tab.product.performUpdate(null);
    assert(
      result.ok &&
        result.reportedTotalChanged === true &&
        result.snapshot.reportedTotal === 3 &&
        result.snapshot.visibleCount === 2 &&
        result.snapshot.unresolvedRelationCount === 1,
      `upward total drift finishes cleanly: ${JSON.stringify(result)}`
    );
  }

  // Slight downward drift (2 -> 1) while 2 distinct users were seen stays valid.
  {
    const browser = createSharedBrowser();
    let page = 0;
    const tab = openScanTab(browser, ["performUpdate"], {
      ownerUid: OWNER,
      context: {
        AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 750 ? 0 : ms),
        fetch: async () => {
          page += 1;
          return page === 1
            ? mkPage([["2001", "甲"]], 2, 0, 2)
            : mkPage([["2002", "乙"]], 1, 2, 0);
        },
      },
    });
    const result = await tab.product.performUpdate(null);
    assert(
      result.ok &&
        result.reportedTotalChanged === true &&
        result.snapshot.reportedTotal === 2 &&
        result.snapshot.visibleCount === 2 &&
        result.snapshot.unresolvedRelationCount === 0,
      `downward total drift bounded by observed max keeps valid snapshot: ${JSON.stringify(result)}`
    );
  }

  // Collecting more distinct records than ANY reported total still fails closed.
  {
    const browser = createSharedBrowser();
    const tab = openScanTab(browser, ["performUpdate"], {
      ownerUid: OWNER,
      context: {
        AbortController,
        fetch: async () => mkPage([["2001", "甲"], ["2002", "乙"]], 1, 0, 0),
      },
    });
    const result = await tab.product.performUpdate(null);
    assert(
      !result.ok &&
        result.failureKind === "PAGINATION_FAILURE" &&
        result.reason === "VISIBLE_COUNT_EXCEEDS_REPORTED_TOTAL",
      `unbounded excess records still fail closed: ${JSON.stringify(result)}`
    );
  }
}

async function manualAllUpdateTests() {
  const mkFollowerPage = (users, prevCursor, nextCursor, nextPage, flags = {}) => ({
    ok: true,
    status: 200,
    url: "https://weibo.com/ajax/friendships/friends?relate=fans",
    headers: { get: () => "application/json; charset=utf-8" },
    text: async () =>
      JSON.stringify({
        ok: 1,
        users,
        previous_cursor: prevCursor,
        next_cursor: nextCursor,
        next_page: nextPage,
        ...flags,
      }),
  });

  // Exercise the result buttons with actual committed changes across consecutive scans.
  {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    let name = "最早昵称";
    let fan = 3001;
    let flags = { has_filtered_fans: false, use_sink_stragety: false };
    let failFollowers = false;
    let requests = 0;
    const tab = openScanTab(browser, ["updateNow", "updateFollowersNow", "updateAllNow", "closePanel", "showToolkitHome"], {
      ownerUid: OWNER,
      context: {
        document, MutationObserver, AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 500 || ms === 750 ? 0 : ms),
        fetch: async (url) => {
          requests += 1;
          if (!String(url).includes("relate=fans")) return pageResponse(name);
          if (failFollowers) throw new Error("followers unavailable");
          const page = Number(new URL(url, "https://weibo.com").searchParams.get("page") || 1);
          const user = { id: fan, idstr: String(fan) };
          if (fan !== 3003) user.screen_name = `粉丝${fan}`;
          return page === 1
            ? mkFollowerPage([user], 0, 1, 2, flags)
            : mkFollowerPage([], 1, 0, 0, flags);
        },
      },
    });
    const replay = async (title) => {
      const before = { requests, writes: browser.writes.length };
      tab.product.closePanel();
      tab.product.showToolkitHome();
      await findButton(document.body, "回看上次手动更新").click();
      assert(document.getElementById("wfr-panel-title").textContent === title &&
        requests === before.requests && browser.writes.length === before.writes,
        "replaying the latest outcome after closing Home uses only this tab's saved result");
    };
    const changes = async (count) => {
      const before = { requests, writes: browser.writes.length };
      const panel = document.body.querySelector(".wfr-body");
      const open = findButton(panel, `查看本次变化（${count} 条）`);
      assert(panel.children[0].tagName === "P" && panel.children[1] === open,
        "the batch action immediately follows the outcome summary");
      const details = panel.querySelectorAll("details");
      assert(details.length > 0 && details.every((node) => !node.open) &&
        details.some((node) => node.textContent.includes("请求数")), "scan statistics start collapsed");
      await open.click();
      assert(document.getElementById("wfr-panel-title").textContent === "本次更新变化" &&
        document.body.querySelectorAll("li").length === count, "the batch view shows the expected number of rows");
      assert(document.body.querySelectorAll("li").every((row) => row.querySelector("a")?.textContent.trim()),
        "every account has an accessible profile link even when the API omits its nickname");
      const text = document.body.textContent;
      await findButton(document.body, "← 返回").click();
      assert(requests === before.requests && browser.writes.length === before.writes,
        "reading a batch and returning to its result makes no requests or writes");
      return text;
    };
    await tab.product.updateAllNow();
    assert(!document.body.textContent.includes("查看本次变化"), "establishing baselines has no changes to open");
    name = "上次昵称";
    await tab.product.updateNow();
    await replay("关系雷达更新");
    assert((await changes(1)).includes("最早昵称 → 上次昵称"), "single radar update shows its rename");
    fan = 3002;
    await tab.product.updateFollowersNow();
    await replay("粉丝快照更新");
    const followerChanges = await changes(2);
    assert(followerChanges.includes("粉丝3001") && followerChanges.includes("粉丝3002") &&
      followerChanges.includes("从API可见粉丝中消失"), "single follower update shows its visible additions and losses");
    name = "本次昵称";
    fan = 3003;
    await tab.product.updateAllNow();
    await replay("一键全部更新完成");
    const batch = await changes(3);
    assert(batch.includes("关系雷达（1 条）") && batch.includes("粉丝变化（2 条）") &&
      batch.includes("上次昵称 → 本次昵称") && batch.includes("UID 3003") &&
      !batch.includes("最早昵称") && !batch.includes("粉丝3001"),
      "combined update groups just the events from its own two stages");
    flags = {};
    fan = 3004;
    await tab.product.updateFollowersNow();
    assert(document.body.textContent.includes("本次未生成变化事件") && !document.body.textContent.includes("查看本次变化"),
      "an unknown filtering state cannot expose changes that were suppressed");
    name = "部分完成昵称";
    failFollowers = true;
    await tab.product.updateAllNow();
    await replay("一键全部更新部分完成");
    assert(document.body.querySelector(".wfr-body").children[0].textContent.includes("网络请求失败"),
      "partial outcome puts the failed stage's actual reason in the first paragraph");
    const partial = await changes(1);
    assert(partial.includes("本次昵称 → 部分完成昵称") && !partial.includes("粉丝变化") &&
      document.body.textContent.includes("一键全部更新部分完成"), "partial update only includes the saved stage");
    tab.ownerUid = "9999";
    await findButton(document.body, "查看本次变化（1 条）").click();
    assert(!document.body.textContent.includes("部分完成昵称") && document.body.textContent.includes("执行这次更新的微博账号"),
      "saved result details cannot be opened under another account");
    tab.ownerUid = OWNER;
    tab.product.showToolkitHome();
    const staleReplay = findButton(document.body, "回看上次手动更新");
    tab.ownerUid = "9999";
    await staleReplay.click();
    assert(!document.body.textContent.includes("回看上次手动更新") && !document.body.textContent.includes("部分完成昵称"),
      "a stale Home action opens the new account's Home without revealing the prior result");
    await tab.product.updateNow();
    await replay("关系雷达更新");
    tab.ownerUid = OWNER;
    await replay("一键全部更新部分完成");
    assert((await changes(1)).includes("部分完成昵称"), "a second account's update preserves the first account's batch");
  }

  // 1) Sequential happy path from Home + reopening progress during Stage 1/2.
  {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    const callOrder = [];
    let resolveStage1;
    let resolveStage2Page1;
    let stage1StartedResolve;
    const stage1Started = new Promise((resolve) => {
      stage1StartedResolve = resolve;
    });
    let stage2StartedResolve;
    const stage2Started = new Promise((resolve) => {
      stage2StartedResolve = resolve;
    });
    const tab = openScanTab(browser, [
      "showToolkitHome",
      "closePanel",
      "updateAllNow",
      "takeUnseenAllResult",
      "showFriendNotesManager",
    ], {
      ownerUid: OWNER,
      context: {
        document,
        MutationObserver,
        AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 500 || ms === 750 ? 0 : ms),
        fetch: (url, options) => {
          const isFollower = String(url).includes("relate=fans");
          if (isFollower) {
            const parsed = new URL(url, "https://weibo.com");
            const page = Number(parsed.searchParams.get("page") || "1");
            callOrder.push(`followers:${page}`);
            if (page > 1) {
              return Promise.resolve(mkFollowerPage([], 1, 0, 0));
            }
            return new Promise((resolve, reject) => {
              resolveStage2Page1 = resolve;
              stage2StartedResolve();
              options.signal.addEventListener(
                "abort",
                () => {
                  const err = new Error("Aborted");
                  err.name = "AbortError";
                  reject(err);
                },
                { once: true }
              );
            });
          }
          callOrder.push("radar:1");
          return new Promise((resolve, reject) => {
            resolveStage1 = resolve;
            stage1StartedResolve();
            options.signal.addEventListener(
              "abort",
              () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              },
              { once: true }
            );
          });
        },
      },
    });

    tab.product.showToolkitHome();
    assert(
      !findButton(document.body, "一键全部更新").disabled &&
        !findButton(document.body, "立即更新").disabled &&
        !findButton(document.body, "更新粉丝快照").disabled,
      "Home starts with all update buttons enabled"
    );

    findButton(document.body, "一键全部更新").click();
    await stage1Started;
    assert(
      document.body.textContent.includes("第 1 / 2 步") &&
        callOrder.length === 1 &&
        callOrder[0] === "radar:1",
      "all-update starts with Friend Radar stage before any follower request"
    );

    // Return to Home while Stage 1 runs: single updates disabled, no false auto-update text.
    tab.product.closePanel();
    tab.product.showToolkitHome();
    assert(
      findButton(document.body, "查看进度") !== null &&
        findButton(document.body, "立即更新").disabled &&
        findButton(document.body, "更新粉丝快照").disabled &&
        !document.body.textContent.includes("后台自动更新正在进行"),
      "Home blocks single-module updates and shows 查看进度 during 一键全部更新"
    );

    findButton(document.body, "查看进度").click();
    assert(
      document.body.textContent.includes("第 1 / 2 步"),
      "reopening progress during Stage 1 resumes Stage 1 view"
    );

    resolveStage1(pageResponse("关注昵称"));
    await stage2Started;
    assert(
      callOrder[1] === "followers:1" &&
        browser.storage.has(radarKey(OWNER)) &&
        document.body.textContent.includes("第 2 / 2 步") &&
        document.body.textContent.includes("第 1 步已完成"),
      "Stage 2 starts only after Stage 1 saves and transitions progress to step 2"
    );

    resolveStage2Page1(
      mkFollowerPage([{ id: 2001, idstr: "2001", screen_name: "粉丝甲" }], 0, 1, 2)
    );
    // Allow Stage 2 terminal verification page + persistence to finish.
    for (let i = 0; i < 15 && !document.body.textContent.includes("一键全部更新完成"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert(
      document.body.textContent.includes("一键全部更新完成") &&
        document.body.textContent.includes("1. 关系雷达") &&
        document.body.textContent.includes("2. 粉丝快照") &&
        findButton(document.body, "查看事件") !== null &&
        findButton(document.body, "查看粉丝变化") !== null &&
        browser.storage.has(followerKey(OWNER)),
      "combined summary displays both stages and persists both baselines"
    );
  }

  // 2) Cancellation during Stage 1 stops before Stage 2; cancellation during Stage 2 keeps Stage 1.
  for (const cancelStage of [1, 2]) {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    let followerCalls = 0;
    let resolveStage1;
    let stage1StartedResolve;
    const stage1Started = new Promise((resolve) => {
      stage1StartedResolve = resolve;
    });
    let stage2StartedResolve;
    const stage2Started = new Promise((resolve) => {
      stage2StartedResolve = resolve;
    });
    const tab = openScanTab(browser, ["updateAllNow", "closePanel", "showToolkitHome"], {
      ownerUid: OWNER,
      context: {
        document,
        MutationObserver,
        AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 500 || ms === 750 ? 0 : ms),
        fetch: (url, options) => {
          const isFollower = String(url).includes("relate=fans");
          return new Promise((resolve, reject) => {
            if (isFollower) {
              followerCalls += 1;
              stage2StartedResolve();
            } else {
              resolveStage1 = resolve;
              stage1StartedResolve();
            }
            options.signal.addEventListener(
              "abort",
              () => {
                const err = new Error("Aborted");
                err.name = "AbortError";
                reject(err);
              },
              { once: true }
            );
          });
        },
      },
    });
    const run = tab.product.updateAllNow();
    await stage1Started;
    if (cancelStage === 1) {
      findButton(document.body, "取消").click();
      await run;
      assert(
        followerCalls === 0 &&
          !browser.storage.has(radarKey(OWNER)) &&
          !browser.storage.has(followerKey(OWNER)) &&
          document.body.textContent.includes("一键全部更新已取消"),
        "cancelling Stage 1 aborts before follower stage and writes neither state"
      );
    } else {
      resolveStage1(pageResponse("已保存关注"));
      await stage2Started;
      findButton(document.body, "取消").click();
      await run;
      assert(
        followerCalls === 1 &&
          browser.storage.has(radarKey(OWNER)) &&
          !browser.storage.has(followerKey(OWNER)) &&
          document.body.textContent.includes("一键全部更新部分完成") &&
          document.body.textContent.includes("第 1 步关系雷达已完成并保存，第 2 步粉丝快照已取消"),
        "cancelling Stage 2 keeps saved Stage 1 radar snapshot while leaving follower baseline untouched"
      );
    }
  }

  // 3) Failure during Stage 1 stops before Stage 2; closing back to Home exposes 查看结果 & unseen state.
  {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    let followerCalls = 0;
    const tab = openScanTab(browser, ["updateAllNow"], {
      ownerUid: OWNER,
      context: {
        document,
        MutationObserver,
        AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 500 || ms === 750 ? 0 : ms),
        fetch: async (url) => {
          if (String(url).includes("relate=fans")) followerCalls += 1;
          throw new Error("network down");
        },
      },
    });
    await tab.product.updateAllNow();
    assert(
      followerCalls === 0 && document.body.textContent.includes("一键全部更新失败"),
      "Stage 1 failure prevents Stage 2 from starting"
    );
  }

  {
    const browser = createSharedBrowser();
    const { document, MutationObserver } = createFakeDocument();
    let resolveStage1;
    let resolveStage2;
    let stage1StartedResolve;
    const stage1Started = new Promise((resolve) => {
      stage1StartedResolve = resolve;
    });
    let stage2StartedResolve;
    const stage2Started = new Promise((resolve) => {
      stage2StartedResolve = resolve;
    });
    const tab = openScanTab(browser, [
      "showToolkitHome",
      "closePanel",
      "updateAllNow",
      "takeUnseenAllResult",
    ], {
      ownerUid: OWNER,
      context: {
        document,
        MutationObserver,
        AbortController,
        setTimeout: (cb, ms) => setTimeout(cb, ms === 500 || ms === 750 ? 0 : ms),
        fetch: (url) => {
          if (String(url).includes("relate=fans")) {
            const parsed = new URL(url, "https://weibo.com");
            if (Number(parsed.searchParams.get("page") || "1") > 1) {
              return Promise.resolve(mkFollowerPage([], 1, 0, 0));
            }
            return new Promise((resolve) => {
              resolveStage2 = resolve;
              stage2StartedResolve();
            });
          }
          return new Promise((resolve) => {
            resolveStage1 = resolve;
            stage1StartedResolve();
          });
        },
      },
    });
    const run = tab.product.updateAllNow();
    await stage1Started;
    tab.product.closePanel();
    tab.product.showToolkitHome();
    resolveStage1(pageResponse("背景完成"));
    await stage2Started;
    resolveStage2(
      mkFollowerPage([{ id: 2001, idstr: "2001", screen_name: "粉丝乙" }], 0, 1, 2)
    );
    await run;
    assert(
      !findButton(document.body, "一键全部更新").disabled &&
        !findButton(document.body, "立即更新").disabled &&
        !findButton(document.body, "更新粉丝快照").disabled &&
        findButton(document.body, "查看结果") !== null,
      "open Home refreshes with 查看结果 and re-enables all buttons on background completion"
    );
    findButton(document.body, "查看结果").click();
    assert(
      document.body.textContent.includes("一键全部更新完成") &&
        tab.product.takeUnseenAllResult(OWNER) === null,
      "clicking 查看结果 opens combined summary and consumes unseen result"
    );
    await findButton(document.body, "← 返回").click();
    await findButton(document.body, "回看上次手动更新").click();
    assert(document.body.textContent.includes("一键全部更新完成"),
      "a background result stays available after its unread notification was consumed");
  }
}

(async () => {
  pageLockFallback();
  snapshotWriteReadback();
  await staleTabSession();
  await unreadableSession();
  await cancelSessionCheck();
  await sessionBetweenStages();
  await sessionReadTimeout();
  await automaticSessionCheck();
  await zeroFollowerEvidence();
  await followerEventEditDuringScan();
  await manualAndAutomaticShareLock();
  await automaticProgressIsOwnerScoped();
  await manualScanCompletionRefreshesHome();
  await manualAllUpdateTests();
  await totalNumberDriftAndCeiling();
  const browser = createSharedBrowser();

  // Baseline: the subject is known under its original name.
  const first = openScanningTab(browser);
  const baselineRun = first.tab.product.performUpdate(null);
  await first.requested;
  first.respond("原始昵称");
  assert((await baselineRun).ok, "the baseline scan must succeed");

  // Tab A reads the old name but its response is delayed. Tab B reads the new
  // name and commits first. A's late, older data must not be saved on top.
  const slow = openScanningTab(browser);
  const fast = openScanningTab(browser);
  const slowRun = slow.tab.product.performUpdate(null);
  await slow.requested;
  const fastRun = fast.tab.product.performUpdate(null);
  await fast.requested;
  fast.respond("更新后的昵称");
  const fastResult = await fastRun;
  assert(fastResult.ok && fastResult.newEvents.length === 1, "the fast scan records the rename");
  const afterFast = browser.storage.get(radarKey(OWNER));
  slow.respond("原始昵称");
  const slowResult = await slowRun;
  assert(
    !slowResult.ok && slowResult.failureKind === "CONCURRENT_MODIFICATION",
    `a scan whose baseline snapshot was replaced must be discarded: ${JSON.stringify(slowResult)}`
  );
  assert(
    browser.storage.get(radarKey(OWNER)) === afterFast,
    "a discarded scan writes nothing: no snapshot rollback, no reverse rename event"
  );

  // Marking events read during a scan is not a snapshot change: the scan is
  // still saved, and the read flag written meanwhile is kept.
  const reader = openScanningTab(browser);
  const readerRun = reader.tab.product.performUpdate(null);
  await reader.requested;
  const marked = storedState(browser);
  marked.events = marked.events.map((event) => ({ ...event, read: true }));
  browser.storage.set(radarKey(OWNER), JSON.stringify(marked));
  reader.respond("第三个昵称");
  const readerResult = await readerRun;
  assert(readerResult.ok, `read-state changes must not discard a scan: ${JSON.stringify(readerResult)}`);
  const finalState = storedState(browser);
  assert(
    finalState.events.length === 2 && finalState.events[0].read === true && finalState.events[1].read === false,
    "the earlier event stays read and the new one is appended"
  );

  // Manual cancellation aborts the in-flight request and leaves stored state untouched.
  const beforeCancel = browser.storage.get(radarKey(OWNER));
  const cancellable = openScanningTab(browser);
  const cancelController = new AbortController();
  let cancelled = false;
  const cancelRun = cancellable.tab.product.performUpdate(
    null,
    null,
    () => cancelled,
    { cancelSignal: cancelController.signal }
  );
  await cancellable.requested;
  cancelled = true;
  cancelController.abort();
  const cancelResult = await cancelRun;
  assert(
    !cancelResult.ok && cancelResult.failureKind === "RADAR_SCAN_CANCELLED",
    `manual cancellation must return RADAR_SCAN_CANCELLED: ${JSON.stringify(cancelResult)}`
  );
  assert(
    browser.storage.get(radarKey(OWNER)) === beforeCancel,
    "manual cancellation must not modify stored Friend Radar state"
  );

  // A state that cannot be read fails before any request is sent.
  browser.storage.set(radarKey(OWNER), "{");
  const blocked = openScanningTab(browser);
  const blockedResult = await blocked.tab.product.performUpdate(null);
  assert(
    !blockedResult.ok && blockedResult.failureKind === "STORAGE_ERROR" && blocked.requested.started !== true,
    "an unreadable baseline must stop the scan before the network"
  );

  console.log("friend radar scan concurrency invariants passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
