
  // Friend Notes: what the user wrote about another account, by hand. It is the
  // only durable module whose content Toolkit never observes for itself, so it is
  // kept in its own versioned state and never mixed with Friend Radar or follower
  // facts. Nicknames and relationship history shown beside a note are always
  // derived from those existing states at display time, never copied in here.
  const FRIEND_NOTES_SCHEMA_VERSION = 1;
  const FRIEND_NOTES_STORAGE_PREFIX = "weiboToolkit.friendNotes.v1.";
  const FRIEND_NOTES_LOCK_PREFIX = "weibo-toolkit-friend-notes-state-";
  const SHOW_PROFILE_FRIEND_NOTES_KEY =
    "weiboToolkit.page.showProfileFriendNotes.v1";
  const FRIEND_NOTE_MAX_LENGTH = 1000;
  const FRIEND_NOTE_TAG_MAX_LENGTH = 20;
  const FRIEND_NOTE_MAX_TAGS = 12;
  const FRIEND_NOTES_MAX_PROFILES = 2000;
  const FRIEND_NOTES_PAGE_SIZE = 20;
  const PROFILE_FRIEND_NOTES_ID = "wfr-profile-friend-notes";

  let friendNoteEditorSequence = 0;
  let friendNoteDetailView = null;
  let profileFriendNotesContext = null;
  // An SPA navigation can remove the host without closing the page. Retain
  // only dirty editors, with their original conflict tokens, in this tab.
  const suspendedProfileDrafts = new Map();
  const suspendedPanelDrafts = new Map();
  let profileFriendNotesObserver = null;
  let profileFriendNotesDiscoveryTimer = null;
  let profileFriendNotesDiscoveryCount = 0;
  let profileFriendNotesEnsureScheduled = false;

  function friendNotesStorageKey(ownerUid) {
    return FRIEND_NOTES_STORAGE_PREFIX + ownerUid;
  }

  function emptyFriendNotesState(ownerUid) {
    return {
      schemaVersion: FRIEND_NOTES_SCHEMA_VERSION,
      ownerUid,
      notes: {},
    };
  }

  function normalizeFriendNoteText(value) {
    return typeof value === "string"
      ? value.replace(/\r\n?/g, "\n").trim()
      : null;
  }

  function normalizeFriendNoteTag(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : null;
  }

  function friendNoteInvalid(reason) {
    return { ok: false, failureKind: "FRIEND_NOTE_INVALID", reason };
  }

  // Blank tags are dropped and duplicates collapse, so a draft can never turn
  // whitespace into a stored value. Lengths count UTF-16 units, which is exactly
  // what the editor's maxlength enforces.
  function validateFriendNoteDraft(draft) {
    if (!isPlainObject(draft)) return friendNoteInvalid("DRAFT_NOT_OBJECT");
    const note = normalizeFriendNoteText(draft.note);
    if (note === null) return friendNoteInvalid("NOTE_NOT_TEXT");
    if (note.length > FRIEND_NOTE_MAX_LENGTH) {
      return friendNoteInvalid("NOTE_TOO_LONG");
    }
    if (!Array.isArray(draft.tags)) return friendNoteInvalid("TAGS_NOT_LIST");
    const tags = [];
    for (const candidate of draft.tags) {
      const tag = normalizeFriendNoteTag(candidate);
      if (tag === null) return friendNoteInvalid("TAG_NOT_TEXT");
      if (tag === "" || tags.includes(tag)) continue;
      if (tag.length > FRIEND_NOTE_TAG_MAX_LENGTH) {
        return friendNoteInvalid("TAG_TOO_LONG");
      }
      tags.push(tag);
    }
    if (tags.length > FRIEND_NOTE_MAX_TAGS) {
      return friendNoteInvalid("TOO_MANY_TAGS");
    }
    return { ok: true, note, tags };
  }

  function isValidFriendNoteTimestamp(value) {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
  }

  // A stored record must already be in the exact form a save would produce and
  // must carry content: an empty note with no tags is never a record.
  function isValidFriendNoteRecord(record) {
    if (
      !isPlainObject(record) ||
      !isValidFriendNoteTimestamp(record.createdAt) ||
      !isValidFriendNoteTimestamp(record.updatedAt)
    ) {
      return false;
    }
    const checked = validateFriendNoteDraft(record);
    return Boolean(
      checked.ok &&
        checked.note === record.note &&
        checked.tags.length === record.tags.length &&
        checked.tags.every((tag, index) => tag === record.tags[index]) &&
        (checked.note !== "" || checked.tags.length > 0)
    );
  }

  function isValidFriendNotesState(state, ownerUid) {
    if (
      !isPlainObject(state) ||
      state.schemaVersion !== FRIEND_NOTES_SCHEMA_VERSION ||
      state.ownerUid !== ownerUid ||
      !isPlainObject(state.notes)
    ) {
      return false;
    }
    const subjectUids = Object.keys(state.notes);
    if (subjectUids.length > FRIEND_NOTES_MAX_PROFILES) return false;
    return subjectUids.every(
      (uid) =>
        normalizeStableUid(uid) === uid &&
        isValidFriendNoteRecord(state.notes[uid])
    );
  }

  // Interprets one exact stored value. Absence is a valid empty state; anything
  // unreadable, malformed or written by a newer schema is a failure that callers
  // must surface, never a reason to start over from empty.
  function friendNotesStateFromRaw(raw, ownerUid) {
    if (raw === null || typeof raw === "undefined") {
      return { ok: true, state: emptyFriendNotesState(ownerUid), raw: null };
    }
    if (typeof raw !== "string") {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FRIEND_NOTES_NOT_STRING",
      };
    }
    let state;
    try {
      state = JSON.parse(raw);
    } catch (_) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FRIEND_NOTES_MALFORMED",
      };
    }
    if (
      isPlainObject(state) &&
      hasOwn(state, "schemaVersion") &&
      state.schemaVersion !== FRIEND_NOTES_SCHEMA_VERSION
    ) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FRIEND_NOTES_SCHEMA_UNSUPPORTED",
      };
    }
    if (!isValidFriendNotesState(state, ownerUid)) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FRIEND_NOTES_SCHEMA_INVALID",
      };
    }
    return { ok: true, state, raw };
  }

  function loadFriendNotesState(ownerUid) {
    let raw;
    try {
      raw = GM_getValue(friendNotesStorageKey(ownerUid), null);
    } catch (error) {
      invalidatePanelState("notes");
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FRIEND_NOTES_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    return readPanelState("notes", ownerUid, raw ?? null, friendNotesStateFromRaw);
  }

  // Owner-scoped cross-tab serialization, mirroring the other durable modules.
  // The transaction must stay local and short: no fetch, no delay, no UI wait.
  async function withFriendNotesLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      FRIEND_NOTES_LOCK_PREFIX + ownerUid,
      transaction
    );
  }

  // Unlocked helper: callers must already hold the Friend Notes lock. It writes
  // exact bytes (or restores absence) and verifies them. After a failed attempt
  // one bounded re-read is used solely to prove that the previous bytes are
  // still stored; it never retries and never upgrades a failure to success.
  function writeFriendNotesRaw(ownerUid, nextRaw, previousRaw) {
    const key = friendNotesStorageKey(ownerUid);
    const storedRaw = () => GM_getValue(key, null);
    let failure;
    try {
      if (nextRaw === null) GM_deleteValue(key);
      else GM_setValue(key, nextRaw);
      if (storedRaw() === nextRaw) return { ok: true };
      failure = {
        failureKind: "PERSISTENCE_ERROR",
        reason: "WRITE_NOT_VERIFIED",
      };
    } catch (error) {
      failure = {
        failureKind: "PERSISTENCE_ERROR",
        reason: "WRITE_FAILED",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    let outcomeUnknown = true;
    try {
      outcomeUnknown = storedRaw() !== previousRaw;
    } catch (_) {
      // An unreadable value proves nothing about what is stored.
    }
    return { ...failure, ok: false, mutationAttempted: true, outcomeUnknown };
  }

  // Identity of one stored record as an editor saw it. A save carries the token
  // of the version it started from, so an edit based on a version another tab
  // has since replaced is detected instead of silently winning.
  function friendNoteRecordToken(record) {
    return record === null
      ? null
      : JSON.stringify([
          record.note,
          record.tags,
          record.createdAt,
          record.updatedAt,
        ]);
  }

  // The single write path for one profile. Everything that decides the outcome
  // is read inside the lock: the live owner, the stored state, and the version
  // the caller based its edit on. An empty draft removes the profile, so blank
  // input can never leave a meaningless record behind.
  async function saveFriendNote(
    ownerUid,
    subjectUid,
    draft,
    expectedToken,
    savedAt
  ) {
    if (
      typeof ownerUid !== "string" ||
      typeof subjectUid !== "string" ||
      normalizeStableUid(ownerUid) !== ownerUid ||
      normalizeStableUid(subjectUid) !== subjectUid
    ) {
      return friendNoteInvalid("SUBJECT_UID_UNAVAILABLE");
    }
    if (subjectUid === ownerUid) return friendNoteInvalid("SUBJECT_IS_OWNER");
    if (!isValidFriendNoteTimestamp(savedAt)) {
      return friendNoteInvalid("INVALID_TIMESTAMP");
    }
    const checked = validateFriendNoteDraft(draft);
    if (!checked.ok) return checked;
    const owner = determineCurrentUid();
    if (!owner.ok) return owner;
    if (owner.uid !== ownerUid) {
      return { ok: false, failureKind: "FRIEND_NOTE_OWNER_CHANGED" };
    }

    return await withFriendNotesLock(ownerUid, async () => {
      const lockedOwner = determineCurrentUid();
      if (!lockedOwner.ok || lockedOwner.uid !== ownerUid) {
        return { ok: false, failureKind: "FRIEND_NOTE_OWNER_CHANGED" };
      }
      const loaded = loadFriendNotesState(ownerUid);
      if (!loaded.ok) return loaded;
      const current = hasOwn(loaded.state.notes, subjectUid)
        ? loaded.state.notes[subjectUid]
        : null;
      if (friendNoteRecordToken(current) !== expectedToken) {
        return { ok: false, failureKind: "FRIEND_NOTE_CONFLICT", current };
      }

      const empty = checked.note === "" && checked.tags.length === 0;
      if (empty && current === null) {
        return { ok: true, record: null, token: null, changed: false };
      }
      if (
        current !== null &&
        current.note === checked.note &&
        current.tags.length === checked.tags.length &&
        current.tags.every((tag, index) => tag === checked.tags[index])
      ) {
        return { ok: true, record: current, token: expectedToken, changed: false };
      }

      const nextNotes = { ...loaded.state.notes };
      let record = null;
      if (empty) {
        delete nextNotes[subjectUid];
      } else {
        if (
          current === null &&
          Object.keys(nextNotes).length >= FRIEND_NOTES_MAX_PROFILES
        ) {
          return friendNoteInvalid("TOO_MANY_PROFILES");
        }
        record = {
          note: checked.note,
          tags: checked.tags,
          createdAt: current === null ? savedAt : current.createdAt,
          updatedAt: savedAt,
        };
        nextNotes[subjectUid] = record;
      }
      const written = writeFriendNotesRaw(
        ownerUid,
        JSON.stringify({
          schemaVersion: FRIEND_NOTES_SCHEMA_VERSION,
          ownerUid,
          notes: nextNotes,
        }),
        loaded.raw
      );
      if (!written.ok) return written;
      return {
        ok: true,
        record,
        token: friendNoteRecordToken(record),
        changed: true,
      };
    });
  }

  function friendNoteFailureText(result) {
    if (result.failureKind === "FRIEND_NOTE_INVALID") {
      const reasons = {
        NOTE_TOO_LONG: `备注不能超过 ${FRIEND_NOTE_MAX_LENGTH} 个字。`,
        TAG_TOO_LONG: `每个标签不能超过 ${FRIEND_NOTE_TAG_MAX_LENGTH} 个字。`,
        TOO_MANY_TAGS: `每个档案最多 ${FRIEND_NOTE_MAX_TAGS} 个标签。`,
        TOO_MANY_PROFILES: `友人档案已达到 ${FRIEND_NOTES_MAX_PROFILES} 条上限，请先删除不再需要的档案。`,
        SUBJECT_UID_UNAVAILABLE: "无法可靠识别目标账号的 UID，未保存。",
        SUBJECT_IS_OWNER: "不能为当前登录账号自己建立友人档案。",
      };
      return reasons[result.reason] || "备注或标签内容无效，未保存。";
    }
    if (result.failureKind === "PERSISTENCE_ERROR") {
      return result.outcomeUnknown === false
        ? "保存失败，已确认本地友人档案没有被更改。"
        : "保存结果无法确认。请重新打开此档案核对内容后，再决定是否重试。";
    }
    if (result.failureKind === "STORAGE_ERROR") {
      return result.reason === "FRIEND_NOTES_SCHEMA_UNSUPPORTED"
        ? "友人档案由更新版本的 Toolkit 写入，当前版本无法读取，未做任何更改。"
        : "友人档案本地数据无法读取。为避免覆盖，Toolkit 没有重置或更改这些数据。";
    }
    const labels = {
      UID_UNAVAILABLE: "无法可靠识别当前登录账号，未保存。",
      FRIEND_NOTE_OWNER_CHANGED: "当前登录账号已变化，未保存。请刷新页面后再试。",
      STATE_LOCK_UNAVAILABLE:
        "浏览器暂时无法提供跨标签页保护，未保存。请稍后重试。",
    };
    return labels[result.failureKind] || "保存失败，结果未能确认。";
  }

  // One row per saved profile. Names and relationship facts come from the same
  // derivation the profile page uses, read from the states as they are now, so
  // evidence that has been cleared or replaced stops matching immediately.
  function deriveFriendNoteEntries(notesState, friendState, followerState) {
    const factsIndex = buildProfileLocalFactsIndex(friendState, followerState);
    return Object.keys(notesState.notes)
      .map((uid) => {
        const facts = factsIndex.get(uid);
        return {
          uid,
          record: notesState.notes[uid],
          facts,
          displayName: facts.currentName === null ? uid : facts.currentName,
        };
      })
      .sort(
        (left, right) =>
          Date.parse(right.record.updatedAt) - Date.parse(left.record.updatedAt) ||
          left.uid.localeCompare(right.uid)
      );
  }

  function friendNoteMatchesSearchText(noteRecord, normalizedNeedle) {
    if (!noteRecord || normalizedNeedle === "") return false;
    if (
      typeof noteRecord.note === "string" &&
      noteRecord.note.toLowerCase().includes(normalizedNeedle)
    ) {
      return true;
    }
    return (
      Array.isArray(noteRecord.tags) &&
      noteRecord.tags.some(
        (tag) =>
          typeof tag === "string" && tag.toLowerCase().includes(normalizedNeedle)
      )
    );
  }

  function matchesFriendNoteQuery(entry, query) {
    const needle = String(query).trim().toLowerCase();
    if (needle === "") return true;
    if (friendNoteMatchesSearchText(entry.record, needle)) return true;
    const haystacks = [entry.uid, ...entry.facts.historicalNames];
    if (entry.facts.currentName !== null) haystacks.push(entry.facts.currentName);
    return haystacks.some((text) => text.toLowerCase().includes(needle));
  }

  function filterFriendNoteEntries(entries, query, tag) {
    return entries.filter(
      (entry) =>
        (tag === null || entry.record.tags.includes(tag)) &&
        matchesFriendNoteQuery(entry, query)
    );
  }

  function collectFriendNoteTags(entries) {
    const counts = new Map();
    for (const entry of entries) {
      for (const tag of entry.record.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()].sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0])
    );
  }

  function listFriendNoteTagsSorted(notesByUid) {
    if (!isPlainObject(notesByUid)) return [];
    const counts = new Map();
    for (const uid of Object.keys(notesByUid)) {
      const record = notesByUid[uid];
      if (!record || !Array.isArray(record.tags)) continue;
      for (const tag of record.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([tag]) => tag);
  }

  // A full store may contain 24,000 distinct tags. Searching or paging the
  // options must never change the applied filter or a reviewed removal list.
  function createTagPicker(ownerUid, select, anchor, label) {
    const pageSize = 100;
    const finder = createElement("div", null, "wfr-tag-finder");
    const prompt = createElement("span", "查找标签，选中后生效");
    const input = createElement("input", null, "wfr-hygiene-input");
    input.type = "search";
    input.setAttribute("aria-label", "查找可选标签");
    const prev = createFriendNoteButton("‹");
    const next = createFriendNoteButton("›");
    prev.setAttribute("aria-label", "上一页标签");
    next.setAttribute("aria-label", "下一页标签");
    const status = createElement("span");
    status.setAttribute("role", "status");
    finder.append(prompt, input, prev, status, next);
    let tags = [];
    let page = 0;
    let pinned = null;

    function render(selected) {
      const needle = input.value.trim().toLowerCase();
      const matches = needle ? tags.filter((tag) => tag.toLowerCase().includes(needle)) : tags;
      const pages = Math.ceil(matches.length / pageSize);
      page = Math.min(page, Math.max(0, pages - 1));
      const visible = matches.slice(page * pageSize, (page + 1) * pageSize);
      input.placeholder = `${tags.length} 个标签`;
      status.textContent = pages ? `${page + 1}/${pages}` : "无匹配";
      prev.disabled = page === 0;
      next.disabled = page + 1 >= pages;
      select.textContent = "";
      pinned = null;
      function append(value, text) {
        const option = createElement("option", text);
        option.value = value;
        select.append(option);
        return option;
      }
      append("", "全部标签");
      if (selected && !visible.includes(selected)) {
        pinned = append(selected, tags.includes(selected) ? label(selected) : `#${selected}（当前无记录）`);
      }
      for (const tag of visible) append(tag, label(tag));
      select.value = selected;
    }

    select.addEventListener("change", () => {
      if (pinned && pinned.value !== select.value) {
        select.removeChild(pinned);
        pinned = null;
      }
    });
    onCommittedInput(input, ownerBackAction(ownerUid, () => {
      page = 0;
      render(select.value);
    }));
    for (const [button, step] of [[prev, -1], [next, 1]]) {
      button.addEventListener("click", ownerBackAction(ownerUid, () => {
        page += step;
        render(select.value);
        if (button.disabled) select.focus();
      }));
    }
    return {
      controls: [input, prev, next],
      get view() {
        return { query: input.value, page };
      },
      // Restore before loading options. The first render clamps the page if
      // tags were removed while a detail or action log was open.
      restore(view) {
        if (!view) return;
        input.value = view.query;
        page = view.page;
      },
      set(options, selected, reset = false) {
        if (tags === options && select.value === selected && !(reset && (page || input.value))) return;
        tags = options;
        if (reset || tags.length <= pageSize) {
          input.value = "";
          page = 0;
        }
        if (tags.length > pageSize) {
          if (!finder.parentNode) anchor.parentNode.insertBefore(finder, anchor);
        } else if (finder.parentNode) {
          finder.parentNode.removeChild(finder);
        }
        render(selected);
      },
    };
  }

  const FRIEND_NOTES_EXPORT_COLUMNS = Object.freeze([
    "UID",
    "当前记录昵称",
    "历史昵称",
    "标签",
    "备注",
    "最近关系记录",
    "更新时间",
  ]);

  function buildFriendNotesExportRows(entries) {
    return entries.map((entry) => [
      entry.uid,
      entry.facts && entry.facts.currentName !== null
        ? entry.facts.currentName
        : "",
      entry.facts && Array.isArray(entry.facts.historicalNames)
        ? entry.facts.historicalNames.join("、")
        : "",
      entry.record && Array.isArray(entry.record.tags)
        ? entry.record.tags.join("、")
        : "",
      entry.record && typeof entry.record.note === "string"
        ? entry.record.note
        : "",
      entry.facts && entry.facts.recentRelationshipEvent
        ? entry.facts.recentRelationshipEvent.label
        : "",
      entry.record && typeof entry.record.updatedAt === "string"
        ? entry.record.updatedAt
        : "",
    ]);
  }

  function buildFriendNotesCsv(entries) {
    return buildExportCsv(
      FRIEND_NOTES_EXPORT_COLUMNS,
      buildFriendNotesExportRows(entries)
    );
  }

  function buildFriendNotesMarkdown(ownerUid, entries, exportedAt) {
    const lines = [
      "# Weibo Toolkit 友人档案导出",
      "",
      `- 账号 UID：${ownerUid}`,
      `- 导出时间：${exportedAt.toISOString()}`,
      `- 导出档案数：${entries.length}`,
      `- Weibo Toolkit 版本：${APP_VERSION}`,
      "",
      "> 本文件仅包含你手写的友人档案备注与标签，以及当前浏览器中已有记录的昵称上下文；需要完整恢复请使用 JSON 备份。",
      "",
    ];
    if (entries.length === 0) {
      lines.push("暂无匹配的友人档案。", "");
      return lines.join("\n");
    }
    lines.push(
      ...buildExportMarkdownTable(
        FRIEND_NOTES_EXPORT_COLUMNS,
        buildFriendNotesExportRows(entries)
      ),
      ""
    );
    return lines.join("\n");
  }

  // Observed facts are worded as records with their own dates: a nickname seen
  // in an old snapshot is "last recorded", never the account's name right now.
  function friendNoteObservedRows(facts) {
    const rows = [];
    if (facts.currentName !== null) {
      rows.push({
        label: "最近记录昵称",
        value:
          facts.currentNameObservedAt === null
            ? facts.currentName
            : `${facts.currentName}（记录于 ${formatProfileDate(
                facts.currentNameObservedAt
              )}）`,
        exactTime: facts.currentNameObservedAt,
      });
    }
    if (facts.historicalNames.length > 0) {
      const collapse = longNicknameList(facts.historicalNames);
      rows.push({
        label: "本地记录过的其他昵称",
        value: collapse ? null : facts.historicalNames.join("、"),
        names: collapse ? facts.historicalNames : null,
        exactTime: null,
      });
    }
    if (facts.recentRelationshipEvent !== null) {
      rows.push({
        label: "最近关系记录",
        value: `${formatProfileDate(
          facts.recentRelationshipEvent.observedAt
        )} · ${facts.recentRelationshipEvent.label}`,
        exactTime: facts.recentRelationshipEvent.observedAt,
      });
    }
    if (facts.earliestLocalRecord !== null) {
      rows.push({
        label: "最早本地记录",
        value: formatProfileDate(facts.earliestLocalRecord),
        exactTime: facts.earliestLocalRecord,
      });
    }
    return rows;
  }

  function clearFriendNoteNode(node) {
    clearNode(node);
  }

  function focusFriendNoteControl(control) {
    if (control && typeof control.focus === "function") control.focus();
  }

  function createFriendNoteButton(text, className) {
    const button = createElement("button", text, className || "wfr-button");
    button.type = "button";
    return button;
  }

  function friendNoteProfileUrl(subjectUid) {
    return `${WEIBO_MAIN_ORIGIN}/u/${subjectUid}`;
  }

  function createFriendNoteProfileLink(subjectUid) {
    const link = createElement("a", "打开主页", "wfr-button wfr-note-link");
    link.href = friendNoteProfileUrl(subjectUid);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }

  // User-written text is only ever assigned through textContent.
  function buildFriendNoteTagList(tags) {
    const list = createElement("ul", null, "wfr-note-tags");
    list.setAttribute("aria-label", "标签");
    for (const tag of tags) list.append(createElement("li", tag, "wfr-note-tag"));
    return list;
  }

  function buildTagPreview(tags) {
    if (tags.length <= 3) return buildFriendNoteTagList(tags);
    return accountDisclosure(`${tags[0]}、${tags[1]} 等 ${tags.length} 个标签`, "wfr-tag-preview",
      (details) => details.append(buildFriendNoteTagList(tags)));
  }

  function appendFriendNoteInlineSummary(container, noteRecord) {
    if (!noteRecord) return;
    const hasNoteText =
      typeof noteRecord.note === "string" && noteRecord.note.trim() !== "";
    const hasTags = Array.isArray(noteRecord.tags) && noteRecord.tags.length > 0;
    if (!hasNoteText && !hasTags) return;
    const box = createElement("div", null, "wfr-card-note-summary");
    if (hasTags) box.append(buildTagPreview(noteRecord.tags));
    if (hasNoteText) {
      box.append(
        createElement(
          "p",
          noteRecord.note,
          "wfr-note-preview wfr-muted wfr-card-note-text"
        )
      );
    }
    container.append(box);
  }

  function appendFriendNoteRecord(container, record) {
    container.append(
      record.note === ""
        ? createElement("p", "（未写备注，仅有标签）", "wfr-muted")
        : createElement("p", record.note, "wfr-note-text")
    );
    if (record.tags.length > 0) {
      container.append(buildFriendNoteTagList(record.tags));
    }
    container.append(
      createElement(
        "p",
        `手写内容更新于 ${formatMinute(record.updatedAt)}`,
        "wfr-muted wfr-note-time"
      )
    );
  }

  // A key pressed while an input method is composing belongs to the IME: the
  // Enter that picks a candidate must not add a tag or save. Chrome, Edge and
  // Firefox mark those events with isComposing. Safari delivers the committing
  // Enter's keydown after compositionend, with isComposing already false, and
  // only keyCode 229 still identifies it.
  function isFriendNoteImeKeyEvent(event) {
    return Boolean(
      event && (event.isComposing === true || event.keyCode === 229)
    );
  }

  // The editors that can currently show one profile in this tab are the profile
  // panel, the Toolkit detail view and the feed card. After one of them has
  // stored a new version, the others are told directly, and only when they show
  // the same owner and subject; nothing else is rebuilt. The feed entries for
  // that subject are updated from the same saved record.
  function syncFriendNoteViews(ownerUid, subjectUid, record, sourceEditor) {
    const views = [];
    const context = profileFriendNotesContext;
    if (context !== null && context.editor) {
      views.push({
        ownerUid: context.ownerUid,
        subjectUid: context.targetUid,
        editor: context.editor,
      });
    }
    if (
      friendNoteDetailView !== null &&
      panelRoot !== null &&
      panelRoot.contains(friendNoteDetailView.editor.root)
    ) {
      views.push(friendNoteDetailView);
    }
    if (feedFriendNoteCard !== null) views.push(feedFriendNoteCard);
    applyFeedFriendNoteSaved(ownerUid, subjectUid, record);
    for (const view of views) {
      if (
        view.editor !== sourceEditor &&
        view.ownerUid === ownerUid &&
        view.subjectUid === subjectUid
      ) {
        view.editor.applySavedRecord(record);
      }
    }
  }

  // Shared by the profile panel, the Toolkit detail view and feed cards.
  // options.guard can block an action while the profile route is changing.
  // options.onSaved is called only after a save or delete actually changed the
  // stored profile. options.startInEdit opens straight into the edit form.
  // Returns { root, applySavedRecord, isEditing, hasUnsavedChanges }.
  function buildFriendNoteEditor(options) {
    const ownerUid = options.ownerUid;
    const subjectUid = options.subjectUid;
    const root = createElement("div", null, "wfr-note-editor");
    const content = createElement("div", null, "wfr-note-content");
    const status = createElement("p", "", "wfr-muted wfr-note-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    root.append(content, status);

    let record = options.record;
    let baseToken = friendNoteRecordToken(record);
    let busy = false;
    let refreshAfterSave = false;
    let mode = "view";
    let draftChanged = null;
    let refreshConflict = null;

    const handle = {
      root,
      // True while typed input could be lost: an open edit form or a save or
      // delete still in flight.
      isEditing: () => busy || mode === "edit",
      // A save or delete is in flight. Unlike a draft, it cannot be discarded.
      isBusy: () => busy,
      hasUnsavedChanges: () =>
        busy || (mode === "edit" && draftChanged !== null && draftChanged()),
      // Another view in this tab has just stored this version. A view with
      // nothing unsaved simply shows it. An open edit keeps both the typed
      // input and the token it started from, so its own save still goes through
      // the stale-edit check instead of silently replacing the newer version.
      applySavedRecord(savedRecord, remote = false) {
        if (busy) {
          if (remote) refreshAfterSave = true;
          return;
        }
        if (remote && !canUseEditor()) return;
        if (mode === "edit" && refreshConflict) return refreshConflict(savedRecord);
        if (remote && friendNoteRecordToken(savedRecord) === baseToken) return;
        if (mode === "edit") {
          setStatus(remote ? "其他页面已更改此档案。已保留你的输入，保存时会检查冲突。"
            : "此档案刚在本页的其他位置保存了新内容。你的输入仍保留，保存时会进行冲突检查。");
          return;
        }
        if (remote && mode === "confirm-delete") {
          setStatus("其他页面已更改此档案。请先取消删除，重新核对内容。", "wfr-error");
          return;
        }
        const restoreFocus = remote && content.contains(document.activeElement);
        adopt(savedRecord);
        renderView(restoreFocus);
        setStatus("");
      },
    };

    function notifySaved(savedRecord) {
      if (typeof options.onSaved === "function" && isCurrentOwner(ownerUid)) {
        options.onSaved(ownerUid, subjectUid, savedRecord, handle);
      }
    }

    function setStatus(text, className) {
      status.textContent = text;
      status.className = `${className || "wfr-muted"} wfr-note-status`;
    }

    // Edit and Cancel both reread storage. A stale control must not reveal a
    // newer note or discard the original owner's draft or conflict token.
    function canUseEditor() {
      if (busy) return false;
      const blocked = isCurrentOwner(ownerUid)
        ? options.guard?.()
        : "无法确认仍是原登录账号。请切回原账号后再操作。";
      if (!blocked) return true;
      setStatus(mode === "edit" ? `${blocked}你的输入仍保留在这里。` : blocked, "wfr-error");
      return false;
    }

    function adopt(nextRecord) {
      record = nextRecord;
      baseToken = friendNoteRecordToken(nextRecord);
    }

    function setSaving(value) {
      busy = value;
      syncBeforeUnloadGuard();
      if (!busy && refreshAfterSave) {
        // A newer write may land between releasing our lock and receiving
        // its result. Re-read after this callback finishes updating the UI.
        refreshAfterSave = false;
        if (relationshipSync?.ownerUid === ownerUid) queueRelationshipRefresh(relationshipSync, "notes");
      }
    }

    async function attemptSave(draft) {
      try {
        return await saveFriendNote(
          ownerUid,
          subjectUid,
          draft,
          baseToken,
          new Date().toISOString()
        );
      } catch (error) {
        return {
          ok: false,
          failureKind: "UNKNOWN_FAILURE",
          errorName: error && error.name ? String(error.name) : "Error",
        };
      }
    }

    // A third write can supersede the version shown in a conflict. Only
    // discard the draft for that choice if the saved version is readable.
    function reloadSavedNote(resolveConflict = false) {
      if (!canUseEditor()) return;
      const fresh = loadFriendNotesState(ownerUid);
      if (!fresh.ok && resolveConflict) {
        setStatus(friendNoteFailureText(fresh) + "你的输入仍保留在这里。", "wfr-error");
        return;
      }
      if (fresh.ok) adopt(hasOwn(fresh.state.notes, subjectUid) ? fresh.state.notes[subjectUid] : null);
      renderView(true);
      if (fresh.ok) setStatus(resolveConflict ? "已载入已保存的版本。" : "");
      else setStatus(friendNoteFailureText(fresh), "wfr-error");
    }

    function renderView(focusPrimary) {
      mode = "view";
      draftChanged = null;
      refreshConflict = null;
      syncBeforeUnloadGuard();
      clearFriendNoteNode(content);
      // The write may have committed before the account changed while the
      // lock was released. Do not show its private contents to the next owner.
      if (!isCurrentOwner(ownerUid)) {
        const reopen = createFriendNoteButton("切回原账号后查看");
        reopen.addEventListener("click", () => reloadSavedNote());
        content.append(reopen);
        if (focusPrimary) focusFriendNoteControl(reopen);
        return;
      }
      if (record === null) {
        content.append(
          createElement("p", "还没有为此账号写下备注或标签。", "wfr-muted")
        );
      } else {
        appendFriendNoteRecord(content, record);
      }
      const actions = createElement(
        "div",
        null,
        "wfr-actions wfr-compact-actions"
      );
      const editButton = createFriendNoteButton(
        record === null ? "添加备注与标签" : "编辑"
      );
      editButton.addEventListener("click", beginEdit);
      actions.append(editButton);
      if (record !== null) {
        const deleteButton = createFriendNoteButton("删除档案");
        deleteButton.addEventListener("click", renderDeleteConfirm);
        actions.append(deleteButton);
      }
      content.append(actions);
      if (focusPrimary) focusFriendNoteControl(editButton);
    }

    // Editing always starts from the version stored right now, not from the one
    // this view happened to render, so an edit does not begin already stale.
    function beginEdit() {
      if (!canUseEditor()) return;
      const fresh = loadFriendNotesState(ownerUid);
      if (!fresh.ok) {
        setStatus(friendNoteFailureText(fresh), "wfr-error");
        return;
      }
      adopt(
        hasOwn(fresh.state.notes, subjectUid)
          ? fresh.state.notes[subjectUid]
          : null
      );
      setStatus("");
      renderEdit({
        note: record === null ? "" : record.note,
        tags: record === null ? [] : [...record.tags],
      });
    }

    function renderEdit(draft) {
      mode = "edit";
      clearFriendNoteNode(content);
      friendNoteEditorSequence += 1;
      const fieldId = `wfr-note-field-${friendNoteEditorSequence}`;
      const tags = [...draft.tags];

      const conflictSlot = createElement("div", null, "wfr-note-conflict-slot");

      const noteLabel = createElement(
        "label",
        "私人备注（仅保存在本浏览器）",
        "wfr-note-field-label"
      );
      noteLabel.setAttribute("for", `${fieldId}-note`);
      const textarea = createElement("textarea", null, "wfr-note-textarea");
      textarea.id = `${fieldId}-note`;
      textarea.maxLength = FRIEND_NOTE_MAX_LENGTH;
      textarea.rows = options.compact ? 3 : 5;
      textarea.value = draft.note;
      const counter = createElement("p", "", "wfr-muted wfr-note-counter");
      const syncCounter = () => {
        counter.textContent = `${String(textarea.value).length} / ${FRIEND_NOTE_MAX_LENGTH}`;
        syncBeforeUnloadGuard();
      };
      textarea.addEventListener("input", syncCounter);
      syncCounter();

      const tagLabel = createElement("label", "标签", "wfr-note-field-label");
      tagLabel.setAttribute("for", `${fieldId}-tag`);
      const tagList = createElement("ul", null, "wfr-note-tags");
      tagList.setAttribute("aria-label", "已添加的标签");
      const tagRow = createElement("div", null, "wfr-note-tag-row");
      const tagInput = createElement("input", null, "wfr-note-tag-input");
      tagInput.type = "text";
      tagInput.id = `${fieldId}-tag`;
      tagInput.maxLength = FRIEND_NOTE_TAG_MAX_LENGTH;
      tagInput.placeholder = "输入标签后按回车";
      tagInput.addEventListener("input", syncBeforeUnloadGuard);
      draftChanged = () =>
        String(textarea.value) !== draft.note ||
        String(tagInput.value) !== "" ||
        tags.length !== draft.tags.length ||
        tags.some((tag, index) => tag !== draft.tags[index]);
      const addTagButton = createFriendNoteButton("添加标签");
      tagRow.append(tagInput, addTagButton);
      const tagHint = createElement(
        "p",
        `最多 ${FRIEND_NOTE_MAX_TAGS} 个标签，每个不超过 ${FRIEND_NOTE_TAG_MAX_LENGTH} 个字。`,
        "wfr-muted wfr-note-counter"
      );

      function renderTags() {
        clearFriendNoteNode(tagList);
        tagList.hidden = tags.length === 0;
        for (const tag of tags) {
          const item = createElement("li", null, "wfr-note-tag");
          const removeButton = createElement(
            "button",
            "×",
            "wfr-note-tag-remove"
          );
          removeButton.type = "button";
          removeButton.setAttribute("aria-label", `移除标签 ${tag}`);
          removeButton.addEventListener("click", () => {
            if (busy) return;
            tags.splice(tags.indexOf(tag), 1);
            renderTags();
            focusFriendNoteControl(tagInput);
          });
          item.append(createElement("span", tag), removeButton);
          tagList.append(item);
        }
        syncBeforeUnloadGuard();
      }

      // Returns false only when pending input was rejected, so a save never
      // silently drops a tag the user had typed but not yet added.
      function addPendingTag() {
        const tag = normalizeFriendNoteTag(String(tagInput.value));
        if (tag === "") {
          tagInput.value = "";
          return true;
        }
        if (tag.length > FRIEND_NOTE_TAG_MAX_LENGTH) {
          setStatus(friendNoteFailureText(friendNoteInvalid("TAG_TOO_LONG")), "wfr-error");
          return false;
        }
        if (tags.includes(tag)) {
          tagInput.value = "";
          setStatus("已经有相同的标签。");
          return true;
        }
        if (tags.length >= FRIEND_NOTE_MAX_TAGS) {
          setStatus(friendNoteFailureText(friendNoteInvalid("TOO_MANY_TAGS")), "wfr-error");
          return false;
        }
        tags.push(tag);
        tagInput.value = "";
        renderTags();
        setStatus("");
        return true;
      }

      const actions = createElement(
        "div",
        null,
        "wfr-actions wfr-compact-actions"
      );
      const saveButton = createFriendNoteButton("保存", "wfr-button wfr-primary");
      const cancelButton = createFriendNoteButton("取消");
      actions.append(saveButton, cancelButton);

      function setControlsDisabled(disabled) {
        for (const control of [
          textarea,
          tagInput,
          addTagButton,
          saveButton,
          cancelButton,
        ]) {
          control.disabled = disabled;
        }
      }

      function showConflict(current) {
        clearFriendNoteNode(conflictSlot);
        const box = createElement("div", null, "wfr-note-conflict");
        const warning = createElement("p", "此档案在你编辑期间已被其他标签页修改，你的内容尚未保存，仍保留在下方。", "wfr-error");
        box.append(warning, createElement("p", "目前已保存的版本：", "wfr-muted"));
        const saved = createElement("div");
        function displaySaved(value) {
          clearFriendNoteNode(saved);
          if (value === null) saved.append(createElement("p", "（档案已被删除）", "wfr-muted"));
          else appendFriendNoteRecord(saved, value);
        }
        displaySaved(current);
        box.append(saved);
        const conflictActions = createElement(
          "div",
          null,
          "wfr-actions wfr-compact-actions"
        );
        const useSaved = createFriendNoteButton("放弃我的修改，使用已保存的版本");
        const overwrite = createFriendNoteButton("用我的内容覆盖");
        let displayedToken = friendNoteRecordToken(current);
        refreshConflict = (latest) => {
          const token = friendNoteRecordToken(latest);
          if (token === displayedToken) return;
          displayedToken = token;
          displaySaved(latest);
          // A changed comparison invalidates the earlier overwrite decision.
          // Leave the original save token intact until the user reviews it again.
          if (document.activeElement === overwrite) focusFriendNoteControl(textarea);
          overwrite.disabled = true;
          warning.textContent = "档案再次变化，已更新对照内容。请核对后重新点击“保存”。";
          setStatus("已保留你的输入。请核对最新版本后重新保存。", "wfr-error");
        };
        useSaved.addEventListener("click", () => reloadSavedNote(true));
        // An explicit decision made after seeing the other version: the edit is
        // re-based on exactly that version, so a third change is still detected.
        overwrite.addEventListener("click", () => {
          if (overwrite.disabled || !conflictSlot.contains(box) || !canUseEditor()) return;
          adopt(current);
          refreshConflict = null;
          clearFriendNoteNode(conflictSlot);
          void submit();
        });
        conflictActions.append(useSaved, overwrite);
        box.append(conflictActions);
        conflictSlot.append(box);
        focusFriendNoteControl(useSaved);
      }

      async function submit() {
        if (!canUseEditor() || !addPendingTag()) return;
        const draft = { note: String(textarea.value), tags: [...tags] };
        const checked = validateFriendNoteDraft(draft);
        if (!checked.ok) {
          setStatus(friendNoteFailureText(checked), "wfr-error");
          return;
        }
        if (checked.note === "" && checked.tags.length === 0) {
          setStatus(
            record === null
              ? "请先写下备注或添加标签。"
              : "备注和标签都为空。如需移除此档案，请取消后使用“删除档案”。",
            "wfr-error"
          );
          return;
        }
        setSaving(true);
        setControlsDisabled(true);
        setStatus("正在保存…");
        const result = await attemptSave(draft);
        setSaving(false);
        if (result.ok) {
          adopt(result.record);
          renderView(true);
          setStatus("已保存。", "wfr-success");
          if (result.changed) notifySaved(result.record);
          return;
        }
        setControlsDisabled(false);
        if (result.failureKind === "FRIEND_NOTE_CONFLICT") {
          if (!canUseEditor()) return;
          setStatus("保存未完成：检测到其他标签页的修改。", "wfr-error");
          showConflict(result.current);
          return;
        }
        setStatus(
          `${friendNoteFailureText(result)}你的输入仍保留在这里。`,
          "wfr-error"
        );
      }

      tagInput.addEventListener("keydown", (event) => {
        if (isFriendNoteImeKeyEvent(event)) return;
        if (event && event.key === "Enter") {
          if (typeof event.preventDefault === "function") event.preventDefault();
          addPendingTag();
        }
      });
      addTagButton.addEventListener("click", () => {
        if (normalizeFriendNoteTag(String(tagInput.value)) === "") {
          setStatus("请先输入标签内容。");
        } else {
          addPendingTag();
        }
        focusFriendNoteControl(tagInput);
      });
      textarea.addEventListener("keydown", (event) => {
        if (isFriendNoteImeKeyEvent(event)) return;
        if (event && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          if (typeof event.preventDefault === "function") event.preventDefault();
          void submit();
        }
      });
      saveButton.addEventListener("click", () => void submit());
      cancelButton.addEventListener("click", () => reloadSavedNote());

      renderTags();
      content.append(
        conflictSlot,
        noteLabel,
        textarea,
        counter,
        tagLabel,
        tagList,
        tagRow,
        tagHint,
        actions
      );
      focusFriendNoteControl(textarea);
    }

    function renderDeleteConfirm() {
      if (record === null || !canUseEditor()) return;
      mode = "confirm-delete";
      clearFriendNoteNode(content);
      appendFriendNoteRecord(content, record);
      const confirmation = createElement("div", null, "wfr-removal-confirm");
      confirmation.append(
        createElement(
          "p",
          "删除这条友人档案？手写的备注和标签会从本浏览器移除，无法撤销；Toolkit 的关系记录不受影响。"
        )
      );
      const actions = createElement(
        "div",
        null,
        "wfr-actions wfr-compact-actions"
      );
      const cancelButton = createFriendNoteButton("取消");
      const confirmButton = createFriendNoteButton(
        "确认删除",
        "wfr-button wfr-danger"
      );
      cancelButton.addEventListener("click", () => reloadSavedNote());
      confirmButton.addEventListener("click", async () => {
        if (!canUseEditor()) return;
        setSaving(true);
        cancelButton.disabled = true;
        confirmButton.disabled = true;
        setStatus("正在删除…");
        const result = await attemptSave({ note: "", tags: [] });
        setSaving(false);
        if (result.ok) {
          adopt(null);
          renderView(true);
          setStatus("档案已删除。", "wfr-success");
          if (result.changed) notifySaved(null);
          return;
        }
        if (result.failureKind === "FRIEND_NOTE_CONFLICT") {
          cancelButton.disabled = confirmButton.disabled = false;
          if (!canUseEditor()) return;
          adopt(result.current);
          renderView(true);
          setStatus(
            result.current === null
              ? "此档案已在其他标签页被删除。"
              : "此档案刚被其他标签页修改，未删除。已显示最新内容。",
            "wfr-error"
          );
          return;
        }
        renderView(true);
        setStatus(friendNoteFailureText(result), "wfr-error");
      });
      actions.append(cancelButton, confirmButton);
      confirmation.append(actions);
      content.append(confirmation);
      focusFriendNoteControl(cancelButton);
    }

    renderView(false);
    if (options.startInEdit) beginEdit();
    return handle;
  }

  function loadFriendNoteSubjectView(ownerUid, subjectUid) {
    return { notes: loadFriendNotesState(ownerUid), ...loadFriendNoteHistory(ownerUid, subjectUid) };
  }

  function loadFriendNoteHistory(ownerUid, subjectUid) {
    const friend = loadState(ownerUid);
    const follower = loadFollowerState(ownerUid);
    return {
      friend,
      follower,
      facts: deriveProfileLocalFacts(
        subjectUid,
        friend.ok ? friend.state : null,
        follower.ok ? follower.state : null
      ),
    };
  }

  function appendFriendNotesUnreadable(body, failure) {
    body.append(
      createElement("p", friendNoteFailureText(failure), "wfr-error"),
      createElement(
        "p",
        "在数据恢复可读之前，友人档案无法查看或保存。可以通过“恢复备份”用包含友人档案的备份替换它。",
        "wfr-muted"
      )
    );
    if (failure.reason) addLine(body, "原因", failure.reason);
  }

  // The other-user profile currently open in this tab, if it can be identified
  // from the route alone. Used to offer a note without any relationship baseline.
  function friendNoteRouteSubject(ownerUid) {
    const targetUid = resolveProfileRouteTargetUid();
    return targetUid !== null && targetUid !== ownerUid ? targetUid : null;
  }

  function showFriendNotesManager(viewState) {
    // Search text, tag filter, loaded page count and scroll position survive a
    // round trip through a detail view.
    const view = viewState || { query: "", tag: null };
    if (typeof view.query !== "string") view.query = "";
    if (typeof view.tag !== "string") view.tag = null;
    if (
      typeof view.shown !== "number" ||
      !Number.isFinite(view.shown) ||
      view.shown < FRIEND_NOTES_PAGE_SIZE
    ) {
      view.shown = FRIEND_NOTES_PAGE_SIZE;
    }
    if (typeof view.scrollTop !== "number" || !Number.isFinite(view.scrollTop)) {
      view.scrollTop = 0;
    }
    const owner = determineCurrentUid();
    if (!owner.ok) {
      showFailure("友人档案", owner);
      return;
    }
    const ownerUid = owner.uid;
    if (deferRelationshipView(ownerUid, () => showFriendNotesManager(view))) return;
    const loaded = loadFriendNotesState(ownerUid);
    const body = showPanel("友人档案", true);
    let picker;
    watchRelationshipPanel(body, ownerUid, () => showFriendNotesManager({
      ...view, focusUid: undefined, lookup: body.querySelector(".wfr-uid-lookup")?.querySelector("input")?.value,
      tagLookup: picker?.view,
      scrollTop: body.scrollTop,
    }));
    body.classList.add("wfr-directory");
    if (!loaded.ok) {
      appendFriendNotesUnreadable(body, loaded);
      return;
    }
    const friend = loadState(ownerUid);
    const follower = loadFollowerState(ownerUid);
    const entries = deriveFriendNoteEntries(
      loaded.state,
      friend.ok ? friend.state : null,
      follower.ok ? follower.state : null
    );

    body.append(
      createElement(
        "p",
        "备注和标签仅保存在当前浏览器。",
        "wfr-muted"
      )
    );
    if (!friend.ok || !follower.ok) {
      body.append(
        createElement(
          "p",
          "部分关系雷达或粉丝快照本地数据无法读取，昵称记录可能缺失；手写档案不受影响。",
          "wfr-muted"
        )
      );
    }

    let shown = 0;
    const openSubjectFromManager = (subjectUid) => {
      if (shown > 0) view.shown = Math.max(FRIEND_NOTES_PAGE_SIZE, shown);
      view.scrollTop = Number(body.scrollTop) || 0;
      showFriendNoteDetail(ownerUid, subjectUid, { ...view, tagLookup: picker?.view, focusUid: subjectUid });
    };

    const mountUidLookupControl = (triggerActions) => {
      const triggerButton = createFriendNoteButton("按 UID 新建/查看档案");
      triggerActions.append(triggerButton);
      const box = createElement("div", null, "wfr-uid-lookup");
      box.hidden = true;
      let input = null;
      let errorNode = null;
      const closeBox = () => {
        clearFriendNoteNode(box);
        box.hidden = true;
        triggerButton.hidden = false;
        input = null;
        errorNode = null;
        triggerButton.focus();
      };
      const submit = () => {
        if (!input) return;
        const uid = normalizeStableUid(input.value);
        if (uid === null || uid === ownerUid) {
          errorNode.textContent = uid === ownerUid
            ? friendNoteFailureText(friendNoteInvalid("SUBJECT_IS_OWNER"))
            : "请输入有效的纯数字 UID（不能以 0 开头）。";
          input.setAttribute("aria-invalid", "true");
          input.focus();
          return;
        }
        openSubjectFromManager(uid);
      };
      const openLookup = () => {
        if (!box.hidden) return;
        triggerButton.hidden = true;
        box.hidden = false;
        input = createElement("input", null, "wfr-hygiene-input");
        input.type = "text";
        input.inputMode = "numeric";
        input.placeholder = "输入纯数字 UID，例如 123456789";
        input.setAttribute("aria-label", "按 UID 打开友人档案");
        input.setAttribute("aria-describedby", "wfr-uid-lookup-error");
        input.addEventListener("input", () => {
          if (!errorNode.textContent) return;
          errorNode.textContent = "";
          input.setAttribute("aria-invalid", "false");
        });
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && !isFriendNoteImeKeyEvent(event)) {
            event.preventDefault();
            submit();
          }
        });
        errorNode = createElement("p", "", "wfr-error");
        errorNode.id = "wfr-uid-lookup-error";
        errorNode.setAttribute("role", "status");
        const actions = createElement("div", null, "wfr-actions");
        const openButton = createFriendNoteButton("打开档案", "wfr-button wfr-primary");
        const cancelButton = createFriendNoteButton("取消");
        openButton.addEventListener("click", submit);
        cancelButton.addEventListener("click", closeBox);
        actions.append(openButton, cancelButton);
        box.append(input, errorNode, actions);
        input.focus();
      };
      triggerButton.addEventListener("click", openLookup);
      if (typeof view.lookup === "string") {
        openLookup();
        input.value = view.lookup;
        delete view.lookup;
      }
      return box;
    };

    const routeSubject = friendNoteRouteSubject(ownerUid);
    if (routeSubject !== null) {
      const routeActions = createElement("div", null, "wfr-actions");
      const routeButton = createFriendNoteButton(
        hasOwn(loaded.state.notes, routeSubject)
          ? `查看当前主页的档案（UID ${routeSubject}）`
          : `为当前主页写档案（UID ${routeSubject}）`,
        "wfr-button wfr-primary"
      );
      routeButton.addEventListener("click", () =>
        openSubjectFromManager(routeSubject)
      );
      routeActions.append(routeButton);
      body.append(routeActions);
    }

    if (entries.length === 0) {
      body.append(
        createElement("h3", "还没有友人档案"),
        createElement(
          "p",
          "点击下方“按 UID 新建/查看档案”，或先打开对方的微博主页，再回到这里点“为当前主页写档案”。"
        ),
        createElement(
          "p",
          "也可以在“浏览体验 → 增强”中开启“在主页显示友人档案”，之后直接在对方主页上查看和编辑。",
          "wfr-muted"
        )
      );
      const emptyActions = createElement("div", null, "wfr-actions");
      const uidLookupBox = mountUidLookupControl(emptyActions);
      const settingsButton = createFriendNoteButton("打开浏览体验设置");
      settingsButton.addEventListener("click", () =>
        showPageSettings("enhancement", ownerBackAction(ownerUid, () => showFriendNotesManager(view)))
      );
      emptyActions.append(settingsButton);
      body.append(emptyActions, uidLookupBox);
      uidLookupBox.querySelector("input")?.focus();
      return;
    }

    // The picker pins a missing tag so a refresh or Back cannot widen the export.
    const tagCounts = new Map(collectFriendNoteTags(entries));

    const search = createElement("input", null, "wfr-search");
    search.type = "search";
    search.placeholder = "搜索昵称、历史昵称、UID、备注或标签";
    search.setAttribute("aria-label", "搜索友人档案");
    search.value = view.query;
    const filterRow = createElement("div", null, "wfr-search-row");
    const tagSelect = createElement("select", null, "wfr-select");
    tagSelect.setAttribute("aria-label", "按标签筛选");
    filterRow.append(search, tagSelect);
    picker = createTagPicker(ownerUid, tagSelect, tagSelect, (tag) => `${tag}（${tagCounts.get(tag)}）`);
    picker.restore(view.tagLookup);
    picker.set([...tagCounts.keys()], view.tag || "");
    body.append(filterRow);

    const managerActions = createElement("div", null, "wfr-actions");
    const uidLookupBox = mountUidLookupControl(managerActions);
    const exportCsvButton = createFriendNoteButton("导出当前档案 CSV");
    const exportMdButton = createFriendNoteButton("导出当前档案 Markdown");
    managerActions.append(exportCsvButton, exportMdButton);
    body.append(managerActions, uidLookupBox);
    uidLookupBox.querySelector("input")?.focus();

    const summary = createElement("p", "", "wfr-muted wfr-list-summary");
    summary.setAttribute("role", "status");
    summary.setAttribute("aria-live", "polite");
    const list = createElement("div", null, "wfr-event-list");
    const moreActions = createElement("div", null, "wfr-actions");
    const moreButton = createFriendNoteButton("加载更多");
    moreActions.append(moreButton);
    body.append(summary, list, moreActions);

    let matching = [];

    function buildCard(entry) {
      const item = createElement("article", null, "wfr-event wfr-person-row");
      const head = createElement("div", null, "wfr-person-head");
      item.append(head);
      head.append(createElement("h3", entry.displayName));
      head.append(
        createElement(
          "p",
          entry.facts.currentName === null
            ? `UID ${entry.uid} · 暂无本地昵称记录`
            : `UID ${entry.uid}`,
          "wfr-muted wfr-row"
        )
      );
      const needle = view.query.trim().toLowerCase();
      const matchedOldNames =
        needle === ""
          ? []
          : entry.facts.historicalNames.filter((name) =>
              name.toLowerCase().includes(needle)
            );
      if (longNicknameList(matchedOldNames)) {
        item.append(nicknameDisclosure("本地记录过的昵称", matchedOldNames));
      } else if (matchedOldNames.length > 0) {
        item.append(
          createElement(
            "p",
            `本地记录过的昵称：${matchedOldNames.join("、")}`,
            "wfr-muted wfr-row"
          )
        );
      }
      item.append(
        entry.record.note === ""
          ? createElement("p", "（未写备注，仅有标签）", "wfr-muted")
          : createElement("p", entry.record.note, "wfr-note-preview")
      );
      if (entry.record.tags.length > 0) {
        item.append(buildTagPreview(entry.record.tags));
      }
      const actions = createElement("div", null, "wfr-actions");
      const openButton = createFriendNoteButton("查看与编辑");
      openButton.addEventListener("click", () =>
        openSubjectFromManager(entry.uid)
      );
      actions.append(openButton, createFriendNoteProfileLink(entry.uid));
      item.append(actions);
      return item;
    }

    function renderMore(batchSize = FRIEND_NOTES_PAGE_SIZE) {
      const next = matching.slice(shown, shown + batchSize);
      for (const entry of next) list.append(buildCard(entry));
      shown += next.length;
      view.shown = Math.max(FRIEND_NOTES_PAGE_SIZE, shown);
      const remaining = matching.length - shown;
      moreActions.hidden = remaining <= 0;
      moreButton.textContent = `加载更多（还有 ${remaining} 条）`;
    }

    function renderList(initialLimit = FRIEND_NOTES_PAGE_SIZE) {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      clearFriendNoteNode(list);
      matching = filterFriendNoteEntries(entries, view.query, view.tag);
      shown = 0;
      exportCsvButton.disabled = matching.length === 0;
      exportMdButton.disabled = matching.length === 0;
      summary.textContent =
        matching.length === entries.length
          ? `共 ${entries.length} 条档案`
          : `共 ${entries.length} 条档案，匹配 ${matching.length} 条`;
      if (matching.length === 0) {
        list.append(createElement("p", "没有匹配的档案。", "wfr-muted wfr-empty"));
      }
      renderMore(initialLimit);
    }

    function exportFilteredNotes(format) {
      if (!canExportList(ownerUid, summary)) return;
      const exportedAt = new Date();
      const isCsv = format === "csv";
      const extension = isCsv ? "csv" : "md";
      const filename = namedExportFilename(
        "weibo-toolkit-friend-notes",
        ownerUid,
        exportedAt,
        extension
      );
      const savedView = {
        query: String(search.value || ""),
        tag: tagSelect.value === "" ? null : String(tagSelect.value),
        tagLookup: picker.view,
        shown: Math.max(FRIEND_NOTES_PAGE_SIZE, shown),
        scrollTop: Number(body.scrollTop) || 0,
      };
      deliverTableExport({
        panelTitle: "已请求浏览器下载友人档案",
        failureTitle: "导出友人档案",
        formatLabel: isCsv ? "CSV" : "Markdown",
        filename,
        mimeType: isCsv
          ? "text/csv;charset=utf-8"
          : "text/markdown;charset=utf-8",
        content: isCsv
          ? buildFriendNotesCsv(matching)
          : buildFriendNotesMarkdown(ownerUid, matching, exportedAt),
        countLabel: "已导出档案数",
        count: matching.length,
        onBack: ownerBackAction(ownerUid, () => showFriendNotesManager(savedView)),
      });
    }

    exportCsvButton.addEventListener("click", () =>
      exportFilteredNotes("csv")
    );
    exportMdButton.addEventListener("click", () =>
      exportFilteredNotes("markdown")
    );

    onCommittedInput(search, () => {
      view.query = String(search.value || "");
      view.shown = FRIEND_NOTES_PAGE_SIZE;
      view.scrollTop = 0;
      renderList();
    });
    tagSelect.addEventListener("change", () => {
      view.tag = tagSelect.value === "" ? null : String(tagSelect.value);
      view.shown = FRIEND_NOTES_PAGE_SIZE;
      view.scrollTop = 0;
      renderList();
    });
    bindLoadMore(moreButton, list, ownerBackAction(ownerUid, renderMore), "button");
    renderList(view.shown);
    if (view.scrollTop > 0) body.scrollTop = view.scrollTop;
    if (view.focusUid) {
      const index = matching.findIndex((entry) => entry.uid === view.focusUid);
      if (index >= shown && index < shown + FRIEND_NOTES_PAGE_SIZE) renderMore();
      (list.children[index]?.querySelector("button") || search).focus();
    }
  }

  function showFriendNoteDetail(ownerUid, subjectUid, viewState, onBack, fromTimeline = false) {
    const backToCaller =
      typeof onBack === "function"
        ? onBack
        : () => showFriendNotesManager(viewState);
    const owner = determineCurrentUid();
    if (!owner.ok || owner.uid !== ownerUid) {
      showFailure("友人档案", { failureKind: "UID_UNAVAILABLE" });
      return;
    }
    if (subjectUid === ownerUid) {
      const body = showPanel("友人档案", ownerBackAction(ownerUid, backToCaller));
      body.append(createElement("p", friendNoteFailureText(friendNoteInvalid("SUBJECT_IS_OWNER")), "wfr-error"));
      return;
    }
    if (deferRelationshipView(ownerUid, () => showFriendNoteDetail(ownerUid, subjectUid, viewState, onBack, fromTimeline))) return;
    const subject = loadFriendNoteSubjectView(ownerUid, subjectUid);
    const displayName =
      subject.facts.currentName === null ? subjectUid : subject.facts.currentName;
    const body = showPanel(`${displayName} · 友人档案`, ownerBackAction(ownerUid, backToCaller));
    watchRelationshipPanel(body, ownerUid, () => showFriendNoteDetail(ownerUid, subjectUid, viewState, onBack));
    if (!subject.notes.ok) {
      appendFriendNotesUnreadable(body, subject.notes);
      return;
    }
    addLine(body, "UID", subjectUid);
    const linkActions = createElement(
      "div",
      null,
      "wfr-actions wfr-compact-actions"
    );
    linkActions.append(createFriendNoteProfileLink(subjectUid));
    body.append(linkActions);

    body.append(createElement("h3", "备注与标签"));
    const draftKey = ownerUid + "/" + subjectUid;
    const draft = suspendedPanelDrafts.get(draftKey);
    const editor = draft?.editor.hasUnsavedChanges() ? draft.editor : buildFriendNoteEditor({
      ownerUid,
      subjectUid,
      record: hasOwn(subject.notes.state.notes, subjectUid)
        ? subject.notes.state.notes[subjectUid]
        : null,
      compact: false,
      onSaved: syncFriendNoteViews,
    });
    if (panelRoot !== null && panelRoot.contains(body)) {
      suspendedPanelDrafts.delete(draftKey);
      friendNoteDetailView = { ownerUid, subjectUid, editor };
    }
    body.append(editor.root);
    if (editor === draft?.editor) editor.root.querySelector("textarea")?.focus();

    body.append(createElement("h3", "Toolkit 本地观察记录"));
    const rows = friendNoteObservedRows(subject.facts);
    if (!subject.friend.ok || !subject.follower.ok) {
      appendHistoryWarning(body);
    } else if (rows.length === 0) {
      body.append(
        createElement(
          "p",
          "还没有此账号的本地记录。",
          "wfr-muted"
        )
      );
    }
    for (const row of rows) {
      if (row.names) body.append(nicknameDisclosure(row.label, row.names));
      else addLine(body, row.label, row.value);
    }
    const eventCount = subject.facts.eventCount;
    if (eventCount > 0) {
      const timelineActions = createElement("div", null, "wfr-actions");
      const timelineButton = createFriendNoteButton(
        `关系时间线（${eventCount} 条事件）`
      );
      timelineButton.addEventListener("click", () =>
        showTimeline(ownerUid, subjectUid, () =>
          showFriendNoteDetail(ownerUid, subjectUid, viewState, onBack, true)
        )
      );
      timelineActions.append(timelineButton);
      body.append(timelineActions);
      if (fromTimeline) timelineButton.focus();
    }
  }

  function removeProfileFriendNotesNode() {
    const context = profileFriendNotesContext;
    if (context && context.root && context.root.parentNode) {
      context.root.parentNode.removeChild(context.root);
    }
    if (typeof document.getElementById !== "function") return;
    const stray = document.getElementById(PROFILE_FRIEND_NOTES_ID);
    if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
  }

  function disconnectProfileFriendNotesObserver() {
    if (profileFriendNotesObserver) profileFriendNotesObserver.disconnect();
    profileFriendNotesObserver = null;
  }

  function cancelProfileFriendNotesDiscovery() {
    if (profileFriendNotesDiscoveryTimer !== null) {
      clearTimeout(profileFriendNotesDiscoveryTimer);
      profileFriendNotesDiscoveryTimer = null;
    }
    profileFriendNotesDiscoveryCount = 0;
  }

  // Dropping the context drops the panel and every listener attached inside it;
  // the panel never registers anything on document or window.
  function teardownProfileFriendNotes() {
    disconnectProfileFriendNotesObserver();
    cancelProfileFriendNotesDiscovery();
    removeProfileFriendNotesNode();
    const context = profileFriendNotesContext;
    if (context?.editor?.hasUnsavedChanges()) {
      context.root = null;
      suspendedProfileDrafts.set(context.ownerUid + "/" + context.targetUid, context);
    }
    profileFriendNotesContext = null;
    syncBeforeUnloadGuard();
  }

  function scheduleProfileFriendNotesEnsure() {
    if (profileFriendNotesEnsureScheduled) return;
    profileFriendNotesEnsureScheduled = true;
    setTimeout(() => {
      profileFriendNotesEnsureScheduled = false;
      ensureProfileFriendNotes();
    }, 0);
  }

  function scheduleProfileFriendNotesDiscovery() {
    if (
      profileFriendNotesDiscoveryTimer !== null ||
      profileFriendNotesDiscoveryCount >= 20
    ) {
      return;
    }
    profileFriendNotesDiscoveryTimer = setTimeout(() => {
      profileFriendNotesDiscoveryTimer = null;
      profileFriendNotesDiscoveryCount += 1;
      ensureProfileFriendNotes();
    }, 250);
  }

  function isActiveProfileNoteControl(context, control) {
    return profileFriendNotesContext === context && context.root?.contains(control) &&
      resolveProfileRouteTargetUid() === context.targetUid;
  }

  function renderProfileFriendNotes(context) {
    const root = createElement(
      "section",
      null,
      "wfr-profile-notes wfr-root"
    );
    root.id = PROFILE_FRIEND_NOTES_ID;
    root.setAttribute("aria-label", "友人档案（Weibo Toolkit 本地）");
    applyThemeToRoot(root);
    const head = createElement("p", null, "wfr-profile-notes-head");
    head.append(
      createElement("strong", "友人档案"),
      createElement("span", "仅保存在本浏览器", "wfr-muted")
    );
    root.append(head);

    if (context.ownerUid === null) {
      root.append(
        createElement(
          "p",
          "无法可靠识别当前登录账号，友人档案已禁用查看和保存。",
          "wfr-error"
        )
      );
      return root;
    }
    const subject = loadFriendNoteSubjectView(
      context.ownerUid,
      context.targetUid
    );
    if (!subject.notes.ok) {
      if (context.editor) {
        root.append(createElement("p", "草稿仍保留在本页，档案恢复可读后可继续编辑。", "wfr-muted"));
      }
      root.append(
        createElement(
          "p",
          `${friendNoteFailureText(subject.notes)}保存已禁用。`,
          "wfr-error"
        )
      );
      return root;
    }
    context.editor ||= buildFriendNoteEditor({
      ownerUid: context.ownerUid,
      subjectUid: context.targetUid,
      record: hasOwn(subject.notes.state.notes, context.targetUid)
        ? subject.notes.state.notes[context.targetUid]
        : null,
      compact: true,
      guard: () => isActiveProfileNoteControl(context, context.editor.root)
        ? null : "当前页面已不是该账号的主页，未保存。",
      onSaved: syncFriendNoteViews,
    });
    const history = createElement("div", null, "wfr-profile-notes-history");
    root.append(context.editor.root, history);
    appendProfileFriendNoteHistory(history, context, subject);
    return root;
  }

  // Refresh only the local observations. Rebuilding the editor would also
  // replace a draft, its conflict token or a pending delete confirmation.
  function refreshProfileFriendNoteHistory(ownerUid) {
    const context = profileFriendNotesContext;
    if (!context || context.ownerUid !== ownerUid || !isCurrentOwner(ownerUid) ||
        resolveProfileRouteTargetUid() !== context.targetUid) return;
    const history = context.root?.querySelector(".wfr-profile-notes-history");
    if (!history) return;
    const focused = history.contains(document.activeElement);
    clearNode(history);
    const subject = loadFriendNoteHistory(ownerUid, context.targetUid);
    appendProfileFriendNoteHistory(history, context, subject);
    if (focused) (history.querySelector("button") || context.editor?.root.querySelector("button"))?.focus({ preventScroll: true });
    return subject.facts;
  }

  function appendProfileFriendNoteHistory(root, context, subject) {
    if (!subject.friend.ok || !subject.follower.ok) appendHistoryWarning(root);
    // Profile Extras already shows these observed facts when it is enabled, so
    // they are rendered here only when it is not.
    if (!pageCleanupPreferences.showProfileExtras) {
      const rows = friendNoteObservedRows(subject.facts);
      if (rows.length > 0) {
        const observed = createElement(
          "div",
          null,
          "wfr-profile-notes-observed"
        );
        observed.append(
          createElement(
            "p",
            "Toolkit 本地观察记录（非实时）",
            "wfr-profile-notes-subhead"
          )
        );
        for (const row of rows) {
          if (row.names) observed.append(nicknameDisclosure(row.label, row.names));
          else addProfileLine(observed, row.label, row.value, row.exactTime);
        }
        root.append(observed);
      }
    }
    const eventCount = subject.facts.eventCount;
    if (eventCount > 0) {
      const actions = createElement("div", null, "wfr-actions wfr-compact-actions");
      const timelineButton = createFriendNoteButton(`关系时间线（${eventCount} 条事件）`);
      timelineButton.addEventListener("click", () => {
        if (!isActiveProfileNoteControl(context, timelineButton)) return;
        showTimeline(context.ownerUid, context.targetUid, () =>
          showFriendNoteDetail(context.ownerUid, context.targetUid, null)
        );
      });
      actions.append(timelineButton);
      root.append(actions);
    }
  }

  // Shows the panel for exactly the profile this tab is on. It reads local state
  // only: no request is sent, no visit is recorded, and Weibo's own nodes are
  // left untouched apart from one inserted sibling.
  function ensureProfileFriendNotes() {
    if (!pageCleanupPreferences.showProfileFriendNotes) {
      teardownProfileFriendNotes();
      return false;
    }
    const targetUid = resolveProfileRouteTargetUid();
    const owner = determineCurrentUid();
    if (targetUid === null || (owner.ok && owner.uid === targetUid)) {
      if (
        typeof location !== "undefined" &&
        location.origin === WEIBO_MAIN_ORIGIN &&
        couldBeCustomProfilePathname(location.pathname)
      ) {
        if (profileFriendNotesContext) teardownProfileFriendNotes();
        scheduleProfileFriendNotesDiscovery();
        return false;
      }
      teardownProfileFriendNotes();
      return false;
    }
    const ownerUid = owner.ok ? owner.uid : null;
    if (
      profileFriendNotesContext === null ||
      profileFriendNotesContext.ownerUid !== ownerUid ||
      profileFriendNotesContext.targetUid !== targetUid
    ) {
      teardownProfileFriendNotes();
      const key = ownerUid + "/" + targetUid;
      const saved = suspendedProfileDrafts.get(key);
      suspendedProfileDrafts.delete(key);
      profileFriendNotesContext = saved?.editor.hasUnsavedChanges()
        ? saved
        : { ownerUid, targetUid, root: null, editor: null };
    }
    const context = profileFriendNotesContext;

    const point = findProfileExtrasInsertionPoint();
    if (!point) {
      disconnectProfileFriendNotesObserver();
      scheduleProfileFriendNotesDiscovery();
      return false;
    }
    cancelProfileFriendNotesDiscovery();
    // The same node is re-attached if Weibo re-renders around it, so text being
    // edited survives a host refresh on the same profile.
    if (context.root === null) context.root = renderProfileFriendNotes(context);
    if (context.root.parentNode !== point.host) {
      point.host.insertBefore(context.root, point.before);
    }
    profileFriendNotesObserver ||= new MutationObserver(scheduleProfileFriendNotesEnsure);
    observeProfileHost(profileFriendNotesObserver, point);
    return true;
  }

  function rebuildProfileFriendNotes() {
    teardownProfileFriendNotes();
    return ensureProfileFriendNotes();
  }
