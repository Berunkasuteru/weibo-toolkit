"use strict";

const {
  assert,
  notesKey,
  radarKey,
  followerKey,
  createSharedBrowser,
  openTab,
  createFakeDocument,
  mountProfileSkeleton,
  findAll,
  findButton,
} = require("./friend-notes-fixture");

const NAMES = [
  "ensureProfileFriendNotes", "findProfileExtrasInsertionPoint",
  "rebuildProfileFriendNotes", "shouldProtectPageUnload", "openProfileNicknamePopover",
  "showFriendNotesManager", "deriveFriendNoteEntries",
  "showFriendNoteDetail",
  "buildFriendNoteEditor",
  "saveFriendNote",
  "friendNoteRecordToken",
  "loadFriendNotesState",
  "loadPageCleanupPreferences",
  "closePanel",
  "setPanelExitLocked",
  "showToolkitHome", "showAutoUpdateSettings", "refreshOpenToolkitHome", "installToolkitLauncher",
  "mockManualOwner: (uid) => { manualRadarRun = manualFollowerRun = uid ? { ownerUid: uid } : null; updateRunning = followerUpdateRunning = Boolean(uid); }",
  "renderEvents",
  "renderFollowerEvents",
  "showFollowerRemovalLog",
  "showRelationshipOverview",
  // Startup is skipped by the test loader, so the preference object that
  // startup would have loaded is injected here.
  "setPagePreferences: (value) => { pageCleanupPreferences = value; }",
];

const OWNER = "1001";
const LAN = "3001";
const OTHER = "3002";
const T = "2026-09-01T08:00:00.000Z";
const PANEL_ID = "wfr-profile-friend-notes";
const HOSTILE = '<img src=x onerror="alert(1)"> & <b>阿岚</b>';

const notesState = (entries) => ({
  schemaVersion: 1,
  ownerUid: OWNER,
  notes: Object.fromEntries(
    entries.map(([uid, note, tags = []]) => [
      uid,
      { note, tags, createdAt: T, updatedAt: T },
    ])
  ),
});

