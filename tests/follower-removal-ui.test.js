"use strict";

const {
  assert, followerKey, notesKey, sessionHomeResponse, createSharedBrowser, openTab, createFakeDocument, findAll, findButton,
} = require("./friend-notes-fixture");

const OWNER = "1001";
const tick = () => new Promise((resolve) => setImmediate(resolve));
const response = (body) => ({
  ok: true, status: 200,
  headers: { get: () => "application/json" },
  text: async () => body,
});

function openHygiene(browser = createSharedBrowser(), timers = {}) {
  const { document, MutationObserver } = createFakeDocument();
  document.cookie = "XSRF-TOKEN=test-token";
  // The shared DOM only models the methods its earlier tests need. Card updates
  // need native replaceChild semantics; add that method here, without a fixture.
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const node = createElement(tag);
    node.replaceChild = function (next, previous) {
      const index = this.childNodes.indexOf(previous);
      assert(index >= 0, "the replaced card must still be attached");
      next.detach();
      previous.parentNode = null;
      next.parentNode = this;
      this.childNodes[index] = next;
      return previous;
    };
    return node;
  };
  if (!browser.storage.has(followerKey(OWNER))) seedFollowers(browser, OWNER);
  const calls = [];
  const menus = new Map();
  const account = { uid: OWNER };
  const tab = openTab(browser, [
    "showFollowerHygiene", "closePanel", "registerMenuCommands", "shouldProtectPageUnload", "updateNow",
    "installRelationshipSync", "syncRelationshipOwner",
    "observeHygieneState: (observe) => { const build = buildFollowerHygieneCard; buildFollowerHygieneCard = (match, state) => { observe(state); return build(match, state); }; }",
  ], {
    ownerUid: OWNER,
    context: {
      document, MutationObserver, AbortController,
      unsafeWindow: {
        $CONFIG: account, $VERSION: { CLIENT: "test", SERVER: "test" },
        navigator: { locks: browser.lockManager },
      },
      GM_registerMenuCommand: (label, callback) => menus.set(label, callback),
      fetch(href, options) {
        if (href === "https://weibo.com/") {
          return browser.fetchHome ? browser.fetchHome(options) : sessionHomeResponse(OWNER);
        }
        assert(new URL(href).pathname === "/ajax/profile/destroyFollowers", "only a removal is expected");
        assert(options.method === "POST", "removals must stay POST requests");
        return new Promise((resolve) => calls.push({ uid: options.body.get("uid"), resolve }));
      },
      setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds === 3000 ? 0 : milliseconds),
      ...timers,
    },
  });
  let removalState;
  // Observe a real renderer argument, without replacing its UI or algorithms.
  tab.product.observeHygieneState((state) => { removalState = state; });
  tab.product.registerMenuCommands();
  tab.product.showFollowerHygiene();
  const cards = () => findAll(document.body, (node) => node.tagName === "ARTICLE");
  const checkbox = (card) => findAll(card, (node) => node.tagName === "INPUT" && node.type === "checkbox")[0];
  const overlay = () => findAll(document.body, (node) => node.classList.contains("wfr-overlay"))[0];
  const count = () => findAll(document.body, (node) => node.classList.contains("wfr-selection-count"))[0].textContent;
  return { browser, document, tab, calls, menus, cards, checkbox, overlay, count, account,
    get filter() {
      return findAll(document.body, (node) => node.tagName === "LABEL" && node.textContent === "未关注 TA")[0].childNodes[0];
    },
    state: () => removalState };
}

function seedFollowers(browser, ownerUid) {
  const records = Array.from({ length: 60 }, (_, index) => ({
    uid: String(2001 + index), screenName: `粉丝${2001 + index}`,
    ownerFollowing: false, followMe: true, followersCount: 0, friendsCount: 0,
    statusesCount: 0, createdAt: null, verified: false, verifiedType: -1,
    sourceText: null, optionalMetadataConflict: false,
  }));
  const capturedAt = "2026-10-06T00:00:00.000Z";
  browser.storage.set(followerKey(ownerUid), JSON.stringify({
    schemaVersion: 1, ownerUid, events: [], latestSnapshot: {
      schemaVersion: 1, ownerUid, capturedAt,
      completion: "COMPLETE_API_VISIBLE", pageSizeRequested: 20, dataPagesRead: 3,
      terminalVerificationRequests: 1, requestsMade: 4, rawRecordCount: 60,
      uniqueRecordCount: 60, crossPageDuplicateCount: 0,
      hasFilteredFansState: "FALSE", sinkStrategyState: "FALSE",
      filteredVisibilityObserved: false, optionalMetadataConflictObserved: false,
      totalNumber: 60, displayTotalNumber: 60, followersCount: 60,
      terminalEvidence: { page: 4, recordCount: 0, previousCursor: 60, nextCursor: 0, nextPage: 0 },
      records,
    },
  }));
  return capturedAt;
}

async function showUnfollowed(view) {
  view.filter.checked = true;
  await view.filter.dispatch("change");
}

async function hygieneDuringBackgroundScan() {
  for (const replaced of [false, true]) {
    const view = openHygiene();
    const root = view.document.body;
    let finishSession;
    view.browser.fetchHome = () => new Promise((resolve) => { finishSession = resolve; });
    const running = view.tab.product.updateNow();
    await tick();
    await findButton(root, "后台运行").click();
    view.menus.get("Weibo Toolkit：打开工具箱")();
    await findButton(root, "粉丝体检").click();
    await findButton(root, "未关注 TA").click();
    await findButton(root, "下一页").click();
    const canRemove = () => !findButton(view.cards()[0], "移除粉丝").disabled;
    assert(!canRemove() && findButton(root, "按顺序选满").disabled, "background scans block removals");
    if (replaced) {
      const state = JSON.parse(view.browser.storage.get(followerKey(OWNER)));
      state.latestSnapshot.records[50].screenName = "新记录";
      view.browser.storage.set(followerKey(OWNER), JSON.stringify(state));
    }
    finishSession(sessionHomeResponse("9002"));
    await running;
    if (replaced) {
      assert(!canRemove() && !view.checkbox(view.cards()[0]), "a changed snapshot needs fresh review");
      await findButton(root, "重新读取快照").click();
      assert(view.cards()[0].textContent.includes("新记录"), "reload uses the replacement snapshot");
    }
    assert(canRemove() && view.checkbox(view.cards()[0]) && !findButton(root, "按顺序选满").disabled &&
      view.filter.checked && root.textContent.includes("第 2 / 2 页") && !view.calls.length,
      "scan completion restores actions on the filtered page without starting a removal");
  }
}

async function quickFiltersUseReviewedCriteria() {
  const browser = createSharedBrowser();
  const time = seedFollowers(browser, OWNER);
  const state = JSON.parse(browser.storage.get(followerKey(OWNER)));
  const records = state.latestSnapshot.records;
  records[0].sourceText = "微博推荐";
  records[1].sourceText = "兴趣推荐";
  records[1].verified = null;
  records[2].sourceText = "好友推荐";
  records[2].statusesCount = null;
  records[3].sourceText = "微博推荐";
  records[3].ownerFollowing = null;
  records[4].sourceText = "微博推荐";
  browser.storage.set(followerKey(OWNER), JSON.stringify(state));
  browser.storage.set(notesKey(OWNER), JSON.stringify({
    schemaVersion: 1, ownerUid: OWNER,
    notes: { 2005: { note: "老友", tags: [], createdAt: time, updatedAt: time } },
  }));
  const view = openHygiene(browser);
  const root = view.document.body;
  const quick = (label) => findButton(root.querySelector(".wfr-hygiene-quick"), label);
  const chips = () => root.querySelectorAll(".wfr-hygiene-chip");
  assert(root.querySelector(".wfr-hygiene-controls").hidden && !view.cards().length,
    "the empty state starts collapsed without selecting or listing anyone");
  for (const label of ["未关注 TA", "未认证", "无友人档案", "公开微博 0 条", "推荐来源"]) {
    await quick(label).click();
    assert(quick(label).getAttribute("aria-pressed") === "true" && view.count() === "已选择：0 / 200",
      "quick criteria are filters, never a bulk selection");
  }
  assert(chips().length === 5 && view.cards().length === 1 && view.cards()[0].textContent.includes("粉丝2001"),
    "the intersection excludes unknown fields, other sources and noted accounts");
  await findButton(root, "选择当前页").click();
  await chips().find((node) => node.textContent.includes("未认证")).click();
  assert(quick("未认证").getAttribute("aria-pressed") === "false" && view.cards().length === 2 &&
    view.count() === "已选择：0 / 200" && chips().includes(view.document.activeElement),
    "removing a chip resets selection, updates the shortcut and preserves keyboard focus");
  await findButton(root, "高级筛选").click();
  const max = findAll(root, (node) => node.type === "number")[0];
  assert(max.value === "0" && view.filter.checked, "shortcuts share the advanced controls");
  max.value = "3";
  await max.dispatch("change");
  assert(quick("公开微博 0 条").getAttribute("aria-pressed") === "false" &&
    chips().some((node) => node.textContent.includes("公开微博≤3")), "manual edits refresh the chip and shortcut");
  await findButton(root, "重置筛选").click();
  assert(!view.cards().length && !chips().length && !view.filter.checked && !max.value,
    "reset clears both quick and advanced criteria");
  browser.storage.set(notesKey(OWNER), "{broken");
  await quick("无友人档案").click();
  assert(!view.cards().length && root.textContent.includes("友人档案现在无法读取") &&
    !view.calls.length && !browser.writes.length, "unreadable notes never count as no note");
}

async function amendRemovalPreview() {
  const view = openHygiene();
  const root = view.document.body;
  const toolbar = root.querySelector(".wfr-selection-bar");
  const body = root.querySelector(".wfr-body");
  await selectAcrossPages(view);
  body.scrollTop = 137;
  await findButton(root, "预览移除").click();
  const preview = () => root.querySelector(".wfr-batch-preview");
  const rows = () => preview().querySelectorAll("li");
  const oldConfirm = findButton(root, "确认移除 2 个");
  assert(toolbar.hidden && view.document.activeElement === findButton(root, "取消") &&
    rows()[0].textContent.includes("UID 2001") && rows()[1].textContent.includes("UID 2051") &&
    preview().textContent.includes("至少等待 3 秒") && preview().textContent.includes("其他页 1 人"),
    "the safe preview identifies both accounts, including the off-page one, and counts only inter-write waits");
  await findButton(rows()[1], "取消选择").click();
  const stale = oldConfirm.click();
  await tick();
  assert(!root.contains(oldConfirm) && !view.calls.length && !view.browser.writes.length &&
    rows().length === 1 && !view.checkbox(view.cards()[0]).checked && findButton(preview(), "确认移除 1 个") &&
    preview().textContent.includes("无需间隔等待") && toolbar.hidden,
    "editing the review invalidates the prior confirmation without writing or changing the page");
  await stale;
  await findButton(rows()[0], "取消选择").click();
  assert(!preview() && !toolbar.hidden && !view.calls.length && view.count() === "已选择：0 / 200" &&
    findButton(root, "预览移除").disabled && root.textContent.includes("第 2 / 2 页"),
    "removing the last choice exits review on the original page");
  const current = await selectAcrossPages(view);
  body.scrollTop = 137;
  await findButton(root, "预览移除").click();
  body.scrollTop = 0;
  await findButton(rows()[0], "取消选择").click();
  await findButton(preview(), "取消").click();
  assert(body.scrollTop === 137 && current.checked && view.count() === "已选择：1 / 200" &&
    view.document.activeElement === findButton(root, "预览移除"), "cancel returns to the original scroll and edited selection");
  await findButton(root, "预览移除").click();
  const running = findButton(preview(), "确认移除 1 个").click();
  await tick();
  assert(view.calls.length === 1 && view.calls[0].uid === "2051", "only the newly confirmed remaining account is sent");
  view.calls[0].resolve(response('{"ok":1}'));
  await running;
}

