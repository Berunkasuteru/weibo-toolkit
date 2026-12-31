"use strict";

const {
  assert,
  notesKey,
  radarKey,
  followerKey,
  createSharedBrowser,
  createFakeDocument,
  findButton,
  openTab,
} = require("./friend-notes-fixture");

const NAMES = [
  "createBackup",
  "serializeBackup",
  "validateBackupText",
  "restoreValidatedBackup",
  "readV4RestorePreviewTokens",
  "loadState",
  "loadFollowerState",
  "loadFriendNotesState",
  "loadFollowerRemovalLogForBackup",
  "loadFollowerHygienePresetsForBackup",
  "loadUsageStateForBackup",
  "loadProfileVisitsForBackup",
  "BACKUP_VERSION",
  "SUPPORTED_BACKUP_VERSIONS",
];

const OWNER = "1001";
const OTHER_OWNER = "2002";
const NOTES_LOCK = `weibo-toolkit-friend-notes-state-${OWNER}`;
const FOLLOWER_LOCK = `weibo-toolkit-follower-state-${OWNER}`;
const RADAR_LOCK = `weibo-toolkit-friend-radar-state-${OWNER}`;
const USAGE_LOCK = `weibo-toolkit-usage-state-${OWNER}`;
const REMOVAL_LOG_KEY = `weiboToolkit.followerRemovalLog.v1.${OWNER}`;
const PRESETS_KEY = `weiboToolkit.followerHygienePresets.v1.${OWNER}`;
const USAGE_KEY = `weiboToolkit.usage.v1.${OWNER}`;
const VISITS_KEY = `weiboToolkit.profileVisits.v1.${OWNER}`;
const T = "2026-09-01T08:00:00.000Z";

const radarState = (label) => ({
  schemaVersion: 1,
  ownerUid: OWNER,
  latestSnapshot: null,
  events: [
    {
      id: `radar-${label}`,
      type: "FOLLOW_ME_LOST",
      detectedAt: T,
      subjectUid: "9001",
      displayName: label,
      read: false,
      previous: { followsMe: true },
      current: { followsMe: false },
    },
  ],
});
const followerState = (label) => ({
  schemaVersion: 1,
  ownerUid: OWNER,
  latestSnapshot: null,
  events: [
    {
      id: `follower-${label}`,
      type: "VISIBLE_FOLLOWER_ADDED",
      uid: "9002",
      observedAt: T,
      displayName: label,
    },
  ],
});
const notesState = (entries, ownerUid = OWNER) => ({
  schemaVersion: 1,
  ownerUid,
  notes: Object.fromEntries(
    entries.map(([uid, note, tags = []]) => [
      uid,
      { note, tags, createdAt: T, updatedAt: T },
    ])
  ),
});

const R_BACKUP = JSON.stringify(radarState("backup"));
const R_CURRENT = JSON.stringify(radarState("current"));
const R_NEWER = JSON.stringify(radarState("newer"));
const F_BACKUP = JSON.stringify(followerState("backup"));
const F_CURRENT = JSON.stringify(followerState("current"));
const F_NEWER = JSON.stringify(followerState("newer"));
const N_BACKUP = JSON.stringify(
  notesState([
    ["3001", "去年摄影展认识的阿岚，喜欢拍海边。", ["摄影", "熟人"]],
    ["3002", "", ["同事"]],
  ])
);
const N_CURRENT = JSON.stringify(notesState([["3003", "恢复前才写的备注"]]));
const N_NEWER = JSON.stringify(notesState([["3004", "另一个标签页刚保存的备注"]]));
const LOG_BACKUP = {
  schemaVersion: 1,
  ownerUid: OWNER,
  entries: [{ uid: "9101", screenName: "被移粉丝", removedAt: T }],
};
const PRESETS_BACKUP = {
  schemaVersion: 1,
  presets: [{ name: "低互动", filters: { ownerNotFollowing: true } }],
};
const USAGE_BACKUP = {
  version: 1,
  currentDay: { date: "2026-09-01", activeSeconds: 125, uniquePostIds: ["AbCd12"] },
  days: { "2026-08-31": { activeSeconds: 60, uniquePosts: 3 } },
};
const VISITS_BACKUP = {
  "3001": { count: 9, lastVisitedAt: T },
};
const V4_EMPTY_DOMAINS = {
  followerRemovalLog: null,
  followerHygienePresets: null,
  usageState: null,
  profileVisits: null,
};
const V4_FULL_DOMAINS = {
  followerRemovalLog: LOG_BACKUP,
  followerHygienePresets: PRESETS_BACKUP,
  usageState: USAGE_BACKUP,
  profileVisits: VISITS_BACKUP,
};

function setCurrent(
  browser,
  radar = R_CURRENT,
  follower = F_CURRENT,
  notes = N_CURRENT,
  v4Domains = null
) {
  browser.storage.clear();
  browser.storage.set(radarKey(OWNER), radar);
  if (follower !== null) browser.storage.set(followerKey(OWNER), follower);
  if (notes !== null) browser.storage.set(notesKey(OWNER), notes);
  if (v4Domains !== null) {
    if (v4Domains.followerRemovalLog !== null) {
      browser.storage.set(REMOVAL_LOG_KEY, JSON.stringify(v4Domains.followerRemovalLog));
    }
    if (v4Domains.followerHygienePresets !== null) {
      browser.storage.set(PRESETS_KEY, JSON.stringify(v4Domains.followerHygienePresets));
    }
    if (v4Domains.usageState !== null) {
      browser.storage.set(USAGE_KEY, JSON.stringify(v4Domains.usageState));
    }
    if (v4Domains.profileVisits !== null) {
      browser.storage.set(VISITS_KEY, JSON.parse(JSON.stringify(v4Domains.profileVisits)));
    }
  }
  browser.writes.length = 0;
  browser.lockNames.length = 0;
  browser.beforeGrant = null;
  browser.writeBehavior = null;
}

const stored = (browser, key) =>
  browser.storage.has(key) ? browser.storage.get(key) : null;

function assertStored(browser, radar, follower, notes, context) {
  assert(stored(browser, radarKey(OWNER)) === radar, `${context}: Friend Radar bytes`);
  assert(stored(browser, followerKey(OWNER)) === follower, `${context}: follower bytes`);
  assert(stored(browser, notesKey(OWNER)) === notes, `${context}: friend notes bytes`);
}

const fileV = (backupVersion, extra = {}) =>
  JSON.stringify({
    backupFormat: "weibo-toolkit.friend-radar",
    backupVersion,
    exportedAt: T,
    appVersion: "test",
    ownerUid: OWNER,
    state: JSON.parse(R_BACKUP),
    ...extra,
  });
const v3File = (overrides = {}) =>
  fileV(3, {
    followerState: JSON.parse(F_BACKUP),
    friendNotes: JSON.parse(N_BACKUP),
    ...overrides,
  });
const v4File = (overrides = {}) =>
  fileV(4, {
    followerState: JSON.parse(F_BACKUP),
    friendNotes: JSON.parse(N_BACKUP),
    ...V4_FULL_DOMAINS,
    ...overrides,
  });

