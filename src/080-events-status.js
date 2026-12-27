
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

  function sortEventsNewestFirst(events) {
    return [...events].sort(
      (a, b) =>
        Date.parse(b.detectedAt) - Date.parse(a.detectedAt) || b.id.localeCompare(a.id)
    );
  }

  // Identity is the stable UID only: a renamed account keeps one timeline, and two
  // accounts sharing a nickname never merge.
  function eventsForSubject(events, subjectUid) {
    return sortEventsNewestFirst(
      events.filter((event) => event.subjectUid === subjectUid)
    );
  }

  function countEventsBySubject(events) {
    const counts = new Map();
    for (const event of events) {
      counts.set(event.subjectUid, (counts.get(event.subjectUid) || 0) + 1);
    }
    return counts;
  }

  function bestDisplayName(state, subjectUid) {
    const snapshot = state.latestSnapshot;
    if (snapshot) {
      const record = snapshot.records.find((entry) => entry.uid === subjectUid);
      if (record) return record.screenName;
    }
    const history = eventsForSubject(state.events, subjectUid);
    return history.length > 0 ? history[0].displayName : subjectUid;
  }

  function matchesEventQuery(event, query, notesByUid = null) {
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
    unreadOnly = false
  ) {
    const allowedType =
      typeof typeFilter === "string" && hasOwn(EVENT_LABELS, typeFilter)
        ? typeFilter
        : "ALL";
    return events.filter(
      (event) =>
        (allowedType === "ALL" || event.type === allowedType) &&
        (!unreadOnly || !event.read) &&
        matchesEventQuery(event, query, notesByUid)
    );
  }

  async function persistEventsReadByIds(ownerUid, eventIds) {
    return withFriendRadarStateLock(ownerUid, async () => {
      const currentUid = determineCurrentUid();
      if (!currentUid.ok || currentUid.uid !== ownerUid) {
        return { ok: false, failureKind: "UID_UNAVAILABLE" };
      }
      const fresh = loadState(ownerUid);
      if (!fresh.ok) return fresh;
      // A restore in another tab can replace the event list while this
      // view is open. Never report a missing event as successfully marked.
      const matching = fresh.state.events.filter((entry) => eventIds.has(entry.id));
      if (matching.length !== eventIds.size) return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      if (matching.every((entry) => entry.read)) return fresh;
      const nextState = markEventsReadByIds(fresh.state, eventIds);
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
    if (notice) {
      const message = createElement("p", notice, "wfr-success");
      message.setAttribute("role", "status");
      body.append(message);
    }
    // Opening the list only reflects read state; it never changes it.
    const unread = countUnreadEvents(state.events);
    showUnreadBadge(unread);
    addLine(body, "事件总数", state.events.length);
    addLine(body, "未读", unread);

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

    async function markReadAndRefresh(ids, subjectUid) {
      const index = subjectUid ? groupList.findIndex((group) => group[0].subjectUid === subjectUid) : -1;
      const saved = await persistEventsReadByIds(ownerUid, ids);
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
    body.append(search);

    const filterRow = createElement("div", null, "wfr-filter-row");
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
    filterRow.append(typeSelect, unreadLabel);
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
      const ids = new Set(matching.filter((event) => !event.read).map((event) => event.id));
      markButton.disabled = true;
      return markReadAndRefresh(ids);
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
    body.append(summary, actions, createElement("p", "恢复数据请使用 JSON 备份。", "wfr-muted"), list, moreActions);

    const newestFirst = sortEventsNewestFirst(state.events);
    const historyCounts = countEventsBySubject(newestFirst);
    const totalAccounts = historyCounts.size;
    // Read once per render of the page; the cards only need to know whether a
    // note exists. Unreadable notes simply mean no shortcut is offered.
    const notesLoaded = loadFriendNotesState(ownerUid);
    const notedUids = notesLoaded.ok ? notesLoaded.state.notes : null;
    const captureReturnToEvents = () => {
      const savedView = captureSavedView();
      return ownerBackAction(ownerUid, () => {
        const fresh = loadState(ownerUid);
        if (!fresh.ok) return showFailure("读取关系事件失败", fresh, true);
        renderEvents(ownerUid, fresh.state, null, savedView);
      });
    };

    let groupList = [];

    function renderMore(batchSize = FRIEND_NOTES_PAGE_SIZE) {
      const next = groupList.slice(shown, shown + batchSize);
      for (const group of next) {
        list.append(
          buildEventCard(
            ownerUid,
            state,
            group,
            historyCounts.get(group[0].subjectUid),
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
      clearNode(list);
      shown = 0;
      matching = filterEvents(
        newestFirst,
        search.value || "",
        notedUids,
        typeSelect.value,
        unreadInput.checked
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
    bindLoadMore(moreButton, list, renderMore, "button");
    renderList(view.shown);
    if (view.scrollTop > 0) body.scrollTop = view.scrollTop;
    if (rawView.focusSubjectUid) {
      // With unread-only enabled the card can disappear. Continue with the
      // next account at that position, or the last one on the page.
      const same = groupList.findIndex((group) => group[0].subjectUid === rawView.focusSubjectUid);
      const index = same >= 0 && same < shown ? same : Math.min(rawView.focusIndex, shown - 1);
      const target = shown ? list.children[index] : list;
      target.querySelector("button").focus();
    }
  }

  // group: the matching events of one account, newest first.
  function buildEventCard(
    ownerUid,
    state,
    group,
    historyCount,
    notedUids,
    captureReturn,
    onMarkRead
  ) {
    const captureReturnToEvents =
      typeof captureReturn === "function"
        ? captureReturn
        : () => () => renderEvents(ownerUid, state, null);
    const event = group[0];
    const unreadIds = new Set(group.filter((entry) => !entry.read).map((entry) => entry.id));
    const accountName = event.displayName.trim() || `UID ${event.subjectUid}`;
    const readStatus = unreadIds.size ? `${unreadIds.size} 条未读` : "已读";
    const item = createElement(
      "article",
      null,
      unreadIds.size ? "wfr-event wfr-event-unread" : "wfr-event"
    );
    item.append(createElement("h3", `${accountName} · ${readStatus}`));
    addLine(item, "最新事件", EVENT_LABELS[event.type] || event.type);
    addLine(item, "时间", formatTime(event.detectedAt));
    addLine(item, "UID", event.subjectUid);
    if (event.type === EVENT.SCREEN_NAME_CHANGED) {
      addLine(item, "变化", describeEvent(event));
    }
    if (notedUids !== null && hasOwn(notedUids, event.subjectUid)) {
      appendFriendNoteInlineSummary(item, notedUids[event.subjectUid]);
    }
    const actions = createElement("div", null, "wfr-actions");
    const detailButton = createElement("button", "详情", "wfr-button");
    detailButton.type = "button";
    detailButton.addEventListener("click", () =>
      showEventDetail(ownerUid, state, event, captureReturnToEvents())
    );
    actions.append(detailButton);
    if (unreadIds.size && typeof onMarkRead === "function") {
      const readButton = createElement("button", "标为已读", "wfr-button");
      readButton.type = "button";
      readButton.addEventListener("click", async () => {
        readButton.disabled = true;
        await onMarkRead(unreadIds, event.subjectUid);
      });
      actions.append(readButton);
    }
    // The whole stored history of the account, not just what the search
    // matched: that is what the timeline behind the button shows.
    if (historyCount > 1) {
      const moreButton = createElement(
        "button",
        `关系时间线（${historyCount} 条事件）`,
        "wfr-button"
      );
      moreButton.type = "button";
      moreButton.addEventListener("click", () =>
        showTimeline(ownerUid, state, event.subjectUid, captureReturnToEvents())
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
      noteButton.addEventListener("click", () =>
        showFriendNoteDetail(ownerUid, event.subjectUid, null, captureReturnToEvents())
      );
      actions.append(noteButton);
    }
    item.append(actions);
    return item;
  }

  function showEventDetail(ownerUid, state, event, onBack) {
    if (!isCurrentOwner(ownerUid)) return showToolkitHome();
    const backToEvents =
      typeof onBack === "function"
        ? onBack
        : () => viewEvents();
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
    const historyCount = eventsForSubject(state.events, event.subjectUid).length;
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
    const reopenDetail = () => {
      const fresh = loadState(ownerUid);
      if (!fresh.ok) return showFailure("读取关系事件失败", fresh, backToEvents);
      const latestEvent = fresh.state.events.find((entry) => entry.id === event.id);
      if (!latestEvent) return backToEvents();
      showEventDetail(ownerUid, fresh.state, latestEvent, backToEvents);
    };
    timelineButton.addEventListener("click", () =>
      showTimeline(ownerUid, state, event.subjectUid, reopenDetail)
    );
    actions.append(timelineButton);
    if (!event.read) {
      const readButton = createElement("button", "标为已读", "wfr-button");
      readButton.type = "button";
      readButton.addEventListener("click", async () => {
        readButton.disabled = true;
        const saved = await persistEventsReadByIds(ownerUid, new Set([event.id]));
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
        const updated = saved.state.events.find((entry) => entry.id === event.id);
        showEventDetail(ownerUid, saved.state, updated, backToEvents);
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

  function showTimeline(ownerUid, state, subjectUid, onBack) {
    if (!isCurrentOwner(ownerUid)) return showToolkitHome();
    const history = eventsForSubject(state.events, subjectUid);
    const backAction =
      typeof onBack === "function"
        ? onBack
        : () => viewEvents();
    const body = showPanel(
      `${bestDisplayName(state, subjectUid)} · 关系时间线`,
      ownerBackAction(ownerUid, backAction)
    );
    addLine(body, "UID", subjectUid);
    addLine(body, "历史事件", history.length);
    const actions = createElement("div", null, "wfr-actions wfr-compact-actions");
    actions.append(createFriendNoteProfileLink(subjectUid));
    const notesLoaded = loadFriendNotesState(ownerUid);
    if (notesLoaded.ok) {
      const noteButton = createElement(
        "button",
        hasOwn(notesLoaded.state.notes, subjectUid) ? "友人档案" : "写档案",
        "wfr-button"
      );
      noteButton.type = "button";
      noteButton.addEventListener("click", () =>
        showFriendNoteDetail(ownerUid, subjectUid, null, () => {
          const fresh = loadState(ownerUid);
          if (!fresh.ok) return showFailure("读取关系事件失败", fresh, ownerBackAction(ownerUid, backAction));
          showTimeline(ownerUid, fresh.state, subjectUid, backAction);
        })
      );
      actions.append(noteButton);
    }
    body.append(actions);

    if (history.length === 0) {
      body.append(createElement("p", "暂无事件。", "wfr-muted wfr-empty"));
      return;
    }

    const list = createElement("div", null, "wfr-event-list");
    for (const event of history) {
      const item = createElement("article", null, "wfr-event");
      item.append(createElement("h3", formatDate(event.detectedAt)));
      item.append(
        createElement("p", EVENT_LABELS[event.type] || event.type, "wfr-row")
      );
      if (event.type === EVENT.SCREEN_NAME_CHANGED) {
        item.append(createElement("p", describeEvent(event), "wfr-row"));
      }
      list.append(item);
    }
    body.append(list);
  }

  function viewEvents(unreadOnly = false) {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showFailure("关系事件", uidResult);
      return;
    }
    const loaded = loadState(uidResult.uid);
    if (!loaded.ok) {
      showFailure("关系事件", loaded);
      return;
    }
    renderEvents(uidResult.uid, loaded.state, null, { unreadOnly: unreadOnly === true });
  }

  function viewStatus() {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showFailure("关系雷达状态", uidResult);
      return;
    }
    const loaded = loadState(uidResult.uid);
    if (!loaded.ok) {
      showFailure("关系雷达状态", loaded);
      return;
    }

    const body = showPanel("关系雷达状态", true);
    const snapshot = loaded.state.latestSnapshot;
    const unread = countUnreadEvents(loaded.state.events);
    showUnreadBadge(unread);
    addLine(body, "已有快照", snapshot ? "是" : "否");
    if (snapshot) {
      addLine(body, "上次成功更新", formatTime(snapshot.capturedAt));
      addLine(body, "API 可见关注", snapshot.visibleCount);
      addLine(body, "接口总数", snapshot.reportedTotal);
      addLine(
        body,
        "未解析关系差值",
        snapshot.unresolvedRelationCount
      );
    }
    addLine(body, "事件总数", loaded.state.events.length);
    addLine(body, "未读事件", unread);
  }
