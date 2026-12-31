
  // Each Toolkit root (the launcher and the open overlay) carries the theme marker
  // itself, so no Weibo-owned node is ever touched.
  function applyThemeToRoot(node) {
    if (!node) return;
    const classNames = String(node.className)
      .split(/\s+/)
      .filter((name) => name.length > 0 && !name.startsWith("wfr-theme-"));
    classNames.push(`wfr-theme-${currentTheme}`);
    node.className = classNames.join(" ");
  }

  function applyTheme() {
    applyThemeToRoot(launcherButton);
    applyThemeToRoot(usageCornerButton);
    applyThemeToRoot(panelRoot);
    applyThemeToRoot(document.getElementById("wfr-pm-export-root"));
    applyThemeToRoot(document.getElementById(PROFILE_EXTRAS_ID));
    applyThemeToRoot(
      profileFriendNotesContext === null ? null : profileFriendNotesContext.root
    );
    applyFeedFriendNotesTheme();
  }

  function closePanel() {
    // Every way of removing the panel ends here, so this is where a locked
    // panel is held: buttons, Escape, the script menu and late callbacks alike.
    if (panelExitLocked) return;
    const dismissHandler = panelDismissHandler;
    const returnFocus = panelReturnFocus;
    panelDismissHandler = null;
    panelReturnFocus = null;
    if (panelRoot) document.removeEventListener("keydown", handlePanelKeydown);
    if (panelRoot && panelRoot.parentNode) panelRoot.parentNode.removeChild(panelRoot);
    panelRoot = null;
    panelCache = null;
    if (relationshipSync) relationshipSync.navigation = null;
    toolkitHomePanelRoot = null;
    relationshipPanel = null;
    friendNoteDetailView = null;
    panelSizeFixed = false;
    panelHeaderButtons = [];
    panelExitLocked = false;
    syncBeforeUnloadGuard();
    // Scans, restores and event clearing all run from the panel, so the local
    // facts cached for the feed entries are re-read once it is really closed.
    markFeedFriendNotesStale();
    if (typeof dismissHandler === "function") dismissHandler();
    if (
      returnFocus &&
      typeof returnFocus.focus === "function" &&
      returnFocus.isConnected !== false
    ) {
      returnFocus.focus();
    }
  }

  // Holds the panel in place for the length of a short local transaction whose
  // outcome the user must see, such as a restore. closePanel and showPanel
  // enforce it; disabling the header buttons only makes the state visible.
  function setPanelExitLocked(locked) {
    panelExitLocked = locked;
    for (const button of panelHeaderButtons) button.disabled = locked;
    const view = relationshipPanel;
    if (!locked && view?.pendingNotice) {
      const { changed, source } = view.pendingNotice;
      view.pendingNotice = null;
      if (isCurrentOwner(view.ownerUid)) announceRelationshipChange(view.ownerUid, changed, source);
    }
  }

  function isCurrentOwner(ownerUid) {
    const current = determineCurrentUid();
    return current.ok && current.uid === ownerUid;
  }

  // A Back callback can close over an entire list, including its query and
  // selection. Check the account before the callback reads or renders any of it.
  function ownerBackAction(ownerUid, reopen) {
    return () => isCurrentOwner(ownerUid) ? reopen() : showToolkitHome();
  }

  // IMEs send intermediate input events, and may send one more input after
  // compositionend. Refilter once per committed value, including a cleared one.
  function onCommittedInput(input, update, cancelPending) {
    let composing = false;
    let original = "";
    let committed = null;
    input.addEventListener("compositionstart", () => {
      composing = true;
      // A cancelled debounce must resume even when composition is dismissed.
      original = cancelPending?.() ? null : input.value;
      committed = null;
    });
    input.addEventListener("compositionend", () => {
      composing = false;
      committed = input.value;
      // Some browsers omit the trailing input. A later edit after a reset
      // must not be mistaken for that notification, even with the same text.
      setTimeout(() => { committed = null; }, 0);
      if (committed !== original) update();
    });
    input.addEventListener("input", (event) => {
      if (composing || event.isComposing) return;
      const duplicate = committed === input.value && event.inputType !== "insertFromPaste";
      committed = null;
      if (!duplicate) update();
    });
    return () => composing;
  }

  function isTextEntryElement(node) {
    if (!node || typeof node.tagName !== "string") return false;
    const tag = node.tagName.toUpperCase();
    if (tag === "TEXTAREA" || node.isContentEditable === true) return true;
    return (
      tag === "INPUT" &&
      !["checkbox", "radio", "button", "submit", "file"].includes(node.type)
    );
  }

  function panelHoldsUnsavedNote() {
    return (
      friendNoteDetailView !== null &&
      panelRoot !== null &&
      panelRoot.contains(friendNoteDetailView.editor.root) &&
      friendNoteDetailView.editor.hasUnsavedChanges()
    );
  }

  // Closing or leaving a note that has unsaved edits asks first. Escape never
  // gets this far: it does nothing at all over an unsaved note.
  function confirmLeavingUnsavedNote() {
    if (!panelHoldsUnsavedNote()) return true;
    // A save or delete that is already under way cannot be abandoned: saying
    // "discard" and then storing it anyway would be a lie. Leaving waits.
    if (friendNoteDetailView.editor.isBusy()) {
      if (typeof alert === "function") alert("正在保存，请等待完成后再离开。");
      return false;
    }
    const confirmed =
      typeof confirm !== "function" ||
      confirm("这份友人档案还有未保存的修改。确定放弃这些修改吗？");
    if (confirmed) friendNoteDetailView = null;
    return confirmed;
  }

  // Escape is left alone wherever it could cost the user something: while an
  // input method is composing, inside a text field (where it cancels a
  // candidate or clears a search), over an unsaved note, and during a removal
  // batch, whose only stop control lives in this panel.
  function handlePanelKeydown(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === "Escape") {
      if (
        panelExitLocked ||
        followerRemovalInFlight ||
        isTextEntryElement(event.target) ||
        panelHoldsUnsavedNote()
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      closePanel();
      return;
    }
    if (event.key !== "Tab" || panelRoot === null) return;
    trapDialogTabKey(event, panelRoot);
  }

  // Pages reached by navigating inside the Toolkit share one panel size, so the
  // panel does not jump between them. A panel opened on its own (a notice, a
  // failure with nothing behind it) keeps the size of its content.
  function showPanel(title, withBack = false, fixedSize = Boolean(withBack)) {
    stopSidebarPicker();
    // A locked panel, or one holding an unsaved note the user chose to keep, is
    // not replaced. The caller still gets a body to fill, but one that is never
    // attached, so no entry point needs its own check.
    if (panelExitLocked || !confirmLeavingUnsavedNote()) {
      return createElement("div", null, "wfr-body");
    }
    closeProfileNicknamePopover(false);
    const keepSize = fixedSize || panelSizeFixed;
    // Focus goes back to whatever opened the first panel of this visit, not to
    // a node of a panel that this one replaces.
    const replacing = panelRoot !== null;
    const cache = panelCache;
    const opener = replacing ? panelReturnFocus : document.activeElement;
    panelReturnFocus = null;
    closePanel();
    const root = createElement("div", null, "wfr-overlay wfr-root");
    applyThemeToRoot(root);
    let backdropMouseDown = false;
    root.addEventListener("mousedown", (event) => {
      backdropMouseDown = Boolean(event && event.target === root);
    });
    root.addEventListener("click", (event) => {
      const clickedBackdrop = backdropMouseDown && Boolean(event && event.target === root);
      backdropMouseDown = false;
      if (!clickedBackdrop) return;
      if (
        panelExitLocked ||
        followerRemovalInFlight ||
        panelHoldsUnsavedNote()
      ) {
        return;
      }
      closePanel();
    });
    const panel = createElement(
      "section",
      null,
      keepSize ? "wfr-panel wfr-panel-fixed" : "wfr-panel"
    );
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", "wfr-panel-title");
    panel.setAttribute("tabindex", "-1");
    const header = createElement("header", null, withBack ? "wfr-header wfr-header-with-back" : "wfr-header");
    const heading = createElement("h2", title);
    heading.id = "wfr-panel-title";
    const closeButton = createElement("button", "关闭", "wfr-button");
    closeButton.type = "button";
    closeButton.addEventListener("click", () => {
      if (confirmLeavingUnsavedNote()) closePanel();
    });
    const body = createElement("div", null, "wfr-body");
    if (withBack) {
      const backButton = createElement("button", "← 返回", "wfr-button");
      backButton.type = "button";
      const goBack = typeof withBack === "function" ? withBack : showToolkitHome;
      backButton.addEventListener("click", () => {
        if (confirmLeavingUnsavedNote()) goBack();
      });
      header.append(backButton, heading, closeButton);
      panelHeaderButtons = [backButton, closeButton];
    } else {
      header.append(heading, closeButton);
      panelHeaderButtons = [closeButton];
    }
    panel.append(header, body);
    root.append(panel);
    document.body.append(root);
    panelRoot = root;
    panelCache = cache || {};
    // Removing or disabling the focused control can move focus to body.
    document.addEventListener("keydown", handlePanelKeydown);
    panelSizeFixed = keepSize;
    panelReturnFocus = opener || null;
    panel.focus();
    return body;
  }

  // Consecutive lines share one group, so a run of facts reads as one list.
  function addLine(body, label, value) {
    const last = body.childNodes[body.childNodes.length - 1];
    let group =
      last && last.classList && last.classList.contains("wfr-kv-group")
        ? last
        : null;
    if (group === null) {
      group = createElement("div", null, "wfr-kv-group");
      body.append(group);
    }
    const row = createElement("p", null, "wfr-row wfr-kv");
    const strong = createElement("strong", label);
    const span = createElement("span", String(value), "wfr-value");
    row.append(strong, span);
    group.append(row);
    return span;
  }

  // Continue at the first new result, including on the last page when the
  // load-more button disappears. Each list supplies its safe navigation control.
  function bindLoadMore(button, list, appendPage, controlSelector) {
    button.addEventListener("click", () => {
      const firstNewIndex = list.children.length;
      appendPage();
      const firstNew = list.children[firstNewIndex];
      if (firstNew) firstNew.querySelector(controlSelector).focus();
    });
  }

  function formatUsageMinutes(seconds) {
    return Math.max(0, Math.round(seconds / 60));
  }

  function usageCornerText(state) {
    return `今日 ${formatUsageMinutes(
      state.currentDay.activeSeconds
    )} 分钟 · ${usageTodayPostCount(state)} 条`;
  }

  function removeUsageCorner() {
    if (usageCornerButton && usageCornerButton.parentNode) {
      usageCornerButton.parentNode.removeChild(usageCornerButton);
    }
    usageCornerButton = null;
  }

  function syncUsageCorner() {
    if (
      !usageEnabledPreference ||
      !usageCornerPreference ||
      usageRuntimeOwnerUid === null ||
      !isCurrentOwner(usageRuntimeOwnerUid) ||
      usageState === null ||
      !document.body
    ) {
      removeUsageCorner();
      return;
    }
    // Updating a visible counter on every qualified post must not parse the
    // entire store. Re-read when first shown or when the local date changes.
    const display = usageCornerButton && usageState.currentDay.date === usageLocalDateKey()
      ? { ok: true, state: usageState }
      : usageStateForDisplay(usageRuntimeOwnerUid, readUsageGeneration(usageRuntimeOwnerUid));
    if (!display.ok) return removeUsageCorner();
    if (!usageCornerButton) {
      usageCornerButton = createElement(
        "button",
        null,
        "wfr-usage-corner wfr-root"
      );
      usageCornerButton.id = USAGE_CORNER_ID;
      usageCornerButton.type = "button";
      usageCornerButton.addEventListener("click", () => showUsageStatistics());
      applyThemeToRoot(usageCornerButton);
      (launcherButton?.parentNode || document.body).append(usageCornerButton);
    }
    usageCornerButton.textContent = usageCornerText(display.state);
    usageCornerButton.setAttribute("aria-label", usageCornerButton.textContent + "，打开微博计步器");
  }

  function usageStateForDisplay(ownerUid, generation) {
    if (usageRuntimeOwnerUid === ownerUid && usageState !== null) {
      if (generation === null) return { ok: false, failureKind: "STORAGE_ERROR" };
      if (generation !== usageGeneration && !reloadUsageStateAfterRestore(ownerUid)) {
        return { ok: false, failureKind: "STORAGE_ERROR" };
      }
      // Normal writes from another tab leave the generation unchanged. Overlay
      // this tab's deltas without moving them to a new day or forcing a write.
      const display = loadUsageState(ownerUid, Date.now(), usageState.currentDay);
      if (display.ok && display.state.currentDay.date === usageState.currentDay.date && !usageFlushInFlight) {
        usageState = display.state;
      }
      return display;
    }
    return loadUsageState(ownerUid);
  }

  async function clearUsageStatisticsForOwner(ownerUid, generation = readUsageGeneration(ownerUid)) {
    const result = await withUsageStateLock(ownerUid, async () => {
      if (!isCurrentOwner(ownerUid)) return { ok: false, failureKind: "UID_UNAVAILABLE" };
      try {
        return replaceUsageRaw(ownerUid, null, GM_getValue(usageStorageKey(ownerUid), null), generation);
      } catch (_) {
        return { ok: false, failureKind: "STORAGE_ERROR" };
      }
    });
    if (!result.ok) return result;
    if (usageRuntimeOwnerUid === ownerUid) reloadUsageStateAfterRestore(ownerUid);
    if (usageSessionOwnerUid === ownerUid) {
      usageSessionActiveSeconds = 0;
      usageSessionPostIds = new Set();
    }
    syncUsageCorner();
    return { ok: true };
  }

  function appendUsageClearAction(body, ownerUid, onBack, generation) {
    if (generation === null) {
      body.append(createElement("p", "无法核对使用统计版本，暂不能清空。请稍后重新打开。", "wfr-error"));
      return;
    }
    const actions = createElement("div", null, "wfr-actions");
    const clearButton = createElement(
      "button",
      "清空使用统计",
      "wfr-button wfr-danger"
    );
    clearButton.type = "button";
    const confirmSlot = createElement("div", null, "wfr-batch-panel");
    clearButton.addEventListener("click", () => {
      clearNode(confirmSlot);
      const confirmation = createElement("div", null, "wfr-removal-confirm");
      confirmation.append(
        createElement("h3", "清空当前账号在本浏览器中的使用统计？"),
        createElement("p", "此操作不会影响微博数据。", "wfr-muted")
      );
      const confirmActions = createElement("div", null, "wfr-actions");
      const cancel = createElement("button", "取消", "wfr-button");
      const confirmClear = createElement(
        "button",
        "确认清空",
        "wfr-button wfr-danger"
      );
      cancel.type = "button";
      confirmClear.type = "button";
      cancel.addEventListener("click", () => {
        clearNode(confirmSlot);
        if (typeof clearButton.focus === "function") clearButton.focus();
      });
      confirmClear.addEventListener("click", async () => {
        if (!panelRoot?.contains(confirmClear) || confirmClear.disabled) return;
        clearButton.disabled = true;
        cancel.disabled = true;
        confirmClear.disabled = true;
        const currentOwner = determineCurrentUid();
        if (!currentOwner.ok || currentOwner.uid !== ownerUid) {
          showFailure("微博计步器", {
            failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
          });
          return;
        }
        const cleared = await clearUsageStatisticsForOwner(ownerUid, generation);
        if (!panelRoot?.contains(body)) return;
        if (!isCurrentOwner(ownerUid)) return showToolkitHome();
        if (!cleared.ok) {
          return showFailure("微博计步器", { ...cleared, usageOperation: "clear" }, () => showUsageStatistics(null, onBack));
        }
        showUsageStatistics("使用统计已清空。追踪偏好保持不变。", onBack);
      });
      confirmActions.append(cancel, confirmClear);
      confirmation.append(confirmActions);
      confirmSlot.append(confirmation);
      if (typeof cancel.focus === "function") cancel.focus();
    });
    actions.append(clearButton);
    body.append(actions, confirmSlot);
  }

  function showUsageStatistics(statusText = null, onBack = true) {
    const owner = determineCurrentUid();
    if (!owner.ok) {
      showFailure("微博计步器", owner);
      return;
    }
    // Only a clear or restore changes this generation. Ordinary heartbeat
    // writes must not invalidate a confirmation while the panel is open.
    const generation = readUsageGeneration(owner.uid);
    const loaded = usageStateForDisplay(owner.uid, generation);
    if (!loaded.ok) {
      const body = showPanel("微博计步器", onBack);
      body.append(
        createElement(
          "p",
          "本地使用统计无法读取。请先检查或清空该账号的使用统计。",
          "wfr-error"
        )
      );
      appendUsageClearAction(body, owner.uid, onBack, generation);
      return;
    }
    const body = showPanel("微博计步器", onBack);
    if (usageCornerButton) syncUsageCorner();
    if (statusText) body.append(createElement("p", statusText, "wfr-success"));
    body.append(createElement("h3", "今日"));
    addLine(
      body,
      "活跃时间",
      `约 ${formatUsageMinutes(loaded.state.currentDay.activeSeconds)} 分钟`
    );
    addLine(
      body,
      "浏览微博",
      `${usageTodayPostCount(loaded.state)} 条不同微博`
    );
    body.append(createElement("h3", "本标签页"));
    addLine(
      body,
      "活跃时间",
      `约 ${formatUsageMinutes(
        usageSessionOwnerUid === owner.uid ? usageSessionActiveSeconds : 0
      )} 分钟`
    );
    addLine(
      body,
      "浏览微博",
      `${
        usageSessionOwnerUid === owner.uid ? usageSessionPostIds.size : 0
      } 条不同微博`
    );
    const summary = deriveUsageHistorySummary(loaded.state);
    body.append(createElement("h3", "阶段汇总（含今日）"));
    addLine(
      body,
      "近 7 天活跃",
      `约 ${formatUsageMinutes(summary.last7Days.activeSeconds)} 分钟`
    );
    addLine(
      body,
      "近 7 天浏览",
      `${summary.last7Days.uniquePosts} 条（按日累计）`
    );
    addLine(
      body,
      "近 30 天活跃",
      `约 ${formatUsageMinutes(summary.last30Days.activeSeconds)} 分钟`
    );
    addLine(
      body,
      "近 30 天浏览",
      `${summary.last30Days.uniquePosts} 条（按日累计）`
    );
    if (summary.historyDays.length > 0) {
      const details = createElement("details", null, "wfr-usage-history");
      details.append(
        createElement(
          "summary",
          `历史每日明细（共 ${summary.historyDays.length} 天，最多保留 ${USAGE_RETENTION_DAYS} 天）`
        )
      );
      for (const day of summary.historyDays) {
        addLine(
          details,
          day.date,
          `约 ${formatUsageMinutes(day.activeSeconds)} 分钟 · ${
            day.uniquePosts
          } 条不同微博`
        );
      }
      body.append(details);
    }
    body.append(
      createElement(
        "p",
        "仅保存在当前浏览器，不记录微博正文或具体浏览历史。",
        "wfr-muted"
      )
    );
    appendUsageClearAction(body, owner.uid, onBack, generation);
  }

  // A restore can fail after one or both durable writes were already attempted,
  // so it must never reuse the generic "failed before saving" note. Every reason
  // below states what is actually known about local state, and nothing is
  // appended that would contradict the reason line above it.
  const RESTORE_PRE_WRITE_REASONS = Object.freeze([
    "MALFORMED_JSON",
    "INVALID_TOP_LEVEL",
    "WRONG_BACKUP_FORMAT",
    "MISSING_FOLLOWER_STATE",
    "INVALID_FOLLOWER_STATE",
    "MISSING_FRIEND_NOTES",
    "INVALID_FRIEND_NOTES",
    "MISSING_FOLLOWER_REMOVAL_LOG",
    "INVALID_FOLLOWER_REMOVAL_LOG",
    "MISSING_FOLLOWER_HYGIENE_PRESETS",
    "INVALID_FOLLOWER_HYGIENE_PRESETS",
    "MISSING_USAGE_STATE",
    "INVALID_USAGE_STATE",
    "MISSING_PROFILE_VISITS",
    "INVALID_PROFILE_VISITS",
    "V4_PREVIEW_TOKENS_MISSING",
    "FRIEND_NOTES_CHANGED_SINCE_PREVIEW",
    "UNSUPPORTED_BACKUP_VERSION",
    "INVALID_OWNER_UID",
    "OWNER_UID_MISMATCH",
    "INVALID_EXPORTED_AT",
    "INVALID_STATE",
    "DUPLICATE_EVENT_ID",
    "FILE_READ_ERROR",
  ]);

  const RESTORE_STATE_MESSAGES = Object.freeze({
    FOLLOWER_RESTORE_FAILED_ROLLED_BACK:
      "粉丝快照确认未被修改，关系雷达数据已还原为恢复前的内容。",
    RESTORE_CONCURRENT_STATE_CHANGED:
      "其他标签页写入的较新数据已被保留，未被本次恢复覆盖。",
    RESTORE_STATE_UNCERTAIN:
      "本地数据可能已被部分修改，且最终状态无法确认。请先导出当前数据并检查，再决定是否重试。",
    FRIEND_NOTES_RESTORE_FAILED_ROLLED_BACK:
      "友人档案确认未被修改，关系雷达数据、粉丝快照和粉丝变化记录已还原为恢复前的内容。",
    FRIEND_NOTES_RESTORE_FAILED_PARTIAL:
      "友人档案确认未被修改。其他标签页在恢复过程中写入的较新数据已被保留，因此已恢复的部分没有全部回退：当前本地数据处于部分恢复状态。请先导出并检查当前数据，再决定是否重试。",
    V4_DOMAIN_RESTORE_FAILED_ROLLED_BACK:
      "附加配置或统计数据写入未完成，本次恢复已取消，此前写入的全部数据均已回退到恢复前的内容。",
    V4_DOMAIN_RESTORE_FAILED_PARTIAL:
      "附加配置或统计数据未能完整恢复，且部分先前已恢复的数据在恢复过程中已被其他操作更新而未能全部回退：当前本地数据处于部分恢复状态。请先导出并检查当前数据，再决定是否重试。",
  });

  const RESTORE_UNSETTLED_REASONS = Object.freeze([
    "RESTORE_STATE_UNCERTAIN",
    "FRIEND_NOTES_RESTORE_FAILED_PARTIAL",
    "V4_DOMAIN_RESTORE_FAILED_PARTIAL",
  ]);

  function restoreStateMessage(reason) {
    if (RESTORE_PRE_WRITE_REASONS.includes(reason)) {
      return {
        text: "本次失败发生在写入之前，本地关系雷达、粉丝数据、友人档案及附加统计配置均未被更改。",
        className: "wfr-muted",
      };
    }
    const known = RESTORE_STATE_MESSAGES[reason];
    if (known) {
      return {
        text: known,
        className: RESTORE_UNSETTLED_REASONS.includes(reason)
          ? "wfr-error"
          : "wfr-muted",
      };
    }
    return {
      text: RESTORE_STATE_MESSAGES.RESTORE_STATE_UNCERTAIN,
      className: "wfr-error",
    };
  }

  function failureText(result) {
    if (result.failureKind === "CONCURRENT_MODIFICATION" && result.previewDomain) {
      return `${result.previewDomain}在预览后已变化，本次恢复没有写入任何数据。请重新选择备份并核对。`;
    }
    if (result.usageOperation === "flush") {
      return "未能确认最新使用统计已保存，备份操作未继续。请检查本地存储后重试。";
    }
    if (result.usageOperation === "clear") {
      if (result.failureKind === "CONCURRENT_MODIFICATION") {
        return "使用统计已变化，本次未清空。请返回核对后再操作。";
      }
      return result.outcomeUnknown
        ? "无法确认使用统计是否已清空。请返回核对当前数据。"
        : "未能清空使用统计。请检查本地存储后重试。";
    }
    if (result.failureKind === "BACKUP_RESTORE_ERROR") {
      const restoreMessages = {
        MALFORMED_JSON: "备份文件不是有效的 JSON。",
        INVALID_TOP_LEVEL: "备份文件结构无效。",
        WRONG_BACKUP_FORMAT: "备份格式不匹配。",
        MISSING_FOLLOWER_STATE: "备份缺少粉丝快照部分，未恢复。",
        INVALID_FOLLOWER_STATE: "备份中的粉丝快照或粉丝变化记录无效，未恢复。",
        MISSING_FRIEND_NOTES: "备份缺少友人档案部分，未恢复。",
        INVALID_FRIEND_NOTES: "备份中的友人档案无效，未恢复。",
        MISSING_FOLLOWER_REMOVAL_LOG: "备份缺少粉丝移除记录部分，未恢复。",
        INVALID_FOLLOWER_REMOVAL_LOG: "备份中的粉丝移除记录无效，未恢复。",
        MISSING_FOLLOWER_HYGIENE_PRESETS: "备份缺少粉丝清理筛选方案部分，未恢复。",
        INVALID_FOLLOWER_HYGIENE_PRESETS: "备份中的粉丝清理筛选方案无效，未恢复。",
        MISSING_USAGE_STATE: "备份缺少微博使用统计部分，未恢复。",
        INVALID_USAGE_STATE: "备份中的微博使用统计无效，未恢复。",
        MISSING_PROFILE_VISITS: "备份缺少主页访问记录部分，未恢复。",
        INVALID_PROFILE_VISITS: "备份中的主页访问记录无效，未恢复。",
        V4_PREVIEW_TOKENS_MISSING: "恢复前的附加域预览摘要缺失，未恢复。",
        FRIEND_NOTES_CHANGED_SINCE_PREVIEW:
          "友人档案在预览之后已被修改，本次恢复没有写入任何数据。请重新选择备份文件并核对预览。",
        FRIEND_NOTES_RESTORE_FAILED_ROLLED_BACK:
          "友人档案未能恢复，本次恢复已取消，关系雷达与粉丝数据已回退到恢复前的状态。",
        FRIEND_NOTES_RESTORE_FAILED_PARTIAL:
          "恢复未能完整完成：友人档案未恢复，其他数据也未能全部回退。",
        V4_DOMAIN_RESTORE_FAILED_ROLLED_BACK:
          "附加配置或统计数据未能恢复，本次恢复已取消，此前写入的数据已回退到恢复前的状态。",
        V4_DOMAIN_RESTORE_FAILED_PARTIAL:
          "恢复未能完整完成：附加配置或统计数据未恢复，其他数据也未能全部回退。",
        FOLLOWER_RESTORE_FAILED_ROLLED_BACK:
          "粉丝快照未能恢复，本次恢复已取消，关系雷达数据已回退到恢复前的状态。",
        // Reached both when a rollback could not be confirmed and when a
        // follower mutation may already have landed, so the wording must not
        // assume a rollback was attempted.
        RESTORE_STATE_UNCERTAIN:
          "恢复未能完成，且最终状态无法确认。",
        RESTORE_CONCURRENT_STATE_CHANGED:
          "恢复未能完整完成；关系雷达数据在恢复过程中已被其他操作更新，因此没有回退这些较新的数据。请先导出并检查当前数据后再重试。",
        UNSUPPORTED_BACKUP_VERSION: "此备份版本不受支持。",
        INVALID_OWNER_UID: "备份账号 UID 无效。",
        OWNER_UID_MISMATCH: "备份不属于当前登录账号，未恢复。",
        INVALID_EXPORTED_AT: "备份导出时间无效。",
        INVALID_STATE: "备份中的关系雷达数据无效或不完整。",
        DUPLICATE_EVENT_ID: "备份中的关系事件或粉丝变化记录含有重复的事件 ID，未恢复。请检查备份文件。",
        FILE_READ_ERROR: "无法读取所选备份文件。",
      };
      return restoreMessages[result.reason] || FAILURE_LABELS.BACKUP_RESTORE_ERROR;
    }
    if (
      result.failureKind === "PAGINATION_FAILURE" &&
      result.reason === "HARD_REQUEST_CEILING_REACHED"
    ) {
      return "本次扫描达到本工具设定的单次请求上限，未保存扫描结果。";
    }
    if (
      result.failureKind === "NETWORK_ERROR" &&
      result.reason === "REQUEST_TIMEOUT"
    ) {
      return "请求超时：微博接口在限定时间内没有响应。";
    }
    return FAILURE_LABELS[result.failureKind] || FAILURE_LABELS.UNKNOWN_FAILURE;
  }

  // The internal reason is kept for bug reports, on its own line below the
  // sentence that explains the failure. Restore reasons and timeouts already
  // have wording of their own.
  function appendFailureCode(body, result) {
    if (
      typeof result.reason !== "string" ||
      result.failureKind === "BACKUP_RESTORE_ERROR" ||
      result.reason === "REQUEST_TIMEOUT"
    ) {
      return;
    }
    body.append(
      createElement("p", `错误代码 ${result.reason}`, "wfr-muted wfr-failure-code")
    );
  }

  function appendRadarScanFailureDetails(body, result, details = body, reasonInSummary = false) {
    if (!reasonInSummary) body.append(createElement("p", failureText(result), "wfr-error"));
    appendFailureCode(details, result);
    if (result.failureKind === "CONCURRENT_MODIFICATION") {
      if (details !== body && details.childNodes.length > 1) body.append(details);
      return;
    }
    if (
      result.failureKind === "PAGINATION_FAILURE" &&
      result.reason === "HARD_REQUEST_CEILING_REACHED"
    ) {
      addLine(details, "列表请求数", result.requestsMade);
      addLine(details, "已读取", result.visibleRecordsCollected);
      if (typeof result.reportedTotal === "number") {
        addLine(details, "接口报告总数", result.reportedTotal);
      }
    }
    if (typeof result.failedPage === "number") {
      addLine(details, "停止页", result.failedPage);
    }
    if (
      typeof result.requestsMade === "number" &&
      !(
        result.failureKind === "PAGINATION_FAILURE" &&
        result.reason === "HARD_REQUEST_CEILING_REACHED"
      )
    ) {
      addLine(details, "列表请求数", result.requestsMade);
    }
    let stateMessage;
    let stateMessageClass = "wfr-muted";
    if (result.failureKind === "UNKNOWN_FAILURE") {
      stateMessage =
        "更新结果无法完全确认。重试前请先在首页核对“关系雷达”的上次成功更新时间。";
      stateMessageClass = "wfr-error";
    } else if (result.failureKind === "PERSISTENCE_ERROR") {
      if (result.unchanged) {
        stateMessage = "写入失败，已核对本地数据与操作前一致。";
      } else if (result.rollbackSucceeded === true) {
        stateMessage =
          "保存失败，但上一次本地状态已恢复。";
      } else {
        stateMessage =
          "保存和恢复均未能确认成功。本地状态可能不确定或损坏，在检查或重新保存首次快照前请勿信任。";
        stateMessageClass = "wfr-error";
      }
    } else {
      stateMessage =
        "本次失败发生在保存之前，本地快照和事件记录未被更改。";
    }
    body.append(
      createElement(
        "p",
        stateMessage,
        stateMessageClass
      )
    );
    if (details !== body && details.childNodes.length > 1) body.append(details);
  }

  function showFailure(title, result, withBack = true) {
    const body = showPanel(title, withBack);
    if (result.usageOperation) {
      body.append(createElement("p", failureText(result), "wfr-error"));
      return;
    }
    if (
      [
        "BACKUP_EXPORT_ERROR",
        "EVENT_EXPORT_ERROR",
        "BACKUP_RESTORE_ERROR",
      ].includes(result.failureKind)
    ) {
      body.append(createElement("p", failureText(result), "wfr-error"));
      appendFailureCode(body, result);
      if (result.failureKind === "BACKUP_EXPORT_ERROR") {
        body.append(
          createElement(
            "p",
            "备份未能完成。关系雷达本地数据未被修改。",
            "wfr-muted"
          )
        );
        addLine(body, "失败阶段", result.backupStage);
        addLine(body, "错误类型", result.errorName);
        if (
          ["CREATE_WRITABLE", "WRITE_FILE", "CLOSE_FILE"].includes(
            result.backupStage
          )
        ) {
          body.append(
            createElement(
              "p",
              "目标位置可能存在未完成的备份文件。",
              "wfr-muted"
            )
          );
        }
        return;
      }
      if (result.failureKind === "EVENT_EXPORT_ERROR") {
        body.append(
          createElement(
            "p",
            "导出未能完成。关系雷达本地数据未被修改。",
            "wfr-muted"
          )
        );
        addLine(body, "失败阶段", result.exportStage);
        addLine(body, "错误类型", result.errorName);
        return;
      }
      const restoreState = restoreStateMessage(result.reason);
      body.append(
        createElement("p", restoreState.text, restoreState.className)
      );
      return;
    }
    if (result.unchanged) {
      body.append(createElement("p", "写入失败，已核对本地数据与操作前一致。", "wfr-error"));
      appendFailureCode(body, result);
      return;
    }
    appendRadarScanFailureDetails(body, result);
  }

  function countEventTypes(events) {
    const counts = {};
    for (const event of events) counts[event.type] = (counts[event.type] || 0) + 1;
    return counts;
  }

  function createScanDetails(moduleName) {
    const details = createElement("details", null, "wfr-scan-details");
    const summary = createElement("summary", "扫描详情");
    summary.setAttribute("aria-label", moduleName + "扫描详情");
    details.append(summary);
    return details;
  }

  function appendRadarSuccessDetails(body, result, returnToResult) {
    const message = result.baselineCreated
      ? "首次关注快照已保存，从下次更新开始记录变化。"
      : `更新完成，发现 ${result.newEvents.length} 个新事件。`;
    body.append(createElement("p", message, "wfr-success"));
    if (returnToResult) appendUpdateChangesButton(body, result, null, returnToResult);
    const details = createScanDetails("关系雷达");
    addLine(body, "API 可见关注", result.snapshot.visibleCount);
    addLine(details, "接口总数", result.snapshot.reportedTotal);
    addLine(
      details,
      "未解析关系差值",
      result.snapshot.unresolvedRelationCount
    );
    addLine(details, "列表请求数", result.requestsMade);

    const counts = countEventTypes(result.newEvents);
    for (const type of Object.values(EVENT)) {
      const count = counts[type] || 0;
      addLine(count ? body : details, EVENT_LABELS[type], count);
    }
    if (result.reportedTotalChanged) {
      body.append(
        createElement(
          "p",
          "提示：扫描期间接口报告的总数发生轻微波动，已按有效分页结果汇总。",
          "wfr-muted"
        )
      );
    }
    body.append(details);
  }

  function appendRadarCancelledDetails(body, result) {
    body.append(
      createElement("p", "读取已取消。", "wfr-muted"),
      createElement(
        "p",
        "已保留上一次成功快照，未生成关系变化事件。",
        "wfr-muted"
      )
    );
    if (typeof result.requestsMade === "number") {
      const details = createScanDetails("关系雷达");
      addLine(details, "列表请求数", result.requestsMade);
      body.append(details);
    }
  }

  function showUpdateSuccess(result) {
    const body = showPanel("关系雷达更新", true);
    appendRadarSuccessDetails(body, result, () => showUpdateSuccess(result));
  }

  // Only committed changes from this run belong in the replay. Current local
  // data can explain a search hit or supply a note, never add a row to it.
  function updateChanges(radar, followers) {
    const radarEvents = radar?.ok ? radar.newEvents : [];
    const followerEvents = followers?.ok ? followers.newEvents : [];
    const count = radarEvents.length + followerEvents.length;
    if (!count) return null;
    const uids = new Set(radarEvents.map((event) => event.subjectUid));
    for (const event of followerEvents) uids.add(event.uid);
    return {
      ownerUid: radar?.ok && followers?.ok && radar.ownerUid !== followers.ownerUid
        ? null : radar?.ok ? radar.ownerUid : followers.ownerUid,
      radarEvents, followerEvents, count, people: uids.size,
    };
  }

  function appendUpdateChangesButton(container, radar, followers, returnToResult) {
    const changes = updateChanges(radar, followers);
    if (changes) {
      container.append(
        createChangesButton(changes, returnToResult),
        createElement("span", `涉及 ${changes.people} 人`, "wfr-change-count")
      );
    }
  }

  function createChangesButton(changes, onBack) {
    const button = createFriendNoteButton(`查看本次变化（${changes.count} 条）`, "wfr-button wfr-primary");
    button.addEventListener("click", () => showUpdateChanges(changes, onBack));
    return button;
  }

  function showUpdateChanges(changes, onBack) {
    showPeopleDirectory(changes.ownerUid, onBack, {}, changes);
  }

  // A batch is a frozen set of observations. The global directory also
  // includes people who only occur in a snapshot or a hand-written note.
  function peopleByUid(rows, collectNames = true) {
    const people = new Map();
    for (const row of rows) {
      let person = people.get(row.uid);
      if (!person) {
        person = { uid: row.uid, name: "", rows: [] };
        if (collectNames) person.aliases = new Set();
        people.set(row.uid, person);
      }
      person.rows.push(row);
      if (!collectNames) continue;
      const event = row.event;
      // A disappearance carries the previous name, possibly older than
      // a rename just seen on the other list.
      const name = event.type === EVENT.SCREEN_NAME_CHANGED
        ? event.current.screenName.trim() || event.displayName.trim() : event.displayName?.trim();
      if (name) {
        person.aliases.add(name);
        if (!person.name && !isDisappearance(event)) person.name = name;
      }
      if (event.type === EVENT.SCREEN_NAME_CHANGED) {
        person.aliases.add(event.previous.screenName);
        person.aliases.add(event.current.screenName);
      }
    }
    if (!collectNames) return people;
    for (const person of people.values()) {
      if (!person.name) person.name = person.aliases.values().next().value || "";
    }
    return people;
  }

  function showPeopleDirectory(ownerUid, onBack, view = {}, changes = null) {
    if (!isCurrentOwner(ownerUid)) {
      if (!changes) return showToolkitHome();
      const body = showPanel("本次更新变化", true);
      body.append(createElement("p", "请在执行这次更新的微博账号中查看明细。", "wfr-muted"));
      return;
    }
    if (deferRelationshipView(ownerUid, () => showPeopleDirectory(ownerUid, onBack, view, changes))) return;
    const body = showPanel(changes ? "本次更新变化" : "全局搜索", ownerBackAction(ownerUid, onBack));
    body.classList.add("wfr-batch-view");
    const radar = loadState(ownerUid);
    const followers = loadFollowerState(ownerUid);
    const notes = loadFriendNotesState(ownerUid);
    const notesByUid = notes.ok ? notes.state.notes : null;
    const facts = buildProfileLocalFactsIndex(radar.ok ? radar.state : null, followers.ok ? followers.state : null);
    const radarEvents = changes ? changes.radarEvents : radar.ok ? radar.state.events : [];
    const followerEvents = changes ? changes.followerEvents : followers.ok ? followers.state.events : [];
    const people = peopleByUid(relationshipRows(radarEvents, followerEvents), Boolean(changes));
    const following = radar.ok && radar.state.latestSnapshot;
    const fans = followers.ok && followers.state.latestSnapshot;
    if (!changes) {
      const include = (uid) => {
        if (!people.has(uid)) people.set(uid, { uid, rows: [] });
        return people.get(uid);
      };
      for (const uid of Object.keys(notesByUid || {})) include(uid);
      for (const record of following?.records || []) include(record.uid).following = record;
      for (const record of fans?.records || []) include(record.uid).fan = true;
      for (const person of people.values()) {
        person.name = facts.currentName(person.uid) || "";
        const sources = [];
        if (person.following) sources.push(person.following.followsMe ? "互关" : "关注");
        if (person.fan) sources.push("粉丝");
        if (notesByUid?.[person.uid]) sources.push("有档案");
        person.sources = sources.join(" · ") || "历史事件";
      }
    }
    const nameCounts = new Map();
    if (changes) {
      for (const record of following?.records || []) {
        const member = people.get(record.uid);
        if (member) member.following = record;
      }
      for (const person of people.values()) nameCounts.set(person.name, (nameCounts.get(person.name) || 0) + 1);
    }
    const search = createElement("input", null, "wfr-search");
    search.type = "search";
    search.placeholder = "搜索昵称、旧昵称、UID、备注或标签";
    search.setAttribute("aria-label", changes ? "搜索本次变化" : "搜索全部本地账号");
    search.value = view.query || "";
    const tools = createElement("div", null, "wfr-search-row");
    const label = createElement("label", null, "wfr-hygiene-check");
    const onlyNotes = createElement("input");
    onlyNotes.type = "checkbox";
    onlyNotes.checked = notes.ok && Boolean(view.onlyNotes);
    onlyNotes.disabled = !notes.ok;
    label.append(onlyNotes, createElement("span", "只看有档案"));
    tools.append(search, label);
    const scope = createElement("select", null, "wfr-select");
    if (!changes) {
      scope.setAttribute("aria-label", "按记录来源筛选");
      for (const [key, text] of [["all", "全部来源"], ["following", "关注快照"], ["fan", "粉丝快照"], ["events", "历史事件"]]) {
        const option = createElement("option", text);
        option.value = key;
        scope.append(option);
      }
      scope.value = view.scope || "all";
      scope.addEventListener("change", changeFilter);
      tools.insertBefore(scope, label);
    }
    const summary = createElement("p", null, "wfr-list-summary");
    summary.setAttribute("role", "status");
    const split = createElement("div", null, "wfr-change-split");
    const roster = createElement("div", null, "wfr-change-roster");
    const list = createElement("ul", null, "wfr-update-changes");
    const more = createFriendNoteButton("");
    const detail = createElement("section", null, "wfr-change-detail");
    detail.setAttribute("aria-label", "账号详情");
    detail.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" || event.isComposing || event.defaultPrevented ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      activeButton?.focus();
    });
    roster.append(list, more);
    split.append(roster, detail);
    const summaryRow = createElement("div", null, "wfr-directory-summary");
    const keyHint = createElement("span", null, "wfr-key-hint");
    summaryRow.append(summary, keyHint);
    body.append(tools, summaryRow);
    if (!notes.ok) body.append(createElement("p", "友人档案无法读取，暂不能按备注或标签筛选。", "wfr-muted"));
    if (!radar.ok || !followers.ok) appendHistoryWarning(body);
    const empty = createElement("div", people.size ? "没有匹配的账号。" :
      "还没有可显示的本地账号。可返回首页更新快照或添加友人档案。", "wfr-empty wfr-muted");
    if (people.size) {
      const reset = createFriendNoteButton("重置筛选");
      reset.addEventListener("click", ownerBackAction(ownerUid, () => {
        search.value = "";
        onlyNotes.checked = false;
        scope.value = "all";
        changeFilter();
        search.focus();
      }));
      empty.append(reset);
    }
    body.append(split, empty);

    let matches = [];
    let selected = view.uid;
    let activeButton = null;
    let shown = 0;
    let historyShown;
    function directoryView(focus) {
      return { query: search.value, scope: scope.value, onlyNotes: onlyNotes.checked, uid: selected, shown,
        index: matches.findIndex(({ person }) => person.uid === selected),
        scroll: roster.scrollTop, detailScroll: detail.scrollTop, focus, historyLimit: historyShown?.() };
    }
    watchRelationshipPanel(body, ownerUid, () =>
      showPeopleDirectory(ownerUid, onBack, directoryView(".wfr-person-pick"), changes));

    function showPerson(person, button) {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      activeButton?.setAttribute("aria-pressed", "false");
      activeButton = button;
      activeButton.setAttribute("aria-pressed", "true");
      selected = person.uid;
      clearNode(detail);
      detail.scrollTop = 0;
      const head = createElement("div", null, "wfr-person-head");
      head.append(createElement("h3", person.name || "未记录昵称"), createElement("small", `UID ${selected}`, "wfr-uid"));
      const actions = createElement("div", null, "wfr-actions");
      detail.append(head, actions);
      if (!changes) {
        const about = createElement("div", null, "wfr-person-sources");
        if (person.following) {
          const relation = person.following.followsMe ? "互相关注" : "单向关注";
          about.append(createElement("p", `关注快照 · ${relation} · ${formatMinute(following.capturedAt)}`));
          if (person.following.remark) about.append(createElement("p", `微博备注 · ${person.following.remark}`));
        }
        if (person.fan) about.append(createElement("p", `粉丝快照 · 可见粉丝 · ${formatMinute(fans.capturedAt)}`));
        const aliases = facts.get(person.uid).historicalNames;
        if (aliases.length) about.append(longNicknameList(aliases) ? nicknameDisclosure("其他记录昵称", aliases)
          : createElement("p", `其他记录昵称 · ${aliases.join("、")}`));
        if (about.children.length) detail.append(about);
      }
      const note = notesByUid?.[selected];
      if (note) appendFriendNoteInlineSummary(detail, note);
      const returnHere = (focus) => {
        const saved = directoryView(focus);
        return ownerBackAction(ownerUid, () => showPeopleDirectory(ownerUid, onBack, saved, changes));
      };
      if (notes.ok) {
        const edit = createFriendNoteButton(note ? "友人档案" : "写档案", "wfr-button wfr-note-action");
        edit.addEventListener("click", () =>
          showFriendNoteDetail(ownerUid, person.uid, null, returnHere(".wfr-note-action"))
        );
        actions.append(edit);
      }
      const timeline = createFriendNoteButton("完整时间线", "wfr-button wfr-timeline-action");
      timeline.addEventListener("click", () =>
        showTimeline(ownerUid, person.uid, returnHere(".wfr-timeline-action"))
      );
      actions.append(timeline);
      historyShown = null;
      if (person.rows.length) {
        detail.append(createElement("h4", `${changes ? "本次变化" : "关系记录"} · ${person.rows.length} 条`));
        historyShown = appendHistoryRows(detail, person.rows, ownerUid, person.name,
          person.uid === view.uid ? view.historyLimit : undefined);
      } else {
        detail.append(createElement("p", "暂无可显示的关系事件。", "wfr-muted"));
      }
    }

    function appendMore(limit = FRIEND_NOTES_PAGE_SIZE) {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      for (const { person, hint } of matches.slice(shown, shown + limit)) {
        const item = createElement("li", null, "wfr-change-person");
        const button = createFriendNoteButton("", "wfr-person-pick");
        button.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-keyshortcuts", "ArrowDown ArrowUp ArrowRight");
        const latest = person.rows[0]?.event;
        const description = hint || person.sources || (latest.type === EVENT.SCREEN_NAME_CHANGED
          ? describeEvent(latest) : EVENT_LABELS[latest.type] || FOLLOWER_EVENT_LABELS[latest.type]);
        const showUid = person.name && (!changes || nameCounts.get(person.name) > 1);
        button.append(createElement("strong", person.name || `UID ${person.uid}`),
          createElement("span", showUid ? `UID ${person.uid}` : changes ? `${person.rows.length} 条` : ""),
          createElement("small", changes && showUid ? `${person.rows.length} 条 · ${description}` : description));
        button.title = person.name || `UID ${person.uid}`;
        button.setAttribute("aria-label",
          `${person.name} UID ${person.uid}，${person.rows.length} 条，${description}`);
        const link = createFriendNoteProfileLink(person.uid);
        link.className = "wfr-change-account";
        link.textContent = "↗";
        link.title = `打开 ${person.name || ""} UID ${person.uid} 的主页（新标签页）`;
        link.setAttribute("aria-label", link.title);
        button.addEventListener("click", () => showPerson(person, button));
        const index = shown;
        button.addEventListener("keydown", (event) => {
          if (event.isComposing || event.defaultPrevented || event.altKey ||
              event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (!["ArrowUp", "ArrowDown", "ArrowRight"].includes(event.key)) return;
          event.preventDefault();
          if (!isCurrentOwner(ownerUid)) return showToolkitHome();
          if (event.key === "ArrowRight") {
            if (activeButton !== button) showPerson(person, button);
            detail.querySelector("button").focus();
            return;
          }
          const next = index + (event.key === "ArrowDown" ? 1 : -1);
          if (next === shown && shown < matches.length) appendMore();
          const target = list.children[next]?.querySelector("button");
          if (target) {
            target.focus();
            showPerson(matches[next].person, target);
          }
        });
        item.append(button, link);
        list.append(item);
        if (person.uid === selected) showPerson(person, button);
        shown += 1;
      }
      more.hidden = shown >= matches.length;
      more.textContent = `加载更多（还有 ${matches.length - shown} 个账号）`;
    }

    function filter(limit = FRIEND_NOTES_PAGE_SIZE) {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      const needle = search.value.trim().toLowerCase();
      matches = [];
      let total = 0;
      for (const person of people.values()) {
        const note = notesByUid?.[person.uid];
        if (onlyNotes.checked && !note) continue;
        if (!changes && ((scope.value === "following" && !person.following) || (scope.value === "fan" && !person.fan) ||
            (scope.value === "events" && !person.rows.length))) continue;
        let hint = "";
        if (needle && !person.name.toLowerCase().includes(needle) && !person.uid.includes(needle)) {
          const alias = (changes && [...person.aliases].find((name) => name.toLowerCase().includes(needle))) ||
            facts.matchingName(person.uid, needle);
          if (alias) hint = `本地昵称匹配 · ${alias}`;
          else if (person.following?.remark?.toLowerCase().includes(needle)) hint = `微博备注 · ${person.following.remark}`;
          else if (friendNoteMatchesSearchText(note, needle)) hint = "备注或标签匹配";
          else continue;
        }
        if (needle === person.uid) matches.unshift({ person, hint });
        else matches.push({ person, hint });
        total += person.rows.length;
      }
      const sources = [];
      if (radarEvents.length) sources.push(`关系雷达（${radarEvents.length} 条）`);
      if (followerEvents.length) sources.push(`粉丝变化（${followerEvents.length} 条）`);
      summary.textContent = changes ? `${matches.length} 人 · ${total} 条记录` +
        (matches.length !== changes.people ? `　共 ${changes.people} 人 · ${changes.count} 条记录` : `　${sources.join(" · ")}`)
        : `本地共 ${people.size} 人 · 匹配 ${matches.length} 人`;
      clearNode(list);
      clearNode(detail);
      roster.scrollTop = 0;
      empty.hidden = matches.length !== 0;
      split.hidden = !empty.hidden;
      keyHint.hidden = split.hidden;
      keyHint.textContent = matches.length > 1 ? "↑ ↓ 切换账号　→ 进入详情" : "→ 进入详情";
      shown = 0;
      activeButton = null;
      const index = selected ? matches.findIndex(({ person }) => person.uid === selected) : -1;
      if (index < 0) selected = matches[0]?.person.uid;
      else if (index >= limit) {
        // A large refresh can move the selected account thousands of rows
        // down. Keep it in the restored viewport, without duplicates.
        const slot = Math.max(needle === matches[0].person.uid ? 1 : 0, view.index || 0);
        const [displaced] = matches.splice(index, 1);
        matches.splice(Math.min(slot, limit - 1), 0, displaced);
      }
      appendMore(limit);
    }
    function changeFilter() {
      selected = null;
      filter();
    }
    onCommittedInput(search, changeFilter);
    onlyNotes.addEventListener("change", changeFilter);
    bindLoadMore(more, list, () => appendMore(), "button");
    filter(Math.max(FRIEND_NOTES_PAGE_SIZE, view.shown || 0));
    if (!changes && !view.focus) search.focus();
    if (view.focus) {
      if (selected === view.uid) {
        roster.scrollTop = view.scroll;
        detail.scrollTop = view.detailScroll;
      }
      const action = selected !== view.uid ? null :
        view.focus === ".wfr-person-pick" ? activeButton : detail.querySelector(view.focus);
      (action || search).focus();
    }
  }

  const PROGRESS_FIELDS = Object.freeze([
    ["page", "当前页"],
    ["requestsMade", "列表请求数"],
    ["visibleRecordsCollected", "已读取"],
    ["reportedTotal", "接口报告总数"],
  ]);

  function populateProgressRows(rows, fields) {
    rows.textContent = "";
    const values = new Map();
    for (const [key, label] of fields) {
      const row = createElement("p", null, "wfr-row wfr-kv");
      const value = createElement("span", "—", "wfr-value");
      row.append(createElement("strong", label), value);
      values.set(key, value);
      rows.append(row);
    }
    return values;
  }

  function appendProgressRows(body, fields) {
    const rows = createElement("div", null, "wfr-kv-group");
    body.append(rows);
    let activeFields = fields;
    let values = populateProgressRows(rows, fields);
    return {
      setFields(nextFields) {
        activeFields = nextFields;
        values = populateProgressRows(rows, nextFields);
      },
      report(progress) {
        for (const [key] of activeFields) {
          const reported = progress[key];
          values.get(key).textContent =
            typeof reported === "number" ? String(reported) : "—";
        }
      },
    };
  }

  function createManualScan(startOwner, scope) {
    const controller = new AbortController();
    const started = usageMonotonicNow();
    return {
      ownerUid: startOwner.ok ? startOwner.uid : null,
      scope, stage: scope === "all" ? 1 : null,
      started, lastProgress: started, latest: null,
      root: null, render: null,
      signal: controller.signal,
      isCancelled: () => controller.signal.aborted,
      cancel: () => controller.abort(),
    };
  }

  function isFollowerStage(run) {
    return run.scope === "followers" || run.stage === 2;
  }

  // Back takes effect when requested, even if opening Home is still waiting
  // for a restore in another tab and the progress panel is still mounted.
  function manualProgressIsCurrent(run) {
    return panelRoot === run.root && !relationshipSync?.navigation;
  }

  function updateManualLauncher(run) {
    if (!run.ownerUid) return;
    const scope = isFollowerStage(run) ? "粉丝" : "关注";
    const step = run.stage ? `${run.stage}/2 ` : "";
    const page = run.latest ? ` · 第 ${run.latest.page} 页` : "";
    const state = run.isCancelled() ? "正在取消" : "查看进度";
    setLauncherStatus(`${step}${scope}${page} · ${state}`, null, run.ownerUid);
  }

  function reportManualProgress(run, progress) {
    run.latest = progress;
    run.lastProgress = usageMonotonicNow();
    if (isCurrentOwner(run.ownerUid)) run.render?.(progress);
    updateManualLauncher(run);
    reportHomeProgress(run.ownerUid, progress);
  }

  // The clock belongs to the visible panel. Reopening it reuses the same
  // controller and start time, without issuing a new scan request.
  function attachManualProgress(run) {
    const title = run.stage ? "一键全部更新" : isFollowerStage(run) ? "粉丝快照更新" : "关系雷达更新";
    const body = showPanel(title, true);
    if (!panelRoot?.contains(body)) return;
    run.root = panelRoot;
    body.classList.add("wfr-scan");
    const header = createElement("div", null, "wfr-scan-head");
    const status = createElement("h3");
    status.setAttribute("role", "status");
    const clock = createElement("span", null, "wfr-scan-clock");
    header.append(status, clock);
    const first = createElement("p", "", "wfr-success");
    const activity = createElement("p", "", "wfr-muted wfr-scan-activity");
    const motion = createElement("div", null, "wfr-progress");
    motion.setAttribute("aria-hidden", "true");
    body.append(header, motion, first);
    const tracker = appendProgressRows(body, isFollowerStage(run) ? FOLLOWER_PROGRESS_FIELDS : PROGRESS_FIELDS);
    const actions = createElement("div", null, "wfr-actions");
    const background = createFriendNoteButton("后台运行", "wfr-button wfr-primary");
    const cancel = createFriendNoteButton("取消");
    actions.append(background, cancel);
    body.append(activity, actions, createElement("p",
      "请保留这个微博标签页。收起后，可从右下角查看进度或取消更新。", "wfr-list-summary"));
    let currentStage;
    let timer;
    const refreshTime = () => {
      const now = usageMonotonicNow();
      const seconds = Math.floor((now - run.started) / 1000);
      const pad = (part) => String(part).padStart(2, "0");
      clock.textContent = `已用 ${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
      const waiting = Math.floor((now - run.lastProgress) / 1000);
      activity.textContent = run.isCancelled() ? "正在停止读取，已保存的快照不受影响。" :
        waiting >= 5 ? `距上次进度更新已过 ${waiting} 秒，任务仍在进行。` : homeProgressText(run.latest);
    };
    const tick = () => {
      if (panelRoot !== run.root || !run.render) return;
      if (!isCurrentOwner(run.ownerUid)) return closePanel();
      refreshTime();
      timer = setTimeout(tick, 1000);
    };
    run.render = (progress) => {
      const fans = isFollowerStage(run);
      if (currentStage !== run.stage) {
        if (currentStage !== undefined) tracker.setFields(fans ? FOLLOWER_PROGRESS_FIELDS : PROGRESS_FIELDS);
        currentStage = run.stage;
        const step = run.stage ? `第 ${run.stage} / 2 步 · ` : "";
        status.textContent = step + (fans ? "正在读取可见粉丝" : "正在读取可见关注");
        first.hidden = run.stage !== 2;
        if (!first.hidden) {
          first.textContent = run.radarResult.baselineCreated ? "第 1 步已完成，首次关注快照已保存。" :
            `第 1 步已完成，关注快照已保存，发现 ${run.radarResult.newEvents.length} 条变化。`;
        }
      }
      if (progress) tracker.report(progress);
      cancel.disabled = run.isCancelled();
      cancel.textContent = cancel.disabled ? "正在取消…" : "取消";
      refreshTime();
    };
    background.addEventListener("click", () => {
      if (panelRoot?.contains(body)) closePanel();
    });
    cancel.addEventListener("click", () => {
      if (!panelRoot?.contains(body)) return;
      if (!isCurrentOwner(run.ownerUid)) return closePanel();
      run.cancel();
      run.render(run.latest);
      updateManualLauncher(run);
    });
    panelDismissHandler = () => {
      clearTimeout(timer);
      run.render = null;
      if (launcherStatusOwnerUid === run.ownerUid && !isCurrentOwner(run.ownerUid)) {
        setLauncherStatus(LAUNCHER_LABEL);
        refreshUnreadBadge();
      }
    };
    run.render(run.latest);
    timer = setTimeout(tick, 1000);
    updateManualLauncher(run);
  }

  function showRadarUpdateResult(result) {
    if (result.ok) {
      showUpdateSuccess(result);
      return;
    }
    if (result.failureKind === "RADAR_SCAN_CANCELLED") {
      const body = showPanel("关系雷达已取消", true);
      appendRadarCancelledDetails(body, result);
      return;
    }
    const body = showPanel("关系雷达更新失败", true);
    appendRadarScanFailureDetails(body, result, createScanDetails("关系雷达"));
  }

  // The stored outcome of a manual scan belongs to the account it ran for. It
  // is handed out once, and only to that account. The caller's idea of the
  // account may be as old as the Home it was drawn on, so the logged-in
  // account is read again here; on any mismatch nothing is shown or consumed.
  function unseenResultBelongsToCurrentAccount(unseen, ownerUid) {
    if (unseen === null || unseen.ownerUid !== ownerUid) return false;
    const current = determineCurrentUid();
    return current.ok && current.uid === unseen.ownerUid;
  }

  function takeUnseenRadarResult(ownerUid) {
    const unseen = unseenManualRadarResult;
    if (!unseenResultBelongsToCurrentAccount(unseen, ownerUid)) return null;
    unseenManualRadarResult = null;
    return unseen.result;
  }

  function takeUnseenFollowerResult(ownerUid) {
    const unseen = unseenManualFollowerResult;
    if (!unseenResultBelongsToCurrentAccount(unseen, ownerUid)) return null;
    unseenManualFollowerResult = null;
    return unseen.result;
  }

  function takeUnseenAllResult(ownerUid) {
    const unseen = unseenManualAllResult;
    if (!unseenResultBelongsToCurrentAccount(unseen, ownerUid)) return null;
    unseenManualAllResult = null;
    return unseen.result;
  }

  // Replay needs the counts and this run's changes, not every account in the snapshot.
  function manualScanSummary(result) {
    if (!result?.ok) return result;
    const { records, ...snapshot } = result.snapshot;
    return { ...result, snapshot };
  }

  function manualUpdateHeadline(scope, result) {
    const radar = scope === "all" ? result.radarResult : scope === "radar" ? result : null;
    const fans = scope === "all" ? result.followerResult : scope === "followers" ? result : null;
    const changes = updateChanges(radar, fans);
    const label = scope === "all" ? "全部更新" : scope === "radar" ? "关系雷达" : "粉丝快照";
    const cancelled = radar?.failureKind === "RADAR_SCAN_CANCELLED" ||
      fans?.failureKind === "FOLLOWER_SCAN_CANCELLED" || (radar?.ok && result.followerSkippedReason === "CANCELLED");
    const partial = radar?.ok && !result.ok;
    const title = partial ? "关注已保存，粉丝快照" + (cancelled ? "已取消" : "更新失败")
      : label + (cancelled ? "已取消" : !result.ok ? "失败" : "完成");
    const details = [];
    if (changes) {
      details.push(`${changes.people} 人 · ${changes.count} 条记录`);
      const counts = countEventTypes(changes.radarEvents);
      for (const [type, label] of [
        [EVENT.SCREEN_NAME_CHANGED, "改名"],
        [EVENT.FOLLOW_ME_GAINED, "开始关注你"],
        [EVENT.FOLLOW_ME_LOST, "停止关注你"],
        [EVENT.VISIBLE_FOLLOWING_ADDED, "新增可见关注"],
        [EVENT.VISIBLE_FOLLOWING_DISAPPEARED, "可见关注消失"],
      ]) {
        if (counts[type]) details.push(`${label} ${counts[type]} 人`);
      }
      if (changes.followerEvents.length) details.push(`粉丝变化 ${changes.followerEvents.length} 条`);
    }
    if (radar?.baselineCreated) details.push("首次关注快照已保存");
    if (fans?.baselineCreated) details.push("首次粉丝快照已保存");
    else if (fans?.eventsSuppressed) details.push("粉丝过滤状态变化或未知，未生成粉丝事件");
    if (!result.ok && !cancelled) {
      details.push(radar && !radar.ok ? failureText(radar) : followerFailureText(fans));
    } else if (!details.length) {
      details.push(cancelled ? "已停止本次读取。" : "本次未发现新的变化。");
    }
    return { title, description: details.join(" · "), changes, failed: !result.ok && !cancelled };
  }

  function rememberManualUpdate(ownerUid, scope, result, render) {
    const entry = {
      result,
      headline: manualUpdateHeadline(scope, result),
      completedAt: new Date().toISOString(),
      open() {
        const current = determineCurrentUid();
        if (ownerUid !== null && (!current.ok || current.uid !== ownerUid)) {
          showToolkitHome();
          return;
        }
        render(result);
      },
    };
    if (ownerUid !== null) lastManualUpdateByOwner.set(ownerUid, entry);
    return entry;
  }

  async function updateNow() {
    const startOwner = determineCurrentUid();
    if (manualRadarRun !== null) {
      // Only the account that started the scan may look into it.
      if (startOwner.ok && startOwner.uid === manualRadarRun.ownerUid) {
        attachManualProgress(manualRadarRun);
      } else {
        showFailure("关系雷达更新", { failureKind: "UPDATE_ALREADY_RUNNING" });
      }
      return;
    }
    if (anyRelationshipTaskBusy()) {
      showFailure("关系雷达更新", {
        failureKind: "UPDATE_ALREADY_RUNNING",
      });
      return;
    }
    const run = createManualScan(startOwner, "radar");
    manualRadarRun = run;
    unseenManualRadarResult = null;
    unseenManualAllResult = null;
    attachManualProgress(run);
    updateRunning = true;
    let result;
    try {
      result = await withRelationshipTaskLock(run.ownerUid, () => performUpdate(
        (progress) => reportManualProgress(run, progress),
        null,
        run.isCancelled,
        { cancelSignal: run.signal }
      ));
    } catch (error) {
      result = {
        ok: false,
        failureKind: "UNKNOWN_FAILURE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    } finally {
      updateRunning = false;
      manualRadarRun = null;
      if (launcherStatusOwnerUid === run.ownerUid) setLauncherStatus(LAUNCHER_LABEL);
    }
    result = manualScanSummary(result);
    const completed = rememberManualUpdate(run.ownerUid, "radar", result, showRadarUpdateResult);
    refreshUnreadBadge();
    // The user may have closed the progress panel and opened something else,
    // possibly with typed input in it. That panel is theirs: the outcome is
    // announced on the launcher and kept for Home to show.
    if (!manualProgressIsCurrent(run)) {
      if (result.failureKind !== "RADAR_SCAN_CANCELLED") {
        unseenManualRadarResult = { ownerUid: run.ownerUid, result };
      }
      setLauncherStatus(
        result.ok
          ? "关系雷达更新完成"
          : result.failureKind === "RADAR_SCAN_CANCELLED"
            ? "关系雷达已取消"
            : "关系雷达更新失败",
        AUTO_STATUS_DURATION_MS,
        run.ownerUid
      );
      refreshOpenToolkitHome();
      return;
    }
    completed.open();
  }

  function followerFailureText(result) {
    if (result.reason === "REMOVAL_PENDING_UNREADABLE") {
      return "暂时无法读取已确认的移除记录，请稍后重新更新粉丝快照。";
    }
    if (result.failureKind === "FOLLOWER_SCAN_CANCELLED") {
      return "读取已取消。";
    }
    if (
      result.failureKind === "PAGINATION_FAILURE" &&
      result.reason === "FOLLOWER_SAFETY_CEILING_REACHED"
    ) {
      return "达到本次安全上限，未更新粉丝快照。";
    }
    const labels = {
      UID_UNAVAILABLE: "无法可靠识别当前登录账号。",
      ACCOUNT_CHANGED_DURING_SCAN: FAILURE_LABELS.ACCOUNT_CHANGED_DURING_SCAN,
      SESSION_UNVERIFIED: FAILURE_LABELS.SESSION_UNVERIFIED,
      LOGIN_REQUIRED: "登录已失效，请重新登录。",
      HTTP_ERROR: "接口返回 HTTP 错误。",
      CHALLENGE_OR_UNEXPECTED_RESPONSE: "收到验证页面或意外 HTML。",
      NON_JSON_RESPONSE: "接口未返回有效 JSON。",
      UNEXPECTED_CONTENT_TYPE: "接口响应类型异常。",
      UNEXPECTED_SCHEMA: "粉丝接口数据结构异常。",
      PAGINATION_FAILURE: "粉丝分页结果不可信。",
      NETWORK_ERROR: "网络请求失败。",
      STORAGE_ERROR: "粉丝快照本地状态无法读取。",
      PERSISTENCE_ERROR: "粉丝快照保存失败。",
      CONCURRENT_MODIFICATION: "检测到另一个标签页修改了粉丝快照状态。",
      STALE_SCAN: "扫描结果早于当前已保存粉丝快照。",
      UPDATE_ALREADY_RUNNING: "另一个关系扫描正在进行。",
      STATE_LOCK_UNAVAILABLE:
        "暂时无法安全地保存粉丝快照，本次结果未保存，已保留上一次成功的快照。",
      UNKNOWN_FAILURE: "更新结果无法完全确认。",
    };
    if (
      result.failureKind === "NETWORK_ERROR" &&
      result.reason === "REQUEST_TIMEOUT"
    ) {
      return "请求超时：微博接口在限定时间内没有响应。";
    }
    return labels[result.failureKind] || labels.UNKNOWN_FAILURE;
  }

  function appendFollowerFailureDetails(body, result, details = body, reasonInSummary = false) {
    const cancelled = result.failureKind === "FOLLOWER_SCAN_CANCELLED";
    if (!reasonInSummary || cancelled) {
      body.append(createElement("p", followerFailureText(result), cancelled ? "wfr-muted" : "wfr-error"));
    }
    appendFailureCode(details, result);
    if (
      result.failureKind === "PAGINATION_FAILURE" &&
      result.reason === "FOLLOWER_SAFETY_CEILING_REACHED" &&
      typeof result.visibleRecordsCollected === "number"
    ) {
      addLine(details, "已读取", result.visibleRecordsCollected);
    }
    if (typeof result.failedPage === "number") {
      addLine(details, "停止页", result.failedPage);
    }
    if (typeof result.requestsMade === "number") {
      addLine(details, "列表请求数", result.requestsMade);
    }
    if (
      !cancelled &&
      !["PERSISTENCE_ERROR", "CONCURRENT_MODIFICATION", "UNKNOWN_FAILURE"].includes(
        result.failureKind
      )
    ) {
      body.append(
        createElement(
          "p",
          "读取未完成，已保留上一次成功快照，未生成粉丝变化事件。",
          "wfr-muted"
        )
      );
    }
    if (result.failureKind === "CONCURRENT_MODIFICATION") {
      body.append(
        createElement(
          "p",
          "未覆盖另一个标签页保存的粉丝快照状态。",
          "wfr-muted"
        )
      );
    }
    if (result.failureKind === "UNKNOWN_FAILURE") {
      body.append(
        createElement(
          "p",
          "更新结果无法完全确认，重试前请先查看粉丝变化状态。",
          "wfr-error"
        )
      );
    }
    if (
      result.failureKind === "PERSISTENCE_ERROR" &&
      result.rollbackSucceeded !== true
    ) {
      body.append(
        createElement(
          "p",
          result.unchanged
            ? "写入失败，已核对本地粉丝数据与操作前一致。"
            : "本地保存结果无法确认，请在重试前查看粉丝变化状态。",
          "wfr-error"
        )
      );
    }
    if (details !== body && details.childNodes.length > 1) body.append(details);
  }

  function showFollowerFailure(result, details) {
    const cancelled = result.failureKind === "FOLLOWER_SCAN_CANCELLED";
    const body = showPanel(
      cancelled ? "粉丝快照已取消" : "粉丝快照更新失败",
      true
    );
    appendFollowerFailureDetails(body, result, details);
  }

  function appendFollowerVisibilityNote(body, snapshot) {
    if (!snapshot || !snapshot.filteredVisibilityObserved) return;
    body.append(
      createElement(
        "p",
        "微博接口可能过滤了部分粉丝。",
        "wfr-muted"
      )
    );
  }

  function appendFollowerSuccessDetails(body, result, returnToResult) {
    const details = createScanDetails("粉丝快照");
    if (result.baselineCreated) {
      body.append(
        createElement(
          "p",
          "首次粉丝快照已保存，从下次更新开始记录变化。",
          "wfr-success"
        )
      );
    } else if (result.eventsSuppressed) {
      body.append(
        createElement(
          "p",
          "粉丝快照已更新；因接口过滤状态变化或未知，本次未生成变化事件。",
          "wfr-muted"
        )
      );
    } else {
      body.append(createElement("p", `粉丝快照更新完成，发现 ${result.newEvents.length} 条变化。`, "wfr-success"));
    }
    if (returnToResult) appendUpdateChangesButton(body, null, result, returnToResult);
    addLine(body, "API 可见粉丝", result.snapshot.uniqueRecordCount);
    if (!result.baselineCreated && !result.eventsSuppressed) {
      const counts = countEventTypes(result.newEvents);
      for (const [type, label] of [
        [FOLLOWER_EVENT.VISIBLE_FOLLOWER_ADDED, "新增可见粉丝"],
        [FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED, "从可见粉丝中消失"],
      ]) {
        const count = counts[type] || 0;
        addLine(count ? body : details, label, count);
      }
    }
    addLine(details, "读取记录", result.snapshot.rawRecordCount);
    addLine(details, "跨页重复", result.snapshot.crossPageDuplicateCount);
    addLine(details, "列表请求数", result.requestsMade);
    appendFollowerVisibilityNote(body, result.snapshot);
    body.append(details);
  }

  function showFollowerUpdateSuccess(result) {
    const body = showPanel("粉丝快照更新", true);
    appendFollowerSuccessDetails(body, result, () => showFollowerUpdateSuccess(result));
  }

  const FOLLOWER_PROGRESS_FIELDS = Object.freeze([
    ["page", "当前页"],
    ["requestsMade", "列表请求数"],
    ["rawRecordCount", "原始记录"],
    ["uniqueRecordCount", "去重后"],
    ["crossPageDuplicateCount", "跨页重复"],
  ]);

  function showFollowerUpdateResult(result) {
    if (result.ok) showFollowerUpdateSuccess(result);
    else showFollowerFailure(result, createScanDetails("粉丝快照"));
  }

  async function updateFollowersNow() {
    const startOwner = determineCurrentUid();
    if (manualFollowerRun !== null) {
      if (startOwner.ok && startOwner.uid === manualFollowerRun.ownerUid) {
        attachManualProgress(manualFollowerRun);
      } else {
        showFollowerFailure({ failureKind: "UPDATE_ALREADY_RUNNING" });
      }
      return;
    }
    if (anyRelationshipTaskBusy()) {
      showFollowerFailure({ failureKind: "UPDATE_ALREADY_RUNNING" });
      return;
    }
    const run = createManualScan(startOwner, "followers");
    manualFollowerRun = run;
    unseenManualFollowerResult = null;
    unseenManualAllResult = null;
    attachManualProgress(run);
    followerUpdateRunning = true;
    let result;
    try {
      result = await withRelationshipTaskLock(run.ownerUid, () => performFollowerUpdate(
        (progress) => reportManualProgress(run, progress),
        run.isCancelled,
        { cancelSignal: run.signal }
      ));
    } catch (error) {
      result = {
        ok: false,
        failureKind: "UNKNOWN_FAILURE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    } finally {
      followerUpdateRunning = false;
      manualFollowerRun = null;
      if (launcherStatusOwnerUid === run.ownerUid) setLauncherStatus(LAUNCHER_LABEL);
    }
    result = manualScanSummary(result);
    const completed = rememberManualUpdate(run.ownerUid, "followers", result, showFollowerUpdateResult);
    if (!manualProgressIsCurrent(run)) {
      // A cancellation the user asked for needs no later reminder.
      if (result.failureKind !== "FOLLOWER_SCAN_CANCELLED") {
        unseenManualFollowerResult = { ownerUid: run.ownerUid, result };
      }
      setLauncherStatus(
        result.ok
          ? "粉丝快照更新完成"
          : result.failureKind === "FOLLOWER_SCAN_CANCELLED"
            ? "粉丝快照已取消"
            : "粉丝快照更新失败",
        AUTO_STATUS_DURATION_MS,
        run.ownerUid
      );
      refreshOpenToolkitHome();
      return;
    }
    completed.open();
  }

  function showAllUpdateResult(combined) {
    const radarOk = Boolean(combined.radarResult && combined.radarResult.ok);
    const followerOk = Boolean(
      combined.followerResult && combined.followerResult.ok
    );
    const radarCancelled =
      combined.radarResult &&
      combined.radarResult.failureKind === "RADAR_SCAN_CANCELLED";
    const followerCancelled =
      (combined.followerResult &&
        combined.followerResult.failureKind === "FOLLOWER_SCAN_CANCELLED") ||
      (radarOk && combined.followerSkippedReason === "CANCELLED");

    let title;
    let summaryText;
    let summaryClass;
    if (radarOk && followerOk) {
      title = "一键全部更新完成";
      summaryText = "关系雷达与粉丝快照均已按顺序更新完成。";
      summaryClass = "wfr-success";
    } else if (radarCancelled) {
      title = "一键全部更新已取消";
      summaryText = "第 1 步关系雷达已取消，未开始粉丝快照更新。";
      summaryClass = "wfr-muted";
    } else if (radarOk && followerCancelled) {
      title = "一键全部更新部分完成";
      summaryText =
        "第 1 步关系雷达已完成并保存，第 2 步粉丝快照已取消，原有粉丝快照保持不变。";
      summaryClass = "wfr-muted";
    } else if (radarOk) {
      title = "一键全部更新部分完成";
      summaryText =
        "第 1 步关系雷达已完成并保存，第 2 步粉丝快照更新失败。" + followerFailureText(combined.followerResult);
      summaryClass = "wfr-error";
    } else {
      title = "一键全部更新失败";
      summaryText =
        "第 1 步关系雷达更新失败，已停止后续粉丝快照更新。" + failureText(combined.radarResult);
      summaryClass = "wfr-error";
    }

    const body = showPanel(title, true);
    body.append(createElement("p", summaryText, summaryClass));
    appendUpdateChangesButton(body, combined.radarResult, combined.followerResult, () =>
      showAllUpdateResult(combined)
    );

    body.append(createElement("h3", "1. 关系雷达"));
    if (radarOk) {
      appendRadarSuccessDetails(body, combined.radarResult);
    } else if (radarCancelled) {
      appendRadarCancelledDetails(body, combined.radarResult);
    } else {
      appendRadarScanFailureDetails(body, combined.radarResult, createScanDetails("关系雷达"), true);
    }

    body.append(createElement("h3", "2. 粉丝快照"));
    if (followerOk) {
      appendFollowerSuccessDetails(body, combined.followerResult);
    } else if (combined.followerResult !== null) {
      appendFollowerFailureDetails(body, combined.followerResult, createScanDetails("粉丝快照"), true);
    } else {
      const skippedText =
        combined.followerSkippedReason === "CANCELLED"
          ? "由于更新已取消，未启动粉丝快照读取，已保留上一次成功快照。"
          : "由于第 1 步关系雷达未成功完成，未启动粉丝快照更新，已保留上一次成功快照。";
      body.append(createElement("p", skippedText, "wfr-muted"));
    }

    const actions = createElement("div", null, "wfr-actions");
    const eventsButton = createElement("button", "查看事件", "wfr-button");
    eventsButton.type = "button";
    eventsButton.addEventListener("click", viewEvents);
    const followerEventsButton = createElement(
      "button",
      "查看粉丝变化",
      "wfr-button"
    );
    followerEventsButton.type = "button";
    followerEventsButton.addEventListener("click", () => viewFollowerEvents());
    actions.append(eventsButton, followerEventsButton);
    body.append(actions);
  }

  async function updateAllNow() {
    const startOwner = determineCurrentUid();
    if (manualAllRun !== null) {
      if (startOwner.ok && startOwner.uid === manualAllRun.ownerUid) {
        attachManualProgress(manualAllRun);
      } else {
        showFailure("一键全部更新", {
          failureKind: "UPDATE_ALREADY_RUNNING",
        });
      }
      return;
    }
    if (anyRelationshipTaskBusy()) {
      showFailure("一键全部更新", {
        failureKind: "UPDATE_ALREADY_RUNNING",
      });
      return;
    }
    const run = createManualScan(startOwner, "all");
    manualAllRun = run;
    unseenManualAllResult = null;
    unseenManualRadarResult = null;
    unseenManualFollowerResult = null;
    attachManualProgress(run);

    let radarResult;
    let followerResult = null;
    let followerSkippedReason = null;

    updateRunning = true;
    async function scanBoth() {
      try {
        radarResult = await performUpdate(
          (progress) => {
            if (run.stage !== 1) return;
            reportManualProgress(run, progress);
          },
          null,
          run.isCancelled,
          { cancelSignal: run.signal }
        );
      } catch (error) {
        radarResult = {
          ok: false,
          failureKind: "UNKNOWN_FAILURE",
          errorName: error && error.name ? String(error.name) : "Error",
        };
      } finally {
        updateRunning = false;
      }

      run.radarResult = radarResult;
      refreshUnreadBadge();

      if ((radarResult.ok && run.isCancelled()) || radarResult.failureKind === "RADAR_SCAN_CANCELLED") {
        followerSkippedReason = "CANCELLED";
      } else if (!radarResult.ok) {
        followerSkippedReason = "RADAR_FAILED";
      } else {
        const ownerBetweenStages = determineCurrentUid();
        if (
          !ownerBetweenStages.ok ||
          ownerBetweenStages.uid !== run.ownerUid
        ) {
          followerResult = {
            ok: false,
            failureKind: ownerBetweenStages.ok
              ? "ACCOUNT_CHANGED_DURING_SCAN"
              : ownerBetweenStages.failureKind,
          };
        } else {
          // Enter Stage 2 synchronously before awaiting so no task slips in.
          followerUpdateRunning = true;
          run.stage = 2;
          reportManualProgress(run, null);
          refreshOpenToolkitHome();
          try {
            followerResult = await performFollowerUpdate(
              (progress) => {
                if (run.stage !== 2) return;
                reportManualProgress(run, progress);
              },
              run.isCancelled,
              { cancelSignal: run.signal }
            );
          } catch (error) {
            followerResult = {
              ok: false,
              failureKind: "UNKNOWN_FAILURE",
              errorName: error && error.name ? String(error.name) : "Error",
            };
          } finally {
            followerUpdateRunning = false;
          }
        }
      }
      return { ok: true };
    }

    try {
      const locked = await withRelationshipTaskLock(run.ownerUid, scanBoth);
      if (!locked.ok) {
        radarResult = locked;
        followerSkippedReason = "RADAR_FAILED";
      }
    } finally {
      updateRunning = false;
      followerUpdateRunning = false;
      manualAllRun = null;
      if (launcherStatusOwnerUid === run.ownerUid) setLauncherStatus(LAUNCHER_LABEL);
    }

    const combined = {
      ok: Boolean(
        radarResult &&
          radarResult.ok &&
          followerResult &&
          followerResult.ok
      ),
      radarResult: manualScanSummary(radarResult),
      followerResult: manualScanSummary(followerResult),
      followerSkippedReason,
    };
    const completed = rememberManualUpdate(run.ownerUid, "all", combined, showAllUpdateResult);
    const radarCancelled =
      radarResult && radarResult.failureKind === "RADAR_SCAN_CANCELLED";
    const followerCancelled =
      (followerResult &&
        followerResult.failureKind === "FOLLOWER_SCAN_CANCELLED") ||
      (radarResult && radarResult.ok && followerSkippedReason === "CANCELLED");
    const cancelled = Boolean(radarCancelled || followerCancelled);

    if (!manualProgressIsCurrent(run)) {
      if (!cancelled) {
        unseenManualAllResult = { ownerUid: run.ownerUid, result: combined };
      }
      let launcherText;
      if (combined.ok) {
        launcherText = "一键全部更新完成";
      } else if (radarCancelled) {
        launcherText = "一键全部更新已取消";
      } else if (cancelled) {
        launcherText = "关系雷达完成，粉丝快照已取消";
      } else if (radarResult && radarResult.ok) {
        launcherText = "关系雷达完成，粉丝快照失败";
      } else {
        launcherText = "一键全部更新失败";
      }
      setLauncherStatus(launcherText, AUTO_STATUS_DURATION_MS, run.ownerUid);
      refreshOpenToolkitHome();
      return;
    }
    completed.open();
  }

  // Backups may reuse an ID for a different observation. The read flag is
  // mutable and is excluded from an otherwise exact identity check.
  function sameRelationshipEvent(a, b) {
    if (!a || !b || a.id !== b.id || a.type !== b.type || a.displayName !== b.displayName) return false;
    if (hasOwn(FOLLOWER_EVENT_LABELS, a.type)) return a.uid === b.uid && a.observedAt === b.observedAt;
    return a.subjectUid === b.subjectUid && a.detectedAt === b.detectedAt &&
      (a.type !== EVENT.SCREEN_NAME_CHANGED || (a.previous.screenName === b.previous.screenName &&
        a.current.screenName === b.current.screenName));
  }

  // Preserve the current snapshot and any new events written by another tab.
  async function clearFollowerEvents(ownerUid, confirmed) {
    const targets = new Map(confirmed.map((event) => [event.id, event]));
    return await withFollowerStateLock(ownerUid, async () => {
      const current = determineCurrentUid();
      if (!current.ok || current.uid !== ownerUid) {
        return { ok: false, failureKind: "UID_UNAVAILABLE" };
      }
      const fresh = loadFollowerState(ownerUid);
      if (!fresh.ok) return fresh;
      const retained = fresh.state.events.filter((entry) => !sameRelationshipEvent(entry, targets.get(entry.id)));
      if (fresh.state.events.length - retained.length !== targets.size) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      const next = {
        ...fresh.state,
        events: retained,
      };
      const persisted = persistFollowerState(ownerUid, next, fresh.raw);
      if (!persisted.ok) return persisted;
      if (activeProfileContext || profileFriendNotesContext) setTimeout(() => refreshActiveProfile(ownerUid), 0);
      return { ok: true, state: next };
    });
  }

  const FOLLOWER_EVENT_EXPORT_COLUMNS = Object.freeze([
    "观察时间",
    "事件类型",
    "事件说明",
    "UID",
    "记录昵称",
  ]);

  function buildFollowerEventExportRows(events) {
    return events.map((event) => [
      event.observedAt,
      event.type,
      FOLLOWER_EVENT_LABELS[event.type] || event.type,
      event.uid,
      event.displayName || "",
    ]);
  }

  function buildFollowerEventExportMarkdown(ownerUid, events, exportedAt) {
    const lines = [
      "# Weibo Toolkit 粉丝变化事件导出",
      "",
      `- 账号 UID：${ownerUid}`,
      `- 导出时间：${exportedAt.toISOString()}`,
      `- 导出事件数：${events.length}`,
      `- Weibo Toolkit 版本：${APP_VERSION}`,
      "",
      "> 本文件仅包含粉丝快照实际读取到的 API 可见粉丝变化记录，不代表微博全量粉丝变化，也无法判断减少或消失的具体原因。",
      "",
    ];
    if (events.length === 0) {
      lines.push("暂无匹配的粉丝变化事件。", "");
      return lines.join("\n");
    }
    return lines.concat(buildExportMarkdownTable(
      FOLLOWER_EVENT_EXPORT_COLUMNS, buildFollowerEventExportRows(events)
    ), "").join("\n");
  }

  function matchesFollowerEventQuery(event, query, notesByUid = null, facts = null) {
    const needle = String(query || "").trim().toLowerCase();
    if (needle === "") return true;
    if (
      notesByUid !== null &&
      hasOwn(notesByUid, event.uid) &&
      friendNoteMatchesSearchText(notesByUid[event.uid], needle)
    ) {
      return true;
    }
    return Boolean(facts?.matchingName(event.uid, needle)) || [event.displayName, event.uid].some(
      (value) => typeof value === "string" && value.toLowerCase().includes(needle)
    );
  }

  function renderFollowerEvents(ownerUid, state, initialQueryOrView = "") {
    const rawView = isPlainObject(initialQueryOrView) ? initialQueryOrView : {};
    const view =
      typeof initialQueryOrView === "string"
        ? {
            query: initialQueryOrView,
            type: "ALL",
            shown: FRIEND_NOTES_PAGE_SIZE,
            scrollTop: 0,
          }
        : {
            query: typeof rawView.query === "string" ? rawView.query : "",
            type:
              typeof rawView.type === "string" &&
              hasOwn(FOLLOWER_EVENT_LABELS, rawView.type)
                ? rawView.type
                : "ALL",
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
    if (!isCurrentOwner(ownerUid)) return showToolkitHome();
    const body = showPanel("粉丝变化", true);
    body.classList.add("wfr-directory");
    let events;
    let facts;
    let matching;
    let stateSummaryNodes = [];
    let shownLimit = view.shown;
    let notedUids;
    const listActions = createElement("div", null, "wfr-actions");
    const clearAllButton = createElement(
      "button",
      null,
      "wfr-button"
    );
    clearAllButton.type = "button";
    const exportCsvButton = createElement("button", null, "wfr-button");
    const exportMdButton = createElement(
      "button",
      null,
      "wfr-button"
    );
    exportCsvButton.type = "button";
    exportMdButton.type = "button";
    listActions.append(exportCsvButton, exportMdButton, clearAllButton);
    const clearAllPanel = createElement("div", null, "wfr-batch-panel");
    const search = createElement("input", null, "wfr-search");
    search.type = "search";
    search.placeholder = "搜索昵称、旧昵称、UID 或友人备注/标签";
    search.setAttribute("aria-label", "搜索昵称、旧昵称、UID 或友人备注/标签");
    search.value = view.query;
    const filterRow = createElement("div", null, "wfr-search-row");
    const typeSelect = createElement("select", null, "wfr-select");
    typeSelect.setAttribute("aria-label", "按粉丝变化类型筛选");
    for (const [value, label] of [
      ["ALL", "全部变化类型"],
      ...Object.entries(FOLLOWER_EVENT_LABELS),
    ]) {
      const option = createElement("option", label);
      option.value = value;
      typeSelect.append(option);
    }
    typeSelect.value = view.type;
    filterRow.append(search, typeSelect);
    const summary = createElement("p", "", "wfr-muted");
    summary.setAttribute("role", "status");
    summary.setAttribute("aria-live", "polite");
    const status = createElement("p", "", "wfr-muted");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const emptyNote = createElement("p", "暂无粉丝变化事件。", "wfr-muted wfr-empty");
    emptyNote.setAttribute("tabindex", "-1");
    const list = createElement("div", null, "wfr-event-list");
    const moreActions = createElement("div", null, "wfr-actions");
    const moreButton = createElement("button", "加载更多", "wfr-button");
    moreButton.type = "button";
    moreActions.append(moreButton);
    summary.classList.add("wfr-list-summary");
    body.append(
      filterRow,
      listActions,
      summary,
      clearAllPanel,
      status,
      emptyNote,
      list,
      moreActions
    );

    const renderedCards = new Map();

    function applyState(nextState) {
      const notes = loadFriendNotesState(ownerUid);
      const nextNotes = notes.ok ? notes.state.notes : null;
      if (renderedCards.size) {
        const previous = new Map(events.filter((event) => renderedCards.has(event.id)).map((event) => [event.id, event]));
        for (const event of nextState.events) {
          const { id, uid } = event;
          const card = renderedCards.get(id);
          if (!card || (sameRelationshipEvent(event, previous.get(id)) && Boolean(nextNotes) === Boolean(notedUids) &&
              friendNoteRecordToken(notedUids?.[uid] ?? null) === friendNoteRecordToken(nextNotes?.[uid] ?? null))) continue;
          list.removeChild(card);
          renderedCards.delete(id);
        }
      }
      notedUids = nextNotes;
      events = sortEventsNewestFirst(nextState.events, "observedAt");
      const radar = loadState(ownerUid);
      facts = buildProfileLocalFactsIndex(radar.ok ? radar.state : null, nextState);
      const summaryRoot = createElement("div");
      const snapshot = nextState.latestSnapshot;
      addLine(summaryRoot, "已有快照", snapshot ? "是" : "否");
      if (snapshot) {
        addLine(summaryRoot, "上次成功更新", formatTime(snapshot.capturedAt));
        addLine(summaryRoot, "API 可见粉丝", snapshot.uniqueRecordCount);
      }
      addLine(summaryRoot, "变化事件", events.length);
      appendFollowerVisibilityNote(summaryRoot, snapshot);
      if (!radar.ok) appendHistoryWarning(summaryRoot);
      for (const node of stateSummaryNodes) body.removeChild(node);
      stateSummaryNodes = [...summaryRoot.children];
      for (const node of stateSummaryNodes) body.insertBefore(node, filterRow);
    }

    function captureReturnToFollowerEvents(focusEvent, focusTimeline = false) {
      const savedView = {
        query: search.value,
        type: typeSelect.value,
        shown: shownLimit,
        scrollTop: Number(body.scrollTop) || 0,
        focusEvent, focusTimeline,
      };
      return () => {
        const current = determineCurrentUid();
        if (!current.ok || current.uid !== ownerUid) return showToolkitHome();
        viewFollowerEvents(savedView);
      };
    }

    function hasActiveFilter() {
      return Boolean(search.value.trim()) || typeSelect.value !== "ALL";
    }

    function updateMoreButton() {
      const remaining = matching.length - renderedCards.size;
      moreActions.hidden = remaining <= 0;
      moreButton.textContent = `加载更多（还有 ${remaining} 条）`;
    }

    // Reconcile on data or filter changes. Pagination and export reuse this
    // exact result until the next change.
    function filterEventsAndSync(focusEvent) {
      const selectedType = typeSelect.value;
      const query = search.value;
      matching = events.filter(
        (event) =>
          (selectedType === "ALL" || event.type === selectedType) &&
          matchesFollowerEventQuery(event, query, notedUids, facts)
      );
      if (focusEvent) {
        const index = matching.findIndex((event) => sameRelationshipEvent(event, focusEvent));
        if (index >= shownLimit && index < shownLimit + FRIEND_NOTES_PAGE_SIZE) shownLimit += FRIEND_NOTES_PAGE_SIZE;
      }
      const visibleDesired = matching.slice(0, shownLimit);
      const visibleIds = new Set(visibleDesired.map((event) => event.id));
      for (const [id, node] of [...renderedCards]) {
        if (visibleIds.has(id)) continue;
        if (node.parentNode) node.parentNode.removeChild(node);
        renderedCards.delete(id);
      }
      for (const [index, event] of visibleDesired.entries()) {
        let card = renderedCards.get(event.id);
        if (!card) {
          card = buildEventCard(event);
          renderedCards.set(event.id, card);
        }
        syncPersonDetails(card, event);
        const atIndex = list.children[index];
        if (!atIndex) list.append(card);
        else if (atIndex !== card) list.insertBefore(card, atIndex);
      }
      updateMoreButton();
      renderCounts(matching.length);
      return visibleDesired;
    }

    function renderCounts(matchingCount) {
      const noEvents = events.length === 0;
      const noMatches = matchingCount === 0;
      const filtered = hasActiveFilter();
      const exportScope = filtered ? `匹配的 ${matchingCount} 条` : `全部 ${events.length} 条`;
      search.hidden = noEvents;
      filterRow.hidden = noEvents;
      summary.hidden = noEvents;
      exportCsvButton.disabled = noMatches;
      exportMdButton.disabled = noMatches;
      exportCsvButton.textContent = `导出${exportScope}（CSV）`;
      exportMdButton.textContent = `导出${exportScope}（Markdown）`;
      clearAllButton.textContent = `清空全部 ${events.length} 条本地记录`;
      clearAllButton.hidden = clearAllButton.disabled = filtered || noEvents;
      summary.textContent = noEvents
        ? ""
        : matchingCount === events.length
          ? `共 ${events.length} 条变化事件`
          : `共 ${events.length} 条变化事件，匹配 ${matchingCount} 条`;
      emptyNote.textContent = noEvents
        ? "暂无粉丝变化事件。"
        : "没有匹配的粉丝变化事件。";
      emptyNote.hidden = !noMatches;
      list.hidden = noMatches;
      listActions.hidden = noEvents;
      if (clearAllButton.hidden) clearNode(clearAllPanel);
    }

    // Local records only: clearing a notification never touches the Weibo
    // relationship, the stored Snapshot, or reconciliation state.
    function applyLocalWrite(result) {
      if (!result.ok) {
        if (result.failureKind === "UID_UNAVAILABLE") {
          status.textContent = "无法确认仍是原登录账号。请重新打开粉丝变化。";
        } else if (result.failureKind === "STATE_LOCK_UNAVAILABLE") {
          status.textContent = "变化事件暂时无法安全保存，请稍后重试。";
        } else if (result.failureKind === "CONCURRENT_MODIFICATION") {
          status.textContent = "记录已在其他页面更改，未清除。请重新打开粉丝变化核对。";
        } else {
          status.textContent = "未能确认保存结果。请重新打开粉丝变化核对记录。";
        }
        return false;
      }
      clearNode(clearAllPanel);
      applyState(result.state);
      status.textContent = "";
      return true;
    }

    function syncPersonDetails(card, event) {
      const alias = card.querySelector(".wfr-alias");
      alias.textContent = matchedNameHint(facts, event.uid, search.value, event.displayName);
      const count = facts.eventCount(event.uid);
      card.querySelector(".wfr-timeline-action").textContent = `关系时间线（${count} 条事件）`;
    }

    function buildEventCard(event) {
      const item = createElement("article", null, "wfr-event wfr-person-row");
      const head = createElement("div", null, "wfr-person-head");
      const observed = createElement("time", formatTime(event.observedAt), "wfr-observed");
      observed.dateTime = event.observedAt;
      head.append(
        createElement("h3", event.displayName?.trim() || event.uid),
        createElement("small", `UID ${event.uid}`, "wfr-uid"),
        observed
      );
      item.append(head, createElement("p", FOLLOWER_EVENT_LABELS[event.type], "wfr-change-line"),
        createElement("p", "", "wfr-alias"));
      if (event.type === FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED) {
        item.append(
          createElement(
            "p",
            "无法判断消失的原因。",
            "wfr-muted"
          )
        );
      }
      if (notedUids !== null && hasOwn(notedUids, event.uid)) {
        appendFriendNoteInlineSummary(item, notedUids[event.uid]);
      }
      const actions = createElement("div", null, "wfr-actions");
      const clearButton = createElement("button", "清除这条", "wfr-button wfr-clear-event");
      clearButton.type = "button";
      clearButton.addEventListener("click", async () => {
        clearButton.disabled = true;
        const result = await clearFollowerEvents(ownerUid, [event]);
        if (!panelRoot?.contains(body)) return;
        if (!isCurrentOwner(ownerUid)) return showToolkitHome();
        const restoreFocus = document.activeElement === document.body || item.contains(document.activeElement);
        clearButton.disabled = false;
        if (!applyLocalWrite(result)) {
          if (restoreFocus) clearButton.focus();
          return;
        }
        // Targeted reconciliation: surviving cards keep their nodes and the
        // reading position stays where it is.
        shownLimit = Math.max(FRIEND_NOTES_PAGE_SIZE, renderedCards.size);
        const visibleEvents = filterEventsAndSync();
        if (restoreFocus) {
          // Find the cleared event's place in the refreshed order. New events
          // from another tab can shift the positions of all its neighbors.
          const removed = { event, time: Date.parse(event.observedAt) };
          const neighbor = visibleEvents.find(
            (candidate) => compareEventTimes({ event: candidate, time: Date.parse(candidate.observedAt) }, removed) > 0
          ) || visibleEvents[visibleEvents.length - 1];
          const target = neighbor ? renderedCards.get(neighbor.id).querySelector("a") : emptyNote;
          target.focus();
        }
      });
      const timeline = createFriendNoteButton("", "wfr-button wfr-timeline-action");
      timeline.addEventListener("click", () =>
        showTimeline(ownerUid, event.uid, captureReturnToFollowerEvents(event, true))
      );
      actions.append(timeline, createFriendNoteProfileLink(event.uid));
      if (notedUids !== null) {
        const noteButton = createElement(
          "button",
          hasOwn(notedUids, event.uid) ? "友人档案" : "写档案",
          "wfr-button wfr-follower-event-note"
        );
        noteButton.type = "button";
        noteButton.addEventListener("click", () => {
          showFriendNoteDetail(ownerUid, event.uid, null, captureReturnToFollowerEvents(event));
        });
        actions.append(noteButton);
      }
      actions.append(clearButton);
      item.append(actions);
      return item;
    }

    function exportFilteredFollowerEvents(format) {
      if (!canExportList(ownerUid, status)) return;
      const exported = matching;
      const exportedAt = new Date();
      const isCsv = format === "csv";
      const extension = isCsv ? "csv" : "md";
      const filename = namedExportFilename(
        "weibo-toolkit-follower-events",
        ownerUid,
        exportedAt,
        extension
      );
      deliverTableExport({
        panelTitle: "已请求浏览器下载粉丝变化",
        failureTitle: "导出粉丝变化",
        formatLabel: isCsv ? "CSV" : "Markdown",
        filename,
        mimeType: isCsv
          ? "text/csv;charset=utf-8"
          : "text/markdown;charset=utf-8",
        content: isCsv
          ? buildExportCsv(
              FOLLOWER_EVENT_EXPORT_COLUMNS,
              buildFollowerEventExportRows(exported)
            )
          : buildFollowerEventExportMarkdown(ownerUid, exported, exportedAt),
        countLabel: "已导出事件数",
        count: exported.length,
        onBack: captureReturnToFollowerEvents(),
      });
    }

    exportCsvButton.addEventListener("click", () =>
      exportFilteredFollowerEvents("csv")
    );
    exportMdButton.addEventListener("click", () =>
      exportFilteredFollowerEvents("markdown")
    );
    function resetFilteredList() {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      shownLimit = FRIEND_NOTES_PAGE_SIZE;
      filterEventsAndSync();
    }
    typeSelect.addEventListener("change", resetFilteredList);
    onCommittedInput(search, resetFilteredList);
    bindLoadMore(moreButton, list, () => {
      if (!isCurrentOwner(ownerUid)) return showToolkitHome();
      shownLimit += FRIEND_NOTES_PAGE_SIZE;
      for (const event of matching.slice(renderedCards.size, shownLimit)) {
        const card = buildEventCard(event);
        syncPersonDetails(card, event);
        renderedCards.set(event.id, card);
        list.append(card);
      }
      updateMoreButton();
    }, "a");

    clearAllButton.addEventListener("click", () => {
      if (hasActiveFilter() || !events.length) return;
      clearNode(clearAllPanel);
      const confirmation = createElement("div", null, "wfr-removal-confirm");
      confirmation.append(
        createElement(
          "h3",
          "清空全部 " + String(events.length) + " 条粉丝变化事件？"
        ),
        createElement(
          "p",
          "这只会清除 Weibo Toolkit 保存在本地的变化记录，不会修改微博关系或粉丝快照。",
          "wfr-muted"
        )
      );
      const confirmActions = createElement("div", null, "wfr-actions");
      const cancel = createElement("button", "取消", "wfr-button");
      const confirm = createElement("button", "确认清空", "wfr-button");
      cancel.type = "button";
      confirm.type = "button";
      cancel.addEventListener("click", () => {
        clearNode(clearAllPanel);
        clearAllButton.focus();
      });
      // The identities the user is actually confirming, captured while the
      // confirmation is shown. Only these are cleared.
      const confirmed = events;
      confirm.addEventListener("click", async () => {
        if (hasActiveFilter() || !clearAllPanel.contains(confirmation)) return;
        cancel.disabled = true;
        confirm.disabled = true;
        const result = await clearFollowerEvents(ownerUid, confirmed);
        if (!panelRoot?.contains(body)) return;
        if (!isCurrentOwner(ownerUid)) return showToolkitHome();
        const restoreFocus = confirmation.contains(document.activeElement) || document.activeElement === document.body;
        if (applyLocalWrite(result)) resetFilteredList();
        else clearNode(clearAllPanel);
        if (restoreFocus) {
          if (!clearAllButton.hidden) clearAllButton.focus();
          else if (!emptyNote.hidden) emptyNote.focus();
          else search.focus();
        }
      });
      confirmActions.append(cancel, confirm);
      confirmation.append(confirmActions);
      clearAllPanel.append(confirmation);
      cancel.focus();
    });

    applyState(state);
    watchRelationshipPanel(body, ownerUid, () => captureReturnToFollowerEvents()());
    const visible = filterEventsAndSync(rawView.focusEvent);
    if (view.scrollTop > 0) body.scrollTop = view.scrollTop;
    if (rawView.focusEvent) {
      const selector = rawView.focusTimeline ? ".wfr-timeline-action" : ".wfr-follower-event-note";
      const restored = visible.find((event) => sameRelationshipEvent(event, rawView.focusEvent));
      const target = restored && renderedCards.get(restored.id)?.querySelector(selector);
      (target || (search.hidden ? emptyNote : search)).focus();
    }
  }

  function viewFollowerEvents(viewState) {
    const owner = determineCurrentUid();
    if (owner.ok && deferRelationshipView(owner.uid, () => viewFollowerEvents(viewState))) return;
    const loaded = owner.ok ? loadFollowerState(owner.uid) : owner;
    if (!loaded.ok) {
      const body = showPanel("读取粉丝变化失败", true);
      appendFollowerFailureDetails(body, loaded);
      return;
    }
    renderFollowerEvents(owner.uid, loaded.state, viewState);
  }
