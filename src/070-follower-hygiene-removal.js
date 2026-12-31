
  const FOLLOWER_HYGIENE_PAGE_SIZE = 50;
  // A Toolkit product safety limit on one deliberate manual batch, not a claim
  // about any Weibo server rate limit. A selection may be built up across
  // several reviewed pages; two hundred sequential writes spaced by
  // FOLLOWER_BATCH_REMOVE_DELAY_MS mean about ten minutes of inter-write
  // pauses, which the execution-phase progress and stop control are built for.
  const FOLLOWER_BATCH_MAX_SELECTION = 200;
  const FOLLOWER_BATCH_REMOVE_DELAY_MS = 3000;
  const FOLLOWER_BATCH_STALL_HINT_MS = 20000;

  function normalizeHygieneThreshold(value) {
    if (value === null || typeof value === "undefined" || value === "") {
      return null;
    }
    return normalizeNonNegativeInteger(value);
  }

  function normalizeHygieneDate(value) {
    // Date.parse accepts year zero, but a native date input would clear it.
    if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
      return null;
    }
    const timestamp = Date.parse(value + "T00:00:00.000Z");
    if (!Number.isFinite(timestamp)) return null;
    return new Date(timestamp).toISOString().slice(0, 10) === value
      ? value
      : null;
  }

  // UI-only grouping of the raw 关注来源 string. It never rewrites what the
  // Snapshot stored: cards keep showing the exact API string, and this table is
  // consulted only when filtering and when naming a match reason.
  //
  // Rules are deliberately narrow and explicit, derived from the source strings
  // actually observed in this repository's fixtures and probes
  // (兴趣推荐, 微博推荐, 搜索, HUAWEI Mate 40 Pro, 普通来源, 来源, 另一来源, 空值):
  //   RECOMMENDATION  exact 兴趣推荐/微博推荐/好友推荐, or a value ending in 推荐
  //   PROFILE         exact 个人主页/主页/他人主页
  //   SEARCH          exact 搜索/微博搜索/搜索结果, or a value ending in 搜索
  //   OTHER           any other known, non-empty value, device and client names
  //                   among them: the card already shows the exact string, so a
  //                   separate phone-client category earned nothing
  //   UNKNOWN         no source metadata at all (null/empty/blank)
  const FOLLOWER_SOURCE_UNKNOWN = "UNKNOWN";
  const FOLLOWER_SOURCE_CATEGORIES = Object.freeze([
    // Grouped labels only: the rule set covers every recommendation source, so
    // the category is 推荐 rather than the narrower 兴趣推荐.
    Object.freeze({ key: "RECOMMENDATION", label: "推荐" }),
    Object.freeze({ key: "PROFILE", label: "个人主页" }),
    Object.freeze({ key: "SEARCH", label: "搜索" }),
    Object.freeze({ key: "OTHER", label: "其他来源" }),
    Object.freeze({ key: FOLLOWER_SOURCE_UNKNOWN, label: "来源未知" }),
  ]);
  const FOLLOWER_SOURCE_CATEGORY_KEYS = Object.freeze(
    FOLLOWER_SOURCE_CATEGORIES.map((category) => category.key)
  );
  const FOLLOWER_SOURCE_RECOMMENDATION_ALIASES = Object.freeze([
    "兴趣推荐",
    "微博推荐",
    "好友推荐",
  ]);
  const FOLLOWER_SOURCE_PROFILE_ALIASES = Object.freeze([
    "个人主页",
    "主页",
    "他人主页",
  ]);
  const FOLLOWER_SOURCE_SEARCH_ALIASES = Object.freeze([
    "搜索",
    "微博搜索",
    "搜索结果",
  ]);

  function followerSourceCategoryLabel(key) {
    const category = FOLLOWER_SOURCE_CATEGORIES.find(
      (candidate) => candidate.key === key
    );
    return category ? category.label : key;
  }

  function classifyFollowerSource(sourceText) {
    const value = typeof sourceText === "string" ? sourceText.trim() : "";
    if (value === "") return FOLLOWER_SOURCE_UNKNOWN;
    if (
      FOLLOWER_SOURCE_RECOMMENDATION_ALIASES.includes(value) ||
      value.endsWith("推荐")
    ) {
      return "RECOMMENDATION";
    }
    if (FOLLOWER_SOURCE_PROFILE_ALIASES.includes(value)) return "PROFILE";
    if (
      FOLLOWER_SOURCE_SEARCH_ALIASES.includes(value) ||
      value.endsWith("搜索")
    ) {
      return "SEARCH";
    }
    return "OTHER";
  }

  function normalizeHygieneSourceCategories(raw) {
    if (!Array.isArray(raw)) return [];
    const selected = [];
    for (const key of FOLLOWER_SOURCE_CATEGORY_KEYS) {
      if (raw.includes(key)) selected.push(key);
    }
    return selected;
  }

  function normalizeHygieneFilters(raw) {
    const query = typeof raw.query === "string" ? raw.query.trim() : "";
    const noteMode =
      raw.noteMode === "WITH_NOTE" || raw.noteMode === "WITHOUT_NOTE"
        ? raw.noteMode
        : "ALL";
    const noteTag = typeof raw.noteTag === "string" ? raw.noteTag.trim() : "";
    const statusesMax = normalizeHygieneThreshold(raw.statusesMax);
    const statusesMin = normalizeHygieneThreshold(raw.statusesMin);
    const followersMax = normalizeHygieneThreshold(raw.followersMax);
    const followersMin = normalizeHygieneThreshold(raw.followersMin);
    const friendsMax = normalizeHygieneThreshold(raw.friendsMax);
    const createdAfter = normalizeHygieneDate(raw.createdAfter);
    const createdBefore = normalizeHygieneDate(raw.createdBefore);
    const filters = {
      mode: raw.mode === "ANY" ? "ANY" : "ALL",
      query,
      noteMode,
      noteTag,
      ownerNotFollowing: raw.ownerNotFollowing === true,
      statusesMax,
      statusesMin,
      followersMax,
      followersMin,
      friendsMax,
      createdAfter,
      createdBefore,
      unverified: raw.unverified === true,
      // The whole source group is one criterion: the selected categories are
      // OR-ed with each other, and that single outcome then takes part in the
      // global ALL/ANY combination.
      sourceCategories: normalizeHygieneSourceCategories(raw.sourceCategories),
    };
    filters.activeCount =
      Number(filters.query !== "") +
      Number(filters.noteMode !== "ALL") +
      Number(filters.noteTag !== "") +
      Number(filters.ownerNotFollowing) +
      Number(filters.statusesMax !== null) +
      Number(filters.statusesMin !== null) +
      Number(filters.followersMax !== null) +
      Number(filters.followersMin !== null) +
      Number(filters.friendsMax !== null) +
      Number(filters.createdAfter !== null) +
      Number(filters.createdBefore !== null) +
      Number(filters.unverified) +
      Number(filters.sourceCategories.length > 0);
    return filters;
  }

  function followerCreatedDate(record) {
    if (typeof record.createdAt !== "string") return null;
    const timestamp = Date.parse(record.createdAt);
    if (!Number.isFinite(timestamp)) return null;
    return formatDate(timestamp);
  }

  function getHygieneMatchReasons(record, filters, notesByUid = null) {
    const reasons = [];
    const noteRecord =
      notesByUid !== null && hasOwn(notesByUid, record.uid)
        ? notesByUid[record.uid]
        : null;
    if (filters.query !== "") {
      const needle = filters.query.toLowerCase();
      const category = classifyFollowerSource(record.sourceText);
      const haystack = [
        record.screenName || "",
        record.uid || "",
        record.sourceText || "",
        followerSourceCategoryLabel(category),
      ]
        .join("\n")
        .toLowerCase();
      const noteMatched =
        noteRecord !== null && friendNoteMatchesSearchText(noteRecord, needle);
      if (haystack.includes(needle) || noteMatched) {
        reasons.push("关键词匹配 " + filters.query);
      }
    }
    if (filters.noteMode === "WITH_NOTE" && noteRecord !== null) {
      reasons.push("有友人档案");
    } else if (
      filters.noteMode === "WITHOUT_NOTE" &&
      notesByUid !== null &&
      noteRecord === null
    ) {
      reasons.push("无友人档案");
    }
    if (
      filters.noteTag !== "" &&
      noteRecord !== null &&
      Array.isArray(noteRecord.tags) &&
      noteRecord.tags.includes(filters.noteTag)
    ) {
      reasons.push("友人标签 " + filters.noteTag);
    }
    if (filters.ownerNotFollowing && record.ownerFollowing === false) {
      reasons.push("未关注 TA");
    }
    if (
      filters.statusesMax !== null &&
      record.statusesCount !== null &&
      record.statusesCount <= filters.statusesMax
    ) {
      reasons.push("API显示公开微博数 ≤ " + String(filters.statusesMax));
    }
    if (
      filters.statusesMin !== null &&
      record.statusesCount !== null &&
      record.statusesCount >= filters.statusesMin
    ) {
      reasons.push("API显示公开微博数 ≥ " + String(filters.statusesMin));
    }
    if (
      filters.followersMax !== null &&
      record.followersCount !== null &&
      record.followersCount <= filters.followersMax
    ) {
      reasons.push("API显示粉丝数 ≤ " + String(filters.followersMax));
    }
    if (
      filters.followersMin !== null &&
      record.followersCount !== null &&
      record.followersCount >= filters.followersMin
    ) {
      reasons.push("API显示粉丝数 ≥ " + String(filters.followersMin));
    }
    if (
      filters.friendsMax !== null &&
      record.friendsCount !== null &&
      record.friendsCount <= filters.friendsMax
    ) {
      reasons.push("API显示关注数 ≤ " + String(filters.friendsMax));
    }
    const createdDate = followerCreatedDate(record);
    if (
      filters.createdAfter !== null &&
      createdDate !== null &&
      createdDate > filters.createdAfter
    ) {
      reasons.push("注册时间晚于 " + filters.createdAfter);
    }
    if (
      filters.createdBefore !== null &&
      createdDate !== null &&
      createdDate < filters.createdBefore
    ) {
      reasons.push("注册时间早于 " + filters.createdBefore);
    }
    if (filters.unverified && record.verified === false) {
      reasons.push("API显示为未认证");
    }
    if (filters.sourceCategories.length > 0) {
      const category = classifyFollowerSource(record.sourceText);
      if (filters.sourceCategories.includes(category)) {
        // Exactly one reason for the whole group, so ALL keeps counting one
        // criterion per selected condition.
        reasons.push(
          category === FOLLOWER_SOURCE_UNKNOWN
            ? "来源未知"
            : "来源 " + followerSourceCategoryLabel(category)
        );
      }
    }
    return reasons;
  }

  function recordMatchesHygieneFilters(record, filters, notesByUid = null) {
    if (filters.activeCount === 0) return false;
    const reasons = getHygieneMatchReasons(record, filters, notesByUid);
    return filters.mode === "ANY"
      ? reasons.length > 0
      : reasons.length === filters.activeCount;
  }

  function filterFollowerSnapshot(snapshot, rawFilters, notesByUid = null) {
    const filters = normalizeHygieneFilters(rawFilters);
    if (filters.activeCount === 0) {
      return { filters, matches: [] };
    }
    const matches = [];
    for (const record of snapshot.records) {
      const reasons = getHygieneMatchReasons(record, filters, notesByUid);
      const matched =
        filters.mode === "ANY"
          ? reasons.length > 0
          : reasons.length === filters.activeCount;
      if (matched) matches.push({ record, reasons });
    }
    return { filters, matches };
  }

  function paginateFollowerHygieneMatches(matches, requestedPage) {
    const totalResults = matches.length;
    const totalPages =
      totalResults === 0
        ? 0
        : Math.ceil(totalResults / FOLLOWER_HYGIENE_PAGE_SIZE);
    const normalizedRequestedPage =
      Number.isSafeInteger(requestedPage) && requestedPage > 0
        ? requestedPage
        : 1;
    const page =
      totalPages === 0
        ? 1
        : Math.min(normalizedRequestedPage, totalPages);
    const start = (page - 1) * FOLLOWER_HYGIENE_PAGE_SIZE;
    return {
      totalResults,
      totalPages,
      page,
      records:
        totalPages === 0
          ? []
          : matches.slice(start, start + FOLLOWER_HYGIENE_PAGE_SIZE),
      hasPrevious: totalPages > 0 && page > 1,
      hasNext: totalPages > 0 && page < totalPages,
    };
  }

  function hygieneFact(value, formatter) {
    if (value === null || typeof value === "undefined") return "未知";
    return typeof formatter === "function" ? formatter(value) : String(value);
  }

  // Same facts as before, one wrapping line. Unknown stays unknown: a missing
  // count is never rendered as 0 and a missing flag is never rendered as false.
  function hygieneFactLine(record) {
    return [
      "公开微博 " + hygieneFact(record.statusesCount),
      "粉丝 " + hygieneFact(record.followersCount),
      "关注 " + hygieneFact(record.friendsCount),
      "注册 " +
        hygieneFact(record.createdAt, (value) => formatDate(value)),
      "认证 " +
        hygieneFact(record.verified, (value) => (value ? "是" : "否")),
      "来源 " +
        hygieneFact(record.sourceText === "" ? null : record.sourceText),
    ].join(" · ");
  }

  function readWeiboXsrfToken() {
    try {
      const match = document.cookie.match(
        /(?:^|;\s*)XSRF-TOKEN=([^;]*)/
      );
      if (!match) return null;
      const token = decodeURIComponent(match[1]);
      return token !== "" ? token : null;
    } catch (_) {
      return null;
    }
  }

  function normalizeWeiboVersionHeader(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const normalized = String(value).trim();
    return normalized === "" ? null : normalized;
  }

  function resolveFollowerRemovalSecurityContext() {
    const xsrfToken = readWeiboXsrfToken();
    let clientVersion = null;
    let serverVersion = null;
    try {
      if (typeof unsafeWindow !== "undefined" && unsafeWindow.$VERSION) {
        clientVersion = normalizeWeiboVersionHeader(
          unsafeWindow.$VERSION.CLIENT
        );
        serverVersion = normalizeWeiboVersionHeader(
          unsafeWindow.$VERSION.SERVER
        );
      }
    } catch (_) {
      // Missing page-realm version metadata prevents the write.
    }
    if (
      xsrfToken === null ||
      clientVersion === null ||
      serverVersion === null
    ) {
      return {
        ok: false,
        failureKind: "REMOVAL_SECURITY_CONTEXT_UNAVAILABLE",
        requestSent: false,
      };
    }
    return { ok: true, xsrfToken, clientVersion, serverVersion };
  }

  function removalNoteUnchanged(ownerUid, uid, reviewedNotes) {
    const current = loadFriendNotesState(ownerUid);
    if (!current.ok || reviewedNotes === null) return !current.ok && reviewedNotes === null;
    // Check only the target. With the snapshot pinned, its note is the
    // remaining input to both the active filters and the protection warning.
    return friendNoteRecordToken(current.state.notes[uid] || null) ===
      friendNoteRecordToken(reviewedNotes[uid] || null);
  }

  async function removeSingleFollower(record, baseline, reviewedNotes, cancelSignal) {
    const uid = record.uid;
    const canonicalUid = normalizeStableUid(uid);
    if (canonicalUid === null || canonicalUid !== uid) {
      return {
        ok: false,
        failureKind: "REMOVAL_INVALID_UID",
        requestSent: false,
      };
    }
    const { ownerUid, latestSnapshot } = baseline.state;
    // A new snapshot must not clear the reservation while the POST is in
    // flight. The pacing delay between requests holds no storage/task lock.
    const result = await withRelationshipTaskLock(ownerUid, () =>
      removeFollowerUnderLock(record, baseline, reviewedNotes, cancelSignal)
    );
    if (result.failureKind === "UPDATE_ALREADY_RUNNING") {
      const pending = readFollowerRemovalGuard(ownerUid, latestSnapshot.capturedAt);
      return {
        ok: false, requestSent: false,
        failureKind: pending?.uids.has(uid) ? "REMOVAL_ALREADY_PENDING" : "REMOVAL_TASK_BUSY",
      };
    }
    if (result.failureKind === "ACCOUNT_CHANGED_DURING_SCAN") {
      return { ...result, failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL", requestSent: false };
    }
    return result;
  }

  async function removeFollowerUnderLock(record, baseline, reviewedNotes, cancelSignal) {
    const uid = record.uid;
    if (cancelSignal?.aborted) return { ok: false, failureKind: "REMOVAL_STOPPED", requestSent: false };
    const reserved = await setFollowerRemovalGuard(baseline, uid, true);
    if (!reserved.ok) {
      return {
        ok: false,
        failureKind: reserved.failureKind || "REMOVAL_GUARD_UNAVAILABLE",
        requestSent: false,
      };
    }
    // Check each item after the lock wait. A stop may cancel this read, but
    // must never abort a POST whose outcome would then be unknown.
    const session = cancelSignal?.aborted
      ? null
      : await verifySessionOwner(baseline.state.ownerUid, cancelSignal);
    let result;
    try {
      if (cancelSignal?.aborted) {
        result = { ok: false, failureKind: "REMOVAL_STOPPED", requestSent: false };
      } else if (!session.ok) {
        result = {
          ok: false, requestSent: false,
          failureKind: session.failureKind === "ACCOUNT_CHANGED_DURING_SCAN"
            ? session.failureKind : "SESSION_UNVERIFIED",
        };
      } else if (!removalNoteUnchanged(baseline.state.ownerUid, uid, reviewedNotes)) {
        result = { ok: false, failureKind: "REMOVAL_NOTE_CHANGED", requestSent: false };
      } else {
        result = await requestFollowerRemoval(uid, baseline.state);
      }
    } catch (error) {
      return {
        ok: false,
        failureKind: "REMOVAL_NETWORK_OUTCOME_UNKNOWN",
        requestSent: true,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    if (!result.ok && followerRemovalOutcomeIsUncertain(result)) return result;
    if (result.ok && !(await appendFollowerRemovalLog(baseline.state.ownerUid, record))) {
      result.logFailed = true;
    }
    if (result.confirmationFailed) return { ...result, guardReleaseFailed: true };
    const cleared = await setFollowerRemovalGuard(baseline, uid, false);
    return cleared.ok ? result : { ...result, guardReleaseFailed: true };
  }

  async function requestFollowerRemoval(canonicalUid, { ownerUid: expectedOwnerUid, latestSnapshot }) {
    const ownerBefore = determineCurrentUid();
    if (!ownerBefore.ok || ownerBefore.uid !== expectedOwnerUid) {
      return {
        ok: false,
        failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL",
        requestSent: false,
      };
    }
    const security = resolveFollowerRemovalSecurityContext();
    if (!security.ok) return security;

    const body = new URLSearchParams();
    body.set("uid", canonicalUid);
    let response;
    try {
      response = await fetch(
        new URL(FOLLOWER_REMOVE_ENDPOINT, location.origin).href,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
            "X-XSRF-TOKEN": security.xsrfToken,
            "client-version": security.clientVersion,
            "server-version": security.serverVersion,
          },
          body,
          cache: "no-store",
          redirect: "error",
        }
      );
    } catch (error) {
      return {
        ok: false,
        failureKind: "REMOVAL_NETWORK_OUTCOME_UNKNOWN",
        requestSent: true,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }

    const contentType = response.headers.get("content-type") || "";
    let responseBody;
    try {
      responseBody = await response.text();
    } catch (error) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    if (response.status !== 200 || !response.ok) {
      return {
        ok: false,
        failureKind: "REMOVAL_HTTP_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (
      !/(?:application|text)\/[^;]*json/i.test(contentType) ||
      looksLikeHtml(contentType, responseBody)
    ) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    let data;
    try {
      data = JSON.parse(responseBody);
    } catch (_) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (!isPlainObject(data) || !hasOwn(data, "ok")) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (typeof data.ok !== "number" || !Number.isFinite(data.ok)) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (data.ok <= 0) {
      return {
        ok: false,
        failureKind: "REMOVAL_API_FAILURE",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    const ownerAfter = determineCurrentUid();
    if (!ownerAfter.ok || ownerAfter.uid !== expectedOwnerUid) {
      return {
        ok: false,
        failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    // Direct evidence: this exact UID was sent, Weibo answered with a validated
    // numeric ok > 0, and the owner never changed. Recorded here so both the
    // single and the batch path share one definition of "confirmed success".
    // Keep the reservation if local reconciliation cannot be verified.
    const confirmed = await recordConfirmedFollowerRemoval(
      expectedOwnerUid,
      canonicalUid,
      Date.now(),
      Date.parse(latestSnapshot.capturedAt)
    );
    return {
      ok: true,
      confirmationFailed: !confirmed.ok,
      requestSent: true,
      httpStatus: response.status,
    };
  }

  function buildHygieneCheckbox(text) {
    const label = createElement("label", null, "wfr-hygiene-check");
    const input = createElement("input");
    input.type = "checkbox";
    label.append(input, createElement("span", text));
    return { label, input };
  }

  // Order of the filtered results. It decides which accounts "fill" takes
  // first, so unknown values always sort last instead of counting as zero.
  const FOLLOWER_HYGIENE_SORTS = Object.freeze([
    ["SNAPSHOT", "快照顺序"],
    ["FOLLOWERS_ASC", "粉丝数从少到多"],
    ["FOLLOWERS_DESC", "粉丝数从多到少"],
    ["STATUSES_ASC", "公开微博数从少到多"],
    ["STATUSES_DESC", "公开微博数从多到少"],
    ["CREATED_DESC", "注册时间从新到旧"],
    ["CREATED_ASC", "注册时间从旧到新"],
  ]);

  function sortHygieneMatches(matches, sort) {
    let key = null;
    if (sort === "FOLLOWERS_ASC") key = (record) => record.followersCount;
    else if (sort === "FOLLOWERS_DESC") {
      key = (record) =>
        record.followersCount === null ? null : -record.followersCount;
    } else if (sort === "STATUSES_ASC") key = (record) => record.statusesCount;
    else if (sort === "STATUSES_DESC") {
      key = (record) =>
        record.statusesCount === null ? null : -record.statusesCount;
    } else if (sort === "CREATED_ASC" || sort === "CREATED_DESC") {
      const sign = sort === "CREATED_ASC" ? 1 : -1;
      key = (record) =>
        record.createdAt === null ? null : sign * Date.parse(record.createdAt);
    }
    if (key === null) return matches;
    return matches
      .map((match, index) => ({ match, index, value: key(match.record) }))
      .sort((left, right) => {
        if (left.value === null || right.value === null) {
          if (left.value === right.value) return left.index - right.index;
          return left.value === null ? 1 : -1;
        }
        return left.value - right.value || left.index - right.index;
      })
      .map((entry) => entry.match);
  }

  // A local record of the accounts this Toolkit removed. Removal cannot be
  // undone, so this is the only place to look up afterwards who went and when.
  // Backup v4 includes the most recent entries stored for this account.
  const FOLLOWER_REMOVAL_LOG_PREFIX = "weiboToolkit.followerRemovalLog.v1.";
  const FOLLOWER_REMOVAL_LOG_LIMIT = 5000;

  function followerRemovalLogStorageKey(ownerUid) {
    return FOLLOWER_REMOVAL_LOG_PREFIX + ownerUid;
  }

  async function withFollowerRemovalLogLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      "weibo-toolkit-follower-removal-log-" + ownerUid,
      transaction
    );
  }

  function isValidFollowerRemovalLogEntry(entry) {
    return Boolean(
      isPlainObject(entry) &&
        typeof entry.uid === "string" &&
        normalizeStableUid(entry.uid) === entry.uid &&
        (entry.screenName === null || typeof entry.screenName === "string") &&
        typeof entry.removedAt === "string" &&
        Number.isFinite(Date.parse(entry.removedAt))
    );
  }

  function isValidFollowerRemovalLogState(value, expectedOwnerUid) {
    return Boolean(
      isPlainObject(value) &&
        value.schemaVersion === 1 &&
        value.ownerUid === expectedOwnerUid &&
        Array.isArray(value.entries) &&
        value.entries.length <= FOLLOWER_REMOVAL_LOG_LIMIT &&
        value.entries.every(isValidFollowerRemovalLogEntry)
    );
  }

  function loadFollowerRemovalLogForBackup(ownerUid) {
    try {
      const raw = GM_getValue(followerRemovalLogStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") {
        return { ok: true, state: null, raw: null };
      }
      if (typeof raw !== "string") {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
        };
      }
      const parsed = JSON.parse(raw);
      if (!isValidFollowerRemovalLogState(parsed, ownerUid)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
        };
      }
      return { ok: true, state: parsed, raw };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // An unreadable log is reported as such. It is never treated as empty: the
  // next removal would then replace whatever is stored with a one-line log.
  function loadFollowerRemovalLog(ownerUid) {
    try {
      const raw = GM_getValue(followerRemovalLogStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") return { ok: true, entries: [] };
      if (typeof raw !== "string") return { ok: false };
      const parsed = JSON.parse(raw);
      if (
        !isPlainObject(parsed) ||
        parsed.schemaVersion !== 1 ||
        parsed.ownerUid !== ownerUid ||
        !Array.isArray(parsed.entries) ||
        !parsed.entries.every(isValidFollowerRemovalLogEntry)
      ) {
        return { ok: false };
      }
      return { ok: true, entries: parsed.entries };
    } catch (_) {
      return { ok: false };
    }
  }

  // Appends one confirmed removal. Tabs may remove at the same time, so the
  // stored list is read and written inside one lock. A failure here never
  // changes the outcome of the removal itself; it only means no log line.
  async function appendFollowerRemovalLog(ownerUid, record) {
    const entry = {
      uid: record.uid,
      screenName: typeof record.screenName === "string" ? record.screenName : null,
      removedAt: new Date().toISOString(),
    };
    if (!isValidFollowerRemovalLogEntry(entry)) return false;
    const result = await withExclusiveStateLock(
      "weibo-toolkit-follower-removal-log-" + ownerUid,
      async () => {
        const loaded = loadFollowerRemovalLog(ownerUid);
        if (!loaded.ok) return false;
        const entries = [...loaded.entries, entry].slice(-FOLLOWER_REMOVAL_LOG_LIMIT);
        const serialized = JSON.stringify({ schemaVersion: 1, ownerUid, entries });
        const key = FOLLOWER_REMOVAL_LOG_PREFIX + ownerUid;
        GM_setValue(key, serialized);
        return GM_getValue(key, null) === serialized;
      }
    );
    return result === true;
  }

  function buildFollowerRemovalLogCsv(entries) {
    const rows = [
      ["移除时间", "UID", "昵称"],
      ...entries.map((entry) => [entry.removedAt, entry.uid, entry.screenName || ""]),
    ];
    const body = rows.map((row) => row.map(csvField).join(",")).join("\r\n");
    return `${UTF8_BOM}${body}\r\n`;
  }

  const FOLLOWER_REMOVAL_LOG_PAGE_SIZE = 100;

  function showFollowerRemovalLog(viewState) {
    const owner = determineCurrentUid();
    if (!owner.ok) {
      showFollowerFailure(owner);
      return;
    }
    if (isPlainObject(viewState) && viewState.ownerUid !== owner.uid) return showToolkitHome();
    if (deferRelationshipView(owner.uid, () => showFollowerRemovalLog(viewState))) return;
    const view = isPlainObject(viewState)
      ? {
          query: typeof viewState.query === "string" ? viewState.query : "",
          shown:
            typeof viewState.shown === "number" &&
            Number.isFinite(viewState.shown) &&
            viewState.shown >= FOLLOWER_REMOVAL_LOG_PAGE_SIZE
              ? viewState.shown
              : FOLLOWER_REMOVAL_LOG_PAGE_SIZE,
          scrollTop:
            typeof viewState.scrollTop === "number" &&
            Number.isFinite(viewState.scrollTop)
              ? viewState.scrollTop
              : 0,
          onBack:
            typeof viewState.onBack === "function"
              ? viewState.onBack
              : showFollowerHygiene,
        }
      : {
          query: "",
          shown: FOLLOWER_REMOVAL_LOG_PAGE_SIZE,
          scrollTop: 0,
          onBack: showFollowerHygiene,
        };
    const body = showPanel("移除记录", ownerBackAction(owner.uid, view.onBack));
    watchRelationshipPanel(body, owner.uid, () => showFollowerRemovalLog({ ...view, ownerUid: owner.uid }), true);
    body.append(
      createElement(
        "p",
        "只记录通过 Toolkit 成功移除的粉丝，保存在当前浏览器，并随完整备份导出。最多保留最近 " +
          String(FOLLOWER_REMOVAL_LOG_LIMIT) +
          " 条。",
        "wfr-muted"
      )
    );
    const loaded = loadFollowerRemovalLog(owner.uid);
    if (!loaded.ok) {
      body.append(createElement("p", "移除记录无法读取。", "wfr-error"));
      return;
    }
    const newestFirst = loaded.entries.slice().reverse();
    addLine(body, "记录数", newestFirst.length);
    if (newestFirst.length === 0) {
      body.append(createElement("p", "还没有移除记录。", "wfr-muted wfr-empty"));
      return;
    }
    const actions = createElement("div", null, "wfr-actions");
    const exportButton = createElement("button", null, "wfr-button");
    exportButton.type = "button";
    const exportStatus = createElement("p", "", "wfr-muted wfr-hygiene-preset-status");
    exportStatus.setAttribute("role", "status");
    exportStatus.setAttribute("aria-live", "polite");
    exportButton.addEventListener("click", () => {
      if (!canExportList(owner.uid, exportStatus)) return;
      try {
        downloadFile(
          buildFollowerRemovalLogCsv(matching),
          "weibo-toolkit-removed-followers-" + owner.uid + ".csv",
          "text/csv;charset=utf-8"
        );
        exportStatus.textContent = "已请求浏览器下载。文件是明文，包含账号昵称和 UID。";
      } catch (_) {
        exportStatus.textContent = "导出未能完成。";
      }
    });
    actions.append(exportButton);

    const search = createElement("input", null, "wfr-search");
    search.type = "search";
    search.placeholder = "搜索昵称或 UID";
    search.setAttribute("aria-label", "搜索移除记录");
    search.value = view.query;
    const summary = createElement("p", "", "wfr-muted");
    summary.setAttribute("role", "status");
    summary.setAttribute("aria-live", "polite");
    const list = createElement("div", null, "wfr-event-list");
    const moreActions = createElement("div", null, "wfr-actions");
    const moreButton = createElement("button", "加载更多", "wfr-button");
    moreButton.type = "button";
    moreActions.append(moreButton);
    body.append(search, summary, actions, exportStatus, list, moreActions);

    const notesLoaded = loadFriendNotesState(owner.uid);
    const notedUids = notesLoaded.ok ? notesLoaded.state.notes : null;
    let matching = newestFirst;
    let shown = 0;
    watchRelationshipPanel(body, owner.uid, () => showFollowerRemovalLog({
      ...view, ownerUid: owner.uid, query: search.value, shown, scrollTop: body.scrollTop,
    }), true);
    function renderMore(batchSize = FOLLOWER_REMOVAL_LOG_PAGE_SIZE) {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      const next = matching.slice(shown, shown + batchSize);
      for (const entry of next) {
        const item = createElement("article", null, "wfr-event");
        item.append(createElement("h3", entry.screenName || "未知"));
        addLine(item, "时间", formatTime(entry.removedAt));
        addLine(item, "UID", entry.uid);
        const cardActions = createElement("div", null, "wfr-actions");
        cardActions.append(createFriendNoteProfileLink(entry.uid));
        if (notedUids !== null) {
          const noteButton = createElement(
            "button",
            hasOwn(notedUids, entry.uid) ? "友人档案" : "写档案",
            "wfr-button"
          );
          noteButton.type = "button";
          noteButton.addEventListener("click", () => {
            const savedView = {
              ownerUid: owner.uid,
              query: String(search.value || ""),
              shown: Math.max(FOLLOWER_REMOVAL_LOG_PAGE_SIZE, shown),
              scrollTop: Number(body.scrollTop) || 0,
              onBack: view.onBack,
            };
            showFriendNoteDetail(owner.uid, entry.uid, null, () =>
              showFollowerRemovalLog(savedView)
            );
          });
          cardActions.append(noteButton);
        }
        item.append(cardActions);
        list.append(item);
      }
      shown += next.length;
      const remaining = matching.length - shown;
      moreActions.hidden = remaining <= 0;
      moreButton.textContent = "加载更多（还有 " + String(remaining) + " 条）";
    }
    function renderList(initialLimit = FOLLOWER_REMOVAL_LOG_PAGE_SIZE) {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      clearNode(list);
      const needle = String(search.value || "").trim().toLowerCase();
      matching =
        needle === ""
          ? newestFirst
          : newestFirst.filter(
              (entry) =>
                entry.uid.includes(needle) ||
                (entry.screenName || "").toLowerCase().includes(needle)
            );
      shown = 0;
      exportStatus.textContent = "";
      exportButton.disabled = matching.length === 0;
      exportButton.textContent = needle === ""
        ? `导出全部 ${matching.length} 条（CSV）`
        : `导出匹配的 ${matching.length} 条（CSV）`;
      summary.textContent =
        needle === ""
          ? "共 " + String(newestFirst.length) + " 条移除记录"
          : "共 " +
            String(newestFirst.length) +
            " 条移除记录，匹配 " +
            String(matching.length) +
            " 条";
      if (matching.length === 0) {
        list.append(createElement("p", "没有匹配的记录。", "wfr-muted wfr-empty"));
        moreActions.hidden = true;
        return;
      }
      renderMore(initialLimit);
    }
    onCommittedInput(search, () => renderList());
    bindLoadMore(moreButton, list, renderMore, "a");
    renderList(view.shown);
    if (view.scrollTop > 0) body.scrollTop = view.scrollTop;
  }

  // Backup v4 covers saved filter sets per account. Every stored set goes
  // through normalizeHygieneFilters again.
  const FOLLOWER_HYGIENE_PRESETS_PREFIX =
    "weiboToolkit.followerHygienePresets.v1.";
  const FOLLOWER_HYGIENE_PRESET_LIMIT = 8;
  const FOLLOWER_HYGIENE_PRESET_NAME_MAX = 20;

  function hygienePresetFilters(raw) {
    const filters = normalizeHygieneFilters(isPlainObject(raw) ? raw : {});
    delete filters.activeCount;
    return filters;
  }

  function validPresetBounds(filters) {
    return isPlainObject(filters) &&
      ["statusesMax", "statusesMin", "followersMax", "followersMin", "friendsMax"].every((key) => {
        const value = filters[key];
        return value == null || value === "" || normalizeHygieneThreshold(value) !== null;
      }) &&
      ["createdAfter", "createdBefore"].every((key) => {
        const value = filters[key];
        return value == null || value === "" || normalizeHygieneDate(value) !== null;
      });
  }

  function loadHygienePresets(ownerUid) {
    try {
      const raw = GM_getValue(FOLLOWER_HYGIENE_PRESETS_PREFIX + ownerUid, null);
      if (typeof raw !== "string") return [];
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed) || !Array.isArray(parsed.presets)) return [];
      const presets = [];
      for (const entry of parsed.presets) {
        if (
          !isPlainObject(entry) ||
          typeof entry.name !== "string" ||
          entry.name.trim() === "" ||
          entry.name.length > FOLLOWER_HYGIENE_PRESET_NAME_MAX ||
          presets.some((preset) => preset.name === entry.name)
        ) {
          continue;
        }
        presets.push({
          name: entry.name,
          filters: hygienePresetFilters(entry.filters),
          invalidBounds: !validPresetBounds(entry.filters),
        });
        if (presets.length >= FOLLOWER_HYGIENE_PRESET_LIMIT) break;
      }
      return presets;
    } catch (_) {
      return [];
    }
  }

  // Two tabs may edit the list. Every change is one read-modify-write of the
  // stored list under this lock, so a tab never writes back the list it read
  // when its panel was opened. Returns null when no lock can be had.
  async function withHygienePresetsLock(ownerUid, transaction) {
    const result = await withExclusiveStateLock(
      "weibo-toolkit-follower-hygiene-presets-" + ownerUid,
      transaction
    );
    if (
      isPlainObject(result) &&
      result.ok === false &&
      result.failureKind === "STATE_LOCK_UNAVAILABLE"
    ) {
      return null;
    }
    return result;
  }

  function saveHygienePresets(ownerUid, presets) {
    try {
      const serialized = JSON.stringify({ schemaVersion: 1, presets });
      const key = FOLLOWER_HYGIENE_PRESETS_PREFIX + ownerUid;
      GM_setValue(key, serialized);
      return GM_getValue(key, null) === serialized;
    } catch (_) {
      return false;
    }
  }

  function followerHygienePresetsStorageKey(ownerUid) {
    return FOLLOWER_HYGIENE_PRESETS_PREFIX + ownerUid;
  }

  function isValidFollowerHygienePresetsState(value) {
    if (
      !isPlainObject(value) ||
      value.schemaVersion !== 1 ||
      !Array.isArray(value.presets) ||
      value.presets.length > FOLLOWER_HYGIENE_PRESET_LIMIT
    ) {
      return false;
    }
    const seenNames = new Set();
    for (const entry of value.presets) {
      if (
        !isPlainObject(entry) ||
        typeof entry.name !== "string" ||
        entry.name.trim() === "" ||
        entry.name.length > FOLLOWER_HYGIENE_PRESET_NAME_MAX ||
        seenNames.has(entry.name) ||
        !validPresetBounds(entry.filters)
      ) {
        return false;
      }
      seenNames.add(entry.name);
    }
    return true;
  }

  function normalizeFollowerHygienePresetsState(value) {
    return {
      schemaVersion: 1,
      presets: value.presets.map((entry) => ({
        name: entry.name,
        filters: hygienePresetFilters(entry.filters),
      })),
    };
  }

  function loadFollowerHygienePresetsForBackup(ownerUid) {
    try {
      const raw = GM_getValue(followerHygienePresetsStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") {
        return { ok: true, state: null, raw: null };
      }
      if (typeof raw !== "string") {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
        };
      }
      const parsed = JSON.parse(raw);
      if (!isValidFollowerHygienePresetsState(parsed)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
        };
      }
      return {
        ok: true,
        state: normalizeFollowerHygienePresetsState(parsed),
        raw,
      };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function buildHygieneValueInput(labelText, type, placeholder) {
    const label = createElement("label", null, "wfr-hygiene-control");
    label.append(createElement("span", labelText));
    const input = createElement("input", null, "wfr-hygiene-input");
    input.type = type;
    if (type === "number") {
      input.min = "0";
      input.step = "1";
    }
    if (placeholder) input.placeholder = placeholder;
    label.append(input);
    return { label, input };
  }

  function followerRemovalResultMessage(result) {
    if (result.failureKind === "REMOVAL_NOTE_CHANGED") {
      return "友人档案已变化或读取状态改变，未发送请求。请重新核对。";
    }
    if (result.failureKind === "REMOVAL_ALREADY_CONFIRMED") {
      return "此账号在其他页面已移除，未重复发送请求。";
    }
    if (result.failureKind === "REMOVAL_TASK_BUSY") {
      return "其他标签页正在更新、恢复或移除粉丝，未发送请求。请稍后重新核对。";
    }
    if (result.failureKind === "REMOVAL_ALREADY_PENDING") {
      return "此账号已有移除请求在等待确认。请先在微博中核实，再更新粉丝快照。";
    }
    if (result.failureKind === "REMOVAL_SNAPSHOT_CHANGED") {
      return "无法确认粉丝快照仍是原来的版本，未执行移除。请重新打开粉丝体检。";
    }
    if (result.failureKind === "REMOVAL_GUARD_UNAVAILABLE" || result.failureKind === "STATE_LOCK_UNAVAILABLE") {
      return "无法安全地保存移除保护记录，未发送请求。请检查本地存储后重试。";
    }
    if (
      result.failureKind === "REMOVAL_SECURITY_CONTEXT_UNAVAILABLE" ||
      result.failureKind === "REMOVAL_INVALID_UID"
    ) {
      return "无法取得当前微博请求所需的安全信息，未执行移除。";
    }
    if (
      result.failureKind === "ACCOUNT_CHANGED_DURING_REMOVAL" &&
      result.requestSent === false
    ) {
      return "当前登录账号已变化，未执行移除。请刷新微博后重新核对。";
    }
    if (result.failureKind === "SESSION_UNVERIFIED") {
      return "无法核实当前登录账号，未执行移除。请刷新微博并确认登录后重试。";
    }
    if (result.failureKind === "REMOVAL_API_FAILURE") {
      return "移除未成功，微博接口返回了失败结果。";
    }
    return "请求结果无法确认。没有自动重试，请先在微博中确认当前状态。";
  }

  function followerRemovalOutcomeIsUncertain(result) {
    return Boolean(
      result.failureKind === "REMOVAL_ALREADY_PENDING" ||
      (result.requestSent === true && result.failureKind !== "REMOVAL_API_FAILURE")
    );
  }

  function reportFollowerBatchCallback(callback, value) {
    if (typeof callback !== "function") return;
    try {
      callback(value);
    } catch (_) {
      // Presentation callbacks cannot change mutation sequencing.
    }
  }

  async function runFollowerRemovalBatch(records, baseline, options) {
    const total = records.length;
    let success = 0;
    let failure = 0;
    let uncertain = 0;
    const stopped = () => ({
      outcome: "STOPPED",
      total,
      success,
      failure,
      uncertain,
      notExecuted: total - success,
      stoppedByUser: true,
    });
    for (let index = 0; index < total; index += 1) {
      if (options.cancelSignal.aborted) return stopped();
      const record = records[index];
      reportFollowerBatchCallback(options.onProgress, {
        phase: "REQUESTING",
        current: index + 1,
        total,
        record,
      });
      const result = await removeSingleFollower(record, baseline, options.reviewedNotes, options.cancelSignal);
      if (result.failureKind === "REMOVAL_STOPPED") return stopped();
      reportFollowerBatchCallback(options.onResult, { record, result });
      if (!result.ok) {
        if (result.requestSent) {
          if (followerRemovalOutcomeIsUncertain(result)) uncertain += 1;
          else failure += 1;
        }
        return {
          outcome:
            uncertain > 0 ? "UNCERTAIN_FAILURE" : "KNOWN_FAILURE",
          total,
          success,
          failure,
          uncertain,
          notExecuted: total - success - failure - uncertain,
          stoppedByUser: false,
          failedRecord: record,
          failedResult: result,
        };
      }
      success += 1;
      if (options.cancelSignal.aborted) return stopped();
      if (index < total - 1) {
        reportFollowerBatchCallback(options.onProgress, {
          phase: "WAITING",
          current: index + 1,
          total,
          record,
        });
        await cancellableDelay(FOLLOWER_BATCH_REMOVE_DELAY_MS, options.cancelSignal);
      }
    }
    return {
      outcome: "COMPLETE",
      total,
      success,
      failure,
      uncertain,
      notExecuted: 0,
      stoppedByUser: false,
    };
  }

  async function startFollowerRemovalBatch(records, baseline, options) {
    if (followerRemovalInFlight) {
      return {
        outcome: "BUSY",
        total: records.length,
        success: 0,
        failure: 0,
        uncertain: 0,
        notExecuted: records.length,
        stoppedByUser: false,
      };
    }
    if (updateRunning || followerUpdateRunning) {
      return {
        outcome: "SCAN_RUNNING",
        total: records.length,
        success: 0,
        failure: 0,
        uncertain: 0,
        notExecuted: records.length,
        stoppedByUser: false,
      };
    }
    followerRemovalInFlight = true;
    syncBeforeUnloadGuard();
    try {
      return await runFollowerRemovalBatch(records, baseline, options);
    } finally {
      followerRemovalInFlight = false;
      syncBeforeUnloadGuard();
    }
  }

  function buildFollowerHygieneCard(match, removalState) {
    const record = match.record;
    const item = createElement("article", null, "wfr-event");
    const canonicalUid = normalizeStableUid(record.uid);
    const removed = removalState.successfullyRemovedUids.has(record.uid);
    const uncertain = removalState.uncertainRemovalUids.has(record.uid);
    const batchActive =
      typeof removalState.isBatchActive === "function" &&
      removalState.isBatchActive();
    const selectionEligible =
      canonicalUid !== null &&
      canonicalUid === record.uid &&
      !removed &&
      !uncertain &&
      !batchActive &&
      !followerRemovalInFlight &&
      !removalState.scanBlocked();
    let selectionInput = null;
    let selectionLabel = null;
    if (selectionEligible) {
      selectionLabel = createElement("label", null, "wfr-hygiene-check");
      selectionInput = createElement("input");
      selectionInput.type = "checkbox";
      selectionInput.checked = removalState.selectedUids.has(record.uid);
      selectionInput.addEventListener("change", () => {
        removalState.changeSelection(
          record,
          selectionInput.checked,
          selectionInput
        );
      });
      selectionLabel.append(
        selectionInput,
        createElement("span", "选择此账号")
      );
    }
    // One identity row instead of three stacked lines: checkbox, screen name and
    // a muted UID that wraps to its own line only when the name is long.
    const head = createElement("div", null, "wfr-hygiene-head");
    if (selectionLabel !== null) head.append(selectionLabel);
    head.append(
      createElement(
        "span",
        record.screenName || "未知",
        "wfr-hygiene-name"
      ),
      createElement("span", "UID " + record.uid, "wfr-hygiene-uid")
    );
    item.append(head);
    const protectedReason =
      typeof removalState.protectedReason === "function"
        ? removalState.protectedReason(record.uid)
        : null;
    if (protectedReason !== null) {
      item.append(
        createElement(
          "p",
          "批量选择会跳过：" + protectedReason,
          "wfr-hygiene-line wfr-hygiene-protected"
        )
      );
    }
    const actions = createElement("div", null, "wfr-actions");
    actions.append(createFriendNoteProfileLink(record.uid));
    if (
      canonicalUid !== null &&
      canonicalUid === record.uid &&
      !batchActive &&
      typeof removalState.noteLabel === "function" &&
      typeof removalState.openFriendNote === "function"
    ) {
      const noteText = removalState.noteLabel(record.uid);
      if (noteText !== null) {
        const noteButton = createElement("button", noteText, "wfr-button");
        noteButton.type = "button";
        noteButton.disabled =
          followerRemovalInFlight || followerUpdateRunning || updateRunning;
        noteButton.addEventListener("click", () => {
          if (
            followerRemovalInFlight ||
            (typeof removalState.isBatchActive === "function" &&
              removalState.isBatchActive())
          ) {
            return;
          }
          removalState.openFriendNote(record.uid);
        });
        actions.append(noteButton);
      }
    }
    if (removed) {
      const removedStatus = createElement(
        "p",
        "已移除（粉丝快照尚未更新）",
        "wfr-success"
      );
      item.append(removedStatus);
      if (removalState.messages.has(record.uid)) {
        item.append(createElement("p", removalState.messages.get(record.uid), "wfr-error"));
      }
      item.append(
        createElement(
          "p",
          "移除已成功。当前粉丝快照仍是操作前的数据。",
          "wfr-muted"
        )
      );
      const refreshButton = createElement(
        "button",
        "更新粉丝快照",
        "wfr-button"
      );
      const removedButton = createElement("button", "已移除", "wfr-button");
      removedButton.type = "button";
      removedButton.disabled = true;
      refreshButton.type = "button";
      refreshButton.disabled = batchActive || followerRemovalInFlight || removalState.scanBlocked();
      refreshButton.addEventListener("click", removalState.updateSnapshot);
      actions.append(removedButton, refreshButton);
    } else if (uncertain) {
      item.append(
        createElement(
          "p",
          removalState.messages.get(record.uid) ||
            "请求结果无法确认。请先在微博中确认当前状态。",
          "wfr-error"
        )
      );
      const uncertainButton = createElement(
        "button",
        "结果待确认",
        "wfr-button"
      );
      uncertainButton.type = "button";
      uncertainButton.disabled = true;
      actions.append(uncertainButton);
    } else if (canonicalUid !== null && canonicalUid === record.uid) {
      const removeButton = createElement(
        "button",
        "移除粉丝",
        "wfr-button wfr-danger"
      );
      removeButton.type = "button";
      removeButton.disabled = batchActive || followerRemovalInFlight || removalState.scanBlocked();
      const status = createElement(
        "p",
        removalState.messages.get(record.uid) || "",
        "wfr-muted"
      );
      removeButton.addEventListener("click", () => {
        if (
          followerRemovalInFlight ||
          (typeof removalState.isBatchActive === "function" && removalState.isBatchActive())
        ) {
          status.textContent = "请等待当前移除操作完成。";
          return;
        }
        if (typeof removalState.dismissSingleConfirmation === "function") {
          removalState.dismissSingleConfirmation();
        }
        removeButton.disabled = true;
        const confirmation = createElement(
          "div",
          null,
          "wfr-removal-confirm"
        );
        confirmation.append(
          createElement("h3", "确认移除这个粉丝？"),
          createElement(
            "p",
            "账号：" + (record.screenName || record.uid),
            "wfr-row"
          ),
          createElement(
            "p",
            "这会修改真实的微博关系，移除后对方将不再是你的粉丝。",
            "wfr-muted"
          ),
          createElement(
            "p",
            "Weibo Toolkit 无法自动恢复这个操作。",
            "wfr-muted"
          )
        );
        const confirmationActions = createElement(
          "div",
          null,
          "wfr-actions"
        );
        const cancelButton = createElement("button", "取消", "wfr-button");
        const confirmButton = createElement(
          "button",
          "确认移除",
          "wfr-button wfr-danger"
        );
        cancelButton.type = "button";
        confirmButton.type = "button";
        const dismissThisConfirmation = () => {
          if (confirmation.parentNode) {
            confirmation.parentNode.removeChild(confirmation);
          }
          removeButton.disabled = false;
        };
        if (typeof removalState.trackSingleConfirmation === "function") {
          removalState.trackSingleConfirmation(dismissThisConfirmation);
        }
        cancelButton.addEventListener("click", () => {
          dismissThisConfirmation();
          if (typeof removalState.clearSingleConfirmation === "function") {
            removalState.clearSingleConfirmation(dismissThisConfirmation);
          }
          removeButton.focus();
        });
        confirmButton.addEventListener("click", async () => {
          if (!panelRoot?.contains(confirmation) || followerRemovalInFlight) return;
          cancelButton.disabled = true;
          confirmButton.disabled = true;
          if (typeof removalState.clearSingleConfirmation === "function") {
            removalState.clearSingleConfirmation(dismissThisConfirmation);
          }
          status.textContent = "正在移除…";
          status.setAttribute("role", "status");
          status.setAttribute("tabindex", "-1");
          status.focus();
          await removalState.confirmRemoval(record, status);
        });
        confirmationActions.append(cancelButton, confirmButton);
        confirmation.append(confirmationActions);
        item.append(confirmation);
        cancelButton.focus();
      });
      actions.append(removeButton);
      item.append(status);
    }
    // The page already says what this list is, so the per-card 匹配条件 / 当前事实
    // headings are dropped. Both stay fully readable as compact wrapping lines.
    if (match.reasons.length > 0) {
      item.append(
        createElement(
          "p",
          match.reasons.join(" · "),
          "wfr-hygiene-line wfr-hygiene-match"
        )
      );
    }
    item.append(
      createElement(
        "p",
        hygieneFactLine(record),
        "wfr-hygiene-line wfr-hygiene-facts wfr-muted"
      )
    );
    const noteRecord =
      typeof removalState.noteRecord === "function"
        ? removalState.noteRecord(record.uid)
        : null;
    if (noteRecord !== null) {
      appendFriendNoteInlineSummary(item, noteRecord);
    }
    item.append(actions);
    if (record.optionalMetadataConflict) {
      item.append(
        createElement(
          "p",
          "部分附加信息在扫描时存在差异。",
          "wfr-muted"
        )
      );
    }
    // The owning view keeps a handle on each card so a single account's state can
    // be refreshed in place, instead of rebuilding the whole list and losing the
    // reader's scroll position.
    if (typeof removalState.registerCard === "function") {
      removalState.registerCard(record.uid, item, selectionInput);
    }
    return item;
  }

  function refreshOpenFollowerHygiene() {
    const view = relationshipPanel;
    if (view?.onScanChange && !panelExitLocked && !followerRemovalInFlight &&
        panelRoot?.contains(view.body) && isCurrentOwner(view.ownerUid)) view.onScanChange();
  }

  function showFollowerHygiene(initialViewState) {
    const restoredView = isPlainObject(initialViewState)
      ? initialViewState
      : null;
    const owner = determineCurrentUid();
    if (!owner.ok) {
      showFollowerFailure(owner);
      return;
    }
    if (restoredView && restoredView.ownerUid !== owner.uid) return showToolkitHome();
    if (deferRelationshipView(owner.uid, () => showFollowerHygiene(initialViewState))) return;
    const loaded = loadFollowerState(owner.uid);
    if (!loaded.ok) {
      showFollowerFailure(loaded);
      return;
    }
    const body = showPanel("粉丝体检", true);
    if (!panelRoot?.contains(body)) return;
    const updateSnapshot = ownerBackAction(owner.uid, () => void updateFollowersNow());
    const scanning = () => followerUpdateRunning || updateRunning;
    let wasScanning = scanning();
    let staleSnapshot = false;
    const snapshot = loaded.state.latestSnapshot;
    const scanBlocked = () => scanning() || staleSnapshot || Boolean(snapshot?.requiresRemovalRefresh);
    const scanHint = () => staleSnapshot
      ? "粉丝快照已变更或无法读取，请重新读取后核对名单。"
      : scanning() ? "关系扫描进行中，暂时无法选择或移除。"
      : "当前名单来自备份。移除粉丝前，请先更新粉丝快照。";
    if (snapshot === null) {
      watchRelationshipPanel(body, owner.uid, () => showFollowerHygiene(), true);
      body.append(
        createElement("p", "还没有可用的粉丝快照。", "wfr-muted"),
        createElement(
          "p",
          "请先更新一次粉丝快照，再开始筛选。",
          "wfr-muted"
        )
      );
      const updateButton = createElement(
        "button",
        "更新粉丝快照",
        "wfr-button wfr-primary"
      );
      updateButton.type = "button";
      updateButton.disabled = wasScanning;
      relationshipPanel.onScanChange = () => {
        if (updateButton.disabled === scanning()) return;
        if (scanning()) updateButton.disabled = true;
        else showFollowerHygiene();
      };
      updateButton.addEventListener("click", updateSnapshot);
      body.append(updateButton);
      return;
    }
    // A child view can restore the messages and selection of this snapshot only.
    const sameSnapshot = restoredView !== null &&
      restoredView.snapshotToken === JSON.stringify(snapshot);
    const previousResults =
      sameSnapshot && isPlainObject(restoredView.removalResults)
        ? restoredView.removalResults
        : null;
    const successfullyRemovedUids = new Set(previousResults?.successfullyRemovedUids);
    const uncertainRemovalUids = new Set();
    const snapshotTime = Date.parse(snapshot.capturedAt);
    // Another tab may have sent a request after these cards were drawn. Merge
    // its results before reviewing a selection, even for an off-page account.
    function refreshStoredRemovals() {
      const guard = readFollowerRemovalGuard(owner.uid, snapshot.capturedAt);
      if (guard === null) return null;
      const before = successfullyRemovedUids.size + uncertainRemovalUids.size;
      const confirmed = loadFollowerRemovalPending(owner.uid);
      if (!confirmed.ok) return null;
      const pending = confirmed.pending;
      for (const uid of Object.keys(pending)) {
        if (confirmedRemovalApplies(pending[uid], snapshotTime)) successfullyRemovedUids.add(uid);
      }
      for (const uid of guard.uids) uncertainRemovalUids.add(uid);
      return before !== successfullyRemovedUids.size + uncertainRemovalUids.size;
    }
    const removalMessages = new Map(previousResults?.messages);
    const selectedUids = new Set();
    let currentPage = 1;
    let currentPageMatches = [];
    // Every match of the current filters, across pages: the selection can span
    // pages, so the batch is drawn from here rather than from the visible page.
    let currentMatches = [];
    // Accounts the bulk selectors leave alone: the ones the user also follows
    // and the ones the user has written a note about. Ticking such a card by
    // hand still works; that is a decision about one named account.
    let protectedReasons = new Map();
    let notedUidsSnapshot = null;
    let notesRaw;
    let protectionNotice = "";

    // Recomputed whenever it is about to be relied on, because notes can be
    // added, removed or become unreadable in another tab while this panel is
    // open. What the page says is brought in line every time: the warning
    // below the summary and the note on each visible card. A protection that
    // has silently weakened would be worse than none.
    function refreshProtection(notes) {
      // A stable, freshly validated store keeps the same protection and tag
      // options across pages and edits to the removal preview.
      if (notes.ok && notes.raw === notesRaw && notedUidsSnapshot !== null) return;
      const visibleBefore = visibleProtectionSignature();
      const noted = notes.ok ? notes.state.notes : null;
      notesRaw = notes.raw;
      notedUidsSnapshot = noted;
      tagOptionsDirty = true;
      renderNoteTagOptions(noteTag.value);
      protectionNotice = notes.ok
        ? ""
        : "友人档案现在无法读取，批量选择无法跳过有档案的账号。请逐个核对名单。";
      protectedReasons = new Map();
      for (const record of snapshot.records) {
        const reasons = [];
        if (record.ownerFollowing === true) reasons.push("快照中你也关注");
        if (record.ownerFollowing === null) reasons.push("快照中关注状态未知");
        if (noted !== null && hasOwn(noted, record.uid)) reasons.push("有友人档案");
        if (reasons.length > 0) protectedReasons.set(record.uid, reasons.join("、"));
      }
      protectionLine.textContent = protectionNotice;
      protectionLine.className = notes.ok
        ? "wfr-muted wfr-hygiene-preset-status"
        : "wfr-error wfr-hygiene-preset-status";
      if (visibleProtectionSignature() !== visibleBefore) refreshVisibleCards();
    }

    // Notes can change membership as well as protection. Reapply note-dependent
    // filters before using a selection, even if the user has not changed pages.
    function refreshForSelection() {
      const changed = refreshStoredRemovals();
      if (changed === null) {
        invalidateBatchConfirmation();
        selectionMessage = "无法读取移除保护记录，请重新打开粉丝体检。";
        renderSelectionToolbar();
        return false;
      }
      const notes = loadFriendNotesState(owner.uid);
      const filtersUseNotes =
        queryInput.input.value.trim() !== "" || noteMode.value !== "ALL" || noteTag.value !== "";
      if (changed || (filtersUseNotes && notes.raw !== notesRaw)) {
        renderResults(false, notes);
      } else {
        refreshProtection(notes);
      }
      return true;
    }

    function visibleProtectionSignature() {
      return protectionSignature([...cardNodes.keys()]);
    }

    // Editing an existing note leaves its protection label unchanged. Include
    // the actual reviewed version, even when that account is on another page.
    function protectionSignature(uids) {
      return JSON.stringify([protectionNotice, uids.map((uid) => [
        uid, protectedReasons.get(uid), friendNoteRecordToken(notedUidsSnapshot?.[uid] || null),
      ])]);
    }

    let selectionMessage = "";
    let batchStatus = null;
    let batchConfirmation = null;
    let filterInputs = [];
    let filterInputTimer = null;
    const textFilters = [];
    let currentPagination = null;
    let activeSingleConfirmationDismiss = null;
    function isFilterComposing() {
      return textFilters.some((field) => field.composing());
    }
    function clearPendingFilterInput() {
      if (filterInputTimer === null) return false;
      clearTimeout(filterInputTimer);
      filterInputTimer = null;
      return true;
    }
    function flushPendingFilterInput() {
      if (filterInputTimer !== null || filterError()) {
        clearPendingFilterInput();
        renderResults(true);
      }
    }
    function dismissSingleConfirmation() {
      if (activeSingleConfirmationDismiss === null) return;
      const dismiss = activeSingleConfirmationDismiss;
      activeSingleConfirmationDismiss = null;
      dismiss();
    }
    function trackSingleConfirmation(dismiss) {
      if (batchConfirmation !== null) {
        invalidateBatchConfirmation();
        renderSelectionToolbar();
      }
      activeSingleConfirmationDismiss = dismiss;
    }
    function clearSingleConfirmation(dismiss) {
      if (activeSingleConfirmationDismiss === dismiss) {
        activeSingleConfirmationDismiss = null;
      }
    }

    let captureHygieneViewState = () => null;

    // Live handles on the currently rendered page, so selection and per-account
    // result updates never rebuild the result list.
    const cardNodes = new Map();
    const cardMatches = new Map();
    const cardSelectionInputs = new Map();
    const removalState = {
      successfullyRemovedUids,
      uncertainRemovalUids,
      scanBlocked,
      updateSnapshot,
      messages: removalMessages,
      confirmRemoval,
      selectedUids,
      changeSelection,
      registerCard,
      isBatchActive: () => Boolean(batchStatus && batchStatus.active),
      protectedReason: (uid) => protectedReasons.get(uid) || null,
      dismissSingleConfirmation,
      trackSingleConfirmation,
      clearSingleConfirmation,
      noteLabel: (uid) =>
        notedUidsSnapshot === null
          ? null
          : hasOwn(notedUidsSnapshot, uid)
            ? "友人档案"
            : "写档案",
      noteRecord: (uid) =>
        notedUidsSnapshot !== null && hasOwn(notedUidsSnapshot, uid)
          ? notedUidsSnapshot[uid]
          : null,
      openFriendNote(uid) {
        dismissSingleConfirmation();
        invalidateBatchConfirmation();
        const saved = captureHygieneViewState();
        if (!saved) return;
        showFriendNoteDetail(owner.uid, uid, null, () =>
          showFollowerHygiene(saved)
        );
      },
    };

    function registerCard(uid, element, selectionInput) {
      cardNodes.set(uid, element);
      if (selectionInput) {
        cardSelectionInputs.set(uid, selectionInput);
      } else {
        cardSelectionInputs.delete(uid);
      }
    }

    // Replaces exactly one card node. The result list keeps its identity and its
    // height, so the scroll container has no reason to move.
    function refreshCard(uid) {
      const element = cardNodes.get(uid);
      const match = cardMatches.get(uid);
      if (!element || !match || !element.parentNode) return;
      const parent = element.parentNode;
      const replacement = buildFollowerHygieneCard(match, removalState);
      parent.replaceChild(replacement, element);
    }

    function refreshVisibleCards() {
      for (const uid of [...cardNodes.keys()]) refreshCard(uid);
    }

    function invalidateBatchConfirmation() {
      if (batchConfirmation === null) return;
      // A detached confirmation must not execute its old reviewed list later.
      batchConfirmation = null;
      clearNode(batchPanel);
    }

    function clearSelection() {
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      selectedUids.clear();
      selectionMessage = "";
      for (const input of cardSelectionInputs.values()) input.checked = false;
    }

    function changeSelection(record, checked, input) {
      if (
        cardSelectionInputs.get(record.uid) !== input ||
        (batchStatus && batchStatus.active) ||
        followerRemovalInFlight || scanBlocked()
      ) {
        input.checked = selectedUids.has(record.uid);
        return;
      }
      const canonicalUid = normalizeStableUid(record.uid);
      const eligible =
        canonicalUid !== null &&
        canonicalUid === record.uid &&
        !successfullyRemovedUids.has(record.uid) &&
        !uncertainRemovalUids.has(record.uid) &&
        !followerRemovalInFlight && !scanBlocked();
      if (!checked) {
        selectedUids.delete(record.uid);
        selectionMessage = "";
      } else if (!eligible) {
        input.checked = false;
      } else if (selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION) {
        input.checked = false;
        selectionMessage =
          "一次最多选择 " +
          String(FOLLOWER_BATCH_MAX_SELECTION) +
          " 个粉丝。";
      } else {
        selectedUids.add(record.uid);
        selectionMessage = "";
      }
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      // Selection is ephemeral view state: nothing outside the toolbar depends on
      // it, so no card is rebuilt and the scroll position is untouched.
      renderSelectionToolbar();
    }

    function applyRemovalResult(record, result) {
      selectedUids.delete(record.uid);
      if (result.ok || result.failureKind === "REMOVAL_ALREADY_CONFIRMED") {
        successfullyRemovedUids.add(record.uid);
        uncertainRemovalUids.delete(record.uid);
        removalMessages.delete(record.uid);
        if (result.logFailed) removalMessages.set(record.uid, "移除记录未能保存。");
      } else {
        removalMessages.set(record.uid, followerRemovalResultMessage(result));
        if (followerRemovalOutcomeIsUncertain(result)) uncertainRemovalUids.add(record.uid);
      }
      if (result.guardReleaseFailed) {
        selectionMessage = "本地移除状态未能完整保存，请先更新粉丝快照。";
      }
      refreshCard(record.uid);
      renderSelectionToolbar();
    }

    async function confirmRemoval(record, status) {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (filterInputTimer !== null || filterError()) {
        renderResults(true);
        return;
      }
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        removalMessages.set(record.uid, "请等待当前移除操作完成。");
        refreshCard(record.uid);
        return;
      }
      if (scanBlocked()) {
        removalMessages.set(record.uid, scanHint());
        refreshCard(record.uid);
        return;
      }
      invalidateBatchConfirmation();
      // Keep the current cards (and scroll position) intact. Restore only
      // controls that were enabled, including refresh actions from a prior run.
      const enabled = [];
      for (const tag of ["button", "input", "select"]) {
        for (const control of body.querySelectorAll(tag)) {
          if (!control.disabled) enabled.push(control);
        }
      }
      followerRemovalInFlight = true;
      setPanelExitLocked(true);
      syncBeforeUnloadGuard();
      const stalled = setTimeout(() => {
        status.textContent = "移除操作仍在进行。刷新会退出，重试前请先在微博中核实结果。";
      }, FOLLOWER_BATCH_STALL_HINT_MS);
      let result;
      try {
        for (const control of enabled) control.disabled = true;
        result = await removeSingleFollower(record, loaded, notedUidsSnapshot);
      } finally {
        clearTimeout(stalled);
        followerRemovalInFlight = false;
        setPanelExitLocked(false);
        syncBeforeUnloadGuard();
        for (const control of enabled) control.disabled = false;
        syncPresetButtons();
      }
      if (!panelRoot?.contains(body) || !isCurrentOwner(owner.uid)) return showToolkitHome();
      if (result.failureKind === "REMOVAL_NOTE_CHANGED") {
        removalMessages.set(record.uid, followerRemovalResultMessage(result));
        renderResults(false);
        summaryLine.textContent += " · " + followerRemovalResultMessage(result);
        summaryLine.setAttribute("tabindex", "-1");
        summaryLine.focus();
        return;
      }
      const restoreFocus = document.activeElement === status;
      applyRemovalResult(record, result);
      if (restoreFocus) {
        const card = cardNodes.get(record.uid);
        card.setAttribute("tabindex", "-1");
        card.focus();
      }
    }

    // One compact factual line instead of four stacked rows. The filtering
    // caveat keeps its own muted line: the API result is never claimed complete.
    const summaryLine = createElement("p", "", "wfr-row wfr-hygiene-summary");
    summaryLine.setAttribute("role", "status");
    const protectionLine = createElement("p", "", "wfr-muted wfr-hygiene-preset-status");
    protectionLine.setAttribute("role", "status");
    const scanNotice = createElement("div", null, "wfr-muted wfr-hygiene-preset-status");
    scanNotice.setAttribute("role", "status");
    function renderScanNotice() {
      scanNotice.textContent = scanBlocked() ? scanHint() : "";
      if (wasScanning || !scanBlocked()) return;
      const action = createFriendNoteButton(staleSnapshot ? "重新读取快照" : "更新粉丝快照");
      action.addEventListener("click", staleSnapshot ? reloadHygiene : updateSnapshot);
      scanNotice.append(action);
    }
    renderScanNotice();
    body.append(summaryLine, protectionLine, scanNotice);
    appendFollowerVisibilityNote(body, snapshot);

    // Writes a stored filter set back into the controls. The values pass
    // through the same normalisation as typed input when they are read again.
    function applyFilters(filters) {
      mode.value = filters.mode;
      queryInput.input.value = filters.query;
      noteMode.value = filters.noteMode;
      renderNoteTagOptions(filters.noteTag, true);
      ownerNotFollowing.input.checked = filters.ownerNotFollowing;
      unverified.input.checked = filters.unverified;
      for (const [field, value] of [
        [statusesMax, filters.statusesMax],
        [statusesMin, filters.statusesMin],
        [followersMax, filters.followersMax],
        [followersMin, filters.followersMin],
        [friendsMax, filters.friendsMax],
        [createdAfter, filters.createdAfter],
        [createdBefore, filters.createdBefore],
      ]) {
        field.input.value = value === null ? "" : String(value);
      }
      for (const entry of sourceInputs) {
        entry.input.checked = filters.sourceCategories.includes(entry.key);
      }
    }

    // Collapsed by default, so the first cards start near the top. This is view
    // state only and is never persisted.
    let filtersExpanded = false;
    const quickBar = createElement("div", null, "wfr-hygiene-quick");
    quickBar.setAttribute("role", "group");
    quickBar.setAttribute("aria-label", "快捷筛选");
    const filterBar = createElement("div", null, "wfr-hygiene-bar");
    const filterSummary = createElement("div", null, "wfr-hygiene-filter-summary");
    const filterToggle = createFriendNoteButton("高级筛选");
    const resetFiltersButton = createFriendNoteButton("重置筛选");
    const removalLogButton = createElement("button", "移除记录", "wfr-button");
    removalLogButton.type = "button";
    removalLogButton.addEventListener("click", () => {
      const saved = captureHygieneViewState();
      if (!saved) return;
      showFollowerRemovalLog({
        ownerUid: owner.uid,
        onBack: () => showFollowerHygiene(saved),
      });
    });
    filterBar.append(filterSummary, resetFiltersButton, removalLogButton, filterToggle);
    body.append(quickBar, filterBar);

    const controls = createElement("div", null, "wfr-hygiene-controls");
    controls.id = "wfr-hygiene-filters";
    filterToggle.setAttribute("aria-controls", controls.id);
    const presetGroup = createElement("div", null, "wfr-hygiene-group");
    presetGroup.append(
      createElement("span", "筛选方案", "wfr-hygiene-group-label")
    );
    const presetRow = createElement("div", null, "wfr-hygiene-presets");
    const presetSelect = createElement("select", null, "wfr-select");
    presetSelect.setAttribute("aria-label", "已保存的筛选方案");
    const presetName = createElement("input", null, "wfr-hygiene-input");
    presetName.type = "text";
    presetName.maxLength = FOLLOWER_HYGIENE_PRESET_NAME_MAX;
    presetName.placeholder = "方案名称";
    presetName.setAttribute("aria-label", "方案名称");
    const presetSave = createElement("button", "保存当前条件", "wfr-button");
    const presetDelete = createElement("button", "删除方案", "wfr-button");
    presetSave.type = "button";
    presetDelete.type = "button";
    const presetStatus = createElement("p", "", "wfr-muted wfr-hygiene-preset-status");
    presetStatus.setAttribute("role", "status");
    presetRow.append(presetSelect, presetName, presetSave, presetDelete);
    presetGroup.append(presetRow, presetStatus);
    controls.append(presetGroup);
    const storedPresets = loadFollowerHygienePresetsForBackup(owner.uid);
    // Salvage readable entries for viewing only. Every edit requires a valid list under lock.
    let presets = storedPresets.ok ? storedPresets.state?.presets || [] : loadHygienePresets(owner.uid);
    const unreadablePresets = "筛选方案无法读取或数据不完整，未改动原有方案。";
    if (!storedPresets.ok) presetStatus.textContent = unreadablePresets;
    let presetBusy = false;

    function renderPresetOptions(selectedName) {
      clearNode(presetSelect);
      const placeholder = createElement(
        "option",
        presets.length === 0 ? "还没有保存的方案" : "选择已保存的方案…"
      );
      placeholder.value = "";
      presetSelect.append(placeholder);
      for (const preset of presets) {
        const option = createElement("option", preset.name);
        option.value = preset.name;
        presetSelect.append(option);
      }
      presetSelect.value = selectedName || "";
      syncCurrentPreset();
    }

    // A changed filter or a preset edited in another tab is no longer the
    // selected saved plan. Keep the editable name available for an explicit save.
    function syncCurrentPreset() {
      if (presetSelect.value) {
        const chosen = presets.find((preset) => preset.name === presetSelect.value);
        if (!chosen || filterError() ||
            JSON.stringify(chosen.filters) !== JSON.stringify(hygienePresetFilters(readFilters()))) {
          presetSelect.value = "";
          presetStatus.textContent = "";
        }
      }
      syncPresetButtons();
    }

    // A save that was waiting for its lock can finish after a batch has
    // started and disabled these controls; it must not switch one back on.
    function syncPresetButtons() {
      const busy = presetBusy || followerRemovalInFlight || Boolean(batchStatus?.active);
      presetSave.disabled = busy;
      presetDelete.disabled = busy || presetSelect.value === "";
    }

    function buildHygieneSelect(labelText, options) {
      const label = createElement("label", null, "wfr-hygiene-control");
      label.append(createElement("span", labelText));
      const select = createElement("select", null, "wfr-select");
      for (const [value, text] of options) {
        const option = createElement("option", text);
        option.value = value;
        select.append(option);
      }
      label.append(select);
      return { label, select };
    }

    const modeControl = buildHygieneSelect("匹配方式", [
      ["ALL", "匹配全部条件"],
      ["ANY", "匹配任一条件"],
    ]);
    const mode = modeControl.select;
    mode.value = "ALL";
    const sortControl = buildHygieneSelect("排序", FOLLOWER_HYGIENE_SORTS);
    const sortSelect = sortControl.select;
    sortSelect.value = "SNAPSHOT";
    const queryInput = buildHygieneValueInput(
      "关键词",
      "search",
      "昵称、UID、来源、备注或标签"
    );
    const noteModeControl = buildHygieneSelect("友人档案", [
      ["ALL", "不限"],
      ["WITH_NOTE", "仅看有档案"],
      ["WITHOUT_NOTE", "仅看无档案"],
    ]);
    const noteMode = noteModeControl.select;
    noteMode.value = "ALL";
    const noteTagControl = buildHygieneSelect("友人标签", [["", "全部标签"]]);
    const noteTag = noteTagControl.select;
    noteTag.value = "";
    let tagOptionsDirty = true;
    let listedTags = [];
    const tagPicker = createTagPicker(owner.uid, noteTag, noteTagControl.label, (tag) => "#" + tag);
    function renderNoteTagOptions(selectedTag, reset = false) {
      const current = typeof selectedTag === "string" ? selectedTag.trim() : "";
      // Most visits use only the quick filters. Build the potentially large
      // option list only when visible, and keep it on text-only note changes.
      if (filtersExpanded && tagOptionsDirty) {
        const tags = listFriendNoteTagsSorted(notedUidsSnapshot);
        if (listedTags.length !== tags.length || tags.some((tag, index) => tag !== listedTags[index])) {
          listedTags = tags;
        }
        tagOptionsDirty = false;
      }
      tagPicker.set(listedTags, current, reset);
    }
    controls.append(
      modeControl.label,
      sortControl.label,
      queryInput.label,
      noteModeControl.label,
      noteTagControl.label
    );

    const ownerNotFollowing = buildHygieneCheckbox("未关注 TA");
    const unverified = buildHygieneCheckbox("未认证");
    controls.append(ownerNotFollowing.label, unverified.label);

    const statusesMax = buildHygieneValueInput(
      "公开微博数上限",
      "number",
      "未启用"
    );
    const statusesMin = buildHygieneValueInput(
      "公开微博数下限",
      "number",
      "未启用"
    );
    const followersMax = buildHygieneValueInput(
      "粉丝数上限",
      "number",
      "未启用"
    );
    const followersMin = buildHygieneValueInput(
      "粉丝数下限",
      "number",
      "未启用"
    );
    const friendsMax = buildHygieneValueInput(
      "关注数上限",
      "number",
      "未启用"
    );
    const createdAfter = buildHygieneValueInput(
      "注册日期晚于",
      "date"
    );
    const createdBefore = buildHygieneValueInput(
      "注册日期早于",
      "date"
    );
    controls.append(
      statusesMax.label,
      statusesMin.label,
      followersMax.label,
      followersMin.label,
      friendsMax.label,
      createdAfter.label,
      createdBefore.label
    );

    // Common source categories instead of a keyword the user would have to
    // guess. Selecting several means "any of these", never "all of these".
    const sourceGroup = createElement("div", null, "wfr-hygiene-group");
    sourceGroup.append(
      createElement("span", "关注来源", "wfr-hygiene-group-label")
    );
    const sourceOptions = createElement("div", null, "wfr-hygiene-grid");
    const sourceInputs = [];
    for (const category of FOLLOWER_SOURCE_CATEGORIES) {
      const option = buildHygieneCheckbox(category.label);
      sourceInputs.push({ key: category.key, input: option.input });
      sourceOptions.append(option.label);
    }
    sourceGroup.append(sourceOptions);
    controls.append(sourceGroup);
    controls.hidden = true;
    // Shortcuts edit the actual criteria so presets, manual fields and the
    // selection review all use one filter. The source group remains an OR.
    const recommendation = sourceInputs.find((entry) => entry.key === "RECOMMENDATION").input;
    const quickFilters = [
      ["未关注 TA", ownerNotFollowing.input],
      ["未认证", unverified.input],
      ["无友人档案", noteMode, "WITHOUT_NOTE", "ALL"],
      ["公开微博 0 条", statusesMax.input, "0"],
      ["推荐来源", recommendation],
    ].map(([text, input, value, empty]) => {
      const button = createFriendNoteButton(text, "wfr-button wfr-relation-filter");
      const active = () => input.type === "checkbox" ? input.checked === true
        : input.type === "number" ? normalizeHygieneThreshold(input.value) === 0
          : input.value === value;
      button.addEventListener("click", () => {
        if (!canEditFilters(button)) return;
        setCriterion(input, active() ? empty : value ?? true);
      });
      quickBar.append(button);
      return { button, active };
    });
    const collapseActions = createElement("div", null, "wfr-actions");
    const collapseButton = createElement("button", "收起筛选", "wfr-button");
    collapseButton.type = "button";
    collapseButton.setAttribute("aria-controls", controls.id);
    collapseActions.append(collapseButton);
    controls.append(collapseActions);
    body.append(controls);

    const prompt = createElement("p", null, "wfr-muted");
    prompt.setAttribute("role", "status");
    const paginationBar = createElement("div", null, "wfr-hygiene-bar");
    const paginationSummary = createElement("span", "", "wfr-muted");
    paginationSummary.setAttribute("tabindex", "-1");
    const paginationActions = createElement("div", null, "wfr-actions");
    const previousButton = createElement("button", "上一页", "wfr-button");
    const nextButton = createElement("button", "下一页", "wfr-button");
    previousButton.type = "button";
    nextButton.type = "button";
    paginationActions.append(previousButton, nextButton);
    paginationBar.append(paginationSummary, paginationActions);

    // The selection bar sticks to the bottom of the Toolkit scroll area so the
    // controls stay reachable while reading a 50-card page. It sits after the
    // list, so at the end of the page it simply rests in normal flow.
    const selectionMessageNode = createElement("p", "", "wfr-muted");
    selectionMessageNode.setAttribute("role", "status");
    selectionMessageNode.setAttribute("aria-live", "polite");
    const selectionToolbar = createElement("div", null, "wfr-selection-bar");
    const selectionControls = createElement("div", null, "wfr-selection-row");
    const selectionCountNode = createElement("span", "", "wfr-selection-count");
    selectionCountNode.setAttribute("tabindex", "-1");
    const selectCurrentPageButton = createElement(
      "button",
      "选择当前页",
      "wfr-button"
    );
    const fillSelectionButton = createElement(
      "button",
      "按顺序选满",
      "wfr-button"
    );
    fillSelectionButton.type = "button";
    const clearSelectionButton = createElement(
      "button",
      "清除选择",
      "wfr-button"
    );
    const batchRemoveButton = createElement(
      "button",
      "预览移除",
      "wfr-button wfr-primary"
    );
    selectCurrentPageButton.type = "button";
    clearSelectionButton.type = "button";
    batchRemoveButton.type = "button";
    selectionControls.append(
      selectCurrentPageButton,
      selectionCountNode,
      fillSelectionButton,
      clearSelectionButton,
      batchRemoveButton
    );
    // Execution phase: progress and the stop control live in the same sticky bar,
    // so a long batch never leaves them scrolled out of reach. They are
    // the only stop control while a batch runs.
    const batchControls = createElement("div", null, "wfr-selection-row");
    const batchProgressNode = createElement("span", "", "wfr-selection-count");
    batchProgressNode.setAttribute("role", "status");
    batchProgressNode.setAttribute("aria-live", "polite");
    batchProgressNode.setAttribute("tabindex", "-1");
    const stopBatchButton = createElement(
      "button",
      "停止后续操作",
      "wfr-button"
    );
    stopBatchButton.type = "button";
    batchControls.append(batchProgressNode, stopBatchButton);
    batchControls.hidden = true;
    selectionToolbar.append(
      selectionControls,
      batchControls,
      selectionMessageNode
    );
    selectionToolbar.hidden = true;

    const batchPanel = createElement("div", null, "wfr-batch-panel");
    const list = createElement("div", null, "wfr-event-list");
    body.append(
      prompt,
      paginationBar,
      batchPanel,
      list,
      selectionToolbar
    );

    function clearNode(node) {
      while (node.childNodes.length > 0) {
        node.removeChild(node.childNodes[0]);
      }
    }

    function filterError() {
      let error = "";
      for (const { input } of [statusesMax, statusesMin, followersMax, followersMin, friendsMax, createdAfter, createdBefore]) {
        const normalize = input.type === "date" ? normalizeHygieneDate : normalizeHygieneThreshold;
        const bad = input.validity?.badInput || (input.value !== "" && normalize(input.value) === null);
        if (input.getAttribute("aria-invalid") !== String(bad)) input.setAttribute("aria-invalid", String(bad));
        if (bad && !error) error = input.type === "date"
          ? "注册日期无效，请填写完整的年月日或留空。"
          : "数量筛选条件必须是非负整数，请修改标出的输入框或留空。";
      }
      return error;
    }

    function readFilters() {
      return {
        mode: mode.value,
        query: queryInput.input.value,
        noteMode: noteMode.value,
        noteTag: noteTag.value,
        ownerNotFollowing: ownerNotFollowing.input.checked,
        statusesMax: statusesMax.input.value,
        statusesMin: statusesMin.input.value,
        followersMax: followersMax.input.value,
        followersMin: followersMin.input.value,
        friendsMax: friendsMax.input.value,
        createdAfter: createdAfter.input.value,
        createdBefore: createdBefore.input.value,
        unverified: unverified.input.checked,
        sourceCategories: sourceInputs
          .filter((entry) => entry.input.checked)
          .map((entry) => entry.key),
      };
    }

    function canEditFilters(button) {
      if (!panelRoot?.contains(button) || followerRemovalInFlight || batchStatus?.active ||
          isFilterComposing()) return false;
      if (isCurrentOwner(owner.uid)) return true;
      showToolkitHome();
      return false;
    }

    function setCriterion(input, value = "") {
      if (input.type === "checkbox") input.checked = value === true;
      else if (input === noteTag) renderNoteTagOptions(value);
      else input.value = value;
      renderResults(true);
    }

    function renderFilterBar(filters) {
      for (const { button, active } of quickFilters) {
        button.setAttribute("aria-pressed", String(active()));
      }
      clearNode(filterSummary);
      const matching = filters.mode === "ANY" ? "满足任一条件" : "满足全部条件";
      filterSummary.append(createElement("span",
        filters.sourceCategories.length > 1 ? matching + "，来源任选" : matching, "wfr-muted"));
      function chip(text, input, empty) {
        const button = createFriendNoteButton(text + " ×", "wfr-button wfr-hygiene-chip");
        button.setAttribute("aria-label", "取消筛选 " + text);
        const index = filterSummary.children.length;
        button.addEventListener("click", () => {
          if (!canEditFilters(button)) return;
          setCriterion(input, empty);
          const buttons = filterSummary.querySelectorAll("button");
          (buttons[index - 1] || buttons[buttons.length - 1] || quickFilters[0].button).focus();
        });
        filterSummary.append(button);
      }
      if (filters.query) chip("关键词 " + filters.query, queryInput.input);
      if (filters.noteMode !== "ALL") {
        chip(filters.noteMode === "WITH_NOTE" ? "有友人档案" : "无友人档案", noteMode, "ALL");
      }
      if (filters.noteTag) chip("标签 #" + filters.noteTag, noteTag);
      if (filters.ownerNotFollowing) chip("未关注 TA", ownerNotFollowing.input);
      if (filters.unverified) chip("未认证", unverified.input);
      for (const [label, key, field] of [
        ["公开微博≤", "statusesMax", statusesMax],
        ["公开微博≥", "statusesMin", statusesMin],
        ["粉丝≤", "followersMax", followersMax],
        ["粉丝≥", "followersMin", followersMin],
        ["关注≤", "friendsMax", friendsMax],
        ["注册晚于 ", "createdAfter", createdAfter],
        ["注册早于 ", "createdBefore", createdBefore],
      ]) {
        if (filters[key] !== null) chip(label + filters[key], field.input);
      }
      for (const { key, input } of sourceInputs) {
        if (input.checked) chip(key === FOLLOWER_SOURCE_UNKNOWN ? "来源未知" : "来源 " + followerSourceCategoryLabel(key), input);
      }
      resetFiltersButton.hidden = filters.activeCount === 0 && filters.mode === "ALL" &&
        sortSelect.value === "SNAPSHOT" && !filterError();
      filterToggle.hidden = filtersExpanded;
      controls.hidden = !filtersExpanded;
      filterToggle.setAttribute("aria-expanded", String(filtersExpanded));
      collapseButton.setAttribute("aria-expanded", String(filtersExpanded));
    }

    function renderPaginationState() {
      const batchActive = Boolean(batchStatus && batchStatus.active);
      if (currentPagination === null) {
        previousButton.disabled = true;
        nextButton.disabled = true;
        return;
      }
      const active = document.activeElement;
      previousButton.disabled = !currentPagination.hasPrevious || batchActive;
      nextButton.disabled = !currentPagination.hasNext || batchActive;
      if (!batchActive && active?.disabled && paginationActions.contains(active)) paginationSummary.focus();
    }

    function eligibleVisibleUids() {
      return currentPageMatches
        .map((match) => match.record.uid)
        .filter((uid) => cardSelectionInputs.has(uid));
    }

    function renderSelectionToolbar() {
      const active = document.activeElement;
      const batchActive = Boolean(batchStatus && batchStatus.active);
      const busy = followerRemovalInFlight || scanBlocked();
      selectionToolbar.hidden = !batchActive && (currentPageMatches.length === 0 || batchConfirmation !== null);
      setToolkitClass(body, "wfr-body-flush", !selectionToolbar.hidden);
      selectionControls.hidden = batchActive;
      batchControls.hidden = !batchActive;
      // While a batch runs the bar holds the only stop control, so it floats
      // in every window size; the style sheet keys on this class.
      selectionToolbar.className = batchActive
        ? "wfr-selection-bar wfr-selection-bar-running"
        : "wfr-selection-bar";
      selectionCountNode.textContent =
        "已选择：" +
        String(selectedUids.size) +
        " / " +
        String(FOLLOWER_BATCH_MAX_SELECTION);
      selectCurrentPageButton.disabled =
        busy ||
        selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION ||
        !eligibleVisibleUids().some((uid) => !selectedUids.has(uid));
      fillSelectionButton.disabled =
        busy ||
        batchActive ||
        selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION ||
        !currentMatches.some((match) => fillEligible(match.record));
      clearSelectionButton.disabled = selectedUids.size === 0 || busy || batchActive;
      batchRemoveButton.disabled = selectedUids.size === 0 || busy;
      if (batchActive) {
        batchProgressNode.textContent = batchStatus.stopRequested
          ? "正在等待当前操作完成…"
          : batchStatus.current > 0
            ? (batchStatus.waiting ? "等待下一次移除，已完成：" : "正在移除：") +
              String(batchStatus.current) +
              " / " +
              String(batchStatus.total)
            : "正在准备批量移除…";
        stopBatchButton.textContent = batchStatus.stopRequested
          ? "正在停止…"
          : "停止后续操作";
        if (batchStatus.stopRequested && document.activeElement === stopBatchButton) {
          batchProgressNode.focus();
        }
        stopBatchButton.disabled = batchStatus.stopRequested;
        selectionMessageNode.textContent = batchStatus.stalled
          ? "当前操作超过 " +
            String(FOLLOWER_BATCH_STALL_HINT_MS / 1000) +
            " 秒没有完成。可以继续等待；刷新页面会立即退出，但“" +
            batchStatus.currentName +
            "”的结果将无法确认。"
          : !batchStatus.waiting && batchStatus.currentName
            ? "当前账号：" + batchStatus.currentName
            : "";
        reserveSelectionBarSpace();
        return;
      }
      selectionMessageNode.textContent = selectionMessage;
      reserveSelectionBarSpace();
      if (!busy && !selectionToolbar.hidden && active?.disabled && selectionControls.contains(active)) {
        selectionCountNode.focus();
      }
    }

    // The bar floats over the bottom of the scroll area. Telling the scroller
    // how tall it currently is keeps anything scrolled or focused into view,
    // such as the batch confirmation buttons, clear of it.
    function reserveSelectionBarSpace() {
      if (!body.style) return;
      // In a small window the bar is part of the normal flow (see the style
      // sheet) and covers nothing, so nothing needs to be kept clear of it.
      const floating =
        typeof getComputedStyle !== "function" ||
        getComputedStyle(selectionToolbar).position === "sticky";
      const height =
        selectionToolbar.hidden || !floating
          ? 0
          : Number(selectionToolbar.offsetHeight) || 0;
      // A little more than the bar itself, so a focused control is not flush
      // against its top edge.
      body.style.scrollPaddingBottom =
        height > 0 ? String(Math.ceil(height) + 8) + "px" : "";
    }

    // The bar also changes height without being redrawn: narrowing the window
    // wraps its buttons. The observer is released when the panel is closed or
    // replaced; the check inside the callback is only a fallback, because a bar
    // that was hidden all along never reports a change on removal.
    if (typeof ResizeObserver === "function") {
      const barObserver = new ResizeObserver(() => {
        if (body.isConnected === false) {
          barObserver.disconnect();
          return;
        }
        reserveSelectionBarSpace();
      });
      barObserver.observe(selectionToolbar);
      panelDismissHandler = () => barObserver.disconnect();
    }

    // Deliberate, local, current-page only. Ineligible cards carry no checkbox
    // and are simply skipped; fewer than a full page is not an error.
    function selectCurrentPage() {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (isFilterComposing()) return;
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        selectionMessage = "请等待当前移除操作完成。";
        renderSelectionToolbar();
        return;
      }
      if (scanBlocked()) {
        selectionMessage = scanHint();
        renderSelectionToolbar();
        return;
      }
      // A pending filter or another tab's note can bring different accounts
      // onto this page. Select only those shown both before and after refresh.
      const visibleBefore = new Set(eligibleVisibleUids());
      flushPendingFilterInput();
      invalidateBatchConfirmation();
      if (!refreshForSelection()) return;
      let refused = 0;
      let skipped = 0;
      let newOnPage = 0;
      for (const uid of eligibleVisibleUids()) {
        if (selectedUids.has(uid)) continue;
        if (!visibleBefore.has(uid)) {
          newOnPage += 1;
          continue;
        }
        if (protectedReasons.has(uid)) {
          skipped += 1;
          continue;
        }
        if (selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION) {
          refused += 1;
          continue;
        }
        selectedUids.add(uid);
        const input = cardSelectionInputs.get(uid);
        if (input) input.checked = true;
      }
      selectionMessage =
        (newOnPage ? "名单已变化，未勾选新出现的 " + newOnPage + " 个账号。" : "") +
        (refused > 0
          ? "一次最多选择 " +
            String(FOLLOWER_BATCH_MAX_SELECTION) +
            " 个粉丝。"
          : "") + skippedProtectedText(skipped);
      renderSelectionToolbar();
    }

    function skippedProtectedText(skipped) {
      return skipped > 0
        ? "已跳过 " + String(skipped) + " 个受保护的账号，可逐个勾选。"
        : "";
    }

    function fillEligible(record) {
      return (
        normalizeStableUid(record.uid) === record.uid &&
        !protectedReasons.has(record.uid) &&
        !selectedUids.has(record.uid) &&
        !successfullyRemovedUids.has(record.uid) &&
        !uncertainRemovalUids.has(record.uid)
      );
    }

    // Tops the selection up to the batch limit in the order of the filtered
    // results, across pages. It selects accounts the user has not scrolled to,
    // so it says how many; the confirmation still lists every one of them.
    function fillSelection() {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        selectionMessage = "请等待当前移除操作完成。";
        renderSelectionToolbar();
        return;
      }
      if (scanBlocked()) {
        selectionMessage = scanHint();
        renderSelectionToolbar();
        return;
      }
      flushPendingFilterInput();
      invalidateBatchConfirmation();
      if (!refreshForSelection()) return;
      const visible = new Set(currentPageMatches.map((match) => match.record.uid));
      let added = 0;
      let offPage = 0;
      let skipped = 0;
      for (const match of currentMatches) {
        if (selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION) break;
        const record = match.record;
        if (protectedReasons.has(record.uid) && !selectedUids.has(record.uid)) {
          skipped += 1;
        }
        if (!fillEligible(record)) continue;
        selectedUids.add(record.uid);
        added += 1;
        if (!visible.has(record.uid)) offPage += 1;
        const input = cardSelectionInputs.get(record.uid);
        if (input) input.checked = true;
      }
      selectionMessage =
        (added === 0
          ? "没有可以再选的账号。"
          : "已按顺序选中 " +
            String(added) +
            " 个" +
            (offPage > 0 ? "（" + String(offPage) + " 个不在当前页）" : "") +
            "。") + skippedProtectedText(skipped);
      renderSelectionToolbar();
    }

    function appendManualSnapshotRefresh(container) {
      const refreshButton = createElement(
        "button",
        "更新粉丝快照",
        "wfr-button"
      );
      refreshButton.type = "button";
      // A restored list blocks removals, but a scan is how it becomes usable.
      refreshButton.disabled = scanning() || staleSnapshot;
      refreshButton.addEventListener("click", updateSnapshot);
      container.append(refreshButton);
    }

    function renderBatchPanel() {
      batchConfirmation = null;
      clearNode(batchPanel);
      if (batchStatus === null) return;
      // While a batch runs, progress and the stop control are shown by the sticky
      // bar only, so the one stop control is always reachable.
      if (batchStatus.active) return;

      const summary = batchStatus.summary;
      if (summary.outcome === "COMPLETE") {
        batchPanel.append(
          createElement(
            "p",
            "已完成：" +
              String(summary.success) +
              " / " +
              String(summary.total),
            "wfr-success"
          ),
          createElement(
            "p",
            "移除已成功。已移除的账号不再列出；粉丝快照本身仍是操作前的数据。",
            "wfr-muted"
          )
        );
      } else if (summary.outcome === "STOPPED") {
        batchPanel.append(
          createElement("p", "已停止后续操作。", "wfr-muted")
        );
      } else {
        batchPanel.append(
          createElement("p", "批量移除已停止。", "wfr-error")
        );
        if (summary.failedResult && !summary.failedResult.requestSent) {
          batchPanel.append(createElement("p", followerRemovalResultMessage(summary.failedResult), "wfr-error"));
        }
      }
      addLine(batchPanel, "成功", summary.success);
      if (batchStatus.logFailures > 0) {
        batchPanel.append(createElement("p", String(batchStatus.logFailures) + " 条移除记录未能保存。", "wfr-error"));
      }
      if (summary.failure > 0) {
        addLine(batchPanel, "失败", summary.failure);
      }
      if (summary.uncertain > 0) {
        addLine(batchPanel, "结果无法确认", summary.uncertain);
      }
      addLine(batchPanel, "未执行", summary.notExecuted);
      // Straight on to the next batch, but only after a clean one: a failure or
      // an unknown result is something to look at first.
      if (
        summary.outcome === "COMPLETE" &&
        summary.failure === 0 &&
        summary.uncertain === 0 &&
        currentMatches.some((match) => fillEligible(match.record))
      ) {
        const actions = createElement("div", null, "wfr-actions");
        const nextButton = createElement(
          "button",
          "选满下一批并预览",
          "wfr-button wfr-primary"
        );
        nextButton.type = "button";
        nextButton.disabled = scanBlocked();
        nextButton.addEventListener("click", () => {
          fillSelection();
          showBatchConfirmation();
        });
        actions.append(nextButton);
        batchPanel.append(actions);
      }
      if (summary.success > 0) appendManualSnapshotRefresh(batchPanel);
    }

    // Prune against the full filtered result, never just the visible page.
    // The toolbar limit, checkbox state and reviewed list share this same set.
    function reconcileSelection() {
      if (!selectedUids.size) return [];
      const records = currentMatches
        .filter((match) =>
          selectedUids.has(match.record.uid) &&
          normalizeStableUid(match.record.uid) === match.record.uid &&
          !successfullyRemovedUids.has(match.record.uid) &&
          !uncertainRemovalUids.has(match.record.uid)
        )
        .map((match) => match.record);
      if (records.length !== selectedUids.size) {
        selectedUids.clear();
        for (const record of records) selectedUids.add(record.uid);
        selectionMessage = "已取消选择不再匹配或无法移除的账号。";
      }
      return records;
    }

    function showBatchConfirmation({ notice = "", position = null, returnTop = body.scrollTop } = {}) {
      function finishReview() {
        renderSelectionToolbar();
        body.scrollTop = returnTop;
        // A note edit in another tab may remove every match and hide the bar.
        if (!selectionToolbar.hidden) selectionCountNode.focus();
        else if (!paginationBar.hidden) paginationSummary.focus();
        else (filtersExpanded ? collapseButton : filterToggle).focus();
      }
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (isFilterComposing()) return;
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        selectionMessage = "请等待当前移除操作完成。";
        renderSelectionToolbar();
        return;
      }
      if (scanBlocked()) {
        selectionMessage = scanHint();
        return finishReview();
      }
      flushPendingFilterInput();
      dismissSingleConfirmation();
      // The list about to be reviewed is marked with the protection as it is
      // now, not as it was when the accounts were selected.
      if (!refreshForSelection()) return finishReview();
      const records = reconcileSelection();
      if (
        records.length === 0 ||
        records.length > FOLLOWER_BATCH_MAX_SELECTION
      ) {
        return finishReview();
      }
      const reviewedUids = records.map((record) => record.uid);
      const reviewedProtection = protectionSignature(reviewedUids);
      batchStatus = null;
      batchConfirmation = null;
      clearNode(batchPanel);
      const confirmation = createElement("div", null, "wfr-removal-confirm wfr-batch-preview");
      const visible = new Set(currentPageMatches.map(({ record }) => record.uid));
      const offPage = reviewedUids.filter((uid) => !visible.has(uid)).length;
      const protectedCount = reviewedUids.filter((uid) => protectedReasons.has(uid)).length;
      // Only the pauses between consecutive successes are predictable.
      const seconds = Math.ceil((records.length - 1) * FOLLOWER_BATCH_REMOVE_DELAY_MS / 1000);
      const wait = [
        seconds >= 60 ? Math.floor(seconds / 60) + " 分" : "",
        seconds % 60 ? seconds % 60 + " 秒" : "",
      ].filter(Boolean).join(" ");
      const facts = createElement("div", null, "wfr-preview-facts");
      facts.id = "wfr-batch-removal-facts";
      facts.append(
        createElement("span", "本页 " + (records.length - offPage) + " 人"),
        createElement("span", "其他页 " + offPage + " 人"),
        createElement("span", wait ? "至少等待 " + wait : "无需间隔等待")
      );
      const guidance = createElement("p", "当前账号 UID " + owner.uid + "。" +
        (position ? "名单已更新，请重新核对。" : "请逐个核对昵称和 UID。") +
        (wait ? "逐个移除，成功后间隔 " + FOLLOWER_BATCH_REMOVE_DELAY_MS / 1000 +
          " 秒，另计请求耗时。请保持本页在前台。" : ""), "wfr-muted");
      guidance.setAttribute("role", "status");
      confirmation.append(createElement("h3", "移除预览 · " + records.length + " 个粉丝"), facts, guidance);
      if (notice) {
        const message = createElement("p", notice, "wfr-error");
        message.setAttribute("role", "status");
        confirmation.append(message);
      }
      // Every selected account stays inspectable, but the list scrolls inside the
      // confirmation so the cancel/confirm controls stay on screen however many.
      const names = createElement("ul", null, "wfr-confirm-list");
      names.setAttribute("tabindex", "0");
      names.setAttribute("aria-label", "待移除的粉丝");
      for (const [index, record] of records.entries()) {
        const reason = protectedReasons.get(record.uid);
        const name = record.screenName?.trim() || "昵称未知";
        const row = createElement("li", null, "wfr-preview-account");
        const identity = createElement("span", null, "wfr-preview-identity");
        identity.append(
          createElement("strong", name),
          createElement("small", "UID " + record.uid, "wfr-hygiene-uid")
        );
        if (reason) identity.append(createElement("span", reason, "wfr-hygiene-protected"));
        const deselect = createFriendNoteButton("取消选择", "wfr-button wfr-preview-deselect");
        deselect.setAttribute("aria-label", "取消选择 " + name + "，UID " + record.uid);
        deselect.addEventListener("click", () => {
          if (batchConfirmation !== confirmation || !panelRoot?.contains(confirmation) ||
              followerRemovalInFlight || batchStatus?.active || isFilterComposing()) return;
          if (!isCurrentOwner(owner.uid)) return showToolkitHome();
          // Keep the destructive action below the same list area when a row
          // disappears, even as a short list contracts to its last account.
          const nextPosition = {
            index, scrollTop: names.scrollTop, bodyTop: body.scrollTop,
            height: typeof getComputedStyle === "function" ? getComputedStyle(names).height : "",
          };
          invalidateBatchConfirmation();
          selectedUids.delete(record.uid);
          const input = cardSelectionInputs.get(record.uid);
          if (input) input.checked = false;
          selectionMessage = "";
          // The old confirm button and the exact list it reviewed expire together.
          if (selectedUids.size) {
            showBatchConfirmation({ position: nextPosition, returnTop });
          } else {
            finishReview();
          }
        });
        row.append(identity, deselect);
        names.append(row);
      }
      const warning = createElement("p", protectionNotice +
        (protectedCount ? "名单中有 " + protectedCount + " 个受保护账号，也将一并移除。" : "") +
        "确认后将修改真实微博关系，以上账号将不再是你的粉丝，无法自动恢复。", "wfr-error");
      warning.id = "wfr-batch-removal-warning";
      confirmation.append(names, warning);
      const actions = createElement("div", null, "wfr-actions");
      const cancel = createElement("button", "取消", "wfr-button");
      const confirm = createElement(
        "button",
        "确认移除 " + String(records.length) + " 个",
        "wfr-button wfr-danger"
      );
      cancel.type = "button";
      confirm.type = "button";
      confirm.setAttribute("aria-describedby", facts.id + " " + warning.id);
      cancel.addEventListener("click", () => {
        if (batchConfirmation !== confirmation) return;
        invalidateBatchConfirmation();
        renderSelectionToolbar();
        body.scrollTop = returnTop;
        // A filter change or a scan that started while the confirmation was open
        // can hide the toolbar or disable the button, and focusing either is a
        // no-op that drops focus to the body. The filter toggle and its collapse
        // button are always exactly one of them visible.
        if (!batchRemoveButton.disabled && !selectionToolbar.hidden) {
          batchRemoveButton.focus();
        } else {
          (filtersExpanded ? collapseButton : filterToggle).focus();
        }
      });
      confirm.addEventListener("click", async () => {
        if (
          batchConfirmation !== confirmation ||
          panelRoot === null || !panelRoot.contains(confirmation)
        ) {
          return;
        }
        if (
          followerRemovalInFlight || scanBlocked() ||
          (batchStatus && batchStatus.active)
        ) {
          invalidateBatchConfirmation();
          selectionMessage = "请等待当前操作完成后重新确认。";
          return finishReview();
        }
        if (!isCurrentOwner(owner.uid)) return showToolkitHome();
        if (isFilterComposing()) return;
        flushPendingFilterInput();
        if (!refreshForSelection()) return finishReview();
        const currentRecords = reconcileSelection();
        if (
          batchConfirmation !== confirmation ||
          currentRecords.length === 0 ||
          currentRecords.length > FOLLOWER_BATCH_MAX_SELECTION ||
          currentRecords.length !== records.length ||
          currentRecords.some((record, index) => record.uid !== records[index].uid)
        ) {
          invalidateBatchConfirmation();
          selectionMessage = "选择或账号状态已变化，请重新确认。";
          showBatchConfirmation({ notice: selectionMessage, returnTop });
          renderSelectionToolbar();
          return;
        }
        if (protectionSignature(reviewedUids) !== reviewedProtection) {
          invalidateBatchConfirmation();
          selectionMessage = "名单中有账号的友人档案或关注状态已变化，请重新核对后确认。";
          showBatchConfirmation({ notice: selectionMessage, returnTop });
          renderSelectionToolbar();
          return;
        }
        cancel.disabled = true;
        confirm.disabled = true;
        batchConfirmation = null;
        await beginBatchRemoval(records);
      });
      actions.append(cancel, confirm);
      confirmation.append(actions);
      batchPanel.append(confirmation);
      batchConfirmation = confirmation;
      renderSelectionToolbar();
      // Deliberate navigation for an explicit action, never a side effect of
      // selecting a card: the confirmation and the later progress/stop control
      // both live here.
      if (position) {
        if (position.height) names.style.height = position.height;
        body.scrollTop = position.bodyTop;
        names.scrollTop = position.scrollTop;
        const row = names.children[Math.min(position.index, records.length - 1)];
        row.querySelector("button").focus({ preventScroll: true });
        return;
      }
      if (typeof batchPanel.scrollIntoView === "function") {
        batchPanel.scrollIntoView({ block: "nearest" });
      }
      cancel.focus();
    }

    // A removal request has no deadline on purpose: aborting it would not say
    // whether Weibo carried it out. The panel is locked for the whole batch,
    // though, so a request that never returns must at least tell the user the
    // one way out and what it costs.
    let stalledRequestTimer = null;

    function clearStalledRequestWatch() {
      if (stalledRequestTimer !== null) {
        clearTimeout(stalledRequestTimer);
        stalledRequestTimer = null;
      }
      if (batchStatus && batchStatus.stalled) batchStatus.stalled = false;
    }

    function watchForStalledRequest() {
      clearStalledRequestWatch();
      stalledRequestTimer = setTimeout(() => {
        stalledRequestTimer = null;
        if (!batchStatus || !batchStatus.active) return;
        batchStatus.stalled = true;
        renderSelectionToolbar();
      }, FOLLOWER_BATCH_STALL_HINT_MS);
    }

    async function beginBatchRemoval(records) {
      let logFailures = 0;
      const stopController = new AbortController();
      const lockedControls = [...filterInputs, ...filterSummary.querySelectorAll("button")]
        .filter((control) => !control.disabled);
      batchStatus = {
        stopController,
        active: true,
        current: 0,
        total: records.length,
        currentName: "",
        stopRequested: false,
        summary: null,
      };
      setPanelExitLocked(true);
      try {
        for (const control of lockedControls) control.disabled = true;
        renderSelectionToolbar();
        renderPaginationState();
        renderBatchPanel();
        refreshVisibleCards();
        stopBatchButton.focus();
        const batchPromise = startFollowerRemovalBatch(records, loaded, {
          reviewedNotes: notedUidsSnapshot,
          cancelSignal: stopController.signal,
          onProgress(progress) {
            batchStatus.waiting = progress.phase === "WAITING";
            batchStatus.current = progress.current;
            batchStatus.currentName =
              progress.record.screenName || progress.record.uid;
            if (progress.phase === "REQUESTING") watchForStalledRequest();
            renderSelectionToolbar();
          },
          onResult(entry) {
            clearStalledRequestWatch();
            if (entry.result.logFailed) logFailures += 1;
            applyRemovalResult(entry.record, entry.result);
          },
        });
        const summary = await batchPromise;
        batchStatus = {
          active: false,
          current: summary.success + summary.failure + summary.uncertain,
          total: summary.total,
          currentName: "",
          stopRequested: summary.stoppedByUser,
          logFailures,
          summary,
        };
      } finally {
        clearStalledRequestWatch();
        batchStatus.active = false;
        for (const control of lockedControls) control.disabled = false;
        syncPresetButtons();
        setPanelExitLocked(false);
      }
      if (!panelRoot?.contains(body) || !isCurrentOwner(owner.uid)) return showToolkitHome();
      // Redraw from the first page: the accounts just removed drop out of the
      // list and the next candidates move up, ready for another batch.
      const focusWasInBatchControls = batchControls.contains(document.activeElement);
      currentPage = 1;
      renderResults(false);
      renderBatchPanel();
      if (focusWasInBatchControls) {
        const result = batchPanel.children[0];
        result.setAttribute("tabindex", "-1");
        result.focus();
      }
    }

    function renderResults(resetPage, notes) {
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) return;
      if (!panelRoot?.contains(body)) return;
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      clearPendingFilterInput();
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      if (!notes && refreshStoredRemovals() === null) {
        clearNode(body);
        // Preserve the known outcome of any POSTs, but offer no further
        // selections while the protection data cannot be verified.
        currentMatches = [];
        if (batchStatus?.summary) {
          body.append(batchPanel);
          renderBatchPanel();
        }
        body.append(createElement("p", "无法读取移除保护记录。请重新打开粉丝体检或更新粉丝快照。", "wfr-error"));
        if (!batchStatus?.summary?.success) appendManualSnapshotRefresh(body);
        return;
      }
      if (resetPage) {
        currentPage = 1;
        clearSelection();
        batchStatus = null;
        clearNode(batchPanel);
      }
      clearNode(list);
      cardNodes.clear();
      cardMatches.clear();
      cardSelectionInputs.clear();
      // A card that was just removed keeps saying so until the list is next
      // redrawn; from then on it is one of the hidden ones.
      refreshProtection(notes || loadFriendNotesState(owner.uid));
      for (const field of textFilters) {
        // A partially entered number also reports an empty string.
        field.rendered = field.input.validity?.badInput ? null : field.input.value;
      }
      const invalid = filterError();
      const result = filterFollowerSnapshot(snapshot, invalid ? {} : readFilters(), notedUidsSnapshot);
      const matches = sortHygieneMatches(
        result.matches.filter((match) => !successfullyRemovedUids.has(match.record.uid)),
        sortSelect.value
      );
      const hiddenCount = result.matches.length - matches.length;
      currentMatches = matches;
      reconcileSelection();
      summaryLine.textContent =
        "快照：" +
        formatMinute(snapshot.capturedAt) +
        " · API 可见粉丝：" +
        String(snapshot.uniqueRecordCount) +
        (result.filters.activeCount === 0
          ? ""
          : " · 匹配：" +
            String(matches.length) +
            (hiddenCount > 0
              ? "（另有 " + String(hiddenCount) + " 个已移除，不再列出）"
              : ""));
      syncCurrentPreset();
      renderFilterBar(invalid ? normalizeHygieneFilters(readFilters()) : result.filters);
      prompt.textContent = invalid || "点选上方条件查看匹配的粉丝。筛选不会自动勾选账号。";
      prompt.className = invalid ? "wfr-error" : "wfr-muted";
      prompt.hidden = result.filters.activeCount !== 0;
      if (result.filters.activeCount === 0) {
        paginationSummary.textContent = "";
        paginationActions.hidden = true;
        paginationBar.hidden = true;
        currentPageMatches = [];
        currentPagination = null;
        renderPaginationState();
        renderSelectionToolbar();
        return;
      }
      if (matches.length === 0) {
        paginationSummary.textContent =
          notedUidsSnapshot === null &&
          (result.filters.noteMode !== "ALL" || result.filters.noteTag !== "")
            ? "友人档案现在无法读取，暂无法按友人档案或标签筛选。"
            : hiddenCount > 0
              ? "符合筛选条件的粉丝都已移除。"
              : "当前快照中没有符合筛选条件的 API 可见粉丝。";
        paginationActions.hidden = true;
        paginationBar.hidden = false;
        currentPageMatches = [];
        currentPagination = null;
        renderPaginationState();
        renderSelectionToolbar();
        return;
      }
      const pagination = paginateFollowerHygieneMatches(matches, currentPage);
      currentPage = pagination.page;
      currentPageMatches = pagination.records;
      currentPagination = pagination;
      paginationSummary.textContent =
        String(pagination.totalResults) +
        " 个结果 · 第 " +
        String(pagination.page) +
        " / " +
        String(pagination.totalPages) +
        " 页";
      paginationActions.hidden = false;
      paginationBar.hidden = false;
      renderPaginationState();
      for (const match of pagination.records) {
        cardMatches.set(match.record.uid, match);
        list.append(buildFollowerHygieneCard(match, removalState));
      }
      renderSelectionToolbar();
      renderBatchPanel();
    }

    previousButton.addEventListener("click", () => {
      if (batchStatus && batchStatus.active) return;
      if (currentPage <= 1) return;
      currentPage -= 1;
      batchStatus = null;
      renderResults(false);
    });
    nextButton.addEventListener("click", () => {
      if (batchStatus && batchStatus.active) return;
      currentPage += 1;
      batchStatus = null;
      renderResults(false);
    });
    selectCurrentPageButton.addEventListener("click", selectCurrentPage);
    fillSelectionButton.addEventListener("click", fillSelection);
    clearSelectionButton.addEventListener("click", () => {
      if (
        (batchStatus && batchStatus.active) ||
        followerRemovalInFlight || scanBlocked()
      ) {
        return;
      }
      clearSelection();
      renderSelectionToolbar();
    });
    function stopRemovalBatch() {
      if (!batchStatus?.active || batchStatus.stopRequested) return;
      batchStatus.stopController.abort();
      batchStatus.stopRequested = true;
      renderSelectionToolbar();
    }
    stopBatchButton.addEventListener("click", stopRemovalBatch);
    batchRemoveButton.addEventListener("click", () => showBatchConfirmation());

    // Expanding or collapsing is pure view state: it never refilters, never
    // fetches and never writes.
    filterToggle.addEventListener("click", () => {
      filtersExpanded = true;
      renderNoteTagOptions(noteTag.value);
      renderFilterBar(normalizeHygieneFilters(readFilters()));
      (presetSelect.disabled ? collapseButton : presetSelect).focus();
    });
    resetFiltersButton.addEventListener("click", () => {
      if (!canEditFilters(resetFiltersButton)) return;
      applyFilters(normalizeHygieneFilters({}));
      sortSelect.value = "SNAPSHOT";
      presetSelect.value = "";
      presetName.value = "";
      presetStatus.textContent = "";
      syncPresetButtons();
      renderResults(true);
      quickFilters[0].button.focus();
    });
    collapseButton.addEventListener("click", () => {
      filtersExpanded = false;
      renderFilterBar(normalizeHygieneFilters(readFilters()));
      filterToggle.focus();
    });

    renderPresetOptions("");
    presetSelect.addEventListener("change", () => {
      presetStatus.textContent = "";
      syncPresetButtons();
      const chosen = presets.find((preset) => preset.name === presetSelect.value);
      if (!chosen || (batchStatus && batchStatus.active)) return;
      if (chosen.invalidBounds) {
        presetStatus.textContent = "方案中的数量或注册日期无效，未应用此方案。";
        presetSelect.value = "";
        syncPresetButtons();
        return;
      }
      presetName.value = chosen.name;
      applyFilters(chosen.filters);
      renderResults(true);
    });
    async function changePreset(name, filters) {
      if (presetBusy || followerRemovalInFlight || batchStatus?.active || !name) return;
      const deleting = filters === null;
      const original = presets.find((preset) => preset.name === name);
      if (deleting && !original) return;
      presetBusy = true;
      syncPresetButtons();
      try {
        const outcome = await withHygienePresetsLock(owner.uid, () => {
          if (!isCurrentOwner(owner.uid) || !document.body.contains(body)) return { kind: "STALE" };
          const loaded = loadFollowerHygienePresetsForBackup(owner.uid);
          if (!loaded.ok) return { kind: "UNREADABLE" };
          const latest = loaded.state?.presets || [];
          const index = latest.findIndex((preset) => preset.name === name);
          if (JSON.stringify(latest[index]) !== JSON.stringify(original)) {
            return { kind: "CLASH", latest };
          }
          if (index < 0 && latest.length >= FOLLOWER_HYGIENE_PRESET_LIMIT) return { kind: "FULL", latest };
          const next = latest.slice();
          if (deleting) next.splice(index, 1);
          else if (index < 0) next.push({ name, filters });
          else next[index] = { name, filters };
          if (!saveHygienePresets(owner.uid, next)) return { kind: "FAILED", latest };
          return { kind: "SAVED", latest: next };
        });
        if (outcome?.latest) {
          presets = outcome.latest;
          renderPresetOptions(outcome.kind === "SAVED" && !deleting ? name : "");
        }
        if (outcome?.kind === "STALE") {
          presetStatus.textContent = "当前登录账号已变化，未改动方案。";
        } else if (outcome?.kind === "UNREADABLE") {
          presetStatus.textContent = unreadablePresets;
        } else if (outcome?.kind === "CLASH") {
          presetStatus.textContent = "另一个标签页已更改方案“" + name + "”。列表已更新，请核对后再操作。";
        } else if (outcome?.kind === "FULL") {
          presetStatus.textContent = "最多保存 " + String(FOLLOWER_HYGIENE_PRESET_LIMIT) + " 个方案，请先删除一个。";
        } else if (outcome?.kind === "SAVED") {
          presetStatus.textContent = deleting
            ? "已删除方案“" + name + "”。当前筛选条件没有变化。"
            : (original ? "已更新" : "已保存") + "方案“" + name + "”。";
        } else {
          presetStatus.textContent = "无法确认方案是否已" + (deleting ? "删除" : "保存") + "，请重新打开粉丝体检查看。";
        }
      } finally {
        presetBusy = false;
        syncPresetButtons();
      }
    }

    presetSave.addEventListener("click", () => {
      const name = String(presetName.value || "").trim();
      if (name === "" || name.length > FOLLOWER_HYGIENE_PRESET_NAME_MAX) {
        presetStatus.textContent = "请填写不超过 " + FOLLOWER_HYGIENE_PRESET_NAME_MAX + " 个字的方案名称。";
        return;
      }
      const invalid = filterError();
      if (invalid) {
        presetStatus.textContent = invalid;
        return;
      }
      const filters = normalizeHygieneFilters(readFilters());
      if (filters.activeCount === 0) {
        presetStatus.textContent = "请先设置至少一个筛选条件。";
        return;
      }
      return changePreset(name, hygienePresetFilters(filters));
    });
    presetDelete.addEventListener("click", () => changePreset(presetSelect.value, null));

    filterInputs = [
      mode,
      // Not a filter, but it changes which accounts "fill" would take, so it
      // resets the selection exactly as a filter change does.
      sortSelect,
      queryInput.input,
      noteMode,
      noteTag,
      ownerNotFollowing.input,
      unverified.input,
      statusesMax.input,
      statusesMin.input,
      followersMax.input,
      followersMin.input,
      friendsMax.input,
      createdAfter.input,
      createdBefore.input,
      ...sourceInputs.map((entry) => entry.input),
    ];
    const prevDismissHandler = panelDismissHandler;
    panelDismissHandler = () => {
      clearPendingFilterInput();
      if (typeof prevDismissHandler === "function") prevDismissHandler();
    };
    for (const input of filterInputs) {
      const composing = input.tagName === "INPUT" && input.type !== "checkbox"
        ? onCommittedInput(input, () => {
            clearPendingFilterInput();
            filterInputTimer = setTimeout(() => {
              filterInputTimer = null;
              if (body.isConnected !== false) renderResults(true);
            }, 160);
          }, clearPendingFilterInput)
        : null;
      const field = composing ? { input, composing, rendered: null } : null;
      if (field) textFilters.push(field);
      input.addEventListener("change", (event) => {
        if (event.isComposing || composing?.()) return;
        // Blur fires change between pressing a chip and its click. Rebuilding
        // already rendered results here would detach the pressed button.
        if (field && filterInputTimer === null && !input.validity?.badInput &&
            field.rendered === input.value) return;
        clearPendingFilterInput();
        renderResults(true);
      });
    }
    // Disabled together with the filters while a batch runs, but they are not
    // filters themselves and must not trigger a re-filter on their own.
    filterInputs.push(
      ...tagPicker.controls,
      ...quickFilters.map(({ button }) => button),
      filterToggle,
      collapseButton,
      presetSelect,
      presetName,
      presetSave,
      presetDelete,
      resetFiltersButton,
      removalLogButton
    );
    captureHygieneViewState = () => {
      // Browsers expose incomplete numbers and dates as an empty value.
      // Rebuilding the form would silently turn them into unlimited filters.
      const unfinished = filterInputs.find((input) => input.validity?.badInput);
      if (unfinished) {
        filtersExpanded = true;
        renderNoteTagOptions(noteTag.value);
        renderResults(true);
        unfinished.focus();
        return null;
      }
      flushPendingFilterInput();
      return {
        ownerUid: owner.uid,
        snapshotToken: JSON.stringify(snapshot),
        removalResults: { successfullyRemovedUids, messages: removalMessages },
        filters: readFilters(),
        tagLookup: tagPicker.view,
        preset: presetSelect.value,
        presetName: presetName.value,
        draftPreset: presets.find((entry) => entry.name === presetName.value.trim()),
        sort: sortSelect.value,
        page: currentPage,
        scrollTop: Number(body.scrollTop) || 0,
        filtersExpanded,
        selectedUids: [...selectedUids],
      };
    };

    function reloadHygiene() {
      if (isFilterComposing() || panelExitLocked || followerRemovalInFlight || !panelRoot?.contains(body)) return;
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      const saved = captureHygieneViewState();
      if (saved) showFollowerHygiene(saved);
    }
    watchRelationshipPanel(body, owner.uid, reloadHygiene, true);
    relationshipPanel.stopRemovalBatch = stopRemovalBatch;
    // A manual scan can run behind the menu, or an automatic one can start
    // while a list is open. Never carry a confirmation over a task boundary.
    relationshipPanel.onScanChange = () => {
      if (wasScanning === scanning() || !body.contains(scanNotice)) return;
      wasScanning = scanning();
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      if (!wasScanning) {
        const fresh = loadFollowerState(owner.uid);
        staleSnapshot = !fresh.ok || (fresh.raw !== loaded.raw &&
          JSON.stringify(fresh.state.latestSnapshot) !== JSON.stringify(snapshot));
      }
      renderScanNotice();
      refreshVisibleCards();
      renderSelectionToolbar();
      if (batchStatus) renderBatchPanel();
    };
    if (restoredView !== null) {
      if (isPlainObject(restoredView.filters)) {
        // These are the same tab's input values, including any errors that
        // must still prevent removal when returning from the log.
        applyFilters(restoredView.filters);
      }
      tagPicker.restore(restoredView.tagLookup);
      const draftName = restoredView.presetName || "";
      const currentPreset = presets.find((entry) => entry.name === draftName.trim());
      // Keep the pre-navigation baseline, including an unused draft name.
      // Reloading the options alone would make a concurrent save look reviewed.
      if (draftName && JSON.stringify(currentPreset) !== JSON.stringify(restoredView.draftPreset)) {
        if (storedPresets.ok) {
          presetStatus.textContent = "另一个标签页已更改同名方案。已保留筛选条件，请核对后重新填写方案名称。";
        }
      } else {
        presetName.value = draftName;
        presetSelect.value = restoredView.preset || "";
      }
      if (
        typeof restoredView.sort === "string" &&
        FOLLOWER_HYGIENE_SORTS.some(([value]) => value === restoredView.sort)
      ) {
        sortSelect.value = restoredView.sort;
      }
      filtersExpanded = Boolean(restoredView.filtersExpanded);
      if (
        typeof restoredView.page === "number" &&
        Number.isFinite(restoredView.page) &&
        restoredView.page >= 1
      ) {
        currentPage = Math.floor(restoredView.page);
      }
      if (sameSnapshot && Array.isArray(restoredView.selectedUids)) {
        for (const uid of restoredView.selectedUids) {
          if (
            normalizeStableUid(uid) === uid &&
            !successfullyRemovedUids.has(uid) &&
            selectedUids.size < FOLLOWER_BATCH_MAX_SELECTION
          ) {
            selectedUids.add(uid);
          }
        }
      }
      renderResults(false);
      if (
        typeof restoredView.scrollTop === "number" &&
        Number.isFinite(restoredView.scrollTop) &&
        restoredView.scrollTop > 0
      ) {
        body.scrollTop = restoredView.scrollTop;
      }
    } else {
      renderResults(true);
    }
  }
