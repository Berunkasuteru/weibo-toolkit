
  // The parsed file is private to validation. Keep the order and values of
  // known fields but never persist arbitrary nested data from an imported file.
  function keepBackupFields(record, fields) {
    for (const key of Object.keys(record)) {
      if (!fields.includes(key)) delete record[key];
    }
  }

  function trimBackupRelationshipState(state, follower) {
    keepBackupFields(state, ["schemaVersion", "ownerUid", "latestSnapshot", "events"]);
    for (const event of state.events) {
      if (follower) {
        keepBackupFields(event, ["id", "type", "uid", "observedAt", "displayName"]);
      } else {
        keepBackupFields(event, ["id", "type", "detectedAt", "subjectUid", "displayName", "read", "previous", "current"]);
        const field = event.type === EVENT.SCREEN_NAME_CHANGED ? "screenName"
          : event.type === EVENT.FOLLOW_ME_LOST || event.type === EVENT.FOLLOW_ME_GAINED ? "followsMe" : "visible";
        keepBackupFields(event.previous, [field]);
        keepBackupFields(event.current, [field]);
      }
    }
    const snapshot = state.latestSnapshot;
    if (!snapshot) return;
    if (follower) {
      keepBackupFields(snapshot, [
        "schemaVersion", "ownerUid", "capturedAt", "completion", "pageSizeRequested", "dataPagesRead",
        "terminalVerificationRequests", "requestsMade", "rawRecordCount", "uniqueRecordCount",
        "crossPageDuplicateCount", "hasFilteredFansState", "sinkStrategyState", "filteredVisibilityObserved",
        "optionalMetadataConflictObserved", "totalNumber", "displayTotalNumber", "followersCount", "terminalEvidence", "records",
      ]);
      keepBackupFields(snapshot.terminalEvidence, ["page", "recordCount", "previousCursor", "nextCursor", "nextPage"]);
    } else {
      keepBackupFields(snapshot, ["capturedAt", "reportedTotal", "visibleCount", "unresolvedRelationCount", "records"]);
    }
    const fields = follower
      ? ["uid", "screenName", "ownerFollowing", "followMe", "followersCount", "friendsCount", "statusesCount",
        "createdAt", "verified", "verifiedType", "sourceText", "optionalMetadataConflict"]
      : ["uid", "screenName", "following", "followsMe", "remark"];
    for (const record of snapshot.records) keepBackupFields(record, fields);
  }

  function validateBackupText(text, currentOwnerUid) {
    let backup;
    try {
      backup = JSON.parse(text);
    } catch (_) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "MALFORMED_JSON",
      };
    }

    if (!isPlainObject(backup)) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "INVALID_TOP_LEVEL",
      };
    }
    if (backup.backupFormat !== BACKUP_FORMAT) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "WRONG_BACKUP_FORMAT",
      };
    }
    if (!SUPPORTED_BACKUP_VERSIONS.includes(backup.backupVersion)) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "UNSUPPORTED_BACKUP_VERSION",
      };
    }
    if (
      typeof backup.ownerUid !== "string" ||
      normalizeStableUid(backup.ownerUid) !== backup.ownerUid
    ) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "INVALID_OWNER_UID",
      };
    }
    if (backup.ownerUid !== currentOwnerUid) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "OWNER_UID_MISMATCH",
      };
    }
    if (
      hasOwn(backup, "exportedAt") &&
      (typeof backup.exportedAt !== "string" ||
        !Number.isFinite(Date.parse(backup.exportedAt)))
    ) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "INVALID_EXPORTED_AT",
      };
    }
    const radarError = radarStateError(backup.state, backup.ownerUid);
    if (radarError) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: radarError,
      };
    }
    // v1 predates follower backup coverage: it says nothing about follower state,
    // so restoring it must leave the current follower state alone.
    let followerState = null;
    let followerCovered = false;
    if (backup.backupVersion >= 2) {
      if (!hasOwn(backup, "followerState")) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "MISSING_FOLLOWER_STATE",
        };
      }
      const followerError = backup.followerState === null
        ? null
        : followerStateError(backup.followerState, backup.ownerUid);
      if (followerError) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: followerError,
        };
      }
      followerCovered = true;
      followerState = backup.followerState;
    }
    // v1 and v2 predate Friend Notes in exactly the same way: they say nothing
    // about them, so restoring either must leave the current notes alone.
    let friendNotesState = null;
    let friendNotesCovered = false;
    if (backup.backupVersion >= 3) {
      if (!hasOwn(backup, "friendNotes")) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "MISSING_FRIEND_NOTES",
        };
      }
      if (
        backup.friendNotes !== null &&
        !isValidFriendNotesState(backup.friendNotes, backup.ownerUid)
      ) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "INVALID_FRIEND_NOTES",
        };
      }
      friendNotesCovered = true;
      friendNotesState = backup.friendNotes;
    }

    let v4DomainsCovered = false;
    let followerRemovalLog = null;
    let followerHygienePresets = null;
    let usageState = null;
    let profileVisits = null;
    if (backup.backupVersion >= 4) {
      if (!hasOwn(backup, "followerRemovalLog")) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "MISSING_FOLLOWER_REMOVAL_LOG",
        };
      }
      if (
        backup.followerRemovalLog !== null &&
        !isValidFollowerRemovalLogState(
          backup.followerRemovalLog,
          backup.ownerUid
        )
      ) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "INVALID_FOLLOWER_REMOVAL_LOG",
        };
      }
      if (!hasOwn(backup, "followerHygienePresets")) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "MISSING_FOLLOWER_HYGIENE_PRESETS",
        };
      }
      if (
        backup.followerHygienePresets !== null &&
        !isValidFollowerHygienePresetsState(backup.followerHygienePresets)
      ) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "INVALID_FOLLOWER_HYGIENE_PRESETS",
        };
      }
      if (!hasOwn(backup, "usageState")) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "MISSING_USAGE_STATE",
        };
      }
      if (backup.usageState !== null && !isValidUsageState(backup.usageState)) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "INVALID_USAGE_STATE",
        };
      }
      if (!hasOwn(backup, "profileVisits")) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "MISSING_PROFILE_VISITS",
        };
      }
      if (
        backup.profileVisits !== null &&
        !isValidProfileVisitBackupState(backup.profileVisits)
      ) {
        return {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "INVALID_PROFILE_VISITS",
        };
      }
      v4DomainsCovered = true;
      followerRemovalLog = backup.followerRemovalLog;
      followerHygienePresets =
        backup.followerHygienePresets === null
          ? null
          : normalizeFollowerHygienePresetsState(backup.followerHygienePresets);
      usageState = backup.usageState;
      profileVisits = backup.profileVisits;
    }

    trimBackupRelationshipState(backup.state, false);
    if (followerState) trimBackupRelationshipState(followerState, true);
    if (friendNotesState) {
      keepBackupFields(friendNotesState, ["schemaVersion", "ownerUid", "notes"]);
      for (const note of Object.values(friendNotesState.notes)) {
        keepBackupFields(note, ["note", "tags", "createdAt", "updatedAt"]);
      }
    }
    if (followerRemovalLog) {
      keepBackupFields(followerRemovalLog, ["schemaVersion", "ownerUid", "entries"]);
      for (const entry of followerRemovalLog.entries) keepBackupFields(entry, ["uid", "screenName", "removedAt"]);
    }
    if (usageState) {
      keepBackupFields(usageState, ["version", "currentDay", "days"]);
      keepBackupFields(usageState.currentDay, ["date", "activeSeconds", "uniquePostIds"]);
      for (const day of Object.values(usageState.days)) keepBackupFields(day, ["activeSeconds", "uniquePosts"]);
    }
    if (profileVisits) {
      for (const visit of Object.values(profileVisits)) keepBackupFields(visit, ["count", "lastVisitedAt"]);
    }

    return {
      ok: true,
      backupVersion: backup.backupVersion,
      ownerUid: backup.ownerUid,
      exportedAt: hasOwn(backup, "exportedAt") ? backup.exportedAt : null,
      state: backup.state,
      stateSerialized: JSON.stringify(backup.state),
      followerCovered,
      followerState,
      friendNotesCovered,
      friendNotesState,
      v4DomainsCovered,
      followerRemovalLog,
      followerHygienePresets,
      usageState,
      profileVisits,
    };
  }

  function selectBackupFile() {
    return new Promise((resolve, reject) => {
      const input = createElement("input");
      input.type = "file";
      input.accept = "application/json,.json";
      input.hidden = true;
      let settled = false;

      function finish(file) {
        if (settled) return;
        settled = true;
        if (input.parentNode) input.parentNode.removeChild(input);
        resolve(file || null);
      }

      input.addEventListener("change", () => {
        finish(input.files && input.files.length > 0 ? input.files[0] : null);
      });
      input.addEventListener("cancel", () => finish(null));
      document.body.append(input);
      try {
        input.click();
      } catch (error) {
        if (input.parentNode) input.parentNode.removeChild(input);
        reject(error);
      }
    });
  }

  // Damaged values have to survive rollback, including their storage type.
  const RADAR_RESTORE = Object.freeze({
    storageKey,
    withLock: withFriendRadarStateLock,
    unreadableReason: "STATE_UNREADABLE",
  });
  const FOLLOWER_RESTORE = Object.freeze({
    key: "followerState",
    storageKey: followerStorageKey,
    withLock: withFollowerStateLock,
    unreadableReason: "FOLLOWER_STATE_UNREADABLE",
  });
  const NOTES_RESTORE = Object.freeze({
    key: "friendNotesState",
    storageKey: friendNotesStorageKey,
    withLock: withFriendNotesLock,
    unreadableReason: "FRIEND_NOTES_UNREADABLE",
  });

  // Reads the exact Friend Radar bytes a restore may replace. Unlike loadState
  // it does not require them to be valid: a restore the user confirmed is the
  // way out of a damaged local value. A value that cannot be read at all, or
  // that is not a string, is still a failure, so "damaged" is never confused
  // with "absent".
  function currentFriendRadarRestoreToken(ownerUid) {
    let raw;
    try {
      raw = GM_getValue(storageKey(ownerUid), null);
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "STATE_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    if (raw === null || typeof raw === "undefined") return { ok: true, raw: null };
    if (typeof raw !== "string") {
      return { ok: false, failureKind: "STORAGE_ERROR", reason: "STATE_NOT_STRING" };
    }
    return { ok: true, raw };
  }

  // Rolling back an unverified mutation could overwrite a concurrent edit.
  function restoreStateUncertain() {
    return {
      ok: false,
      failureKind: "BACKUP_RESTORE_ERROR",
      reason: "RESTORE_STATE_UNCERTAIN",
      rollbackSucceeded: false,
    };
  }

  // Reads the exact Friend Notes bytes the user is about to review. Like the
  // follower token, absence is a real reviewed value. The bytes are not required
  // to be valid: a restore the user confirmed is also the way out of a damaged
  // local value, and the preview says so when that is what will be replaced.
  async function friendNotesUnchangedSincePreview(ownerUid, expectedRaw) {
    return withFriendNotesLock(ownerUid, () => {
      const current = readRestoreDomain(NOTES_RESTORE, ownerUid);
      if (!current.ok) return current;
      return current.token === restoreValueToken(NOTES_RESTORE, expectedRaw)
        ? { ok: true }
        : { ok: false, failureKind: "BACKUP_RESTORE_ERROR", reason: "FRIEND_NOTES_CHANGED_SINCE_PREVIEW" };
    });
  }

  const V4_RESTORE_DOMAIN_SPECS = Object.freeze([
    Object.freeze({
      key: "followerRemovalLog",
      label: "粉丝移除记录",
      storageKey: followerRemovalLogStorageKey,
      withLock: withFollowerRemovalLogLock,
      isRawObject: false,
      unreadableReason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
    }),
    Object.freeze({
      key: "followerHygienePresets",
      label: "粉丝筛选方案",
      storageKey: followerHygienePresetsStorageKey,
      withLock: (ownerUid, transaction) =>
        withExclusiveStateLock(
          "weibo-toolkit-follower-hygiene-presets-" + ownerUid,
          transaction
        ),
      isRawObject: false,
      unreadableReason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
    }),
    Object.freeze({
      key: "profileVisits",
      label: "主页访问记录",
      storageKey: profileVisitStorageKey,
      withLock: withProfileVisitsLock,
      isRawObject: true,
      unreadableReason: "PROFILE_VISITS_UNREADABLE",
    }),
    // Once this replacement invalidates other tabs' counters there must
    // be no later domain whose failure would require a meter rollback.
    Object.freeze({
      key: "usageState",
      label: "微博使用统计",
      storageKey: usageStorageKey,
      withLock: withUsageStateLock,
      isRawObject: false,
      unreadableReason: "USAGE_STATE_UNREADABLE",
    }),
  ]);

  function restoreValueToken(spec, rawValue) {
    if (rawValue === null || typeof rawValue === "undefined") {
      return null;
    }
    if (spec.isRawObject) {
      return typeof rawValue === "string"
        ? "raw:" + rawValue
        : "json:" + JSON.stringify(rawValue);
    }
    return typeof rawValue === "string"
      ? "str:" + rawValue
      : "bad:" + typeof rawValue + ":" + JSON.stringify(rawValue);
  }

  function encodeBackupTarget(spec, backupValue) {
    if (backupValue === null) {
      return { isDelete: true, storedValue: null, token: null };
    }
    if (spec.isRawObject) {
      const cloned = JSON.parse(JSON.stringify(backupValue));
      return {
        isDelete: false,
        storedValue: cloned,
        token: "json:" + JSON.stringify(cloned),
      };
    }
    const serialized = JSON.stringify(backupValue);
    return {
      isDelete: false,
      storedValue: serialized,
      token: "str:" + serialized,
    };
  }

  function readRestoreDomain(spec, ownerUid) {
    try {
      const rawValue = GM_getValue(spec.storageKey(ownerUid), null);
      return {
        ok: true,
        rawValue:
          rawValue === null || typeof rawValue === "undefined" ? null : rawValue,
        token: restoreValueToken(spec, rawValue),
      };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: spec.unreadableReason,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function readV4RestorePreviewTokens(ownerUid) {
    const tokens = {};
    for (const spec of V4_RESTORE_DOMAIN_SPECS) {
      const read = readRestoreDomain(spec, ownerUid);
      if (!read.ok) return read;
      tokens[spec.key] = read.token;
    }
    return { ok: true, tokens };
  }

  function classifyRestoreMutation(spec, ownerUid, expectedToken, failure) {
    const observed = readRestoreDomain(spec, ownerUid);
    if (!observed.ok) {
      return {
        ...failure,
        ok: false,
        mutationAttempted: true,
        outcomeUnknown: true,
      };
    }
    if (observed.token === expectedToken) {
      return {
        ...failure,
        ok: false,
        mutationAttempted: true,
        outcomeUnknown: false,
      };
    }
    return {
      ...failure,
      ok: false,
      mutationAttempted: true,
      outcomeUnknown: true,
    };
  }

  async function restoreSingleDomain(
    ownerUid,
    spec,
    backupValue,
    expectedToken
  ) {
    const target = encodeBackupTarget(spec, backupValue);
    const result = await spec.withLock(ownerUid, async () => {
      if (!isCurrentOwner(ownerUid)) {
        return { ok: false, mutationAttempted: false, failureKind: "OWNER_UID_MISMATCH" };
      }
      const current = readRestoreDomain(spec, ownerUid);
      if (!current.ok) {
        return { ...current, mutationAttempted: false, outcomeUnknown: false };
      }
      if (current.token !== expectedToken) {
        return {
          ok: false,
          mutationAttempted: false,
          outcomeUnknown: false,
          failureKind: "CONCURRENT_MODIFICATION",
        };
      }
      const key = spec.storageKey(ownerUid);
      try {
        if (spec.key === "usageState") {
          const replaced = replaceUsageRaw(ownerUid, target.storedValue, current.rawValue);
          if (!replaced.ok) return replaced;
        } else {
          if (target.isDelete) GM_deleteValue(key);
          else GM_setValue(key, target.storedValue);
          const after = readRestoreDomain(spec, ownerUid);
          if (!after.ok || after.token !== target.token) {
            const failureKind = after.token === expectedToken ? "PERSISTENCE_ERROR" : "CONCURRENT_MODIFICATION";
            return classifyRestoreMutation(spec, ownerUid, expectedToken, {
              failureKind: after.ok ? failureKind : after.failureKind,
            });
          }
        }
        return {
          ok: true,
          preRawValue: current.rawValue,
          preToken: current.token,
          restoredToken: target.token,
        };
      } catch (error) {
        return classifyRestoreMutation(spec, ownerUid, expectedToken, {
          failureKind: "PERSISTENCE_ERROR",
          errorName: error && error.name ? String(error.name) : "Error",
        });
      }
    });
    return result;
  }

  async function rollbackSingleDomain(ownerUid, committed) {
    const { spec, preRawValue, preToken, restoredToken } = committed;
    const outcome = await spec.withLock(ownerUid, async () => {
      const key = spec.storageKey(ownerUid);
      const current = readRestoreDomain(spec, ownerUid);
      if (!current.ok) return { reason: "RESTORE_STATE_UNCERTAIN" };
      if (current.token !== restoredToken) {
        return { reason: "RESTORE_CONCURRENT_STATE_CHANGED" };
      }
      try {
        if (preRawValue === null) GM_deleteValue(key);
        else GM_setValue(key, preRawValue);
        const after = readRestoreDomain(spec, ownerUid);
        return after.ok && after.token === preToken
          ? { reason: "ROLLED_BACK" }
          : { reason: "RESTORE_STATE_UNCERTAIN" };
      } catch (_) {
        return { reason: "RESTORE_STATE_UNCERTAIN" };
      }
    });
    if (outcome && outcome.failureKind === "STATE_LOCK_UNAVAILABLE") {
      return { reason: "RESTORE_STATE_UNCERTAIN" };
    }
    return outcome;
  }

  // Each short domain lock is released before taking the next. Recheck the
  // entire write set at the end: other tabs can still edit individual domains.
  function storedValuesMatch(ownerUid, committed, tokenField) {
    return committed.every((entry) => {
      const current = readRestoreDomain(entry.spec, ownerUid);
      return current.ok && current.token === entry[tokenField];
    });
  }

  async function undoBackupWrites(ownerUid, committed, failedSpec, failure) {
    const kind = failure.failureKind || "UNKNOWN_FAILURE";
    const details = failedSpec === FOLLOWER_RESTORE
      ? { followerFailureKind: kind }
      : failedSpec === NOTES_RESTORE
        ? { friendNotesFailureKind: kind }
        : { v4Domain: failedSpec.key, v4FailureKind: kind };
    // A write that may have landed must not trigger a rollback which assumes
    // it did not land. Never overwrite a newer edit to make a restore atomic.
    if (failure.outcomeUnknown) return { ...restoreStateUncertain(), ...details };
    let partial = false;
    let uncertain = false;
    for (let i = committed.length - 1; i >= 0; i -= 1) {
      const result = await rollbackSingleDomain(ownerUid, committed[i]);
      if (result.reason === "RESTORE_CONCURRENT_STATE_CHANGED") partial = true;
      else if (result.reason !== "ROLLED_BACK") uncertain = true;
    }
    if (uncertain || (!partial && !storedValuesMatch(ownerUid, committed, "preToken"))) {
      return { ...restoreStateUncertain(), ...details };
    }
    let reason;
    if (failedSpec === FOLLOWER_RESTORE) {
      reason = partial ? "RESTORE_CONCURRENT_STATE_CHANGED" : "FOLLOWER_RESTORE_FAILED_ROLLED_BACK";
    } else if (failedSpec === NOTES_RESTORE) {
      reason = partial ? "FRIEND_NOTES_RESTORE_FAILED_PARTIAL" : "FRIEND_NOTES_RESTORE_FAILED_ROLLED_BACK";
    } else {
      reason = partial ? "V4_DOMAIN_RESTORE_FAILED_PARTIAL" : "V4_DOMAIN_RESTORE_FAILED_ROLLED_BACK";
    }
    return { ok: false, failureKind: "BACKUP_RESTORE_ERROR", reason, rollbackSucceeded: !partial, ...details };
  }

  async function restoreValidatedBackup(validated, ...preview) {
    if (!isCurrentOwner(validated.ownerUid)) {
      return { ok: false, failureKind: "BACKUP_RESTORE_ERROR", reason: "OWNER_UID_MISMATCH" };
    }
    return withRelationshipTaskLock(
      validated.ownerUid,
      async () => {
        try {
          return await writeValidatedBackup(validated, ...preview);
        } catch (_) {
          return restoreStateUncertain();
        }
      }
    );
  }

  async function writeValidatedBackup(
    validated,
    expectedCurrentRaw,
    expectedFollowerRaw,
    expectedFriendNotesRaw,
    expectedV4Tokens = null
  ) {
    const currentUid = determineCurrentUid();
    if (!currentUid.ok || currentUid.uid !== validated.ownerUid) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "OWNER_UID_MISMATCH",
      };
    }

    if (validated.v4DomainsCovered && (
      !isPlainObject(expectedV4Tokens) ||
      V4_RESTORE_DOMAIN_SPECS.some((spec) => !hasOwn(expectedV4Tokens, spec.key) || expectedV4Tokens[spec.key] === undefined)
    )) {
      return {
        ok: false,
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "V4_PREVIEW_TOKENS_MISSING",
      };
    }

    if (validated.friendNotesCovered) {
      const unchanged = await friendNotesUnchangedSincePreview(
        validated.ownerUid,
        expectedFriendNotesRaw
      );
      if (!unchanged.ok) return unchanged;
    }

    // The value previewed to the user is not trusted after the wait: the current
    // bytes are read again inside the lock and the restore is refused unless
    // they are exactly the previewed ones. Bytes, not a parsed state: a damaged
    // value the preview said would be replaced must still match.
    const initial = await withFriendRadarStateLock(
      validated.ownerUid,
      async () => {
        // The account can change while waiting for the first write lock.
        // Once writes start, finish or roll back the same owner's transaction.
        const lockedOwner = determineCurrentUid();
        if (!lockedOwner.ok || lockedOwner.uid !== validated.ownerUid) {
          return { ok: false, failureKind: "BACKUP_RESTORE_ERROR", reason: "OWNER_UID_MISMATCH" };
        }
        const fresh = currentFriendRadarRestoreToken(validated.ownerUid);
        if (!fresh.ok) return fresh;
        if (fresh.raw !== expectedCurrentRaw) {
          return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
        }
        const persisted = persistState(validated.ownerUid, validated.state, fresh.raw);
        // The pre-write comparison above already passed, so from here the write
        // has been attempted and a failure no longer proves nothing was stored.
        // One bounded re-read inside this lock is used only to prove that the
        // bytes are still the pre-restore ones; anything else is uncertain.
        if (!persisted.ok) {
          return friendRadarRestoreWriteOutcome(
            validated.ownerUid,
            fresh.raw,
            persisted
          );
        }
        const reloaded = loadState(validated.ownerUid);
        if (!reloaded.ok) return restoreStateUncertain();
        if (reloaded.raw !== validated.stateSerialized) {
          return friendRadarRestoreWriteOutcome(validated.ownerUid, fresh.raw, {
            ok: false,
            failureKind: "CONCURRENT_MODIFICATION",
          });
        }
        return {
          ok: true,
          state: reloaded.state,
          preRestoreRaw: fresh.raw,
          restoredRaw: reloaded.raw,
        };
      }
    );
    if (!initial.ok) return initial;

    const ownerUid = validated.ownerUid;
    const committed = [{
      spec: RADAR_RESTORE,
      preRawValue: initial.preRestoreRaw,
      preToken: restoreValueToken(RADAR_RESTORE, initial.preRestoreRaw),
      restoredToken: restoreValueToken(RADAR_RESTORE, initial.restoredRaw),
    }];
    const remaining = [];
    if (validated.followerCovered) {
      remaining.push([FOLLOWER_RESTORE, restoreValueToken(FOLLOWER_RESTORE, expectedFollowerRaw)]);
    }
    if (validated.friendNotesCovered) {
      remaining.push([NOTES_RESTORE, restoreValueToken(NOTES_RESTORE, expectedFriendNotesRaw)]);
    }
    if (validated.v4DomainsCovered) {
      for (const spec of V4_RESTORE_DOMAIN_SPECS) remaining.push([spec, expectedV4Tokens[spec.key]]);
    }
    for (const [spec, expectedToken] of remaining) {
      const result = await restoreSingleDomain(ownerUid, spec, validated[spec.key], expectedToken);
      if (!result.ok) return undoBackupWrites(ownerUid, committed, spec, result);
      committed.push({ spec, ...result });
    }
    if (!storedValuesMatch(ownerUid, committed, "restoredToken")) return restoreStateUncertain();
    if (validated.v4DomainsCovered) reloadUsageStateAfterRestore(ownerUid);
    return {
      ok: true,
      state: initial.state,
      followerRestored: validated.followerCovered,
      friendNotesRestored: validated.friendNotesCovered,
      v4DomainsRestored: validated.v4DomainsCovered,
    };
  }

  // Runs inside the Friend Radar lock after persistState attempted the restore
  // write. A single re-read proves non-mutation or nothing at all; it never
  // retries and never turns a failed attempt into a success.
  function friendRadarRestoreWriteOutcome(ownerUid, preRestoreRaw, failure) {
    let observedRaw;
    try {
      observedRaw = GM_getValue(storageKey(ownerUid), null);
    } catch (_) {
      return restoreStateUncertain();
    }
    if (observedRaw === preRestoreRaw) return { ...failure, unchanged: true };
    return restoreStateUncertain();
  }

  function snapshotRecordCount(state) {
    return state.latestSnapshot ? state.latestSnapshot.records.length : 0;
  }

  // Every other durable operation refuses to start while any of the three is in
  // flight. Restore writes both module states, so it must obey the same gate at
  // entry and again at the confirmation click, after the user wait.
  function restoreBlockedByRunningOperation() {
    return backupRestoreSelecting || anyRelationshipTaskBusy();
  }

  function usageBackupSummary(state) {
    return state === null
      ? "无使用统计"
      : `${Object.keys(state.days).length + 1} 天（最近日期 ${state.currentDay.date}）`;
  }

  function friendNoteCount(state) {
    return state === null ? 0 : Object.keys(state.notes).length;
  }

  // friendNotesPreview.current is the interpretation of the exact bytes that
  // become the restore's expected value, so the numbers shown here describe
  // precisely what a confirmation would replace.
  function showRestorePreview(
    validated,
    currentLoaded,
    expectedFollowerRaw,
    friendNotesPreview,
    expectedV4Tokens = null
  ) {
    const body = showPanel("恢复备份", true);
    if (!panelRoot?.contains(body)) return;
    if (validated.v4DomainsCovered) {
      usagePreviewOwnerUid = validated.ownerUid;
      panelDismissHandler = () => {
        usagePreviewOwnerUid = null;
        if (usageRuntimeOwnerUid === validated.ownerUid) usageLastHeartbeatMonotonic = usageMonotonicNow();
      };
    }
    body.append(
      createElement(
        "p",
        validated.v4DomainsCovered
          ? "恢复后，当前账号的关系雷达数据、粉丝快照、粉丝变化记录、友人档案及移除记录/筛选方案/使用统计/主页访问记录将被此备份完整替换。"
          : validated.followerCovered
            ? "恢复后，当前账号的关系雷达数据、粉丝快照和粉丝变化记录将被此备份完整替换。"
            : "恢复后，当前账号的关系雷达数据将被此备份完整替换；此备份不包含粉丝快照和粉丝变化记录，它们将保持不变。",
        "wfr-error"
      )
    );
    if (!currentLoaded.ok) {
      body.append(
        createElement(
          "p",
          "当前的关系雷达本地数据无法读取：可能已损坏，也可能由更新版本的脚本写入。确认后它将被备份内容替换，且无法先行导出。",
          "wfr-error"
        )
      );
    }
    const currentNotes = friendNotesPreview.current;
    if (validated.friendNotesCovered) {
      body.append(
        createElement(
          "p",
          "此备份还包含友人档案：当前账号手写的全部备注和标签也将被备份中的内容完整替换，不做合并。",
          "wfr-error"
        )
      );
    } else {
      body.append(
        createElement(
          "p",
          currentNotes.ok
            ? `此备份不包含友人档案，当前的 ${friendNoteCount(
                currentNotes.state
              )} 条友人档案将保持不变。`
            : "此备份不包含友人档案，当前的友人档案数据将保持不变。",
          "wfr-muted"
        )
      );
    }
    body.append(
      createElement(
        "p",
        "建议先导出当前数据作为备份。",
        "wfr-muted"
      )
    );
    addLine(body, "备份账号 UID", validated.ownerUid);
    if (validated.exportedAt !== null) {
      addLine(body, "备份导出时间", formatTime(validated.exportedAt));
    }
    addLine(
      body,
      "当前事件数",
      currentLoaded.ok
        ? currentLoaded.state.events.length
        : "无法读取（将被备份内容替换）"
    );
    addLine(body, "备份事件数", validated.state.events.length);
    addLine(
      body,
      "当前快照记录数",
      currentLoaded.ok
        ? snapshotRecordCount(currentLoaded.state)
        : "无法读取（将被备份内容替换）"
    );
    addLine(body, "备份快照记录数", snapshotRecordCount(validated.state));
    const unreadable = "无法读取（将被备份内容替换）";
    if (validated.followerCovered) {
      const current = loadFollowerState(validated.ownerUid);
      addLine(body, "当前粉丝快照记录数", current.ok ? snapshotRecordCount(current.state) : unreadable);
      addLine(body, "当前粉丝变化事件数", current.ok ? current.state.events.length : unreadable);
      addLine(body, "备份粉丝快照记录数", validated.followerState ? snapshotRecordCount(validated.followerState) : "无粉丝快照");
      addLine(
        body,
        "备份中的粉丝变化事件数",
        validated.followerState === null
          ? "无粉丝快照"
          : validated.followerState.events.length
      );
    }
    if (validated.friendNotesCovered) {
      const backupNotes = validated.friendNotesState;
      addLine(
        body,
        "当前友人档案数",
        currentNotes.ok
          ? friendNoteCount(currentNotes.state)
          : "无法读取（将被备份内容替换）"
      );
      addLine(
        body,
        "备份友人档案数",
        backupNotes === null ? "无友人档案" : friendNoteCount(backupNotes)
      );
      if (currentNotes.ok) {
        const onlyCurrent = Object.keys(currentNotes.state.notes).filter(
          (uid) => backupNotes === null || !hasOwn(backupNotes.notes, uid)
        ).length;
        addLine(
          body,
          "恢复后将被移除的当前档案",
          `${onlyCurrent} 条（备份中没有）`
        );
      }
    }
    if (validated.v4DomainsCovered) {
      const logs = loadFollowerRemovalLogForBackup(validated.ownerUid);
      const presets = loadFollowerHygienePresetsForBackup(validated.ownerUid);
      const meter = loadUsageStateForBackup(validated.ownerUid);
      const visits = loadProfileVisitsForBackup(validated.ownerUid);
      addLine(body, "当前粉丝移除记录数", logs.ok ? logs.state?.entries.length ?? 0 : unreadable);
      addLine(body, "当前粉丝筛选方案数", presets.ok ? presets.state?.presets.length ?? 0 : unreadable);
      addLine(body, "当前使用统计", meter.ok ? usageBackupSummary(meter.state) : unreadable);
      addLine(body, "当前主页访问记录数", visits.ok ? Object.keys(visits.visits || {}).length : unreadable);
      addLine(
        body,
        "备份粉丝移除记录数",
        validated.followerRemovalLog === null
          ? "无移除记录"
          : validated.followerRemovalLog.entries.length
      );
      addLine(
        body,
        "备份粉丝筛选方案数",
        validated.followerHygienePresets === null
          ? "无筛选方案"
          : validated.followerHygienePresets.presets.length
      );
      addLine(body, "备份使用统计", usageBackupSummary(validated.usageState));
      addLine(
        body,
        "备份主页访问记录数",
        validated.profileVisits === null
          ? "无主页访问记录"
          : Object.keys(validated.profileVisits).length
      );
    } else {
      body.append(
        createElement(
          "p",
          "此备份不包含粉丝移除记录、筛选方案、使用统计和主页访问记录，这些本地数据将保持不变。",
          "wfr-muted"
        )
      );
    }

    const actions = createElement("div", null, "wfr-actions");
    const exportButton = createElement("button", "先备份当前数据", "wfr-button");
    const confirmButton = createElement(
      "button",
      "确认完整替换",
      "wfr-button wfr-primary"
    );
    exportButton.type = "button";
    confirmButton.type = "button";
    exportButton.disabled = !currentLoaded.ok;
    const status = createElement("p", "", "wfr-muted");
    status.setAttribute("role", "status");
    exportButton.addEventListener("click", async () => {
      if (exportButton.disabled || !panelRoot?.contains(body)) return;
      if (!isCurrentOwner(validated.ownerUid)) return showToolkitHome();
      exportButton.disabled = true;
      confirmButton.disabled = true;
      status.textContent = "正在备份当前数据…";
      try {
        const saved = await saveCurrentBackup();
        status.className = saved.ok ? "wfr-muted" : "wfr-error";
        status.textContent = !saved.ok
          ? "当前数据未能备份。" + failureText(saved)
          : saved.saveResult.cancelled
            ? "导出已取消。"
            : saved.saveResult.method === "save-picker"
              ? "当前数据已保存。"
              : "已请求浏览器下载当前备份，请确认文件已保存。";
      } finally {
        exportButton.disabled = false;
        confirmButton.disabled = false;
      }
    });
    confirmButton.addEventListener("click", async () => {
      if (confirmButton.disabled || !panelRoot?.contains(body)) return;
      exportButton.disabled = true;
      confirmButton.disabled = true;
      if (restoreBlockedByRunningOperation()) {
        showFailure("恢复备份失败", {
          failureKind: "UPDATE_ALREADY_RUNNING",
        });
        return;
      }
      // The outcome of a restore must be seen, and showing it replaces the
      // panel. So the preview stays put until the transaction has ended: the
      // user cannot leave it, open something else and have that replaced.
      status.textContent = "正在恢复备份，请勿刷新或关闭页面…";
      status.setAttribute("tabindex", "-1");
      status.focus();
      backupRestoreRunning = true;
      setPanelExitLocked(true);
      syncBeforeUnloadGuard();
      let restored;
      try {
        restored = await restoreValidatedBackup(
          validated,
          currentLoaded.raw,
          expectedFollowerRaw,
          friendNotesPreview.expectedRaw,
          expectedV4Tokens
        );
      } catch (error) {
        restored = {
          ok: false,
          failureKind: "BACKUP_RESTORE_ERROR",
          reason: "RESTORE_STATE_UNCERTAIN",
          errorName: error && error.name ? String(error.name) : "Error",
        };
      } finally {
        backupRestoreRunning = false;
        setPanelExitLocked(false);
        syncBeforeUnloadGuard();
      }
      if (!restored.ok) {
        showFailure("恢复备份失败", restored);
        return;
      }
      const { ownerUid } = validated;
      if (unseenManualRadarResult?.ownerUid === ownerUid) unseenManualRadarResult = null;
      if (restored.followerRestored && unseenManualFollowerResult?.ownerUid === ownerUid) unseenManualFollowerResult = null;
      if (unseenManualAllResult?.ownerUid === ownerUid) unseenManualAllResult = null;
      lastManualUpdateByOwner.delete(ownerUid);
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      refreshActiveProfile(ownerUid, restored.v4DomainsRestored ? validated.profileVisits : undefined);
      // An open profile panel would otherwise keep showing the replaced note.
      if (restored.friendNotesRestored) rebuildProfileFriendNotes();
      showUnreadBadgeForState(restored.state);
      const success = showPanel("备份已恢复", true);
      success.append(createElement("p", "备份已恢复。", "wfr-success"));
      addLine(success, "事件数", restored.state.events.length);
      addLine(success, "快照记录数", snapshotRecordCount(restored.state));
      addLine(
        success,
        "粉丝快照和粉丝变化记录",
        restored.followerRestored ? "已一并恢复" : "未包含在此备份中，保持不变"
      );
      addLine(
        success,
        "友人档案",
        restored.friendNotesRestored
          ? `已一并恢复（${friendNoteCount(validated.friendNotesState)} 条）`
          : "未包含在此备份中，保持不变"
      );
      addLine(
        success,
        "移除记录、筛选方案、使用统计与主页访问记录",
        restored.v4DomainsRestored ? "已一并恢复" : "未包含在此备份中，保持不变"
      );
    });
    actions.append(exportButton, confirmButton);
    body.append(actions, status);
  }

  async function restoreBackup() {
    if (backupRestoreSelecting) return;
    if (restoreBlockedByRunningOperation()) {
      showFailure("恢复备份", {
        failureKind: "UPDATE_ALREADY_RUNNING",
      });
      return;
    }
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showFailure("恢复备份", uidResult);
      return;
    }
    backupRestoreSelecting = true;
    try {
      await prepareRestorePreview(uidResult);
    } finally {
      backupRestoreSelecting = false;
    }
  }

  async function prepareRestorePreview(uidResult) {
    const originalPanel = panelRoot;
    function canPreview() {
      if (panelRoot !== originalPanel) return false;
      if (!isCurrentOwner(uidResult.uid)) {
        showFailure("恢复备份", { failureKind: "BACKUP_RESTORE_ERROR", reason: "OWNER_UID_MISMATCH" });
        return false;
      }
      if (anyRelationshipTaskBusy()) {
        showFailure("恢复备份", { failureKind: "UPDATE_ALREADY_RUNNING" });
        return false;
      }
      return true;
    }
    let file;
    try {
      file = await selectBackupFile();
    } catch (error) {
      if (!canPreview()) return;
      showFailure("恢复备份", {
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "FILE_READ_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      });
      return;
    }
    if (!canPreview()) return;
    if (file === null) {
      announceCancelWithoutReplacingPanel("恢复已取消。");
      return;
    }

    // Event histories grow over time. Warn before allocating both the input
    // string and its parsed copy without making large genuine exports unusable.
    if (
      file.size > 32 * 1024 * 1024 &&
      !window.confirm("备份超过 32 MiB，读取和校验可能占用较多内存。继续读取吗？")
    ) {
      announceCancelWithoutReplacingPanel("恢复已取消。");
      return;
    }
    let text;
    try {
      text = await file.text();
    } catch (error) {
      if (!canPreview()) return;
      showFailure("恢复备份", {
        failureKind: "BACKUP_RESTORE_ERROR",
        reason: "FILE_READ_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      });
      return;
    }
    if (!canPreview()) return;
    const validated = validateBackupText(text, uidResult.uid);
    if (!validated.ok) {
      showFailure("恢复备份", validated);
      return;
    }
    if (validated.v4DomainsCovered && usageRuntimeOwnerUid === uidResult.uid) {
      // Let a write already in progress settle before capturing the preview.
      if (usageFlushInFlight) await usageFlushInFlight;
      if (!canPreview()) return;
      if (loadUsageStateForBackup(uidResult.uid).ok) {
        const flushed = await flushUsageState();
        if (!canPreview()) return;
        if (!flushed.ok) return showFailure("恢复备份", { ...flushed, usageOperation: "flush" });
      }
    }
    let currentLoaded = loadState(uidResult.uid);
    if (!currentLoaded.ok) {
      // A damaged value does not block the restore that would replace it, as
      // long as its exact bytes can be read: they become the expected value the
      // user reviews and the write is checked against.
      const token = currentFriendRadarRestoreToken(uidResult.uid);
      if (!token.ok || token.raw === null) {
        showFailure("恢复备份", currentLoaded);
        return;
      }
      currentLoaded = { ok: false, raw: token.raw };
    }

    // The follower bytes the user is about to review become this restore's
    // expected value, exactly as the Friend Radar raw already does. A v1 backup
    // touches no follower state, so it neither needs nor reads the token.
    let expectedFollowerRaw = null;
    if (validated.followerCovered) {
      const followerToken = readRestoreDomain(FOLLOWER_RESTORE, uidResult.uid);
      if (!followerToken.ok) {
        showFailure("恢复备份", followerToken);
        return;
      }
      expectedFollowerRaw = followerToken.rawValue;
    }
    // Friend Notes follow the same rule. For a v1/v2 backup the notes are only
    // read to tell the user they stay as they are; an unreadable value there
    // blocks nothing, because that restore never touches it.
    const friendNotesToken = readRestoreDomain(NOTES_RESTORE, uidResult.uid);
    if (validated.friendNotesCovered && !friendNotesToken.ok) {
      showFailure("恢复备份", friendNotesToken);
      return;
    }
    let expectedV4Tokens = null;
    if (validated.v4DomainsCovered) {
      const v4Preview = readV4RestorePreviewTokens(uidResult.uid);
      if (!v4Preview.ok) {
        showFailure("恢复备份", v4Preview);
        return;
      }
      expectedV4Tokens = v4Preview.tokens;
    }
    showRestorePreview(
      validated,
      currentLoaded,
      expectedFollowerRaw,
      {
        expectedRaw: friendNotesToken.ok ? friendNotesToken.rawValue : null,
        current: friendNotesToken.ok
          ? friendNotesStateFromRaw(friendNotesToken.rawValue, uidResult.uid)
          : friendNotesToken,
      },
      expectedV4Tokens
    );
  }

  function backupExportError(backupStage, error) {
    const tagged = new Error("Backup export failed");
    tagged.name = error && error.name ? String(error.name) : "Error";
    tagged.backupStage = backupStage;
    return tagged;
  }

  // Browser-managed Blob download, shared by the backup and event exports.
  // Failures reuse the export stage names so the failure UI stays consistent.
  function downloadFile(content, filename, mimeType) {
    let blob;
    try {
      blob = new Blob([content], { type: mimeType });
    } catch (error) {
      throw backupExportError("FALLBACK_CREATE_BLOB", error);
    }
    let objectUrl;
    try {
      objectUrl = URL.createObjectURL(blob);
    } catch (error) {
      throw backupExportError("FALLBACK_CREATE_URL", error);
    }
    let link;
    try {
      link = createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.hidden = true;
      document.body.append(link);
      link.click();
    } catch (error) {
      throw backupExportError("FALLBACK_TRIGGER_DOWNLOAD", error);
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_REVOKE_DELAY_MS);
      if (link?.parentNode) link.parentNode.removeChild(link);
    }
  }

  function announceCancelWithoutReplacingPanel(text) {
    setLauncherStatus(text, AUTO_STATUS_DURATION_MS);
    if (
      panelExitLocked ||
      !panelRoot ||
      typeof panelRoot.querySelector !== "function"
    ) {
      return;
    }
    const body = panelRoot.querySelector(".wfr-body");
    if (!body) return;
    const existing = panelRoot.querySelector(".wfr-inline-cancel-status");
    if (existing) {
      existing.textContent = text;
      return;
    }
    const note = createElement("p", text, "wfr-muted wfr-inline-cancel-status");
    note.setAttribute("role", "status");
    note.setAttribute("aria-live", "polite");
    if (body.childNodes.length > 0) body.insertBefore(note, body.childNodes[0]);
    else body.append(note);
  }

  async function saveBackup(json, filename) {
    const pickerWindow = resolveSaveFilePickerWindow();
    if (pickerWindow !== null) {
      let fileHandle;
      try {
        fileHandle = await pickerWindow.showSaveFilePicker.call(pickerWindow, {
          suggestedName: filename,
          types: [
            {
              description: "JSON backup",
              accept: { "application/json": [".json"] },
            },
          ],
        });
      } catch (error) {
        const errorName = error && error.name ? String(error.name) : "Error";
        if (errorName === "AbortError") return { cancelled: true };
        if (errorName !== "NotAllowedError" && errorName !== "SecurityError") {
          throw backupExportError("PICKER_OPEN", error);
        }
        downloadFile(json, filename, BACKUP_MIME);
        return { method: "browser-download", filename };
      }

      let writable;
      try {
        writable = await fileHandle.createWritable();
      } catch (error) {
        throw backupExportError("CREATE_WRITABLE", error);
      }
      try {
        await writable.write(json);
      } catch (error) {
        await abortWritableStreamQuietly(writable);
        throw backupExportError("WRITE_FILE", error);
      }
      try {
        await writable.close();
      } catch (error) {
        await abortWritableStreamQuietly(writable);
        throw backupExportError("CLOSE_FILE", error);
      }
      return {
        method: "save-picker",
        filename:
          typeof fileHandle.name === "string" && fileHandle.name.length > 0
            ? fileHandle.name
            : filename,
      };
    }

    downloadFile(json, filename, BACKUP_MIME);
    return { method: "browser-download", filename };
  }

  function readCurrentBackup(uidResult) {
    const loaded = loadState(uidResult.uid);
    if (!loaded.ok) {
      return loaded;
    }
    // Only the last successfully persisted follower state is exported; an
    // unreadable one fails the export rather than silently backing up "none".
    const followerLoaded = loadFollowerState(uidResult.uid);
    if (!followerLoaded.ok) {
      return followerLoaded;
    }
    const followerStateForBackup =
      followerLoaded.raw === null ? null : followerLoaded.state;
    // Hand-written notes obey the same rule: unreadable notes fail the export
    // instead of producing a backup that claims there were none.
    const friendNotesLoaded = loadFriendNotesState(uidResult.uid);
    if (!friendNotesLoaded.ok) {
      return friendNotesLoaded;
    }
    const friendNotesForBackup =
      friendNotesLoaded.raw === null ? null : friendNotesLoaded.state;
    const removalLogLoaded = loadFollowerRemovalLogForBackup(uidResult.uid);
    if (!removalLogLoaded.ok) {
      return removalLogLoaded;
    }
    const presetsLoaded = loadFollowerHygienePresetsForBackup(uidResult.uid);
    if (!presetsLoaded.ok) {
      return presetsLoaded;
    }
    const usageLoaded = loadUsageStateForBackup(uidResult.uid);
    if (!usageLoaded.ok) {
      return usageLoaded;
    }
    const profileVisitsLoaded = loadProfileVisitsForBackup(uidResult.uid);
    if (!profileVisitsLoaded.ok) {
      return profileVisitsLoaded;
    }
    const v4DomainsForBackup = {
      followerRemovalLog: removalLogLoaded.state,
      followerHygienePresets: presetsLoaded.state,
      usageState: usageLoaded.state,
      profileVisits: profileVisitsLoaded.visits,
    };

    const v4Raw = {
      followerRemovalLog: removalLogLoaded.raw,
      followerHygienePresets: presetsLoaded.raw,
      profileVisits: profileVisitsLoaded.visits,
      usageState: usageLoaded.raw,
    };
    const original = [
      [RADAR_RESTORE, loaded.raw],
      [FOLLOWER_RESTORE, followerLoaded.raw],
      [NOTES_RESTORE, friendNotesLoaded.raw],
      ...V4_RESTORE_DOMAIN_SPECS.map((spec) => [spec, v4Raw[spec.key]]),
    ].map(([spec, raw]) => ({ spec, token: restoreValueToken(spec, raw) }));
    if (!storedValuesMatch(uidResult.uid, original, "token")) {
      return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
    }
    return { ok: true, loaded, followerStateForBackup, friendNotesForBackup, v4DomainsForBackup };
  }

  async function saveCurrentBackup() {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) return uidResult;
    // Include this tab's activity up to the export, even between two timer
    // ticks. The file picker itself must not hold the lock. Without Web Locks
    // the meter cannot start, but a read-only export is still available.
    const data = pageLockManager() === null
      ? readCurrentBackup(uidResult)
      : await withRelationshipTaskLock(uidResult.uid, async () => {
          if (usageRuntimeOwnerUid === uidResult.uid) {
            if (usageFlushInFlight) await usageFlushInFlight;
            if (!isCurrentOwner(uidResult.uid)) return { ok: false, failureKind: "UID_UNAVAILABLE" };
            const flushed = await flushUsageState();
            if (!flushed.ok) return { ...flushed, usageOperation: "flush" };
          }
          return readCurrentBackup(uidResult);
        });
    if (!data.ok) return data;
    if (!isCurrentOwner(uidResult.uid)) return { ok: false, failureKind: "UID_UNAVAILABLE" };
    const { loaded, followerStateForBackup, friendNotesForBackup, v4DomainsForBackup } = data;
    const exportedAt = new Date();
    const filename = backupFilename(uidResult.uid, exportedAt);
    let saveResult;
    try {
      const backup = createBackup(
        uidResult.uid,
        loaded.state,
        followerStateForBackup,
        exportedAt,
        friendNotesForBackup,
        v4DomainsForBackup
      );
      const json = serializeBackup(backup);
      saveResult = await saveBackup(json, filename);
    } catch (error) {
      return {
        failureKind: "BACKUP_EXPORT_ERROR",
        backupStage: error && error.backupStage ? String(error.backupStage) : "PREPARE_BACKUP",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }

    return { ...data, uidResult, saveResult };
  }

  async function exportBackup() {
    const originalPanel = panelRoot;
    const saved = await saveCurrentBackup();
    if (panelRoot !== originalPanel) {
      const message = !saved.ok ? "备份导出失败，请重新导出。"
        : saved.saveResult.cancelled ? "导出已取消。"
        : saved.saveResult.method === "save-picker" ? "备份已保存。"
        : "已请求浏览器下载备份。";
      setLauncherStatus(message, AUTO_STATUS_DURATION_MS);
      return;
    }
    if (!saved.ok) return showFailure("导出备份", saved);
    const { uidResult, loaded, followerStateForBackup, friendNotesForBackup, v4DomainsForBackup, saveResult } = saved;
    if (!isCurrentOwner(uidResult.uid)) return showToolkitHome();
    if (saveResult.cancelled) {
      announceCancelWithoutReplacingPanel("导出已取消。");
      return;
    }

    const nativeSave = saveResult.method === "save-picker";
    const body = showPanel(
      nativeSave ? "备份已保存" : "已请求浏览器下载备份",
      true
    );
    if (!nativeSave) {
      body.append(
        createElement(
          "p",
          "备份已交给浏览器下载，保存位置及最终文件名由浏览器下载设置决定。",
          "wfr-success"
        )
      );
    }
    addLine(body, "账号 UID", uidResult.uid);
    addLine(
      body,
      "已有快照",
      loaded.state.latestSnapshot ? "是" : "否"
    );
    addLine(body, "事件数", loaded.state.events.length);
    addLine(
      body,
      "粉丝变化事件数",
      followerStateForBackup === null
        ? "无粉丝快照"
        : followerStateForBackup.events.length
    );
    addLine(
      body,
      "友人档案数",
      friendNotesForBackup === null
        ? "无友人档案"
        : friendNoteCount(friendNotesForBackup)
    );
    addLine(
      body,
      "粉丝移除记录数",
      v4DomainsForBackup.followerRemovalLog === null
        ? "无移除记录"
        : v4DomainsForBackup.followerRemovalLog.entries.length
    );
    addLine(
      body,
      "粉丝筛选方案数",
      v4DomainsForBackup.followerHygienePresets === null
        ? "无筛选方案"
        : v4DomainsForBackup.followerHygienePresets.presets.length
    );
    addLine(
      body,
      "使用统计",
      usageBackupSummary(v4DomainsForBackup.usageState)
    );
    addLine(
      body,
      "主页访问记录数",
      v4DomainsForBackup.profileVisits === null
        ? "无主页访问记录"
        : Object.keys(v4DomainsForBackup.profileVisits).length
    );
    addLine(body, nativeSave ? "文件名" : "建议文件名", saveResult.filename);
  }

  // Each list holds a local snapshot for the account that opened it.
  function canExportList(ownerUid, status) {
    const current = determineCurrentUid();
    if (current.ok && current.uid === ownerUid) return true;
    status.textContent = "无法确认仍是原登录账号，没有导出。请重新打开列表。";
    return false;
  }

  function deliverTableExport({
    panelTitle = "已请求浏览器下载导出文件",
    failureTitle,
    successText,
    formatLabel,
    filename,
    mimeType,
    content,
    countLabel,
    count,
    onBack,
  }) {
    try {
      downloadFile(content, filename, mimeType);
    } catch (error) {
      showFailure(
        failureTitle || panelTitle,
        {
          failureKind: "EVENT_EXPORT_ERROR",
          exportStage:
            error && error.backupStage ? String(error.backupStage) : "PREPARE_EXPORT",
          errorName: error && error.name ? String(error.name) : "Error",
        },
        onBack
      );
      return false;
    }

    const body = showPanel(panelTitle, onBack);
    body.append(createElement("p", successText, "wfr-success"));
    addLine(body, "格式", formatLabel);
    addLine(body, "建议文件名", filename);
    addLine(body, countLabel, count);
    return true;
  }

  // Read-only: builds a document from the already loaded state and hands it to the
  // browser download path. Friend Radar storage is never touched.
  function exportEvents(ownerUid, events, format, onBack) {
    const spec = EVENT_EXPORT_FORMATS[format];
    const exportedAt = new Date();
    const filename = eventExportFilename(ownerUid, exportedAt, spec.extension);
    deliverTableExport({
      panelTitle: "已请求浏览器下载事件",
      failureTitle: "导出事件",
      successText:
        "事件文件已交给浏览器下载，保存位置及最终文件名由浏览器下载设置决定。",
      formatLabel: spec.label,
      filename,
      mimeType: spec.mimeType,
      content: spec.build(ownerUid, events, exportedAt),
      countLabel: "已导出事件数",
      count: events.length,
      onBack,
    });
  }