async function selectAcrossPages(view) {
  await showUnfollowed(view);
  let input = view.checkbox(view.cards()[0]);
  input.checked = true;
  await input.dispatch("change");
  await findButton(view.document.body, "下一页").click();
  input = view.checkbox(view.cards()[0]);
  input.checked = true;
  await input.dispatch("change");
  assert(view.count() === "已选择：2 / 200", "both reviewed pages contribute to the selection");
  return input;
}

async function hygieneReturnsStayWithOwner() {
  for (const path of ["note", "log", "log-note"]) {
    const view = openHygiene();
    const root = view.document.body;
    const removedAt = seedFollowers(view.browser, "1002");
    for (const ownerUid of [OWNER, "1002"]) {
      view.browser.storage.set("weiboToolkit.followerRemovalLog.v1." + ownerUid, JSON.stringify({
        schemaVersion: 1, ownerUid,
        entries: [{ uid: "2051", screenName: "共同粉丝", removedAt }],
      }));
    }
    await selectAcrossPages(view);
    if (path !== "note") await findButton(root, "移除记录").click();
    if (path === "log-note") {
      const query = root.querySelector(".wfr-search");
      query.value = "共同";
      await query.dispatch("input");
    }
    if (path !== "log") await findButton(view.cards()[0], "写档案").click();
    view.account.uid = "1002";
    await findButton(root, "← 返回").click();
    assert(root.querySelector(".wfr-home"), path + ": Back after switching accounts must go home");
    await findButton(root, "粉丝体检").click();
    assert(!view.filter.checked && view.count() === "已选择：0 / 200", "no filters or selections cross owners");
    await showUnfollowed(view);
    assert(view.cards().every((card) => !view.checkbox(card).checked) && view.calls.length === 0,
      "even overlapping followers start unchecked");
  }
}

async function removalRequiresCurrentSession() {
  const guard = "weiboToolkit.followerRemovalGuard.v1." + OWNER;
  for (const step of ["single", "second", "stop"]) {
    const browser = createSharedBrowser();
    let checks = 0;
    let signal;
    browser.fetchHome = (options) => {
      checks += 1;
      if (step === "stop") {
        signal = options.signal;
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("abort"))));
      }
      return sessionHomeResponse(step === "second" && checks === 1 ? OWNER : "1002");
    };
    const view = openHygiene(browser);
    const root = view.document.body;
    const single = step === "single";
    if (single) {
      await showUnfollowed(view);
      await findButton(view.cards()[0], "移除粉丝").click();
    } else {
      await selectAcrossPages(view);
      await findButton(root, "预览移除").click();
    }
    assert(!checks && !view.calls.length, "review alone is local");
    const running = findButton(root, single ? "确认移除" : "确认移除 2 个").click();
    await tick();
    if (step === "stop") {
      await findButton(root, "停止后续操作").click();
      assert(signal?.aborted, "stopping a batch aborts an outstanding session check");
    }
    if (step === "second") view.calls[0].resolve(response('{"ok":1}'));
    else view.calls[0]?.resolve(response('{"ok":0}'));
    await running;
    assert(view.account.uid === OWNER && checks === (step === "second" ? 2 : 1) &&
      view.calls.length === (step === "second" ? 1 : 0), "verify the current session before each POST");
    assert(!browser.storage.has(guard) && !view.tab.product.shouldProtectPageUnload(),
      "no uncertain reservation or stuck panel for an unsent request");
    if (step !== "stop") assert(root.textContent.includes("刷新") && root.textContent.includes("未执行"),
      "a stale session gives recovery instructions without claiming a request was sent");
    if (step === "second") assert(root.textContent.includes("成功1") && root.textContent.includes("未执行1"),
      "earlier removals keep their known outcome");
  }
}

async function singleRemovalHoldsPanel() {
  const view = openHygiene();
  const root = view.document.body;
  await showUnfollowed(view);
  await findButton(view.cards()[0], "移除粉丝").click();
  const first = findButton(view.cards()[0], "确认移除").click();
  await tick();
  view.calls[0].resolve(response('{"ok":1}'));
  await first;
  const held = view.overlay();
  const refresh = findButton(view.cards()[0], "更新粉丝快照");
  const next = findButton(root, "下一页");
  const selected = view.checkbox(view.cards()[2]);
  await findButton(view.cards()[1], "移除粉丝").click();
  const running = findButton(view.cards()[1], "确认移除").click();
  await tick();
  const controls = [refresh, next, selected, view.filter, ...["关闭", "← 返回", "移除记录", "按顺序选满"]
    .map((name) => findButton(root, name))];
  assert(controls.every((button) => button.disabled) && view.tab.product.shouldProtectPageUnload(),
    "single removal holds navigation, filters, cards, pagination, bulk actions and page unload");
  view.tab.product.closePanel();
  view.menus.get("Weibo Toolkit：打开工具箱")();
  await next.click();
  await refresh.click();
  assert(view.overlay() === held && view.calls.length === 2, "neither a menu nor an old refresh may replace the panel");
  view.calls[1].resolve(response('{"ok":0}'));
  await running;
  assert(controls.every((button) => !button.disabled) && !view.tab.product.shouldProtectPageUnload(),
    "a known failure releases the controls and the unload guard");
  assert(!findButton(view.cards()[1], "移除粉丝").disabled && findButton(root, "上一页").disabled,
    "a rejected request stays retryable, without enabling unavailable controls");
  assert(!view.browser.storage.has("weiboToolkit.followerRemovalGuard.v1." + OWNER),
    "neither confirmed success nor explicit rejection leaves an unresolved request");
  let requests = 0;
  view.browser.fetchHome = () => { requests += 1; return sessionHomeResponse("1002"); };
  view.account.uid = "1002";
  await refresh.click();
  assert(!requests && root.querySelector(".wfr-home"), "an old card cannot start a scan for the new owner");
}

async function accountChangeDuringRemoval() {
  for (const batch of [false, true]) {
    const view = openHygiene(createSharedBrowser(), {
      window: { addEventListener() {}, removeEventListener() {} },
    });
    const root = view.document.body;
    const product = view.tab.product;
    product.installRelationshipSync();
    if (batch) {
      await selectAcrossPages(view);
      await findButton(root, "预览移除").click();
    } else {
      await showUnfollowed(view);
      await findButton(view.cards()[0], "移除粉丝").click();
    }
    const running = findButton(root, batch ? "确认移除 2 个" : "确认移除").click();
    await tick();
    const pending = view.calls[0];
    assert(pending?.uid === "2001" && view.cards().length, "a reviewed POST is in flight");
    view.account.uid = "1002";
    product.syncRelationshipOwner();
    product.closePanel();
    const protectedWhilePending = product.shouldProtectPageUnload() && view.overlay() && !view.cards().length &&
      !root.textContent.includes("粉丝2001") && !root.textContent.includes("粉丝2051");
    // Switching back cannot authorize the remainder of the old batch.
    let laterChecks = 0;
    view.browser.fetchHome = () => { laterChecks += 1; return sessionHomeResponse("9002"); };
    if (batch) {
      view.account.uid = OWNER;
      product.syncRelationshipOwner();
    }
    pending.resolve(response('{"ok":1}'));
    await running;
    assert(protectedWhilePending && !product.shouldProtectPageUnload() && root.querySelector(".wfr-home"),
      "changing account masks the previous list while retaining the lock until the pending request resolves");
    assert(!laterChecks && view.calls.length === 1, "switching back never resumes an interrupted batch");
  }
}

async function removalRequiresExclusiveReservation() {
  const view = openHygiene();
  const other = openHygiene(view.browser);
  await showUnfollowed(view);
  await showUnfollowed(other);
  for (const tab of [view, other]) await findButton(tab.cards()[0], "移除粉丝").click();
  const running = findButton(view.cards()[0], "确认移除").click();
  await tick();
  assert(view.calls.length === 1, "the first tab has sent its request");
  const duplicate = findButton(other.cards()[0], "确认移除").click();
  await tick();
  assert(!other.calls.length && !other.checkbox(other.cards()[0]),
    "a tab already open on the same snapshot cannot send the same request");
  await duplicate;
  view.calls[0].resolve(response("unknown"));
  await running;

  other.browser.writeBehavior = () => "drop";
  await findButton(other.cards()[1], "移除粉丝").click();
  const blocked = findButton(other.cards()[1], "确认移除").click();
  await tick();
  assert(!other.calls.length && other.cards()[1].textContent.includes("未发送请求"),
    "a silently dropped reservation must fail before the POST");
  await blocked;
  assert(!other.tab.product.shouldProtectPageUnload(), "a storage failure releases the panel");
}

async function removalAndSnapshotChangesAreExclusive() {
  const view = openHygiene();
  await showUnfollowed(view);
  const key = "weiboToolkit.followerRemovalPending.v1." + OWNER;
  view.browser.writeBehavior = (storageKey) => storageKey === key ? "drop" : undefined;
  await findButton(view.cards()[0], "移除粉丝").click();
  const running = findButton(view.cards()[0], "确认移除").click();
  await tick();
  assert(view.calls.length === 1, "the confirmed request was sent");
  const other = openTab(view.browser, ["withRelationshipTaskLock"], { ownerUid: OWNER }).product;
  const lock = await other.withRelationshipTaskLock(OWNER, () => ({ ok: true }));
  view.calls[0].resolve(response('{"ok":1}'));
  await running;
  assert(lock.failureKind === "UPDATE_ALREADY_RUNNING", "a scan or restore cannot replace the snapshot during the POST");
  assert(view.cards()[0].textContent.includes("已移除"), "a dropped local confirmation does not change the API result");
  view.tab.product.closePanel();
  view.tab.product.showFollowerHygiene();
  await showUnfollowed(view);
  const first = view.cards().find((card) => card.textContent.includes("粉丝2001"));
  assert(!first || !view.checkbox(first), "a dropped local confirmation never makes the removed account retryable");
  assert((await other.withRelationshipTaskLock(OWNER, () => ({ ok: true }))).ok, "the task lock is released");
}

