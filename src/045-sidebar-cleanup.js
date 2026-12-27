
  const SIDEBAR_TITLES_KEY = "weiboToolkit.page.hiddenSidebarTitles.v1";
  const SIDEBAR_BUILTINS = new Map([
    ["微博热搜", { key: HIDE_HOT_SEARCH_KEY, property: "hideHotSearch" }],
    ["你可能感兴趣的人", { key: HIDE_SUGGESTED_PEOPLE_KEY, property: "hideSuggestedPeople" }],
  ]);
  let customSidebarTitles = new Set();
  let sidebarObserver = null;
  let sidebarDiscoveryTimer = null;
  let watchedSidebar = null;
  let markedSidebarCards = new Set();
  let sidebarPicker = null;

  function readCustomSidebarTitles() {
    try {
      const titles = JSON.parse(GM_getValue(SIDEBAR_TITLES_KEY, "[]"));
      if (Array.isArray(titles) && titles.every((title) => typeof title === "string" && title.trim())) {
        return new Set(titles);
      }
    } catch (_) {
      // An unreadable preference must not hide anything or be overwritten.
    }
    return null;
  }

  function hiddenSidebarTitles() {
    const titles = new Set(customSidebarTitles);
    for (const [title, rule] of SIDEBAR_BUILTINS) {
      if (pageCleanupPreferences[rule.property]) titles.add(title);
    }
    return titles;
  }

  async function setSidebarTitleHidden(title, hidden) {
    const builtin = SIDEBAR_BUILTINS.get(title);
    if (builtin) {
      if (!savePageCleanupPreference(builtin.key, hidden).ok) return false;
      pageCleanupPreferences[builtin.property] = hidden;
    } else {
      const saved = await withExclusiveStateLock("weibo-toolkit-sidebar-titles", () => {
        const titles = readCustomSidebarTitles();
        if (!titles) return { ok: false };
        if (hidden) titles.add(title);
        else titles.delete(title);
        const result = savePageCleanupPreference(SIDEBAR_TITLES_KEY, JSON.stringify([...titles]));
        if (result.ok) customSidebarTitles = titles;
        return result;
      });
      if (!saved.ok) return false;
    }
    applyPageCleanupStyles();
    return true;
  }

  function sidebarCardTitle(card) {
    const header = card.querySelector(".wbpro-side-tit");
    if (header?.closest(".wbpro-side") === card) {
      const label = header.querySelector(".f16.fm, .woo-box-item-flex");
      if (label?.closest(".wbpro-side") === card && label.textContent.trim()) {
        return label.textContent.trim().replace(/\s+/g, " ");
      }
      const directText = [...header.childNodes].filter((node) => node.nodeType === 3)
        .map((node) => node.textContent).join("").trim();
      const first = header.firstElementChild;
      const title = directText || (first && !first.matches("a, button, [role=button]") ? first.textContent : "");
      return title.trim().replace(/\s+/g, " ");
    }
    const label = card.querySelector('[class*="_topicTitleText_"], h2, h3');
    if (label?.closest(".wbpro-side") === card) return label.textContent.trim().replace(/\s+/g, " ");
    const option = card.querySelector(".wbpro-side-opt > span:first-child");
    const text = option?.textContent.trim();
    return text && option.closest(".wbpro-side") === card && card.textContent.trim() === text
      ? text.replace(/\s+/g, " ") : "";
  }

  function syncSidebarCards(attempt = 0) {
    const hidden = hiddenSidebarTitles();
    const active = sidebarPicker !== null || (!pageCleanupPreferences.hideRightSidebar && hidden.size > 0);
    const root = active ? document.getElementById("__sidebar") : null;
    if (sidebarDiscoveryTimer !== null) {
      clearTimeout(sidebarDiscoveryTimer);
      sidebarDiscoveryTimer = null;
    }
    // Routes without a sidebar should not observe every feed mutation. A
    // navigation or settings change starts a fresh bounded discovery window.
    if (active && !root && attempt < PAGE_FEED_ROOT_DISCOVERY_MAX_ATTEMPTS) {
      sidebarDiscoveryTimer = setTimeout(() => {
        sidebarDiscoveryTimer = null;
        syncSidebarCards(attempt + 1);
      }, PAGE_FEED_ROOT_DISCOVERY_DELAY_MS);
    }
    const waiting = active && !root && sidebarDiscoveryTimer === null;
    if (root !== watchedSidebar || (!root && (waiting || sidebarObserver))) {
      sidebarObserver?.disconnect();
      watchedSidebar = root;
      sidebarObserver = null;
      if (root) {
        sidebarObserver = observePageRegion(root, {
          childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["id", "class"],
        }, (changes) => {
          if (document.getElementById("__sidebar") !== root || changes.some((change) => root.contains(change.target))) {
            syncSidebarCards();
          }
        });
      } else if (waiting) {
        sidebarObserver = observePageLayout(
          () => document.getElementById("__sidebar"),
          () => syncSidebarCards(attempt)
        );
      }
    }
    const marked = new Set();
    const pickable = new Set();
    for (const card of root?.querySelectorAll(".wbpro-side") || []) {
      const title = sidebarCardTitle(card);
      const hide = hidden.has(title);
      card.toggleAttribute("data-wfr-sidebar-hidden", hide);
      const pick = Boolean(sidebarPicker && title && !hide && card.getClientRects().length);
      card.toggleAttribute("data-wfr-sidebar-pickable", pick);
      if (hide || pick) marked.add(card);
      if (pick) pickable.add(title);
    }
    for (const card of markedSidebarCards) {
      if (!marked.has(card)) {
        card.removeAttribute("data-wfr-sidebar-hidden");
        card.removeAttribute("data-wfr-sidebar-pickable");
      }
    }
    markedSidebarCards = marked;
    sidebarPicker?.updateChoices(pickable);
  }

  function stopSidebarPicker() {
    if (!sidebarPicker) return;
    sidebarPicker.dispose();
    sidebarPicker = null;
    syncSidebarCards();
  }

  function startSidebarPicker(onFinish) {
    closePanel();
    const opener = document.activeElement;
    const bar = createElement("div", null, "wfr-root wfr-sidebar-picker");
    applyThemeToRoot(bar);
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "选择要隐藏的右栏模块");
    const hint = createElement("span");
    hint.setAttribute("role", "status");
    const select = createElement("select", null, "wfr-select");
    select.setAttribute("aria-label", "可隐藏的右栏模块");
    const hideButton = createElement("button", "隐藏", "wfr-button");
    const cancel = createElement("button", "取消", "wfr-button");
    hideButton.type = cancel.type = "button";
    bar.append(hint, select, hideButton, cancel);
    let choices = [];
    let saving = false;

    function finish(title) {
      stopSidebarPicker();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      onFinish(title);
    }
    async function choose(title) {
      if (saving || !choices.includes(title)) return;
      saving = true;
      hideButton.disabled = select.disabled = true;
      const saved = await setSidebarTitleHidden(title, true);
      if (sidebarPicker !== picker) return;
      if (saved) {
        finish(title);
        return;
      }
      saving = false;
      hideButton.disabled = select.disabled = !choices.length;
      hint.textContent = "未能保存屏蔽设置，请重试。";
    }
    function selectCard(event) {
      const card = event.target.closest?.("#__sidebar .wbpro-side[data-wfr-sidebar-pickable]");
      if (!card) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "click") void choose(sidebarCardTitle(card));
    }
    function cancelOnEscape(event) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!saving) finish();
    }
    const picker = {
      updateChoices(titles) {
        const next = [...titles];
        if (next.length === choices.length && next.every((title, i) => title === choices[i]) && hint.textContent) return;
        const selected = select.value;
        choices = next;
        select.replaceChildren();
        for (const title of choices) select.append(createElement("option", title));
        if (choices.includes(selected)) select.value = selected;
        hideButton.disabled = select.disabled = saving || choices.length === 0;
        hint.textContent = choices.length ? "点选高亮的右栏卡片，或从列表选择。" : "当前页面没有可点选的右栏卡片。";
      },
      dispose() {
        document.removeEventListener("click", selectCard, true);
        document.removeEventListener("auxclick", selectCard, true);
        document.removeEventListener("keydown", cancelOnEscape, true);
        bar.remove();
      },
    };
    sidebarPicker = picker;
    document.addEventListener("click", selectCard, true);
    document.addEventListener("auxclick", selectCard, true);
    document.addEventListener("keydown", cancelOnEscape, true);
    hideButton.addEventListener("click", () => void choose(select.value));
    cancel.addEventListener("click", () => { if (!saving) finish(); });
    document.body.append(bar);
    syncSidebarCards();
    (choices.length ? select : cancel).focus();
  }