// Runs after the n-th grant of one lock has been reached, i.e. "another tab
// committed this just before our transaction ran".
function onGrant(browser, lockName, occurrence, action) {
  let seen = 0;
  const previous = browser.beforeGrant;
  browser.beforeGrant = async (name) => {
    if (previous) await previous(name);
    if (name !== lockName) return;
    seen += 1;
    if (seen === occurrence) await action();
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function restoreView(browser, context = {}) {
  const { document, MutationObserver } = createFakeDocument();
  const tab = openTab(browser, [
    ...NAMES, "restoreBackup", "closePanel", "anyRelationshipTaskBusy", "shouldProtectPageUnload",
    "restoreBlockedByRunningOperation", "flushUsageState", "recordQualifiedUsagePost",
    "installRelationshipSync", "syncRelationshipOwner", "relationshipRestoreLockName", "relationshipTaskLockName",
    "startMeter: () => { usageEnabledPreference = true; return startUsageTracking(true); }",
    "useFile: (picker) => { selectBackupFile = picker; }",
    "init: () => { pageCleanupPreferences = loadPageCleanupPreferences(); }",
    "saveCurrentBackup", "exportBackup", "ensureProfileExtras", "showToolkitHome", "showUsageStatistics",
    "prepareHome: (uid, other) => { pageCleanupPreferences.showProfileExtras = true; unseenManualRadarResult = unseenManualAllResult = { ownerUid: uid }; unseenManualFollowerResult = { ownerUid: other }; lastManualUpdateByOwner.set(uid, {}); lastManualUpdateByOwner.set(other, {}); }",
    "currentHome: () => [activeProfileContext, unseenManualRadarResult, unseenManualAllResult, unseenManualFollowerResult, lastManualUpdateByOwner]",
  ], { ownerUid: OWNER, context: {
    document, MutationObserver, window: { addEventListener() {}, removeEventListener() {} },
    setTimeout: () => 1, clearTimeout: () => {}, ...context,
  } });
  tab.location.pathname = "/settings";
  tab.product.init();
  tab.product.useFile(async () => ({ text: async () => v4File() }));
  return { tab, p: tab.product, root: document.body };
}

async function previewNoteDifferences() {
  const browser = createSharedBrowser();
  const current = notesState([
    ["3001", "将移除"], ["3002", "原备注", ["保留标签"]], ["3003", "保留备注", ["甲", "乙"]],
    ["3004", "时间不同"], ["3005", "完全相同的备注"], ["3006", "将清空", ["旧标签"]],
  ]);
  const backup = notesState([
    ["3002", "<b>新备注</b>", ["保留标签"]], ["3003", "保留备注", ["乙", "甲"]],
    ["3004", "时间不同"], ["3005", "完全相同的备注"], ["3006", "", ["新标签"]], ["3007", "新增备注"],
  ]);
  backup.notes["3004"].updatedAt = "2026-09-02T08:00:00.000Z";
  setCurrent(browser, R_CURRENT, F_CURRENT, JSON.stringify(current));
  const { p, root, tab } = restoreView(browser);
  const preview = async (file) => {
    p.useFile(async () => ({ text: async () => file }));
    await p.restoreBackup();
    return root.querySelector(".wfr-restore-notes");
  };
  const section = await preview(v4File({ friendNotes: backup }));
  assert(section && ["新增 1", "修改 3", "移除 1", "完全相同 1", "仅时间变化 1"].every(
    (label) => section.textContent.includes(label)
  ), "equal totals still distinguish additions, removals, content edits and timestamps by UID");
  const details = section.querySelector("details");
  assert(!details.open && !root.textContent.includes("原备注") && !root.textContent.includes("新增备注"),
    "private content is absent from a collapsed preview");
  browser.storage.set(notesKey(OWNER), N_NEWER);
  details.open = true;
  await details.dispatch("toggle");
  const rows = details.querySelectorAll("article");
  const row = (uid) => rows.find((node) => node.querySelector(".wfr-restore-uid").textContent.includes(uid));
  assert(rows.length === 6 && !row("3005") && row("3001").textContent.includes("将移除") &&
    row("3007").textContent.includes("新增备注"), "only differing UIDs have detail rows");
  assert(row("3002").textContent.includes("原备注") && row("3002").textContent.includes("<b>新备注</b>") &&
    !row("3002").querySelector("b") && !details.textContent.includes("保留标签"),
    "preview uses the original reviewed bytes, renders text literally and omits unchanged tags");
  assert(row("3003").querySelectorAll(".wfr-note-tag").map((n) => n.textContent).join() === "甲,乙,乙,甲" &&
    !details.textContent.includes("保留备注") && !details.textContent.includes("时间不同") &&
    row("3004").textContent.includes("2026-09-02") && row("3006").textContent.includes("无备注") &&
    row("3006").textContent.includes("新标签"), "tag order, timestamp-only edits and cleared text remain distinguishable");
  details.open = false;
  await details.dispatch("toggle");
  assert(!root.textContent.includes("原备注"), "closing the preview removes private content");
  await findButton(root, "确认完整替换").click();
  assert(root.textContent.includes("友人档案在预览之后已被修改") && !browser.writes.length,
    "reading differences does not refresh the conflict token");

  const many = notesState(Array.from({ length: 21 }, (_, i) => [String(4000 + i), "私人内容"]));
  browser.storage.set(notesKey(OWNER), JSON.stringify(many));
  for (const legacy of [fileV(1), fileV(2, { followerState: null })]) {
    assert(!await preview(legacy) && root.textContent.includes("条友人档案将保持不变"),
      "an uncovered domain has no replacement preview");
  }
  const cleared = await preview(v3File({ friendNotes: null }));
  assert(cleared.textContent.includes("移除 21"), "explicit null removes all covered notes");
  const pages = cleared.querySelector("details");
  pages.open = true;
  await pages.dispatch("toggle");
  assert(pages.querySelectorAll("article").length === 20, "preview has a bounded first page");
  await findButton(pages, "下一页").click();
  assert(pages.querySelectorAll("article").length === 1 && pages.textContent.includes("4020") &&
    pages.querySelector("article").contains(root.ownerDocument.activeElement),
    "paging replaces the previous page and focuses its first difference");
  tab.ownerUid = OTHER_OWNER;
  await findButton(pages, "上一页").click();
  assert(root.querySelector(".wfr-home") && !root.textContent.includes("私人内容") &&
    !browser.writes.length && !browser.fetchCalls, "another owner cannot page through the preview");
}

async function lockedRestorePrivacy() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const { tab, p, root } = restoreView(browser);
  p.installRelationshipSync();
  await p.restoreBackup();
  const details = root.querySelector(".wfr-restore-notes").querySelector("details");
  details.open = true;
  await details.dispatch("toggle");
  assert(root.textContent.includes("恢复前才写的备注"), "the user expanded the private comparison");
  let privatePreviewRemoved = false;
  onGrant(browser, NOTES_LOCK, 1, () => {
    tab.ownerUid = OTHER_OWNER;
    p.syncRelationshipOwner();
    privatePreviewRemoved = p.shouldProtectPageUnload() && root.textContent.includes("正在恢复备份") &&
      !root.contains(details) && !root.textContent.includes("恢复前才写的备注");
  });
  await findButton(root, "确认完整替换").click();
  assert(privatePreviewRemoved && !browser.writes.length && !p.shouldProtectPageUnload(),
    "switching accounts during a locked restore must not leave the previous owner's private comparison visible");
}

async function restoreVisibilityLock() {
  for (const rollBack of [false, true]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    const { p, root } = restoreView(browser);
    const key = p.relationshipRestoreLockName(OWNER);
    assert(key !== p.relationshipTaskLockName(OWNER) && key !== p.relationshipRestoreLockName(OTHER_OWNER),
      "refresh and restore share an account-specific lock separate from scans");
    if (rollBack) browser.writeBehavior = (key) => key === USAGE_KEY ? "throw" : undefined;
    let refresh;
    let observed;
    const reader = restoreView(browser);
    let preview;
    let premature;
    onGrant(browser, FOLLOWER_LOCK, 1, async () => {
      refresh = browser.lockManager.request(key, { mode: "exclusive" }, () => {
        observed = [radarKey(OWNER), followerKey(OWNER), notesKey(OWNER)].map((k) => stored(browser, k));
      });
      preview = reader.p.restoreBackup();
      await tick();
      premature = reader.root.querySelector(".wfr-restore-notes");
    });
    await p.restoreBackup();
    await findButton(root, "确认完整替换").click();
    await Promise.all([refresh, preview]);
    const expected = rollBack ? [R_CURRENT, F_CURRENT, N_CURRENT] : [R_BACKUP, F_BACKUP, N_BACKUP];
    assert(observed && observed.every((value, i) => value === expected[i]),
      "a refresh requested between writes waits for the restore or rollback to finish");
    assert(!premature && reader.root.querySelector(".wfr-restore-notes")?.textContent.includes(
      rollBack ? "新增 2 · 修改 0 · 移除 1" : "完全相同 2"
    ), "a second restore preview shows only the final committed or rolled-back state");
  }
}

async function searchDuringRestore() {
  for (const action of ["commit", "rollback", "resume", "close", "navigate", "switch", "late"]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    const writer = restoreView(browser);
    const listeners = new Map();
    const timers = new Set();
    const reader = restoreView(browser, {
      GM_addValueChangeListener(key, callback) {
        if (action === "resume" && listeners.size) throw new Error("storage notifications unavailable");
        listeners.set(key, callback);
        return key;
      },
      GM_removeValueChangeListener(key) { listeners.delete(key); },
      setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    });
    const runTimers = () => {
      const callbacks = [...timers];
      timers.clear();
      return Promise.all(callbacks.map((fn) => fn()));
    };
    reader.p.installRelationshipSync();
    reader.p.showToolkitHome();
    await tick();
    if (action === "rollback") browser.writeBehavior = (key) => key === USAGE_KEY ? "throw" : undefined;
    let release;
    onGrant(browser, FOLLOWER_LOCK, 1, () => new Promise((resolve) => { release = resolve; }));
    await writer.p.restoreBackup();
    const restoring = findButton(writer.root, "确认完整替换").click();
    await tick();
    assert(release && stored(browser, radarKey(OWNER)) === R_BACKUP && stored(browser, followerKey(OWNER)) === F_CURRENT,
      "the writer paused between two real restore writes");
    const key = radarKey(OWNER);
    if (action === "resume") {
      assert(!listeners.size, "an unavailable manager removes partially registered listeners");
      await reader.root.ownerDocument.dispatch("visibilitychange");
    } else if (action !== "late") listeners.get(key)(key, R_CURRENT, R_BACKUP, true);
    // Click both before the notification debounce fires and while it waits on the lock.
    const notification = action === "rollback" ? null : runTimers();
    const opening = reader.root.querySelector(".wfr-find-people").click();
    await tick();
    const early = reader.root.querySelector(".wfr-person-pick");
    if (action === "late") listeners.get(key)(key, R_CURRENT, R_BACKUP, true);
    if (action === "close") {
      await reader.root.ownerDocument.dispatch("keydown", { key: "Escape", target: reader.root, stopPropagation() {} });
    }
    if (action === "navigate") reader.p.showUsageStatistics();
    if (action === "switch") {
      reader.tab.ownerUid = OTHER_OWNER;
      reader.p.syncRelationshipOwner();
    }
    release();
    await Promise.all([restoring, notification, opening, runTimers()]);
    await tick();
    assert(writer.root.textContent.includes(action === "rollback" ? "此前写入的全部数据均已回退" : "备份已恢复"),
      "the writer completed the expected transaction");
    assert(!early, `${action}: a search opened during restore must not combine old and new domains`);
    const { root } = reader;
    if (action === "close") assert(!root.querySelector(".wfr-overlay"), "a late search cannot reopen a closed panel");
    else if (action === "navigate") assert(root.ownerDocument.getElementById("wfr-panel-title")?.textContent === "微博计步器",
      "a late search cannot replace the new view");
    else if (action === "switch") assert(!root.querySelector(".wfr-batch-view"),
      "a late search cannot open a directory for the previous account");
    else {
      const names = Array.from(root.querySelectorAll(".wfr-person-pick"), (node) => node.querySelector("strong").textContent);
      const expected = action === "rollback" ? ["current", "current", "UID 3003"] : ["backup", "backup", "UID 3001", "UID 3002"];
      assert(names.sort().join() === expected.sort().join(), "the requested search resumes with the committed or rolled-back data");
    }
  }
}

async function switchHomeDuringRestore() {
  const browser = createSharedBrowser();
  setCurrent(browser, JSON.stringify({ ...radarState("current"), events: [] }));
  browser.storage.set(notesKey(OTHER_OWNER), JSON.stringify(notesState([
    ["4001", "甲"], ["4002", "乙"], ["4003", "丙"],
  ], OTHER_OWNER)));
  const writer = restoreView(browser);
  // The reader was listening to the other account when the first write landed.
  const { tab, p, root } = restoreView(browser, {
    GM_addValueChangeListener(key) { return key; }, GM_removeValueChangeListener() {},
  });
  tab.ownerUid = OTHER_OWNER;
  p.installRelationshipSync();
  p.showToolkitHome();
  await tick();
  assert(root.textContent.includes("已保存 3 份档案"), "the reader starts on the other owner's home");
  let release;
  onGrant(browser, FOLLOWER_LOCK, 1, () => new Promise((resolve) => { release = resolve; }));
  await writer.p.restoreBackup();
  const restoring = findButton(writer.root, "确认完整替换").click();
  await tick();
  assert(release && stored(browser, radarKey(OWNER)) === R_BACKUP && stored(browser, notesKey(OWNER)) === N_CURRENT,
    "the new owner's restore has only written radar data");
  tab.ownerUid = OWNER;
  await root.ownerDocument.dispatch("visibilitychange");
  await tick();
  const waiting = root.textContent;
  release();
  await restoring;
  await tick();
  assert(!waiting.includes("份档案") && !waiting.includes("未读事件"),
    "switching owners hides the old home immediately without exposing intermediate counts");
  assert(writer.root.textContent.includes("备份已恢复") && root.querySelector(".wfr-home") &&
    root.textContent.includes("已保存 2 份档案"), "the reader reopens home with the new owner's committed data");
}

async function changedPreviewDomains() {
  for (const [key, value, label] of [
    [radarKey(OWNER), R_NEWER, "关系雷达数据"],
    [followerKey(OWNER), F_NEWER, "粉丝快照"],
    [REMOVAL_LOG_KEY, JSON.stringify(LOG_BACKUP), "粉丝移除记录"],
    [PRESETS_KEY, JSON.stringify(PRESETS_BACKUP), "粉丝筛选方案"],
    [VISITS_KEY, VISITS_BACKUP, "主页访问记录"],
    [USAGE_KEY, JSON.stringify(USAGE_BACKUP), "使用统计"],
  ]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    const { p, root } = restoreView(browser);
    await p.restoreBackup();
    browser.storage.set(key, value);
    await findButton(root, "确认完整替换").click();
    assert(!browser.writes.length && stored(browser, key) === value && root.textContent.includes(label) &&
      root.textContent.includes("本次恢复没有写入"),
      `a stale ${label} preview must stop before any domain is overwritten`);
  }
}

async function damagedValuesRoundTrip() {
  for (const failLast of [true, false]) {
    const browser = createSharedBrowser();
    const radar = { damaged: [12] };
    const follower = { damaged: [42] };
    const notes = ["old"];
    setCurrent(browser, radar, follower, notes);
    // A userscript manager may return a fresh object for each read.
    const { p, root } = restoreView(browser, { GM_getValue(key, fallback) {
      return browser.storage.has(key) ? structuredClone(browser.storage.get(key)) : fallback;
    } });
    if (failLast) {
      p.useFile(async () => ({ text: async () => v4File({ followerState: null, friendNotes: null }) }));
      browser.writeBehavior = (key) => key === USAGE_KEY ? "throw" : undefined;
    }
    await p.restoreBackup();
    const preview = root.textContent;
    assert(preview.includes("关系雷达本地数据无法读取") && preview.includes("确认完整替换"),
      "a readable damaged radar object can be reviewed before replacement");
    assert(preview.includes("无法比较") && !root.querySelector(".wfr-restore-notes").querySelector("details"),
      "unreadable local notes cannot be counted as an empty set of changes");
    await findButton(root, "确认完整替换").click();
    if (failLast) {
      assert(root.textContent.includes("此前写入的全部数据均已回退") &&
        JSON.stringify(stored(browser, radarKey(OWNER))) === JSON.stringify(radar) &&
        JSON.stringify(stored(browser, followerKey(OWNER))) === JSON.stringify(follower) &&
        JSON.stringify(stored(browser, notesKey(OWNER))) === JSON.stringify(notes),
        "a verified rollback restores damaged values with their original types");
    } else {
      assertStored(browser, R_BACKUP, F_BACKUP, N_BACKUP, "restore over non-string damage");
    }
    assert(preview.includes("当前友人档案数无法读取") && preview.includes("当前粉丝快照记录数无法读取"),
      "corrupt data is not previewed as absent");
  }
  const browser = createSharedBrowser();
  const radar = { broken: 1 };
  setCurrent(browser, radar);
  const { p, root } = restoreView(browser);
  await p.restoreBackup();
  browser.storage.set(radarKey(OWNER), JSON.stringify(radar));
  await findButton(root, "确认完整替换").click();
  assert(!browser.writes.length && root.textContent.includes("关系雷达数据在预览后已变化"),
    "a string containing the same JSON is still a different stored value");

  setCurrent(browser, { broken: NaN });
  await p.restoreBackup();
  assert(!root.textContent.includes("确认完整替换") && !browser.writes.length,
    "a damaged object that would serialize identically to a different value cannot authorize replacement");
}

async function previewSurvivesExport() {
  const browser = createSharedBrowser();
  setCurrent(browser, R_CURRENT, F_CURRENT, N_CURRENT, V4_FULL_DOMAINS);
  let finish;
  const window = {
    showSaveFilePicker: async () => ({ createWritable: async () => ({
      write: () => new Promise((resolve) => { finish = resolve; }), close: async () => {},
    }) }),
  };
  const { p, root } = restoreView(browser, { window });
  await p.restoreBackup();
  const save = findButton(root, "先备份当前数据");
  const confirm = findButton(root, "确认完整替换");
  const saving = save.click();
  await tick();
  assert(finish && save.disabled && confirm.disabled, "no restore can race the safety export");
  finish();
  await saving;
  await tick();
  assert(root.contains(confirm) && !save.disabled && !confirm.disabled && root.textContent.includes("已保存"),
    "a successful safety export returns to the intact preview");
  assert(root.textContent.includes("当前使用统计2 天") && root.textContent.includes("备份使用统计2 天"),
    "preview counts both archived days and the current day on each side");
  assert(root.textContent.includes("当前粉丝移除记录数1") && root.textContent.includes("当前主页访问记录数1"),
    "preview compares existing local data before replacement");
  p.closePanel();
  await confirm.click();
  assert(browser.writes.length === 0, "detached restore confirmation is inert");
}

async function backupFinishesAfterNavigation() {
  for (const action of ["read", "write"]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    let fail;
    let exported;
    const window = {
      addEventListener() {}, removeEventListener() {},
      showSaveFilePicker: async () => ({ createWritable: async () => ({
        write: (json) => new Promise((_, reject) => { exported = JSON.parse(json); fail = reject; }),
        abort: async () => {},
      }) }),
    };
    const { p, root } = restoreView(browser, { window });
    p.useFile(async () => ({ text: () => new Promise((_, reject) => { fail = reject; }) }));
    assert(p.startMeter().ok && await p.recordQualifiedUsagePost("Recent"), "activity before export");
    const pending = action === "read" ? p.restoreBackup() : p.exportBackup();
    await tick();
    p.showToolkitHome();
    const home = root.querySelector(".wfr-home");
    assert(home && fail, action + " has started before navigation");
    fail(new Error("file unavailable"));
    await pending;
    assert(root.contains(home), "late " + action + " errors cannot replace the next screen");
    if (action === "write") {
      assert(exported.usageState?.currentDay.uniquePostIds.includes("Recent"),
        "the exported file includes activity still waiting for the next scheduled flush");
    }
  }
}

async function duplicateRestoreDuringSelection() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const { p, root } = restoreView(browser);
  p.showToolkitHome();
  let finish;
  p.useFile(() => new Promise((resolve) => { finish = resolve; }));
  const pending = p.restoreBackup();
  await p.restoreBackup();
  finish({ text: async () => v4File() });
  await pending;
  assert(root.textContent.includes("确认完整替换"), "a double click does not invalidate the original selection");
}

