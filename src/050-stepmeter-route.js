
  function usageLocalDateKey(nowValue = Date.now()) {
    const date = new Date(nowValue);
    if (Number.isNaN(date.getTime())) return null;
    const pad = (part) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
      date.getDate()
    )}`;
  }

  function isValidUsageDateKey(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
    );
  }

  function isValidUsagePostId(value) {
    return typeof value === "string" && /^[A-Za-z0-9]{5,32}$/.test(value);
  }

  function emptyUsageState(dateKey) {
    return {
      version: USAGE_STATE_VERSION,
      currentDay: {
        date: dateKey,
        activeSeconds: 0,
        uniquePostIds: [],
      },
      days: {},
    };
  }

  function isValidUsageState(state) {
    if (
      !isPlainObject(state) ||
      state.version !== USAGE_STATE_VERSION ||
      !isPlainObject(state.currentDay) ||
      !isValidUsageDateKey(state.currentDay.date) ||
      typeof state.currentDay.activeSeconds !== "number" ||
      !Number.isFinite(state.currentDay.activeSeconds) ||
      state.currentDay.activeSeconds < 0 ||
      state.currentDay.activeSeconds > 86400 ||
      !Array.isArray(state.currentDay.uniquePostIds) ||
      !isPlainObject(state.days)
    ) {
      return false;
    }
    const postIds = new Set();
    for (const postId of state.currentDay.uniquePostIds) {
      if (!isValidUsagePostId(postId) || postIds.has(postId)) return false;
      postIds.add(postId);
    }
    const dayEntries = Object.entries(state.days);
    if (dayEntries.length > USAGE_RETENTION_DAYS) return false;
    for (const [dateKey, day] of dayEntries) {
      if (
        !isValidUsageDateKey(dateKey) ||
        dateKey >= state.currentDay.date ||
        !isPlainObject(day) ||
        typeof day.activeSeconds !== "number" ||
        !Number.isFinite(day.activeSeconds) ||
        day.activeSeconds < 0 ||
        day.activeSeconds > 86400 ||
        !Number.isSafeInteger(day.uniquePosts) ||
        day.uniquePosts < 0
      ) {
        return false;
      }
    }
    return true;
  }

  function usageRetentionCutoff(nowValue) {
    const date = new Date(nowValue);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (USAGE_RETENTION_DAYS - 1));
    return usageLocalDateKey(date.getTime());
  }

  function rollUsageStateToDate(state, dateKey, nowValue = Date.now()) {
    if (state.currentDay.date >= dateKey) return state;
    const days = {
      ...state.days,
      [state.currentDay.date]: {
        activeSeconds: state.currentDay.activeSeconds,
        uniquePosts: state.currentDay.uniquePostIds.length,
      },
    };
    const cutoff = usageRetentionCutoff(nowValue);
    for (const storedDate of Object.keys(days)) {
      if (storedDate < cutoff || storedDate >= dateKey) delete days[storedDate];
    }
    return {
      version: USAGE_STATE_VERSION,
      currentDay: {
        date: dateKey,
        activeSeconds: 0,
        uniquePostIds: [],
      },
      days,
    };
  }

  function usageDateKeyDaysAgo(baseDateKey, daysAgo) {
    if (!isValidUsageDateKey(baseDateKey)) return null;
    const [year, month, day] = baseDateKey.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    date.setDate(date.getDate() - daysAgo);
    return usageLocalDateKey(date.getTime());
  }

  // Storage keeps IDs for its latest date only. After a clock change or an
  // import from another time zone, project the local day without moving that
  // date backwards on disk. Archived counts cannot tell us which IDs overlap.
  const ARCHIVED_USAGE_COUNT = Symbol("archivedUsageCount");

  function usageForLocalDay(state, date, now, previousDay) {
    if (!state) return emptyUsageState(date);
    if (state.currentDay.date <= date) return rollUsageStateToDate(state, date, now);
    const local = emptyUsageState(date);
    local.currentDay.activeSeconds = state.days[date]?.activeSeconds || 0;
    local[ARCHIVED_USAGE_COUNT] = state.days[date]?.uniquePosts || 0;
    if (previousDay?.date === date) local.currentDay.uniquePostIds = previousDay.uniquePostIds;
    const cutoff = usageRetentionCutoff(now);
    for (const [key, value] of Object.entries(state.days)) {
      if (key >= cutoff && key < date) local.days[key] = value;
    }
    return local;
  }

  function usageTodayPostCount(state) {
    return Math.max(state[ARCHIVED_USAGE_COUNT] || 0, state.currentDay.uniquePostIds.length);
  }

  function deriveUsageHistorySummary(state) {
    const todayKey = state.currentDay.date;
    const todayEntry = {
      date: todayKey,
      activeSeconds: state.currentDay.activeSeconds,
      uniquePosts: usageTodayPostCount(state),
    };
    const historyDays = Object.entries(state.days)
      .map(([date, day]) => ({
        date,
        activeSeconds: day.activeSeconds,
        uniquePosts: day.uniquePosts,
      }))
      .filter((day) => day.activeSeconds > 0 || day.uniquePosts > 0)
      .sort((left, right) => right.date.localeCompare(left.date));
    const allDays = [todayEntry, ...historyDays];
    function sumWindow(windowDays) {
      const cutoff = usageDateKeyDaysAgo(todayKey, windowDays - 1);
      let activeSeconds = 0;
      let uniquePosts = 0;
      let activeDays = 0;
      for (const day of allDays) {
        if (cutoff !== null && (day.date < cutoff || day.date > todayKey)) {
          continue;
        }
        activeSeconds += day.activeSeconds;
        uniquePosts += day.uniquePosts;
        if (day.activeSeconds > 0 || day.uniquePosts > 0) activeDays += 1;
      }
      return { activeSeconds, uniquePosts, activeDays };
    }
    return {
      last7Days: sumWindow(7),
      last30Days: sumWindow(30),
      historyDays,
    };
  }

  function usageStorageKey(ownerUid) {
    return USAGE_STORAGE_PREFIX + ownerUid;
  }

  function loadUsageState(ownerUid, nowValue = Date.now(), localDay = null) {
    const dateKey = usageLocalDateKey(nowValue);
    if (dateKey === null) return { ok: false, failureKind: "STORAGE_ERROR" };
    const loaded = loadUsageStateForBackup(ownerUid);
    if (!loaded.ok) return loaded;
    let state = loaded.state;
    if (localDay && (usagePending.activeSeconds > 0 || usagePending.postIds.size)) {
      state = mergeUsageActivity(state, localDay, usagePending, nowValue).state;
    }
    return { ok: true, state: usageForLocalDay(state, dateKey, nowValue, localDay), raw: loaded.raw };
  }

  function persistUsageState(ownerUid, state, previousRaw) {
    if (!isValidUsageState(state)) {
      return { ok: false, failureKind: "PERSISTENCE_ERROR" };
    }
    const key = usageStorageKey(ownerUid);
    let raw;
    let writeError;
    try {
      raw = JSON.stringify(state);
      if (raw === previousRaw) return { ok: true, state, raw };
      GM_setValue(key, raw);
    } catch (error) {
      if (!raw) return { ok: false, failureKind: "PERSISTENCE_ERROR" };
      writeError = error;
    }
    // A write can land before the manager reports an error. Always verify
    // the bytes under the same lock before deciding whether to retry.
    try {
      const actual = GM_getValue(key, null);
      if (actual === raw) return { ok: true, state, raw };
      if (actual !== previousRaw) return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      return { ok: false, failureKind: "PERSISTENCE_ERROR", errorName: writeError?.name };
    } catch (error) {
      return { ok: false, failureKind: "PERSISTENCE_ERROR", errorName: error?.name, unverified: true };
    }
  }

  async function withUsageStateLock(ownerUid, transaction) {
    return await withExclusiveStateLock(USAGE_LOCK_PREFIX + ownerUid, transaction);
  }

  function loadUsageStateForBackup(ownerUid) {
    try {
      const raw = GM_getValue(usageStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") {
        return { ok: true, state: null, raw: null };
      }
      if (typeof raw !== "string") {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "USAGE_STATE_UNREADABLE",
        };
      }
      const parsed = JSON.parse(raw);
      if (!isValidUsageState(parsed)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "USAGE_STATE_UNREADABLE",
        };
      }
      return { ok: true, state: parsed, raw };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "USAGE_STATE_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // A reset can replace the same bytes, or leave storage empty. Its counter
  // lives outside the backup so a tab opened before it can discard stale deltas.
  function readUsageGeneration(ownerUid) {
    try {
      const value = GM_getValue("weiboToolkit.usageGeneration.v1." + ownerUid, 0);
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    } catch (_) {
      return null;
    }
  }

  // Caller holds the usage lock. Publish the new generation before replacing
  // the data, including a deletion. Undo it only on a proven clean failure.
  function replaceUsageRaw(ownerUid, nextRaw, previousRaw, expectedGeneration) {
    const key = usageStorageKey(ownerUid);
    const generationKey = "weiboToolkit.usageGeneration.v1." + ownerUid;
    const before = readUsageGeneration(ownerUid);
    if (before === null || !Number.isSafeInteger(before + 1)) {
      return { ok: false, failureKind: "STORAGE_ERROR" };
    }
    if (expectedGeneration !== undefined && before !== expectedGeneration) {
      return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
    }
    try {
      GM_setValue(generationKey, before + 1);
      if (readUsageGeneration(ownerUid) === before + 1) {
        if (nextRaw === null) GM_deleteValue(key);
        else GM_setValue(key, nextRaw);
        if (GM_getValue(key, null) === nextRaw) return { ok: true };
      }
    } catch (_) {
      // A throwing write can have landed. Read once before deciding to roll back.
    }
    try {
      const observed = GM_getValue(key, null);
      if (restoreValueToken({}, observed) !== restoreValueToken({}, previousRaw)) {
        return { ok: false, failureKind: "PERSISTENCE_ERROR", outcomeUnknown: true };
      }
      // The generation write can land even when its verification failed.
      // Only undo our own generation, with unchanged statistics under lock.
      if (readUsageGeneration(ownerUid) === before + 1) {
        if (before === 0) GM_deleteValue(generationKey);
        else GM_setValue(generationKey, before);
      }
    } catch (_) {
      return { ok: false, failureKind: "PERSISTENCE_ERROR", outcomeUnknown: true };
    }
    return { ok: false, failureKind: "PERSISTENCE_ERROR", outcomeUnknown: readUsageGeneration(ownerUid) !== before };
  }

  function reloadUsageStateAfterRestore(ownerUid) {
    if (usageRuntimeOwnerUid !== ownerUid) return false;
    const generation = readUsageGeneration(ownerUid);
    const loaded = loadUsageState(ownerUid);
    if (generation === null || !loaded.ok) return false;
    usageState = loaded.state;
    usageGeneration = generation;
    usagePending = { activeSeconds: 0, postIds: new Set() };
    usageSessionActiveSeconds = 0;
    usageSessionPostIds.clear();
    usageLastHeartbeatMonotonic = usageMonotonicNow();
    syncUsageCorner();
    return true;
  }

  function usageMonotonicNow() {
    try {
      if (typeof performance !== "undefined" && performance.now) {
        return performance.now();
      }
    } catch (_) {
      // Date.now remains a monotonic-enough fallback only for this tab session.
    }
    return Date.now();
  }

  function mergeUsagePendingIntoState(state, activeSeconds, postIds) {
    const mergedIds = new Set(state.currentDay.uniquePostIds);
    for (const postId of postIds) mergedIds.add(postId);
    return {
      ...state,
      currentDay: {
        ...state.currentDay,
        activeSeconds: Math.min(
          86400,
          state.currentDay.activeSeconds + activeSeconds
        ),
        uniquePostIds: [...mergedIds].sort(),
      },
    };
  }

  function usageDayRecord(state, date) {
    return state?.currentDay.date === date ? state.currentDay : state?.days[date];
  }

  // Another tab may have added posts or seconds after a failed readback.
  // Within a generation both grow monotonically. If the attempted totals are
  // still present, count only later activity; otherwise retry the full delta.
  function mergeUsageActivity(stored, day, pending, now) {
    const date = day.date;
    const previous = usageDayRecord(stored, date);
    const attempt = pending.unverified;
    let seconds = pending.activeSeconds;
    if (attempt && previous && previous.activeSeconds >= attempt.total) {
      const ids = stored.currentDay.date === date && new Set(previous.uniquePostIds);
      if (!ids || attempt.posts.every((id) => ids.has(id))) {
        seconds = Math.max(0, seconds - attempt.seconds);
      }
    }
    let state = stored || emptyUsageState(date);
    if (state.currentDay.date <= date) {
      state = rollUsageStateToDate(state, date, now);
      state = mergeUsagePendingIntoState(state, seconds, pending.postIds);
    } else if (date >= usageRetentionCutoff(now)) {
      // Only a lower bound is known once another tab has archived the IDs.
      const days = { ...state.days };
      days[date] = {
        activeSeconds: Math.min(86400, (previous?.activeSeconds || 0) + seconds),
        uniquePosts: Math.max(previous?.uniquePosts || 0, day.uniquePostIds.length),
      };
      const keys = Object.keys(days);
      if (keys.length > USAGE_RETENTION_DAYS) {
        const oldest = keys.sort()[0];
        if (oldest < date) delete days[oldest];
      }
      state = { ...state, days };
    }
    return { state: rollUsageStateToDate(state, usageLocalDateKey(now), now), seconds };
  }

  async function flushUsageState() {
    if (usageFlushInFlight !== null) return await usageFlushInFlight;
    if (usagePreviewOwnerUid !== null && usagePreviewOwnerUid === usageRuntimeOwnerUid) {
      return { ok: true, deferred: true };
    }
    if (
      usageRuntimeOwnerUid === null ||
      usageState === null ||
      (usagePending.activeSeconds <= 0 && usagePending.postIds.size === 0)
    ) {
      return { ok: true, state: usageState };
    }
    const ownerUid = usageRuntimeOwnerUid;
    const generation = usageGeneration;
    // Keep the original owner's bucket live until the lock is granted.
    // More events for this day can arrive while another tab holds the lock.
    const pending = usagePending;
    const day = usageState.currentDay;
    const pendingDate = day.date;
    usageFlushInFlight = withUsageStateLock(ownerUid, async () => {
      const current = readUsageGeneration(ownerUid);
      if (current === null) return { ok: false, failureKind: "STORAGE_ERROR" };
      if (current !== generation) return { ok: true, replaced: true };
      // Read before rolling forward: the pending deltas belong to the date
      // captured above, even when this lock is granted after midnight.
      const loaded = loadUsageStateForBackup(ownerUid);
      if (!loaded.ok) return loaded;
      const now = Date.now();
      const { state, seconds } = mergeUsageActivity(loaded.state, day, pending, now);
      const written = persistUsageState(ownerUid, state, loaded.raw);
      pending.activeSeconds = seconds;
      const target = usageDayRecord(state, pendingDate);
      pending.unverified = written.unverified && seconds > 0 && target
        ? { seconds, total: target.activeSeconds, posts: [...pending.postIds] }
        : null;
      if (written.ok && usageRuntimeOwnerUid === ownerUid && usagePending === pending) {
        // Adopt the new day and consume the deltas together, before yielding.
        pending.activeSeconds = 0;
        pending.postIds.clear();
        usageState = usageForLocalDay(state, usageLocalDateKey(now), now, day);
      }
      return written;
    });
    const result = await usageFlushInFlight;
    usageFlushInFlight = null;
    if (result.ok && usageRuntimeOwnerUid === ownerUid && usagePending === pending) {
      if (result.replaced) {
        return reloadUsageStateAfterRestore(ownerUid)
          ? { ok: true, state: usageState }
          : { ok: false, failureKind: "STORAGE_ERROR" };
      }
      syncUsageCorner();
    }
    return result;
  }

  async function ensureUsageCurrentDay(nowValue = Date.now()) {
    if (usageState === null || usagePreviewOwnerUid === usageRuntimeOwnerUid) return false;
    const generation = readUsageGeneration(usageRuntimeOwnerUid);
    if (generation === null) return false;
    if (generation !== usageGeneration && !reloadUsageStateAfterRestore(usageRuntimeOwnerUid)) return false;
    const dateKey = usageLocalDateKey(nowValue);
    if (dateKey === null) return false;
    if (usageState.currentDay.date === dateKey) return true;
    const pending = usagePending;
    const flushed = await flushUsageState();
    if (!flushed.ok || usageState === null || pending !== usagePending ||
        pending.activeSeconds > 0 || pending.postIds.size) {
      return false;
    }
    // The no-pending path did not need a write. It must still adopt a day
    // that another tab may already have started.
    if (usageState.currentDay.date !== dateKey) {
      const current = loadUsageState(usageRuntimeOwnerUid, nowValue);
      if (!current.ok || current.state.currentDay.date !== dateKey) return false;
      usageState = current.state;
    }
    syncUsageCorner();
    return true;
  }

  function isUsageFeedRoute() {
    return Boolean(
      typeof location !== "undefined" &&
        location.origin === WEIBO_MAIN_ORIGIN &&
        (location.pathname === "/" || location.pathname === "/mygroups")
    );
  }

  function extractUsagePostId(card) {
    if (!card || !hasClass(card, "wbpro-scroller-item")) return null;
    const header = resolvePageFeedPromotionHeader(card);
    if (!header) return null;
    const stack = [header];
    while (stack.length > 0) {
      const node = stack.pop();
      if (node.tagName === "A" && typeof node.href === "string") {
        try {
          const url = new URL(node.href, WEIBO_MAIN_ORIGIN);
          const match = /^\/[1-9]\d*\/([A-Za-z0-9]{5,32})\/?$/.exec(
            url.pathname
          );
          if (url.origin === WEIBO_MAIN_ORIGIN && match) return match[1];
        } catch (_) {
          // A malformed or unrelated header link is not a post identity.
        }
      }
      stack.push(...elementChildren(node));
    }
    return null;
  }

  function clearUsageCardDwell(cardState) {
    if (cardState && cardState.dwellTimer !== null) {
      clearTimeout(cardState.dwellTimer);
      cardState.dwellTimer = null;
    }
  }

  function cleanupDisconnectedUsageCards() {
    for (const [card, cardState] of usageCardStates) {
      if (
        card.isConnected === false ||
        !usageFeedRoot ||
        !usageFeedRoot.contains(card)
      ) {
        clearUsageCardDwell(cardState);
        if (usageIntersectionObserver) usageIntersectionObserver.unobserve(card);
        usageCardStates.delete(card);
      }
    }
  }

  function registerUsageCard(card) {
    if (!card || !usageIntersectionObserver) return;
    const postId = hasClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS) ? null : extractUsagePostId(card);
    const existing = usageCardStates.get(card);
    if (postId === null) {
      if (existing) {
        clearUsageCardDwell(existing);
        usageIntersectionObserver.unobserve(card);
        usageCardStates.delete(card);
      }
      return;
    }
    if (existing && existing.postId === postId) return;
    if (existing) {
      clearUsageCardDwell(existing);
      usageIntersectionObserver.unobserve(card);
    }
    usageCardStates.set(card, {
      postId,
      visibleRatio: 0,
      dwellTimer: null,
    });
    usageIntersectionObserver.observe(card);
  }

  function collectUsageCards(node, cards) {
    if (!node) return;
    let current = node.nodeType === 1 ? node : node.parentElement;
    while (current && current !== usageFeedRoot) {
      if (hasClass(current, "wbpro-scroller-item")) {
        cards.add(current);
        break;
      }
      current = current.parentElement;
    }
    if (node.nodeType !== 1 || typeof node.querySelectorAll !== "function") {
      return;
    }
    if (hasClass(node, "wbpro-scroller-item")) cards.add(node);
    for (const card of node.querySelectorAll(".wbpro-scroller-item")) {
      cards.add(card);
    }
  }

  function processUsageFeedMutations(mutations) {
    if (!usageEnabledPreference || !isUsageFeedRoute()) {
      teardownUsageFeedTracking();
      return;
    }
    if (findLatestFeedRoot() !== usageFeedRoot) {
      installUsageFeedTrackingForRoute();
      return;
    }
    if (!usageFeedRoot) return;
    const cards = new Set();
    for (const mutation of mutations) {
      if (!usageFeedRoot.contains(mutation.target)) continue;
      collectUsageCards(mutation.target, cards);
      for (const node of mutation.addedNodes || []) collectUsageCards(node, cards);
    }
    for (const card of cards) registerUsageCard(card);
    cleanupDisconnectedUsageCards();
  }

  function scheduleUsageFeedMutations(mutations) {
    if (Array.isArray(mutations) && mutations.length > 0) {
      usagePendingMutations.push(...mutations);
    }
    if (usageFeedMutationsScheduled) return;
    usageFeedMutationsScheduled = true;
    const scheduleFrame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (callback) => setTimeout(callback, 0);
    scheduleFrame(() => {
      usageFeedMutationsScheduled = false;
      const queued = usagePendingMutations;
      usagePendingMutations = [];
      if (queued.length > 0) processUsageFeedMutations(queued);
    });
  }

  function isUsageCardStillHalfVisible(card) {
    if (!card || typeof card.getBoundingClientRect !== "function") return false;
    const rect = card.getBoundingClientRect();
    if (!rect || rect.width <= 1 || rect.height <= 1) return false;
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(card);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
    }
    const viewportWidth =
      typeof window !== "undefined" && Number.isFinite(window.innerWidth)
        ? window.innerWidth
        : 0;
    const viewportHeight =
      typeof window !== "undefined" && Number.isFinite(window.innerHeight)
        ? window.innerHeight
        : 0;
    if (viewportWidth <= 0 || viewportHeight <= 0) return false;
    const visibleWidth = Math.max(
      0,
      Math.min(rect.right, viewportWidth) - Math.max(rect.left, 0)
    );
    const visibleHeight = Math.max(
      0,
      Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0)
    );
    return (
      (visibleWidth * visibleHeight) / (rect.width * rect.height) >=
      USAGE_POST_VISIBILITY_RATIO
    );
  }

  function noteUsageActivity() {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    usageLastActivityMonotonic = usageMonotonicNow();
  }

  async function recordQualifiedUsagePost(postId) {
    if (!usageEnabledPreference || !isValidUsagePostId(postId)) return false;
    const owner = determineCurrentUid();
    if (!owner.ok || owner.uid !== usageRuntimeOwnerUid) return false;
    if (!(await ensureUsageCurrentDay()) || !usageEnabledPreference ||
        owner.uid !== usageRuntimeOwnerUid || !isCurrentOwner(owner.uid) ||
        usagePreviewOwnerUid === owner.uid) return false;
    noteUsageActivity();
    let changed = false;
    if (!usageSessionPostIds.has(postId)) {
      usageSessionPostIds.add(postId);
      changed = true;
    }
    if (!usageState.currentDay.uniquePostIds.includes(postId)) {
      usageState.currentDay.uniquePostIds.push(postId);
      usagePending.postIds.add(postId);
      changed = true;
    }
    if (changed) syncUsageCorner();
    return changed;
  }

  async function finishUsageCardDwell(card, capturedPostId) {
    const cardState = usageCardStates.get(card);
    if (cardState) cardState.dwellTimer = null;
    const owner = determineCurrentUid();
    if (
      !usageEnabledPreference ||
      !isUsageFeedRoute() ||
      !owner.ok ||
      owner.uid !== usageRuntimeOwnerUid ||
      !cardState ||
      cardState.postId !== capturedPostId ||
      cardState.visibleRatio < USAGE_POST_VISIBILITY_RATIO ||
      document.visibilityState !== "visible" ||
      hasClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS) ||
      card.isConnected === false ||
      !usageFeedRoot ||
      !usageFeedRoot.contains(card) ||
      extractUsagePostId(card) !== capturedPostId ||
      !isUsageCardStillHalfVisible(card)
    ) {
      return false;
    }
    return await recordQualifiedUsagePost(capturedPostId);
  }

  function processUsageIntersections(entries) {
    for (const entry of entries) {
      const cardState = usageCardStates.get(entry.target);
      if (!cardState) continue;
      cardState.visibleRatio =
        entry.isIntersecting === true && Number.isFinite(entry.intersectionRatio)
          ? entry.intersectionRatio
          : 0;
      clearUsageCardDwell(cardState);
      if (cardState.visibleRatio >= USAGE_POST_VISIBILITY_RATIO &&
          !hasClass(entry.target, LATEST_RECOMMENDED_HIDDEN_CLASS)) {
        const capturedPostId = cardState.postId;
        cardState.dwellTimer = setTimeout(
          () => finishUsageCardDwell(entry.target, capturedPostId),
          USAGE_POST_DWELL_MS
        );
      }
    }
  }

  function teardownUsageFeedTracking(resetDiscovery = true) {
    if (usageFeedObserver) usageFeedObserver.disconnect();
    if (usageIntersectionObserver) usageIntersectionObserver.disconnect();
    if (resetDiscovery && usageFeedDiscoveryTimer !== null) {
      clearTimeout(usageFeedDiscoveryTimer);
    }
    for (const cardState of usageCardStates.values()) {
      clearUsageCardDwell(cardState);
    }
    usageFeedRoot = null;
    usageFeedObserver = null;
    usageFeedMutationsScheduled = false;
    usagePendingMutations = [];
    usageIntersectionObserver = null;
    if (resetDiscovery) {
      usageFeedDiscoveryTimer = null;
      usageFeedDiscoveryCount = 0;
    }
    usageCardStates = new Map();
  }

  function scheduleUsageFeedDiscovery() {
    if (usageFeedDiscoveryTimer !== null) return;
    if (usageFeedDiscoveryCount >= PAGE_FEED_ROOT_DISCOVERY_MAX_ATTEMPTS) {
      if (typeof MutationObserver === "function") {
        usageFeedObserver = observePageLayout(
          () => findLatestFeedRoot() || document.querySelector(".homeWrap"),
          installUsageFeedTrackingForRoute
        );
      }
      return;
    }
    usageFeedDiscoveryTimer = setTimeout(() => {
      usageFeedDiscoveryTimer = null;
      usageFeedDiscoveryCount += 1;
      installUsageFeedTrackingForRoute();
    }, PAGE_FEED_ROOT_DISCOVERY_DELAY_MS);
  }

  function installUsageFeedTrackingForRoute() {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) {
      teardownUsageFeedTracking();
      return false;
    }
    if (!isUsageFeedRoute()) {
      teardownUsageFeedTracking();
      return false;
    }
    const root = findLatestFeedRoot();
    if (!root) {
      teardownUsageFeedTracking(false);
      const host = document.querySelector?.(".homeWrap");
      if (host && typeof MutationObserver === "function") {
        usageFeedObserver = observeFeedDiscovery(host, () => {
          if (findLatestFeedRoot() || document.querySelector(".homeWrap") !== host) {
            installUsageFeedTrackingForRoute();
          }
        });
      } else {
        scheduleUsageFeedDiscovery();
      }
      return false;
    }
    if (
      usageFeedRoot === root &&
      usageFeedObserver &&
      usageIntersectionObserver
    ) {
      return true;
    }
    teardownUsageFeedTracking();
    if (
      typeof IntersectionObserver !== "function" ||
      typeof MutationObserver !== "function"
    ) {
      return false;
    }
    usageFeedRoot = root;
    usageIntersectionObserver = new IntersectionObserver(
      processUsageIntersections,
      { threshold: [0, USAGE_POST_VISIBILITY_RATIO, 1] }
    );
    for (const card of root.querySelectorAll(".wbpro-scroller-item")) {
      registerUsageCard(card);
    }
    usageFeedObserver = observePageRegion(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["id", "href", "data-index", "data-active", "class"],
    }, scheduleUsageFeedMutations);
    return true;
  }

  function usageDocumentIsActive(nowMonotonic) {
    if (
      !usageEnabledPreference ||
      usageRuntimeOwnerUid === null ||
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      document.visibilityState !== "visible" ||
      typeof document.hasFocus !== "function" ||
      !document.hasFocus()
    ) {
      return false;
    }
    return nowMonotonic - usageLastActivityMonotonic <= USAGE_INACTIVITY_MS;
  }

  async function runUsageHeartbeat(nowMonotonic = usageMonotonicNow()) {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) return false;
    const owner = determineCurrentUid();
    if (!owner.ok || owner.uid !== usageRuntimeOwnerUid) {
      stopUsageTracking(false);
      usageRuntimeOwnerUid = null;
      usageState = null;
      return false;
    }
    if (!(await ensureUsageCurrentDay()) || !usageEnabledPreference ||
        owner.uid !== usageRuntimeOwnerUid || !isCurrentOwner(owner.uid) ||
        usagePreviewOwnerUid === owner.uid) return false;
    if (usageLastHeartbeatMonotonic === null) {
      usageLastHeartbeatMonotonic = nowMonotonic;
      return false;
    }
    const elapsedMilliseconds = Math.max(
      0,
      nowMonotonic - usageLastHeartbeatMonotonic
    );
    usageLastHeartbeatMonotonic = nowMonotonic;
    if (!usageDocumentIsActive(nowMonotonic)) return false;
    const addedSeconds =
      Math.min(elapsedMilliseconds, USAGE_MAX_HEARTBEAT_GAP_MS) / 1000;
    if (addedSeconds <= 0) return false;
    usageState.currentDay.activeSeconds = Math.min(
      86400,
      usageState.currentDay.activeSeconds + addedSeconds
    );
    usageSessionActiveSeconds += addedSeconds;
    usagePending.activeSeconds += addedSeconds;
    syncUsageCorner();
    return true;
  }

  function scheduleUsageHeartbeat() {
    if (usageHeartbeatTimer !== null || !usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    usageHeartbeatTimer = setTimeout(async () => {
      usageHeartbeatTimer = null;
      await runUsageHeartbeat();
      scheduleUsageHeartbeat();
    }, USAGE_HEARTBEAT_MS);
  }

  function scheduleUsageFlush() {
    if (usageFlushTimer !== null || !usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    usageFlushTimer = setTimeout(async () => {
      usageFlushTimer = null;
      await flushUsageState();
      scheduleUsageFlush();
    }, USAGE_FLUSH_MS);
  }

  function handleUsageVisibilityChange() {
    if (document.visibilityState !== "visible") void flushUsageState();
  }

  function handleUsagePageHide() {
    void flushUsageState();
  }

  function installUsageActivityListeners() {
    if (usageListenersInstalled) return;
    for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      document.addEventListener(type, noteUsageActivity, {
        passive: type === "wheel" || type === "touchstart",
      });
    }
    window.addEventListener("scroll", noteUsageActivity, { passive: true });
    document.addEventListener(
      "visibilitychange",
      handleUsageVisibilityChange
    );
    window.addEventListener("pagehide", handleUsagePageHide);
    usageListenersInstalled = true;
  }

  function removeUsageActivityListeners() {
    if (!usageListenersInstalled) return;
    for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      document.removeEventListener(type, noteUsageActivity);
    }
    window.removeEventListener("scroll", noteUsageActivity);
    document.removeEventListener(
      "visibilitychange",
      handleUsageVisibilityChange
    );
    window.removeEventListener("pagehide", handleUsagePageHide);
    usageListenersInstalled = false;
  }

  function startUsageTracking(fromUserAction = false) {
    if (!usageEnabledPreference) return { ok: false, reason: "DISABLED" };
    const owner = determineCurrentUid();
    if (!owner.ok) return owner;
    if (pageLockManager() === null) {
      return { ok: false, failureKind: "STATE_LOCK_UNAVAILABLE" };
    }
    if (usageRuntimeOwnerUid === owner.uid && usageState !== null) {
      installUsageActivityListeners();
      installUsageFeedTrackingForRoute();
      scheduleUsageHeartbeat();
      scheduleUsageFlush();
      syncUsageCorner();
      if (fromUserAction) noteUsageActivity();
      return { ok: true };
    }
    const generation = readUsageGeneration(owner.uid);
    if (generation === null) return { ok: false, failureKind: "STORAGE_ERROR" };
    const loaded = loadUsageState(owner.uid);
    if (!loaded.ok) return loaded;
    usageGeneration = generation;
    usageRuntimeOwnerUid = owner.uid;
    usageState = loaded.state;
    usagePending = { activeSeconds: 0, postIds: new Set() };
    usageLastHeartbeatMonotonic = usageMonotonicNow();
    usageLastActivityMonotonic = Number.NEGATIVE_INFINITY;
    if (usageSessionOwnerUid !== owner.uid) {
      usageSessionOwnerUid = owner.uid;
      usageSessionActiveSeconds = 0;
      usageSessionPostIds = new Set();
    }
    installUsageActivityListeners();
    installUsageFeedTrackingForRoute();
    scheduleUsageHeartbeat();
    scheduleUsageFlush();
    if (fromUserAction) noteUsageActivity();
    syncUsageCorner();
    return { ok: true };
  }

  function stopUsageTracking(flushPending = true) {
    if (usageHeartbeatTimer !== null) clearTimeout(usageHeartbeatTimer);
    if (usageFlushTimer !== null) clearTimeout(usageFlushTimer);
    usageHeartbeatTimer = null;
    usageFlushTimer = null;
    removeUsageActivityListeners();
    teardownUsageFeedTracking();
    removeUsageCorner();
    usageLastHeartbeatMonotonic = null;
    usageLastActivityMonotonic = Number.NEGATIVE_INFINITY;
    if (flushPending) void flushUsageState();
  }

  function handleUsageRouteChange() {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    void flushUsageState();
    installUsageFeedTrackingForRoute();
  }

  function latestFeedWasNormalizedInThisTab() {
    try {
      return (
        typeof sessionStorage !== "undefined" &&
        sessionStorage.getItem(LATEST_FEED_SESSION_MARKER) === "1"
      );
    } catch (_) {
      // An unavailable session boundary must disable automatic navigation.
      return true;
    }
  }

  function markLatestFeedNormalizedInThisTab() {
    try {
      if (typeof sessionStorage === "undefined") return false;
      sessionStorage.setItem(LATEST_FEED_SESSION_MARKER, "1");
      return sessionStorage.getItem(LATEST_FEED_SESSION_MARKER) === "1";
    } catch (_) {
      return false;
    }
  }

  function maybeNormalizeHomeToLatest() {
    if (!isCanonicalWeiboHome()) {
      latestFeedNavigationPending = false;
      return false;
    }
    if (
      !preferLatestFeed ||
      latestFeedNavigationPending ||
      latestFeedWasNormalizedInThisTab()
    ) {
      return false;
    }
    const target = resolveLatestFeedUrl();
    if (target === null || typeof location.assign !== "function") return false;
    const current =
      typeof location.href === "string"
        ? location.href
        : location.origin + location.pathname;
    if (current === target) return false;
    if (!markLatestFeedNormalizedInThisTab()) return false;
    latestFeedNavigationPending = true;
    try {
      location.assign(target);
      return true;
    } catch (_) {
      latestFeedNavigationPending = false;
      return false;
    }
  }

  function syncPageRouteFeatures() {
    syncRelationshipOwner();
    maybeNormalizeHomeToLatest();
    syncSidebarCards();
    installLatestFeedRecommendationFilter();
    ensureProfileExtras();
    ensureProfileFriendNotes();
    handleUsageRouteChange();
  }

  function schedulePageRouteSync() {
    if (pageRouteSyncScheduled) return;
    pageRouteSyncScheduled = true;
    setTimeout(() => {
      pageRouteSyncScheduled = false;
      syncPageRouteFeatures();
    }, 0);
  }

  function installPageRouteHook() {
    if (
      pageRouteHookInstalled ||
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN
    ) {
      return;
    }
    let routeWindow;
    let routeHistory;
    try {
      routeWindow =
        typeof unsafeWindow !== "undefined" && unsafeWindow
          ? unsafeWindow
          : window;
      routeHistory = routeWindow.history;
    } catch (_) {
      return;
    }
    pageRouteHookInstalled = true;
    for (const method of ["pushState", "replaceState"]) {
      try {
        const original = routeHistory?.[method];
        if (typeof original !== "function") continue;
        routeHistory[method] = function (...args) {
          const result = original.apply(this, args);
          schedulePageRouteSync();
          return result;
        };
      } catch (_) {
        // A host can freeze either method. Keep the other hook and popstate.
      }
    }
    if (typeof routeWindow.addEventListener === "function") {
      routeWindow.addEventListener("popstate", schedulePageRouteSync);
    }
  }
