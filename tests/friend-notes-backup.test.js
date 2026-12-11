"use strict";

const {
  assert,
  notesKey,
  radarKey,
  followerKey,
  createSharedBrowser,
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
    if (seen === occurrence) action();
  };
}

(async () => {
  const browser = createSharedBrowser();
  const tab = openTab(browser, NAMES, { ownerUid: OWNER });
  const { validateBackupText: validate, restoreValidatedBackup: restore } = tab.product;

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
  const rejections = [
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