async function largeFileDeclinedBeforeRead() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  let asked = false;
  let read = false;
  const { p, root } = restoreView(browser, { window: {
    confirm() { asked = true; return false; },
  } });
  p.showToolkitHome();
  p.useFile(async () => ({ size: 32 * 1024 * 1024 + 1, text: async () => { read = true; return v4File(); } }));
  await p.restoreBackup();
  assert(asked && !read && !browser.writes.length && root.querySelector(".wfr-home") && !p.restoreBlockedByRunningOperation(),
    "declining a large file avoids decoding it and releases the picker without changing the current panel");
}

async function pickingFileRechecksOwner() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const { tab, p, root } = restoreView(browser);
  let calls = 0;
  let finish;
  p.useFile(async () => {
    calls += 1;
    return { text: () => new Promise((resolve) => { finish = resolve; }) };
  });
  const first = p.restoreBackup();
  await tick();
  const second = p.restoreBackup();
  await tick();
  assert(calls === 1, "opening a file is not reentrant");
  tab.ownerUid = OTHER_OWNER;
  finish(v4File());
  await Promise.all([first, second]);
  assert(!root.textContent.includes("确认完整替换") && browser.writes.length === 0,
    "account changes while reading the file invalidate the preview");
}

async function restoreExcludesBackgroundWrites() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const { p, root } = restoreView(browser);
  assert(p.startMeter().ok, "usage tracking started");
  await p.restoreBackup();
  await p.recordQualifiedUsagePost("Draft01");
  await p.flushUsageState();
  assert(!browser.storage.has(USAGE_KEY), "local timer cannot invalidate the preview");
  let guarded = false;
  onGrant(browser, FOLLOWER_LOCK, 1, () => {
    guarded = p.anyRelationshipTaskBusy() && p.restoreBlockedByRunningOperation() && p.shouldProtectPageUnload();
  });
  await findButton(root, "确认完整替换").click();
  assert(guarded && root.textContent.includes("备份已恢复"), "restore holds the busy and unload guards through all writes");
  assert(!p.anyRelationshipTaskBusy() && !p.shouldProtectPageUnload(), "restore releases both guards");
  assert(JSON.stringify(p.loadUsageStateForBackup(OWNER).state) === JSON.stringify(USAGE_BACKUP),
    "restored meter contains no old pending data");
}

