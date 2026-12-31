
  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const pad = (part) => String(part).padStart(2, "0");
    return (
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
        date.getDate()
      )} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(
        date.getSeconds()
      )}`
    );
  }

  // Minute precision for compact headers; the stored timestamp is untouched.
  function formatMinute(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const pad = (part) => String(part).padStart(2, "0");
    return (
      `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
        date.getDate()
      )} ` +
      `${pad(date.getHours())}:${pad(date.getMinutes())}`
    );
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const pad = (part) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
      date.getDate()
    )}`;
  }

  function describeEvent(event) {
    if (event.type === EVENT.SCREEN_NAME_CHANGED) {
      return `${event.previous.screenName} → ${event.current.screenName}`;
    }
    return EVENT_LABELS[event.type] || event.type;
  }

  // Both sides of a mutual-follow transition are only stated for records that are
  // present in the API-visible following list, where "you follow them" is known.
  const MUTUAL_FOLLOW_MEANING = "互相关注";
  const ONE_WAY_FOLLOW_MEANING = "你关注对方，对方未关注你";
  const VISIBLE_PRESENT_MEANING = "在你的可见关注列表中";
  const VISIBLE_ABSENT_MEANING = "不在你的可见关注列表中";

  function eventTransition(event) {
    if (event.type === EVENT.SCREEN_NAME_CHANGED) {
      return {
        previous: event.previous.screenName,
        current: event.current.screenName,
      };
    }
    if (event.type === EVENT.FOLLOW_ME_GAINED) {
      return { previous: ONE_WAY_FOLLOW_MEANING, current: MUTUAL_FOLLOW_MEANING };
    }
    if (event.type === EVENT.FOLLOW_ME_LOST) {
      return { previous: MUTUAL_FOLLOW_MEANING, current: ONE_WAY_FOLLOW_MEANING };
    }
    if (
      event.type === EVENT.VISIBLE_FOLLOWING_ADDED ||
      event.type === EVENT.VISIBLE_FOLLOWING_DISAPPEARED
    ) {
      const meaning = (visible) =>
        visible ? VISIBLE_PRESENT_MEANING : VISIBLE_ABSENT_MEANING;
      return {
        previous: meaning(event.previous.visible),
        current: meaning(event.current.visible),
      };
    }
    return null;
  }

  function compareEventTimes(a, b) {
    return b.time - a.time || b.event.id.localeCompare(a.event.id);
  }

  // Imported timestamps may carry different offsets. Resolve each instant
  // once, even when the input requires a full sort.
  function sortEventsNewestFirst(events, field = "detectedAt") {
    return events.map((event) => ({ event, time: Date.parse(event[field]) }))
      .sort(compareEventTimes).map(({ event }) => event);
  }

  function isDisappearance(event) {
    return event.type === FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED ||
      event.type === EVENT.VISIBLE_FOLLOWING_DISAPPEARED;
  }

  // IDs are unique within a source only. Keep both observations, even when
  // they reference the same UID and appear to describe the same change.
  function relationshipRows(radarEvents, followerEvents, subjectUid = null) {
    const shared = panelCache?.radar?.state.events === radarEvents &&
      panelCache.followers?.state.events === followerEvents;
    if (shared && panelCache.rows) {
      return subjectUid === null ? panelCache.rows : panelCache.rows.filter((row) => row.uid === subjectUid);
    }
    const rows = [];
    for (const event of radarEvents) {
      if (subjectUid === null || event.subjectUid === subjectUid) {
        rows.push({ event, uid: event.subjectUid, at: event.detectedAt, time: Date.parse(event.detectedAt), source: "关系雷达" });
      }
    }
    for (const event of followerEvents) {
      if (subjectUid === null || event.uid === subjectUid) {
        rows.push({ event, uid: event.uid, at: event.observedAt, time: Date.parse(event.observedAt), source: "粉丝变化" });
      }
    }
    rows.sort(compareEventTimes);
    if (shared && subjectUid === null) panelCache.rows = rows;
    return rows;
  }

  function subjectHistory(subject, uid) {
    return relationshipRows(subject.friend.ok ? subject.friend.state.events : [],
      subject.follower.ok ? subject.follower.state.events : [], uid);
  }

  function appendHistoryRows(container, rows, ownerUid, name, initialLimit = FRIEND_NOTES_PAGE_SIZE) {
    const list = createElement("div", null, "wfr-history");
    const more = createFriendNoteButton("");
    let shown = 0;
    function appendPage(limit = FRIEND_NOTES_PAGE_SIZE) {
      for (const { event, source, at } of rows.slice(shown, shown + limit)) {
        const item = createElement("div", null, "wfr-history-entry");
        const isFollower = source === "粉丝变化";
        const label = isFollower ? FOLLOWER_EVENT_LABELS[event.type] : describeEvent(event);
        const heading = createElement("strong", label);
        heading.setAttribute("tabindex", "-1");
        const meta = createElement("div", null, "wfr-history-meta");
        const time = createElement("time", formatTime(at));
        time.dateTime = at;
        meta.append(createElement("span", source), time);
        if (isFollower) item.classList.add("wfr-history-follower");
        item.append(heading, meta);
        if (event.type !== EVENT.SCREEN_NAME_CHANGED && event.displayName && event.displayName !== name) {
          item.append(createElement("small",
            `${isDisappearance(event) ? "上次记录昵称" : "记录昵称"} · ${event.displayName}`, "wfr-alias"));
        }
        if (isDisappearance(event)) {
          item.append(createElement("small", "仅表示本次列表未见，无法判断原因。", "wfr-muted"));
        }
        list.append(item);
        shown += 1;
      }
      more.hidden = shown >= rows.length;
      more.textContent = `加载更多（还有 ${rows.length - shown} 条）`;
    }
    bindLoadMore(more, list, ownerBackAction(ownerUid, appendPage), "strong");
    appendPage(Math.max(initialLimit, FRIEND_NOTES_PAGE_SIZE));
    container.append(list, more);
    return () => shown;
  }

  function matchedNameHint(facts, uid, query, displayName) {
    const needle = query.trim().toLowerCase();
    if (!needle || displayName?.toLowerCase().includes(needle)) return "";
    const match = facts.matchingName(uid, needle);
    return match ? `本地记录过的昵称：${match}` : "";
  }

  function appendHistoryWarning(body) {
    body.append(createElement("p", "部分关系数据无法读取，昵称和时间线可能不完整。", "wfr-muted wfr-history-warning"));
  }

  function matchesEventQuery(event, query, notesByUid = null, facts = null) {
    const needle = String(query).trim().toLowerCase();
    if (needle === "") return true;
    if (
      notesByUid !== null &&
      hasOwn(notesByUid, event.subjectUid) &&
      friendNoteMatchesSearchText(notesByUid[event.subjectUid], needle)
    ) {
      return true;
    }
    return (
      event.subjectUid.includes(needle) ||
      event.displayName.toLowerCase().includes(needle) ||
      Boolean(facts?.matchingName(event.subjectUid, needle)) ||
      (event.type === EVENT.SCREEN_NAME_CHANGED &&
        typeof event.previous?.screenName === "string" &&
        event.previous.screenName.toLowerCase().includes(needle))
    );
  }

  function filterEvents(
    events,
    query,
    notesByUid = null,
    typeFilter = "ALL",
    unreadOnly = false,
    facts = null
  ) {
    const allowedType =
      typeof typeFilter === "string" && hasOwn(EVENT_LABELS, typeFilter)
        ? typeFilter
        : "ALL";
    return events.filter(
      (event) =>
        (allowedType === "ALL" || event.type === allowedType) &&
        (!unreadOnly || !event.read) &&
        matchesEventQuery(event, query, notesByUid, facts)
    );
  }

  async function persistEventsRead(ownerUid, confirmed) {
    const targets = new Map(confirmed.map((event) => [event.id, event]));
    return withFriendRadarStateLock(ownerUid, async () => {
      const currentUid = determineCurrentUid();
      if (!currentUid.ok || currentUid.uid !== ownerUid) {
        return { ok: false, failureKind: "UID_UNAVAILABLE" };
      }
      const fresh = loadState(ownerUid);
      if (!fresh.ok) return fresh;
      // A restore in another tab can replace the event list while this
      // view is open. Never report a missing event as successfully marked.
      const matching = fresh.state.events.filter((entry) => sameRelationshipEvent(entry, targets.get(entry.id)));
      if (matching.length !== targets.size) return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      if (matching.every((entry) => entry.read)) return fresh;
      const nextState = markEventsReadByIds(fresh.state, new Set(targets.keys()));
      const written = persistState(ownerUid, nextState, fresh.raw);
      if (!written.ok) return written;
      return { ok: true, state: nextState };
    });
  }

  function renderEvents(ownerUid, state, notice, initialQueryOrView = "") {
    if (!isCurrentOwner(ownerUid)) return showToolkitHome();
    const rawView = isPlainObject(initialQueryOrView) ? initialQueryOrView : {};
    const view =
      typeof initialQueryOrView === "string"
        ? {
            query: initialQueryOrView,
            type: "ALL",
            unreadOnly: false,
            shown: FRIEND_NOTES_PAGE_SIZE,
            scrollTop: 0,
          }
        : {
            query: typeof rawView.query === "string" ? rawView.query : "",
            type:
              typeof rawView.type === "string" && hasOwn(EVENT_LABELS, rawView.type)
                ? rawView.type
                : "ALL",
            unreadOnly: rawView.unreadOnly === true,
            shown:
              typeof rawView.shown === "number" &&
              Number.isFinite(rawView.shown) &&
              rawView.shown >= FRIEND_NOTES_PAGE_SIZE
                ? rawView.shown
                : FRIEND_NOTES_PAGE_SIZE,
            scrollTop:
              typeof rawView.scrollTop === "number" &&
              Number.isFinite(rawView.scrollTop)
                ? rawView.scrollTop
                : 0,
          };
    const body = showPanel("关系事件", true);
    watchRelationshipPanel(body, ownerUid, () => viewEvents());
    body.classList.add("wfr-directory");
    if (notice) {
      const message = createElement("p", notice, "wfr-success");
      message.setAttribute("role", "status");
      body.append(message);
    }
    // Opening the list only reflects read state; it never changes it.
    const unread = countUnreadEvents(state.events);
    showUnreadBadge(unread);
    body.append(createElement("p", `关系事件 · ${unread} 条未读`, "wfr-directory-lead"));

    if (state.events.length === 0) {
      body.append(createElement("p", "暂无事件。", "wfr-muted wfr-empty"));
      return;
    }
    let matching = [];
    let shown = 0;
    const captureSavedView = () => ({
      query: search.value,
      type: typeSelect.value,
      unreadOnly: unreadInput.checked,
      shown: Math.max(FRIEND_NOTES_PAGE_SIZE, shown || view.shown),
      scrollTop: Number(body.scrollTop) || 0,
    });

    async function markReadAndRefresh(events, subjectUid) {
      const index = subjectUid ? groupList.findIndex((group) => group[0].subjectUid === subjectUid) : -1;
      const saved = await persistEventsRead(ownerUid, events);
      if (!panelRoot?.contains(body)) {
        if (saved.ok) refreshUnreadBadge();
        return;
      }
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      if (!saved.ok) {
        showFailure("标记失败", saved, captureReturnToEvents());
        return;
      }
      const savedView = captureSavedView();
      if (index >= 0) {
        savedView.focusSubjectUid = subjectUid;
        savedView.focusIndex = index;
      }
      renderEvents(ownerUid, saved.state, "已标为已读。", savedView);
    }

    const search = createElement("input", null, "wfr-search");
    search.type = "search";
    search.placeholder = "搜索昵称、旧昵称、UID 或友人备注/标签";
    search.setAttribute("aria-label", "搜索昵称、旧昵称、UID 或友人备注/标签");
    search.value = view.query;
    const filterRow = createElement("div", null, "wfr-search-row");
    const typeSelect = createElement("select", null, "wfr-select");
    typeSelect.setAttribute("aria-label", "按事件类型筛选");
    for (const [value, label] of [
      ["ALL", "全部事件类型"],
      ...Object.entries(EVENT_LABELS),
    ]) {
      const option = createElement("option", label);
      option.value = value;
      typeSelect.append(option);
    }
    typeSelect.value = view.type;
    const unreadLabel = createElement("label", null, "wfr-hygiene-check");
    const unreadInput = createElement("input");
    unreadInput.type = "checkbox";
    unreadInput.checked = view.unreadOnly;
    unreadLabel.append(unreadInput, createElement("span", "仅看未读"));
    filterRow.append(search, typeSelect, unreadLabel);
    body.append(filterRow);

    const summary = createElement("p", "", "wfr-muted");
    summary.setAttribute("role", "status");
    summary.setAttribute("aria-live", "polite");
    const list = createElement("div", null, "wfr-event-list");
    const moreActions = createElement("div", null, "wfr-actions");
    const moreButton = createElement("button", "加载更多", "wfr-button");
    moreButton.type = "button";
    moreActions.append(moreButton);
    const actions = createElement("div", null, "wfr-actions");
    const markButton = createElement("button", null, "wfr-button");
    markButton.type = "button";
    markButton.hidden = unread === 0;
    markButton.addEventListener("click", () => {
      markButton.disabled = true;
      return markReadAndRefresh(matching.filter((event) => !event.read));
    });
    actions.append(markButton);
    const exportButtons = [["csv", "CSV"], ["markdown", "Markdown"]].map(([format, label]) => {
      const button = createElement("button", null, "wfr-button");
      button.type = "button";
      button.addEventListener("click", () => {
        if (!canExportList(ownerUid, summary)) return;
        exportEvents(ownerUid, matching, format, captureReturnToEvents());
      });
      actions.append(button);
      return { button, label };
    });
    summary.classList.add("wfr-list-summary");
    body.append(actions, summary, list, moreActions);

    const newestFirst = sortEventsNewestFirst(state.events);
    const totalAccounts = new Set(newestFirst.map((event) => event.subjectUid)).size;
    const followers = loadFollowerState(ownerUid);
    const facts = buildProfileLocalFactsIndex(state, followers.ok ? followers.state : null);
    if (!followers.ok) appendHistoryWarning(filterRow);
    // Read once per render of the page; the cards only need to know whether a
    // note exists. Unreadable notes simply mean no shortcut is offered.
    const notesLoaded = loadFriendNotesState(ownerUid);
    const notedUids = notesLoaded.ok ? notesLoaded.state.notes : null;
    const captureReturnToEvents = (uid, action) => {
      const savedView = captureSavedView();
      if (uid) {
        savedView.focusSubjectUid = uid;
        savedView.focusIndex = groupList.findIndex((group) => group[0].subjectUid === uid);
        savedView.focusAction = action;
      }
      return ownerBackAction(ownerUid, function reload() {
        if (deferRelationshipView(ownerUid, reload)) return;
        const fresh = loadState(ownerUid);
        if (!fresh.ok) return showFailure("读取关系事件失败", fresh, true);
        renderEvents(ownerUid, fresh.state, null, savedView);
      });
    };

    let groupList = [];
    watchRelationshipPanel(body, ownerUid, () => captureReturnToEvents()());

    function renderMore(batchSize = FRIEND_NOTES_PAGE_SIZE) {
      const next = groupList.slice(shown, shown + batchSize);
      for (const group of next) {
        list.append(
          buildEventCard(
            ownerUid,
            group,
            facts.eventCount(group[0].subjectUid),
            matchedNameHint(facts, group[0].subjectUid, search.value,
              group[0].type === EVENT.SCREEN_NAME_CHANGED ? describeEvent(group[0]) : group[0].displayName),
            notedUids,
            captureReturnToEvents,
            markReadAndRefresh
          )
        );
      }
      shown += next.length;
      const remaining = groupList.length - shown;
      moreActions.hidden = remaining <= 0;
      moreButton.textContent = `加载更多（还有 ${remaining} 个账号）`;
    }

    function renderList(initialLimit = FRIEND_NOTES_PAGE_SIZE) {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      clearNode(list);
      shown = 0;
      matching = filterEvents(
        newestFirst,
        search.value || "",
        notedUids,
        typeSelect.value,
        unreadInput.checked,
        facts
      );
      // One card per account, placed where its newest matching event falls.
      // The card shows that newest event; the rest are one click away in the
      // account's timeline, so an account that changed often no longer fills
      // the list.
      const groups = new Map();
      for (const event of matching) {
        const group = groups.get(event.subjectUid);
        if (group) group.push(event);
        else groups.set(event.subjectUid, [event]);
      }
      groupList = [...groups.values()];
      const unreadMatching = countUnreadEvents(matching);
      markButton.disabled = unreadMatching === 0;
      markButton.textContent = (search.value.trim() || typeSelect.value !== "ALL" || unreadInput.checked)
        ? `将匹配的 ${unreadMatching} 条标为已读`
        : `全部 ${unreadMatching} 条标为已读`;
      for (const { button, label } of exportButtons) {
        button.textContent = `导出当前 ${matching.length} 条（${label}）`;
        button.disabled = matching.length === 0;
      }
      summary.textContent =
        matching.length === newestFirst.length
          ? `共 ${totalAccounts} 个账号（${newestFirst.length} 条事件）`
          : `共 ${totalAccounts} 个账号（${newestFirst.length} 条事件），匹配 ${groupList.length} 个账号（${matching.length} 条事件）`;
      if (groupList.length === 0) {
        const allRead = unreadInput.checked && unread === 0 &&
          !search.value.trim() && typeSelect.value === "ALL";
        const empty = createElement("div", null, "wfr-muted wfr-empty");
        const reset = createElement("button", allRead ? "查看全部事件" : "重置筛选", "wfr-button");
        reset.type = "button";
        reset.addEventListener("click", () => {
          search.value = "";
          typeSelect.value = "ALL";
          unreadInput.checked = false;
          renderList();
          search.focus();
        });
        empty.append(createElement("p", allRead ? "全部已读。" : "没有匹配的事件。"), reset);
        list.append(empty);
      }
      renderMore(initialLimit);
    }

    onCommittedInput(search, () => renderList());
    typeSelect.addEventListener("change", () => renderList());
    unreadInput.addEventListener("change", () => renderList());
    bindLoadMore(moreButton, list, ownerBackAction(ownerUid, renderMore), "button");
    renderList(view.shown);
    if (view.scrollTop > 0) body.scrollTop = view.scrollTop;
    if (rawView.focusSubjectUid) {
      // With unread-only enabled the card can disappear. Continue with the
      // next account at that position, or the last one on the page.
      const same = groupList.findIndex((group) => group[0].subjectUid === rawView.focusSubjectUid);
      if (same >= shown && same < shown + FRIEND_NOTES_PAGE_SIZE) renderMore();
      if (same >= shown) return search.focus();
      const index = same >= 0 && same < shown ? same : Math.min(rawView.focusIndex, shown - 1);
      const target = shown ? list.children[index] : list;
      const button = same === index && rawView.focusAction
        ? target.querySelector(rawView.focusAction) : null;
      (button || target.querySelector("button")).focus();
    }
  }

  // group: the matching events of one account, newest first.
  function buildEventCard(
    ownerUid,
    group,
    historyCount,
    nameHint,
    notedUids,
    captureReturn,
    onMarkRead
  ) {
    const event = group[0];
    const unreadEvents = group.filter((entry) => !entry.read);
    const accountName = event.displayName.trim() || `UID ${event.subjectUid}`;
    const readStatus = unreadEvents.length ? `${unreadEvents.length} 条未读` : "已读";
    const item = createElement(
      "article",
      null,
      unreadEvents.length ? "wfr-event wfr-event-unread" : "wfr-event"
    );
    item.classList.add("wfr-person-row");
    const head = createElement("div", null, "wfr-person-head");
    const observed = createElement("time", formatMinute(event.detectedAt), "wfr-observed");
    observed.dateTime = event.detectedAt;
    head.append(
      createElement("h3", `${accountName} · ${readStatus}`),
      createElement("small", `UID ${event.subjectUid}`, "wfr-uid"),
      observed
    );
    const change = createElement("p", null, "wfr-change-line");
    change.append(createElement("span", "最新事件", "wfr-muted"), createElement("span", EVENT_LABELS[event.type]));
    item.append(head, change);
    if (event.type === EVENT.SCREEN_NAME_CHANGED) {
      change.append(createElement("span", describeEvent(event), "wfr-rename"));
    }
    if (nameHint) item.append(createElement("p", nameHint, "wfr-alias"));
    if (notedUids !== null && hasOwn(notedUids, event.subjectUid)) {
      appendFriendNoteInlineSummary(item, notedUids[event.subjectUid]);
    }
    const actions = createElement("div", null, "wfr-actions");
    const detailButton = createElement("button", "详情", "wfr-button");
    detailButton.type = "button";
    detailButton.classList.add("wfr-detail-action");
    detailButton.addEventListener("click", () =>
      showEventDetail(ownerUid, event, captureReturn(event.subjectUid, ".wfr-detail-action"))
    );
    actions.append(detailButton);
    if (unreadEvents.length && typeof onMarkRead === "function") {
      const readButton = createElement("button", "标为已读", "wfr-button");
      readButton.type = "button";
      readButton.addEventListener("click", async () => {
        readButton.disabled = true;
        await onMarkRead(unreadEvents, event.subjectUid);
      });
      actions.append(readButton);
    }
    // The whole stored history of the account, not just what the search
    // matched: that is what the timeline behind the button shows.
    if (historyCount > 0) {
      const moreButton = createElement(
        "button",
        `关系时间线（${historyCount} 条事件）`,
        "wfr-button"
      );
      moreButton.type = "button";
      moreButton.classList.add("wfr-timeline-action");
      moreButton.addEventListener("click", () =>
        showTimeline(ownerUid, event.subjectUid, captureReturn(event.subjectUid, ".wfr-timeline-action"))
      );
      actions.append(moreButton);
    }
    actions.append(createFriendNoteProfileLink(event.subjectUid));
    if (notedUids !== null) {
      const noteButton = createElement(
        "button",
        hasOwn(notedUids, event.subjectUid) ? "友人档案" : "写档案",
        "wfr-button"
      );
      noteButton.type = "button";
      noteButton.classList.add("wfr-note-action");
      noteButton.addEventListener("click", () =>
        showFriendNoteDetail(ownerUid, event.subjectUid, null, captureReturn(event.subjectUid, ".wfr-note-action"))
      );
      actions.append(noteButton);
    }
    item.append(actions);
    return item;
  }

  function showEventDetail(ownerUid, expected, backToEvents) {
    if (!isCurrentOwner(ownerUid)) return showToolkitHome();
    const reopenDetail = () => showEventDetail(ownerUid, expected, backToEvents);
    if (deferRelationshipView(ownerUid, reopenDetail)) return;
    // A list keeps its original selection until refreshed. Opening a detail
    // must not combine an obsolete event with a newly restored history.
    const fresh = loadState(ownerUid);
    if (!fresh.ok) return showFailure("读取关系事件失败", fresh, backToEvents);
    const event = fresh.state.events.find((entry) => sameRelationshipEvent(entry, expected));
    if (!event) return backToEvents();
    const body = showPanel("事件详情", ownerBackAction(ownerUid, backToEvents));
    body.append(
      createElement("h3", EVENT_LABELS[event.type] || event.type)
    );
    addLine(body, "名称", event.displayName);
    addLine(body, "UID", event.subjectUid);
    addLine(body, "检测时间", formatTime(event.detectedAt));
    addLine(body, "状态", event.read ? "已读" : "未读");

    const transition = eventTransition(event);
    if (transition) {
      addLine(body, "变化前", transition.previous);
      addLine(body, "变化后", transition.current);
    }
    const followers = loadFollowerState(ownerUid);
    const historyCount = deriveProfileLocalFacts(event.subjectUid, fresh.state, followers.ok ? followers.state : null).eventCount;
    if (!followers.ok) appendHistoryWarning(body);
    addLine(body, "该 UID 的已存事件", historyCount);

    if (event.type === EVENT.VISIBLE_FOLLOWING_DISAPPEARED) {
      body.append(
        createElement(
          "p",
          "无法判断消失的原因。",
          "wfr-muted"
        )
      );
    }

    const actions = createElement("div", null, "wfr-actions");
    const timelineButton = createElement(
      "button",
      `关系时间线（${historyCount} 条事件）`,
      "wfr-button wfr-primary"
    );
    timelineButton.type = "button";
    watchRelationshipPanel(body, ownerUid, reopenDetail);
    timelineButton.addEventListener("click", () =>
      showTimeline(ownerUid, event.subjectUid, reopenDetail)
    );
    actions.append(timelineButton);
    if (!event.read) {
      const readButton = createElement("button", "标为已读", "wfr-button");
      readButton.type = "button";
      readButton.addEventListener("click", async () => {
        readButton.disabled = true;
        const saved = await persistEventsRead(ownerUid, [event]);
        if (!panelRoot?.contains(body)) {
          if (saved.ok) refreshUnreadBadge();
          return;
        }
        if (!isCurrentOwner(ownerUid)) return showToolkitHome();
        if (!saved.ok) {
          showFailure("标记失败", saved, backToEvents);
          return;
        }
        showUnreadBadgeForState(saved.state);
        reopenDetail();
      });
      actions.append(readButton);
    }
    actions.append(createFriendNoteProfileLink(event.subjectUid));
    const notesLoaded = loadFriendNotesState(ownerUid);
    if (notesLoaded.ok) {
      const noteButton = createElement(
        "button",
        hasOwn(notesLoaded.state.notes, event.subjectUid) ? "友人档案" : "写档案",
        "wfr-button"
      );
      noteButton.type = "button";
      noteButton.addEventListener("click", () =>
        showFriendNoteDetail(ownerUid, event.subjectUid, null, reopenDetail)
      );
      actions.append(noteButton);
    }
    body.append(actions);
  }

  function showTimeline(ownerUid, subjectUid, onBack, view = {}) {
    if (!isCurrentOwner(ownerUid)) return showToolkitHome();
    if (deferRelationshipView(ownerUid, () => showTimeline(ownerUid, subjectUid, onBack, view))) return;
    const subject = loadFriendNoteSubjectView(ownerUid, subjectUid);
    const history = subjectHistory(subject, subjectUid);
    const name = subject.facts.currentName || `UID ${subjectUid}`;
    let shown = null;
    const body = showPanel(`${name} · 关系时间线`, ownerBackAction(ownerUid, onBack));
    const currentView = () => ({ shown: shown?.(), scroll: body.scrollTop });
    watchRelationshipPanel(body, ownerUid, () => showTimeline(ownerUid, subjectUid, onBack, currentView()));
    const head = createElement("div", null, "wfr-person-head");
    head.append(createElement("strong", `UID ${subjectUid} · ${history.length} 条记录`));
    const actions = createElement("div", null, "wfr-actions");
    actions.append(createFriendNoteProfileLink(subjectUid));
    if (subject.notes.ok) {
      const note = subject.notes.state.notes[subjectUid];
      const noteButton = createFriendNoteButton(note ? "友人档案" : "写档案");
      noteButton.addEventListener("click", () => {
        const saved = { ...currentView(), focusNote: true };
        showFriendNoteDetail(ownerUid, subjectUid, null, () => showTimeline(ownerUid, subjectUid, onBack, saved));
      });
      actions.append(noteButton);
    }
    head.append(actions);
    body.append(head);
    if (subject.notes.ok) appendFriendNoteInlineSummary(body, subject.notes.state.notes[subjectUid]);
    if (!subject.friend.ok || !subject.follower.ok) appendHistoryWarning(body);
    if (history.length) {
      body.append(createElement("p", "按本地观察时间排列，同一次变化可能来自两个来源。", "wfr-muted wfr-list-summary"));
      shown = appendHistoryRows(body, history, ownerUid, name, view.shown);
    } else {
      const empty = subject.friend.ok && subject.follower.ok ? "暂无事件。" : "没有可显示的记录。";
      body.append(createElement("p", empty, "wfr-muted wfr-empty"));
    }
    if (view.scroll) body.scrollTop = view.scroll;
    if (view.focusNote) {
      (actions.querySelector("button") || actions.querySelector("a")).focus();
    }
  }

  function viewEvents(unreadOnly = false) {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showFailure("关系事件", uidResult);
      return;
    }
    if (deferRelationshipView(uidResult.uid, () => viewEvents(unreadOnly))) return;
    const loaded = loadState(uidResult.uid);
    if (!loaded.ok) {
      showFailure("关系事件", loaded);
      return;
    }
    renderEvents(uidResult.uid, loaded.state, null, { unreadOnly: unreadOnly === true });
  }