function openProfileTab(browser, preferences = {}) {
  const dom = createFakeDocument();
  const skeleton = mountProfileSkeleton(dom.document);
  const timers = new Map();
  const tab = openTab(browser, NAMES, {
    ownerUid: OWNER,
    context: {
      document: dom.document, MutationObserver: dom.MutationObserver,
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
  });
  tab.timers = timers;
  tab.document = dom.document;
  tab.skeleton = skeleton;
  tab.product.setPagePreferences({
    showProfileExtras: false,
    showProfileFriendNotes: true,
    ...preferences,
  });
  tab.visit = (pathname) => {
    tab.location.pathname = pathname;
    tab.location.href = `https://weibo.com${pathname}`;
    return tab.product.ensureProfileFriendNotes();
  };
  tab.panels = () => findAll(dom.document.body, (node) => node.id === PANEL_ID);
  tab.panel = () => {
    const panels = tab.panels();
    assert(panels.length === 1, `expected one profile panel, found ${panels.length}`);
    return panels[0];
  };
  tab.connectedObservers = () =>
    dom.document.observers.filter((observer) => observer.connected).length;
  return tab;
}

const textarea = (root) => findAll(root, (node) => node.tagName === "TEXTAREA")[0];
const statusText = (root) =>
  findAll(root, (node) => node.getAttribute("role") === "status")
    .map((node) => node.textContent)
    .join(" ");

async function independentAutoSettings() {
  const browser = createSharedBrowser();
  const tab = openProfileTab(browser);
  const root = tab.document.body;
  const select = (label) => findAll(root, (node) => node.tagName === "SELECT" && node.getAttribute("aria-label") === label)[0];
  for (const [module, title, other, otherTitle] of [
    ["friendRadar", "关系雷达", "followerSnapshot", "粉丝快照"],
    ["followerSnapshot", "粉丝快照", "friendRadar", "关系雷达"],
  ]) {
    for (const field of ["autoOutcome", "autoAttempt", "autoInterval"]) {
      const key = `weiboToolkit.${module}.${field}.v1.${OWNER}`;
      browser.storage.set(key, "damaged");
      tab.product.showAutoUpdateSettings();
      const affected = select(title + "自动更新间隔");
      const independent = select(otherTitle + "自动更新间隔");
      assert(select("外观") && root.textContent.includes("无法读取") && independent && !independent.disabled,
        "one unreadable automatic update field leaves theme and the other module available");
      assert(affected && Boolean(affected.disabled) === (field === "autoInterval"),
        "an unreadable interval is not silently treated as disabled or replaced");
      independent.value = "72";
      await independent.dispatch("change");
      assert(browser.storage.get(`weiboToolkit.${other}.autoInterval.v1.${OWNER}`) === 72 &&
        browser.storage.get(key) === "damaged", "saving the independent interval preserves damaged metadata");
      browser.storage.delete(key);
    }
  }
}

async function homeAndPanelFocus() {
  const tab = openProfileTab(createSharedBrowser());
  const doc = tab.document;
  const root = doc.body;
  const keyboard = (key, target, extra) => doc.dispatch("keydown", {
    key, target, stopPropagation() {}, ...extra,
  });
  tab.product.mockManualOwner(OTHER);
  tab.product.showToolkitHome();
  assert(!root.textContent.includes("自动更新中") && !root.textContent.includes("后台自动更新正在进行") &&
    findButton(root, "立即更新").disabled && findButton(root, "更新粉丝快照").disabled,
    "a different account's manual scans do not masquerade as this account's automatic updates");
  tab.product.mockManualOwner(null);
  const body = doc.querySelector(".wfr-body");
  body.scrollTop = 88;
  findButton(root, "查看事件").focus();
  tab.product.refreshOpenToolkitHome();
  assert(doc.activeElement === findButton(root, "查看事件") && doc.querySelector(".wfr-body").scrollTop === 88,
    "refreshing the open home preserves both keyboard position and scroll position");
  root.focus();
  await keyboard("Tab", root);
  assert(doc.activeElement === findButton(root, "关闭"), "Tab recovers focus when a disabled control dropped it to body");
  const summary = doc.createElement("p");
  summary.setAttribute("tabindex", "-1");
  const next = doc.createElement("button");
  doc.querySelector(".wfr-body").append(summary, next);
  summary.focus();
  let prevented = false;
  await keyboard("Tab", summary, { preventDefault() { prevented = true; } });
  assert(!prevented || doc.activeElement === next, "Tab on a focused summary does not skip the action after it");
  root.focus();
  await keyboard("Escape", root, { isComposing: true });
  assert(doc.querySelector(".wfr-body"), "IME Escape leaves the dialog open");
  await keyboard("Escape", root);
  assert(!doc.querySelector(".wfr-body") && doc.listenerCount() === 0, "Escape closes even after focus loss and releases the listener");
}

async function suspendedProfileDraft() {
  const browser = createSharedBrowser();
  const view = openProfileTab(browser);
  const trigger = view.document.createElement("button");
  view.document.body.append(trigger);
  view.product.openProfileNicknamePopover(trigger, ["曾用名"]);
  trigger.focus();
  let prevented = false;
  await view.document.dispatch("keydown", { key: "Tab", target: trigger, preventDefault: () => { prevented = true; } });
  assert(!prevented && view.document.activeElement === trigger, "nickname history cannot trap Tab outside its popover");
  await view.document.dispatch("click", { target: view.document.body });
  view.visit("/u/" + LAN);
  await findButton(view.panel(), "添加备注与标签").click();
  const input = textarea(view.panel());
  input.value = "暂存的备注";
  await input.dispatch("input");
  view.product.setPagePreferences({ showProfileExtras: true, showProfileFriendNotes: true });
  view.product.rebuildProfileFriendNotes();
  assert(textarea(view.panel()) === input, "display changes preserve the editing context");
  view.visit("/u/" + OTHER);
  assert(!textarea(view.panel()) && view.product.shouldProtectPageUnload(), "draft is hidden and protected on another route");
  view.ownerUid = "9001";
  view.visit("/u/" + LAN);
  assert(!textarea(view.panel()), "profile drafts cannot cross signed-in accounts");
  browser.storage.set(notesKey(OWNER), JSON.stringify(notesState([[LAN, "备份中的版本"]])));
  view.ownerUid = OWNER;
  view.visit("/u/" + LAN);
  assert(textarea(view.panel()).value === "暂存的备注", "returning recovers the original draft");
  await findButton(view.panel(), "保存").click();
  assert(view.panel().textContent.includes("已被其他标签页修改") && textarea(view.panel()).value === "暂存的备注" &&
    JSON.parse(browser.storage.get(notesKey(OWNER))).notes[LAN].note === "备份中的版本",
    "restoring a backup cannot silently rebase a draft onto the restored record");
  await findButton(view.panel(), "取消").click();
  assert(!view.product.shouldProtectPageUnload(), "a resolved draft no longer protects page unload");
}

function customProfileDiscovery() {
  const tab = openProfileTab(createSharedBrowser());
  const { main, header, tabs } = tab.skeleton;
  const post = tab.document.createElement("article");
  for (const label of ["精选", "微博", "视频"]) {
    const span = tab.document.createElement("span");
    span.textContent = label;
    post.append(span);
  }
  main.append(post);
  assert(tab.product.findProfileExtrasInsertionPoint()?.before === tabs,
    "posts cannot impersonate or outrank the profile tab strip");
  const link = tab.document.createElement("a");
  link.href = "/u/" + OWNER;
  header.append(link);
  assert(!tab.visit("/custom-slug") && !tab.panels().length, "a stale self header exposes no other user's notes");
  link.href = "/u/" + LAN;
  const job = [...tab.timers].find(([, ms]) => ms === 250);
  assert(job, "a custom profile can replace the previous header after routing");
  job[0]();
  assert(tab.panels().length === 1, "the delayed header is discovered");
}

async function replacedCustomProfile() {
  const browser = createSharedBrowser();
  const tab = openProfileTab(browser);
  const link = tab.document.createElement("a");
  link.href = "/u/" + LAN;
  tab.skeleton.header.append(link);
  assert(tab.visit("/custom-slug"), "a custom profile has one verified author");
  await findButton(tab.panel(), "添加备注与标签").click();
  const draft = textarea(tab.panel());
  draft.value = "留给原作者";
  await draft.dispatch("input");
  const notify = (target) => {
    const observer = tab.document.observers.find((item) => item.connected);
    const options = observer.targets.get(target);
    assert(options && !observer.targets.get(tab.document.body)?.subtree, "notice a replaced host without a full-page observer");
    if (target === tab.skeleton.header) {
      assert(options.subtree && options.attributeFilter.includes("href"), "track recycled author links in the header");
    }
    observer.callback([{ target }]);
    for (const [fn, ms] of [...tab.timers]) if (ms === 0 && tab.timers.delete(fn)) fn();
  };
  link.href = "/u/" + OTHER;
  notify(tab.skeleton.header);
  assert(!textarea(tab.panel()) && tab.product.shouldProtectPageUnload(), "a reused header cannot show the previous author's draft");
  tab.document.body.removeChild(tab.skeleton.main);
  tab.skeleton = mountProfileSkeleton(tab.document);
  link.href = "/u/" + LAN;
  tab.skeleton.header.append(link);
  notify(tab.document.body);
  assert(textarea(tab.panel()) === draft, "replacing the complete main element reattaches the original draft");
}

async function profilePanel() {
  const browser = createSharedBrowser();
  browser.storage.set(
    notesKey(OWNER),
    JSON.stringify(notesState([[LAN, HOSTILE, ["<i>摄影</i>"]]]))
  );
  browser.writes.length = 0;

  // The option is off by default, and off means nothing is inserted.
  const defaults = openTab(browser, NAMES, { ownerUid: OWNER });
  assert(
    defaults.product.loadPageCleanupPreferences().showProfileFriendNotes === false,
    "the profile-page option must default to off"
  );
  const disabled = openProfileTab(browser, { showProfileFriendNotes: false });
  assert(disabled.visit(`/u/${LAN}`) === false, "a disabled option renders nothing");
  assert(disabled.panels().length === 0, "no panel while the option is off");

  const tab = openProfileTab(browser);
  assert(tab.visit(`/u/${LAN}`) === true, "the panel renders on a supported profile");
  const lanPanel = tab.panel();
  assert(
    lanPanel.parentNode === tab.skeleton.host &&
      tab.skeleton.host.childNodes.indexOf(lanPanel) ===
        tab.skeleton.host.childNodes.indexOf(tab.skeleton.tabs) - 1,
    "the panel is inserted as a sibling next to the tab strip"
  );
  assert(
    tab.skeleton.header.textContent === "微博原生资料区",
    "Weibo's own nodes are left untouched"
  );

  // User text is text. Markup in a note or tag never becomes an element.
  assert(
    findAll(lanPanel, (node) => node.textContent === HOSTILE && node.childNodes.length === 0).length === 1,
    "the note is rendered verbatim as a single text node"
  );
  assert(
    findAll(lanPanel, (node) => node.textContent === "<i>摄影</i>" && node.childNodes.length === 0).length === 1,
    "a tag is rendered verbatim as text"
  );
  assert(
    findAll(tab.document.body, (node) => ["IMG", "B", "I", "SCRIPT"].includes(node.tagName)).length === 0,
    "no element may be created from user text"
  );

  // Another person's page never shows the previous person's note.
  assert(tab.visit(`/u/${OTHER}`) === true, "the panel follows the route");
  const otherPanel = tab.panel();
  assert(otherPanel !== lanPanel, "a new target gets a new panel");
  assert(
    !otherPanel.textContent.includes("阿岚") && !otherPanel.textContent.includes("摄影"),
    "one person's note must not be shown on another person's profile"
  );
  assert(
    otherPanel.textContent.includes("还没有为此账号写下备注或标签"),
    "a profile without a note shows the empty state"
  );

  // Add a note for the second person straight from the profile.
  await findButton(otherPanel, "添加备注与标签").click();
  textarea(otherPanel).value = "路由切换后写给第二个人的备注";
  await findButton(otherPanel, "保存").click();
  let stored = JSON.parse(browser.storage.get(notesKey(OWNER))).notes;
  assert(
    stored[OTHER].note === "路由切换后写给第二个人的备注" && stored[LAN].note === HOSTILE,
    "a save from the profile is stored under the profile's own UID only"
  );
  assert(statusText(otherPanel).includes("已保存"), "success is announced");

  // An editor left open for one person cannot save once the tab has moved on.
  await findButton(otherPanel, "编辑").click();
  textarea(otherPanel).value = "切走之后才点保存";
  const staleSave = findButton(otherPanel, "保存");
  tab.visit(`/u/${LAN}`);
  assert(tab.panel() !== otherPanel, "the old panel is replaced on a route change");
  assert(otherPanel.parentNode === null, "the old panel is removed from the page");
  const rawBeforeStale = browser.storage.get(notesKey(OWNER));
  await staleSave.click();
  assert(
    browser.storage.get(notesKey(OWNER)) === rawBeforeStale,
    "a stale editor must not save onto either profile"
  );
  assert(
    statusText(otherPanel).includes("未保存") && textarea(otherPanel).value === "切走之后才点保存",
    "the refused save keeps the typed text and says why"
  );

  // Failure keeps the input: no reliable lock.
  const panel = tab.panel();
  await findButton(panel, "编辑").click();
  textarea(panel).value = "锁不可用时输入的内容";
  browser.locksAvailable = false;
  await findButton(panel, "保存").click();
  browser.locksAvailable = true;
  assert(
    textarea(panel) && textarea(panel).value === "锁不可用时输入的内容",
    "a failed save must leave the editor open with the input intact"
  );
  assert(statusText(panel).includes("未保存"), "the failure is stated");
  assert(
    JSON.parse(browser.storage.get(notesKey(OWNER))).notes[LAN].note === HOSTILE,
    "a failed save changes nothing"
  );

  // Conflict keeps the input and offers an explicit choice.
  const otherTab = openTab(browser, NAMES, { ownerUid: OWNER });
  const current = otherTab.product.loadFriendNotesState(OWNER).state.notes[LAN];
  const elsewhere = await otherTab.product.saveFriendNote(
    OWNER,
    LAN,
    { note: "另一个标签页先保存的版本", tags: [] },
    otherTab.product.friendNoteRecordToken(current),
    T
  );
  assert(elsewhere.ok, "the other tab saves first");
  await findButton(panel, "保存").click();
  assert(
    JSON.parse(browser.storage.get(notesKey(OWNER))).notes[LAN].note === "另一个标签页先保存的版本",
    "the stale editor must not silently overwrite the other tab"
  );
  assert(
    textarea(panel).value === "锁不可用时输入的内容" &&
      panel.textContent.includes("另一个标签页先保存的版本") &&
      panel.textContent.includes("已被其他标签页修改"),
    "the conflict shows the stored version and keeps the user's input"
  );
  await findButton(panel, "用我的内容覆盖").click();
  assert(
    JSON.parse(browser.storage.get(notesKey(OWNER))).notes[LAN].note === "锁不可用时输入的内容",
    "an explicit overwrite after a conflict saves the user's version"
  );

  // Delete asks first, and cancelling keeps the note.
  await findButton(panel, "删除档案").click();
  await findButton(panel, "取消").click();
  assert(LAN in JSON.parse(browser.storage.get(notesKey(OWNER))).notes, "cancel keeps the note");
  await findButton(panel, "删除档案").click();
  await findButton(panel, "确认删除").click();
  stored = JSON.parse(browser.storage.get(notesKey(OWNER))).notes;
  assert(!(LAN in stored) && OTHER in stored, "a confirmed delete removes that profile only");

  // Leaving profile routes, the own profile, and turning the option off all
  // clean up the node and its observer.
  assert(tab.connectedObservers() === 1, "one observer while a panel is shown");
  for (const pathname of ["/", `/u/${OWNER}`, "/n/someone", `/u/${LAN}/extra`]) {
    tab.visit(`/u/${OTHER}`);
    assert(tab.panels().length === 1, "panel present before leaving");
    assert(tab.visit(pathname) === false, `no panel on ${pathname}`);
    assert(tab.panels().length === 0, `panel removed on ${pathname}`);
    assert(tab.connectedObservers() === 0, `observer released on ${pathname}`);
  }
  // Known profile tab subpaths stay supported.
  for (const subpath of ["weibo", "album/", "article", "video", "super"]) {
    assert(
      tab.visit(`/u/${OTHER}/${subpath}`) === true && tab.panels().length === 1,
      `known profile subpath /u/${OTHER}/${subpath} resolves the target UID`
    );
  }
  // Custom-domain routes resolve ONLY when header links before the tab strip
  // unambiguously prove one UID, and fail closed on conflicting UIDs.
  const customAnchor = tab.document.createElement("a");
  customAnchor.setAttribute("href", `/u/${OTHER}?tabtype=follow`);
  customAnchor.textContent = "关注";
  tab.skeleton.header.append(customAnchor);
  assert(
    tab.visit("/n/other-domain") === true &&
      tab.visit("/custom-slug/weibo") === true &&
      tab.panels().length === 1,
    "custom-domain routes resolve when header links unambiguously identify one UID"
  );
  const conflictAnchor = tab.document.createElement("a");
  conflictAnchor.setAttribute("href", `/u/${LAN}`);
  conflictAnchor.textContent = "提及";
  tab.skeleton.header.append(conflictAnchor);
  assert(
    tab.visit("/n/other-domain") === false && tab.panels().length === 0,
    "conflicting UID links in the profile header fail closed"
  );
  tab.skeleton.header.removeChild(customAnchor);
  tab.skeleton.header.removeChild(conflictAnchor);
  tab.visit(`/u/${OTHER}`);
  tab.product.setPagePreferences({ showProfileExtras: false, showProfileFriendNotes: false });
  tab.product.ensureProfileFriendNotes();
  assert(
    tab.panels().length === 0 && tab.connectedObservers() === 0,
    "turning the option off removes the panel and its observer"
  );
  tab.product.setPagePreferences({ showProfileExtras: false, showProfileFriendNotes: true });

  // Unknown owner: say so and offer no way to save.
  tab.ownerUid = null;
  assert(tab.visit(`/u/${OTHER}`) === true, "the disabled state is shown");
  const lockedOut = tab.panel();
  assert(
    lockedOut.textContent.includes("无法可靠识别当前登录账号") &&
      findAll(lockedOut, (node) => node.tagName === "BUTTON").length === 0 &&
      !lockedOut.textContent.includes("路由切换后写给第二个人的备注"),
    "without a reliable owner no note is shown and nothing can be saved"
  );
  tab.ownerUid = OWNER;

  // Unreadable notes: saving disabled, data untouched.
  browser.storage.set(notesKey(OWNER), "{damaged");
  tab.visit("/");
  tab.visit(`/u/${OTHER}`);
  assert(
    tab.panel().textContent.includes("无法读取") &&
      findAll(tab.panel(), (node) => node.tagName === "BUTTON").length === 0,
    "unreadable notes disable the panel instead of offering to overwrite"
  );
  assert(browser.storage.get(notesKey(OWNER)) === "{damaged", "damaged data is not reset");

  // Showing and editing profiles sent no request and wrote only friend notes:
  // no visit log, no usage statistics, no relationship state.
  assert(browser.fetchCalls === 0, "the profile panel must not send requests");
  assert(
    browser.writes.every((key) => key === notesKey(OWNER)),
    `only the friend-notes key may be written: ${[...new Set(browser.writes)].join(",")}`
  );
  assert(
    ![...browser.storage.keys()].some(
      (key) => key.includes("profileVisits") || key.includes("usage") || key === radarKey(OWNER)
    ),
    "the panel must not start visit tracking, usage statistics or relationship state"
  );
}

async function observedFactsAreNotDuplicated() {
  const browser = createSharedBrowser();
  browser.storage.set(
    radarKey(OWNER),
    JSON.stringify({
      schemaVersion: 1,
      ownerUid: OWNER,
      latestSnapshot: null,
      events: [
        {
          id: "e1",
          type: "SCREEN_NAME_CHANGED",
          detectedAt: T,
          subjectUid: LAN,
          displayName: "阿岚Lan",
          read: true,
          previous: { screenName: "海边的岚" },
          current: { screenName: "阿岚Lan" },
        },
      ],
    })
  );
  const alone = openProfileTab(browser);
  alone.visit(`/u/${LAN}`);
  assert(
    alone.panel().textContent.includes("海边的岚") &&
      alone.panel().textContent.includes("非实时") &&
      alone.panel().textContent.includes("记录于"),
    "without Profile Extras the panel shows dated, locally recorded nicknames"
  );
  const withExtras = openProfileTab(browser, { showProfileExtras: true });
  withExtras.visit(`/u/${LAN}`);
  assert(
    !withExtras.panel().textContent.includes("海边的岚"),
    "with Profile Extras on, the same history is not rendered a second time"
  );
  assert(browser.writes.length === 0, "rendering observed facts writes nothing");
}

async function sidebarPreferencesSurviveConcurrentEdits() {
  const browser = createSharedBrowser();
  const key = "weiboToolkit.page.hiddenSidebarTitles.v1";
  const panel = createFakeDocument();
  const delayed = new Map();
  const products = [createFakeDocument(), panel].map((dom) => {
    const { product } = openTab(browser, [...NAMES, "setSidebarTitleHidden", "showPageSettings"], {
      context: {
        document: dom.document, MutationObserver: dom.MutationObserver,
        setTimeout(fn, ms) { delayed.set(fn, { dom, ms }); return fn; },
        clearTimeout(fn) { delayed.delete(fn); },
      },
    });
    product.setPagePreferences(product.loadPageCleanupPreferences());
    return product;
  });
  const [first, second] = products;
  const results = await Promise.all([
    first.setSidebarTitleHidden("本地热议", true),
    second.setSidebarTitleHidden("创作者中心", true),
  ]);
  assert(results.every(Boolean) && JSON.parse(browser.storage.get(key)).length === 2,
    "two tabs hiding different cards retain both rules");
  await first.setSidebarTitleHidden("本地热议", false);
  assert(JSON.parse(browser.storage.get(key)).join() === "创作者中心", "stale tab removes only its selected title");
  assert(!panel.document.observers.some((o) => o.targets.get(panel.document.body)?.subtree),
    "an absent sidebar does not observe the entire document subtree");
  const sidebar = panel.document.createElement("aside");
  sidebar.id = "__sidebar";
  panel.document.body.append(sidebar);
  for (const [fn, { dom }] of [...delayed]) {
    if (dom === panel && delayed.delete(fn)) fn();
  }
  assert(panel.document.observers.some((o) => o.targets.get(sidebar)?.subtree),
    "a sidebar inserted after the route change gets its own observer");
  const mounted = panel.document.observers.find((o) => o.targets.has(sidebar));
  panel.document.body.removeChild(sidebar);
  mounted.callback([{ target: panel.document.body }]);
  for (let i = 0; i < 21; i++) {
    for (const [fn, { dom, ms }] of [...delayed]) {
      if (dom === panel && ms === 250 && delayed.delete(fn)) fn();
    }
  }
  const waiting = panel.document.observers.find((o) => o.targets.has(panel.document.body));
  assert(waiting && !waiting.targets.get(panel.document.body).subtree &&
    ![...delayed.values()].some(({ dom, ms }) => dom === panel && ms === 250),
    "a slow sidebar can still appear after bounded discovery without polling or a full-page observer");
  panel.document.body.append(sidebar);
  waiting.callback([{ target: panel.document.body }]);
  assert(panel.document.observers.some((o) => o.targets.get(sidebar)?.subtree),
    "a late replacement gets its own observer");
  second.showPageSettings("cleanup", true, "创作者中心");
  browser.writeBehavior = (writtenKey) => writtenKey === key ? "drop" : undefined;
  await findButton(panel.document.body, "撤销").click();
  assert(panel.document.body.textContent.includes("未能恢复「创作者中心」") &&
    JSON.parse(browser.storage.get(key)).length === 1, "failed undo keeps the rule and offers a retry");
  browser.writeBehavior = null;
  await findButton(panel.document.body, "撤销").click();
  assert(JSON.parse(browser.storage.get(key)).length === 0 && panel.document.body.textContent.includes("已恢复「创作者中心」"),
    "retrying undo removes the rule after storage recovers");

  const control = (label) => findAll(panel.document.body, (node) => node.getAttribute("aria-label") === label)[0];
  const whole = control("隐藏整个右侧栏");
  const people = control("隐藏「你可能感兴趣的人」");
  const [feedback, hint] = people.getAttribute("aria-describedby").split(" ")
    .map((id) => panel.document.getElementById(id));
  whole.checked = true;
  await whole.dispatch("change");
  assert(hint.textContent.includes("恢复右侧栏后会显示"), "the child switch explains its effective state when the rail is hidden");
  browser.writeBehavior = (writtenKey) => writtenKey.includes("hideSuggestedPeople") ? "drop" : undefined;
  people.checked = true;
  await people.dispatch("change");
  assert(!people.checked && people.parentNode.nextSibling === feedback && feedback.textContent.includes("未能保存") &&
    feedback.classList.contains("wfr-error"), "a failed save rolls back the switch and explains the error beside it");
  browser.writeBehavior = null;
  people.checked = true;
  await people.dispatch("change");
  assert(hint.textContent.includes("仍会隐藏") && !feedback.textContent, "retry replaces the error with the current deferred state");
  whole.checked = false;
  await whole.dispatch("change");
  assert(!hint.textContent.includes("恢复右侧栏后"), "showing the whole rail clears the stale deferred hint");
}

async function manager() {
  const browser = createSharedBrowser();
  const dom = createFakeDocument();
  const tab = openTab(browser, NAMES, {
    ownerUid: OWNER,
    context: { document: dom.document, MutationObserver: dom.MutationObserver },
  });
  const cards = () => findAll(dom.document.body, (node) => node.tagName === "ARTICLE");

  const mixedOffsets = notesState([[LAN, "较早"], [OTHER, "较晚"]]);
  mixedOffsets.notes[LAN].updatedAt = "2026-09-02T08:00:00+08:00";
  mixedOffsets.notes[OTHER].updatedAt = "2026-09-02T01:00:00Z";
  assert(tab.product.deriveFriendNoteEntries(mixedOffsets, null, null)[0].uid === OTHER,
    "note order compares instants across different UTC offsets");

  // First use: guidance, not an empty list, plus direct UID lookup.
  tab.product.showFriendNotesManager();
  assert(
    dom.document.body.textContent.includes("还没有友人档案") && cards().length === 0,
    "the empty state explains how to add the first profile"
  );
  const lookup = findButton(dom.document.body, "按 UID 新建/查看档案");
  await lookup.click();
  const emptyUidInput = findAll(dom.document.body, (node) => node.tagName === "INPUT")[0];
  assert(dom.document.activeElement === emptyUidInput, "the UID disclosure focuses its field");
  emptyUidInput.value = LAN;
  await emptyUidInput.dispatch("keydown", { key: "Enter", keyCode: 229 });
  assert(dom.document.body.contains(emptyUidInput), "confirming an IME candidate does not submit a UID");
  emptyUidInput.value = "00123";
  await findButton(dom.document.body, "打开档案").click();
  assert(
    dom.document.body.textContent.includes("请输入有效的纯数字 UID"),
    "invalid UID is rejected before opening detail view"
  );
  assert(dom.document.activeElement === emptyUidInput && emptyUidInput.getAttribute("aria-invalid") === "true",
    "invalid UID feedback returns focus to the invalid field");
  emptyUidInput.value = OWNER;
  await findButton(dom.document.body, "打开档案").click();
  assert(dom.document.activeElement === emptyUidInput && statusText(dom.document.body).includes("当前登录账号自己") &&
    !textarea(dom.document.body), "the owner's UID is rejected before an unsavable form can open");
  await findButton(dom.document.body, "取消").click();
  assert(dom.document.activeElement === lookup, "cancelling UID lookup returns focus to its trigger");
  await lookup.click();
  findAll(dom.document.body, (node) => node.tagName === "INPUT")[0].value = LAN;
  await findButton(dom.document.body, "打开档案").click();
  assert(
    dom.document.body.textContent.includes(`${LAN} · 友人档案`),
    "valid UID opens Friend Note detail directly from empty manager"
  );
  tab.product.showFriendNotesManager();

  // On someone's profile the manager offers a note for that UID directly,
  // with no relationship baseline and with the profile-page option off.
  tab.location.pathname = `/u/${LAN}`;
  tab.product.showFriendNotesManager();
  assert(
    findButton(dom.document.body, `为当前主页写档案（UID ${LAN}）`),
    "the manager offers a note for the profile currently open"
  );
  tab.location.pathname = "/";

  const entries = [];
  for (let index = 0; index < 45; index += 1) {
    entries.push([String(5000 + index), `第 ${index} 位的备注`, index % 2 === 0 ? ["偶数"] : []]);
  }
  browser.storage.set(notesKey(OWNER), JSON.stringify(notesState(entries)));
  browser.writes.length = 0;
  tab.product.showFriendNotesManager();
  assert(cards().length === 20, `the list renders one page at a time, got ${cards().length}`);
  await findAll(dom.document.body, (node) => node.tagName === "BUTTON" && node.textContent.startsWith("加载更多"))[0].click();
  assert(cards().length === 40, "load more appends the next page");
  await findAll(dom.document.body, (node) => node.tagName === "BUTTON" && node.textContent.startsWith("加载更多"))[0].click();
  assert(cards().length === 45, "the last page completes the list");
  assert(cards()[40].contains(dom.document.activeElement), "loading the last page focuses the first newly shown profile");

  const search = findAll(dom.document.body, (node) => node.tagName === "INPUT")[0];
  search.value = "第 7 位";
  await search.dispatch("input");
  assert(cards().length === 1 && cards()[0].textContent.includes("5007"), "search narrows the list");
  search.value = "";
  await search.dispatch("input");
  const select = findAll(dom.document.body, (node) => node.tagName === "SELECT")[0];
  select.value = "偶数";
  await select.dispatch("change");
  assert(
    dom.document.body.textContent.includes("匹配 23 条") && cards().length === 20,
    "the tag filter applies to the whole collection, still one page at a time"
  );
  const profileLink = findAll(cards()[0], (node) => node.tagName === "A")[0];
  assert(
    /^https:\/\/weibo\.com\/u\/5\d{3}$/.test(profileLink.href) && profileLink.rel.includes("noopener"),
    "each profile links to its Weibo page by UID"
  );
  assert(
    browser.writes.length === 0 && browser.fetchCalls === 0,
    "browsing and searching the manager neither writes nor sends requests"
  );
}

// Keys pressed while an input method is composing belong to the IME.
async function imeComposition() {
  const browser = createSharedBrowser();
  const dom = createFakeDocument();
  const tab = openTab(browser, NAMES, {
    ownerUid: OWNER,
    context: { document: dom.document, MutationObserver: dom.MutationObserver },
  });
  const editor = tab.product.buildFriendNoteEditor({
    ownerUid: OWNER,
    subjectUid: LAN,
    record: null,
    compact: true,
  });
  dom.document.body.append(editor.root);
  await findButton(editor.root, "添加备注与标签").click();
  const tagInput = findAll(editor.root, (node) => node.tagName === "INPUT")[0];
  const note = textarea(editor.root);
  const tags = () =>
    findAll(editor.root, (node) => node.tagName === "LI").map(
      (node) => node.childNodes[0].textContent
    );
  let prevented = 0;
  const key = async (target, event) => {
    await target.dispatch("keydown", {
      preventDefault() {
        prevented += 1;
      },
      ...event,
    });
    await new Promise((resolve) => setImmediate(resolve));
  };

  // Chrome/Edge/Firefox report isComposing; Safari's committing Enter arrives
  // after compositionend with only keyCode 229 left to identify it.
  const composingEnters = [
    { key: "Enter", isComposing: true, keyCode: 229 },
    { key: "Enter", isComposing: true, keyCode: 13 },
    { key: "Enter", isComposing: false, keyCode: 229 },
    { key: "Process", isComposing: true, keyCode: 229 },
  ];
  note.value = "组词期间不应保存的备注";
  for (const event of composingEnters) {
    tagInput.value = "sheying";
    await key(tagInput, event);
    assert(
      tags().length === 0 && tagInput.value === "sheying" && prevented === 0,
      `a composing key must not add a tag or clear the input: ${JSON.stringify(event)}`
    );
    await key(note, { ...event, ctrlKey: true });
    await key(note, { ...event, metaKey: true });
    assert(
      prevented === 0 &&
        browser.writes.length === 0 &&
        browser.lockNames.length === 0 &&
        textarea(editor.root) === note,
      `a composing key must not start a save: ${JSON.stringify(event)}`
    );
  }

  // Once composition is over, Enter and the save shortcut work as before.
  tagInput.value = "摄影";
  await key(tagInput, { key: "Enter", isComposing: false, keyCode: 13 });
  assert(
    JSON.stringify(tags()) === JSON.stringify(["摄影"]) &&
      tagInput.value === "" &&
      prevented === 1,
    "a plain Enter after composition adds the tag"
  );
  await key(note, { key: "Enter", isComposing: false, keyCode: 13 });
  assert(browser.writes.length === 0, "a bare Enter in the note is just a newline");
  await key(note, { key: "Enter", isComposing: false, keyCode: 13, ctrlKey: true });
  const stored = JSON.parse(browser.storage.get(notesKey(OWNER))).notes[LAN];
  assert(
    stored.note === "组词期间不应保存的备注" &&
      JSON.stringify(stored.tags) === JSON.stringify(["摄影"]),
    "Ctrl+Enter outside composition saves the note and its tags"
  );
}

// A save made in one view of this tab reaches the other view of the same
// profile, and only that one.
async function sameTabSync() {
  const browser = createSharedBrowser();
  browser.storage.set(
    notesKey(OWNER),
    JSON.stringify(notesState([[LAN, "旧备注", ["旧标签"]], [OTHER, "第二个人的备注"]]))
  );
  const tab = openProfileTab(browser);
  const overlay = () =>
    findAll(tab.document.body, (node) => String(node.className).includes("wfr-overlay"))[0];
  const storedNote = (uid) => {
    const notes = JSON.parse(browser.storage.get(notesKey(OWNER))).notes;
    return uid in notes ? notes[uid].note : null;
  };
  const editInDetail = async (uid, text) => {
    tab.product.showFriendNoteDetail(OWNER, uid, null);
    await findButton(overlay(), "编辑").click();
    textarea(overlay()).value = text;
  };

  // Toolkit save -> the open profile panel shows the new note.
  tab.visit(`/u/${LAN}`);
  const panel = tab.panel();
  assert(panel.textContent.includes("旧备注"), "the panel starts with the stored note");
  await editInDetail(LAN, "工具箱里保存的新备注");
  await findButton(overlay(), "保存").click();
  assert(storedNote(LAN) === "工具箱里保存的新备注", "the Toolkit save is stored");
  assert(
    tab.panel() === panel &&
      panel.textContent.includes("工具箱里保存的新备注") &&
      !panel.textContent.includes("旧备注"),
    "the same panel node now shows the saved note instead of the old one"
  );

  // A failed save must not leak unsaved text into the panel.
  await findButton(overlay(), "编辑").click();
  textarea(overlay()).value = "没有保存成功的内容";
  browser.locksAvailable = false;
  await findButton(overlay(), "保存").click();
  browser.locksAvailable = true;
  assert(
    storedNote(LAN) === "工具箱里保存的新备注" &&
      panel.textContent.includes("工具箱里保存的新备注") &&
      !panel.textContent.includes("没有保存成功的内容"),
    "a failed save changes neither storage nor the other view"
  );

  // An open edit in the panel keeps its input and its original token.
  await findButton(panel, "编辑").click();
  textarea(panel).value = "面板里尚未保存的输入";
  await editInDetail(LAN, "工具箱再次保存的版本");
  await findButton(overlay(), "保存").click();
  assert(
    textarea(panel) && textarea(panel).value === "面板里尚未保存的输入",
    "unsaved input in the other editor must survive a save elsewhere"
  );
  assert(
    statusText(panel).includes("你的输入仍保留"),
    "the open editor is told that a newer version was saved"
  );
  await findButton(panel, "保存").click();
  assert(
    storedNote(LAN) === "工具箱再次保存的版本" &&
      panel.textContent.includes("已被其他标签页修改") &&
      textarea(panel).value === "面板里尚未保存的输入",
    "the open editor still saves against its original version and gets a conflict"
  );
  await findButton(panel, "取消").click();
  assert(
    panel.textContent.includes("工具箱再次保存的版本") &&
      !panel.textContent.includes("面板里尚未保存的输入"),
    "cancelling returns to the stored version, not the one the edit started from"
  );

  // Another profile's panel is never touched, including when the route changes
  // while the save is in flight.
  tab.visit(`/u/${OTHER}`);
  const otherPanel = tab.panel();
  await editInDetail(LAN, "切到别人主页后保存的备注");
  await findButton(overlay(), "保存").click();
  assert(
    storedNote(LAN) === "切到别人主页后保存的备注" &&
      otherPanel.textContent.includes("第二个人的备注") &&
      !otherPanel.textContent.includes("切到别人主页后保存的备注"),
    "a save for one UID must not appear on another UID's panel"
  );
  tab.visit(`/u/${LAN}`);
  await editInDetail(LAN, "保存途中路由已切走");
  browser.beforeGrant = async () => {
    browser.beforeGrant = null;
    tab.visit(`/u/${OTHER}`);
  };
  await findButton(overlay(), "保存").click();
  assert(storedNote(LAN) === "保存途中路由已切走", "the in-flight save completes");
  assert(
    tab.panel().textContent.includes("第二个人的备注") &&
      !tab.panel().textContent.includes("保存途中路由已切走"),
    "a save finishing after a route change must not update the new profile's panel"
  );

  // Toolkit delete -> the profile panel shows the empty state.
  tab.visit(`/u/${LAN}`);
  const lanPanel = tab.panel();
  assert(lanPanel.textContent.includes("保存途中路由已切走"), "panel shows the note");
  tab.product.showFriendNoteDetail(OWNER, LAN, null);
  await findButton(overlay(), "删除档案").click();
  await findButton(overlay(), "确认删除").click();
  assert(storedNote(LAN) === null, "the Toolkit delete is stored");
  assert(
    lanPanel.textContent.includes("还没有为此账号写下备注或标签") &&
      !lanPanel.textContent.includes("保存途中路由已切走") &&
      findAll(lanPanel, (node) => node.tagName === "BUTTON" && node.textContent === "删除档案").length === 0,
    "after a delete elsewhere the panel shows the empty state"
  );
  assert(storedNote(OTHER) === "第二个人的备注", "other profiles are untouched");
  assert(browser.fetchCalls === 0, "syncing views sends no request");
}

// While a panel is locked (a restore is being written), nothing may remove or
// replace it: not a close, and not another entry point opening its own panel.
// Otherwise the late outcome would land on, and destroy, whatever was opened.
async function lockedPanelIsNotReplaced() {
  const browser = createSharedBrowser();
  browser.storage.set(notesKey(OWNER), JSON.stringify(notesState([[LAN, "旧备注"]])));
  const tab = openProfileTab(browser);
  const overlays = () =>
    findAll(tab.document.body, (node) => String(node.className).includes("wfr-overlay"));
  tab.product.showFriendNoteDetail(OWNER, LAN, null);
  const held = overlays()[0];
  tab.product.setPanelExitLocked(true);
  tab.product.closePanel();
  tab.product.showFriendNotesManager();
  assert(
    overlays().length === 1 && overlays()[0] === held && held.textContent.includes("旧备注"),
    "a locked panel survives a close and another panel being opened"
  );
  tab.product.setPanelExitLocked(false);
  tab.product.showFriendNotesManager();
  assert(overlays().length === 1 && overlays()[0] !== held, "unlocking restores normal replacement");
}

async function unsavedNoteGuardAndCallerReturn() {
  const browser = createSharedBrowser();
  browser.storage.set(notesKey(OWNER), JSON.stringify(notesState([[LAN, "旧备注"]])));
  browser.storage.set(
    radarKey(OWNER),
    JSON.stringify({
      schemaVersion: 1,
      ownerUid: OWNER,
      latestSnapshot: {
        capturedAt: T,
        reportedTotal: 1,
        visibleCount: 1,
        unresolvedRelationCount: 0,
        records: [
          { uid: LAN, screenName: "阿岚Lan", following: true, followsMe: false, remark: "摄影搭子" },
        ],
      },
      events: [
        {
          id: "e1",
          type: "FOLLOW_ME_LOST",
          detectedAt: T,
          subjectUid: LAN,
          displayName: "阿岚Lan",
          read: false,
          previous: { followsMe: true },
          current: { followsMe: false },
        },
      ],
    })
  );
  const dom = createFakeDocument();
  let confirmAnswers = [false, true];
  let confirmCalls = 0;
  const tab = openTab(browser, NAMES, {
    ownerUid: OWNER,
    context: {
      document: dom.document,
      MutationObserver: dom.MutationObserver,
      confirm() {
        confirmCalls += 1;
        return confirmAnswers.shift();
      },
    },
  });
  const overlay = () =>
    findAll(dom.document.body, (node) => String(node.className).includes("wfr-overlay"))[0];

  // Open note detail from Relationship Overview with filter ONE_WAY and a search query.
  tab.product.showRelationshipOverview({ filter: "ONE_WAY", query: "摄影" });
  assert(overlay().textContent.includes("阿岚Lan · 单向关注"), "overview lists matching following account");
  await findButton(overlay(), "友人档案").click();
  assert(overlay().textContent.includes("阿岚Lan · 友人档案"), "entered note detail from overview");

  // Unsaved edit blocks navigation to Home/Timeline when confirm returns false,
  // and prompts only once when confirm returns true.
  await findButton(overlay(), "编辑").click();
  textarea(overlay()).value = "未保存的草稿";
  tab.product.showToolkitHome();
  assert(
    confirmCalls === 1 &&
      overlay().textContent.includes("阿岚Lan · 友人档案") &&
      textarea(overlay()).value === "未保存的草稿",
    "declining confirm keeps the unsaved note detail open when another panel is requested"
  );
  await findButton(overlay(), "← 返回").click();
  assert(
    confirmCalls === 2 &&
      overlay().textContent.includes("关系概览") &&
      overlay().textContent.includes("阿岚Lan · 单向关注"),
    "confirming once returns to the caller (Relationship Overview) with filter and query intact"
  );
}

async function listsRestorePositionAfterChildViews() {
  const browser = createSharedBrowser();
  const dom = createFakeDocument();
  // Detached elements have no layout box: their native scrollTop reads as 0.
  const createElement = dom.document.createElement.bind(dom.document);
  dom.document.createElement = (tag) => {
    const node = createElement(tag);
    let position = 0;
    Object.defineProperty(node, "scrollTop", {
      get: () => dom.document.body.contains(node) ? position : 0,
      set: (value) => { position = value; },
    });
    return node;
  };
  const records = Array.from({ length: 45 }, (_, index) => ({
    uid: String(5000 + index), screenName: `账号${index}`, following: true,
    followsMe: false, remark: "摄影",
  }));
  const state = {
    schemaVersion: 1, ownerUid: OWNER,
    latestSnapshot: { capturedAt: T, reportedTotal: 45, visibleCount: 45, unresolvedRelationCount: 0, records },
    events: records.flatMap((record, index) => [0, 1].map((sequence) => ({
      id: `e${index}-${sequence}`, type: "FOLLOW_ME_LOST", detectedAt: T,
      subjectUid: record.uid, displayName: record.screenName, read: true,
      previous: { followsMe: true }, current: { followsMe: false },
    }))),
  };
  browser.storage.set(radarKey(OWNER), JSON.stringify(state));
  const tab = openTab(browser, [
    ...NAMES,
    "observeFollowerEventComparisons: (observe) => { const compare = compareFollowerEventsNewestFirst; compareFollowerEventsNewestFirst = (left, right) => { observe(); return compare(left, right); }; }",
    "observeFollowerFilters: (observe) => { const match = matchesFollowerEventQuery; matchesFollowerEventQuery = (...args) => { observe(); return match(...args); }; }",
  ], {
    ownerUid: OWNER,
    context: { document: dom.document, MutationObserver: dom.MutationObserver },
  });
  for (const [view, actions] of [
    ["events", ["详情", "关系时间线（2 条事件）", "写档案"]],
    ["overview", ["关系时间线（2 条事件）", "写档案"]],
  ]) {
    for (const action of actions) {
      if (view === "events") tab.product.renderEvents(OWNER, state, null, "账号");
      else tab.product.showRelationshipOverview({ filter: "ONE_WAY", query: "摄影" });
      const more = findAll(dom.document.body, (node) => node.tagName === "BUTTON" && node.textContent.startsWith("加载更多"))[0];
      await more.click();
      const body = dom.document.querySelector(".wfr-body");
      body.scrollTop = 700;
      const first = findAll(body, (node) => node.tagName === "ARTICLE")[0];
      await findButton(first, action).click();
      assert(body.scrollTop === 0, "the old list is detached before the return action runs");
      await findButton(dom.document.body, "← 返回").click();
      const restored = dom.document.querySelector(".wfr-body");
      assert(restored.scrollTop === 700, `${view} restores its position after ${action}`);
      assert(findAll(restored, (node) => node.tagName === "ARTICLE").length === 40,
        "the expanded page count survives the round trip");
      assert(findAll(restored, (node) => node.tagName === "INPUT")[0].value === (view === "events" ? "账号" : "摄影"),
        "the search query survives the round trip");
      if (view === "overview") assert(findAll(restored, (node) => node.tagName === "SELECT")[0].value === "ONE_WAY",
        "the overview relationship filter survives the round trip");
    }
  }

  // Enter and leave nested pages after the login changes. Neither the old
  // event data nor a saved query may be carried over to the new owner.
  const timeline = "关系时间线（2 条事件）";
  for (const action of ["详情", timeline]) {
    tab.product.renderEvents(OWNER, state, null);
    await findButton(dom.document.querySelector("article"), action).click();
    await findButton(dom.document.body, "写档案").click();
    browser.storage.set(radarKey(OWNER), JSON.stringify({ ...state, events: [] }));
    await findButton(dom.document.body, "← 返回").click();
    assert(dom.document.body.textContent.includes("暂无事件") && !dom.document.querySelector("article"),
      action + ": returning after a restore never resurrects events missing from the replacement");
    browser.storage.set(radarKey(OWNER), JSON.stringify(state));
  }
  for (const [first, second, afterSwitch] of [
    ["详情", "写档案", "← 返回"],
    [timeline, "写档案", "← 返回"],
    ["详情", timeline, "← 返回"],
    ["详情", null, timeline],
    ["写档案", null, timeline],
  ]) {
    tab.product.renderEvents(OWNER, state, null, "账号");
    await findButton(dom.document.querySelector("article"), first).click();
    if (second) await findButton(dom.document.body, second).click();
    tab.ownerUid = OTHER;
    await findButton(dom.document.body, afterSwitch).click();
    assert(dom.document.querySelector(".wfr-home") && !dom.document.body.textContent.includes("账号0"),
      [first, second, afterSwitch].filter(Boolean).join(" -> ") + " must not reopen another owner's data");
    tab.ownerUid = OWNER;
  }

  const followerState = {
    schemaVersion: 1, ownerUid: OWNER, latestSnapshot: null,
    events: records.map((record) => ({
      id: `fe-${record.uid}`, type: "VISIBLE_FOLLOWER_ADDED", observedAt: T,
      uid: record.uid, displayName: record.screenName,
    })),
  };
  browser.storage.set(followerKey(OWNER), JSON.stringify(followerState));
  let comparisons = 0;
  let filterCalls = 0;
  tab.product.observeFollowerEventComparisons(() => { comparisons += 1; });
  tab.product.observeFollowerFilters(() => { filterCalls += 1; });
  tab.product.renderFollowerEvents(OWNER, followerState);
  const initialComparisons = comparisons;
  const search = dom.document.querySelector(".wfr-search");
  search.value = "账号";
  await search.dispatch("input");
  const type = dom.document.querySelector("select");
  type.value = "VISIBLE_FOLLOWER_ADDED";
  await type.dispatch("change");
  const beforePaging = filterCalls;
  await findButton(dom.document.body, "加载更多（还有 25 条）").click();
  assert(beforePaging > 0 && filterCalls === beforePaging, "paging reuses the filtered follower events");
  assert(initialComparisons > 0 && comparisons === initialComparisons,
    "searching, filtering and paging reuse the initial follower event order");

  const body = dom.document.querySelector(".wfr-body");
  body.scrollTop = 700;
  const source = body.querySelectorAll("article")[25];
  const sourceLink = source.querySelector("a").href;
  await findButton(source, "写档案").click();
  await findButton(dom.document.body, "← 返回").click();
  const restored = dom.document.querySelector(".wfr-body");
  const restoredCards = restored.querySelectorAll("article");
  const restoredSource = restoredCards.find((card) => card.querySelector("a").href === sourceLink);
  assert(
    restoredCards.length === 40 && restored.scrollTop === 700 &&
      restored.querySelector(".wfr-search").value === "账号" &&
      restored.querySelector("select").value === "VISIBLE_FOLLOWER_ADDED" &&
      dom.document.activeElement === findButton(restoredSource, "写档案"),
    "returning from a follower note restores the list and focuses the originating card action"
  );

  await findButton(restoredSource, "写档案").click();
  browser.storage.set(followerKey(OWNER), JSON.stringify({ ...followerState, events: [] }));
  await findButton(dom.document.body, "← 返回").click();
  assert(dom.document.activeElement === dom.document.querySelector(".wfr-empty"),
    "if another tab clears the list while a note is open, Back focuses the empty state");
  assert(browser.fetchCalls === 0, "restoring a local list sends no requests");
}

async function listViewsShowNotesFilterReadAndExport() {
  const browser = createSharedBrowser();
  const dom = createFakeDocument();
  const downloads = [];
  class MockBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options && options.type;
    }
  }
  let blobId = 0;
  const blobContents = new Map();
  const mockUrl = {
    createObjectURL(blob) {
      blobId += 1;
      const url = `blob:mock/${blobId}`;
      blobContents.set(url, { content: blob.parts.join(""), type: blob.type });
      return url;
    },
    revokeObjectURL() {},
  };
  const createElement = dom.document.createElement.bind(dom.document);
  dom.document.createElement = (tag) => {
    const node = createElement(tag);
    if (tag === "a") {
      node.click = () => {
        downloads.push({
          download: node.download,
          ...(blobContents.get(node.href) || {}),
        });
      };
    }
    return node;
  };
  browser.storage.set(
    notesKey(OWNER),
    JSON.stringify(
      notesState([
        [LAN, "合作摄影师，经常接商单", ["摄影", "熟人"]],
        [OTHER, "=危险备注", ["待观察"]],
      ])
    )
  );
  const radarState = {
    schemaVersion: 1,
    ownerUid: OWNER,
    latestSnapshot: {
      capturedAt: T,
      reportedTotal: 2,
      visibleCount: 2,
      unresolvedRelationCount: 0,
      records: [
        { uid: LAN, screenName: "阿岚Lan", following: true, followsMe: false, remark: "" },
        { uid: OTHER, screenName: "路人乙", following: true, followsMe: true, remark: "" },
      ],
    },
    events: [
      {
        id: "ev-lost",
        type: "FOLLOW_ME_LOST",
        detectedAt: "2026-09-02T08:00:00.000Z",
        subjectUid: LAN,
        displayName: "阿岚Lan",
        read: false,
        previous: { followsMe: true },
        current: { followsMe: false },
      },
      {
        id: "ev-name",
        type: "SCREEN_NAME_CHANGED",
        detectedAt: "2026-09-01T08:00:00.000Z",
        subjectUid: OTHER,
        displayName: "路人乙",
        read: false,
        previous: { screenName: "旧名" },
        current: { screenName: "路人乙" },
      },
    ],
  };
  const followerState = {
    schemaVersion: 1,
    ownerUid: OWNER,
    latestSnapshot: null,
    events: [
      {
        id: "fe-add",
        type: "VISIBLE_FOLLOWER_ADDED",
        observedAt: "2026-09-02T08:00:00.000Z",
        uid: LAN,
        displayName: "阿岚Lan",
      },
      {
        id: "fe-drop",
        type: "VISIBLE_FOLLOWER_DISAPPEARED",
        observedAt: "2026-09-01T08:00:00.000Z",
        uid: OTHER,
        displayName: "路人乙",
      },
    ],
  };
  browser.storage.set(radarKey(OWNER), JSON.stringify(radarState));
  browser.storage.set(followerKey(OWNER), JSON.stringify(followerState));
  const tab = openTab(browser, NAMES, {
    ownerUid: OWNER,
    context: {
      document: dom.document,
      MutationObserver: dom.MutationObserver,
      Blob: MockBlob,
      URL: mockUrl,
      setTimeout: (fn) => {
        fn();
        return 1;
      },
      clearTimeout() {},
    },
  });

  // 1) Events view: inline Friend Note summary, Note search, type/unread filter, card + detail mark-read.
  tab.product.installToolkitLauncher();
  tab.product.renderEvents(OWNER, radarState);
  let summaries = findAll(dom.document.body, (node) => node.classList.contains("wfr-card-note-summary"));
  assert(
    summaries.length === 2 && summaries[0].textContent.includes("合作摄影师"),
    "renderEvents cards display inline Friend Notes summary"
  );
  const evSearch = findAll(dom.document.body, (node) => node.tagName === "INPUT")[0];
  evSearch.value = "接商单";
  evSearch.dispatch("input");
  await new Promise((resolve) => setImmediate(resolve));
  let evCards = findAll(dom.document.body, (node) => node.tagName === "ARTICLE");
  assert(evCards.length === 1 && evCards[0].textContent.includes("阿岚Lan"), "events search matches Friend Notes");
  await findButton(evCards[0], "标为已读").click();
  let persistedRadar = JSON.parse(browser.storage.get(radarKey(OWNER)));
  assert(
    persistedRadar.events.find((e) => e.id === "ev-lost").read === true &&
      persistedRadar.events.find((e) => e.id === "ev-name").read === false,
    "single-card mark-read persists only that event under lock"
  );
  assert(dom.document.activeElement === findButton(dom.document.body.querySelector("article"), "详情"),
    "marking an account as read keeps focus on that account's details");
  // Filter by unreadOnly + type: ev-lost is read now, so unreadOnly shows only ev-name; switching type to FOLLOW_ME_LOST clears list.
  const evSearchAfter = findAll(dom.document.body, (node) => node.tagName === "INPUT")[0];
  const unreadCheckbox = findAll(dom.document.body, (node) => node.tagName === "INPUT" && node.type === "checkbox")[0];
  const evTypeSelect = findAll(dom.document.body, (node) => node.tagName === "SELECT")[0];
  evSearchAfter.value = "";
  evSearchAfter.dispatch("input");
  unreadCheckbox.checked = true;
  unreadCheckbox.dispatch("change");
  await new Promise((resolve) => setImmediate(resolve));
  evCards = findAll(dom.document.body, (node) => node.tagName === "ARTICLE");
  assert(evCards.length === 1 && evCards[0].textContent.includes("路人乙"), "unread filter hides already-read event");
  evTypeSelect.value = "FOLLOW_ME_LOST";
  evTypeSelect.dispatch("change");
  assert(
    findAll(dom.document.body, (node) => node.tagName === "ARTICLE").length === 0,
    "type filter narrows events to FOLLOW_ME_LOST"
  );
  evTypeSelect.value = "ALL";
  evTypeSelect.dispatch("change");
  evCards = findAll(dom.document.body, (node) => node.tagName === "ARTICLE");
  await findButton(evCards[0], "详情").click();
  await findButton(dom.document.body, "标为已读").click();
  assert(dom.document.querySelector(".wfr-launcher-badge").hidden, "detail mark-read refreshes the launcher without a round trip to the event list");
  persistedRadar = JSON.parse(browser.storage.get(radarKey(OWNER)));
  assert(
    persistedRadar.events.every((e) => e.read === true),
    "detail modal mark-read updates storage cleanly"
  );

  // 2) Follower events view: type filter, Friend Note inline summary, and filtered CSV export.
  tab.product.renderFollowerEvents(OWNER, followerState);
  summaries = findAll(dom.document.body, (node) => node.classList.contains("wfr-card-note-summary"));
  assert(summaries.length === 2, "renderFollowerEvents cards show inline Friend Note summary");
  const followerTypeSelect = findAll(dom.document.body, (node) => node.tagName === "SELECT")[0];
  const clearAll = findButton(dom.document.body, "清空全部 2 条本地记录");
  await clearAll.click();
  const pendingClear = findButton(dom.document.body, "确认清空");
  followerTypeSelect.value = "VISIBLE_FOLLOWER_ADDED";
  followerTypeSelect.dispatch("change");
  const followerCards = findAll(dom.document.body, (node) => node.tagName === "ARTICLE");
  assert(followerCards.length === 1 && followerCards[0].textContent.includes("阿岚Lan"), "follower event type filter narrows cards");
  assert(clearAll.hidden && clearAll.disabled && !dom.document.body.contains(pendingClear),
    "filtering removes an open full-history confirmation as well as its trigger");
  await pendingClear.click();
  assert(JSON.parse(browser.storage.get(followerKey(OWNER))).events.length === 2, "a stale confirmation cannot clear filtered history");
  await findButton(dom.document.body, "导出匹配的 1 条（CSV）").click();
  assert(
    downloads.length === 1 &&
      downloads[0].download.includes("follower-events") &&
      downloads[0].content.includes("阿岚Lan") &&
      !downloads[0].content.includes("路人乙"),
    "follower CSV export exports only currently filtered events"
  );

  // A concurrent snapshot adds a newer event while a single local record is being cleared.
  tab.product.renderFollowerEvents(OWNER, followerState);
  const originalCards = dom.document.body.querySelectorAll("article");
  await findButton(dom.document.body, "清空全部 2 条本地记录").click();
  const staleClear = findButton(dom.document.body, "确认清空");
  const newerEvent = { ...followerState.events[0], id: "fe-new", displayName: "新记录", observedAt: "2026-09-05T08:00:00.000Z" };
  const latestSnapshot = {
    schemaVersion: 1, ownerUid: OWNER, capturedAt: newerEvent.observedAt,
    completion: "COMPLETE_API_VISIBLE", pageSizeRequested: 20, dataPagesRead: 1,
    terminalVerificationRequests: 1, requestsMade: 2, rawRecordCount: 1,
    uniqueRecordCount: 1, crossPageDuplicateCount: 0,
    hasFilteredFansState: "TRUE", sinkStrategyState: "FALSE",
    filteredVisibilityObserved: true, optionalMetadataConflictObserved: false,
    totalNumber: 1, displayTotalNumber: 1, followersCount: 1,
    terminalEvidence: { page: 2, recordCount: 0, previousCursor: 1, nextCursor: 0, nextPage: 0 },
    records: [{
      uid: LAN, screenName: "新记录", ownerFollowing: false, followMe: true,
      followersCount: null, friendsCount: null, statusesCount: null,
      createdAt: null, verified: null, verifiedType: null, sourceText: null,
      optionalMetadataConflict: false,
    }],
  };
  browser.beforeGrant = () => {
    browser.beforeGrant = null;
    browser.storage.set(followerKey(OWNER), JSON.stringify({
      ...followerState, latestSnapshot, events: [...followerState.events, newerEvent],
    }));
  };
  await findButton(originalCards[0], "清除这条").click();
  assert(!dom.document.body.contains(staleClear), "a changed list invalidates confirmation even at the same count");
  await staleClear.click();
  assert(JSON.parse(browser.storage.get(followerKey(OWNER))).events.length === 2,
    "the invalidated confirmation cannot remove either remaining event");
  const remainingCards = dom.document.body.querySelectorAll("article");
  assert(remainingCards.length === 2 && remainingCards[0].textContent.includes("新记录") &&
    remainingCards[1] === originalCards[1], "new records appear in chronological order while surviving cards keep their nodes");
  const refreshedBody = dom.document.querySelector(".wfr-body");
  assert(refreshedBody.querySelector(".wfr-kv-group").textContent.includes("已有快照是上次成功更新") &&
    refreshedBody.querySelector(".wfr-kv-group").textContent.includes("API 可见粉丝1变化事件2") &&
    refreshedBody.textContent.includes("微博接口可能过滤了部分粉丝"),
    "a clear refreshes snapshot details and visibility warning together with the fresh event list");

  const beforeSwitch = browser.storage.get(followerKey(OWNER));
  await findButton(dom.document.body, "清空全部 2 条本地记录").click();
  browser.beforeGrant = () => { browser.beforeGrant = null; tab.ownerUid = OTHER; };
  await findButton(dom.document.body, "确认清空").click();
  assert(browser.storage.get(followerKey(OWNER)) === beforeSwitch && !browser.storage.has(followerKey(OTHER)),
    "a login change while the clear operation waits for its lock leaves both accounts untouched");
  tab.ownerUid = OWNER;

  const oldestEvent = {
    ...followerState.events[1], id: "fe-oldest", uid: "3003", observedAt: "2026-08-31T08:00:00.000Z",
  };
  const stateWithOldest = { ...followerState, events: [...followerState.events, oldestEvent] };
  const newestEvent = { ...newerEvent, id: "fe-newest", observedAt: "2026-09-06T08:00:00.000Z" };
  tab.product.renderFollowerEvents(OWNER, stateWithOldest);
  const [, predecessorCard, oldestCard] = dom.document.body.querySelectorAll("article");
  const clearOldest = findButton(oldestCard, "清除这条");
  clearOldest.focus();
  browser.beforeGrant = () => {
    browser.beforeGrant = null;
    browser.storage.set(followerKey(OWNER), JSON.stringify({
      ...stateWithOldest, events: [...stateWithOldest.events, newerEvent, newestEvent],
    }));
  };
  await clearOldest.click();
  assert(
    dom.document.activeElement === predecessorCard.querySelector("a"),
    `clearing the last event keeps focus on its predecessor after concurrent inserts; got ${dom.document.activeElement.href}`
  );

  // 3) Overview: inline Friend Note summary, Note search, and filtered Markdown export.
  tab.product.showRelationshipOverview();
  const ovSearch = findAll(dom.document.body, (node) => node.tagName === "INPUT")[0];
  ovSearch.value = "待观察";
  ovSearch.dispatch("input");
  await new Promise((resolve) => setImmediate(resolve));
  const ovCards = findAll(dom.document.body, (node) => node.tagName === "ARTICLE");
  assert(ovCards.length === 1 && ovCards[0].textContent.includes("路人乙"), "overview search matches Friend Note tags");
  await findButton(dom.document.body, "导出当前名单 Markdown").click();
  assert(
    downloads.length === 2 &&
      downloads[1].download.includes("weibo-toolkit-following") &&
      downloads[1].content.includes("路人乙") &&
      !downloads[1].content.includes("阿岚Lan"),
    "overview Markdown export exports filtered overview records"
  );

  // 4) Friend Notes Manager: direct UID open, filtered CSV & Markdown export with BOM/formula neutralization.
  tab.product.showFriendNotesManager();
  const fnSearch = findAll(dom.document.body, (node) => node.tagName === "INPUT")[0];
  fnSearch.value = "=危险";
  fnSearch.dispatch("input");
  await findButton(dom.document.body, "导出当前档案 CSV").click();
  assert(
    downloads.length === 3 &&
      downloads[2].download.includes("weibo-toolkit-friend-notes") &&
      downloads[2].content.charCodeAt(0) === 0xfeff &&
      downloads[2].content.includes("'=危险备注") &&
      !downloads[2].content.includes("合作摄影师"),
    "friend notes CSV export neutralizes formulas and exports filtered notes with UTF-8 BOM"
  );
  await findButton(dom.document.body, "← 返回").click();
  assert(
    findAll(dom.document.body, (node) => node.tagName === "INPUT")[0].value === "=危险",
    "returning from friend notes export restores the previous search filter"
  );
  await findButton(dom.document.body, "导出当前档案 Markdown").click();
  assert(
    downloads.length === 4 &&
      downloads[3].download.endsWith(".md") &&
      downloads[3].content.includes("=危险备注") &&
      !downloads[3].content.includes("合作摄影师"),
    "friend notes Markdown export exports only filtered notes"
  );
  await findButton(dom.document.body, "← 返回").click();
  await findButton(dom.document.body, "按 UID 新建/查看档案").click();
  const nonEmptyUidInput = findAll(dom.document.body, (node) => node.tagName === "INPUT")[1];
  nonEmptyUidInput.value = "999999";
  await findButton(dom.document.body, "打开档案").click();
  assert(
    dom.document.body.textContent.includes("999999 · 友人档案"),
    "manager opens a brand-new UID note editor directly"
  );

  // A read rename and an older unread event belong to the same account.
  const latestRename = {
    ...radarState.events[1], id: "ev-latest", subjectUid: LAN, displayName: "阿岚Lan",
    detectedAt: "2026-09-04T08:00:00.000Z", read: true,
    previous: { screenName: "旧阿岚" }, current: { screenName: "阿岚Lan" },
  };
  const mixed = { ...radarState, events: [...radarState.events, latestRename] };
  browser.storage.set(radarKey(OWNER), JSON.stringify(mixed));
  tab.product.showToolkitHome();
  const unreadLink = findButton(dom.document.body, "2");
  assert(unreadLink.getAttribute("aria-label") === "查看 2 条未读关系事件", "home labels its unread shortcut");
  await unreadLink.click();
  assert(findAll(dom.document.body, (n) => n.type === "checkbox")[0].checked &&
    !dom.document.body.textContent.includes("旧阿岚"), "home unread count opens just unread events");
  await findButton(dom.document.body, "← 返回").click();
  await findButton(dom.document.body, "查看事件").click();
  const account = findAll(dom.document.body, (n) => n.tagName === "ARTICLE")[0];
  assert(findAll(account, (node) => node.tagName === "H3")[0].textContent === "阿岚Lan · 1 条未读" &&
    account.textContent.includes("最新事件昵称已更改"), "group unread count is separate from the latest event type");

  const search = dom.document.querySelector(".wfr-search");
  search.value = "接商单";
  await search.dispatch("input");
  const type = dom.document.querySelector("select");
  type.value = "FOLLOW_ME_LOST";
  await type.dispatch("change");
  const unread = findAll(dom.document.body, (n) => n.type === "checkbox")[0];
  unread.checked = true;
  await unread.dispatch("change");
  dom.document.querySelector(".wfr-body").scrollTop = 97;
  for (const format of ["CSV", "Markdown"]) {
    await findButton(dom.document.body, `导出当前 1 条（${format}）`).click();
    const file = downloads.at(-1);
    assert(file.download.endsWith(format === "CSV" ? ".csv" : ".md") &&
      file.content.includes("阿岚Lan") && !file.content.includes("路人乙") && !file.content.includes("旧阿岚"),
      `${format} exports exactly the matching event, excluding other events from the same account`);
    await findButton(dom.document.body, "← 返回").click();
    assert(dom.document.querySelector(".wfr-search").value === "接商单" &&
      dom.document.querySelector("select").value === "FOLLOW_ME_LOST" &&
      findAll(dom.document.body, (n) => n.type === "checkbox")[0].checked &&
      dom.document.querySelector(".wfr-body").scrollTop === 97, "return from export restores all filters and position");
  }

  browser.beforeGrant = () => {
    browser.beforeGrant = null;
    const fresh = JSON.parse(browser.storage.get(radarKey(OWNER)));
    fresh.events.push({ ...radarState.events[0], id: "ev-concurrent", detectedAt: "2026-09-05T08:00:00.000Z" });
    browser.storage.set(radarKey(OWNER), JSON.stringify(fresh));
  };
  await findButton(dom.document.body, "将匹配的 1 条标为已读").click();
  const remaining = JSON.parse(browser.storage.get(radarKey(OWNER))).events.filter((event) => !event.read);
  assert(remaining.map((event) => event.id).join(",") === "ev-name,ev-concurrent",
    "filtered mark-read preserves unrelated unread events and matching events added by another tab");

  tab.product.renderEvents(OWNER, JSON.parse(browser.storage.get(radarKey(OWNER))), null, { unreadOnly: true });
  await findButton(dom.document.body, "将匹配的 2 条标为已读").click();
  assert(dom.document.querySelector(".wfr-empty").textContent.includes("全部已读"), "marking the last unread event explains why the list is empty");
  await findButton(dom.document.body, "查看全部事件").click();
  assert(dom.document.body.querySelectorAll("article").length === 2 &&
    !findAll(dom.document.body, (n) => n.type === "checkbox")[0].checked, "view-all returns to the unfiltered account list");
  const noMatch = dom.document.querySelector(".wfr-search");
  noMatch.value = "没有这样的账号";
  await noMatch.dispatch("input");
  assert(dom.document.querySelector(".wfr-empty").textContent.includes("没有匹配的事件"), "an unmatched search has a distinct message");
  await findButton(dom.document.body, "重置筛选").click();
  assert(!noMatch.value && dom.document.body.querySelectorAll("article").length === 2, "resetting the filters shows all events");

  browser.storage.set(radarKey(OWNER), JSON.stringify(radarState));
  tab.product.renderEvents(OWNER, radarState, null, { unreadOnly: true });
  await findButton(dom.document.body.querySelector("article"), "标为已读").click();
  assert(dom.document.activeElement === findButton(dom.document.body, "详情") &&
    dom.document.body.querySelector("article").textContent.includes("路人乙"),
    "if the read card leaves the filter, focus continues with the next account");
  await findButton(dom.document.body, "详情").click();
  browser.locksAvailable = false;
  await findButton(dom.document.body, "标为已读").click();
  browser.locksAvailable = true;
  await findButton(dom.document.body, "← 返回").click();
  assert(findAll(dom.document.body, (n) => n.type === "checkbox")[0]?.checked &&
    dom.document.body.querySelectorAll("article").length === 1, "detail write failure returns to the preserved event filter");
  await findButton(dom.document.body, "详情").click();
  browser.beforeGrant = () => { browser.beforeGrant = null; tab.product.closePanel(); };
  await findButton(dom.document.body, "标为已读").click();
  assert(!dom.document.querySelector(".wfr-body") &&
    JSON.parse(browser.storage.get(radarKey(OWNER))).events.every((event) => event.read),
    "completion after closing the detail saves read state without reopening the panel");

  tab.product.renderEvents(OWNER, radarState, null, { unreadOnly: true });
  await findButton(dom.document.body.querySelector("article"), "详情").click();
  const replacement = JSON.stringify({ ...radarState, events: [] });
  browser.storage.set(radarKey(OWNER), replacement);
  const writesBefore = browser.writes.length;
  await findButton(dom.document.body, "标为已读").click();
  assert(browser.writes.length === writesBefore && !dom.document.body.textContent.includes("状态已读"),
    "marking a removed event cannot rewrite the new state or invent a successful detail");

  const mixedOffsets = {
    ...followerState,
    events: [
      { ...followerState.events[0], observedAt: "2026-09-01T08:00:00+08:00" },
      { ...followerState.events[1], observedAt: "2026-09-01T01:00:00Z" },
    ],
  };
  tab.product.renderFollowerEvents(OWNER, mixedOffsets);
  assert(dom.document.body.querySelector("article").textContent.includes("路人乙"),
    "different UTC offsets are ordered by observation time");
  await findButton(dom.document.body, "导出全部 2 条（CSV）").click();
  const csv = downloads.at(-1).content;
  assert(csv.indexOf("路人乙") >= 0 && csv.indexOf("路人乙") < csv.indexOf("阿岚Lan"),
    "export follows the same order as the cards");

  browser.storage.set(`weiboToolkit.followerRemovalLog.v1.${OWNER}`, JSON.stringify({
    schemaVersion: 1, ownerUid: OWNER, entries: [
      { uid: LAN, screenName: "阿岚Lan", removedAt: T },
      { uid: OTHER, screenName: "路人乙", removedAt: T },
    ],
  }));
  tab.product.showFollowerRemovalLog();
  const logSearch = dom.document.querySelector(".wfr-search");
  await logSearch.dispatch("compositionstart");
  logSearch.value = "luren";
  await logSearch.dispatch("input", { isComposing: true });
  assert(dom.document.body.querySelectorAll("article").length === 2, "IME candidates do not refilter the log");
  logSearch.value = OTHER;
  await logSearch.dispatch("compositionend");
  await findButton(dom.document.body, "导出匹配的 1 条（CSV）").click();
  assert(downloads.at(-1).content.includes("路人乙") && !downloads.at(-1).content.includes("阿岚Lan"),
    "removal log CSV includes only matching records");
  logSearch.value = "无匹配";
  await logSearch.dispatch("input");
  assert(findButton(dom.document.body, "导出匹配的 0 条（CSV）").disabled, "empty log results disable export");

  const count = downloads.length;
  for (const [open, label] of [
    [() => tab.product.showFriendNotesManager(), "导出当前档案 CSV"],
    [() => tab.product.showRelationshipOverview(), "导出当前名单 Markdown"],
    [() => tab.product.renderEvents(OWNER, radarState), "导出当前 2 条（CSV）"],
    [() => tab.product.renderFollowerEvents(OWNER, followerState), "导出全部 2 条（Markdown）"],
    [() => tab.product.showFollowerRemovalLog(), "导出全部 2 条（CSV）"],
  ]) {
    open();
    tab.ownerUid = OTHER;
    await findButton(dom.document.body, label).click();
    assert(downloads.length === count && dom.document.body.textContent.includes("没有导出"),
      `${label} refuses a stale list after switching accounts`);
    tab.ownerUid = OWNER;
  }
}

(async () => {
  await independentAutoSettings();
  await homeAndPanelFocus();
  await sidebarPreferencesSurviveConcurrentEdits();
  await lockedPanelIsNotReplaced();
  await unsavedNoteGuardAndCallerReturn();
  await listsRestorePositionAfterChildViews();
  await listViewsShowNotesFilterReadAndExport();
  customProfileDiscovery();
  await suspendedProfileDraft();
  await replacedCustomProfile();
  await profilePanel();
  await observedFactsAreNotDuplicated();
  await manager();
  await imeComposition();
  await sameTabSync();
  console.log("friend notes profile and manager invariants passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