async function confirmedRemovalFollowsReviewedSnapshot() {
  let now = Date.parse("2026-10-05T12:00:00Z");
  class Clock extends Date {
    static now() { return now; }
  }
  // The snapshot came from a device with a clock ahead of this one.
  const view = openHygiene(createSharedBrowser(), { Date: Clock });
  const stale = openHygiene(view.browser, { Date: Clock });
  await showUnfollowed(view);
  await showUnfollowed(stale);
  await findButton(stale.cards()[0], "移除粉丝").click();
  for (const index of [0, 1]) {
    await findButton(view.cards()[index], "移除粉丝").click();
    const run = findButton(view.cards()[index], "确认移除").click();
    await tick();
    view.calls[index].resolve(response('{"ok":1}'));
    await run;
    now += 10 * 86400000;
  }
  const retry = findButton(stale.cards()[0], "确认移除").click();
  await tick();
  stale.calls[0]?.resolve(response('{"ok":0}'));
  await retry;
  const fresh = openHygiene(view.browser);
  await showUnfollowed(fresh);
  assert(!stale.calls.length && !fresh.cards().some((card) => card.textContent.includes("粉丝2001")),
    "clock skew and reconciliation expiry cannot re-enable a confirmed UID on the reviewed snapshot");

  // An older backup from the same fast clock can also appear to postdate
  // the confirmation. Only an observation later than both times is fresh.
  const key = followerKey(OWNER);
  const state = JSON.parse(view.browser.storage.get(key));
  for (const [capturedAt, selectable] of [
    ["2026-10-05T18:00:00.000Z", false],
    ["2026-10-06T01:00:00.000Z", true],
  ]) {
    state.latestSnapshot.capturedAt = capturedAt;
    view.browser.storage.set(key, JSON.stringify(state));
    const restored = openHygiene(view.browser, { Date: Clock });
    await showUnfollowed(restored);
    const canSelect = (uid) => restored.cards().some((card) =>
      card.textContent.includes("粉丝" + uid) && restored.checkbox(card));
    assert(canSelect("2001") === selectable && !canSelect("2002"),
      capturedAt + ": a restored snapshot must be newer than the reviewed snapshot and the confirmed removal");
  }
}

async function unreadableRemovalConfirmations() {
  const key = "weiboToolkit.followerRemovalPending.v1." + OWNER;
  for (const stage of ["reserve", "confirm"]) {
    const view = openHygiene();
    await showUnfollowed(view);
    const original = JSON.stringify({
      schemaVersion: 1, ownerUid: OWNER,
      pending: { [stage === "reserve" ? "2001" : "2002"]: { confirmedAt: Date.now() } },
    });
    view.browser.storage.set(key, original);
    await findButton(view.cards()[0], "移除粉丝").click();
    const fail = (name) => name === key;
    if (stage === "reserve") view.browser.failRead = fail;
    const running = findButton(view.cards()[0], "确认移除").click();
    await tick();
    view.browser.failRead = fail;
    view.calls[0]?.resolve(response('{"ok":1}'));
    await running;
    assert(view.calls.length === (stage === "reserve" ? 0 : 1) && view.browser.storage.get(key) === original,
      stage + ": a read failure cannot authorize a duplicate removal or discard another confirmation");
    view.browser.failRead = null;
    const reopened = openHygiene(view.browser);
    await showUnfollowed(reopened);
    assert(!reopened.cards().some((card) => card.textContent.includes("粉丝2001") && reopened.checkbox(card)),
      "an unrecorded success stays protected after reopening");
  }
}

async function batchSummaryAfterStorageFailure() {
  const view = openHygiene();
  const root = view.document.body;
  await showUnfollowed(view);
  const input = view.checkbox(view.cards()[0]);
  input.checked = true;
  await input.dispatch("change");
  await findButton(root, "预览移除").click();
  const running = findButton(root, "确认移除 1 个").click();
  await tick();
  view.browser.failRead = (key) => key === "weiboToolkit.followerRemovalPending.v1." + OWNER;
  view.calls[0].resolve(response('{"ok":1}'));
  await running;
  assert(root.textContent.includes("成功1") && root.textContent.includes("无法读取移除保护记录") &&
    !root.textContent.includes("选满下一批") && !view.tab.product.shouldProtectPageUnload(),
    "a failed refresh still shows the confirmed result without offering the next batch");
}

async function stopWhileReservingSendsNothing() {
  const view = openHygiene();
  const root = view.document.body;
  await selectAcrossPages(view);
  await findButton(root, "预览移除").click();
  let grant;
  view.browser.beforeGrant = () => new Promise((resolve) => { grant = resolve; });
  const running = findButton(root, "确认移除 2 个").click();
  await tick();
  assert(grant && !view.calls.length, "the first request is waiting for the lock");
  view.browser.beforeGrant = null;
  await findButton(root, "停止后续操作").click();
  grant();
  await tick();
  assert(!view.calls.length, "a stop requested before the lock was granted must prevent the POST");
  await running;
  assert(view.count() === "已选择：2 / 200" && root.textContent.includes("已停止后续操作。") &&
    !view.browser.storage.has("weiboToolkit.followerRemovalGuard.v1." + OWNER),
    "the stopped batch preserves every unexecuted account without quarantining it");
}

async function editedNoteInvalidatesBatchPreview() {
  const view = openHygiene();
  const root = view.document.body;
  const change = (note) => {
    const t = "2026-10-06T05:00:00Z";
    view.browser.storage.set(notesKey(OWNER), JSON.stringify({
      schemaVersion: 1, ownerUid: OWNER,
      notes: { "2001": { note, tags: [], createdAt: t, updatedAt: t } },
    }));
  };
  change("之前的备注");
  await selectAcrossPages(view);
  await findButton(root, "预览移除").click();
  const confirm = findButton(root, "确认移除 2 个");
  change("请勿移除");
  const pending = confirm.click();
  await tick();
  view.calls[0]?.resolve(response('{"ok":0}'));
  await pending;
  assert(!view.calls.length && findButton(root, "确认移除 2 个") !== confirm && root.textContent.includes("重新核对"),
    "editing an existing off-page note requires a new review even when the protection label does not change");
}

async function notesChangeBeforeDispatch() {
  for (const step of ["single", "second", "unrelated"]) {
    let next;
    const view = openHygiene(createSharedBrowser(), {
      setTimeout(fn, ms) { if (ms === 3000) next = fn; return fn; },
      clearTimeout() {},
    });
    const root = view.document.body;
    const addNote = (uid) => {
      const t = "2026-10-06T05:00:00Z";
      view.browser.storage.set(notesKey(OWNER), JSON.stringify({
        schemaVersion: 1, ownerUid: OWNER,
        notes: { [uid]: { note: "老同学", tags: [], createdAt: t, updatedAt: t } },
      }));
    };
    if (step === "second") {
      await selectAcrossPages(view);
      await findButton(root, "预览移除").click();
      const running = findButton(root, "确认移除 2 个").click();
      await tick();
      assert(view.calls[0].uid === "2001", "the first reviewed account is sent");
      addNote("2051");
      view.calls[0].resolve(response('{"ok":1}'));
      await tick();
      assert(next, "waiting for the next reviewed account");
      next();
      await tick();
      assert(view.calls.length === 1, "a note added during the batch protects the next account");
      await running;
      assert(root.textContent.includes("友人档案已变化") && root.textContent.includes("未执行1"),
        "a protection change stops the batch and reports the remaining count");
    } else {
      await showUnfollowed(view);
      await findButton(view.cards()[0], "移除粉丝").click();
      view.browser.beforeGrant = (name) => {
        if (name !== "weibo-toolkit-follower-state-" + OWNER) return;
        view.browser.beforeGrant = null;
        addNote(step === "single" ? "2001" : "2002");
      };
      const running = findButton(view.cards()[0], "确认移除").click();
      await tick();
      assert(view.calls.length === (step === "single" ? 0 : 1), "only the reviewed profile can invalidate the removal");
      view.calls[0]?.resolve(response('{"ok":0}'));
      await running;
      if (step === "single") assert(view.cards()[0].textContent.includes("老同学") &&
        root.textContent.includes("友人档案已变化"), "single confirmation refreshes the changed profile before a new decision");
    }
    assert(!view.browser.storage.has("weiboToolkit.followerRemovalGuard.v1." + OWNER),
      "a request stopped before dispatch does not leave an uncertain outcome");
  }
}

async function restoredSnapshotsRequireFreshReview() {
  const view = openHygiene();
  const key = followerKey(OWNER);
  await showUnfollowed(view);
  const selected = view.checkbox(view.cards()[0]);
  selected.checked = true;
  await selected.dispatch("change");
  await findButton(view.cards()[0], "写档案").click();
  const state = JSON.parse(view.browser.storage.get(key));
  state.latestSnapshot.records[0].screenName = "备份中的另一个名字";
  view.browser.storage.set(key, JSON.stringify(state));
  await findButton(view.document.body, "← 返回").click();
  assert(view.count() === "已选择：0 / 200", "equal timestamps alone do not transfer a selection across snapshot replacement");
}