async function previewReleasesMeter() {
  for (const outcome of ["cancel", "failed", "export failed"]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    const { root, p } = restoreView(browser, {
      window: { addEventListener() {}, removeEventListener() {}, showSaveFilePicker() { throw new Error("failed picker"); } },
    });
    assert(p.startMeter().ok && await p.recordQualifiedUsagePost("Before"), "meter has a pending post");
    await p.restoreBackup();
    assert(JSON.parse(stored(browser, USAGE_KEY)).currentDay.uniquePostIds.includes("Before"),
      "statistics are flushed before the preview");
    const confirm = findButton(root, "确认完整替换");
    if (outcome === "failed") {
      browser.writeBehavior = (key) => key === USAGE_KEY ? "throw" : undefined;
      await confirm.click();
      browser.writeBehavior = null;
      assert(root.textContent.includes("均已回退") && !p.shouldProtectPageUnload(), "clean failure unlocks the preview");
    } else {
      if (outcome === "export failed") {
        await findButton(root, "先备份当前数据").click();
        assert(root.contains(confirm) && !confirm.disabled && root.textContent.includes("未能备份"),
          "a failed export leaves the preview and its error available");
      }
      p.closePanel();
    }
    assert(await p.recordQualifiedUsagePost("After"), "counting resumed after " + outcome);
    await p.flushUsageState();
    assert(JSON.parse(stored(browser, USAGE_KEY)).currentDay.uniquePostIds.join() === "After,Before",
      "the original statistics and the resumed meter are both retained");
  }
}

async function homeAfterRestore() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const { p, tab, root } = restoreView(browser);
  p.prepareHome(OWNER, OTHER_OWNER);
  tab.location.pathname = "/u/3001";
  tab.location.href = "https://weibo.com/u/3001";
  p.ensureProfileExtras();
  await tick();
  const visits = () => browser.storage.get(VISITS_KEY)["3001"].count;
  assert(visits() === 1, "one real profile visit before the restore");
  await p.restoreBackup();
  await findButton(root, "确认完整替换").click();
  await tick();
  const [profile, radar, all, other, history] = p.currentHome();
  assert(profile?.visit.count === 9 && visits() === 9, "restored profile counts refresh without recording a new visit");
  assert(!radar && !all && !history.has(OWNER) && other?.ownerUid === OTHER_OWNER && history.has(OTHER_OWNER),
    "restore only invalidates old scan results belonging to the restored owner");
}

