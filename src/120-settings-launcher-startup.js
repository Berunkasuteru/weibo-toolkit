
  function showPageSettings(initialTab, onBack = true, pickedTitle = "") {
    const body = showPanel("浏览体验", onBack);
    const status = createElement("p", "", "wfr-muted wfr-browse-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const tabList = createElement("div", null, "wfr-browse-tabs");
    tabList.setAttribute("role", "tablist");
    tabList.setAttribute("aria-label", "浏览体验分类");
    const tabs = [];
    customSidebarTitles = readCustomSidebarTitles() || customSidebarTitles;
    for (const { property, key } of SIDEBAR_BUILTINS.values()) {
      pageCleanupPreferences[property] = loadPageCleanupPreference(key);
    }
    pageCleanupPreferences.hideRightSidebar = loadPageCleanupPreference(HIDE_RIGHT_SIDEBAR_KEY);
    applyPageCleanupStyles();
    let rememberedTab = "feed";
    try {
      rememberedTab = GM_getValue(BROWSE_TAB_KEY, "feed");
    } catch (_) {
      // Browsing settings stay accessible if the navigation preference is unreadable.
    }

    function selectBrowseTab(tab) {
      if (rememberedTab !== tab.id && savePageCleanupPreference(BROWSE_TAB_KEY, tab.id).ok) {
        rememberedTab = tab.id;
      }
      for (const candidate of tabs) {
        const isSelected = candidate === tab;
        candidate.button.setAttribute(
          "aria-selected",
          isSelected ? "true" : "false"
        );
        candidate.button.setAttribute("tabindex", isSelected ? "0" : "-1");
        candidate.panel.hidden = !isSelected;
      }
    }

    function createBrowseTab(id, labelText) {
      const button = createElement("button", labelText, "wfr-browse-tab");
      button.type = "button";
      button.id = `wfr-browse-tab-${id}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", `wfr-browse-panel-${id}`);
      const panel = createElement("section", null, "wfr-browse-panel");
      panel.id = `wfr-browse-panel-${id}`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", button.id);
      const tab = { id, button, panel };
      tabs.push(tab);
      button.addEventListener("click", () => selectBrowseTab(tab));
      // The tab roles promise arrow-key movement; only the selected tab is in
      // the Tab order.
      button.addEventListener("keydown", (event) => {
        const index = tabs.indexOf(tab);
        let target = null;
        if (event.key === "ArrowRight") target = tabs[(index + 1) % tabs.length];
        else if (event.key === "ArrowLeft") {
          target = tabs[(index + tabs.length - 1) % tabs.length];
        } else if (event.key === "Home") target = tabs[0];
        else if (event.key === "End") target = tabs[tabs.length - 1];
        if (target === null) return;
        event.preventDefault();
        selectBrowseTab(target);
        target.button.focus();
      });
      tabList.append(button);
      return panel;
    }

    const feedPanel = createBrowseTab("feed", "信息流");
    const enhancementPanel = createBrowseTab("enhancement", "增强");
    const cleanupPanel = createBrowseTab("cleanup", "净化");
    selectBrowseTab(tabs.find((tab) => tab.id === (initialTab || rememberedTab)) || tabs[0]);
    body.append(tabList, feedPanel, enhancementPanel, cleanupPanel);
    const dependentDescriptions = [];
    let lastToggleFeedback = null;

    function refreshToggleHints() {
      for (const refresh of dependentDescriptions) refresh();
    }

    function appendPreferenceToggle(container, options) {
      const label = createElement(
        "label",
        null,
        options.suboption
          ? "wfr-toggle wfr-row wfr-setting-label wfr-suboption"
          : "wfr-toggle wfr-row wfr-setting-label"
      );
      const input = createElement("input");
      input.type = "checkbox";
      input.checked = options.read() === true;
      input.setAttribute("aria-label", options.label);
      label.append(input, createElement("span", options.label));
      const indent = options.suboption ? " wfr-suboption-description" : "";
      const feedback = createElement("p", "", "wfr-setting-feedback" + indent);
      feedback.id = "wfr-feedback-" + options.key;
      feedback.setAttribute("role", "status");
      container.append(label, feedback);
      const describedBy = [feedback.id];
      if (options.description || options.deferredHint) {
        const description = createElement("p", "", "wfr-muted wfr-setting-description" + indent);
        description.id = "wfr-description-" + options.key;
        const refresh = () => {
          const message = options.deferredHint?.() || options.description || "";
          if (description.textContent !== message) description.textContent = message;
        };
        if (options.deferredHint) {
          description.setAttribute("aria-live", "polite");
          dependentDescriptions.push(refresh);
        }
        refresh();
        container.append(description);
        describedBy.push(description.id);
      }
      input.setAttribute("aria-describedby", describedBy.join(" "));

      function report(text, failed = false) {
        if (lastToggleFeedback && lastToggleFeedback !== feedback) lastToggleFeedback.textContent = "";
        lastToggleFeedback = feedback;
        feedback.className = "wfr-setting-feedback" + indent + (failed ? " wfr-error" : " wfr-muted");
        feedback.textContent = text;
      }
      input.addEventListener("change", () => {
        const previous = options.read();
        const next = input.checked === true;
        const saved = savePageCleanupPreference(options.key, next);
        if (!saved.ok) {
          input.checked = previous;
          report(options.saveErrorText, true);
          return;
        }
        options.write(next);
        if (typeof options.apply === "function") {
          try {
            const applied = options.apply(next);
            if (applied === false) {
              options.write(previous);
              savePageCleanupPreference(options.key, previous);
              input.checked = previous;
              if (typeof options.recover === "function") options.recover(previous);
              report(options.applyErrorText, true);
              return;
            }
          } catch (_) {
            options.write(previous);
            savePageCleanupPreference(options.key, previous);
            input.checked = previous;
            if (typeof options.recover === "function") {
              try {
                options.recover(previous);
              } catch (_) {
                // Preferences remain fail-closed if presentation recovery also fails.
              }
            }
            report(options.applyErrorText, true);
            return;
          }
        }
        refreshToggleHints();
        report(options.deferredHint?.() ? "" : options.successText(next));
      });
      return input;
    }

    function appendToggle(container, labelText, key, property, description) {
      return appendPreferenceToggle(container, {
        label: labelText,
        key,
        read: () => pageCleanupPreferences[property],
        write: (next) => {
          pageCleanupPreferences[property] = next;
        },
        apply: () => {
          applyPageCleanupStyles();
          refreshSidebarControls();
        },
        recover: () => {
          applyPageCleanupStyles();
          refreshSidebarControls();
        },
        saveErrorText: "页面净化偏好未能保存，微博页面未改变。",
        applyErrorText: "页面净化偏好未能应用，微博页面未改变。",
        successText: (next) => next ? "已隐藏所选页面组件。" : "已恢复所选页面组件。",
        deferredHint: (key === HIDE_HOT_SEARCH_KEY || key === HIDE_SUGGESTED_PEOPLE_KEY)
          ? () => {
              if (!pageCleanupPreferences.hideRightSidebar) return "";
              return pageCleanupPreferences[property]
                ? "恢复右侧栏后仍会隐藏此模块。" : "恢复右侧栏后会显示此模块。";
            }
          : undefined,
        description,
      });
    }

    const applyFeedFilterPreferences = () => {
      applyPageCleanupStyles();
      installLatestFeedRecommendationFilter();
    };

    appendPreferenceToggle(feedPanel, {
      label: "首页优先进入最新微博",
      key: PREFER_LATEST_FEED_KEY,
      read: () => preferLatestFeed,
      write: (next) => {
        preferLatestFeed = next;
        if (!next) latestFeedNavigationPending = false;
      },
      saveErrorText: "浏览体验偏好未能保存。",
      successText: (next) =>
        next
          ? "每个标签页首次进入微博首页时将打开最新微博。"
          : "已停止自动进入最新微博。",
      description:
        "每个标签页首次打开微博首页时自动进入按时间排序的“最新微博”。",
    });

    appendPreferenceToggle(feedPanel, {
      label: "隐藏信息流中的推广内容",
      key: HIDE_LATEST_RECOMMENDED_KEY,
      read: () => pageCleanupPreferences.hideLatestRecommended,
      write: (next) => {
        pageCleanupPreferences.hideLatestRecommended = next;
      },
      apply: applyFeedFilterPreferences,
      recover: applyFeedFilterPreferences,
      saveErrorText: "浏览体验偏好未能保存。",
      applyErrorText: "“荐读”隐藏设置未能应用，微博内容未改变。",
      successText: (next) =>
        next
          ? "已隐藏首页和“最新微博”中明确标记为“荐读”的内容。"
          : "已停止隐藏信息流推广内容；强力规则偏好会保留但不生效。",
      description: "默认仅隐藏明确标记为“荐读”的内容。",
    });

    appendPreferenceToggle(feedPanel, {
      label: "使用强力规则（可能误伤）",
      key: STRONG_FEED_PROMOTION_FILTER_KEY,
      suboption: true,
      read: () => pageCleanupPreferences.strongFeedPromotionFilter,
      write: (next) => {
        pageCleanupPreferences.strongFeedPromotionFilter = next;
      },
      apply: applyFeedFilterPreferences,
      recover: applyFeedFilterPreferences,
      saveErrorText: "强力过滤偏好未能保存。",
      applyErrorText: "强力过滤规则未能应用，微博内容未改变。",
      deferredHint: () => pageCleanupPreferences.strongFeedPromotionFilter && !pageCleanupPreferences.hideLatestRecommended
        ? "开启上方的推广过滤后，强力规则才会生效。" : "",
      successText: (next) => next ? "已启用强力推广过滤。" : "已停用强力规则。",
      description: "额外识别推荐、广告等推广标签和明确广告模块。",
    });

    appendPreferenceToggle(feedPanel, {
      label: "自动展开原创长微博",
      key: AUTO_EXPAND_LONG_POSTS_KEY,
      read: () => pageCleanupPreferences.autoExpandLongPosts,
      write: (next) => {
        pageCleanupPreferences.autoExpandLongPosts = next;
      },
      apply: () => {
        installLatestFeedRecommendationFilter();
      },
      recover: () => {
        installLatestFeedRecommendationFilter();
      },
      saveErrorText: "自动展开偏好未能保存。",
      applyErrorText: "自动展开未能启动，微博正文未改变。",
      successText: (next) =>
        next
          ? "已启用视口内长微博自动展开。"
          : "已停止后续自动展开；已经展开的正文不会被强制收起。",
      description: "停下来阅读原创长微博时自动展开；转发微博保持折叠。",
    });

    appendPreferenceToggle(enhancementPanel, {
      label: "显示主页小档案",
      key: SHOW_PROFILE_EXTRAS_KEY,
      read: () => pageCleanupPreferences.showProfileExtras,
      write: (next) => {
        pageCleanupPreferences.showProfileExtras = next;
      },
      apply: (next) => {
        if (next) {
          ensureProfileExtras();
        } else {
          teardownProfileExtras(false);
        }
        // The friend-notes panel shows observed facts only while Profile Extras is
        // off, so it is rebuilt to keep the two from repeating each other.
        rebuildProfileFriendNotes();
      },
      recover: (previous) => {
        if (previous) ensureProfileExtras();
        else teardownProfileExtras(false);
        rebuildProfileFriendNotes();
      },
      saveErrorText: "主页小档案设置未能保存。",
      applyErrorText: "主页小档案设置未能应用。",
      successText: (next) =>
        next
          ? "已启用其他用户主页的 Toolkit 本地小档案与访问记录。"
          : "已停止显示主页小档案和记录主页访问。",
      description:
        "显示历史昵称等本地资料，并在本浏览器记录访问次数和上次访问时间。",
    });

    appendPreferenceToggle(enhancementPanel, {
      label: "在主页显示友人档案",
      key: SHOW_PROFILE_FRIEND_NOTES_KEY,
      read: () => pageCleanupPreferences.showProfileFriendNotes,
      write: (next) => {
        pageCleanupPreferences.showProfileFriendNotes = next;
      },
      apply: () => {
        rebuildProfileFriendNotes();
      },
      recover: () => {
        rebuildProfileFriendNotes();
      },
      saveErrorText: "友人档案显示设置未能保存。",
      applyErrorText: "友人档案显示设置未能应用。",
      successText: (next) =>
        next
          ? "已在其他用户主页显示友人档案。"
          : "已停止在主页显示友人档案；已保存的备注和标签不受影响。",
      description: "在其他用户的主页显示你手写的备注和标签，可直接编辑。",
    });

    appendPreferenceToggle(enhancementPanel, {
      label: "在信息流显示友人档案",
      key: SHOW_FEED_FRIEND_NOTES_KEY,
      read: () => pageCleanupPreferences.showFeedFriendNotes,
      write: (next) => {
        pageCleanupPreferences.showFeedFriendNotes = next;
      },
      apply: () => {
        installLatestFeedRecommendationFilter();
      },
      recover: () => {
        installLatestFeedRecommendationFilter();
      },
      saveErrorText: "信息流友人档案设置未能保存。",
      applyErrorText: "信息流友人档案未能启动，微博页面未改变。",
      successText: (next) =>
        next
          ? "已在首页和“最新微博”的作者旁显示友人档案入口。"
          : "已停止在信息流显示友人档案；已保存的备注和标签不受影响。",
      description: "在作者旁显示小书签，已有档案时高亮，点击可查看和编辑。",
    });

    appendPreferenceToggle(enhancementPanel, {
      label: "记录网页版使用统计",
      key: USAGE_ENABLED_KEY,
      read: () => usageEnabledPreference,
      write: (next) => {
        usageEnabledPreference = next;
      },
      apply: (next) => {
        if (next) {
          const started = startUsageTracking(true);
          if (!started.ok) return false;
        } else {
          stopUsageTracking(true);
        }
        syncUsageCorner();
        return true;
      },
      recover: () => {
        stopUsageTracking(false);
        syncUsageCorner();
      },
      saveErrorText: "使用统计设置未能保存。",
      applyErrorText: "当前无法安全启动使用统计；设置未改变，也没有开始记录。",
      successText: (next) =>
        next
          ? "已开始在本浏览器记录网页版使用统计。"
          : "已停止记录；已有统计会保留到手动清空。",
      description: "仅在当前浏览器记录估算活跃时间和浏览数量。",
    });

    appendPreferenceToggle(enhancementPanel, {
      label: "在页面角落显示今日统计",
      key: USAGE_CORNER_KEY,
      suboption: true,
      read: () => usageCornerPreference,
      write: (next) => {
        usageCornerPreference = next;
      },
      apply: () => {
        syncUsageCorner();
      },
      recover: () => {
        syncUsageCorner();
      },
      saveErrorText: "角落统计设置未能保存。",
      applyErrorText: "角落统计设置未能应用。",
      deferredHint: () => usageCornerPreference && !usageEnabledPreference
        ? "开启使用统计后，页面角落才会显示今日统计。" : "",
      successText: (next) => next ? "已显示今日统计。" : "已隐藏角落统计。",
      description: "开启记录后，可在页面角落显示今日分钟数和浏览数量。",
    });

    const usageActions = createElement(
      "div",
      null,
      "wfr-actions wfr-compact-actions"
    );
    const usagePanelButton = createElement(
      "button",
      "查看微博计步器",
      "wfr-button"
    );
    usagePanelButton.type = "button";
    usagePanelButton.addEventListener("click", () =>
      showUsageStatistics(null, () => showPageSettings("enhancement", onBack))
    );
    usageActions.append(usagePanelButton);
    enhancementPanel.append(usageActions);

    cleanupPanel.append(createElement("h3", "侧栏"));
    const hotSearchInput = appendToggle(
      cleanupPanel,
      "隐藏微博热搜",
      HIDE_HOT_SEARCH_KEY,
      "hideHotSearch",
      "隐藏右侧热搜模块，可随时恢复。"
    );
    const suggestedPeopleInput = appendToggle(
      cleanupPanel,
      "隐藏「你可能感兴趣的人」",
      HIDE_SUGGESTED_PEOPLE_KEY,
      "hideSuggestedPeople"
    );
    appendToggle(
      cleanupPanel,
      "隐藏整个右侧栏",
      HIDE_RIGHT_SIDEBAR_KEY,
      "hideRightSidebar",
      "隐藏热搜、推荐、创作者中心等整个右侧区域。"
    );
    const pickActions = createElement("div", null, "wfr-actions");
    const pickButton = createElement("button", "选择要隐藏的模块", "wfr-button");
    pickButton.type = "button";
    pickButton.addEventListener("click", () =>
      startSidebarPicker((title) => showPageSettings("cleanup", onBack, title))
    );
    const pickHint = createElement("span", "显示右侧栏后即可点选卡片。", "wfr-muted");
    pickActions.append(pickButton, pickHint);
    const hiddenModules = createElement("details", null, "wfr-hidden-modules");
    const listSummary = createElement("summary");
    const hiddenList = createElement("div");
    hiddenModules.append(listSummary, hiddenList);
    cleanupPanel.append(pickActions, hiddenModules, status);

    async function restoreModule(title, button) {
      button.disabled = true;
      const saved = await setSidebarTitleHidden(title, false);
      if (!panelRoot?.contains(body)) return;
      if (!saved) {
        button.disabled = false;
        const wasUndo = button.parentNode === status;
        status.textContent = `未能恢复「${title}」，请重试。`;
        if (wasUndo) {
          status.append(button);
          button.focus();
        }
        return;
      }
      hotSearchInput.checked = pageCleanupPreferences.hideHotSearch;
      suggestedPeopleInput.checked = pageCleanupPreferences.hideSuggestedPeople;
      if (lastToggleFeedback) lastToggleFeedback.textContent = "";
      refreshToggleHints();
      refreshSidebarControls();
      status.textContent = pageCleanupPreferences.hideRightSidebar
        ? `已取消屏蔽「${title}」，恢复右侧栏后会显示。`
        : `已恢复「${title}」。`;
      if (!hiddenModules.hidden) listSummary.focus();
      else if (!pickButton.disabled) pickButton.focus();
      else hotSearchInput.focus();
    }

    function refreshSidebarControls() {
      pickButton.disabled = pageCleanupPreferences.hideRightSidebar;
      pickHint.hidden = !pickButton.disabled;
      const titles = hiddenSidebarTitles();
      if (pickedTitle && !titles.has(pickedTitle)) status.textContent = "";
      listSummary.textContent = `已隐藏模块（${titles.size}）`;
      hiddenModules.hidden = titles.size === 0;
      clearNode(hiddenList);
      for (const title of titles) {
        const row = createElement("div", null, "wfr-hidden-module");
        const restore = createElement("button", "恢复", "wfr-button");
        restore.type = "button";
        restore.setAttribute("aria-label", `恢复「${title}」`);
        restore.addEventListener("click", () => restoreModule(title, restore));
        row.append(createElement("span", title), restore);
        hiddenList.append(row);
      }
    }
    refreshSidebarControls();
    if (pickedTitle) {
      status.textContent = `已隐藏「${pickedTitle}」。`;
      const undo = createElement("button", "撤销", "wfr-button");
      undo.type = "button";
      undo.addEventListener("click", () => restoreModule(pickedTitle, undo));
      status.append(undo);
      undo.focus();
    }

    cleanupPanel.append(createElement("h3", "顶部导航"));
    appendToggle(
      cleanupPanel,
      "隐藏顶部推荐入口",
      HIDE_TOP_RECOMMEND_KEY,
      "hideTopRecommend"
    );
    appendToggle(
      cleanupPanel,
      "隐藏顶部视频入口",
      HIDE_TOP_VIDEO_KEY,
      "hideTopVideo"
    );
  }

  // A manual update that finished after its progress panel was left is
  // mentioned on its Home card until the user has looked at the outcome.
  function appendUnseenUpdateResult(section, actions, result, show) {
    if (result === null) return;
    section.append(
      createElement(
        "p",
        result.ok ? "上次手动更新已完成，结果还没有查看。" : "上次手动更新没有成功。",
        result.ok ? "wfr-success wfr-home-hint" : "wfr-error wfr-home-hint"
      )
    );
    const button = createElement("button", "查看结果", "wfr-button");
    button.type = "button";
    button.addEventListener("click", () => show());
    actions.append(button);
  }

  let toolkitHomePanelRoot = null;

  function refreshOpenToolkitHome() {
    if (
      panelRoot !== null &&
      panelRoot === toolkitHomePanelRoot &&
      !panelExitLocked &&
      !followerRemovalInFlight &&
      !panelHoldsUnsavedNote()
    ) {
      const body = panelRoot.querySelector(".wfr-body");
      const uidResult = determineCurrentUid();
      if (!body || !uidResult.ok) return showToolkitHome();
      const active = document.activeElement;
      const restoreFocus = body.contains(active);
      const scrollTop = body.scrollTop;
      clearNode(body);
      renderToolkitHome(body, uidResult);
      if (restoreFocus) {
        const replacement = collectFocusableControls(body).find(
          (node) => node.tagName === active.tagName && node.textContent === active.textContent
        );
        (replacement || panelRoot.querySelector(".wfr-panel")).focus({ preventScroll: true });
      }
      body.scrollTop = scrollTop;
    }
  }

  function createProjectLink(label, href, iconPath) {
    const link = createElement("a", null, "wfr-project-link");
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = label;
    link.setAttribute("aria-label", `${label}（在新标签页打开）`);
    const svgNamespace = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(svgNamespace, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svgNamespace, "path");
    path.setAttribute("d", iconPath);
    icon.append(path);
    link.append(icon);
    return link;
  }

  function createHomeShortcut(label, description, onOpen) {
    const section = createElement("section", null, "wfr-home-module wfr-home-shortcut");
    const heading = createElement("h3", null, "wfr-home-module-title");
    const button = createElement("button", label, "wfr-home-shortcut-button");
    button.type = "button";
    button.addEventListener("click", onOpen);
    heading.append(button);
    section.append(heading, description);
    return section;
  }

  function showToolkitHome() {
    const uidResult = determineCurrentUid();
    if (launcherStatusOwnerUid !== null && launcherStatusOwnerUid !== uidResult.uid) {
      setLauncherStatus(LAUNCHER_LABEL);
    }
    if (!uidResult.ok) {
      showFailure("Weibo Toolkit", uidResult, false);
      return;
    }
    const body = showPanel("Weibo Toolkit", false, true);
    if (panelRoot === null || !panelRoot.contains(body)) return;
    toolkitHomePanelRoot = panelRoot;
    renderToolkitHome(body, uidResult);
  }

  function renderToolkitHome(body, uidResult) {
    // Keep the restore controls available even if a snapshot cannot be read.
    const loaded = loadState(uidResult.uid);
    body.classList.add("wfr-home");
    const grid = createElement("div", null, "wfr-home-grid");
    body.append(grid);

    const radarRunning =
      manualRadarRun !== null && manualRadarRun.ownerUid === uidResult.uid;
    const followerRunning =
      manualFollowerRun !== null && manualFollowerRun.ownerUid === uidResult.uid;
    const allRunning =
      manualAllRun !== null && manualAllRun.ownerUid === uidResult.uid;
    const autoRadarRunning = updateRunning && automaticUpdateOwnerUid === uidResult.uid;
    const autoFollowerRunning = followerUpdateRunning && automaticUpdateOwnerUid === uidResult.uid;
    const anyTaskBusy = anyRelationshipTaskBusy();

    const allSection = createElement(
      "section",
      null,
      "wfr-home-module wfr-home-all-update"
    );
    const allTitle = createElement("h3", "关注与粉丝", "wfr-home-module-title");
    const allActions = createElement("div", null, "wfr-actions");
    const allUpdateButton = createElement(
      "button",
      allRunning ? "查看进度" : "一键全部更新",
      "wfr-button wfr-primary"
    );
    allUpdateButton.type = "button";
    if (!allRunning && anyTaskBusy) {
      allUpdateButton.disabled = true;
    }
    allUpdateButton.addEventListener("click", () => {
      if (allRunning && manualAllRun === null) {
        const result = takeUnseenAllResult(uidResult.uid);
        if (result !== null) showAllUpdateResult(result);
        else showToolkitHome();
        return;
      }
      void updateAllNow();
    });
    allActions.append(allUpdateButton);
    allSection.append(
      allTitle,
      createElement(
        "p",
        allRunning
          ? "正在按顺序更新关系雷达与粉丝快照…"
          : "依次更新可见关注列表和粉丝快照。",
        "wfr-muted wfr-home-description"
      ),
      allActions
    );
    appendUnseenUpdateResult(
      allSection,
      allActions,
      unseenManualAllResult !== null &&
        unseenManualAllResult.ownerUid === uidResult.uid
        ? unseenManualAllResult.result
        : null,
      () => {
        const result = takeUnseenAllResult(uidResult.uid);
        if (result !== null) showAllUpdateResult(result);
        else showToolkitHome();
      }
    );
    const lastUpdate = lastManualUpdateByOwner.get(uidResult.uid);
    if (lastUpdate && ![unseenManualAllResult, unseenManualRadarResult, unseenManualFollowerResult]
      .some((unseen) => unseen?.result === lastUpdate.result)) {
      const replay = createElement("button", "回看上次手动更新", "wfr-button");
      replay.type = "button";
      replay.addEventListener("click", () => lastManualUpdateByOwner.get(uidResult.uid).open());
      allActions.append(replay);
    }
    grid.append(allSection);

    const radarSection = createElement("section", null, "wfr-home-module");
    grid.append(radarSection);
    radarSection.append(createElement("h3", "关系雷达", "wfr-home-module-title"));
    if (!loaded.ok) {
      radarSection.append(
        createElement(
          "p",
          "关系雷达本地数据无法读取。可用下方的“恢复备份”以备份内容替换。",
          "wfr-error"
        )
      );
    } else {
      const snapshot = loaded.state.latestSnapshot;
      const unread = countUnreadEvents(loaded.state.events);
      showUnreadBadge(unread);
      addLine(
        radarSection,
        "上次成功更新",
        snapshot ? formatTime(snapshot.capturedAt) : "尚未建立快照"
      ).classList.add("wfr-home-time");
      addLine(radarSection, "API 可见关注", snapshot ? snapshot.visibleCount : "—");
      const unreadValue = addLine(radarSection, "未读事件", unread > 0 ? "" : 0);
      if (unread > 0) {
        const unreadButton = createElement("button", String(unread), "wfr-unread-link");
        unreadButton.type = "button";
        unreadButton.setAttribute("aria-label", `查看 ${unread} 条未读关系事件`);
        unreadButton.addEventListener("click", () => viewEvents(true));
        unreadValue.append(unreadButton);
      }
      if (!snapshot) {
        radarSection.append(
          createElement("p", "首次更新建立基线，下次开始记录变化。", "wfr-muted wfr-home-hint")
        );
      } else if (loaded.state.events.length >= 2000) {
        radarSection.append(
          createElement("p", "本地已累计较多事件记录，建议定期导出备份。", "wfr-muted wfr-home-hint")
        );
      }
    }

    if (autoRadarRunning) {
      radarSection.append(
        createElement("p", "后台自动更新正在进行…", "wfr-muted wfr-home-hint")
      );
    }
    const actions = createElement("div", null, "wfr-actions");
    const updateButton = createElement(
      "button",
      radarRunning ? "查看进度" : autoRadarRunning ? "自动更新中…" : "立即更新",
      "wfr-button"
    );
    if (!radarRunning && anyTaskBusy) {
      updateButton.disabled = true;
    }
    const eventsButton = createElement("button", "查看事件", "wfr-button wfr-home-text-button");
    const overviewButton = createElement("button", "关系概览", "wfr-button wfr-home-text-button");
    const statusButton = createElement("button", "查看状态", "wfr-button wfr-home-text-button");
    const exportButton = createElement("button", "导出备份", "wfr-button");
    const restoreButton = createElement("button", "恢复备份", "wfr-button");
    const autoSettingsButton = createElement(
      "button",
      "自动更新与外观",
      "wfr-button"
    );
    for (const button of [
      updateButton,
      eventsButton,
      overviewButton,
      statusButton,
      exportButton,
      restoreButton,
      autoSettingsButton,
    ]) {
      button.type = "button";
    }
    updateButton.addEventListener("click", () => {
      // This Home was drawn while a scan ran. If that scan has ended since, the
      // button leads to its outcome; it must not quietly start another scan.
      if (radarRunning && manualRadarRun === null) {
        const result = takeUnseenRadarResult(uidResult.uid);
        if (result !== null) showRadarUpdateResult(result);
        else showToolkitHome();
        return;
      }
      void updateNow();
    });
    eventsButton.addEventListener("click", viewEvents);
    overviewButton.addEventListener("click", showRelationshipOverview);
    statusButton.addEventListener("click", viewStatus);
    exportButton.addEventListener("click", exportBackup);
    restoreButton.addEventListener("click", () => void restoreBackup());
    autoSettingsButton.addEventListener("click", () => showAutoUpdateSettings());
    actions.append(
      updateButton,
      eventsButton,
      overviewButton,
      statusButton
    );
    appendUnseenUpdateResult(
      radarSection,
      actions,
      unseenManualRadarResult !== null &&
        unseenManualRadarResult.ownerUid === uidResult.uid
        ? unseenManualRadarResult.result
        : null,
      () => {
        const result = takeUnseenRadarResult(uidResult.uid);
        if (result !== null) showRadarUpdateResult(result);
        else showToolkitHome();
      }
    );
    radarSection.append(actions);

    const followerSection = createElement("section", null, "wfr-home-module");
    grid.append(followerSection);
    followerSection.append(createElement("h3", "粉丝变化", "wfr-home-module-title"));
    const followerLoaded = loadFollowerState(uidResult.uid);
    if (!followerLoaded.ok) {
      followerSection.append(
        createElement(
          "p",
          "粉丝快照本地状态无法读取。",
          "wfr-error"
        )
      );
    } else {
      const followerSnapshot = followerLoaded.state.latestSnapshot;
      addLine(
        followerSection,
        "上次成功更新",
        followerSnapshot ? formatTime(followerSnapshot.capturedAt) : "尚未建立快照"
      ).classList.add("wfr-home-time");
      addLine(
        followerSection,
        "API 可见粉丝",
        followerSnapshot ? followerSnapshot.uniqueRecordCount : "—"
      );
      addLine(followerSection, "变化事件", followerLoaded.state.events.length);
      appendFollowerVisibilityNote(followerSection, followerSnapshot);
      if (followerLoaded.state.events.length >= 2000) {
        followerSection.append(
          createElement("p", "本地已累计较多事件记录，建议定期导出备份。", "wfr-muted wfr-home-hint")
        );
      }
    }
    if (autoFollowerRunning) {
      followerSection.append(
        createElement("p", "后台自动更新正在进行…", "wfr-muted wfr-home-hint")
      );
    }
    const followerActions = createElement("div", null, "wfr-actions");
    const followerUpdateButton = createElement(
      "button",
      followerRunning
        ? "查看进度"
        : autoFollowerRunning
          ? "自动更新中…"
          : "更新粉丝快照",
      "wfr-button"
    );
    if (!followerRunning && anyTaskBusy) {
      followerUpdateButton.disabled = true;
    }
    const followerEventsButton = createElement(
      "button",
      "查看粉丝变化",
      "wfr-button wfr-home-text-button"
    );
    const followerHygieneButton = createElement(
      "button",
      "粉丝体检",
      "wfr-button wfr-home-text-button"
    );
    followerUpdateButton.type = "button";
    followerEventsButton.type = "button";
    followerHygieneButton.type = "button";
    followerUpdateButton.addEventListener("click", () => {
      if (followerRunning && manualFollowerRun === null) {
        const result = takeUnseenFollowerResult(uidResult.uid);
        if (result !== null) showFollowerUpdateResult(result);
        else showToolkitHome();
        return;
      }
      void updateFollowersNow();
    });
    followerEventsButton.addEventListener("click", () => viewFollowerEvents());
    followerHygieneButton.addEventListener("click", () => showFollowerHygiene());
    followerActions.append(
      followerUpdateButton,
      followerEventsButton,
      followerHygieneButton
    );
    appendUnseenUpdateResult(
      followerSection,
      followerActions,
      unseenManualFollowerResult !== null &&
        unseenManualFollowerResult.ownerUid === uidResult.uid
        ? unseenManualFollowerResult.result
        : null,
      () => {
        const result = takeUnseenFollowerResult(uidResult.uid);
        if (result !== null) showFollowerUpdateResult(result);
        else showToolkitHome();
      }
    );
    followerSection.append(followerActions);

    // Always reachable from Home, whatever the profile-page option is set to.
    const friendNotesLoaded = loadFriendNotesState(uidResult.uid);
    const notesSummary = friendNotesLoaded.ok
      ? createElement("p", `已保存 ${Object.keys(friendNotesLoaded.state.notes).length} 份档案 · 私人备注与标签`, "wfr-muted wfr-home-description")
      : createElement("p", "友人档案本地数据无法读取。", "wfr-error wfr-home-description");
    grid.append(
      createHomeShortcut("友人档案", notesSummary, () => showFriendNotesManager()),
      createHomeShortcut(
        "浏览体验",
        createElement("p", "信息流、主页增强与页面净化", "wfr-muted wfr-home-description"),
        () => showPageSettings()
      )
    );

    const tools = createElement("section", null, "wfr-home-tools");
    tools.append(createElement("h3", "备份与设置", "wfr-home-module-title"));
    const toolActions = createElement("div", null, "wfr-actions");
    toolActions.append(exportButton, restoreButton, autoSettingsButton);
    tools.append(toolActions);
    body.append(tools);

    const footer = createElement("footer", null, "wfr-home-footer");
    // GitHub and Greasy Fork marks from Simple Icons (CC0).
    footer.append(
      createProjectLink(
        "GitHub 项目主页",
        "https://github.com/Berunkasuteru/weibo-toolkit",
        "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
      ),
      createProjectLink(
        "Greasy Fork 脚本主页",
        "https://greasyfork.org/scripts/591269-weibo-toolkit-friend-radar",
        "M5.89 2.227a.28.28 0 0 1 .266.076l5.063 5.062c.54.54.509 1.652-.031 2.192l8.771 8.77c1.356 1.355-.36 3.097-1.73 1.728l-8.772-8.77c-.54.54-1.651.571-2.191.031l-5.063-5.06c-.304-.304.304-.911.608-.608l3.714 3.713L7.59 8.297 3.875 4.582c-.304-.304.304-.911.607-.607l3.715 3.714 1.067-1.066L5.549 2.91c-.228-.228.057-.626.342-.683ZM12 0C5.374 0 0 5.375 0 12s5.374 12 12 12c6.625 0 12-5.375 12-12S18.625 0 12 0Z"
      )
    );
    if (bundledReleaseVersionsThrough(APP_VERSION).length > 0) {
      const changelogButton = createElement(
        "button",
        `v${APP_VERSION} · 更新记录`,
        "wfr-button wfr-changelog-link"
      );
      changelogButton.type = "button";
      changelogButton.addEventListener("click", () => {
        showUpdateHistory(APP_VERSION);
      });
      footer.append(changelogButton);
    }
    body.append(footer);
  }

  // Toolkit-only appearance preference: it changes nothing but Toolkit styling.
  function buildAppearanceControl() {
    const row = createElement("label", "外观：", "wfr-row");
    const select = createElement("select", null, "wfr-select");
    select.setAttribute("aria-label", "外观");
    for (const [value, text] of THEME_CHOICES) {
      const option = createElement("option", text);
      option.value = value;
      option.selected = value === currentTheme;
      select.append(option);
    }
    select.value = currentTheme;
    select.addEventListener("change", () => {
      const chosen = normalizeTheme(select.value);
      const saved = saveTheme(chosen);
      if (!saved.ok) {
        select.value = currentTheme;
        showFailure("外观设置", saved);
        return;
      }
      currentTheme = chosen;
      applyTheme();
    });
    row.append(select);
    return row;
  }

  function installToolkitLauncher() {
    if (!document.body) return;
    const button = createElement(
      "button",
      null,
      "wfr-button wfr-toolkit-launcher wfr-root"
    );
    button.type = "button";
    button.setAttribute("aria-label", LAUNCHER_LABEL);
    applyThemeToRoot(button);
    launcherLabel = createElement("span", LAUNCHER_LABEL, "wfr-launcher-label");
    launcherBadge = createElement("span", "", "wfr-launcher-badge");
    launcherBadge.hidden = true;
    button.append(launcherLabel, launcherBadge);
    button.addEventListener("click", showToolkitHome);
    const stack = createElement("div", null, "wfr-launcher-stack");
    stack.append(button);
    document.body.append(stack);
    launcherButton = button;
    refreshUnreadBadge();
  }

  // Every Toolkit colour is a custom property carried by the Toolkit roots, so a
  // theme is selected purely by which token block wins on `.wfr-root`.
  const LIGHT_THEME_TOKENS =
    "color-scheme: light; --wfr-overlay-bg: rgba(24,27,30,.44); --wfr-panel-bg: #faf9f6; --wfr-panel-text: #1f2328; --wfr-panel-shadow: 0 12px 36px rgba(15,20,26,.14); --wfr-border: #e1dfd8; --wfr-control-border: #83857e; --wfr-button-bg: #fffefd; --wfr-button-text: #262a30; --wfr-button-hover: #f0eee8; --wfr-primary-bg: #23272e; --wfr-primary-text: #faf9f6; --wfr-primary-hover: #363c46; --wfr-accent: #3d6b5e; --wfr-danger-bg: #a53f37; --wfr-danger-text: #fff; --wfr-danger-border: #96382f; --wfr-danger-hover-bg: #89332c; --wfr-success: #2b6349; --wfr-error: #a13832; --wfr-muted: #656963; --wfr-field-bg: #fffefd; --wfr-field-text: #1f2328; --wfr-card-bg: #f3f1ec; --wfr-launcher-bg: #faf9f6; --wfr-launcher-text: #262a30; --wfr-launcher-border: #cfcdc5; --wfr-launcher-hover-bg: #f0eee8; --wfr-launcher-hover-border: #8c948e; --wfr-badge-bg: #a53f37; --wfr-badge-text: #fff;";

  const DARK_THEME_TOKENS =
    "color-scheme: dark; --wfr-overlay-bg: rgba(8,10,12,.68); --wfr-panel-bg: #191b1f; --wfr-panel-text: #ece9e1; --wfr-panel-shadow: 0 12px 36px rgba(0,0,0,.42); --wfr-border: #2f333a; --wfr-control-border: #777e89; --wfr-button-bg: #23262b; --wfr-button-text: #ece9e1; --wfr-button-hover: #2d3138; --wfr-primary-bg: #ece9e1; --wfr-primary-text: #191b1f; --wfr-primary-hover: #ffffff; --wfr-accent: #8ec5b2; --wfr-danger-bg: #923b35; --wfr-danger-text: #fff; --wfr-danger-border: #b85449; --wfr-danger-hover-bg: #aa453c; --wfr-success: #8cc9a8; --wfr-error: #f1a69d; --wfr-muted: #9ea3ae; --wfr-field-bg: #141619; --wfr-field-text: #ece9e1; --wfr-card-bg: #202328; --wfr-launcher-bg: #191b1f; --wfr-launcher-text: #ece9e1; --wfr-launcher-border: #414750; --wfr-launcher-hover-bg: #262a30; --wfr-launcher-hover-border: #78808c; --wfr-badge-bg: #d97b70; --wfr-badge-text: #211715;";

  function installStyles() {
    const style = createElement("style");
    style.textContent = `
      .wfr-root { ${LIGHT_THEME_TOKENS} --wfr-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif; --wfr-mono: "SFMono-Regular", "JetBrains Mono", Consolas, "Liberation Mono", ui-monospace, monospace; --wfr-radius-s: 6px; --wfr-radius-m: 8px; --wfr-radius-l: 12px; }
      .wfr-root.wfr-theme-dark { ${DARK_THEME_TOKENS} }
      @media (prefers-color-scheme: dark) {
        .wfr-root.wfr-theme-system { ${DARK_THEME_TOKENS} }
      }
      .wfr-overlay { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; background: var(--wfr-overlay-bg); padding: 32px; overflow: auto; box-sizing: border-box; }
      .wfr-panel { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; max-width: 840px; max-height: calc(100vh - 64px); min-width: 0; margin: 0 auto; overflow: hidden; border: 1px solid var(--wfr-border); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); border-radius: var(--wfr-radius-l); box-shadow: var(--wfr-panel-shadow); font: 14px/1.6 var(--wfr-sans); }
      .wfr-panel:focus { outline: none; }
      .wfr-panel-fixed { align-self: start; min-height: min(640px, calc(100vh - 64px)); }
      .wfr-header { flex: 0 0 auto; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 16px; padding: 16px 24px; border-bottom: 1px solid var(--wfr-border); background: var(--wfr-panel-bg); }
      .wfr-header-with-back { grid-template-columns: minmax(max-content, 6em) minmax(0, 1fr) minmax(max-content, 6em); }
      .wfr-header h2 { min-width: 0; max-height: 25vh; overflow: auto; margin: 0; font-size: 16px; font-weight: 600; line-height: 1.45; letter-spacing: -.02em; overflow-wrap: anywhere; }
      .wfr-header-with-back h2 { text-align: center; }
      .wfr-header > .wfr-button:first-child { justify-self: start; white-space: nowrap; }
      .wfr-header > .wfr-button:last-child { justify-self: end; }
      .wfr-body { flex: 1 1 auto; min-height: 0; padding: 24px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--wfr-control-border) transparent; }
      .wfr-row { margin: 8px 0; overflow-wrap: anywhere; }
      label.wfr-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .wfr-kv-group { margin: 12px 0; padding: 2px 14px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-kv { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin: 0; padding: 8px 0; }
      .wfr-kv + .wfr-kv { border-top: 1px solid var(--wfr-border); }
      .wfr-kv > strong { flex: 0 0 auto; color: var(--wfr-muted); font-weight: 400; }
      .wfr-kv > .wfr-value { min-width: 0; text-align: right; }
      .wfr-event .wfr-kv-group, .wfr-home-module .wfr-kv-group { margin: 0; padding: 0; border: 0; background: transparent; }
      .wfr-event .wfr-kv { display: grid; grid-template-columns: 4.5em minmax(0, 1fr); gap: 10px; margin: 3px 0; padding: 0; border-top: 0; }
      .wfr-event .wfr-kv > .wfr-value { text-align: left; }
      .wfr-body > .wfr-kv-group { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(185px, 100%), 1fr)); gap: 8px; padding: 0; border: 0; background: transparent; }
      .wfr-body > .wfr-kv-group > .wfr-kv { flex-direction: column; align-items: flex-start; justify-content: space-between; gap: 4px; padding: 11px 14px 12px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-body > .wfr-kv-group > .wfr-kv > strong { flex: 0 1 auto; font-size: 12px; line-height: 1.45; }
      .wfr-body > .wfr-kv-group > .wfr-kv > .wfr-value { font-size: 16px; font-weight: 600; line-height: 1.4; text-align: left; overflow-wrap: anywhere; }
      .wfr-failure-code { margin: -4px 0 12px; font: 12px/1.6 var(--wfr-mono); overflow-wrap: anywhere; }
      .wfr-progress { position: relative; height: 16px; margin: 12px 0; overflow: hidden; background: radial-gradient(circle, var(--wfr-muted) 1.5px, transparent 2px) 0 50% / 14px 100% repeat-x; }
      .wfr-progress::after { content: ""; position: absolute; top: 0; bottom: 0; left: 0; right: calc(100% - 8px); background: var(--wfr-panel-bg); animation: wfr-pac-eaten 5s linear infinite; }
      .wfr-progress::before { content: ""; position: absolute; z-index: 1; top: 0; left: 0; width: 16px; height: 16px; border-radius: 50%; background: #e8b004; clip-path: polygon(0 0, 100% 0, 100% 18%, 50% 50%, 100% 82%, 100% 100%, 0 100%); animation: wfr-pac-run 5s linear infinite, wfr-pac-chomp .26s ease-in-out infinite alternate; }
      @keyframes wfr-pac-run { 0% { left: 0; transform: scaleX(1); } 50% { left: calc(100% - 16px); transform: scaleX(1); } 50.01% { left: calc(100% - 16px); transform: scaleX(-1); } 100% { left: 0; transform: scaleX(-1); } }
      @keyframes wfr-pac-chomp { from { clip-path: polygon(0 0, 100% 0, 100% 18%, 50% 50%, 100% 82%, 100% 100%, 0 100%); } to { clip-path: polygon(0 0, 100% 0, 100% 50%, 50% 50%, 100% 50%, 100% 100%, 0 100%); } }
      @keyframes wfr-pac-eaten { 0% { left: 0; right: calc(100% - 8px); } 50% { left: 0; right: 8px; } 50.01% { left: calc(100% - 8px); right: 0; } 100% { left: 8px; right: 0; } }
      .wfr-empty { margin: 14px 0; padding: 38px 16px; border: 1px dashed var(--wfr-control-border); border-radius: var(--wfr-radius-m); text-align: center; }
      .wfr-value { font-variant-numeric: tabular-nums; }
      .wfr-button { appearance: none; box-sizing: border-box; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-button-bg); color: var(--wfr-button-text); padding: 7px 12px; font: inherit; font-size: 13px; font-weight: 500; line-height: 1.45; cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease; }
      .wfr-button:not([hidden]) { display: inline-flex; align-items: center; justify-content: center; max-width: 100%; text-align: center; overflow-wrap: anywhere; }
      .wfr-button:hover:enabled { background: var(--wfr-button-hover); border-color: var(--wfr-muted); }
      .wfr-root :is(button, input, select, textarea, a, summary):focus-visible { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-hygiene-input[aria-invalid="true"] { border-color: var(--wfr-error); }
      .wfr-root .wfr-confirm-list:focus-visible, .wfr-root .wfr-empty:focus-visible { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-button:disabled { opacity: .55; cursor: default; }
      .wfr-primary { margin: 10px 0 14px; background: var(--wfr-primary-bg); border-color: var(--wfr-primary-bg); color: var(--wfr-primary-text); }
      .wfr-primary:hover:enabled { background: var(--wfr-primary-hover); border-color: var(--wfr-primary-hover); }
      .wfr-danger { background: var(--wfr-danger-bg); border-color: var(--wfr-danger-border); color: var(--wfr-danger-text); font-weight: 600; }
      .wfr-danger:hover:enabled, .wfr-danger:focus-visible { background: var(--wfr-danger-hover-bg); border-color: var(--wfr-danger-hover-bg); }
      .wfr-success { color: var(--wfr-success); font-weight: 500; }
      .wfr-success:empty { display: none; }
      .wfr-error { color: var(--wfr-error); font-weight: 500; }
      .wfr-body > .wfr-success, .wfr-body > .wfr-error { margin: 0 0 12px; padding: 9px 12px; border-left: 3px solid currentColor; border-radius: var(--wfr-radius-s); background: color-mix(in srgb, currentColor 8%, transparent); }
      .wfr-muted { color: var(--wfr-muted); }
      .wfr-search { width: 100%; box-sizing: border-box; margin-top: 12px; padding: 9px 12px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-search::placeholder { color: var(--wfr-muted); opacity: 1; }
      .wfr-filter-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin-top: 10px; }
      .wfr-filter-row[hidden] { display: none; }
      .wfr-card-note-summary { margin: 8px 0 0; padding: 6px 10px; border-left: 2px solid var(--wfr-accent); border-radius: var(--wfr-radius-s); background: var(--wfr-panel-bg); }
      .wfr-card-note-summary .wfr-note-tags { margin: 0 0 4px; }
      .wfr-card-note-summary .wfr-note-tags:last-child { margin-bottom: 0; }
      .wfr-card-note-text { -webkit-line-clamp: 2; margin: 0; font-size: 13px; }
      .wfr-select { max-width: 100%; padding: 7px 10px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-toggle { display: flex; align-items: center; gap: 8px; }
      .wfr-browse-tabs { display: flex; flex-wrap: wrap; box-sizing: border-box; gap: 4px; width: fit-content; max-width: 100%; margin: 0 0 20px; padding: 4px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-browse-tab { appearance: none; border: 1px solid transparent; border-radius: var(--wfr-radius-s); background: transparent; color: var(--wfr-muted); padding: 6px 15px; font: inherit; font-weight: 500; cursor: pointer; }
      .wfr-browse-tab:hover { color: var(--wfr-button-text); background: var(--wfr-card-bg); }
      .wfr-browse-tab[aria-selected="true"] { color: var(--wfr-button-text); font-weight: 600; border-color: var(--wfr-border); background: var(--wfr-panel-bg); }
      .wfr-browse-tab:focus-visible { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-browse-panel { padding-top: 2px; }
      .wfr-browse-panel[hidden] { display: none; }
      label.wfr-setting-label { display: grid; grid-template-columns: 15px minmax(0, 1fr); margin-block: 16px 5px; font-weight: 500; }
      .wfr-setting-description { margin: 0 0 16px; padding-left: 23px; font-size: 13px; line-height: 1.65; }
      .wfr-setting-feedback { margin: 0 0 4px; padding-left: 23px; font-size: 13px; line-height: 1.5; }
      .wfr-setting-feedback:empty, .wfr-setting-description:empty { display: none; }
      .wfr-suboption { margin-left: 22px; }
      .wfr-suboption-description { margin-left: 22px; }
      .wfr-browse-status { margin: 8px 0 12px; }
      .wfr-browse-status:empty { display: none; }
      .wfr-hidden-modules { margin: 12px 0; }
      .wfr-hidden-modules summary { cursor: pointer; }
      .wfr-hidden-module { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 5px 0; }
      .wfr-hidden-module span { overflow-wrap: anywhere; }
      .wfr-sidebar-picker { position: fixed; z-index: 2147483647; left: 50%; bottom: 20px; transform: translateX(-50%); display: flex; flex-wrap: wrap; width: max-content; max-width: calc(100vw - 32px); box-sizing: border-box; align-items: center; gap: 8px; padding: 12px 16px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); box-shadow: var(--wfr-panel-shadow); font: 14px/1.5 var(--wfr-sans); }
      .wfr-sidebar-picker select { max-width: 100%; }
      #__sidebar [data-wfr-sidebar-hidden] { display: none !important; }
      #__sidebar [data-wfr-sidebar-pickable] { outline: 2px dashed #e38715 !important; outline-offset: -2px; }
      #__sidebar [data-wfr-sidebar-pickable]:is(:hover, :focus-within) { outline-style: solid !important; }
      #__sidebar [data-wfr-sidebar-pickable], #__sidebar [data-wfr-sidebar-pickable] * { cursor: crosshair !important; }
      .wfr-event-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin-top: 14px; }
      .wfr-event-list[hidden] { display: none; }
      .wfr-event { min-width: 0; overflow-wrap: anywhere; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); padding: 14px 16px; background: var(--wfr-card-bg); transition: border-color 120ms ease; }
      .wfr-event:hover { border-color: var(--wfr-control-border); }
      .wfr-event h3 { margin: 0 0 6px; font-size: 14px; font-weight: 600; }
      .wfr-event-unread { border-left-color: var(--wfr-accent); box-shadow: inset 2px 0 var(--wfr-accent); }
      .wfr-event-unread > h3::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 7px; border-radius: 999px; background: var(--wfr-accent); vertical-align: middle; }
      .wfr-root input[type="checkbox"], .wfr-root input[type="radio"] { flex: 0 0 auto; accent-color: var(--wfr-accent); width: 15px; height: 15px; margin: 0; }
      .wfr-hygiene-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); gap: 12px 16px; margin-top: 12px; padding: 16px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-hygiene-controls[hidden] { display: none; }
      .wfr-hygiene-controls .wfr-hygiene-group, .wfr-hygiene-controls .wfr-actions { grid-column: 1 / -1; }
      .wfr-hygiene-controls .wfr-actions { margin-top: 2px; }
      .wfr-hygiene-group-label { font-weight: 600; }
      .wfr-hygiene-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 5px; }
      .wfr-hygiene-presets .wfr-select { flex: 1 1 160px; min-width: 0; }
      .wfr-hygiene-presets .wfr-hygiene-input { flex: 1 1 120px; width: auto; min-width: 0; }
      .wfr-hygiene-preset-status { margin: 6px 0 0; }
      .wfr-hygiene-preset-status:empty { display: none; }
      .wfr-hygiene-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(116px, 1fr)); gap: 6px 12px; margin-top: 5px; }
      .wfr-hygiene-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; }
      .wfr-hygiene-bar[hidden] { display: none; }
      .wfr-hygiene-bar .wfr-actions { margin-top: 0; }
      .wfr-hygiene-filter-summary { flex: 1 1 220px; overflow-wrap: anywhere; }
      .wfr-hygiene-summary { margin: 8px 0 2px; }
      .wfr-hygiene-control { display: flex; flex-direction: column; align-items: stretch; gap: 5px; }
      .wfr-hygiene-check { display: flex; align-items: center; gap: 8px; }
      .wfr-hygiene-input { width: 100%; max-width: none; box-sizing: border-box; padding: 7px 10px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-event-list .wfr-event { padding: 10px 13px; }
      .wfr-hygiene-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
      .wfr-hygiene-head .wfr-hygiene-check { flex: 0 0 auto; }
      .wfr-hygiene-head .wfr-hygiene-check span { font-size: 13px; color: var(--wfr-muted); }
      .wfr-hygiene-name { flex: 1 1 auto; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
      .wfr-hygiene-uid { flex: 0 0 auto; color: var(--wfr-muted); font: 12px/1.6 var(--wfr-mono); }
      .wfr-hygiene-line { margin: 5px 0 0; overflow-wrap: anywhere; }
      .wfr-hygiene-protected { color: var(--wfr-accent); font-size: 12px; }
      .wfr-hygiene-facts { font-size: 13px; }
      .wfr-event .wfr-actions { margin-top: 9px; }
      .wfr-removal-confirm { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); }
      .wfr-batch-panel { margin-top: 10px; }
      .wfr-selection-bar { position: sticky; bottom: 0; z-index: 1; display: flex; flex-direction: column; gap: 6px; margin-top: 14px; padding: 9px 11px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); }
      .wfr-body.wfr-body-flush { padding-bottom: 0; }
      .wfr-body-flush > .wfr-event-list { margin-bottom: 24px; }
      .wfr-body-flush > .wfr-selection-bar { margin: 0 -24px; padding: 12px 24px; border-width: 1px 0 0; border-radius: 0; }
      .wfr-selection-bar[hidden], .wfr-selection-row[hidden] { display: none; }
      .wfr-selection-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .wfr-selection-count { font-weight: 600; }
      .wfr-selection-bar .wfr-muted { margin: 0; overflow-wrap: anywhere; }
      .wfr-selection-bar .wfr-muted:empty { display: none; }
      .wfr-selection-row .wfr-button:first-child + .wfr-selection-count { margin-right: auto; }
      .wfr-confirm-list { overflow-wrap: anywhere; max-height: 190px; overflow-y: auto; margin: 6px 0 10px; padding: 6px 8px 6px 26px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); }
      .wfr-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }
      .wfr-actions[hidden] { display: none; }
      .wfr-scan-details { margin: 12px 0; }
      .wfr-scan-details > summary { width: fit-content; color: var(--wfr-muted); cursor: pointer; }
      .wfr-empty > p { margin: 0 0 10px; }
      .wfr-actions .wfr-primary { margin: 0; }
      .wfr-compact-actions { margin-top: 6px; }
      .wfr-body h3 { margin: 18px 0 6px; font-size: 15px; font-weight: 600; }
      .wfr-body h3:first-child { margin-top: 0; }
      .wfr-body > h3:not(:first-child) { margin-top: 26px; padding-top: 22px; border-top: 1px solid var(--wfr-border); }
      .wfr-home { padding-top: 20px; padding-bottom: 18px; }
      .wfr-home-description { margin: 0; font-size: 13px; line-height: 1.55; }
      .wfr-home-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
      .wfr-home-module { display: flex; flex-direction: column; min-width: 0; padding: 16px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-l); background: var(--wfr-card-bg); transition: border-color 120ms ease; }
      .wfr-home .wfr-home-module-title { margin: 0 0 8px; font-size: 15px; font-weight: 600; line-height: 1.45; }
      .wfr-home-module .wfr-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 2px 0; padding: 0; border-top: 0; }
      .wfr-home-module .wfr-row strong { flex: 0 0 auto; color: var(--wfr-muted); font-size: 13px; font-weight: 400; }
      .wfr-home-module .wfr-value { min-width: 0; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
      .wfr-home-module .wfr-home-time { color: var(--wfr-muted); font-size: 13px; font-weight: 400; }
      .wfr-unread-link { min-width: 24px; min-height: 24px; border: 0; padding: 0 2px; background: transparent; color: var(--wfr-accent); font: inherit; text-align: right; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
      .wfr-update-changes { list-style: none; margin: 0 0 12px; padding: 0; }
      .wfr-update-changes li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 10px; padding: 8px 0; border-bottom: 1px solid var(--wfr-border); overflow-wrap: anywhere; }
      .wfr-update-changes li > span { margin-inline-start: auto; }
      .wfr-change-account { color: var(--wfr-panel-text); font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
      .wfr-home-hint, .wfr-home-module > p.wfr-muted:not(.wfr-home-description) { margin: 7px 0 0; font-size: 13px; line-height: 1.5; }
      .wfr-home-module > .wfr-actions { margin-top: auto; padding-top: 12px; gap: 4px; }
      .wfr-home-module .wfr-button { padding: 6px 10px; font-size: 13px; }
      .wfr-home-module .wfr-home-text-button { padding-inline: 7px; border-color: transparent; background: transparent; }
      .wfr-home-text-button:hover:enabled { border-color: transparent; background: var(--wfr-button-hover); color: var(--wfr-accent); }
      .wfr-home-all-update { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 3px 16px; background: color-mix(in srgb, var(--wfr-accent) 5%, var(--wfr-card-bg)); }
      .wfr-home .wfr-home-all-update > h3, .wfr-home .wfr-home-shortcut > h3 { margin: 0; }
      .wfr-home-all-update > .wfr-actions { grid-column: 2; grid-row: 1 / span 2; justify-content: flex-end; margin: 0; padding: 0; gap: 6px; }
      .wfr-home-all-update > .wfr-home-hint { grid-column: 1 / -1; }
      .wfr-home-all-update .wfr-primary { padding: 7px 14px; font-weight: 600; }
      .wfr-home-shortcut { position: relative; gap: 4px; }
      .wfr-home-shortcut:hover, .wfr-home-shortcut:focus-within { border-color: var(--wfr-control-border); }
      .wfr-home-shortcut-button { appearance: none; position: static; display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; border: 0; padding: 0; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
      .wfr-home-shortcut-button::before { content: ""; position: absolute; inset: 0; border-radius: var(--wfr-radius-l); }
      .wfr-home-shortcut-button::after { content: ""; width: 7px; height: 7px; margin-inline-end: 3px; border-top: 1.5px solid; border-right: 1.5px solid; color: var(--wfr-muted); transform: rotate(45deg); }
      .wfr-home-shortcut-button:hover, .wfr-home-shortcut-button:focus-visible { color: var(--wfr-accent); }
      .wfr-home .wfr-home-shortcut-button:focus-visible { outline: none; }
      .wfr-home-shortcut-button:focus-visible::before { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-home-tools { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--wfr-border); }
      .wfr-home-tools .wfr-actions { margin-top: 0; }
      .wfr-home-tools .wfr-button { background: transparent; border-color: var(--wfr-border); }
      .wfr-home-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 12px; }
      .wfr-project-link { display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: var(--wfr-radius-s); color: var(--wfr-muted); }
      .wfr-project-link:hover, .wfr-project-link:focus-visible { color: var(--wfr-panel-text); background: var(--wfr-button-hover); }
      .wfr-project-link svg { display: block; width: 20px; height: 20px; fill: currentColor; }
      .wfr-browse-panel h3 { margin: 10px 0 4px; }
      .wfr-browse-panel h3:first-child { margin-top: 2px; }
      .wfr-profile-extras { box-sizing: border-box; position: relative; margin: 0 0 7px; padding: 7px 16px; border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); color: var(--wfr-muted); font: 13px/1.35 var(--wfr-sans); font-weight: 400; }
      .wfr-profile-row { margin: 2px 0; overflow-wrap: anywhere; font-weight: 400; }
      .wfr-profile-label { color: var(--wfr-muted); }
      .wfr-profile-name-row { position: relative; width: max-content; max-width: 100%; margin: 3px 0; }
      .wfr-profile-name-trigger { appearance: none; border: 0; padding: 0; background: transparent; color: var(--wfr-button-text); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px; }
      .wfr-profile-name-trigger:focus-visible, .wfr-profile-name-close:focus-visible { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-profile-name-popover { position: absolute; top: calc(100% + 5px); left: 0; z-index: 20; box-sizing: border-box; min-width: min(220px, calc(100vw - 48px)); max-width: min(320px, calc(100vw - 48px)); padding: 12px 14px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); box-shadow: var(--wfr-panel-shadow); }
      .wfr-profile-name-popover-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .wfr-profile-name-close { appearance: none; display: inline-flex; align-items: center; justify-content: center; min-width: 24px; min-height: 24px; border: 0; border-radius: var(--wfr-radius-s); padding: 0 4px; background: transparent; color: var(--wfr-muted); font: inherit; cursor: pointer; }
      .wfr-profile-name-list { overflow-wrap: anywhere; max-height: 180px; margin: 7px 0 0; padding-left: 20px; overflow-y: auto; }
      .wfr-note-editor { min-width: 0; }
      .wfr-note-text { margin: 4px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
      .wfr-note-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; margin: 5px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
      .wfr-note-time, .wfr-note-counter { margin: 4px 0; font: 12px/1.6 var(--wfr-mono); }
      .wfr-note-tags { display: flex; flex-wrap: wrap; gap: 5px; margin: 5px 0; padding: 0; list-style: none; }
      .wfr-note-tags[hidden] { display: none; }
      .wfr-note-tag { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; box-sizing: border-box; padding: 2px 8px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-s); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); font-size: 12px; overflow-wrap: anywhere; }
      .wfr-note-tag-remove { appearance: none; display: inline-flex; align-items: center; justify-content: center; min-width: 22px; min-height: 22px; margin: -2px -4px -2px 0; border: 0; border-radius: var(--wfr-radius-s); padding: 0 4px; background: transparent; color: var(--wfr-muted); font: inherit; cursor: pointer; }
      .wfr-note-field-label { display: block; margin: 7px 0 3px; font-weight: 600; }
      .wfr-note-textarea { display: block; width: 100%; min-height: 96px; box-sizing: border-box; resize: vertical; padding: 9px 12px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-note-tag-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .wfr-note-tag-input { flex: 1 1 140px; min-width: 0; box-sizing: border-box; padding: 7px 10px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-note-status { margin: 6px 0 0; }
      .wfr-note-status:empty { display: none; }
      .wfr-note-conflict { margin: 4px 0 8px; padding: 8px 10px; border: 1px solid var(--wfr-error); border-radius: var(--wfr-radius-m); }
      .wfr-note-conflict p { margin: 3px 0; }
      .wfr-note-link { text-decoration: none; }
      .wfr-uid-lookup { margin-top: 10px; }
      .wfr-uid-lookup .wfr-error { margin: 4px 0 0; }
      .wfr-note-link:hover { background: var(--wfr-button-hover); border-color: var(--wfr-muted); }
      .wfr-actions[hidden] { display: none; }
      .wfr-profile-notes { box-sizing: border-box; margin: 0 0 8px; padding: 12px 16px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); font: 14px/1.55 var(--wfr-sans); font-weight: 400; overflow-wrap: anywhere; }
      .wfr-profile-notes p { margin: 3px 0; }
      .wfr-profile-notes-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; }
      .wfr-profile-notes-head .wfr-muted { font-size: 13px; }
      .wfr-profile-notes .wfr-button { padding: 3px 9px; font: inherit; font-size: 13px; }
      .wfr-profile-notes .wfr-removal-confirm { margin-top: 6px; }
      .wfr-profile-notes-observed { margin-top: 8px; padding-top: 6px; border-top: 1px solid var(--wfr-border); color: var(--wfr-muted); font-size: 13px; }
      .wfr-profile-notes-subhead { font-weight: 600; }
      .wfr-feed-note { display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 0; min-width: 0; max-width: 100%; margin-left: 5px; vertical-align: middle; color: inherit; font: 13px/1.5 var(--wfr-sans); }
      .wfr-feed-note-entry { position: relative; appearance: none; flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border: 0; border-radius: var(--wfr-radius-s); padding: 0; background: transparent; color: inherit; font-size: 0; opacity: .62; cursor: pointer; vertical-align: middle; }
      .wfr-feed-note-entry::before { content: ""; width: 14px; height: 14px; background: currentColor; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 4h12v17l-6-4-6 4z' fill='none' stroke='white' stroke-width='1.7' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat; mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 4h12v17l-6-4-6 4z' fill='none' stroke='white' stroke-width='1.7' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat; }
      .wfr-feed-note-entry:hover, .wfr-feed-note-entry:focus-visible, .wfr-feed-note-entry[aria-expanded="true"] { opacity: 1; }
      .wfr-feed-note-entry:focus-visible { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-feed-note-entry.wfr-feed-note-has::before { -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 4h12v17l-6-4-6 4z' fill='white' stroke='white' stroke-width='1.7' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat; mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 4h12v17l-6-4-6 4z' fill='white' stroke='white' stroke-width='1.7' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat; }
      .wfr-feed-note-entry.wfr-feed-note-has { color: var(--wfr-accent); opacity: 1; }
      .wfr-feed-note-entry.wfr-feed-note-has-hint { opacity: .82; }
      .wfr-feed-note-entry.wfr-feed-note-has.wfr-feed-note-has-hint { opacity: 1; }
      .wfr-feed-note-entry.wfr-feed-note-has-hint:hover, .wfr-feed-note-entry.wfr-feed-note-has-hint:focus-visible, .wfr-feed-note-entry.wfr-feed-note-has-hint[aria-expanded="true"] { opacity: 1; }
      .wfr-feed-note-entry.wfr-feed-note-has-hint::after { content: ""; position: absolute; top: 3px; right: 3px; width: 5px; height: 5px; border-radius: 999px; background: var(--wfr-accent); }
      .wfr-feed-note-card { position: absolute; top: 0; left: 0; z-index: 2147482500; box-sizing: border-box; display: flex; flex-direction: column; width: min(360px, calc(100vw - 24px)); max-height: min(560px, calc(100vh - 24px)); overflow: hidden; padding: 14px 16px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-l); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); box-shadow: var(--wfr-panel-shadow); font: 14px/1.55 var(--wfr-sans); font-weight: 400; overflow-wrap: anywhere; }
      .wfr-feed-note-card:focus { outline: none; }
      .wfr-feed-note-card:focus-visible { outline: 2px solid var(--wfr-accent); outline-offset: 1px; }
      .wfr-feed-note-card p { margin: 3px 0; }
      .wfr-feed-note-card .wfr-button { padding: 3px 9px; font: inherit; font-size: 13px; }
      .wfr-feed-note-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 6px; padding-bottom: 6px; border-bottom: 1px solid var(--wfr-border); }
      .wfr-feed-note-card-head > button { flex-shrink: 0; white-space: nowrap; }
      .wfr-feed-note-card-title { overflow-wrap: anywhere; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; min-width: 0; }
      .wfr-feed-note-card-title .wfr-muted { font-size: 13px; }
      .wfr-feed-note-card-notice:empty { display: none; }
      .wfr-feed-note-card-head, .wfr-feed-note-card-notice { flex: 0 0 auto; }
      .wfr-feed-note-card-body { flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; }
      .wfr-feed-note-card.wfr-feed-note-card-docked { position: fixed; top: auto; left: 12px; bottom: 12px; }
      .wfr-changelog-list { margin: 7px 0; padding-left: 22px; }
      .wfr-changelog-link { margin-inline-start: auto; padding: 3px 7px; border-color: transparent; background: transparent; color: var(--wfr-muted); font: 12px/1.5 var(--wfr-mono); }
      .wfr-release-history { padding: 8px 0; border-bottom: 1px solid var(--wfr-border); }
      .wfr-release-history:first-child { padding-top: 0; }
      .wfr-release-history summary, .wfr-usage-history summary { cursor: pointer; font-weight: 600; }
      .wfr-release-history-content { padding: 2px 0 2px 12px; }
      .wfr-usage-history { margin-top: 10px; padding: 9px 12px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-release-history-content h3 { margin: 8px 0 3px; font-size: 14px; }
      .wfr-release-history-content .wfr-changelog-list { margin: 3px 0 5px; }
      .wfr-launcher-stack { position: fixed; right: 18px; bottom: 18px; z-index: 2147483000; display: flex; flex-direction: column-reverse; align-items: flex-end; gap: 6px; max-width: calc(100% - 36px); pointer-events: none; }
      .wfr-launcher-stack > button { box-sizing: border-box; max-width: 100%; overflow-wrap: anywhere; white-space: normal; pointer-events: auto; }
      .wfr-launcher-label { min-width: 0; }
      .wfr-usage-corner { padding: 5px 10px; border: 1px solid var(--wfr-launcher-border); border-radius: var(--wfr-radius-m); background: var(--wfr-launcher-bg); color: var(--wfr-launcher-text); font: 12px/1.35 var(--wfr-mono); cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease; }
      .wfr-usage-corner:hover, .wfr-usage-corner:focus-visible { border-color: var(--wfr-launcher-hover-border); background: var(--wfr-launcher-hover-bg); }
      .wfr-toolkit-launcher { display: inline-flex; align-items: center; gap: 8px; padding: 9px 13px; border: 1px solid var(--wfr-launcher-border); border-radius: var(--wfr-radius-m); background: var(--wfr-launcher-bg); color: var(--wfr-launcher-text); font: 500 13px/1.35 var(--wfr-mono); transition: background-color 120ms ease, border-color 120ms ease; }
      .wfr-toolkit-launcher:hover:enabled, .wfr-toolkit-launcher:focus-visible { border-color: var(--wfr-launcher-hover-border); background: var(--wfr-launcher-hover-bg); }
      .wfr-launcher-badge { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; min-width: 19px; height: 19px; padding: 0 6px; box-sizing: border-box; border-radius: 999px; background: var(--wfr-badge-bg); color: var(--wfr-badge-text); font-size: 12px; font-weight: 700; line-height: 1; }
      .wfr-launcher-badge[hidden] { display: none; }
      @media (max-width: 680px) {
        .wfr-overlay { padding: 16px; }
        .wfr-panel { max-height: calc(100vh - 32px); }
        .wfr-panel-fixed { min-height: min(640px, calc(100vh - 32px)); }
        .wfr-body-flush > .wfr-event-list { margin-bottom: 18px; }
        .wfr-body-flush > .wfr-selection-bar { margin: 0 -18px; padding: 10px 18px; }
        .wfr-header { gap: 10px; padding: 14px 18px; }
        .wfr-body { padding: 18px; }
        .wfr-home-grid { grid-template-columns: minmax(0, 1fr); }
        .wfr-home-module { padding: 16px; }
      }
      .wfr-selection-bar-running .wfr-muted { max-height: 4.8em; overflow-y: auto; }
      @media (max-width: 360px), (max-height: 520px) {
        .wfr-selection-bar:not(.wfr-selection-bar-running) { position: static; }
      }
      @media (max-width: 480px) {
        .wfr-header-with-back { grid-template-columns: minmax(0, 1fr) auto; row-gap: 6px; }
        .wfr-header-with-back h2 { grid-column: 1 / -1; grid-row: 2; text-align: start; }
        .wfr-home-all-update { grid-template-columns: minmax(0, 1fr); }
        .wfr-home-all-update > .wfr-actions { grid-column: 1; grid-row: auto; justify-content: flex-start; padding-top: 8px; }
        .wfr-body > .wfr-kv-group { grid-template-columns: repeat(auto-fill, minmax(min(140px, 100%), 1fr)); }
      }
      @media (prefers-reduced-motion: reduce) {
        .wfr-button, .wfr-toolkit-launcher, .wfr-usage-corner, .wfr-event, .wfr-home-module,
        .wfr-search, .wfr-select, .wfr-hygiene-input, .wfr-note-textarea, .wfr-note-tag-input { transition: none; }
        .wfr-progress::before, .wfr-progress::after { animation: none; }
      }
    `;
    document.head.append(style);
  }

  function registerMenuCommands() {
    if (typeof GM_registerMenuCommand !== "function") return;
    // Single fallback entry: everything else lives in the Toolkit UI itself.
    GM_registerMenuCommand("Weibo Toolkit：打开工具箱", showToolkitHome);
  }

  function scheduleNormalSurfaceStartupCoordinators() {
    scheduleBundledChangelogAutoShow();
    setTimeout(
      () => void checkAutomaticUpdatesSequentially(),
      AUTO_STARTUP_DELAY_MS
    );
  }

  currentTheme = loadTheme();
  // Both surfaces use shared theme and unload state, initialized above before
  // either entry point runs. Chat still skips all normal-page startup work.
  if (isPrivateMessageSurface()) {
    installPrivateMessageExportModule();
    return;
  }
  pageCleanupPreferences = loadPageCleanupPreferences();
  customSidebarTitles = readCustomSidebarTitles() || new Set();
  preferLatestFeed = loadPageCleanupPreference(PREFER_LATEST_FEED_KEY);
  usageEnabledPreference = loadPageCleanupPreference(USAGE_ENABLED_KEY);
  usageCornerPreference = loadPageCleanupPreference(USAGE_CORNER_KEY);
  installStyles();
  applyPageCleanupStyles();
  registerMenuCommands();
  installToolkitLauncher();
  installPageRouteHook();
  syncPageRouteFeatures();
  if (usageEnabledPreference) startUsageTracking(false);
  scheduleNormalSurfaceStartupCoordinators();
})();