async function restoredSnapshotCannotRepeatRemoval() {
  const browser = createSharedBrowser();
  let present = true;
  const p = openTab(browser, [
    "performFollowerUpdate", "readCurrentBackup", "createBackup", "validateBackupText",
    "readV4RestorePreviewTokens", "restoreValidatedBackup", "loadFollowerState", "setFollowerRemovalGuard",
  ], { ownerUid: OWNER, context: {
    AbortController,
    setTimeout: (fn, ms) => setTimeout(fn, ms === 500 ? 0 : ms),
    fetch: async (url) => {
      if (url === "https://weibo.com/") return sessionHomeResponse(OWNER);
      const first = new URL(url).searchParams.get("page") === "1";
      return response(JSON.stringify({
        ok: 1, has_filtered_fans: false, use_sink_stragety: false,
        users: first && present ? [{ id: 2001, idstr: "2001", following: false }] : [],
        previous_cursor: first ? 0 : 1, next_cursor: first && present ? 1 : 0, total_number: present ? 1 : 0,
      }));
    },
  } }).product;
  assert((await p.performFollowerUpdate()).ok, "a live observation establishes the original list");
  const original = p.loadFollowerState(OWNER);
  const data = p.readCurrentBackup({ uid: OWNER });
  const file = p.createBackup(OWNER, data.loaded.state, data.followerStateForBackup, new Date(),
    data.friendNotesForBackup, data.v4DomainsForBackup);
  const view = openHygiene(browser);
  await showUnfollowed(view);
  await findButton(view.cards()[0], "移除粉丝").click();
  const removal = findButton(view.cards()[0], "确认移除").click();
  await tick();
  view.calls[0].resolve(response('{"ok":1}'));
  await removal;
  present = false;
  const scan = await p.performFollowerUpdate();
  assert(scan.ok && scan.reconciledRemovalUids.join() === "2001", "the next scan reconciled this removal");
  const restored = await p.restoreValidatedBackup(p.validateBackupText(JSON.stringify(file), OWNER),
    null, p.loadFollowerState(OWNER).raw, null, p.readV4RestorePreviewTokens(OWNER).tokens);
  assert(restored.ok, "the original v4 backup restored successfully");
  const restoredView = openHygiene(browser);
  await showUnfollowed(restoredView);
  const card = restoredView.cards()[0];
  assert(card && !restoredView.checkbox(card) && findButton(card, "移除粉丝").disabled &&
    !findButton(restoredView.document.body, "更新粉丝快照").disabled,
    "a restored list can be inspected but cannot authorize removal");
  assert(!(await p.setFollowerRemovalGuard(original, "2001", true)).ok &&
    !(await p.setFollowerRemovalGuard(p.loadFollowerState(OWNER), "2001", true)).ok,
    "the write lock rejects both a stale confirmation and a restored baseline");
  assert(JSON.stringify(p.readCurrentBackup({ uid: OWNER }).followerStateForBackup) === JSON.stringify(file.followerState),
    "the local removal restriction is not part of the exported snapshot");
  browser.storage.set("weiboToolkit.followerRemovalGuard.v1." + OWNER, "{broken");
  const damaged = openHygiene(browser);
  assert(damaged.document.body.textContent.includes("无法读取移除保护记录") &&
    !findButton(damaged.document.body, "更新粉丝快照").disabled,
    "a damaged guard cannot disable the action that refreshes the restored list");
  present = true;
  assert((await p.performFollowerUpdate()).ok, "a new observation supersedes the restored list");
  const fresh = openHygiene(browser);
  await showUnfollowed(fresh);
  assert(fresh.checkbox(fresh.cards()[0]) && !findButton(fresh.cards()[0], "移除粉丝").disabled,
    "a freshly observed follower is eligible again");
}

async function reservationRechecksOwnerAndSnapshot() {
  for (const changed of ["owner", "snapshot"]) {
    const view = openHygiene();
    const root = view.document.body;
    await selectAcrossPages(view);
    await findButton(root, "预览移除").click();
    view.browser.beforeGrant = () => {
      view.browser.beforeGrant = null;
      if (changed === "owner") view.account.uid = "1002";
      else {
        // A restored snapshot can carry the original capture time.
        const key = followerKey(OWNER);
        const state = JSON.parse(view.browser.storage.get(key));
        state.latestSnapshot.records[0].ownerFollowing = true;
        view.browser.storage.set(key, JSON.stringify(state));
      }
    };
    const running = findButton(root, "确认移除 2 个").click();
    await tick();
    assert(!view.calls.length, changed + " changed after confirmation, before the first POST");
    await running;
    if (changed === "owner") assert(root.querySelector(".wfr-home"), "return to the new owner's home");
    else assert(root.textContent.includes("请重新打开粉丝体检") && root.textContent.includes("未执行2"),
      "both accounts are reported as unexecuted when the snapshot changes");
  }
}

function registrationUsesDisplayedDay() {
  class LocalDate extends Date {
    local() { return new Date(this.getTime() + 8 * 3600000); }
    getFullYear() { return this.local().getUTCFullYear(); }
    getMonth() { return this.local().getUTCMonth(); }
    getDate() { return this.local().getUTCDate(); }
  }
  const { followerCreatedDate, formatDate } = openTab(createSharedBrowser(), [
    "followerCreatedDate", "formatDate",
  ], { ownerUid: OWNER, context: { Date: LocalDate } }).product;
  const createdAt = "2026-01-01T16:15:00.000Z";
  assert(formatDate(createdAt) === "2026-01-02" && followerCreatedDate({ createdAt }) === formatDate(createdAt),
    "registration filters use the same local calendar day as the card");
}

async function keyboardAfterBulkSelection() {
  const view = openHygiene();
  await showUnfollowed(view);
  const root = view.document.body;
  for (const [label, summary] of [
    ["下一页", "第 2 / 2 页"],
    ["上一页", "第 1 / 2 页"],
    ["选择当前页", "已选择：50 / 200"],
    ["按顺序选满", "已选择：60 / 200"],
    ["清除选择", "已选择：0 / 200"],
  ]) {
    const button = findButton(root, label);
    button.focus();
    await button.click();
    const active = view.document.activeElement;
    assert(button.disabled && active.getAttribute("tabindex") === "-1" && active.textContent.includes(summary),
      label + ": keyboard focus stays on the updated count when the action disables itself");
  }
}

async function invalidThresholdSurvivesNavigation() {
  const view = openHygiene();
  const root = view.document.body;
  await showUnfollowed(view);
  const number = () => findAll(root, (node) => node.type === "number")[0];
  number().value = "-1";
  await number().dispatch("change");
  await findButton(root, "移除记录").click();
  await findButton(root, "← 返回").click();
  assert(number().value === "-1" && !view.cards().length && root.textContent.includes("非负整数"),
    "returning from the log cannot silently drop an invalid condition and broaden the list");
  // A native number input containing only a minus sign reports an empty value.
  const unfinished = number();
  unfinished.value = "";
  unfinished.validity = { badInput: true };
  await unfinished.dispatch("input");
  await findButton(root, "移除记录").click();
  assert(view.document.activeElement === unfinished && !view.cards().length && root.textContent.includes("非负整数"),
    "an unfinished native number must be corrected before leaving the filter form");
  unfinished.validity.badInput = false;
  const date = findAll(root, (node) => node.type === "date")[0];
  date.validity = { badInput: true };
  await findButton(root, "未认证").click();
  await findButton(root, "按顺序选满").click();
  await findButton(root, "移除记录").click();
  assert(view.document.activeElement === date && !view.cards().length && view.count() === "已选择：0 / 200" &&
    date.getAttribute("aria-invalid") === "true" && root.textContent.includes("注册日期"),
    "an unfinished native date cannot broaden a quick filter or be lost on navigation");
}

async function invalidThresholdAndUnsafePresetWrites() {
  const view = openHygiene();
  const root = view.document.body;
  const key = "weiboToolkit.followerHygienePresets.v1." + OWNER;
  await showUnfollowed(view);
  const number = findAll(root, (node) => node.type === "number")[0];
  const name = findAll(root, (node) => node.placeholder === "方案名称")[0];
  const save = findButton(root, "保存当前条件");
  name.value = "测试";
  for (const value of ["-1", "0.5", "9007199254740992"]) {
    number.value = value;
    await number.dispatch("change");
    await save.click();
    assert(!view.cards().length && number.getAttribute("aria-invalid") === "true" &&
      root.textContent.includes("非负整数") && !view.browser.storage.has(key),
      "an invalid threshold cannot silently enlarge the match set or be saved");
  }
  number.value = "0";
  await number.dispatch("change");
  assert(view.cards().length === 50, "zero remains a valid upper bound");
  await save.click();
  const remove = findButton(root, "删除方案");
  const original = view.browser.storage.get(key);
  for (const control of [save, remove]) {
    view.browser.beforeGrant = () => {
      view.browser.beforeGrant = null;
      view.account.uid = "1002";
    };
    const pending = control.click();
    assert(save.disabled && remove.disabled, "both mutating actions wait for the same pending lock");
    await pending;
    assert(view.browser.storage.get(key) === original && root.textContent.includes("账号已变化"),
      "owner is rechecked inside the preset lock");
    view.account.uid = OWNER;
  }
  const newer = JSON.parse(original);
  newer.presets[0].filters.statusesMax = 33;
  const changed = JSON.stringify(newer);
  view.browser.storage.set(key, changed);
  await remove.click();
  assert(view.browser.storage.get(key) === changed && root.textContent.includes("另一个标签页"),
    "a newer version of the selected preset cannot be deleted by a stale view");
  const bad = JSON.stringify({ schemaVersion: 1, presets: [{ name: "other", filters: { followersMax: -1 } }] });
  view.browser.storage.set(key, bad);
  await save.click();
  assert(view.browser.storage.get(key) === bad && root.textContent.includes("方案无法读取"),
    "saving another preset must not rewrite a corrupt threshold as no limit");
  view.browser.storage.set(key, "{broken");
  await save.click();
  assert(view.browser.storage.get(key) === "{broken" && root.textContent.includes("方案无法读取"),
    "corrupt storage is distinguished from an empty list before writing");
}

async function hiddenProtectionChangesRequireReview() {
  const browser = createSharedBrowser();
  seedFollowers(browser, OWNER);
  const state = JSON.parse(browser.storage.get(followerKey(OWNER)));
  state.latestSnapshot.records[0].ownerFollowing = null;
  browser.storage.set(followerKey(OWNER), JSON.stringify(state));
  const view = openHygiene(browser);
  const root = view.document.body;
  const unverified = findAll(root, (node) => node.tagName === "INPUT" && node.type === "checkbox" &&
    node.parentNode.textContent.includes("未认证"))[0];
  unverified.checked = true;
  await unverified.dispatch("change");
  await findButton(root, "按顺序选满").click();
  const first = view.checkbox(view.cards()[0]);
  assert(view.count() === "已选择：59 / 200" && !first.checked, "unknown follow status skips automatic selection");
  first.checked = true;
  await first.dispatch("change");
  await findButton(root, "预览移除").click();
  assert(findAll(root, (node) => node.tagName === "LI")[0].textContent.includes("关注状态未知"),
    "manual selection keeps the unknown relationship visible in the preview");
  browser.storage.set(notesKey(OWNER), "{broken");
  const confirmation = findButton(root, "确认移除 60 个");
  const pending = confirmation.click();
  await tick();
  const updated = findAll(root, (node) => node.classList.contains("wfr-removal-confirm"))[0];
  assert(!view.calls.length && updated?.textContent.includes("友人档案现在无法读取"),
    "a lost protection source requires a new preview even when there were no noted accounts");
  await pending;
}