async function exportDuringRestore() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const { p, root } = restoreView(browser);
  let picks = 0;
  const other = restoreView(browser, { window: {
    async showSaveFilePicker() { picks += 1; throw new Error("no file should be offered"); },
  } }).p;
  let blocked;
  await p.restoreBackup();
  onGrant(browser, FOLLOWER_LOCK, 1, async () => { blocked = await other.saveCurrentBackup(); });
  await findButton(root, "确认完整替换").click();
  assert(blocked?.failureKind === "UPDATE_ALREADY_RUNNING" && picks === 0 && root.textContent.includes("备份已恢复"),
    "a second tab cannot export a mix of old and new domains during a restore");
}

async function lateConcurrentWrites() {
  for (const rollingBack of [false, true]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    const p = openTab(browser, NAMES, { ownerUid: OWNER }).product;
    if (rollingBack) {
      browser.writeBehavior = (key) => key === USAGE_KEY ? "throw" : undefined;
      onGrant(browser, RADAR_LOCK, 2, () => browser.storage.set(followerKey(OWNER), F_NEWER));
    } else {
      onGrant(browser, USAGE_LOCK, 1, () => browser.storage.set(notesKey(OWNER), N_NEWER));
    }
    const result = await p.restoreValidatedBackup(p.validateBackupText(v4File(), OWNER), R_CURRENT,
      F_CURRENT, N_CURRENT, p.readV4RestorePreviewTokens(OWNER).tokens);
    assert(!result.ok && result.rollbackSucceeded === false &&
      ["V4_DOMAIN_RESTORE_FAILED_PARTIAL", "RESTORE_STATE_UNCERTAIN"].includes(result.reason),
      "a newer edit during a later lock prevents claims of complete restore or rollback");
    assert(rollingBack ? stored(browser, followerKey(OWNER)) === F_NEWER : stored(browser, notesKey(OWNER)) === N_NEWER,
      "the newer value survives the final integrity check");
  }
}

async function meterFailuresStayLocal() {
  for (const action of ["restore", "export", "clear"]) {
    const browser = createSharedBrowser();
    setCurrent(browser);
    const { p, root } = restoreView(browser);
    assert(p.startMeter().ok && await p.recordQualifiedUsagePost("Unsaved"), "new usage is pending");
    if (action === "clear") await p.flushUsageState();
    browser.writeBehavior = (key) => key === USAGE_KEY ? "throw" : undefined;
    if (action === "clear") {
      p.showUsageStatistics();
      await findButton(root, "清空使用统计").click();
      await findButton(root, "确认清空").click();
    } else if (action === "export") await p.exportBackup();
    else await p.restoreBackup();
    assert(root.textContent.includes("使用统计") && !root.textContent.includes("首次快照") &&
      !root.textContent.includes("确认完整替换") && stored(browser, radarKey(OWNER)) === R_CURRENT,
      action + ": a meter write error must not suggest damage to the relationship snapshot");
    browser.writeBehavior = null;
    await p.flushUsageState();
    assert(JSON.parse(stored(browser, USAGE_KEY)).currentDay.uniquePostIds.join() === "Unsaved",
      "failed preparation does not discard the pending post");
  }
}

async function staleClearCannotUndoRestore() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const old = restoreView(browser);
  assert(old.p.startMeter().ok && await old.p.recordQualifiedUsagePost("OldPost"), "meter opened before restore");
  old.p.showUsageStatistics();
  await findButton(old.root, "清空使用统计").click();
  const clear = findButton(old.root, "确认清空");
  const other = restoreView(browser);
  await other.p.restoreBackup();
  await findButton(other.root, "确认完整替换").click();
  assert(other.root.textContent.includes("备份已恢复"), "the second tab restored the statistics");
  await clear.click();
  assert(stored(browser, USAGE_KEY) === JSON.stringify(USAGE_BACKUP) &&
    old.root.textContent.includes("使用统计已变化"), "a stale confirmation cannot delete another tab's restored data");
  old.p.showUsageStatistics();
  assert(!old.root.textContent.includes("1 条不同微博"), "reopening the meter drops the invalidated tab session");
  await findButton(old.root, "清空使用统计").click();
  await findButton(old.root, "确认清空").click();
  assert(!browser.storage.has(USAGE_KEY) && old.root.textContent.includes("使用统计已清空"), "a reviewed clear still works");
}

async function staleMeterCannotUndoRestore() {
  const browser = createSharedBrowser();
  setCurrent(browser);
  const old = restoreView(browser).p;
  assert(old.startMeter().ok && await old.recordQualifiedUsagePost("OldPost"), "old tab has pending data");
  const { p, root } = restoreView(browser);
  await p.restoreBackup();
  await findButton(root, "确认完整替换").click();
  assert(root.textContent.includes("备份已恢复"), "v4 restore completed");
  await old.flushUsageState();
  assert(stored(browser, USAGE_KEY) === JSON.stringify(USAGE_BACKUP),
    "a stale tab must not mix its pending statistics into the restored data");
  assert(await old.recordQualifiedUsagePost("NewPost"), "new usage remains countable");
  await old.flushUsageState();
  assert(JSON.parse(stored(browser, USAGE_KEY)).currentDay.uniquePostIds.join() === "NewPost",
    "the stale page continues from the restored statistics");
}

