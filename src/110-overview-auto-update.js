
  const OVERVIEW_EXPORT_COLUMNS = Object.freeze([
    "UID",
    "昵称",
    "关系状态",
    "微博备注",
    "友人标签",
    "友人备注",
  ]);

  function buildOverviewExportRows(records, notesByUid) {
    return records.map((record) => {
      const note =
        notesByUid !== null && hasOwn(notesByUid, record.uid)
          ? notesByUid[record.uid]
          : null;
      return [
        record.uid,
        record.screenName,
        record.followsMe ? "互相关注" : "单向关注",
        record.remark || "",
        note && Array.isArray(note.tags) ? note.tags.join("、") : "",
        note && typeof note.note === "string" ? note.note : "",
      ];
    });
  }

  function buildOverviewExportMarkdown(ownerUid, records, notesByUid, exportedAt) {
    const lines = [
      "# Weibo Toolkit 关注关系名单导出",
      "",
      `- 账号 UID：${ownerUid}`,
      `- 导出时间：${exportedAt.toISOString()}`,
      `- 当前筛选账号数：${records.length}`,
      `- Weibo Toolkit 版本：${APP_VERSION}`,
      "",
      "> 本文件仅导出当前筛选条件下的 API 可见关注名单，不代表全部关注关系。",
      "",
    ];
    if (records.length === 0) {
      lines.push("暂无匹配的关注账号。", "");
      return lines.join("\n");
    }
    lines.push(
      ...buildExportMarkdownTable(
        OVERVIEW_EXPORT_COLUMNS,
        buildOverviewExportRows(records, notesByUid)
      ),
      ""
    );
    return lines.join("\n");
  }

  function filterOverviewFollowingRecords(
    records,
    filter,
    query,
    notesByUid = null,
    facts = null
  ) {
    const mode =
      filter === "MUTUAL" || filter === "ONE_WAY" ? filter : "ALL";
    const needle = String(query || "").trim().toLowerCase();
    return records.filter((record) => {
      if (mode === "MUTUAL" && !record.followsMe) return false;
      if (mode === "ONE_WAY" && record.followsMe) return false;
      if (needle === "") return true;
      if (
        notesByUid !== null &&
        hasOwn(notesByUid, record.uid) &&
        friendNoteMatchesSearchText(notesByUid[record.uid], needle)
      ) {
        return true;
      }
      return Boolean(facts?.matchingName(record.uid, needle)) || [record.screenName, record.remark, record.uid].some(
        (value) =>
          typeof value === "string" && value.toLowerCase().includes(needle)
      );
    });
  }

  function showRelationshipOverview(viewState) {
    const view =
      isPlainObject(viewState) &&
      typeof viewState.filter === "string" &&
      typeof viewState.query === "string"
        ? {
            filter: viewState.filter,
            query: viewState.query,
            shown:
              typeof viewState.shown === "number" && viewState.shown > 0
                ? viewState.shown
                : FRIEND_NOTES_PAGE_SIZE,
            scrollTop:
              typeof viewState.scrollTop === "number" && viewState.scrollTop >= 0
                ? viewState.scrollTop
                : 0,
          }
        : {
            filter: "ALL",
            query: "",
            shown: FRIEND_NOTES_PAGE_SIZE,
            scrollTop: 0,
          };
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showFailure("关系概览", uidResult);
      return;
    }
    const ownerUid = uidResult.uid;
    if (deferRelationshipView(ownerUid, () => showRelationshipOverview(viewState))) return;
    const loaded = loadState(ownerUid);
    if (!loaded.ok) {
      showFailure("关系概览", loaded);
      return;
    }
    showUnreadBadgeForState(loaded.state);

    const overview = deriveRelationshipOverview(loaded.state);
    const body = showPanel("关系概览", true);

    body.classList.add("wfr-directory");
    if (overview.current === null) {
      body.append(
        createElement(
          "p",
          "尚未保存首次关注快照，暂无当前关系状态可显示。请先完成一次关系雷达更新。",
          "wfr-muted"
        )
      );
    } else {
      body.append(createElement("p", `当前关注名单 · 快照 ${formatMinute(overview.current.capturedAt)}`, "wfr-directory-lead"));
    }

    const history = createElement("details", null, "wfr-scan-details wfr-overview-history");
    history.open = viewState?.historyOpen === true;
    history.append(createElement("summary", `历史事件次数 · 关系雷达 ${overview.totalEvents} 条，未读 ${overview.unreadEvents} 条`));
    for (const type of Object.values(EVENT)) {
      addLine(history, EVENT_LABELS[type], overview.historicalEventCounts[type]);
    }
    body.append(history);
    watchRelationshipPanel(body, ownerUid, () => showRelationshipOverview({ ...view, historyOpen: history.open }));

    if (overview.current !== null && loaded.state.latestSnapshot !== null) {
      const records = loaded.state.latestSnapshot.records;
      const followers = loadFollowerState(ownerUid);
      const facts = buildProfileLocalFactsIndex(loaded.state, followers.ok ? followers.state : null);
      if (!followers.ok) appendHistoryWarning(body);
      const notesLoaded = loadFriendNotesState(ownerUid);
      const notedUids = notesLoaded.ok ? notesLoaded.state.notes : null;

      const filterRow = createElement("div", null, "wfr-overview-filters");
      filterRow.setAttribute("role", "group");
      filterRow.setAttribute("aria-label", "按关系状态筛选");
      const shortcuts = new Map();
      const filterSelect = createElement("select", null, "wfr-select");
      filterSelect.setAttribute("aria-label", "按关系状态筛选");
      for (const [value, label] of [
        ["ALL", `全部可见关注（${overview.current.visibleFollowing}）`],
        ["MUTUAL", `互相关注（${overview.current.mutual}）`],
        ["ONE_WAY", `单向关注（${overview.current.oneWay}）`],
      ]) {
        const option = createElement("option", label);
        option.value = value;
        option.selected = value === view.filter;
        filterSelect.append(option);
        const shortcut = createFriendNoteButton(label, "wfr-button wfr-relation-filter");
        shortcut.addEventListener("click", () => {
          filterSelect.value = value;
          changeFilter();
        });
        shortcuts.set(value, shortcut);
        filterRow.append(shortcut);
      }
      filterSelect.value =
        view.filter === "MUTUAL" || view.filter === "ONE_WAY"
          ? view.filter
          : "ALL";
      filterRow.append(filterSelect);
      body.append(filterRow, createElement("p", "单向关注指你关注了对方，但最近快照未显示对方关注你。", "wfr-muted wfr-list-summary"));

      const search = createElement("input", null, "wfr-search");
      search.type = "search";
      search.placeholder = "搜索昵称、旧昵称、微博备注、UID 或友人备注/标签";
      search.setAttribute("aria-label", "搜索当前关注名单");
      search.value = view.query;
      const tools = createElement("div", null, "wfr-search-row");

      const exportActions = createElement("div", null, "wfr-actions");
      const exportCsvButton = createElement("button", "导出当前名单 CSV", "wfr-button");
      const exportMdButton = createElement(
        "button",
        "导出当前名单 Markdown",
        "wfr-button"
      );
      exportCsvButton.type = "button";
      exportMdButton.type = "button";
      exportActions.append(exportCsvButton, exportMdButton);
      tools.append(search, exportActions);
      body.append(tools);

      const summary = createElement("p", "", "wfr-muted wfr-list-summary");
      summary.setAttribute("role", "status");
      summary.setAttribute("aria-live", "polite");
      const list = createElement("div", null, "wfr-event-list");
      const moreActions = createElement("div", null, "wfr-actions");
      const moreButton = createElement("button", "加载更多", "wfr-button");
      moreButton.type = "button";
      moreActions.append(moreButton);
      body.append(summary, list, moreActions);

      let matching = [];
      let shown = 0;
      const captureReturnToOverview = (focusUid, focusAction) => {
        const savedView = {
          historyOpen: history.open,
          filter: filterSelect.value,
          query: String(search.value || ""),
          shown: Math.max(FRIEND_NOTES_PAGE_SIZE, shown),
          scrollTop: Number(body.scrollTop) || 0,
        };
        return ownerBackAction(ownerUid, () => showRelationshipOverview({ ...savedView, focusUid, focusAction }));
      };
      watchRelationshipPanel(body, ownerUid, () => captureReturnToOverview()());

      function buildRecordCard(record) {
        const item = createElement("article", null, "wfr-event wfr-person-row");
        const head = createElement("div", null, "wfr-person-head");
        item.append(head);
        head.append(
          createElement(
            "h3",
            `${record.screenName} · ${
              record.followsMe ? "互相关注" : "单向关注"
            }`
          )
        );
        head.append(createElement("small", `UID ${record.uid}`, "wfr-uid"));
        const hint = matchedNameHint(facts, record.uid, view.query, record.screenName);
        if (hint) item.append(createElement("p", hint, "wfr-alias"));
        if (typeof record.remark === "string" && record.remark.trim() !== "") {
          item.append(createElement("p", `微博备注：${record.remark}`, "wfr-change-line"));
        }
        if (notedUids !== null && hasOwn(notedUids, record.uid)) {
          appendFriendNoteInlineSummary(item, notedUids[record.uid]);
        }
        const actions = createElement("div", null, "wfr-actions");
        actions.append(createFriendNoteProfileLink(record.uid));
        const eventCount = facts.eventCount(record.uid);
        if (eventCount > 0) {
          const timelineButton = createElement(
            "button",
            `关系时间线（${eventCount} 条事件）`,
            "wfr-button"
          );
          timelineButton.type = "button";
          timelineButton.classList.add("wfr-timeline-action");
          timelineButton.addEventListener("click", () =>
            showTimeline(ownerUid, record.uid, captureReturnToOverview(record.uid, ".wfr-timeline-action"))
          );
          actions.append(timelineButton);
        }
        if (notedUids !== null) {
          const noteButton = createElement(
            "button",
            hasOwn(notedUids, record.uid) ? "友人档案" : "写档案",
            "wfr-button"
          );
          noteButton.type = "button";
          noteButton.classList.add("wfr-note-action");
          noteButton.addEventListener("click", () =>
            showFriendNoteDetail(ownerUid, record.uid, null, captureReturnToOverview(record.uid, ".wfr-note-action"))
          );
          actions.append(noteButton);
        }
        item.append(actions);
        return item;
      }

      function renderMore(batchSize = FRIEND_NOTES_PAGE_SIZE) {
        const next = matching.slice(shown, shown + batchSize);
        for (const record of next) list.append(buildRecordCard(record));
        shown += next.length;
        const remaining = matching.length - shown;
        moreActions.hidden = remaining <= 0;
        moreButton.textContent = `加载更多（还有 ${remaining} 个账号）`;
      }

      function renderList(
        initialShown = FRIEND_NOTES_PAGE_SIZE,
        initialScrollTop = 0
      ) {
        if (!isCurrentOwner(ownerUid)) return showToolkitHome();
        clearNode(list);
        matching = filterOverviewFollowingRecords(
          records,
          view.filter,
          view.query,
          notedUids,
          facts
        );
        for (const [key, button] of shortcuts) {
          button.setAttribute("aria-pressed", String(filterSelect.value === key));
        }
        shown = 0;
        exportCsvButton.disabled = matching.length === 0;
        exportMdButton.disabled = matching.length === 0;
        summary.textContent =
          matching.length === records.length
            ? `共 ${records.length} 个关注账号`
            : `共 ${records.length} 个关注账号，匹配 ${matching.length} 个`;
        if (matching.length === 0) {
          list.append(
            createElement("p", "没有匹配的关注账号。", "wfr-muted wfr-empty")
          );
        }
        renderMore(Math.max(FRIEND_NOTES_PAGE_SIZE, initialShown));
        if (initialScrollTop > 0) body.scrollTop = initialScrollTop;
      }

      function exportFilteredOverview(format) {
        if (!canExportList(ownerUid, summary)) return;
        const exportedAt = new Date();
        const isCsv = format === "csv";
        const extension = isCsv ? "csv" : "md";
        const filename = namedExportFilename(
          "weibo-toolkit-following",
          ownerUid,
          exportedAt,
          extension
        );
        const savedView = {
          historyOpen: history.open,
          filter: filterSelect.value,
          query: String(search.value || ""),
          shown: Math.max(FRIEND_NOTES_PAGE_SIZE, shown),
          scrollTop: Number(body.scrollTop) || 0,
        };
        deliverTableExport({
          panelTitle: "已请求浏览器下载关注名单",
          failureTitle: "导出关注名单",
          formatLabel: isCsv ? "CSV" : "Markdown",
          filename,
          mimeType: isCsv
            ? "text/csv;charset=utf-8"
            : "text/markdown;charset=utf-8",
          content: isCsv
            ? buildExportCsv(
                OVERVIEW_EXPORT_COLUMNS,
                buildOverviewExportRows(matching, notedUids)
              )
            : buildOverviewExportMarkdown(
                ownerUid,
                matching,
                notedUids,
                exportedAt
              ),
          countLabel: "已导出账号数",
          count: matching.length,
          onBack: ownerBackAction(ownerUid, () => showRelationshipOverview(savedView)),
        });
      }

      exportCsvButton.addEventListener("click", () =>
        exportFilteredOverview("csv")
      );
      exportMdButton.addEventListener("click", () =>
        exportFilteredOverview("markdown")
      );

      function changeFilter() {
        view.filter = filterSelect.value;
        renderList();
      }
      filterSelect.addEventListener("change", changeFilter);
      onCommittedInput(search, () => {
        view.query = String(search.value || "");
        view.shown = FRIEND_NOTES_PAGE_SIZE;
        view.scrollTop = 0;
        renderList();
      });
      bindLoadMore(moreButton, list, ownerBackAction(ownerUid, renderMore), "a");
      renderList(view.shown, view.scrollTop);
      if (viewState?.focusUid) {
        const index = matching.findIndex((record) => record.uid === viewState.focusUid);
        if (index >= shown && index < shown + FRIEND_NOTES_PAGE_SIZE) renderMore();
        const action = list.children[index]?.querySelector(viewState.focusAction);
        (action || search).focus();
      }
    }
  }

  // The button carries an explicit accessible name, so it has to be recomposed
  // whenever either the label or the badge changes.
  function syncLauncherAccessibleName() {
    if (!launcherButton || !launcherLabel || !launcherBadge) return;
    const unread = launcherBadge.hidden
      ? ""
      : `，${launcherBadge.textContent} 条未读事件`;
    launcherButton.setAttribute(
      "aria-label",
      `${launcherLabel.textContent}${unread}`
    );
  }

  function setLauncherLabel(text) {
    if (!launcherLabel) return;
    launcherLabel.textContent = text;
    syncLauncherAccessibleName();
  }

  function setLauncherStatus(text, resetAfterMilliseconds, ownerUid = null) {
    if (!launcherButton) return;
    if (ownerUid !== null && !isCurrentOwner(ownerUid)) {
      if (launcherStatusOwnerUid === ownerUid) setLauncherStatus(LAUNCHER_LABEL);
      return;
    }
    launcherStatusOwnerUid = ownerUid;
    if (launcherStatusTimer !== null) {
      clearTimeout(launcherStatusTimer);
      launcherStatusTimer = null;
    }
    setLauncherLabel(text);
    if (typeof resetAfterMilliseconds === "number") {
      launcherStatusTimer = setTimeout(() => {
        setLauncherLabel(LAUNCHER_LABEL);
        launcherStatusOwnerUid = null;
        launcherStatusTimer = null;
      }, resetAfterMilliseconds);
    }
  }

  // Purely visual: the badge reads stored state and never writes it or fetches.
  function showUnreadBadge(unreadEventCount) {
    if (!launcherBadge) return;
    const badgeText = formatUnreadBadge(unreadEventCount);
    launcherBadge.textContent = badgeText === null ? "" : badgeText;
    launcherBadge.hidden = badgeText === null;
    syncLauncherAccessibleName();
  }

  function showUnreadBadgeForState(state) {
    showUnreadBadge(countUnreadEvents(state.events));
  }

  function refreshUnreadBadge() {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showUnreadBadge(0);
      return;
    }
    const loaded = loadState(uidResult.uid);
    showUnreadBadge(loaded.ok ? countUnreadEvents(loaded.state.events) : 0);
  }

  function pageLockManager() {
    try {
      const locks = typeof unsafeWindow !== "undefined" && unsafeWindow?.navigator?.locks;
      if (typeof locks?.request === "function") return locks;
    } catch (_) {
      // Some userscript wrappers do not expose the page's navigator.
    }
    try {
      if (typeof window !== "undefined" && window.location?.origin === location.origin) {
        const locks = window.navigator?.locks;
        if (typeof locks?.request === "function") return locks;
      }
    } catch (_) {
      // A missing same-origin lock manager must still block writes.
    }
    return null;
  }

  function automaticUpdateStatus(label, result, outcomeSaved) {
    const notice = result.failureKind === "ACCOUNT_CHANGED_DURING_SCAN" ||
      result.failureKind === "SESSION_UNVERIFIED"
      ? AUTOMATIC_OUTCOME_REASON_LABELS[result.failureKind]
      : label + (result.ok ? "自动更新完成" : "自动更新失败");
    return outcomeSaved ? notice : notice + "，结果记录未保存";
  }

  function refreshAutomaticUpdateViews(ownerUid, attemptedAt) {
    refreshOpenToolkitHome();
    // A failed scan writes its outcome without committing a new snapshot.
    if (attemptedAt !== null && relationshipPanel?.reload === showAutoUpdateSettings && isCurrentOwner(ownerUid)) {
      announceRelationshipChange(ownerUid, true, "本页");
    }
  }

  async function checkAutomaticUpdate() {
    if (anyRelationshipTaskBusy()) return { ok: true, eligible: false, reason: "UPDATE_ALREADY_RUNNING" };
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) return uidResult;
    const preliminary = evaluateAutomaticUpdateEligibility(
      uidResult.uid,
      Date.now()
    );
    if (!preliminary.ok || !preliminary.eligible) return preliminary;

    const lockManager = pageLockManager();
    if (lockManager === null) {
      return { ok: true, eligible: false, reason: "LOCK_UNAVAILABLE" };
    }

    try {
      return await lockManager.request.call(
        lockManager,
        relationshipTaskLockName(uidResult.uid),
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          if (lock === null) {
            return { ok: true, eligible: false, reason: "LOCK_NOT_ACQUIRED" };
          }

          const lockedEligibility = evaluateAutomaticUpdateEligibility(
            uidResult.uid,
            Date.now()
          );
          if (!lockedEligibility.ok || !lockedEligibility.eligible) {
            return lockedEligibility;
          }
          if (anyRelationshipTaskBusy()) {
            return { ok: true, eligible: false, reason: "UPDATE_ALREADY_RUNNING" };
          }
          const currentUid = determineCurrentUid();
          if (!currentUid.ok || currentUid.uid !== uidResult.uid) {
            return {
              ok: false,
              failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
            };
          }

          updateRunning = true;
          automaticUpdateOwnerUid = uidResult.uid;
          let result;
          // An outcome is only ever written for an attempt the storage layer
          // actually accepted, so a rejected attempt cannot leave an orphan
          // result behind for a run that never happened.
          let attemptedAt = null;
          try {
            setLauncherStatus("关系雷达正在自动更新…", null, uidResult.uid);
            refreshOpenToolkitHome();
            result = await performUpdate((progress) => reportHomeProgress(uidResult.uid, progress), () => {
              const candidate = new Date().toISOString();
              const saved = saveLastAutomaticAttempt(uidResult.uid, candidate);
              if (saved.ok) attemptedAt = candidate;
              return saved;
            });
          } catch (error) {
            result = {
              ok: false,
              failureKind: "UNKNOWN_FAILURE",
              errorName: error && error.name ? String(error.name) : "Error",
            };
          } finally {
            updateRunning = false;
            automaticUpdateOwnerUid = null;
            automaticProgress = null;
          }
          // Outcome metadata is advisory: a failed record never downgrades the
          // durable scan result, but it must not be reported as a clean run.
          const outcomeRecorded =
            attemptedAt === null ||
            saveAutomaticOutcome(
              AUTO_OUTCOME_PREFIX,
              uidResult.uid,
              attemptedAt,
              result
            ).ok;
          setLauncherStatus(
            automaticUpdateStatus("关系雷达", result, outcomeRecorded),
            AUTO_STATUS_DURATION_MS,
            uidResult.uid
          );
          refreshUnreadBadge();
          refreshAutomaticUpdateViews(uidResult.uid, attemptedAt);
          return result;
        }
      );
    } catch (error) {
      return {
        ok: true,
        eligible: false,
        reason: "LOCK_REQUEST_FAILED",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  async function checkAutomaticFollowerUpdate() {
    if (anyRelationshipTaskBusy()) return { ok: true, eligible: false, reason: "UPDATE_ALREADY_RUNNING" };
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) return uidResult;
    const preliminary = evaluateFollowerAutomaticUpdateEligibility(
      uidResult.uid,
      Date.now()
    );
    if (!preliminary.ok || !preliminary.eligible) return preliminary;

    const lockManager = pageLockManager();
    if (lockManager === null) {
      return { ok: true, eligible: false, reason: "LOCK_UNAVAILABLE" };
    }
    try {
      return await lockManager.request.call(
        lockManager,
        relationshipTaskLockName(uidResult.uid),
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          if (lock === null) {
            return { ok: true, eligible: false, reason: "LOCK_NOT_ACQUIRED" };
          }
          const lockedEligibility =
            evaluateFollowerAutomaticUpdateEligibility(
              uidResult.uid,
              Date.now()
            );
          if (!lockedEligibility.ok || !lockedEligibility.eligible) {
            return lockedEligibility;
          }
          if (anyRelationshipTaskBusy()) {
            return {
              ok: true,
              eligible: false,
              reason: "UPDATE_ALREADY_RUNNING",
            };
          }
          const currentUid = determineCurrentUid();
          if (!currentUid.ok || currentUid.uid !== uidResult.uid) {
            return {
              ok: false,
              failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
            };
          }
          let attemptedAt = null;
          followerUpdateRunning = true;
          automaticUpdateOwnerUid = uidResult.uid;
          let result;
          try {
            setLauncherStatus("粉丝快照正在自动更新…", null, uidResult.uid);
            refreshOpenToolkitHome();
            result = await performFollowerUpdate((progress) => reportHomeProgress(uidResult.uid, progress), null, {
              beforeFirstRequest() {
                const candidate = new Date().toISOString();
                const saved = saveFollowerLastAutomaticAttempt(uidResult.uid, candidate);
                if (saved.ok) attemptedAt = candidate;
                return saved;
              },
            });
          } catch (error) {
            result = {
              ok: false,
              failureKind: "UNKNOWN_FAILURE",
              errorName: error && error.name ? String(error.name) : "Error",
            };
          } finally {
            followerUpdateRunning = false;
            automaticUpdateOwnerUid = null;
            automaticProgress = null;
          }
          // No attempt or outcome belongs to this account if the session
          // check failed before the first list request.
          const outcomeSaved = attemptedAt === null || saveAutomaticOutcome(
            FOLLOWER_AUTO_OUTCOME_PREFIX,
            uidResult.uid,
            attemptedAt,
            result
          ).ok;
          setLauncherStatus(
            automaticUpdateStatus("粉丝快照", result, outcomeSaved),
            AUTO_STATUS_DURATION_MS,
            uidResult.uid
          );
          refreshAutomaticUpdateViews(uidResult.uid, attemptedAt);
          return result;
        }
      );
    } catch (error) {
      return {
        ok: true,
        eligible: false,
        reason: "LOCK_REQUEST_FAILED",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  async function checkAutomaticUpdatesSequentially() {
    const friendRadar = await checkAutomaticUpdate();
    const followerSnapshot = await checkAutomaticFollowerUpdate();
    markFeedFriendNotesStale();
    return { friendRadar, followerSnapshot };
  }

  const AUTO_INTERVAL_CHOICES = [
    [0, "关闭"],
    [24, "每 24 小时"],
    [48, "每 48 小时"],
    [72, "每 72 小时"],
    [168, "每 7 天"],
    [360, "每 15 天"],
  ];

  function showAutoUpdateSettings(notice) {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) {
      showFailure("自动更新设置", uidResult);
      return;
    }
    if (deferRelationshipView(uidResult.uid, () => showAutoUpdateSettings(notice))) return;
    const interval = loadAutoInterval(uidResult.uid);
    // The snapshot states only feed the read-only lines below. When one cannot
    // be read, its section says so and the settings (and the appearance
    // control) stay reachable.
    const loaded = loadState(uidResult.uid);
    const lastAttempt = loadLastAutomaticAttempt(uidResult.uid);
    const lastOutcome = loadAutomaticOutcome(
      AUTO_OUTCOME_PREFIX,
      uidResult.uid
    );
    const followerInterval = loadFollowerAutoInterval(uidResult.uid);
    const followerState = loadFollowerState(uidResult.uid);
    const followerLastAttempt = loadFollowerLastAutomaticAttempt(
      uidResult.uid
    );
    const followerLastOutcome = loadAutomaticOutcome(
      FOLLOWER_AUTO_OUTCOME_PREFIX,
      uidResult.uid
    );

    const body = showPanel("自动更新与外观", true);
    watchRelationshipPanel(body, uidResult.uid, showAutoUpdateSettings);
    if (notice) body.append(createElement("p", notice, "wfr-success"));

    function appendAutoIntervalSection(config) {
      body.append(createElement("h3", config.title));
      body.append(
        createElement("p", "仅在打开微博网页时检查。", "wfr-muted")
      );
      if (!config.stateLoaded.ok) {
        body.append(createElement("p", config.unreadableText, "wfr-error"));
      } else if (config.stateLoaded.state.latestSnapshot === null) {
        body.append(createElement("p", config.emptySnapshotHint, "wfr-muted"));
      }
      let currentHours = config.interval.ok ? config.interval.value : null;
      const label = createElement("label", "自动更新间隔：", "wfr-row");
      const select = createElement("select", null, "wfr-select");
      select.setAttribute("aria-label", config.selectLabel);
      if (!config.interval.ok) {
        const unavailable = createElement("option", "间隔无法读取");
        unavailable.value = "";
        select.append(unavailable);
        select.disabled = true;
      }
      for (const [hours, text] of AUTO_INTERVAL_CHOICES) {
        const option = createElement("option", text);
        option.value = String(hours);
        option.selected = hours === currentHours;
        select.append(option);
      }
      select.value = currentHours === null ? "" : String(currentHours);
      label.append(select);
      body.append(label);
      addLine(
        body,
        "上次成功更新",
        !config.stateLoaded.ok
          ? "无法读取"
          : config.stateLoaded.state.latestSnapshot === null
            ? "—"
            : formatTime(config.stateLoaded.state.latestSnapshot.capturedAt)
      );
      addLine(
        body,
        "上次自动尝试",
        !config.lastAttempt.ok ? "无法读取" : config.lastAttempt.value === null ? "—" : formatTime(config.lastAttempt.value)
      );
      addLine(
        body,
        "上次自动结果",
        config.lastAttempt.ok && config.lastOutcome.ok
          ? describeAutomaticOutcomeForAttempt(config.lastAttempt.value, config.lastOutcome.value)
          : "无法读取"
      );
      if (config.extraHint) {
        body.append(createElement("p", config.extraHint, "wfr-muted"));
      }
      const statusNode = createElement("p", "", "wfr-success wfr-browse-status");
      statusNode.setAttribute("role", "status");
      statusNode.setAttribute("aria-live", "polite");
      select.addEventListener("change", () => {
        if (!config.interval.ok) return;
        const currentUid = determineCurrentUid();
        if (!currentUid.ok || currentUid.uid !== uidResult.uid) {
          select.value = String(currentHours);
          showFailure("自动更新设置", {
            failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
          });
          return;
        }
        const selectedHours = Number(select.value);
        if (!AUTO_INTERVAL_HOURS.includes(selectedHours)) {
          select.value = String(currentHours);
          showFailure("自动更新设置", {
            failureKind: "STORAGE_ERROR",
            reason: config.invalidReason,
          });
          return;
        }
        const saved = config.save(uidResult.uid, selectedHours);
        if (!saved.ok) {
          select.value = String(currentHours);
          statusNode.className = "wfr-error wfr-browse-status";
          statusNode.textContent = "未能确认自动更新间隔已保存，请重新打开设置核对。";
          return;
        }
        currentHours = selectedHours;
        statusNode.className = "wfr-success wfr-browse-status";
        statusNode.textContent = config.savedNotice;
      });
      body.append(statusNode);
    }

    appendAutoIntervalSection({
      title: "关系雷达自动更新",
      selectLabel: "关系雷达自动更新间隔",
      stateLoaded: loaded,
      unreadableText: "关系雷达本地数据无法读取。",
      emptySnapshotHint:
        "请先手动完成一次关系雷达更新，自动更新不会保存首次快照。",
      interval,
      lastAttempt,
      lastOutcome,
      invalidReason: "AUTO_INTERVAL_INVALID",
      save: saveAutoInterval,
      savedNotice: "关系雷达自动更新间隔已保存。",
    });

    appendAutoIntervalSection({
      title: "粉丝快照自动更新",
      selectLabel: "粉丝快照自动更新间隔",
      stateLoaded: followerState,
      unreadableText: "粉丝快照本地状态无法读取。",
      emptySnapshotHint:
        "首次到期的自动更新会保存首次粉丝快照，不会生成历史变化事件。",
      interval: followerInterval,
      lastAttempt: followerLastAttempt,
      lastOutcome: followerLastOutcome,
      extraHint: "首次启用建议选择每 72 小时。",
      invalidReason: "FOLLOWER_AUTO_INTERVAL_INVALID",
      save: saveFollowerAutoInterval,
      savedNotice: "粉丝快照自动更新间隔已保存。",
    });

    body.append(createElement("h3", "外观"));
    body.append(buildAppearanceControl());
    body.append(
      createElement(
        "p",
        "仅影响 Toolkit 自己的界面。",
        "wfr-muted"
      )
    );
  }