async function loggingAndBatchWait() {
  const timers = new Map();
  const view = openHygiene(createSharedBrowser(), {
    setTimeout(callback, ms) { timers.set(callback, ms); return callback; },
    clearTimeout(id) { timers.delete(id); },
  });
  await selectAcrossPages(view);
  const root = view.document.body;
  let releaseLog;
  view.browser.beforeGrant = (name) => {
    if (name.includes("follower-removal-log")) return new Promise((resolve) => { releaseLog = resolve; });
  };
  await findButton(root, "预览移除").click();
  const running = findButton(root, "确认移除 2 个").click();
  await tick();
  view.calls[0].resolve(response('{"ok":1}'));
  await tick();
  const waiting = () => [...timers.values()].includes(3000);
  assert(releaseLog && !waiting() && view.tab.product.shouldProtectPageUnload(),
    "confirmed removals await the local log before advancing or releasing the unload guard");
  const key = "weiboToolkit.followerRemovalLog.v1." + OWNER;
  view.browser.storage.set(key, "{broken");
  releaseLog();
  await tick();
  assert(waiting() && root.textContent.includes("等待下一次移除"), "the inter-request pause is announced as a wait");
  await findButton(root, "停止后续操作").click();
  await tick();
  assert(!waiting() && !view.tab.product.shouldProtectPageUnload() && view.calls.length === 1,
    "stopping during the pause cancels only the timer, without waiting or sending another request");
  await running;
  assert(root.textContent.includes("移除记录未能保存") && root.textContent.includes("成功1") &&
    view.browser.storage.get(key) === "{broken", "log failure is reported separately from a confirmed removal");
}

async function heldBatchCanBeStopped() {
  const view = openHygiene();
  const oldInput = await selectAcrossPages(view);
  await findButton(view.document.body, "预览移除").click();
  const held = view.overlay();
  const running = findButton(view.document.body, "确认移除 2 个").click();
  await tick();
  assert(view.calls.length === 1 && view.calls[0].uid === "2001", "only the first POST is in flight");
  view.tab.product.closePanel();
  view.menus.get("Weibo Toolkit：打开工具箱")();
  assert(view.overlay() === held, "closePanel and the registered GM menu cannot replace a running batch");
  assert(view.cards().every((card) => !view.checkbox(card)), "running cards expose no selectable checkbox");
  assert(view.document.body.querySelector(".wfr-hygiene-chip").disabled &&
    view.document.body.querySelector(".wfr-hygiene-quick").querySelectorAll("button").every((b) => b.disabled),
    "filters cannot change a running batch");
  oldInput.checked = false;
  await oldInput.dispatch("change");
  assert(view.count() === "已选择：2 / 200", "a queued event from an old checkbox cannot change the selection");
  const stop = findButton(held, "停止后续操作");
  for (let node = stop; node; node = node.parentNode) assert(!node.hidden, "the stop control stays visible");
  assert(!stop.disabled && view.document.body.contains(stop), "the stop control remains attached and usable");
  const runningBars = () => findAll(view.document.body, (node) => node.classList.contains("wfr-selection-bar-running"));
  assert(runningBars().length === 1, "a running batch marks its bar, so it keeps floating in a small window");
  await stop.click();
  const waitingFocus = view.document.activeElement;
  view.calls[0].resolve(response('{"ok":1}'));
  await running;
  assert(waitingFocus !== stop && waitingFocus.getAttribute("tabindex") === "-1" &&
    waitingFocus.textContent.includes("正在等待当前操作"),
    "requesting a stop moves focus from the disabled button to the waiting status");
  const resultFocus = view.document.activeElement;
  assert(held.contains(resultFocus) && resultFocus.getAttribute("tabindex") === "-1" &&
    resultFocus.textContent === "已停止后续操作。",
    "a stopped batch focuses its result when the waiting status disappears");
  assert(view.calls.length === 1, "stop prevents the remaining POST");
  const kept = view.cards().find((card) => card.textContent.includes("粉丝2051"));
  assert(view.count() === "已选择：1 / 200" && kept && view.checkbox(kept).checked,
    "the unexecuted account stays selected, including after the stale checkbox event");
  assert(!view.cards().some((card) => card.textContent.includes("粉丝2001")),
    "the removed account drops out of the list without a new snapshot");
  assert(
    findAll(view.document.body, (node) => node.tagName === "BUTTON" && node.textContent === "选满下一批并预览").length === 0,
    "a batch the user stopped does not offer the next-batch shortcut"
  );
  assert(runningBars().length === 0, "the mark is gone once the batch has ended");
  view.tab.product.closePanel();
  assert(!view.overlay(), "completion releases the panel exit lock");
}

async function uncertainSingleInvalidatesBatch() {
  const view = openHygiene();
  await selectAcrossPages(view);
  const remove = findButton(view.cards()[0], "移除粉丝");
  await remove.click();
  const cancel = findButton(view.cards()[0], "取消");
  const cancelledConfirm = findButton(view.cards()[0], "确认移除");
  assert(view.document.activeElement === cancel, "single removal defaults to cancel");
  await cancel.click();
  const detached = cancelledConfirm.click();
  await tick();
  assert(view.document.activeElement === remove && !remove.disabled && view.calls.length === 0,
    "cancel returns to the original enabled button without a request");
  await detached;
  await findButton(view.document.body, "预览移除").click();
  const oldConfirm = findButton(view.document.body, "确认移除 2 个");
  await findButton(view.cards()[0], "移除粉丝").click();
  assert(!view.document.body.contains(oldConfirm), "a single preview replaces the batch preview immediately");
  const single = findButton(view.cards()[0], "确认移除").click();
  await tick();
  assert(view.calls.length === 1 && view.calls[0].uid === "2051", "the single request targets the reviewed card");
  view.calls[0].resolve(response("malformed JSON"));
  await single;
  assert(view.cards()[0].textContent.includes("结果待确认"), "unknown results quarantine the card");
  assert(!view.document.body.contains(oldConfirm), "the earlier batch confirmation is invalidated");
  const stale = oldConfirm.click();
  await tick();
  assert(view.calls.length === 1, "a detached old confirmation cannot retry the uncertain UID");
  await stale;
  await findButton(view.document.body, "预览移除").click();
  const current = findAll(view.document.body, (node) => node.classList.contains("wfr-confirm-list"))[0];
  assert(current.textContent.includes("粉丝2001") && !current.textContent.includes("粉丝2051"),
    "the new plan includes only the remaining eligible selection");
}

async function uncertainRemovalFollowsSnapshot() {
  class RemovalClock extends Date {
    static now() { return Date.parse("2026-10-06T12:00:00.000Z"); }
  }
  for (const mode of ["single", "batch"]) {
    const view = openHygiene(createSharedBrowser(), { Date: RemovalClock });
    await showUnfollowed(view);
    let running;
    if (mode === "single") {
      await findButton(view.cards()[0], "移除粉丝").click();
      running = findButton(view.cards()[0], "确认移除").click();
    } else {
      const input = view.checkbox(view.cards()[0]);
      input.checked = true;
      await input.dispatch("change");
      await findButton(view.document.body, "预览移除").click();
      running = findButton(view.document.body, "确认移除 1 个").click();
    }
    await tick();
    view.calls[0].resolve(response("malformed JSON"));
    await running;
    const card = () => view.cards().find((node) => node.textContent.includes("粉丝2001"));
    assert(!view.checkbox(card()) && card().textContent.includes("结果待确认"), "an unknown outcome quarantines the card");
    const originalMessage = view.state().messages.get("2001");
    const kept = view.checkbox(view.cards().find((node) => node.textContent.includes("粉丝2002")));
    kept.checked = true;
    await kept.dispatch("change");

    for (const destination of ["note", "log"]) {
      if (destination === "note") await findButton(card(), "写档案").click();
      else await findButton(view.document.body, "移除记录").click();
      await findButton(view.document.body, "← 返回").click();
      assert(!view.checkbox(card()) && card().textContent.includes("结果待确认"),
        `${mode}: returning from ${destination} must keep the unknown result quarantined`);
      assert(view.state().messages.get("2001") === originalMessage,
        "the original outcome explanation survives navigation");
      assert(view.state().selectedUids.has("2002"), "the other reviewed selection survives navigation");
    }
    await findButton(view.document.body, "按顺序选满").click();
    assert(!view.state().selectedUids.has("2001"), "bulk selection still skips the quarantined account");
    assert(view.calls.length === 1, "child-view navigation never retries the removal");

    view.tab.product.closePanel();
    view.tab.product.showFollowerHygiene();
    await showUnfollowed(view);
    assert(!view.checkbox(card()) && card().textContent.includes("结果待确认"),
      mode + ": closing the entire panel does not release an unknown result");
    const reopened = openHygiene(view.browser);
    await showUnfollowed(reopened);
    await findButton(reopened.document.body, "按顺序选满").click();
    assert(!reopened.checkbox(reopened.cards()[0]) && reopened.count() === "已选择：59 / 200",
      "a fresh page reading the same snapshot must also skip the uncertain account");
    assert(!view.browser.storage.has("weiboToolkit.followerRemovalPending.v1." + OWNER) &&
      !view.browser.storage.has("weiboToolkit.followerRemovalLog.v1." + OWNER),
      "an uncertain outcome is never recorded as a confirmed removal");
    await findButton(reopened.cards()[1], "写档案").click();
    const state = JSON.parse(view.browser.storage.get(followerKey(OWNER)));
    const original = state.latestSnapshot.capturedAt;
    state.latestSnapshot.capturedAt = "2026-10-05T00:00:00.000Z";
    view.browser.storage.set(followerKey(OWNER), JSON.stringify(state));
    const older = openHygiene(view.browser, { Date: RemovalClock });
    await showUnfollowed(older);
    assert(!older.checkbox(older.cards()[0]), "restoring an older snapshot cannot release an uncertain request");
    await findButton(older.cards()[1], "移除粉丝").click();
    const rejected = findButton(older.cards()[1], "确认移除").click();
    await tick();
    older.calls[0].resolve(response('{"ok":0}'));
    await rejected;
    state.latestSnapshot.capturedAt = original;
    view.browser.storage.set(followerKey(OWNER), JSON.stringify(state));
    const back = openHygiene(view.browser);
    await showUnfollowed(back);
    assert(!back.checkbox(back.cards()[0]), "a request on the older snapshot preserves the newer quarantine");
    state.latestSnapshot.capturedAt = "2026-10-06T08:00:00.000Z";
    view.browser.storage.set(followerKey(OWNER), JSON.stringify(state));
    const intermediate = openHygiene(view.browser);
    await showUnfollowed(intermediate);
    assert(!intermediate.checkbox(intermediate.cards()[0]),
      "a backup newer than the original snapshot but older than the POST cannot resolve the request");
    state.latestSnapshot.capturedAt = "2026-10-07T00:00:00.000Z";
    view.browser.storage.set(followerKey(OWNER), JSON.stringify(state));
    await findButton(reopened.document.body, "← 返回").click();
    assert(reopened.checkbox(reopened.cards()[0]) && reopened.count() === "已选择：0 / 200",
      "a different snapshot releases old uncertainty and requires a new selection");
  }
}