(async () => {
  await previewNoteDifferences();
  await lockedRestorePrivacy();
  await restoreVisibilityLock();
  await searchDuringRestore();
  await switchHomeDuringRestore();
  await changedPreviewDomains();
  await damagedValuesRoundTrip();
  await pickingFileRechecksOwner();
  await largeFileDeclinedBeforeRead();
  await duplicateRestoreDuringSelection();
  await backupFinishesAfterNavigation();
  await previewSurvivesExport();
  await restoreExcludesBackgroundWrites();
  await staleMeterCannotUndoRestore();
  await staleClearCannotUndoRestore();
  await meterFailuresStayLocal();
  await lateConcurrentWrites();
  await homeAfterRestore();
  await exportDuringRestore();
  await previewReleasesMeter();
  const browser = createSharedBrowser();
  const tab = openTab(browser, NAMES, { ownerUid: OWNER });
  const { validateBackupText: validate, restoreValidatedBackup: restore } = tab.product;

  const extra = JSON.parse(v4File());
  extra.state.events[0].previous.extra = "unused";
  extra.followerState.custom = { unrelated: [1] };
  extra.friendNotes.notes["3001"].extra = true;
  extra.usageState.currentDay.extra = [1, 2, 3];
  extra.followerRemovalLog.entries[0].extra = "unused";
  extra.profileVisits["3001"].extra = 123;
  const sanitized = validate(JSON.stringify(extra), OWNER);
  assert(sanitized.ok && !JSON.stringify(sanitized).includes('"extra"') &&
    !sanitized.followerState.custom && sanitized.stateSerialized === R_BACKUP,
    "only fields of the validated backup schema reach storage");

  // ---- Format contract ----------------------------------------------------
  assert(tab.product.BACKUP_VERSION === 4, "new backups are v4");
  assert(
    JSON.stringify(tab.product.SUPPORTED_BACKUP_VERSIONS) === "[1,2,3,4]",
    "v1, v2, and v3 must remain restorable"
  );
  setCurrent(browser, R_BACKUP, F_BACKUP, N_BACKUP, V4_FULL_DOMAINS);
  // Environment/UI preferences & credentials must never ride along in a backup.
  browser.storage.set("weiboToolkit.page.showProfileFriendNotes.v1", true);
  const radarLoaded = tab.product.loadState(OWNER);
  const followerLoaded = tab.product.loadFollowerState(OWNER);
  const notesLoaded = tab.product.loadFriendNotesState(OWNER);
  const logLoaded = tab.product.loadFollowerRemovalLogForBackup(OWNER);
  const presetsLoaded = tab.product.loadFollowerHygienePresetsForBackup(OWNER);
  const usageLoaded = tab.product.loadUsageStateForBackup(OWNER);
  const visitsLoaded = tab.product.loadProfileVisitsForBackup(OWNER);
  assert(
    radarLoaded.ok &&
      followerLoaded.ok &&
      notesLoaded.ok &&
      logLoaded.ok &&
      presetsLoaded.ok &&
      usageLoaded.ok &&
      visitsLoaded.ok,
    "fixtures must be valid states"
  );
  const exportedAt = new Date(T);
  let threw = false;
  try {
    tab.product.createBackup(OWNER, radarLoaded.state, followerLoaded.state, exportedAt);
  } catch (_) {
    threw = true;
  }
  assert(threw, "a backup that does not state its friend-notes coverage must be refused");
  threw = false;
  try {
    tab.product.createBackup(
      OWNER,
      radarLoaded.state,
      followerLoaded.state,
      exportedAt,
      notesLoaded.state
    );
  } catch (_) {
    threw = true;
  }
  assert(threw, "a backup that omits v4 extra domain coverage must be refused");
  threw = false;
  try {
    tab.product.createBackup(
      OWNER,
      radarLoaded.state,
      followerLoaded.state,
      exportedAt,
      notesState([], OTHER_OWNER),
      V4_EMPTY_DOMAINS
    );
  } catch (_) {
    threw = true;
  }
  assert(threw, "friend notes of another owner must not be exported");
  const backup = tab.product.createBackup(
    OWNER,
    radarLoaded.state,
    followerLoaded.state,
    exportedAt,
    notesLoaded.state,
    {
      followerRemovalLog: logLoaded.state,
      followerHygienePresets: presetsLoaded.state,
      usageState: usageLoaded.state,
      profileVisits: visitsLoaded.visits,
    }
  );
  assert(
    JSON.stringify(Object.keys(backup).sort()) ===
      JSON.stringify([
        "appVersion",
        "backupFormat",
        "backupVersion",
        "exportedAt",
        "followerHygienePresets",
        "followerRemovalLog",
        "followerState",
        "friendNotes",
        "ownerUid",
        "profileVisits",
        "state",
        "usageState",
      ]),
    `backup carries exactly its declared fields: ${Object.keys(backup).join(",")}`
  );
  const backupText = tab.product.serializeBackup(backup);
  for (const leaked of ["showProfileFriendNotes", "cookie", "XSRF", "token"]) {
    assert(!backupText.includes(leaked), `backup must not contain ${leaked}`);
  }
  const emptyBackup = tab.product.createBackup(
    OWNER,
    radarLoaded.state,
    null,
    exportedAt,
    null,
    V4_EMPTY_DOMAINS
  );
  assert(
    Object.prototype.hasOwnProperty.call(emptyBackup, "friendNotes") &&
      emptyBackup.friendNotes === null &&
      emptyBackup.followerRemovalLog === null &&
      emptyBackup.followerHygienePresets === null &&
      emptyBackup.usageState === null &&
      emptyBackup.profileVisits === null,
    "the absence of optional backup domains is recorded explicitly"
  );
  assert(browser.writes.length === 0, "creating a backup writes nothing");

  // ---- v4 round trip ------------------------------------------------------
  setCurrent(browser);
  const v4TokensEmpty = tab.product.readV4RestorePreviewTokens(OWNER);
  assert(v4TokensEmpty.ok, "preview tokens read cleanly");
  const validated = validate(backupText, OWNER);
  assert(
    validated.ok &&
      validated.backupVersion === 4 &&
      validated.followerCovered &&
      validated.friendNotesCovered &&
      validated.v4DomainsCovered,
    "an exported v4 backup must validate with full coverage"
  );
  const restored = await restore(
    validated,
    R_CURRENT,
    F_CURRENT,
    N_CURRENT,
    v4TokensEmpty.tokens
  );
  assert(
    restored.ok &&
      restored.followerRestored &&
      restored.friendNotesRestored &&
      restored.v4DomainsRestored,
    `v4 restore must succeed: ${JSON.stringify(restored)}`
  );
  assertStored(browser, R_BACKUP, F_BACKUP, N_BACKUP, "v4 round trip");
  assert(
    tab.product.loadFollowerRemovalLogForBackup(OWNER).state.entries[0].uid === "9101" &&
      tab.product.loadFollowerHygienePresetsForBackup(OWNER).state.presets[0].name === "低互动" &&
      tab.product.loadUsageStateForBackup(OWNER).state.currentDay.activeSeconds === 125 &&
      tab.product.loadProfileVisitsForBackup(OWNER).visits["3001"].count === 9,
    "all four v4 domains round-trip identically"
  );
  const reloaded = tab.product.loadFriendNotesState(OWNER);
  assert(
    reloaded.ok && JSON.stringify(reloaded.state) === N_BACKUP,
    "restored friend notes must load as a valid state"
  );
  assert(
    !("3003" in reloaded.state.notes),
    "restore replaces the notes; it does not merge profiles the backup lacks"
  );
  assert(browser.fetchCalls === 0, "restore never uses the network");

  // Explicit null v4 domains erase pre-existing local values on v4 restore.
  setCurrent(browser, R_CURRENT, F_CURRENT, N_CURRENT, V4_FULL_DOMAINS);
  const tokensBeforeNull = tab.product.readV4RestorePreviewTokens(OWNER);
  const v4NullValidated = validate(
    tab.product.serializeBackup(emptyBackup),
    OWNER
  );
  assert(
    (await restore(v4NullValidated, R_CURRENT, F_CURRENT, N_CURRENT, tokensBeforeNull.tokens)).ok &&
      stored(browser, REMOVAL_LOG_KEY) === null &&
      stored(browser, PRESETS_KEY) === null &&
      stored(browser, USAGE_KEY) === null &&
      stored(browser, VISITS_KEY) === null,
    "v4 backup with explicit nulls must clear pre-existing v4 domains"
  );

  // ---- v3 round trip kept intact (leaves v4 domains untouched) ------------
  setCurrent(browser, R_CURRENT, F_CURRENT, N_CURRENT, V4_FULL_DOMAINS);
  const v3Validated = validate(v3File(), OWNER);
  assert(
    v3Validated.ok && !v3Validated.v4DomainsCovered,
    "v3 backup validates without v4 coverage"
  );
  const v3Restored = await restore(v3Validated, R_CURRENT, F_CURRENT, N_CURRENT);
  assert(
    v3Restored.ok &&
      v3Restored.followerRestored &&
      v3Restored.friendNotesRestored &&
      v3Restored.v4DomainsRestored === false &&
      tab.product.loadProfileVisitsForBackup(OWNER).visits["3001"].count === 9 &&
      stored(browser, USAGE_KEY) !== null,
    "v3 restore must succeed and leave v4 domains untouched"
  );

  // An explicit "no friend notes" v3 backup reproduces that condition.
  setCurrent(browser);
  const none = validate(v3File({ friendNotes: null }), OWNER);
  assert(none.ok && none.friendNotesCovered && none.friendNotesState === null, "explicit null coverage");
  assert((await restore(none, R_CURRENT, F_CURRENT, N_CURRENT)).ok, "explicit-null restore succeeds");
  assertStored(browser, R_BACKUP, F_BACKUP, null, "explicit-null restore");

  // ---- v1 / v2 keep their meaning ----------------------------------------
  for (const [version, extra] of [
    [1, {}],
    [2, { followerState: JSON.parse(F_BACKUP) }],
  ]) {
    // Even unreadable local notes are none of an old backup's business.
    for (const localNotes of [N_CURRENT, "{damaged"]) {
      setCurrent(browser, R_CURRENT, F_CURRENT, localNotes);
      const legacy = validate(fileV(version, extra), OWNER);
      assert(legacy.ok, `v${version} must still validate`);
      assert(legacy.friendNotesCovered === false, `v${version} must not claim friend-notes coverage`);
      assert(legacy.followerCovered === (version === 2), `v${version} follower coverage unchanged`);
      const legacyRestored = await restore(legacy, R_CURRENT, F_CURRENT);
      assert(
        legacyRestored.ok && legacyRestored.friendNotesRestored === false,
        `v${version} must still restore`
      );
      assertStored(
        browser,
        R_BACKUP,
        version === 2 ? F_BACKUP : F_CURRENT,
        localNotes,
        `v${version} restore`
      );
      assert(
        !browser.writes.includes(notesKey(OWNER)) && !browser.lockNames.includes(NOTES_LOCK),
        `v${version} restore must not write or even lock friend notes`
      );
    }
  }
  // A friendNotes field smuggled into an old version is not coverage.
  const smuggled = validate(fileV(2, { followerState: null, friendNotes: JSON.parse(N_BACKUP) }), OWNER);
  assert(smuggled.ok && smuggled.friendNotesCovered === false, "v2 never covers friend notes");

  // ---- Rejected before any preview ---------------------------------------
  setCurrent(browser);
  const withoutNotes = JSON.parse(v3File());
  delete withoutNotes.friendNotes;
  const withoutFollower = JSON.parse(v3File());
  delete withoutFollower.followerState;
  const duplicateRadar = radarState("duplicate");
  duplicateRadar.events.push({ ...duplicateRadar.events[0], subjectUid: "9102" });
  const duplicateFollower = followerState("duplicate");
  duplicateFollower.events.push({ ...duplicateFollower.events[0], uid: "9103" });
  const invalidDay = (fields) => v4File({
    usageState: { ...USAGE_BACKUP, currentDay: { ...USAGE_BACKUP.currentDay, ...fields } },
  });
  const tooManyVisits = Object.fromEntries(
    Array.from({ length: 2001 }, (_, i) => [String(i + 3000), { count: 1, lastVisitedAt: T }])
  );
  const rejections = [
    ["{", OWNER, "MALFORMED_JSON"],
    ["[]", OWNER, "INVALID_TOP_LEVEL"],
    [v4File({ ownerUid: "01001" }), OWNER, "INVALID_OWNER_UID"],
    [v4File({ exportedAt: "not a date" }), OWNER, "INVALID_EXPORTED_AT"],
    [invalidDay({ date: "2027-02-29" }), OWNER, "INVALID_USAGE_STATE"],
    [invalidDay({ activeSeconds: 86401 }), OWNER, "INVALID_USAGE_STATE"],
    [invalidDay({ uniquePostIds: ["AbCd12", "AbCd12"] }), OWNER, "INVALID_USAGE_STATE"],
    [v4File({ profileVisits: tooManyVisits }), OWNER, "INVALID_PROFILE_VISITS"],
    [v4File({ state: duplicateRadar }), OWNER, "DUPLICATE_EVENT_ID"],
    [v4File({ followerState: duplicateFollower }), OWNER, "DUPLICATE_EVENT_ID"],
    [JSON.stringify(withoutNotes), OWNER, "MISSING_FRIEND_NOTES"],
    [JSON.stringify(withoutFollower), OWNER, "MISSING_FOLLOWER_STATE"],
    [v3File(), OTHER_OWNER, "OWNER_UID_MISMATCH"],
    [v3File({ backupVersion: 5 }), OWNER, "UNSUPPORTED_BACKUP_VERSION"],
    [v4File({ backupVersion: 5 }), OWNER, "UNSUPPORTED_BACKUP_VERSION"],
    [v4File({ followerRemovalLog: { schemaVersion: 2, ownerUid: OWNER, entries: [] } }), OWNER, "INVALID_FOLLOWER_REMOVAL_LOG"],
    [v4File({ followerRemovalLog: { schemaVersion: 1, ownerUid: OTHER_OWNER, entries: [] } }), OWNER, "INVALID_FOLLOWER_REMOVAL_LOG"],
    [v4File({ followerHygienePresets: { schemaVersion: 2, presets: [] } }), OWNER, "INVALID_FOLLOWER_HYGIENE_PRESETS"],
    [v4File({ usageState: { version: 2 } }), OWNER, "INVALID_USAGE_STATE"],
    [v4File({ profileVisits: { badUid: { count: 1, lastVisitedAt: T } } }), OWNER, "INVALID_PROFILE_VISITS"],
    [v3File({ friendNotes: notesState([["3001", "x"]], OTHER_OWNER) }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: notesState([[OWNER, "不能为自己建档"]]) }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: { schemaVersion: 2, ownerUid: OWNER, notes: {} } }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: { schemaVersion: 1, ownerUid: OWNER } }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: "notes" }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: notesState([["阿岚", "昵称不能当主键"]]) }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: notesState([["3001", "字".repeat(1001)]]) }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: notesState([["3001", "", []]]) }), OWNER, "INVALID_FRIEND_NOTES"],
    [v3File({ friendNotes: notesState([["3001", "x", ["重复", "重复"]]]) }), OWNER, "INVALID_FRIEND_NOTES"],
    [
      v3File({
        friendNotes: {
          schemaVersion: 1,
          ownerUid: OWNER,
          notes: { 3001: { note: "x", tags: [], createdAt: "昨天", updatedAt: T } },
        },
      }),
      OWNER,
      "INVALID_FRIEND_NOTES",
    ],
    [v3File({ followerState: { schemaVersion: 9 } }), OWNER, "INVALID_FOLLOWER_STATE"],
    [v3File({ state: { schemaVersion: 1 } }), OWNER, "INVALID_STATE"],
  ];
  for (const [text, currentOwner, reason] of rejections) {
    const rejected = validate(text, currentOwner);
    assert(
      !rejected.ok && rejected.failureKind === "BACKUP_RESTORE_ERROR" && rejected.reason === reason,
      `expected ${reason}, got ${JSON.stringify(rejected)}`
    );
  }
  assert(browser.writes.length === 0, "rejected backups write nothing");

  // The live owner is re-checked at confirmation time.
  tab.ownerUid = OTHER_OWNER;
  const ownerChanged = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  tab.ownerUid = OWNER;
  assert(!ownerChanged.ok && ownerChanged.reason === "OWNER_UID_MISMATCH", "owner re-check");
  assertStored(browser, R_CURRENT, F_CURRENT, N_CURRENT, "owner change");

  const preview = tab.product.readV4RestorePreviewTokens(OWNER);
  onGrant(browser, RADAR_LOCK, 1, () => { tab.ownerUid = OTHER_OWNER; });
  const switched = await restore(validate(v4File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT, preview.tokens);
  tab.ownerUid = OWNER;
  assert(!switched.ok && switched.reason === "OWNER_UID_MISMATCH" && browser.writes.length === 0,
    "an account switch while waiting for the first write lock cancels the entire restore");

  // ---- Changes made after the preview ------------------------------------
  // Notes edited in another tab while the preview was open: nothing is written.
  setCurrent(browser, R_CURRENT, F_CURRENT, N_NEWER);
  const stalePreview = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  assert(
    !stalePreview.ok && stalePreview.reason === "FRIEND_NOTES_CHANGED_SINCE_PREVIEW",
    `notes changed since preview must be refused: ${JSON.stringify(stalePreview)}`
  );
  assert(browser.writes.length === 0, "a refused restore performs zero writes");
  assertStored(browser, R_CURRENT, F_CURRENT, N_NEWER, "stale preview");

  // No lock, no restore: fail before the first write.
  setCurrent(browser);
  browser.locksAvailable = false;
  const noLock = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  browser.locksAvailable = true;
  assert(!noLock.ok && noLock.failureKind === "STATE_LOCK_UNAVAILABLE", "lock required");
  assert(browser.writes.length === 0, "no unlocked restore write");

  // Notes saved by another tab after the early check but before the notes
  // write: that note is kept, and both earlier writes are undone.
  setCurrent(browser);
  onGrant(browser, NOTES_LOCK, 2, () => browser.storage.set(notesKey(OWNER), N_NEWER));
  const raced = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  assert(!raced.ok, "a restore that lost the notes race must not report success");
  assert(
    raced.reason === "FRIEND_NOTES_RESTORE_FAILED_ROLLED_BACK" && raced.rollbackSucceeded === true,
    `a fully undone restore must say so: ${JSON.stringify(raced)}`
  );
  assertStored(browser, R_CURRENT, F_CURRENT, N_NEWER, "notes race");

  // Same race, but another tab has also committed a newer follower state
  // before the rollback: it is preserved and the result is reported as partial.
  setCurrent(browser);
  onGrant(browser, NOTES_LOCK, 2, () => browser.storage.set(notesKey(OWNER), N_NEWER));
  onGrant(browser, FOLLOWER_LOCK, 2, () => browser.storage.set(followerKey(OWNER), F_NEWER));
  const partialFollower = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  assert(
    !partialFollower.ok &&
      partialFollower.reason === "FRIEND_NOTES_RESTORE_FAILED_PARTIAL" &&
      partialFollower.rollbackSucceeded === false,
    `a rollback that met newer data must be reported as partial: ${JSON.stringify(partialFollower)}`
  );
  assertStored(browser, R_CURRENT, F_NEWER, N_NEWER, "rollback keeps a newer follower state");

  // And the same for a newer Friend Radar state.
  setCurrent(browser);
  onGrant(browser, NOTES_LOCK, 2, () => browser.storage.set(notesKey(OWNER), N_NEWER));
  onGrant(browser, RADAR_LOCK, 2, () => browser.storage.set(radarKey(OWNER), R_NEWER));
  const partialRadar = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  assert(
    !partialRadar.ok && partialRadar.reason === "FRIEND_NOTES_RESTORE_FAILED_PARTIAL",
    `newer Friend Radar data must make the result partial: ${JSON.stringify(partialRadar)}`
  );
  assertStored(browser, R_NEWER, F_CURRENT, N_NEWER, "rollback keeps a newer Friend Radar state");

  // ---- Write failures in the notes third ---------------------------------
  // Clean failure: notes provably untouched, everything else put back.
  setCurrent(browser);
  browser.writeBehavior = (key) => (key === notesKey(OWNER) ? "throw" : undefined);
  const cleanFailure = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  browser.writeBehavior = null;
  assert(
    !cleanFailure.ok && cleanFailure.reason === "FRIEND_NOTES_RESTORE_FAILED_ROLLED_BACK",
    `a clean notes failure must roll back: ${JSON.stringify(cleanFailure)}`
  );
  assertStored(browser, R_CURRENT, F_CURRENT, N_CURRENT, "clean notes failure");

  // The notes write may have landed: nothing is rolled back and nothing is
  // called a success or a cancellation.
  setCurrent(browser);
  browser.writeBehavior = (key) => (key === notesKey(OWNER) ? "land-then-throw" : undefined);
  const uncertain = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  browser.writeBehavior = null;
  assert(
    !uncertain.ok && uncertain.reason === "RESTORE_STATE_UNCERTAIN" && uncertain.rollbackSucceeded === false,
    `an unknown notes outcome must be reported as uncertain: ${JSON.stringify(uncertain)}`
  );
  assert(
    stored(browser, radarKey(OWNER)) === R_BACKUP && stored(browser, followerKey(OWNER)) === F_BACKUP,
    "an uncertain outcome must not be followed by a rollback that assumes failure"
  );

  // Rollback itself cannot be confirmed: uncertain, never "rolled back".
  setCurrent(browser);
  let radarWrites = 0;
  browser.writeBehavior = (key) => {
    if (key === notesKey(OWNER)) return "throw";
    if (key === radarKey(OWNER)) {
      radarWrites += 1;
      return radarWrites > 1 ? "throw" : undefined;
    }
    return undefined;
  };
  const rollbackFailed = await restore(validate(v3File(), OWNER), R_CURRENT, F_CURRENT, N_CURRENT);
  browser.writeBehavior = null;
  assert(
    !rollbackFailed.ok && rollbackFailed.reason === "RESTORE_STATE_UNCERTAIN" && rollbackFailed.rollbackSucceeded === false,
    `a failed rollback must be reported as uncertain: ${JSON.stringify(rollbackFailed)}`
  );

  // ---- Damaged current Friend Radar value ---------------------------------
  // A restore the user confirmed is the way out of a damaged value: its exact
  // bytes are the expected value, so the restore replaces it...
  const R_DAMAGED = '{"schemaVersion":1,"ownerUid":';
  setCurrent(browser, R_DAMAGED);
  assert(!tab.product.loadState(OWNER).ok, "the damaged value must not load");
  const overDamaged = await restore(validate(v3File(), OWNER), R_DAMAGED, F_CURRENT, N_CURRENT);
  assert(overDamaged.ok, `a damaged value must be replaceable: ${JSON.stringify(overDamaged)}`);
  assertStored(browser, R_BACKUP, F_BACKUP, N_BACKUP, "restore over a damaged value");

  // ...but only those bytes: a different damaged value is still a conflict,
  // and a value that cannot be read at all is never treated as absent.
  setCurrent(browser, R_DAMAGED + " ");
  const otherDamage = await restore(validate(v3File(), OWNER), R_DAMAGED, F_CURRENT, N_CURRENT);
  assert(
    !otherDamage.ok && otherDamage.failureKind === "CONCURRENT_MODIFICATION" && browser.writes.length === 0,
    `changed damaged bytes must be refused: ${JSON.stringify(otherDamage)}`
  );
  setCurrent(browser, R_DAMAGED);
  browser.failRead = (key) => key === radarKey(OWNER);
  const unreadable = await restore(validate(v3File(), OWNER), null, F_CURRENT, N_CURRENT);
  browser.failRead = null;
  assert(
    !unreadable.ok && unreadable.failureKind === "STORAGE_ERROR" && browser.writes.length === 0,
    `an unreadable value must stop the restore: ${JSON.stringify(unreadable)}`
  );

  // ---- v4 rollback / partial / uncertain invariants -----------------------
  // Clean failure on usageState must roll back removalLog, presets, notes, follower, and radar.
  setCurrent(browser);
  const tokensCleanFail = tab.product.readV4RestorePreviewTokens(OWNER).tokens;
  browser.writeBehavior = (key) => (key === USAGE_KEY ? "throw" : undefined);
  const v4RolledBack = await restore(
    validate(v4File(), OWNER),
    R_CURRENT,
    F_CURRENT,
    N_CURRENT,
    tokensCleanFail
  );
  browser.writeBehavior = null;
  assert(
    !v4RolledBack.ok &&
      v4RolledBack.reason === "V4_DOMAIN_RESTORE_FAILED_ROLLED_BACK" &&
      v4RolledBack.rollbackSucceeded === true &&
      stored(browser, REMOVAL_LOG_KEY) === null &&
      stored(browser, PRESETS_KEY) === null,
    `v4 clean domain failure must roll back all prior domains: ${JSON.stringify(v4RolledBack)}`
  );
  assertStored(browser, R_CURRENT, F_CURRENT, N_CURRENT, "v4 clean failure rollback");

  // Unknown usageState mutation must NOT roll back prior domains.
  setCurrent(browser);
  const tokensUncertain = tab.product.readV4RestorePreviewTokens(OWNER).tokens;
  browser.writeBehavior = (key) => (key === USAGE_KEY ? "land-then-throw" : undefined);
  const v4Uncertain = await restore(
    validate(v4File(), OWNER),
    R_CURRENT,
    F_CURRENT,
    N_CURRENT,
    tokensUncertain
  );
  browser.writeBehavior = null;
  assert(
    !v4Uncertain.ok &&
      v4Uncertain.reason === "RESTORE_STATE_UNCERTAIN" &&
      v4Uncertain.rollbackSucceeded === false &&
      stored(browser, radarKey(OWNER)) === R_BACKUP,
    `v4 unknown mutation outcome must report uncertain without rollback: ${JSON.stringify(v4Uncertain)}`
  );

  // Partial rollback when another tab modified Friend Notes before rollback locked it.
  setCurrent(browser);
  const tokensPartial = tab.product.readV4RestorePreviewTokens(OWNER).tokens;
  onGrant(browser, USAGE_LOCK, 1, () => browser.storage.set(USAGE_KEY, JSON.stringify(USAGE_BACKUP)));
  onGrant(browser, NOTES_LOCK, 3, () => browser.storage.set(notesKey(OWNER), N_NEWER));
  const v4Partial = await restore(
    validate(v4File(), OWNER),
    R_CURRENT,
    F_CURRENT,
    N_CURRENT,
    tokensPartial
  );
  assert(
    !v4Partial.ok &&
      v4Partial.reason === "V4_DOMAIN_RESTORE_FAILED_PARTIAL" &&
      v4Partial.rollbackSucceeded === false &&
      stored(browser, notesKey(OWNER)) === N_NEWER,
    `v4 rollback encountering newer notes must report partial and keep newer notes: ${JSON.stringify(v4Partial)}`
  );

  console.log("friend notes backup v4 invariants passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
