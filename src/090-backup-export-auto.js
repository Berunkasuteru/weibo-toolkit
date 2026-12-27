
  function exportTimestamp(exportedAt) {
    return exportedAt
      .toISOString()
      .replace(/[-:]/g, "")
      .replace("T", "-")
      .replace(/\.\d{3}Z$/, "");
  }

  function backupFilename(ownerUid, exportedAt) {
    return `weibo-toolkit-friend-radar-${ownerUid}-${exportTimestamp(
      exportedAt
    )}.json`;
  }

  function namedExportFilename(prefix, ownerUid, exportedAt, extension) {
    return `${prefix}-${ownerUid}-${exportTimestamp(exportedAt)}.${extension}`;
  }

  function eventExportFilename(ownerUid, exportedAt, extension) {
    return namedExportFilename(
      "weibo-toolkit-friend-radar-events",
      ownerUid,
      exportedAt,
      extension
    );
  }

  // followerState is always present in v2: an object reproduces the durable
  // follower state, and an explicit null records that none existed at backup
  // time. A missing field can only come from v1, where the format simply had no
  // concept of follower state.
  //
  // friendNotes follows the same rule from v3 on: the durable Friend Notes
  // state, or an explicit null when none was stored. The caller must say which;
  // an omitted argument is refused rather than exported as "no notes".
  //
  // From v4 on, extraDomains explicitly declares coverage (object or null) for
  // followerRemovalLog, followerHygienePresets, usageState, and profileVisits.
  function createBackup(
    ownerUid,
    state,
    followerState,
    exportedAt,
    friendNotesState,
    extraDomains
  ) {
    if (state.ownerUid !== ownerUid) {
      throw new Error("Backup owner UID mismatch");
    }
    if (followerState !== null && followerState.ownerUid !== ownerUid) {
      throw new Error("Backup follower owner UID mismatch");
    }
    if (typeof friendNotesState === "undefined") {
      throw new Error("Backup friend notes coverage not stated");
    }
    if (friendNotesState !== null && friendNotesState.ownerUid !== ownerUid) {
      throw new Error("Backup friend notes owner UID mismatch");
    }
    if (!isPlainObject(extraDomains)) {
      throw new Error("Backup v4 domain coverage not stated");
    }
    for (const key of [
      "followerRemovalLog",
      "followerHygienePresets",
      "usageState",
      "profileVisits",
    ]) {
      if (typeof extraDomains[key] === "undefined") {
        throw new Error(`Backup ${key} coverage not stated`);
      }
    }
    const {
      followerRemovalLog,
      followerHygienePresets,
      usageState,
      profileVisits,
    } = extraDomains;
    if (
      followerRemovalLog !== null &&
      followerRemovalLog.ownerUid !== ownerUid
    ) {
      throw new Error("Backup follower removal log owner UID mismatch");
    }
    return {
      backupFormat: BACKUP_FORMAT,
      backupVersion: BACKUP_VERSION,
      exportedAt: exportedAt.toISOString(),
      appVersion: APP_VERSION,
      ownerUid,
      state,
      followerState,
      friendNotes: friendNotesState,
      followerRemovalLog,
      followerHygienePresets,
      usageState,
      profileVisits,
    };
  }

  function serializeBackup(backup) {
    return `${JSON.stringify(backup, null, 2)}\n`;
  }

  // CSV and Markdown are human/analysis exports of observed event history.
  // The JSON backup above remains the only recovery format.
  const UTF8_BOM = String.fromCharCode(0xfeff);
  const EVENT_EXPORT_COLUMNS = Object.freeze([
    "检测时间",
    "事件类型",
    "事件说明",
    "UID",
    "记录昵称",
    "变化前",
    "变化后",
    "状态",
  ]);

  const EXPORT_SCOPE_NOTES = Object.freeze([
    "本文件仅包含 Weibo Toolkit 实际观察并保存的关系事件，不是微博上的完整真实关系历史。",
    "关系雷达只读取接口可见的关注列表，不会抓取完整粉丝列表，因此“开始关注你 / 停止关注你”只覆盖它能观察到的账号。",
    "“从你的可见关注列表消失”只表示该账号不再出现在可见关注列表中，本工具无法判断原因。",
  ]);

  function eventExportRow(event) {
    const transition = eventTransition(event);
    return [
      event.detectedAt,
      event.type,
      EVENT_LABELS[event.type] || event.type,
      event.subjectUid,
      event.displayName,
      transition ? transition.previous : "",
      transition ? transition.current : "",
      event.read ? "已读" : "未读",
    ];
  }

  // A stored nickname beginning with =, +, - or @ would be evaluated as a formula
  // by Excel/WPS, so exported cells starting that way are kept as literal text.
  function neutralizeSpreadsheetFormula(text) {
    return /^\s*[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
  }

  function csvField(value) {
    return `"${neutralizeSpreadsheetFormula(String(value)).replace(/"/g, '""')}"`;
  }

  function buildExportCsv(columns, rows) {
    // The BOM stops Excel/WPS from guessing a legacy codepage; CRLF follows RFC 4180.
    const body = [columns, ...rows]
      .map((row) => row.map(csvField).join(","))
      .join("\r\n");
    return `${UTF8_BOM}${body}\r\n`;
  }

  function buildEventCsv(events) {
    return buildExportCsv(
      EVENT_EXPORT_COLUMNS,
      sortEventsNewestFirst(events).map(eventExportRow)
    );
  }

  function markdownCell(value) {
    return String(value)
      .replace(/\r\n?|[\n\u2028\u2029]/g, " ")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/[\\|\[\]\x60*_~]/g, "\\$&");
  }

  function buildExportMarkdownTable(columns, rows) {
    return [
      `| ${columns.join(" | ")} |`,
      `| ${columns.map(() => "---").join(" | ")} |`,
      ...rows.map((row) => `| ${row.map(markdownCell).join(" | ")} |`),
    ];
  }

  function buildEventMarkdown(ownerUid, events, exportedAt) {
    const ordered = sortEventsNewestFirst(events);
    const lines = [
      "# Weibo Toolkit 关系事件导出",
      "",
      `- 账号 UID：${ownerUid}`,
      `- 导出时间：${exportedAt.toISOString()}`,
      `- 已导出事件数：${ordered.length}`,
      `- Weibo Toolkit 版本：${APP_VERSION}`,
      "",
      EXPORT_SCOPE_NOTES.map((note) => `> ${note}`).join("\n>\n"),
      "",
      "## 已观察事件（按检测时间从新到旧）",
      "",
    ];
    if (ordered.length === 0) {
      lines.push("暂无已存事件。", "");
      return lines.join("\n");
    }
    lines.push(
      ...buildExportMarkdownTable(
        EVENT_EXPORT_COLUMNS,
        ordered.map(eventExportRow)
      ),
      ""
    );
    return lines.join("\n");
  }

  const EVENT_EXPORT_FORMATS = Object.freeze({
    csv: {
      label: "CSV",
      extension: "csv",
      mimeType: "text/csv;charset=utf-8",
      build: (ownerUid, events) => buildEventCsv(events),
    },
    markdown: {
      label: "Markdown",
      extension: "md",
      mimeType: "text/markdown;charset=utf-8",
      build: buildEventMarkdown,
    },
  });

  function loadAutoInterval(ownerUid) {
    try {
      const value = GM_getValue(`${AUTO_INTERVAL_PREFIX}${ownerUid}`, 0);
      if (!AUTO_INTERVAL_HOURS.includes(value)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "AUTO_INTERVAL_INVALID",
        };
      }
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function saveAutoInterval(ownerUid, value) {
    const key = `${AUTO_INTERVAL_PREFIX}${ownerUid}`;
    try {
      GM_setValue(key, value);
      if (GM_getValue(key, null) !== value) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  function loadLastAutomaticAttempt(ownerUid) {
    try {
      const value = GM_getValue(`${AUTO_ATTEMPT_PREFIX}${ownerUid}`, null);
      if (value === null || typeof value === "undefined") {
        return { ok: true, value: null };
      }
      if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "AUTO_ATTEMPT_INVALID",
        };
      }
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function saveLastAutomaticAttempt(ownerUid, attemptedAt) {
    const key = `${AUTO_ATTEMPT_PREFIX}${ownerUid}`;
    try {
      GM_setValue(key, attemptedAt);
      if (GM_getValue(key, null) !== attemptedAt) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  const AUTOMATIC_OUTCOME_VALUES = Object.freeze([
    "SUCCESS",
    "FAILURE",
    "SKIPPED",
  ]);
  const AUTOMATIC_SKIP_FAILURE_KINDS = Object.freeze([
    "STALE_SCAN",
  ]);
  const AUTOMATIC_OUTCOME_REASON_LABELS = Object.freeze({
    STALE_SCAN: "已有更新的快照",
    NETWORK_ERROR: "网络请求失败",
    REQUEST_TIMEOUT: "请求超时",
    HTTP_ERROR: "接口请求失败",
    LOGIN_REQUIRED: "登录状态失效",
    CHALLENGE_OR_UNEXPECTED_RESPONSE: "遇到验证页面或异常响应",
    NON_JSON_RESPONSE: "接口响应异常",
    UNEXPECTED_CONTENT_TYPE: "接口响应类型异常",
    UNEXPECTED_SCHEMA: "接口数据校验失败",
    PAGINATION_FAILURE: "分页完整性校验失败",
    HARD_REQUEST_CEILING_REACHED: "达到请求安全上限",
    FOLLOWER_SAFETY_CEILING_REACHED: "达到请求安全上限",
    MAX_REQUESTS_REACHED: "达到请求安全上限",
    FOLLOWER_REQUEST_CEILING_REACHED: "达到请求安全上限",
    ACCOUNT_CHANGED_DURING_SCAN: "登录账号不一致或已变化，请刷新微博",
    SESSION_UNVERIFIED: "无法核实登录账号，请刷新微博",
    STORAGE_ERROR: "本地数据读取失败",
    PERSISTENCE_ERROR: "本地保存失败",
    CONCURRENT_MODIFICATION: "检测到并发修改",
    STATE_LOCK_UNAVAILABLE: "浏览器锁不可用",
    LOCK_UNAVAILABLE: "浏览器锁不可用",
    LOCK_REQUEST_FAILED: "浏览器锁请求失败",
    UNKNOWN_FAILURE: "未能确认原因",
  });

  function sanitizedAutomaticOutcomeCode(value) {
    return typeof value === "string" &&
      value.length <= 64 &&
      /^[A-Z0-9_]+$/.test(value)
      ? value
      : null;
  }

  function automaticOutcomeFromResult(attemptedAt, result) {
    const failureKind = sanitizedAutomaticOutcomeCode(result.failureKind);
    const reason = sanitizedAutomaticOutcomeCode(result.reason);
    return {
      attemptedAt,
      outcome: result.ok
        ? "SUCCESS"
        : AUTOMATIC_SKIP_FAILURE_KINDS.includes(failureKind)
          ? "SKIPPED"
          : "FAILURE",
      ...(failureKind === null ? {} : { failureKind }),
      ...(reason === null ? {} : { reason }),
    };
  }

  function loadAutomaticOutcome(prefix, ownerUid) {
    try {
      const value = GM_getValue(prefix + ownerUid, null);
      if (value === null || typeof value === "undefined") {
        return { ok: true, value: null };
      }
      if (
        !isPlainObject(value) ||
        typeof value.attemptedAt !== "string" ||
        !Number.isFinite(Date.parse(value.attemptedAt)) ||
        !AUTOMATIC_OUTCOME_VALUES.includes(value.outcome) ||
        (hasOwn(value, "failureKind") &&
          sanitizedAutomaticOutcomeCode(value.failureKind) === null) ||
        (hasOwn(value, "reason") &&
          sanitizedAutomaticOutcomeCode(value.reason) === null)
      ) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "AUTO_OUTCOME_INVALID",
        };
      }
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function saveAutomaticOutcome(prefix, ownerUid, attemptedAt, result) {
    const key = prefix + ownerUid;
    const value = automaticOutcomeFromResult(attemptedAt, result);
    try {
      GM_setValue(key, value);
      if (JSON.stringify(GM_getValue(key, null)) !== JSON.stringify(value)) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  function describeAutomaticOutcome(value) {
    if (value === null) return "—";
    if (value.outcome === "SUCCESS") return "成功";
    const detail =
      AUTOMATIC_OUTCOME_REASON_LABELS[value.reason] ||
      AUTOMATIC_OUTCOME_REASON_LABELS[value.failureKind] ||
      "原因未能确认";
    return value.outcome === "SKIPPED"
      ? "已跳过（" + detail + "）"
      : "失败（" + detail + "）";
  }

  const UNPAIRED_AUTOMATIC_OUTCOME_LABEL = "尚无对应结果记录";

  // The attempt timestamp is the identity of one automatic run. An outcome
  // record only describes the displayed attempt when it carries that exact
  // token, so the two records are compared as strings with no tolerance: an
  // attempt whose outcome never landed must never borrow an older result.
  function resolveAutomaticAttemptOutcome(lastAttempt, lastOutcome) {
    const attempt = typeof lastAttempt === "string" ? lastAttempt : null;
    const outcome = isPlainObject(lastOutcome) ? lastOutcome : null;
    if (attempt === null) {
      // An outcome with no recorded attempt is leftover metadata, not a result
      // that can be attributed to anything currently displayed.
      return { paired: false, state: outcome === null ? "NONE" : "ORPHANED" };
    }
    if (outcome === null) return { paired: false, state: "MISSING" };
    if (outcome.attemptedAt !== attempt) {
      return { paired: false, state: "MISMATCHED" };
    }
    return { paired: true, state: "PAIRED", outcome };
  }

  function describeAutomaticOutcomeForAttempt(lastAttempt, lastOutcome) {
    const resolved = resolveAutomaticAttemptOutcome(lastAttempt, lastOutcome);
    if (resolved.paired) return describeAutomaticOutcome(resolved.outcome);
    return resolved.state === "NONE" ? "—" : UNPAIRED_AUTOMATIC_OUTCOME_LABEL;
  }

  function evaluateAutomaticUpdateEligibility(ownerUid, nowMilliseconds) {
    const interval = loadAutoInterval(ownerUid);
    if (!interval.ok) return interval;
    if (interval.value === 0) {
      return { ok: true, eligible: false, reason: "DISABLED" };
    }

    const loaded = loadState(ownerUid);
    if (!loaded.ok) return loaded;
    if (loaded.state.latestSnapshot === null) {
      return { ok: true, eligible: false, reason: "NO_SUCCESSFUL_BASELINE" };
    }
    const successfulAt = Date.parse(loaded.state.latestSnapshot.capturedAt);
    const thresholdMilliseconds = interval.value * 60 * 60 * 1000;
    if (nowMilliseconds - successfulAt < thresholdMilliseconds) {
      return { ok: true, eligible: false, reason: "THRESHOLD_NOT_REACHED" };
    }

    const lastAttempt = loadLastAutomaticAttempt(ownerUid);
    if (!lastAttempt.ok) return lastAttempt;
    if (
      lastAttempt.value !== null &&
      nowMilliseconds - Date.parse(lastAttempt.value) <
        AUTO_ATTEMPT_COOLDOWN_MS
    ) {
      return { ok: true, eligible: false, reason: "ATTEMPT_COOLDOWN" };
    }
    return {
      ok: true,
      eligible: true,
      intervalHours: interval.value,
      lastSuccessfulAt: loaded.state.latestSnapshot.capturedAt,
    };
  }

  function loadFollowerAutoInterval(ownerUid) {
    try {
      const value = GM_getValue(
        FOLLOWER_AUTO_INTERVAL_PREFIX + ownerUid,
        0
      );
      if (!AUTO_INTERVAL_HOURS.includes(value)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_AUTO_INTERVAL_INVALID",
        };
      }
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function saveFollowerAutoInterval(ownerUid, value) {
    const key = FOLLOWER_AUTO_INTERVAL_PREFIX + ownerUid;
    try {
      GM_setValue(key, value);
      if (GM_getValue(key, null) !== value) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  function loadFollowerLastAutomaticAttempt(ownerUid) {
    try {
      const value = GM_getValue(
        FOLLOWER_AUTO_ATTEMPT_PREFIX + ownerUid,
        null
      );
      if (value === null || typeof value === "undefined") {
        return { ok: true, value: null };
      }
      if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_AUTO_ATTEMPT_INVALID",
        };
      }
      return { ok: true, value };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function saveFollowerLastAutomaticAttempt(ownerUid, attemptedAt) {
    const key = FOLLOWER_AUTO_ATTEMPT_PREFIX + ownerUid;
    try {
      GM_setValue(key, attemptedAt);
      if (GM_getValue(key, null) !== attemptedAt) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  function evaluateFollowerAutomaticUpdateEligibility(
    ownerUid,
    nowMilliseconds
  ) {
    const interval = loadFollowerAutoInterval(ownerUid);
    if (!interval.ok) return interval;
    if (interval.value === 0) {
      return { ok: true, eligible: false, reason: "DISABLED" };
    }
    const loaded = loadFollowerState(ownerUid);
    if (!loaded.ok) return loaded;
    if (loaded.state.latestSnapshot !== null) {
      const successfulAt = Date.parse(
        loaded.state.latestSnapshot.capturedAt
      );
      const thresholdMilliseconds = interval.value * 60 * 60 * 1000;
      if (nowMilliseconds - successfulAt < thresholdMilliseconds) {
        return {
          ok: true,
          eligible: false,
          reason: "THRESHOLD_NOT_REACHED",
        };
      }
    }
    const lastAttempt = loadFollowerLastAutomaticAttempt(ownerUid);
    if (!lastAttempt.ok) return lastAttempt;
    if (
      lastAttempt.value !== null &&
      nowMilliseconds - Date.parse(lastAttempt.value) <
        AUTO_ATTEMPT_COOLDOWN_MS
    ) {
      return { ok: true, eligible: false, reason: "ATTEMPT_COOLDOWN" };
    }
    return {
      ok: true,
      eligible: true,
      intervalHours: interval.value,
      lastSuccessfulAt:
        loaded.state.latestSnapshot === null
          ? null
          : loaded.state.latestSnapshot.capturedAt,
    };
  }