async function composingFilterKeepsSelection() {
  const jobs = new Map();
  const view = openHygiene(createSharedBrowser(), {
    setTimeout(fn, ms) { jobs.set(fn, ms); return fn; },
    clearTimeout(fn) { jobs.delete(fn); },
  });
  await selectAcrossPages(view);
  const query = findAll(view.document.body, (n) => n.tagName === "INPUT" && n.type === "search")[0];
  function runFilters() {
    for (const [fn, ms] of jobs) if (ms === 160) { jobs.delete(fn); fn(); }
  }
  await query.dispatch("compositionstart");
  query.value = "fensi";
  await query.dispatch("input", { isComposing: true });
  await findButton(view.document.body, "未认证").click();
  runFilters();
  assert(view.count() === "已选择：2 / 200" && findButton(view.document.body, "未认证").getAttribute("aria-pressed") === "false",
    "a pause or shortcut during composition cannot apply an unfinished query");
  query.value = "粉丝2001";
  await query.dispatch("compositionend");
  runFilters();
  assert(view.count() === "已选择：0 / 200" && view.cards().length === 1,
    "the committed filter is applied normally");
  query.value = "粉丝2002";
  await query.dispatch("input");
  await query.dispatch("compositionstart");
  await query.dispatch("compositionend");
  runFilters();
  assert(view.cards().length === 1 && view.cards()[0].textContent.includes("粉丝2002"),
    "cancelling IME composition still applies an earlier committed input waiting for its debounce");
  // Pressing a chip blurs the search field. Its change fires before the click.
  const chip = findButton(view.document.body, "关键词 粉丝2002 ×");
  await query.dispatch("change");
  await chip.click();
  assert(query.value === "" && view.cards().length === 50,
    "a committed input keeps the pressed chip attached until its first click");
  query.value = "粉丝2003";
  await query.dispatch("input");
  await findButton(view.document.body, "未认证").click();
  await findButton(view.document.body, "选择当前页").click();
  runFilters();
  assert(view.count() === "已选择：1 / 200" && view.cards()[0].textContent.includes("粉丝2003"),
    "a shortcut consumes the pending query once without a late reset of the new selection");
}

async function selectPageKeepsReviewedUids() {
  const view = openHygiene();
  const root = view.document.body;
  await findButton(root, "无友人档案").click();
  await findButton(root, "下一页").click();
  const last = view.checkbox(view.cards()[9]);
  last.checked = true;
  await last.dispatch("change");
  await findButton(root, "上一页").click();

  // Another tab adds a note. The refreshed first page now ends in 2051.
  const time = "2026-10-06T01:00:00.000Z";
  view.browser.storage.set(notesKey(OWNER), JSON.stringify({
    schemaVersion: 1, ownerUid: OWNER,
    notes: { 2001: { note: "新档案", tags: [], createdAt: time, updatedAt: time } },
  }));
  await findButton(root, "选择当前页").click();
  const selected = view.state().selectedUids;
  assert(selected.size === 50 && selected.has("2060") && !selected.has("2001") &&
    !selected.has("2051") && view.cards()[49].textContent.includes("粉丝2051") &&
    !view.checkbox(view.cards()[49]).checked,
    "select-page keeps earlier selections but cannot select a replacement from another page");

  const query = findAll(root, (node) => node.type === "search")[0];
  query.value = "粉丝2052";
  await query.dispatch("input");
  await findButton(root, "选择当前页").click();
  assert(view.cards().length === 1 && view.cards()[0].textContent.includes("粉丝2052") &&
    !view.checkbox(view.cards()[0]).checked && !selected.size,
    "a pending filter cannot silently select an entirely new page");
  await findButton(root, "选择当前页").click();
  assert(selected.has("2052") && !view.calls.length, "a fresh click selects the newly visible account");
}

async function selectionTracksNoteFilters() {
  const view = openHygiene();
  const root = view.document.body;
  const mode = findAll(root, (node) => node.tagName === "SELECT" && node.textContent.includes("仅看无档案"))[0];
  mode.value = "WITHOUT_NOTE";
  await mode.dispatch("change");
  for (const card of view.cards().slice(0, 2)) {
    const input = view.checkbox(card);
    input.checked = true;
    await input.dispatch("change");
  }
  const time = "2026-10-06T01:00:00.000Z";
  const note = { note: "有档案", tags: [], createdAt: time, updatedAt: time };
  const setNotes = (notes) => view.browser.storage.set(notesKey(OWNER), JSON.stringify({
    schemaVersion: 1, ownerUid: OWNER, notes,
  }));
  setNotes({ 2001: note });
  await findButton(root, "下一页").click();
  assert(view.count() === "已选择：1 / 200", "paging drops only selections that no longer match");
  await findButton(root, "预览移除").click();
  const rows = root.querySelector(".wfr-confirm-list").querySelectorAll("li");
  assert(rows.length === 1 && rows[0].querySelector("strong").textContent === "粉丝2002" &&
    rows[0].querySelector("small").textContent === "UID 2002",
    "the count and the cross-page confirmation describe the same accounts");
  setNotes({ 2001: note, 2002: note });
  const attempted = findButton(root, "确认移除 1 个").click();
  await tick();
  assert(view.calls.length === 0, "the last click must not send a stale plan");
  await attempted;
  assert(!root.querySelector(".wfr-confirm-list") && view.count() === "已选择：0 / 200" &&
    findButton(root, "预览移除").disabled && view.document.activeElement === root.querySelector(".wfr-selection-count"),
    "an invalidated review returns focus to the updated selection count");

  mode.value = "WITH_NOTE";
  await mode.dispatch("change");
  for (const card of view.cards()) {
    const input = view.checkbox(card);
    input.checked = true;
    await input.dispatch("change");
  }
  await findButton(root, "预览移除").click();
  setNotes({});
  await root.querySelector(".wfr-preview-deselect").click();
  assert(!root.querySelector(".wfr-batch-preview") && !view.cards().length && !view.calls.length &&
    root.contains(view.document.activeElement) && view.document.activeElement.textContent.includes("没有符合筛选条件"),
    "a deselection that invalidates every remaining result focuses the empty state");
}

async function finalConfirmationRechecksState() {
  for (const changed of ["selection", "eligibility", "confirmed elsewhere", "unknown elsewhere"]) {
    const view = openHygiene();
    await selectAcrossPages(view);
    await findButton(view.document.body, "预览移除").click();
    const confirm = findButton(view.document.body, "确认移除 2 个");
    // Bypass the normal UI invalidation deliberately: the final guard must also
    // protect a still-attached confirmation if its captured plan became stale.
    if (changed === "selection") view.state().selectedUids.delete("2051");
    else if (changed === "eligibility") view.state().uncertainRemovalUids.add("2051");
    else {
      const other = openHygiene(view.browser);
      await showUnfollowed(other);
      await findButton(other.document.body, "下一页").click();
      await findButton(other.cards()[0], "移除粉丝").click();
      const running = findButton(other.cards()[0], "确认移除").click();
      await tick();
      assert(other.calls[0].uid === "2051", "the other tab targets the second selected UID");
      other.calls[0].resolve(response(changed === "confirmed elsewhere" ? '{"ok":1}' : "unknown"));
      await running;
    }
    const attempted = confirm.click();
    await tick();
    assert(view.calls.length === 0, `${changed} changes must be rechecked before any POST`);
    await attempted;
    assert(!view.document.body.contains(confirm), "a stale plan is replaced by another preview");
    assert(view.count() === "已选择：1 / 200", "the toolbar agrees with the refreshed plan");
    findButton(view.document.body, "确认移除 1 个");
    const current = findAll(view.document.body, (node) => node.classList.contains("wfr-confirm-list"))[0];
    assert(current.textContent.includes("粉丝2001") && !current.textContent.includes("粉丝2051"),
      "the new preview contains only currently selected, eligible accounts");
  }
}

// Filling the selection takes accounts in result order, across pages, and what
// it selected is exactly what the confirmation then lists.
async function fillSelectsInResultOrder() {
  const view = openHygiene();
  view.filter.checked = true;
  await view.filter.dispatch("change");
  await findButton(view.document.body, "按顺序选满").click();
  assert(view.count() === "已选择：60 / 200", "every eligible match is selected, not only the visible page");
  assert(view.cards().every((card) => view.checkbox(card).checked), "visible cards reflect the filled selection");
  await findButton(view.document.body, "预览移除").click();
  const rows = view.document.body.querySelector(".wfr-confirm-list").querySelectorAll("li");
  assert(
    rows.length === 60 && rows.every((row, i) => row.querySelector("strong").textContent === "粉丝" + (2001 + i) &&
      row.querySelector("small").textContent === "UID " + (2001 + i)) &&
    view.document.body.querySelector(".wfr-batch-preview").textContent.includes("至少等待 2 分 57 秒"),
    "the confirmation lists every filled account in result order"
  );
  const body = view.document.body.querySelector(".wfr-body");
  const list = () => body.querySelector(".wfr-confirm-list");
  body.scrollTop = 170;
  list().scrollTop = 430;
  await findButton(rows[10], "取消选择").click();
  assert(body.scrollTop === 170 && list().scrollTop === 430 &&
    view.document.activeElement === findButton(list().children[10], "取消选择") &&
    list().children[10].textContent.includes("UID 2012"),
    "editing the list keeps both scroll positions and focuses the next safe action");
  assert(view.calls.length === 0, "filling and previewing send nothing");
}

// A saved filter set decides which accounts get selected, so a stored value is
// never applied as found: it is normalised again, and malformed entries are
// dropped rather than guessed at.
async function presetDatesCannotDisappear() {
  const browser = createSharedBrowser();
  const { validateBackupText, emptyState } = openTab(browser, ["validateBackupText", "emptyState"]).product;
  const presets = (filters) => ({ schemaVersion: 1, presets: [{ name: "注册时间", filters }] });
  const validate = (filters) => validateBackupText(JSON.stringify({
    backupFormat: "weibo-toolkit.friend-radar", backupVersion: 4, ownerUid: OWNER,
    state: emptyState(OWNER), followerState: null, friendNotes: null, followerRemovalLog: null,
    followerHygienePresets: presets(filters), usageState: null, profileVisits: null,
  }), OWNER);
  for (const filters of [{}, { createdBefore: null, createdAfter: "" }, { createdAfter: "2024-02-29" }]) {
    assert(validate(filters).ok, "legacy empty bounds and valid leap days remain restorable");
  }
  for (const filters of [{ createdBefore: "2026-13-31" }, { createdAfter: "2026-02-29" },
    { createdBefore: "0000-01-01" }, { createdAfter: 0 }]) {
    assert(validate(filters).reason === "INVALID_FOLLOWER_HYGIENE_PRESETS",
      "v4 restore cannot silently drop a malformed registration date");
  }

  const key = "weiboToolkit.followerHygienePresets.v1." + OWNER;
  const raw = JSON.stringify(presets({ createdBefore: "2026-13-31", ownerNotFollowing: true }));
  browser.storage.set(key, raw);
  const view = openHygiene(browser);
  const root = view.document.body;
  await findButton(root, "高级筛选").click();
  const select = root.querySelector(".wfr-hygiene-presets").querySelector("select");
  select.value = "注册时间";
  await select.dispatch("change");
  assert(!select.value && !view.cards().length && root.textContent.includes("未应用此方案") &&
    browser.storage.get(key) === raw, "a salvaged preset cannot apply a broader list than its stored dates");
}

async function presetsAreSavedAndNormalised() {
  const view = openHygiene();
  const key = "weiboToolkit.followerHygienePresets.v1." + OWNER;
  view.filter.checked = true;
  await view.filter.dispatch("change");
  const name = findAll(view.document.body, (node) => node.tagName === "INPUT" && node.placeholder === "方案名称")[0];
  name.value = "未关注";
  await findButton(view.document.body, "保存当前条件").click();
  const saved = JSON.parse(view.browser.storage.get(key)).presets;
  assert(
    saved.length === 1 && saved[0].name === "未关注" && saved[0].filters.ownerNotFollowing === true &&
      !("activeCount" in saved[0].filters),
    `the current conditions are stored under the given name: ${JSON.stringify(saved)}`
  );

  const browser = createSharedBrowser();
  browser.storage.set(key, JSON.stringify({ schemaVersion: 1, presets: [
    { name: "坏数据", filters: { mode: "NOPE", followersMax: "-5", statusesMax: "12", createdAfter: "2026-13-40", sourceCategories: "x", unverified: "yes" } },
    { name: "坏数据", filters: {} },
    { name: "", filters: {} },
    { name: "名".repeat(21), filters: {} },
    "not an object",
  ] }));
  const { loadHygienePresets } = openTab(browser, ["loadHygienePresets"], { ownerUid: OWNER }).product;
  const loaded = loadHygienePresets(OWNER);
  assert(loaded.length === 1 && loaded[0].name === "坏数据", `malformed and duplicate entries are dropped: ${JSON.stringify(loaded)}`);
  const filters = loaded[0].filters;
  assert(
    filters.mode === "ALL" && filters.followersMax === null && filters.statusesMax === 12 &&
      filters.createdAfter === null && filters.unverified === false && filters.sourceCategories.length === 0,
    `stored conditions are normalised, never applied as found: ${JSON.stringify(filters)}`
  );
  browser.storage.set(key, "{broken");
  assert(loadHygienePresets(OWNER).length === 0, "an unreadable preset list is an empty one");

  // Another tab saved meanwhile. This panel still holds the list it read when
  // it was opened; saving must add to the stored list, not write the old one back.
  const stored = () => JSON.parse(view.browser.storage.get(key)).presets.map((preset) => preset.name);
  const other = (label) => ({ name: label, filters: { unverified: true } });
  view.browser.storage.set(key, JSON.stringify({ schemaVersion: 1, presets: [...saved, other("另一个标签页的方案")] }));
  name.value = "第二个方案";
  await findButton(view.document.body, "保存当前条件").click();
  assert(
    JSON.stringify(stored()) === JSON.stringify(["未关注", "另一个标签页的方案", "第二个方案"]),
    `a save keeps what another tab stored: ${JSON.stringify(stored())}`
  );
  // A name this panel has never seen but another tab has just used is not replaced.
  const before = view.browser.storage.get(key);
  view.browser.storage.set(key, JSON.stringify({ schemaVersion: 1, presets: [...JSON.parse(before).presets, other("撞名方案")] }));
  const clashed = view.browser.storage.get(key);
  name.value = "撞名方案";
  await findButton(view.document.body, "保存当前条件").click();
  assert(view.browser.storage.get(key) === clashed, "a same-named set from another tab is not silently overwritten");

  // A draft must keep the same conflict protection across a trip to the log.
  const root = view.document.body;
  await findButton(root, "高级筛选").click();
  name.value = "新草稿";
  await findButton(root, "移除记录").click();
  const concurrent = JSON.stringify({ schemaVersion: 1, presets: [...JSON.parse(clashed).presets, other("新草稿")] });
  view.browser.storage.set(key, concurrent);
  await findButton(root, "← 返回").click();
  assert(root.querySelector(".wfr-hygiene-presets").parentNode.querySelector(".wfr-hygiene-preset-status")
    .textContent.includes("另一个标签页") && view.filter.checked,
    "returning keeps the draft criteria and warns about a new name conflict");
  await findButton(root, "保存当前条件").click();
  assert(view.browser.storage.get(key) === concurrent,
    "the restored draft cannot overwrite a previously unseen same-name preset");
}

// After a batch the removed accounts leave the list by themselves, so the next
// batch can be picked without a new snapshot; and they stay out after the panel
// is reopened, because the snapshot still lists them.
async function nextBatchNeedsNoNewSnapshot() {
  const view = openHygiene();
  const names = () => view.cards().map((card) => card.textContent);
  const listed = (uid) => names().some((text) => text.includes("粉丝" + uid));
  view.filter.checked = true;
  await view.filter.dispatch("change");
  for (const index of [0, 1]) {
    const input = view.checkbox(view.cards()[index]);
    input.checked = true;
    await input.dispatch("change");
  }
  await findButton(view.document.body, "预览移除").click();
  const running = findButton(view.document.body, "确认移除 2 个").click();
  for (let done = 0; done < 2; done += 1) {
    while (view.calls.length <= done) await tick();
    view.calls[done].resolve(response('{"ok":1}'));
  }
  await running;
  assert(view.calls.length === 2, "both selected accounts were sent");
  assert(!listed(2001) && !listed(2002) && listed(2003), "removed accounts drop out and the next ones move up");
  assert(view.count() === "已选择：0 / 200", "nothing is left selected after a clean batch");
  // Removal cannot be undone, so each confirmed one leaves a local line.
  for (let turn = 0; turn < 5; turn += 1) await tick();
  const log = JSON.parse(view.browser.storage.get("weiboToolkit.followerRemovalLog.v1." + OWNER));
  assert(
    log.ownerUid === OWNER && log.entries.length === 2 &&
      log.entries.map((entry) => entry.screenName).sort().join() === "粉丝2001,粉丝2002" &&
      log.entries.every((entry) => Number.isFinite(Date.parse(entry.removedAt))),
    `confirmed removals are logged with name and time: ${JSON.stringify(log)}`
  );

  await findButton(view.document.body, "选满下一批并预览").click();
  const preview = findAll(view.document.body, (node) => node.tagName === "LI").map((node) => node.querySelector("strong").textContent);
  assert(
    preview.length === 58 && preview[0] === "粉丝2003" && !preview.includes("粉丝2001"),
    "the next batch is drawn from what is left, and is only a preview"
  );
  assert(view.calls.length === 2, "previewing the next batch sends nothing");

  await findButton(view.document.body, "取消").click();
  view.tab.product.closePanel();
  view.tab.product.showFollowerHygiene();
  const filter = findAll(view.document.body, (node) => node.tagName === "LABEL" && node.textContent === "未关注 TA")[0].childNodes[0];
  filter.checked = true;
  await filter.dispatch("change");
  assert(!listed(2001) && !listed(2002) && listed(2003), "a reopened panel still leaves the removed accounts out");
}

// The bulk selectors leave alone the accounts the user has written a note
// about. One of them can still be ticked by hand, and the confirmation says
// which it is.
async function bulkSelectionSkipsProtectedAccounts() {
  const view = openHygiene();
  const T = "2026-09-01T08:00:00.000Z";
  view.browser.storage.set(notesKey(OWNER), JSON.stringify({
    schemaVersion: 1, ownerUid: OWNER,
    notes: { 2002: { note: "老同学", tags: [], createdAt: T, updatedAt: T } },
  }));
  view.filter.checked = true;
  await view.filter.dispatch("change");
  const noted = () => view.cards().find((card) => card.textContent.includes("粉丝2002"));
  assert(noted().textContent.includes("有友人档案"), "the card says why bulk selection skips it");
  await findButton(view.document.body, "选择当前页").click();
  assert(view.count() === "已选择：49 / 200" && !view.checkbox(noted()).checked, "select-page skips the noted account");
  await findButton(view.document.body, "清除选择").click();
  await findButton(view.document.body, "按顺序选满").click();
  assert(view.count() === "已选择：59 / 200" && !view.checkbox(noted()).checked, "fill skips the noted account");
  const input = view.checkbox(noted());
  input.checked = true;
  await input.dispatch("change");
  assert(view.count() === "已选择：60 / 200", "a protected account can still be ticked by hand");
  await findButton(view.document.body, "预览移除").click();
  const protectedNames = () => view.document.body.querySelectorAll(".wfr-preview-account")
    .filter((row) => row.querySelector(".wfr-hygiene-protected")?.textContent.includes("有友人档案"))
    .map((row) => row.querySelector("strong").textContent);
  assert(protectedNames().includes("粉丝2002"), "the confirmation marks the protected account");

  // Notes written elsewhere after the accounts were selected. Opening the
  // confirmation reads them again, and so does the final click: a list that no
  // longer says what it should is shown again instead of being carried out.
  const writeNotes = (uids) => view.browser.storage.set(notesKey(OWNER), JSON.stringify({
    schemaVersion: 1, ownerUid: OWNER,
    notes: Object.fromEntries(uids.map((uid) => [uid, { note: "后来写的", tags: [], createdAt: T, updatedAt: T }])),
  }));
  await findButton(view.document.body, "取消").click();
  writeNotes(["2002", "2003"]);
  await findButton(view.document.body, "预览移除").click();
  assert(protectedNames().includes("粉丝2003"), "a note added after selection is marked when the confirmation opens");
  writeNotes(["2002", "2003", "2004"]);
  await findButton(view.document.body, "确认移除 60 个").click();
  assert(view.calls.length === 0, "a change in protection after the preview stops the final confirmation");
  assert(protectedNames().includes("粉丝2004"), "and the list is shown again with the new mark");
  await findButton(view.document.body, "取消").click();

  // Notes that can no longer be read weaken the protection. That must be said
  // on the page at the moment it starts to matter, not only after a redraw.
  await findButton(view.document.body, "清除选择").click();
  view.browser.storage.set(notesKey(OWNER), "{broken");
  await findButton(view.document.body, "选择当前页").click();
  const text = view.document.body.textContent;
  assert(text.includes("友人档案现在无法读取"), "the weakened protection is announced when a bulk selector runs");
  assert(!noted().textContent.includes("批量选择会跳过"), "the card no longer claims a protection that is gone");
  assert(view.count() === "已选择：50 / 200", "without readable notes the account is selected like any other");
  assert(view.calls.length === 0, "selecting and previewing send nothing");
}

// Sorting decides which accounts a fill takes first: unknown values go last
// and are never treated as zero.
function sortPutsUnknownValuesLast() {
  const { sortHygieneMatches } = openTab(createSharedBrowser(), ["sortHygieneMatches"], { ownerUid: OWNER }).product;
  const match = (uid, followersCount, createdAt) => ({ record: { uid, followersCount, createdAt } });
  const matches = [match("a", 5, "2020-01-01T00:00:00.000Z"), match("b", null, null), match("c", 0, "2024-01-01T00:00:00.000Z"), match("d", 5, "2022-01-01T00:00:00.000Z")];
  const order = (sort) => sortHygieneMatches(matches, sort).map((entry) => entry.record.uid).join("");
  assert(order("FOLLOWERS_ASC") === "cadb", `fewest followers first, ties in snapshot order, unknown last: ${order("FOLLOWERS_ASC")}`);
  assert(order("FOLLOWERS_DESC") === "adcb", `most followers first, ties in snapshot order, unknown last: ${order("FOLLOWERS_DESC")}`);
  assert(order("CREATED_DESC") === "cdab", `newest registration first, unknown last: ${order("CREATED_DESC")}`);
  assert(order("CREATED_ASC") === "adcb", `oldest registration first, unknown last: ${order("CREATED_ASC")}`);
  assert(order("SNAPSHOT") === "abcd" && order("nonsense") === "abcd", "the default keeps the snapshot order");
}

async function largeTagOptionsKeepSelection() {
  const browser = createSharedBrowser();
  const time = "2026-10-06T01:00:00.000Z";
  const notes = {};
  for (let i = 0; i < 10; i++) {
    const tags = Array.from({ length: 12 }, (_, j) => `分组${i}x${j}`);
    notes[String(2001 + i)] = { note: "", tags, createdAt: time, updatedAt: time };
  }
  browser.storage.set(notesKey(OWNER), JSON.stringify({ schemaVersion: 1, ownerUid: OWNER, notes }));
  const view = openHygiene(browser, { window: { addEventListener() {}, removeEventListener() {} } });
  const root = view.document.body;
  await findButton(root, "未关注 TA").click();
  await findButton(root, "选择当前页").click();
  await findButton(root, "高级筛选").click();
  const finder = root.querySelector(".wfr-tag-finder");
  const select = findAll(root, (node) => node.tagName === "SELECT" && node.textContent.includes("全部标签"))[0];
  assert(finder && select.children.length === 101 && view.count() === "已选择：40 / 200",
    "only the first hundred distinct tags render, and protected accounts stay unselected");
  const input = finder.querySelector("input");
  await findButton(finder, "›").click();
  assert(select.children.length === 21 && view.document.activeElement === select,
    "all remaining tags are reachable and the last page returns focus to the choices");
  input.value = "分组9X11";
  await input.dispatch("input");
  assert(select.children.length === 2 && select.children[1].value === "分组9x11" &&
    view.count() === "已选择：40 / 200" && view.cards().length === 50,
    "looking for a tag changes neither the filter nor the removal selection");
  select.value = "分组9x11";
  await select.dispatch("change");
  input.value = "";
  await input.dispatch("input");
  assert(select.value === "分组9x11" && select.children.some((item) => item.value === select.value) &&
    view.cards().length === 1 && view.cards()[0].textContent.includes("粉丝2010") &&
    view.count() === "已选择：0 / 200", "the selected tag stays active outside its option page");
  input.value = "没有此标签";
  await input.dispatch("input");
  await findButton(root, "标签 #分组9x11 ×").click();
  assert(select.value === "" && select.children.length === 1, "removing a chip drops the pinned option");
  input.value = "分组9x11";
  await input.dispatch("input");
  select.value = "分组9x11";
  await select.dispatch("change");
  input.value = "没有此标签";
  await input.dispatch("input");
  select.value = "";
  await select.dispatch("change");
  assert(select.children.length === 1, "selecting all tags also drops a pinned option");
  await findButton(root, "重置筛选").click();
  assert(input.value === "" && select.value === "" && select.children.length === 101,
    "reset clears both the lookup and the applied tag");
  await findButton(root, "未关注 TA").click();
  await findButton(root, "选择当前页").click();
  input.value = "分组";
  await input.dispatch("input");
  await findButton(finder, "›").click();
  view.tab.product.installRelationshipSync();
  let release;
  browser.beforeGrant = () => new Promise((resolve) => { release = resolve; browser.beforeGrant = null; });
  const clear = findButton(root, "清除选择");
  await findButton(root, "移除记录").click();
  assert(release && !root.contains(clear), "a captured selection cannot be edited during a delayed navigation");
  release();
  await tick();
  await findButton(root, "← 返回").click();
  const restored = root.querySelector(".wfr-tag-finder");
  assert(restored.querySelector("input").value === "分组" && restored.textContent.includes("2/2") &&
    view.count() === "已选择：40 / 200" && !view.calls.length, "Back restores both option browsing and selection");
}

async function newHygieneFiltersNotePreviewAndPresetCompat() {
  const view = openHygiene();
  const T = "2026-10-06T00:00:00.000Z";
  view.browser.storage.set(notesKey(OWNER), JSON.stringify({
    schemaVersion: 1,
    ownerUid: OWNER,
    notes: {
      "2001": { note: "摄影同好", tags: ["熟人"], createdAt: T, updatedAt: T },
    },
  }));
  // Pre-seed a legacy preset lacking the new Batch C fields, reopen hygiene, and apply it.
  const presetKey = "weiboToolkit.followerHygienePresets.v1." + OWNER;
  view.browser.storage.set(presetKey, JSON.stringify({
    schemaVersion: 1,
    presets: [{ name: "老方案", filters: { ownerNotFollowing: true } }],
  }));
  view.tab.product.showFollowerHygiene();

  const noteSummaryCards = findAll(view.document.body, (node) => node.classList.contains("wfr-card-note-summary"));
  const tagOption = () => findAll(view.document.body, (node) => node.tagName === "OPTION" && node.value === "熟人")[0];
  assert(!noteSummaryCards.length && !tagOption(), "collapsed filters need neither cards nor the private tag list");

  await findButton(view.document.body, "高级筛选").click();
  const initialTag = tagOption();
  assert(initialTag, "advanced filters load the tag list on demand");
  const presetSelect = () => findAll(view.document.body, (node) => node.tagName === "SELECT" &&
    node.getAttribute("aria-label") === "已保存的筛选方案")[0];
  presetSelect().value = "老方案";
  await presetSelect().dispatch("change");
  assert(
    view.cards().length === 50 &&
      findAll(view.document.body, (node) => node.classList.contains("wfr-card-note-summary")).length === 1,
    "legacy preset works cleanly and cards show inline Friend Note summary"
  );
  await findButton(view.document.body, "下一页").click();
  await findButton(view.document.body, "选择当前页").click();
  await findButton(view.document.body, "预览移除").click();
  await view.document.body.querySelector(".wfr-preview-deselect").click();
  await findButton(view.document.body, "取消").click();
  assert(initialTag === tagOption(), "paging and amending the selection retain the existing option nodes");
  await findButton(view.document.body, "移除记录").click();
  await findButton(view.document.body, "← 返回").click();
  assert(presetSelect().value === "老方案" && !view.document.body.querySelector(".wfr-hygiene-controls").hidden &&
    view.document.body.textContent.includes("第 2 / 2 页") &&
    findButton(view.document.body, "未关注 TA").getAttribute("aria-pressed") === "true",
    "the log returns to the selected preset, its expanded form, quick filters and page");
  await findButton(view.document.body, "未认证").click();
  assert(!presetSelect().value && findButton(view.document.body, "删除方案").disabled,
    "editing a saved filter set leaves no stale preset selected for deletion");

  // Filter by Friend Note tag "#熟人".
  await findButton(view.document.body, "重置筛选").click();
  const noteTagSelect = findAll(view.document.body, (node) => node.tagName === "SELECT")
    .find((node) => Array.from(node.childNodes).some((opt) => opt.value === "熟人"));
  assert(noteTagSelect, "noteTag select must populate saved Friend Note tags");
  noteTagSelect.value = "熟人";
  await noteTagSelect.dispatch("change");
  assert(
    view.cards().length === 1 && view.cards()[0].textContent.includes("粉丝2001") && view.cards()[0].textContent.includes("摄影同好"),
    "noteTag filter narrows to matching Follower with Friend Note summary"
  );

  // Corrupt Friend Notes while noteMode WITHOUT_NOTE is selected -> must fail closed!
  await findButton(view.document.body, "重置筛选").click();
  view.browser.storage.set(notesKey(OWNER), "{broken");
  const noteModeSelect = findAll(view.document.body, (node) => node.tagName === "SELECT")
    .find((node) => Array.from(node.childNodes).some((opt) => opt.value === "WITHOUT_NOTE"));
  noteModeSelect.value = "WITHOUT_NOTE";
  await noteModeSelect.dispatch("change");
  assert(
    view.cards().length === 0 && view.document.body.textContent.includes("友人档案现在无法读取"),
    "WITHOUT_NOTE must fail closed when Friend Notes storage is unreadable"
  );
}

(async () => {
  sortPutsUnknownValuesLast();
  await hygieneDuringBackgroundScan();
  await quickFiltersUseReviewedCriteria();
  await amendRemovalPreview();
  await hygieneReturnsStayWithOwner();
  await removalRequiresCurrentSession();
  await singleRemovalHoldsPanel();
  await removalRequiresExclusiveReservation();
  await unreadableRemovalConfirmations();
  await batchSummaryAfterStorageFailure();
  await confirmedRemovalFollowsReviewedSnapshot();
  await stopWhileReservingSendsNothing();
  await removalAndSnapshotChangesAreExclusive();
  await reservationRechecksOwnerAndSnapshot();
  await notesChangeBeforeDispatch();
  await editedNoteInvalidatesBatchPreview();
  await restoredSnapshotsRequireFreshReview();
  await restoredSnapshotCannotRepeatRemoval();
  await composingFilterKeepsSelection();
  await selectPageKeepsReviewedUids();
  await selectionTracksNoteFilters();
  await bulkSelectionSkipsProtectedAccounts();
  await nextBatchNeedsNoNewSnapshot();
  await fillSelectsInResultOrder();
  await presetDatesCannotDisappear();
  await presetsAreSavedAndNormalised();
  registrationUsesDisplayedDay();
  await invalidThresholdSurvivesNavigation();
  await keyboardAfterBulkSelection();
  await invalidThresholdAndUnsafePresetWrites();
  await hiddenProtectionChangesRequireReview();
  await loggingAndBatchWait();
  await heldBatchCanBeStopped();
  await uncertainSingleInvalidatesBatch();
  await uncertainRemovalFollowsSnapshot();
  await finalConfirmationRechecksState();
  await largeTagOptionsKeepSelection();
  await newHygieneFiltersNotePreviewAndPresetCompat();
  await accountChangeDuringRemoval();
  console.log("follower removal UI safety invariants passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
