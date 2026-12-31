  let pageFeedReconcileHandle = null;
  let pageFeedIntentOnly = false;
  let pageFeedReconcileUsesAnimationFrame = false;
  const PAGE_FEED_ROOT_DISCOVERY_DELAY_MS = 250;
  const PAGE_FEED_ROOT_DISCOVERY_MAX_ATTEMPTS = 20;
  const AUTO_EXPAND_SCROLL_IDLE_MS = 120;
  const AUTO_EXPAND_VIEWPORT_INTENT_MS = 280;
  const AUTO_EXPAND_POINTER_FAST_IDLE_MS = 120;
  const AUTO_EXPAND_SAFE_ZONE_TOP_RATIO = 0.35;
  const AUTO_EXPAND_SAFE_ZONE_BOTTOM_RATIO = 0.85;
  const AUTO_EXPAND_GEOMETRY_STABLE_DELTA_PX = 8;
  let pageFeedRootDiscoveryTimer = null;
  let pageFeedRootDiscoveryAttempts = 0;
  let pageFeedRootDiscoveryRouteKey = null;
  let autoExpandScrollTargets = [];
  let autoExpandScrollIdleTimer = null;
  let autoExpandScrollEpoch = 0;
  let autoExpandExpandedEpoch = -1;
  let autoExpandScrollIsIdle = false;
  let autoExpandPointerTarget = null;
  let autoExpandPointerKnown = false;
  let autoExpandPointerX = 0;
  let autoExpandPointerY = 0;
  let autoExpandViewportIntentTimer = null;
  let autoExpandDominantCandidate = null;
  let autoExpandViewportHasCandidate = false;
  let autoExpandViewportIntentGeneration = 0;
  let autoExpandGeometryFrameHandle = null;
  let autoExpandGeometryCandidate = null;
  let autoExpandGeometryGeneration = 0;

  function createElement(tag, text, className) {
    const element = document.createElement(tag);
    if (typeof text === "string") element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function normalizeTheme(value) {
    return THEME_VALUES.includes(value) ? value : DEFAULT_THEME;
  }

  function loadTheme() {
    try {
      return normalizeTheme(GM_getValue(THEME_KEY, DEFAULT_THEME));
    } catch (_) {
      // Appearance is cosmetic: an unreadable preference must never block the UI.
      return DEFAULT_THEME;
    }
  }

  function saveTheme(theme) {
    try {
      GM_setValue(THEME_KEY, theme);
      if (GM_getValue(THEME_KEY, null) !== theme) {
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

  function loadPageCleanupPreference(key) {
    try {
      return GM_getValue(key, false) === true;
    } catch (_) {
      // A missing or unreadable page preference must preserve Weibo's own UI.
      return false;
    }
  }

  function loadPageCleanupPreferences() {
    return {
      hideHotSearch: loadPageCleanupPreference(HIDE_HOT_SEARCH_KEY),
      hideSuggestedPeople: loadPageCleanupPreference(HIDE_SUGGESTED_PEOPLE_KEY),
      hideRightSidebar: loadPageCleanupPreference(HIDE_RIGHT_SIDEBAR_KEY),
      hideTopRecommend: loadPageCleanupPreference(HIDE_TOP_RECOMMEND_KEY),
      hideTopVideo: loadPageCleanupPreference(HIDE_TOP_VIDEO_KEY),
      hideLatestRecommended: loadPageCleanupPreference(
        HIDE_LATEST_RECOMMENDED_KEY
      ),
      strongFeedPromotionFilter: loadPageCleanupPreference(
        STRONG_FEED_PROMOTION_FILTER_KEY
      ),
      autoExpandLongPosts: loadPageCleanupPreference(
        AUTO_EXPAND_LONG_POSTS_KEY
      ),
      showProfileExtras: loadPageCleanupPreference(SHOW_PROFILE_EXTRAS_KEY),
      showProfileFriendNotes: loadPageCleanupPreference(
        SHOW_PROFILE_FRIEND_NOTES_KEY
      ),
      showFeedFriendNotes: loadPageCleanupPreference(
        SHOW_FEED_FRIEND_NOTES_KEY
      ),
    };
  }

  function savePageCleanupPreference(key, value) {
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

  function buildPageCleanupCss(preferences) {
    const selectors = [];
    const rules = [];
    if (preferences.hideHotSearch) selectors.push(".hotBand");
    if (preferences.hideSuggestedPeople) {
      // CardInterested combines a refresh control with whole-row profile links.
      // Hot search shares the control, and other people lists share the rows.
      rules.push(
        '#__sidebar .wbpro-side:has(.wbpro-side-tit .woo-font--refresh)' +
        ':has(.wbpro-side-card4 > a[href^="/u/"]) { display: none !important; }'
      );
    }
    if (preferences.hideRightSidebar) selectors.push("#__sidebar");
    if (preferences.hideTopRecommend) {
      selectors.push('.woo-tab-nav > a[href="/hot"]');
    }
    if (preferences.hideTopVideo) {
      selectors.push('.woo-tab-nav > a[href="/tv"]');
    }
    if (preferences.hideLatestRecommended) {
      rules.push(
        `.wbpro-scroller-item.${LATEST_RECOMMENDED_HIDDEN_CLASS} {`,
        "  height: 1px !important;",
        "  min-height: 1px !important;",
        "  max-height: 1px !important;",
        "  margin-block: 0 !important;",
        "  padding-block: 0 !important;",
        "  border-block-width: 0 !important;",
        "  overflow: hidden !important;",
        "  visibility: hidden !important;",
        "  pointer-events: none !important;",
        "}"
      );
      if (preferences.strongFeedPromotionFilter) {
        selectors.push(`.${STRONG_FEED_PROMOTION_HIDDEN_CLASS}`);
      }
    }
    if (selectors.length > 0) {
      rules.unshift(
        selectors.join(",\n") + " { display: none !important; }"
      );
    }
    return rules.join("\n");
  }

  function applyPageCleanupStyles() {
    const css = buildPageCleanupCss(pageCleanupPreferences);
    if (css !== "") {
      if (pagePreferenceStyleNode === null) {
        const style = document.createElement("style");
        style.id = PAGE_PREFERENCE_STYLE_ID;
        document.head.append(style);
        pagePreferenceStyleNode = style;
      }
      pagePreferenceStyleNode.textContent = css;
    } else if (pagePreferenceStyleNode) {
      pagePreferenceStyleNode.parentNode?.removeChild(pagePreferenceStyleNode);
      pagePreferenceStyleNode = null;
    }
    syncSidebarCards();
  }

  function resolveLatestFeedUrl() {
    const owner = determineCurrentUid();
    if (!owner.ok) return null;
    const uid = normalizeStableUid(owner.uid);
    if (uid === null || uid !== owner.uid) return null;
    const target = new URL("/mygroups", WEIBO_MAIN_ORIGIN);
    target.searchParams.set("gid", "11000" + uid);
    return target.href;
  }

  function isCanonicalWeiboHome() {
    if (typeof location === "undefined") return false;
    return (
      location.origin === WEIBO_MAIN_ORIGIN &&
      location.pathname === "/" &&
      !location.search && !location.hash
    );
  }

  function isLatestFeedRoute() {
    if (
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN
    ) {
      return false;
    }
    const target = resolveLatestFeedUrl();
    if (target === null) return false;
    if (location.pathname === "/") return true;
    if (
      location.pathname !== "/mygroups" ||
      typeof location.href !== "string"
    ) {
      return false;
    }
    try {
      const currentUrl = new URL(location.href);
      const targetUrl = new URL(target);
      return (
        currentUrl.searchParams.get("gid") ===
        targetUrl.searchParams.get("gid")
      );
    } catch (_) {
      return false;
    }
  }

  function canonicalPageEnhancementLatestUid() {
    if (
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      location.pathname !== "/mygroups" ||
      typeof location.href !== "string"
    ) {
      return null;
    }
    try {
      const gid = new URL(location.href).searchParams.get("gid");
      const match = /^11000([1-9]\d*)$/.exec(gid || "");
      return match ? match[1] : null;
    } catch (_) {
      return null;
    }
  }

  function isPageEnhancementFeedRoute() {
    if (
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      typeof location.pathname !== "string"
    ) {
      return false;
    }
    if (location.pathname === "/") return true;
    const routeUid = canonicalPageEnhancementLatestUid();
    if (routeUid === null) return false;
    const configured = determineCurrentUid();
    return !configured.ok || configured.uid === routeUid;
  }

  const PROFILE_ROUTE_TABS = "home|feed|weibo|profile|album|article|video|super";
  const PROFILE_UID_PATH_PATTERN = new RegExp(
    `^/u/([1-9]\\d*)(?:/(?:${PROFILE_ROUTE_TABS}))?/?$`
  );
  const PROFILE_CUSTOM_PATH_PATTERN = new RegExp(
    `^/(?:n/[^/]+|(?!u(?:/|$)|set(?:/|$)|fav(?:/|$)|mygroups(?:/|$)|tv(?:/|$)|ttarticle(?:/|$)|search(?:/|$)|hot(?:/|$)|login(?:/|$)|logout(?:/|$))[^/]+)(?:/(?:${PROFILE_ROUTE_TABS}))?/?$`
  );

  function parseProfileUidFromPath(pathname) {
    if (typeof pathname !== "string") return null;
    const match = PROFILE_UID_PATH_PATTERN.exec(pathname);
    return match ? normalizeStableUid(match[1]) : null;
  }

  function couldBeCustomProfilePathname(pathname) {
    return typeof pathname === "string" && PROFILE_CUSTOM_PATH_PATTERN.test(pathname);
  }

  function isAutoExpandLongPostRoute() {
    if (isPageEnhancementFeedRoute()) return true;
    return resolveProfileRouteTargetUid() !== null;
  }

  function promotionFilterIsActiveForRoute() {
    return Boolean(
      pageCleanupPreferences.hideLatestRecommended &&
        isPageEnhancementFeedRoute()
    );
  }

  function autoExpandIsActiveForRoute() {
    return Boolean(
      pageCleanupPreferences.autoExpandLongPosts &&
        isAutoExpandLongPostRoute()
    );
  }

  function pageFeedFeaturesAreActiveForRoute() {
    return (
      promotionFilterIsActiveForRoute() ||
      autoExpandIsActiveForRoute() ||
      feedFriendNotesActiveForRoute()
    );
  }

  function elementChildren(node) {
    return node && node.children ? Array.from(node.children) : [];
  }

  function hasClass(node, className) {
    return Boolean(
      node && node.classList && node.classList.contains(className)
    );
  }

  function normalizeLatestRecommendedBadgeText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  }

  function nearestAncestorTagBefore(node, boundary, tagName) {
    for (let current = node?.parentElement; current && current !== boundary; ) {
      if (current.tagName === tagName) return current;
      current = current.parentElement;
    }
    return null;
  }

  function directChildWithin(node, ancestor) {
    let current = node;
    while (current?.parentElement && current.parentElement !== ancestor) {
      current = current.parentElement;
    }
    return current?.parentElement === ancestor ? current : null;
  }

  function pageFeedOuterArticles(card) {
    if (
      !hasClass(card, "wbpro-scroller-item") ||
      typeof card.querySelectorAll !== "function"
    ) {
      return [];
    }
    const articles = [];
    for (const article of [
      ...elementChildren(card).filter((child) => child.tagName === "ARTICLE"),
      ...card.querySelectorAll("article"),
    ]) {
      if (
        articles.includes(article) ||
        hasAncestorClassBefore(article, card, "retweet") ||
        hasAncestorClassBefore(article, card, "wbpro-feed-reText") ||
        typeof article.querySelectorAll !== "function"
      ) {
        continue;
      }
      articles.push(article);
    }
    return articles;
  }

  function pageFeedOuterParts(card, article, selector) {
    return Array.from(article.querySelectorAll(selector)).filter(
      (candidate) =>
        nearestAncestorTagBefore(candidate, card, "ARTICLE") === article &&
        !hasAncestorClassBefore(candidate, article, "retweet") &&
        !hasAncestorClassBefore(candidate, article, "wbpro-feed-reText")
    );
  }

  function resolvePageFeedCardParts(card) {
    for (const article of pageFeedOuterArticles(card)) {
      const headers = pageFeedOuterParts(card, article, "header");
      const contents = pageFeedOuterParts(card, article, ".wbpro-feed-content");
      for (const content of contents) {
        const contentBranch = directChildWithin(content, article);
        const header =
          headers.find(
            (candidate) =>
              directChildWithin(candidate, article) === contentBranch
          ) || (headers.length === 1 ? headers[0] : null);
        if (header) return { card, article, header, content };
      }
    }
    return null;
  }

  // The promotion badge and the author controls beside it live in the outer
  // header alone. Auto-expand still needs the body wrapper, but a promotion
  // decision must not fail merely because ".wbpro-feed-content" is absent or
  // renamed: an exact semantic tag in a resolvable outer header stays
  // classifiable either way.
  function resolvePageFeedPromotionHeader(card) {
    const parts = resolvePageFeedCardParts(card);
    if (parts) return parts.header;
    for (const article of pageFeedOuterArticles(card)) {
      const headers = pageFeedOuterParts(card, article, "header");
      if (headers.length > 0) return headers[0];
    }
    return null;
  }

  function promotionNodeHidden(node) {
    return node.hidden === true || node.getAttribute?.("aria-hidden") === "true";
  }

  // textContent includes hidden descendants, even on an otherwise visible button.
  function visibleComponentText(node) {
    if (promotionNodeHidden(node)) return "";
    if (!node.children?.length) return node.textContent || "";
    let text = "";
    for (const child of node.childNodes || node.children) {
      if (child.nodeType === 3) text += child.textContent;
      if (child.nodeType === 1) text += visibleComponentText(child);
    }
    return text;
  }

  function pageFeedTagComponents(header) {
    const components = [];
    walkElementSubtree(header, (node) => {
      if (promotionNodeHidden(node)) return false;
      if (
        node !== header &&
        elementClassTokens(node).some((token) =>
          token.startsWith("wbpro-tag")
        )
      ) {
        components.push(node);
      }
    });
    return components;
  }

  function effectiveStrongFeedPromotionFilter() {
    return Boolean(
      promotionFilterIsActiveForRoute() &&
        pageCleanupPreferences.strongFeedPromotionFilter
    );
  }

  function classifyLatestRecommendedCard(card, strongMode = false) {
    const header = resolvePageFeedPromotionHeader(card);
    if (!header) return false;
    for (let parent = header.parentElement; parent && parent !== card; parent = parent.parentElement) {
      if (promotionNodeHidden(parent)) return false;
    }
    const tagMatch = pageFeedTagComponents(header).some((component) => {
      const componentText = normalizeLatestRecommendedBadgeText(visibleComponentText(component));
      const preciseMatch = componentText === "荐读";
      if (preciseMatch || !strongMode) return preciseMatch;
      return STRONG_FEED_PROMOTION_TAG_TEXTS.some((token) =>
        componentText.includes(token)
      );
    });
    if (tagMatch || !strongMode) return tagMatch;
    let hasFollowControl = false;
    let hasNegativeFeedbackSemantic = false;
    walkElementSubtree(header, (node) => {
      if (promotionNodeHidden(node)) return false;
      if (node.tagName === "A" || node.tagName === "BUTTON" || node.getAttribute?.("role") === "button") {
        const text = normalizeLatestRecommendedBadgeText(visibleComponentText(node));
        if (text === "关注" || text === "+关注") hasFollowControl = true;
      }
      const title = normalizeLatestRecommendedBadgeText(
        node.getAttribute?.("title")
      );
      const accessibleLabel = normalizeLatestRecommendedBadgeText(
        node.getAttribute?.("aria-label")
      );
      if (title === "负反馈" || accessibleLabel === "负反馈") {
        hasNegativeFeedbackSemantic = true;
      }
    });
    return hasFollowControl && hasNegativeFeedbackSemantic;
  }

  function setToolkitClass(node, className, enabled) {
    if (!node || !node.classList) return false;
    const hasClassName = node.classList.contains(className);
    if (Boolean(enabled) === hasClassName) return false;
    if (enabled) node.classList.add(className);
    else node.classList.remove(className);
    return true;
  }

  function elementClassTokens(node) {
    if (!node || !node.classList) return [];
    try {
      const tokens = Array.from(node.classList).filter(
        (token) => typeof token === "string" && token !== ""
      );
      if (tokens.length > 0) return tokens;
    } catch (_) {
      // Fall back to a string className in minimal/legacy DOM implementations.
    }
    return typeof node.className === "string"
      ? node.className.split(/\s+/).filter(Boolean)
      : [];
  }

  function isStrongTipsAdModule(node) {
    return elementClassTokens(node).some((token) => token.startsWith("TipsAd"));
  }

  function walkElementSubtree(node, callback) {
    const element = node && node.nodeType === 1 ? node : node?.parentElement;
    if (!element) return;
    if (callback(element) === false) return;
    for (const child of elementChildren(element)) {
      walkElementSubtree(child, callback);
    }
  }

  // TipsAd is a third-party-derived module clue, not a card clue. A feed item
  // that carries no ordinary outer post header is nothing but the ad module and
  // stays disposable; an ad module embedded beside a real post must never take
  // that post down with it, so there only the module itself is hidden.
  function cardIsDisposableStrongTipsAdItem(card) {
    if (!card || !effectiveStrongFeedPromotionFilter()) return false;
    if (resolvePageFeedPromotionHeader(card) !== null) return false;
    let containsTipsAd = false;
    walkElementSubtree(card, (node) => {
      if (!containsTipsAd && isStrongTipsAdModule(node)) {
        containsTipsAd = true;
      }
    });
    return containsTipsAd;
  }

  function shouldCollapsePageFeedCard(card) {
    if (!promotionFilterIsActiveForRoute()) return false;
    const strongMode = effectiveStrongFeedPromotionFilter();
    return Boolean(
      classifyLatestRecommendedCard(card, strongMode) ||
        (strongMode && cardIsDisposableStrongTipsAdItem(card))
    );
  }

  function applyLatestRecommendedVisibility(card) {
    setToolkitClass(
      card,
      LATEST_RECOMMENDED_HIDDEN_CLASS,
      shouldCollapsePageFeedCard(card)
    );
  }

  function applyStrongTipsAdVisibility(node) {
    if (!node || !node.classList) return;
    const shouldHide = Boolean(
      isStrongTipsAdModule(node) &&
        effectiveStrongFeedPromotionFilter() &&
        latestRecommendedRoot &&
        latestRecommendedRoot.contains(node)
    );
    setToolkitClass(node, STRONG_FEED_PROMOTION_HIDDEN_CLASS, shouldHide);
  }

  function reconcileStrongTipsAdModules(root) {
    if (!root) return;
    if (
      !effectiveStrongFeedPromotionFilter() &&
      typeof root.querySelectorAll === "function"
    ) {
      for (const node of root.querySelectorAll(
        `.${STRONG_FEED_PROMOTION_HIDDEN_CLASS}`
      )) {
        setToolkitClass(node, STRONG_FEED_PROMOTION_HIDDEN_CLASS, false);
      }
      return;
    }
    walkElementSubtree(root, applyStrongTipsAdVisibility);
  }

  function findLatestRecommendedCardAncestor(node) {
    let current = node && node.nodeType === 1 ? node : node?.parentElement;
    while (current) {
      if (hasClass(current, "wbpro-scroller-item")) return current;
      if (current === latestRecommendedRoot) return null;
      current = current.parentElement;
    }
    return null;
  }

  function hasAncestorClassBefore(node, boundary, className) {
    for (let current = node?.parentElement; current && current !== boundary; ) {
      if (hasClass(current, className)) return true;
      current = current.parentElement;
    }
    return false;
  }

  function longPostIdentity(parts) {
    if (!parts || typeof parts.header.querySelectorAll !== "function") {
      return null;
    }
    for (const link of parts.header.querySelectorAll("a")) {
      const href =
        typeof link.href === "string" && link.href !== ""
          ? link.href
          : link.getAttribute?.("href");
      if (typeof href !== "string" || href === "") continue;
      try {
        const path = new URL(href, WEIBO_MAIN_ORIGIN).pathname;
        const match = /^\/([1-9]\d*)\/([A-Za-z0-9]+)\/?$/.exec(path);
        if (match) return `${match[1]}/${match[2]}`;
      } catch (_) {
        // A malformed/non-Weibo link is not a stable post identity.
      }
    }
    return null;
  }

  function longPostDedupIdentity(card, parts) {
    const postIdentity = longPostIdentity(parts);
    if (postIdentity !== null) return postIdentity;
    const dataIndex = card?.getAttribute?.("data-index");
    return typeof dataIndex === "string" && dataIndex !== ""
      ? `index:${dataIndex}`
      : card;
  }

  function validateLongPostExpandControl(control) {
    return autoExpandIsActiveForRoute() ? inspectLongPostControl(control) : null;
  }

  // Loops that have just checked the current route need not walk a custom
  // profile header again for every control. Actual clicks still revalidate.
  function inspectLongPostControl(control) {
    if (
      !latestRecommendedRoot ||
      !control ||
      control.nodeType !== 1 ||
      control.isConnected === false ||
      !hasClass(control, "expand") ||
      normalizeLatestRecommendedBadgeText(control.textContent) !== "展开"
    ) {
      return null;
    }
    const card = findLatestRecommendedCardAncestor(control);
    if (
      !card ||
      !latestRecommendedRoot.contains(card) ||
      !latestRecommendedRoot.contains(control) ||
      hasClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS)
    ) {
      return null;
    }
    const parts = resolvePageFeedCardParts(card);
    if (
      !parts ||
      typeof card.querySelector !== "function" ||
      card.querySelector(".retweet") ||
      card.querySelector(".wbpro-feed-reText") ||
      !parts.content.contains(control) ||
      hasAncestorClassBefore(control, card, "wbpro-feed-reText") ||
      hasAncestorClassBefore(control, card, "retweet")
    ) {
      return null;
    }
    return {
      card,
      parts,
      identity: longPostDedupIdentity(card, parts),
    };
  }

  function visibleAreaRatio(element) {
    if (!element || typeof element.getBoundingClientRect !== "function") {
      return null;
    }
    const rect = element.getBoundingClientRect();
    const width = Number(rect.width) || Number(rect.right) - Number(rect.left);
    const height = Number(rect.height) || Number(rect.bottom) - Number(rect.top);
    if (!(width > 0) || !(height > 0)) return null;
    const viewportWidth = Number(window?.innerWidth) || 0;
    const viewportHeight = Number(window?.innerHeight) || 0;
    if (!(viewportWidth > 0) || !(viewportHeight > 0)) return null;
    const visibleWidth = Math.max(
      0,
      Math.min(Number(rect.right), viewportWidth) - Math.max(Number(rect.left), 0)
    );
    const visibleHeight = Math.max(
      0,
      Math.min(Number(rect.bottom), viewportHeight) - Math.max(Number(rect.top), 0)
    );
    return (visibleWidth * visibleHeight) / (width * height);
  }

  function longPostControlIsMeaningfullyVisible(control, card) {
    const cardRatio = visibleAreaRatio(card);
    if (cardRatio !== null && cardRatio <= 0) return false;
    const controlRatio = visibleAreaRatio(control);
    if (controlRatio !== null) {
      return controlRatio >= AUTO_EXPAND_INTERSECTION_RATIO;
    }
    return (
      cardRatio !== null && cardRatio >= AUTO_EXPAND_INTERSECTION_RATIO
    );
  }

  function autoExpandSafeZoneGeometry(control) {
    if (!control || typeof control.getBoundingClientRect !== "function") {
      return null;
    }
    const viewportHeight = Number(window?.innerHeight) || 0;
    const rect = control.getBoundingClientRect();
    const top = Number(rect.top);
    const bottom = Number(rect.bottom);
    if (
      !(viewportHeight > 0) ||
      !Number.isFinite(top) ||
      !Number.isFinite(bottom) ||
      !(bottom > top)
    ) {
      return null;
    }
    const centerY = (top + bottom) / 2;
    if (
      centerY < viewportHeight * AUTO_EXPAND_SAFE_ZONE_TOP_RATIO ||
      centerY > viewportHeight * AUTO_EXPAND_SAFE_ZONE_BOTTOM_RATIO
    ) {
      return null;
    }
    return { centerY };
  }

  function clearAutoExpandScrollIdleTimer() {
    if (autoExpandScrollIdleTimer !== null) {
      clearTimeout(autoExpandScrollIdleTimer);
    }
    autoExpandScrollIdleTimer = null;
  }

  function clearAutoExpandViewportIntent() {
    if (autoExpandViewportIntentTimer !== null) {
      clearTimeout(autoExpandViewportIntentTimer);
    }
    autoExpandViewportIntentTimer = null;
    autoExpandDominantCandidate = null;
    autoExpandViewportIntentGeneration += 1;
  }

  function pageAllowsAutoExpandReadingIntent() {
    if (
      document.hidden === true ||
      document.visibilityState === "hidden" ||
      (typeof document.hasFocus === "function" && !document.hasFocus()) ||
      typeof window.getSelection !== "function"
    ) {
      return false;
    }
    try {
      const selection = window.getSelection();
      return Boolean(selection && selection.isCollapsed === true);
    } catch (_) {
      return false;
    }
  }

  function pointerElementIsInteractive(element, card) {
    const interactiveTags = new Set([
      "A",
      "BUTTON",
      "INPUT",
      "TEXTAREA",
      "SELECT",
      "SUMMARY",
    ]);
    for (let current = element; current; current = current.parentElement) {
      const role = current.getAttribute?.("role");
      if (
        interactiveTags.has(current.tagName) ||
        hasClass(current, "expand") ||
        role === "button" ||
        role === "link" ||
        current.getAttribute?.("contenteditable") === "true" ||
        current.isContentEditable === true
      ) {
        return true;
      }
      if (current === card) break;
    }
    return false;
  }

  function dominantAutoExpandCandidate() {
    if (
      autoExpandExpandedEpoch === autoExpandScrollEpoch ||
      !latestRecommendedRoot ||
      !pageCleanupPreferences.autoExpandLongPosts ||
      !isAutoExpandLongPostRoute()
    ) {
      return null;
    }
    const viewportHeight = Number(window?.innerHeight) || 0;
    if (!(viewportHeight > 0)) return null;
    let dominant = null;
    for (const card of latestRecommendedRoot.querySelectorAll(
      ".wbpro-scroller-item"
    )) {
      const cardRatio = visibleAreaRatio(card);
      if (
        cardRatio === null ||
        cardRatio < AUTO_EXPAND_INTERSECTION_RATIO ||
        typeof card.getBoundingClientRect !== "function" ||
        typeof card.querySelectorAll !== "function"
      ) {
        continue;
      }
      const rect = card.getBoundingClientRect();
      const visibleTop = Math.max(Number(rect.top), 0);
      const visibleBottom = Math.min(Number(rect.bottom), viewportHeight);
      if (!(visibleBottom > visibleTop)) continue;
      const score = Math.abs(
        (visibleTop + visibleBottom) / 2 - viewportHeight / 2
      );
      for (const control of card.querySelectorAll(".expand")) {
        const validated = inspectLongPostControl(control);
        if (
          validated &&
          longPostClickedControlStates.get(control) !== validated.identity &&
          longPostControlIsMeaningfullyVisible(control, validated.card) &&
          autoExpandSafeZoneGeometry(control) !== null &&
          (!dominant || score < dominant.score)
        ) {
          dominant = {
            root: latestRecommendedRoot,
            card,
            control,
            identity: validated.identity,
            score,
          };
        }
      }
    }
    return dominant;
  }

  function intentCandidatesMatch(left, right) {
    return Boolean(
      left &&
        right &&
        left.root === right.root &&
        left.card === right.card &&
        left.control === right.control &&
        left.identity === right.identity
    );
  }

  function currentPointerElement() {
    if (
      !autoExpandPointerKnown ||
      typeof document.elementFromPoint !== "function"
    ) {
      return null;
    }
    const pointed = document.elementFromPoint(
      autoExpandPointerX,
      autoExpandPointerY
    );
    return pointed && pointed.nodeType === 1 ? pointed : null;
  }

  function pointerBlocksDominantCandidate(candidate) {
    const pointed = currentPointerElement();
    if (!pointed || !candidate.card.contains(pointed)) return false;
    return pointerElementIsInteractive(pointed, candidate.card);
  }

  function pointerFastPathMatches(candidate) {
    const pointed = currentPointerElement();
    return Boolean(
      pointed &&
        candidate.card.contains(pointed) &&
        !pointerElementIsInteractive(pointed, candidate.card)
    );
  }

  function cancelAutoExpandGeometryConfirmation() {
    if (
      autoExpandGeometryFrameHandle !== null &&
      typeof cancelAnimationFrame === "function"
    ) {
      cancelAnimationFrame(autoExpandGeometryFrameHandle);
    }
    autoExpandGeometryFrameHandle = null;
    autoExpandGeometryCandidate = null;
    autoExpandGeometryGeneration += 1;
  }

  function scheduleAutoExpandGeometryConfirmation(candidate) {
    if (!candidate || typeof requestAnimationFrame !== "function") {
      return false;
    }
    if (
      autoExpandGeometryFrameHandle !== null &&
      intentCandidatesMatch(candidate, autoExpandGeometryCandidate)
    ) {
      return true;
    }
    cancelAutoExpandGeometryConfirmation();
    const current = dominantAutoExpandCandidate();
    const firstGeometry = autoExpandSafeZoneGeometry(current?.control);
    if (
      !intentCandidatesMatch(current, candidate) ||
      !firstGeometry ||
      !autoExpandScrollIsIdle ||
      pointerBlocksDominantCandidate(current) ||
      !pageAllowsAutoExpandReadingIntent()
    ) {
      return false;
    }
    autoExpandGeometryCandidate = current;
    const generation = autoExpandGeometryGeneration;
    autoExpandGeometryFrameHandle = requestAnimationFrame(() => {
      autoExpandGeometryFrameHandle = null;
      if (generation !== autoExpandGeometryGeneration) return;
      const expected = autoExpandGeometryCandidate;
      const latest = dominantAutoExpandCandidate();
      const secondGeometry = autoExpandSafeZoneGeometry(latest?.control);
      const geometryStable = Boolean(
        secondGeometry &&
          Math.abs(secondGeometry.centerY - firstGeometry.centerY) <=
            AUTO_EXPAND_GEOMETRY_STABLE_DELTA_PX
      );
      if (
        !intentCandidatesMatch(latest, expected) ||
        !geometryStable ||
        !autoExpandScrollIsIdle ||
        pointerBlocksDominantCandidate(latest) ||
        !pageAllowsAutoExpandReadingIntent()
      ) {
        cancelAutoExpandGeometryConfirmation();
        clearAutoExpandViewportIntent();
        return;
      }
      const validated = validateLongPostExpandControl(latest.control);
      if (
        !validated ||
        validated.identity !== latest.identity ||
        !longPostControlIsMeaningfullyVisible(latest.control, validated.card) ||
        !autoExpandSafeZoneGeometry(latest.control)
      ) {
        cancelAutoExpandGeometryConfirmation();
        clearAutoExpandViewportIntent();
        return;
      }
      cancelAutoExpandGeometryConfirmation();
      clickValidatedLongPostControl(latest.control, validated);
    });
    return true;
  }

  function clickCurrentViewportIntentCandidate(candidate) {
    if (
      !candidate ||
      !autoExpandScrollIsIdle ||
      autoExpandExpandedEpoch === autoExpandScrollEpoch ||
      !pageAllowsAutoExpandReadingIntent()
    ) {
      return false;
    }
    const current = dominantAutoExpandCandidate();
    if (
      !intentCandidatesMatch(current, candidate) ||
      pointerBlocksDominantCandidate(current)
    ) {
      return false;
    }
    const validated = validateLongPostExpandControl(current.control);
    if (
      !validated ||
      validated.identity !== current.identity ||
      !longPostControlIsMeaningfullyVisible(current.control, validated.card) ||
      !autoExpandSafeZoneGeometry(current.control)
    ) {
      return false;
    }
    return scheduleAutoExpandGeometryConfirmation(current);
  }

  function reconcileAutoExpandViewportIntent() {
    const candidate = dominantAutoExpandCandidate();
    autoExpandViewportHasCandidate = candidate !== null;
    if (!candidate) {
      cancelAutoExpandGeometryConfirmation();
      clearAutoExpandViewportIntent();
      return false;
    }
    if (
      autoExpandGeometryCandidate &&
      !intentCandidatesMatch(candidate, autoExpandGeometryCandidate)
    ) {
      cancelAutoExpandGeometryConfirmation();
    }
    if (
      autoExpandGeometryFrameHandle !== null &&
      intentCandidatesMatch(candidate, autoExpandGeometryCandidate)
    ) {
      return true;
    }
    if (
      intentCandidatesMatch(candidate, autoExpandDominantCandidate) &&
      autoExpandScrollIsIdle &&
      AUTO_EXPAND_POINTER_FAST_IDLE_MS <= AUTO_EXPAND_SCROLL_IDLE_MS &&
      pointerFastPathMatches(candidate)
    ) {
      if (clickCurrentViewportIntentCandidate(candidate)) {
        clearAutoExpandViewportIntent();
        return true;
      }
    }
    if (
      intentCandidatesMatch(candidate, autoExpandDominantCandidate) &&
      autoExpandViewportIntentTimer !== null
    ) {
      return true;
    }
    clearAutoExpandViewportIntent();
    autoExpandDominantCandidate = candidate;
    const generation = autoExpandViewportIntentGeneration;
    autoExpandViewportIntentTimer = setTimeout(() => {
      autoExpandViewportIntentTimer = null;
      if (generation !== autoExpandViewportIntentGeneration) return;
      const current = dominantAutoExpandCandidate();
      if (!intentCandidatesMatch(current, candidate)) {
        clearAutoExpandViewportIntent();
        if (current) reconcileAutoExpandViewportIntent();
        return;
      }
      clearAutoExpandViewportIntent();
      clickCurrentViewportIntentCandidate(current);
    }, AUTO_EXPAND_VIEWPORT_INTENT_MS);
    return true;
  }

  function scheduleAutoExpandScrollIdle(resetDeadline = false) {
    const root = latestRecommendedRoot;
    if (
      !pageCleanupPreferences.autoExpandLongPosts ||
      !isAutoExpandLongPostRoute() ||
      !root
    ) {
      clearAutoExpandScrollIdleTimer();
      return false;
    }
    if (resetDeadline) clearAutoExpandScrollIdleTimer();
    if (autoExpandScrollIdleTimer !== null) return false;
    const epoch = autoExpandScrollEpoch;
    autoExpandScrollIdleTimer = setTimeout(() => {
      autoExpandScrollIdleTimer = null;
      if (
        epoch !== autoExpandScrollEpoch ||
        latestRecommendedRoot !== root ||
        !pageCleanupPreferences.autoExpandLongPosts ||
        !isAutoExpandLongPostRoute()
      ) {
        return;
      }
      autoExpandScrollIsIdle = true;
      reconcileCurrentPageFeed();
    }, AUTO_EXPAND_SCROLL_IDLE_MS);
    return true;
  }

  function handleAutoExpandRelevantScroll() {
    autoExpandScrollEpoch += 1;
    autoExpandScrollIsIdle = false;
    cancelAutoExpandGeometryConfirmation();
    clearAutoExpandViewportIntent();
    scheduleAutoExpandScrollIdle(true);
    schedulePageFeedReconcile();
  }

  function handleAutoExpandPointerMove(event) {
    if (
      !event ||
      !Number.isFinite(event.clientX) ||
      !Number.isFinite(event.clientY)
    ) {
      return;
    }
    autoExpandPointerKnown = true;
    autoExpandPointerX = event.clientX;
    autoExpandPointerY = event.clientY;
    if (
      autoExpandScrollIsIdle &&
      autoExpandViewportHasCandidate &&
      autoExpandExpandedEpoch !== autoExpandScrollEpoch
    ) {
      schedulePageFeedReconcile(true);
    }
  }

  function teardownAutoExpandScrollTracking() {
    clearAutoExpandScrollIdleTimer();
    cancelAutoExpandGeometryConfirmation();
    clearAutoExpandViewportIntent();
    for (const target of autoExpandScrollTargets) {
      target.removeEventListener?.("scroll", handleAutoExpandRelevantScroll);
    }
    autoExpandScrollTargets = [];
    if (autoExpandPointerTarget) {
      autoExpandPointerTarget.removeEventListener?.(
        "pointermove",
        handleAutoExpandPointerMove
      );
    }
    autoExpandPointerTarget = null;
    autoExpandViewportHasCandidate = false;
    autoExpandPointerKnown = false;
    autoExpandPointerX = 0;
    autoExpandPointerY = 0;
    autoExpandScrollEpoch = 0;
    autoExpandExpandedEpoch = -1;
    autoExpandScrollIsIdle = false;
  }

  function installAutoExpandScrollTracking() {
    const targets = [window, latestRecommendedRoot].filter(
      (target, index, all) =>
        target &&
        typeof target.addEventListener === "function" &&
        all.indexOf(target) === index
    );
    if (
      targets.length === autoExpandScrollTargets.length &&
      targets.every((target, index) => target === autoExpandScrollTargets[index])
    ) {
      return;
    }
    teardownAutoExpandScrollTracking();
    autoExpandScrollTargets = targets;
    for (const target of autoExpandScrollTargets) {
      target.addEventListener("scroll", handleAutoExpandRelevantScroll, {
        passive: true,
      });
    }
    autoExpandPointerTarget = window;
    autoExpandPointerTarget.addEventListener(
      "pointermove",
      handleAutoExpandPointerMove,
      { passive: true }
    );
    scheduleAutoExpandScrollIdle();
  }

  function clickValidatedLongPostControl(control, validated) {
    if (
      !validated ||
      !autoExpandScrollIsIdle ||
      autoExpandExpandedEpoch === autoExpandScrollEpoch ||
      longPostClickedControlStates.get(control) === validated.identity
    ) {
      return false;
    }
    autoExpandExpandedEpoch = autoExpandScrollEpoch;
    longPostClickedControlStates.set(control, validated.identity);
    if (longPostIntersectionObserver) {
      longPostIntersectionObserver.unobserve(control);
    }
    longPostObservedControls.delete(control);
    if (typeof control.click === "function") control.click();
    return true;
  }

  function registerLongPostControls(card) {
    if (!card || typeof card.querySelectorAll !== "function") {
      return;
    }
    for (const control of card.querySelectorAll(".expand")) {
      const validated = inspectLongPostControl(control);
      if (!validated) continue;
      if (longPostClickedControlStates.get(control) === validated.identity) {
        if (longPostIntersectionObserver) {
          longPostIntersectionObserver.unobserve(control);
        }
        longPostObservedControls.delete(control);
        continue;
      }
      if (!longPostIntersectionObserver || longPostObservedControls.has(control)) {
        continue;
      }
      longPostObservedControls.add(control);
      longPostIntersectionObserver.observe(control);
    }
  }

  function pruneLongPostControls() {
    if (!longPostIntersectionObserver) return;
    for (const control of [...longPostObservedControls]) {
      if (inspectLongPostControl(control)) continue;
      longPostIntersectionObserver.unobserve(control);
      longPostObservedControls.delete(control);
    }
  }

  function processLongPostIntersections(entries) {
    for (const entry of entries) {
      if (
        !entry.isIntersecting ||
        entry.intersectionRatio < AUTO_EXPAND_INTERSECTION_RATIO
      ) {
        continue;
      }
      const control = entry.target;
      const validated = validateLongPostExpandControl(control);
      if (!validated) continue;
      if (!autoExpandScrollIsIdle) scheduleAutoExpandScrollIdle();
      else schedulePageFeedReconcile();
    }
  }

  function teardownLongPostAutoExpand() {
    teardownAutoExpandScrollTracking();
    if (longPostIntersectionObserver) {
      longPostIntersectionObserver.disconnect();
    }
    longPostIntersectionObserver = null;
    longPostObservedControls.clear();
    longPostClickedControlStates = new WeakMap();
  }

  function syncLongPostAutoExpand() {
    if (
      !pageCleanupPreferences.autoExpandLongPosts ||
      !isAutoExpandLongPostRoute() ||
      !latestRecommendedRoot
    ) {
      teardownLongPostAutoExpand();
      return false;
    }
    if (
      !longPostIntersectionObserver &&
      typeof IntersectionObserver === "function"
    ) {
      longPostIntersectionObserver = new IntersectionObserver(
        processLongPostIntersections,
        { threshold: AUTO_EXPAND_INTERSECTION_RATIO }
      );
    }
    installAutoExpandScrollTracking();
    pruneLongPostControls();
    return true;
  }

  function reconcileCurrentPageFeed() {
    const root = latestRecommendedRoot;
    if (!root || !pageFeedFeaturesAreActiveForRoute()) {
      return false;
    }
    if (findLatestFeedRoot() !== root) {
      installLatestFeedRecommendationFilter();
      return false;
    }
    const autoExpandActive = syncLongPostAutoExpand();
    // Each feed feature is switched on its own; the friend-notes entries need
    // neither the promotion filter nor auto-expand to be enabled.
    const friendNotesActive = syncFeedFriendNotes();
    for (const card of root.querySelectorAll(".wbpro-scroller-item")) {
      applyLatestRecommendedVisibility(card);
      if (autoExpandActive) registerLongPostControls(card);
      if (friendNotesActive) reconcileFeedFriendNoteCard(card);
    }
    if (friendNotesActive) pruneFeedFriendNoteEntries(root);
    reconcileStrongTipsAdModules(root);
    if (autoExpandActive) reconcileAutoExpandViewportIntent();
    else clearAutoExpandViewportIntent();
    return true;
  }

  function cancelPageFeedReconcile() {
    if (pageFeedReconcileHandle === null) return;
    const handle = pageFeedReconcileHandle;
    const usedAnimationFrame = pageFeedReconcileUsesAnimationFrame;
    pageFeedReconcileHandle = null;
    pageFeedReconcileUsesAnimationFrame = false;
    if (
      usedAnimationFrame &&
      typeof cancelAnimationFrame === "function"
    ) {
      cancelAnimationFrame(handle);
    } else {
      clearTimeout(handle);
    }
  }

  // Pointer movement can change reading intent, but cannot change promotions
  // or note entries. A DOM mutation in the same frame still needs a full pass.
  function schedulePageFeedReconcile(intentOnly = false) {
    if (pageFeedReconcileHandle !== null) {
      if (!intentOnly) pageFeedIntentOnly = false;
      return false;
    }
    pageFeedIntentOnly = intentOnly;
    const callback = () => {
      pageFeedReconcileHandle = null;
      pageFeedReconcileUsesAnimationFrame = false;
      if (pageFeedIntentOnly) reconcileAutoExpandViewportIntent();
      else reconcileCurrentPageFeed();
    };
    if (typeof requestAnimationFrame === "function") {
      pageFeedReconcileUsesAnimationFrame = true;
      pageFeedReconcileHandle = requestAnimationFrame(callback);
    } else {
      pageFeedReconcileHandle = setTimeout(callback, 0);
    }
    return true;
  }

  // A subtree observer cannot see its own removal. Watch direct children
  // along the path to the page, never the whole document subtree.
  function observePageAncestors(observer, root) {
    for (let parent = root.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true });
      if (parent === document.body) break;
    }
  }

  function observePageRegion(root, options, onMutation) {
    const observer = new MutationObserver((changes) => {
      // Vue can move an existing region to a different parent. Its identity
      // stays the same, but its next replacement will occur on a new path.
      if (root.isConnected !== false && changes.some((change) =>
        !root.contains(change.target) && Array.from(change.removedNodes || []).some((node) => node.contains(root))
      )) {
        observer.disconnect();
        watch();
      }
      onMutation(changes);
    });
    function watch() {
      if (root !== document.body) observePageAncestors(observer, root);
      observer.observe(root, options);
    }
    watch();
    return observer;
  }

  // After the short discovery window, listen only for structural changes
  // to the main column and its ancestors. Do not poll or watch the body subtree.
  function observePageLayout(ready, resume) {
    const layout = () => document.querySelector("main") || document.querySelector(".homeWrap") ||
      document.getElementById("app") || document.body;
    const host = layout();
    return observePageRegion(host, { childList: true }, () => {
      if (ready() || layout() !== host) resume();
    });
  }

  function observeFeedDiscovery(host, onMutation) {
    return observePageRegion(host, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["id", "class"],
    }, onMutation);
  }

  function processLatestRecommendedMutations(mutations) {
    if (findLatestFeedRoot() !== latestRecommendedRoot) {
      installLatestFeedRecommendationFilter();
      return;
    }
    if (!mutations.length || mutations.some((m) => latestRecommendedRoot?.contains(m.target))) {
      schedulePageFeedReconcile();
    }
  }

  function clearLatestRecommendedMarkers(root) {
    if (!root || typeof root.querySelectorAll !== "function") return;
    for (const card of root.querySelectorAll(
      `.${LATEST_RECOMMENDED_HIDDEN_CLASS}`
    )) {
      setToolkitClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS, false);
    }
    for (const module of root.querySelectorAll(
      `.${STRONG_FEED_PROMOTION_HIDDEN_CLASS}`
    )) {
      setToolkitClass(module, STRONG_FEED_PROMOTION_HIDDEN_CLASS, false);
    }
  }

  function findLatestFeedRoot() {
    if (typeof document.getElementById !== "function") return null;
    const root = document.getElementById("scroller");
    return hasClass(root, "vue-recycle-scroller") ? root : null;
  }

  function findPageFeedDiscoveryHost() {
    if (typeof document.querySelector !== "function") return null;
    if (
      resolveProfileRouteTargetUid() !== null &&
      autoExpandIsActiveForRoute()
    ) {
      return document.querySelector("main");
    }
    return document.querySelector(".homeWrap");
  }

  function awaitingCustomProfileHeader() {
    return pageCleanupPreferences.autoExpandLongPosts &&
      location.origin === WEIBO_MAIN_ORIGIN && couldBeCustomProfilePathname(location.pathname) &&
      resolveProfileRouteTargetUid() === null;
  }

  function currentPageFeedDiscoveryRouteKey() {
    return (pageFeedFeaturesAreActiveForRoute() || awaitingCustomProfileHeader()) &&
      typeof location?.href === "string"
      ? location.href
      : null;
  }

  function cancelPageFeedRootDiscovery() {
    if (pageFeedRootDiscoveryTimer !== null) {
      clearTimeout(pageFeedRootDiscoveryTimer);
    }
    pageFeedRootDiscoveryTimer = null;
    pageFeedRootDiscoveryAttempts = 0;
    pageFeedRootDiscoveryRouteKey = null;
  }

  function schedulePageFeedRootDiscovery() {
    const routeKey = currentPageFeedDiscoveryRouteKey();
    if (routeKey === null || (findLatestFeedRoot() && !awaitingCustomProfileHeader())) {
      cancelPageFeedRootDiscovery();
      return false;
    }
    if (
      pageFeedRootDiscoveryTimer !== null &&
      pageFeedRootDiscoveryRouteKey === routeKey
    ) {
      return false;
    }
    if (
      pageFeedRootDiscoveryTimer !== null ||
      pageFeedRootDiscoveryRouteKey !== routeKey
    ) {
      cancelPageFeedRootDiscovery();
    }
    pageFeedRootDiscoveryRouteKey = routeKey;
    pageFeedRootDiscoveryTimer = setTimeout(() => {
      pageFeedRootDiscoveryTimer = null;
      if (currentPageFeedDiscoveryRouteKey() !== routeKey) {
        cancelPageFeedRootDiscovery();
        return;
      }
      if (pageFeedFeaturesAreActiveForRoute() && (findLatestFeedRoot() || findPageFeedDiscoveryHost())) {
        pageFeedRootDiscoveryAttempts = 0;
        pageFeedRootDiscoveryRouteKey = null;
        installLatestFeedRecommendationFilter();
        return;
      }
      pageFeedRootDiscoveryAttempts += 1;
      if (
        pageFeedRootDiscoveryAttempts >=
        PAGE_FEED_ROOT_DISCOVERY_MAX_ATTEMPTS
      ) {
        cancelPageFeedRootDiscovery();
        if (pageFeedFeaturesAreActiveForRoute() && typeof MutationObserver === "function") {
          latestRecommendedDiscoveryObserver = observePageLayout(
            () => findLatestFeedRoot() || findPageFeedDiscoveryHost(),
            () => {
              disconnectLatestRecommendedDiscoveryObserver();
              installLatestFeedRecommendationFilter();
            }
          );
        }
        return;
      }
      schedulePageFeedRootDiscovery();
    }, PAGE_FEED_ROOT_DISCOVERY_DELAY_MS);
    return true;
  }

  function disconnectLatestRecommendedDiscoveryObserver() {
    if (latestRecommendedDiscoveryObserver) {
      latestRecommendedDiscoveryObserver.disconnect();
    }
    latestRecommendedDiscoveryObserver = null;
    latestRecommendedDiscoveryHost = null;
  }

  function teardownLatestFeedRecommendationFilter() {
    teardownFeedFriendNotes();
    if (
      !latestRecommendedObserver &&
      !latestRecommendedRoot &&
      !latestRecommendedDiscoveryObserver &&
      !latestRecommendedDiscoveryHost &&
      !longPostIntersectionObserver &&
      pageFeedRootDiscoveryTimer === null &&
      pageFeedReconcileHandle === null
    ) {
      return;
    }
    cancelPageFeedRootDiscovery();
    cancelPageFeedReconcile();
    teardownLongPostAutoExpand();
    if (latestRecommendedObserver) latestRecommendedObserver.disconnect();
    disconnectLatestRecommendedDiscoveryObserver();
    clearLatestRecommendedMarkers(latestRecommendedRoot);
    latestRecommendedObserver = null;
    latestRecommendedRoot = null;
  }

  function installLatestFeedRecommendationFilter() {
    if (!pageFeedFeaturesAreActiveForRoute()) {
      teardownLatestFeedRecommendationFilter();
      if (awaitingCustomProfileHeader()) schedulePageFeedRootDiscovery();
      return false;
    }
    const root = findLatestFeedRoot();
    if (!root) {
      cancelPageFeedReconcile();
      if (latestRecommendedObserver) {
        latestRecommendedObserver.disconnect();
        clearLatestRecommendedMarkers(latestRecommendedRoot);
        latestRecommendedObserver = null;
        latestRecommendedRoot = null;
      }
      teardownLongPostAutoExpand();
      teardownFeedFriendNotes();
      const discoveryHost = findPageFeedDiscoveryHost();
      if (
        latestRecommendedDiscoveryObserver &&
        (latestRecommendedDiscoveryHost !== discoveryHost ||
          latestRecommendedDiscoveryHost?.isConnected === false)
      ) {
        disconnectLatestRecommendedDiscoveryObserver();
      }
      if (
        !latestRecommendedDiscoveryObserver &&
        discoveryHost &&
        discoveryHost.isConnected !== false
      ) {
        cancelPageFeedRootDiscovery();
        latestRecommendedDiscoveryHost = discoveryHost;
        latestRecommendedDiscoveryObserver = observeFeedDiscovery(discoveryHost, () => {
          if (!pageFeedFeaturesAreActiveForRoute()) {
            teardownLatestFeedRecommendationFilter();
            return;
          }
          if (findLatestFeedRoot() || findPageFeedDiscoveryHost() !== discoveryHost) {
            installLatestFeedRecommendationFilter();
          }
        });
      } else if (!latestRecommendedDiscoveryObserver) {
        schedulePageFeedRootDiscovery();
      }
      return false;
    }
    cancelPageFeedRootDiscovery();
    disconnectLatestRecommendedDiscoveryObserver();
    if (latestRecommendedRoot === root && latestRecommendedObserver) {
      cancelPageFeedReconcile();
      reconcileCurrentPageFeed();
      return true;
    }
    cancelPageFeedReconcile();
    if (latestRecommendedObserver) latestRecommendedObserver.disconnect();
    teardownLongPostAutoExpand();
    clearLatestRecommendedMarkers(latestRecommendedRoot);
    latestRecommendedRoot = root;
    latestRecommendedObserver = observePageRegion(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      // href: a recycled card can be given another post's links before any of
      // its other observed attributes change.
      attributeFilter: ["id", "data-index", "data-active", "class", "href", "hidden", "aria-hidden"],
    }, processLatestRecommendedMutations);
    reconcileCurrentPageFeed();
    return true;
  }

  function extractProfileHeaderAnchorUid(anchor) {
    if (!anchor || anchor.tagName !== "A" || hasClass(anchor, "wfr-root")) {
      return null;
    }
    const rawHref =
      typeof anchor.getAttribute === "function"
        ? anchor.getAttribute("href")
        : anchor.href;
    if (typeof rawHref !== "string" || rawHref.trim() === "") return null;
    try {
      const url = new URL(rawHref, WEIBO_MAIN_ORIGIN);
      if (url.origin !== WEIBO_MAIN_ORIGIN) return null;
      const match =
        /^\/u\/([1-9]\d*)(?:\/|$)/.exec(url.pathname) ||
        /^\/u\/page\/(?:follow|fans)\/([1-9]\d*)(?:\/|$)/.exec(url.pathname);
      return match ? normalizeStableUid(match[1]) : null;
    } catch (_) {
      return null;
    }
  }

  // A custom URL has no UID of its own. Inspect and watch only the native
  // header sections before the tab strip, never the feed or our own panels.
  function profileHeaderSections(point) {
    const sections = [];
    let cursor = point.before;
    while (cursor && cursor !== point.main) {
      const parent = cursor.parentElement || cursor.parentNode;
      if (!parent) break;
      for (const sibling of elementChildren(parent)) {
        if (sibling === cursor) break;
        if (!inProfileContent(sibling) && sibling.id !== PROFILE_EXTRAS_ID &&
            sibling.id !== PROFILE_FRIEND_NOTES_ID) sections.push(sibling);
      }
      cursor = parent;
    }
    return sections;
  }

  function resolveProfileTargetUidFromDom() {
    if (
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      !couldBeCustomProfilePathname(location.pathname)
    ) {
      return null;
    }
    const point = findProfileExtrasInsertionPoint();
    if (!point) return null;
    const uids = new Set();
    for (const section of profileHeaderSections(point)) {
      const anchors = section.tagName === "A" ? [section] : section.querySelectorAll("a");
      for (const anchor of anchors) {
        const uid = extractProfileHeaderAnchorUid(anchor);
        if (uid === null) continue;
        uids.add(uid);
        if (uids.size > 1) return null;
      }
    }
    return uids.size === 1 ? [...uids][0] : null;
  }

  function resolveProfileRouteTargetUid() {
    if (
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      typeof location.pathname !== "string"
    ) {
      return null;
    }
    const pathUid = parseProfileUidFromPath(location.pathname);
    if (pathUid !== null) return pathUid;
    return resolveProfileTargetUidFromDom();
  }

  function profileVisitStorageKey(ownerUid) {
    return PROFILE_VISIT_STORAGE_PREFIX + ownerUid;
  }

  function isValidProfileVisitMap(value) {
    if (!isPlainObject(value)) return false;
    for (const [uid, record] of Object.entries(value)) {
      if (
        normalizeStableUid(uid) !== uid ||
        !isPlainObject(record) ||
        !Number.isSafeInteger(record.count) ||
        record.count < 1 ||
        typeof record.lastVisitedAt !== "string" ||
        !Number.isFinite(Date.parse(record.lastVisitedAt))
      ) {
        return false;
      }
    }
    return true;
  }

  function loadProfileVisits(ownerUid) {
    try {
      const stored = GM_getValue(profileVisitStorageKey(ownerUid), null);
      if (stored === null || typeof stored === "undefined") {
        return { ok: true, visits: {} };
      }
      return isValidProfileVisitMap(stored)
        ? { ok: true, visits: stored }
        : { ok: false, failureKind: "STORAGE_ERROR" };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  const MAX_PROFILE_VISIT_ENTRIES = 2000;
  const PROFILE_VISIT_LOCK_PREFIX = "weibo-toolkit-profile-visits-";

  async function withProfileVisitsLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      PROFILE_VISIT_LOCK_PREFIX + ownerUid,
      transaction
    );
  }

  function isValidProfileVisitBackupState(value) {
    return (
      isValidProfileVisitMap(value) &&
      Object.keys(value).length <= MAX_PROFILE_VISIT_ENTRIES
    );
  }

  function loadProfileVisitsForBackup(ownerUid) {
    try {
      const stored = GM_getValue(profileVisitStorageKey(ownerUid), null);
      if (stored === null || typeof stored === "undefined") {
        return { ok: true, visits: null };
      }
      return isValidProfileVisitBackupState(stored)
        ? { ok: true, visits: stored }
        : {
            ok: false,
            failureKind: "STORAGE_ERROR",
            reason: "PROFILE_VISITS_UNREADABLE",
          };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "PROFILE_VISITS_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function trimProfileVisitEntries(visits, protectedUid) {
    const uids = Object.keys(visits);
    if (uids.length <= MAX_PROFILE_VISIT_ENTRIES) return visits;
    const removable = uids
      .filter((uid) => uid !== protectedUid)
      .sort(
        (left, right) =>
          Date.parse(visits[left].lastVisitedAt) -
            Date.parse(visits[right].lastVisitedAt) ||
          left.localeCompare(right)
      );
    const excess = uids.length - MAX_PROFILE_VISIT_ENTRIES;
    const trimmed = { ...visits };
    for (let index = 0; index < excess && index < removable.length; index += 1) {
      delete trimmed[removable[index]];
    }
    return trimmed;
  }

  function recordProfileVisit(ownerUid, targetUid, visitedAt) {
    const loaded = loadProfileVisits(ownerUid);
    if (!loaded.ok) return loaded;
    const previous = hasOwn(loaded.visits, targetUid)
      ? loaded.visits[targetUid]
      : null;
    if (previous !== null && previous.count >= Number.MAX_SAFE_INTEGER) {
      return { ok: false, failureKind: "STORAGE_ERROR" };
    }
    const nextRecord = {
      count: previous === null ? 1 : previous.count + 1,
      lastVisitedAt: visitedAt,
    };
    const nextVisits = trimProfileVisitEntries(
      { ...loaded.visits, [targetUid]: nextRecord },
      targetUid
    );
    try {
      GM_setValue(profileVisitStorageKey(ownerUid), nextVisits);
      const saved = GM_getValue(profileVisitStorageKey(ownerUid), null);
      if (
        !isValidProfileVisitMap(saved) ||
        !hasOwn(saved, targetUid) ||
        saved[targetUid].count !== nextRecord.count ||
        saved[targetUid].lastVisitedAt !== visitedAt
      ) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      return {
        ok: true,
        count: nextRecord.count,
        lastVisitedAt: visitedAt,
        previousVisitedAt: previous === null ? null : previous.lastVisitedAt,
      };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // A directory needs one recent observation, one earliest date and the
  // distinct names per person. Imported arrays can arrive out of order
  // and include timestamps from different time zones.
  function createProfileLocalFactsAccumulator() {
    return {
      names: new Map(),
      order: 0,
      eventCount: 0,
      earliest: Infinity,
      latest: -Infinity,
      recent: null,
      currentName: null,
      currentAt: -Infinity,
      fallbackName: null,
      fallbackAt: -Infinity,
      finalized: null,
    };
  }

  function observeProfileName(acc, name, time, current) {
    if (typeof name !== "string" || !name.trim() || !Number.isFinite(time)) return;
    acc.earliest = Math.min(time, acc.earliest);
    const seen = acc.names.get(name);
    if (!seen || time < seen.time) acc.names.set(name, { name, time, order: acc.order++ });
    if (current && time > acc.currentAt) {
      acc.currentName = name;
      acc.currentAt = time;
    }
    // A disappearance may be the only source of a name. The timestamp is
    // when the account was missing, not when its name was last observed.
    if (time >= acc.fallbackAt) {
      acc.fallbackName = name;
      acc.fallbackAt = time;
    }
  }

  function observeProfileEvent(acc, event, observedAt, label) {
    const time = Date.parse(observedAt);
    acc.eventCount++;
    acc.earliest = Math.min(time, acc.earliest);
    if (time > acc.latest) {
      acc.latest = time;
      acc.recent = { observedAt, label };
    }
    if (event.type === EVENT.SCREEN_NAME_CHANGED) {
      observeProfileName(acc, event.previous.screenName, time, false);
      observeProfileName(acc, event.current.screenName, time, true);
    } else {
      observeProfileName(acc, event.displayName, time, !isDisappearance(event));
    }
  }

  function emptyProfileLocalFacts() {
    return {
      eventCount: 0,
      currentName: null,
      currentNameObservedAt: null,
      historicalNames: [],
      earliestLocalRecord: null,
      recentRelationshipEvent: null,
    };
  }

  function finalizeProfileLocalFactsAccumulator(acc) {
    if (!acc) return emptyProfileLocalFacts();
    if (acc.finalized) return acc.finalized;
    const currentName = acc.currentName ?? acc.fallbackName;
    const historicalNames = [...acc.names.values()]
      .filter(({ name }) => name !== currentName)
      .sort((a, b) => a.time - b.time || a.order - b.order)
      .map(({ name }) => name);
    acc.finalized = {
      eventCount: acc.eventCount,
      currentName,
      currentNameObservedAt: Number.isFinite(acc.currentAt) ? new Date(acc.currentAt).toISOString() : null,
      historicalNames,
      earliestLocalRecord: Number.isFinite(acc.earliest) ? new Date(acc.earliest).toISOString() : null,
      recentRelationshipEvent: acc.recent,
    };
    return acc.finalized;
  }

  function collectProfileLocalFacts(friendState, followerState, targetUid = null) {
    const buckets = new Map();
    const bucketFor = (uid) => {
      let bucket = buckets.get(uid);
      if (!bucket) {
        bucket = createProfileLocalFactsAccumulator();
        buckets.set(uid, bucket);
      }
      return bucket;
    };
    function observeSnapshot(snapshot) {
      if (!snapshot) return;
      const at = Date.parse(snapshot.capturedAt);
      for (const record of snapshot.records) {
        if (targetUid !== null && record.uid !== targetUid) continue;
        observeProfileName(bucketFor(record.uid), record.screenName, at, true);
      }
    }
    observeSnapshot(friendState?.latestSnapshot);
    for (const event of friendState?.events || []) {
      if (targetUid !== null && event.subjectUid !== targetUid) continue;
      observeProfileEvent(bucketFor(event.subjectUid), event, event.detectedAt, EVENT_LABELS[event.type]);
    }
    observeSnapshot(followerState?.latestSnapshot);
    for (const event of followerState?.events || []) {
      if (targetUid !== null && event.uid !== targetUid) continue;
      observeProfileEvent(bucketFor(event.uid), event, event.observedAt, FOLLOWER_EVENT_LABELS[event.type]);
    }
    return buckets;
  }

  function buildProfileLocalFactsIndex(friendState, followerState) {
    const shared = panelCache && panelCache.radar?.state === friendState && panelCache.followers?.state === followerState;
    if (shared && panelCache.facts) return panelCache.facts;
    const buckets = collectProfileLocalFacts(friendState, followerState);
    const index = {
      matchingName(targetUid, needle) {
        const bucket = buckets.get(targetUid);
        if (!bucket || !needle) return null;
        if (bucket.needle !== needle) {
          bucket.needle = needle;
          bucket.match = bucket.currentName?.toLowerCase().includes(needle) ? bucket.currentName : null;
          if (!bucket.match) {
            for (const name of bucket.names.keys()) {
              if (name.toLowerCase().includes(needle)) {
                bucket.match = name;
                break;
              }
            }
          }
        }
        return bucket.match;
      },
      currentName(targetUid) {
        const bucket = buckets.get(targetUid);
        return bucket?.currentName ?? bucket?.fallbackName ?? null;
      },
      eventCount(targetUid) {
        return buckets.get(targetUid)?.eventCount || 0;
      },
      get(targetUid) {
        return finalizeProfileLocalFactsAccumulator(buckets.get(targetUid));
      },
    };
    if (shared) panelCache.facts = index;
    return index;
  }

  function deriveProfileLocalFacts(targetUid, friendState, followerState) {
    if (panelCache?.facts && panelCache.radar.state === friendState && panelCache.followers.state === followerState) {
      return panelCache.facts.get(targetUid);
    }
    const buckets = collectProfileLocalFacts(friendState, followerState, targetUid);
    return finalizeProfileLocalFactsAccumulator(buckets.get(targetUid));
  }

  function loadProfileLocalFacts(ownerUid, targetUid) {
    const friend = loadState(ownerUid);
    const follower = loadFollowerState(ownerUid);
    return deriveProfileLocalFacts(
      targetUid,
      friend.ok ? friend.state : null,
      follower.ok ? follower.state : null
    );
  }

  function normalizeProfileTabText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, "").trim() : "";
  }

  function inProfileContent(node) {
    return node.tagName === "ARTICLE" || node.id === "scroller" ||
      hasClass(node, "wbpro-scroller-item") || hasClass(node, "wfr-root");
  }

  function collectProfileTabLabels(root, labels) {
    if (!root || root.nodeType !== 1 || inProfileContent(root)) return;
    const children = elementChildren(root);
    if (children.length === 0) {
      const text = normalizeProfileTabText(root.textContent);
      if (PROFILE_TAB_LABELS.includes(text)) labels.add(text);
      return;
    }
    for (const child of children) collectProfileTabLabels(child, labels);
  }

  function findProfileExtrasInsertionPoint() {
    if (typeof document.querySelector !== "function") return null;
    const main = document.querySelector("main");
    if (!main) return null;
    const stack = [main];
    while (stack.length > 0) {
      const node = stack.pop();
      if (inProfileContent(node)) continue;
      const children = elementChildren(node);
      if (children.length) {
        for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
        continue;
      }
      if (normalizeProfileTabText(node.textContent) !== "微博") continue;
      let candidate = node.parentElement;
      for (let depth = 0; candidate && candidate !== main && depth < 7; depth += 1) {
        const labels = new Set();
        collectProfileTabLabels(candidate, labels);
        if (labels.has("微博") && labels.size >= 3 && candidate.parentElement) {
          return { main, host: candidate.parentElement, before: candidate };
        }
        candidate = candidate.parentElement;
      }
    }
    return null;
  }

  function formatProfileDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const pad = (part) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
      date.getDate()
    )}`;
  }

  function formatProfileVisitTime(value, nowValue = Date.now()) {
    const visited = new Date(value);
    const now = new Date(nowValue);
    if (Number.isNaN(visited.getTime()) || Number.isNaN(now.getTime())) {
      return formatMinute(value);
    }
    const visitedDay = Date.UTC(
      visited.getFullYear(),
      visited.getMonth(),
      visited.getDate()
    );
    const currentDay = Date.UTC(
      now.getFullYear(),
      now.getMonth(),
      now.getDate()
    );
    const daysAgo = Math.round((currentDay - visitedDay) / 86400000);
    const time = `${String(visited.getHours()).padStart(2, "0")}:${String(
      visited.getMinutes()
    ).padStart(2, "0")}`;
    if (daysAgo === 0) return `今天 ${time}`;
    if (daysAgo === 1) return `昨天 ${time}`;
    if (daysAgo >= 2 && daysAgo <= 6) return `${daysAgo} 天前`;
    return formatProfileDate(value);
  }

  function addProfileLine(
    root,
    label,
    value,
    exactTime = null,
    valueTitle = null
  ) {
    const row = createElement("p", null, "wfr-profile-row");
    row.append(createElement("span", `${label}：`, "wfr-profile-label"));
    const displayedValue = createElement("span", String(value));
    if (exactTime !== null) {
      displayedValue.title = formatMinute(exactTime);
    } else if (valueTitle !== null) {
      displayedValue.title = valueTitle;
    }
    row.append(displayedValue);
    root.append(row);
  }

  function closeProfileNicknamePopover(restoreFocus = false) {
    const active = activeProfileNicknamePopover;
    if (active === null) return;
    activeProfileNicknamePopover = null;
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener("click", active.onDocumentClick, true);
      document.removeEventListener("keydown", active.onKeydown);
    }
    if (active.root.parentNode) {
      active.root.parentNode.removeChild(active.root);
    }
    active.trigger.setAttribute("aria-expanded", "false");
    if (restoreFocus && typeof active.trigger.focus === "function") {
      active.trigger.focus();
    }
  }

  function collectFocusableControls(root, active = null) {
    const focusables = [];
    if (!root) return focusables;
    const visit = (parent) => {
      const closedDetails = parent.tagName === "DETAILS" && !parent.open;
      for (const child of elementChildren(parent)) {
        if (child.hidden) continue;
        if (closedDetails && child.tagName !== "SUMMARY") continue;
        const tabIndexAttr =
          typeof child.getAttribute === "function"
            ? child.getAttribute("tabindex")
            : null;
        const tag = child.tagName;
        const inherentlyFocusable =
          tag === "BUTTON" ||
          tag === "INPUT" ||
          tag === "SELECT" ||
          tag === "TEXTAREA" ||
          tag === "SUMMARY" ||
          (tag === "A" &&
            Boolean(
              child.href ||
                (typeof child.getAttribute === "function" &&
                  child.getAttribute("href"))
            ));
        if (
          !child.disabled &&
          (child === active || (tabIndexAttr !== "-1" && (inherentlyFocusable || tabIndexAttr === "0"))) &&
          (typeof child.getClientRects !== "function" ||
            child.getClientRects().length > 0)
        ) {
          focusables.push(child);
        }
        visit(child);
      }
    };
    visit(root);
    return focusables;
  }

  function trapDialogTabKey(event, root) {
    if (!event || event.key !== "Tab" || !root) return;
    // A programmatically focused result (tabindex=-1) is a starting point
    // in document order. Only wrap at the edges or after focus was lost.
    const active = document.activeElement;
    const controls = collectFocusableControls(root, active);
    const index = controls.indexOf(active);
    if (index >= 0 && (event.shiftKey ? index > 0 : index < controls.length - 1)) return;
    event.preventDefault();
    const target = event.shiftKey ? controls[controls.length - 1] : controls[0];
    if (target) target.focus();
  }

  function longNicknameList(names) {
    return names.length > 3 || names.join("、").length > 60;
  }

  function appendNicknamePages(container, names) {
    const ownerUid = determineCurrentUid().uid;
    const list = createElement("ul", null, "wfr-profile-name-list");
    container.append(list);
    const pages = Math.ceil(names.length / FRIEND_NOTES_PAGE_SIZE);
    const prev = createFriendNoteButton("上一页");
    const next = createFriendNoteButton("下一页");
    const counter = createElement("span", null, "wfr-muted");
    let page = 0;
    function renderPage() {
      const start = page * FRIEND_NOTES_PAGE_SIZE;
      clearNode(list);
      for (const name of names.slice(start, start + FRIEND_NOTES_PAGE_SIZE)) list.append(createElement("li", name));
      list.scrollTop = 0;
      prev.disabled = page === 0;
      next.disabled = page + 1 >= pages;
      counter.textContent = `${page + 1} / ${pages}`;
    }
    if (pages > 1) {
      const nav = createElement("div", null, "wfr-name-pages");
      counter.setAttribute("role", "status");
      for (const [button, step] of [[prev, -1], [next, 1]]) {
        button.setAttribute("aria-label", button.textContent + "昵称");
        button.addEventListener("click", () => {
          if (!isCurrentOwner(ownerUid)) {
            clearNode(container);
            if (container.tagName === "DETAILS") container.open = false;
            else closeProfileNicknamePopover();
            syncRelationshipOwner();
            return;
          }
          page += step;
          renderPage();
          if (button.disabled) (button === next ? prev : next).focus();
        });
      }
      nav.append(prev, counter, next);
      container.append(nav);
    }
    renderPage();
  }

  function accountDisclosure(label, className, render) {
    const ownerUid = determineCurrentUid().uid;
    const details = createElement("details", null, className);
    details.append(createElement("summary", label));
    details.addEventListener("toggle", () => {
      if (!details.open) {
        while (details.children.length > 1) details.removeChild(details.children[1]);
      } else if (!isCurrentOwner(ownerUid)) {
        details.open = false;
        clearNode(details);
        syncRelationshipOwner();
      } else if (details.children.length === 1) render(details);
    });
    return details;
  }

  function nicknameDisclosure(label, names) {
    return accountDisclosure(`${label} · ${names.length} 个`, "wfr-alias-list",
      (details) => appendNicknamePages(details, names));
  }

  function openProfileNicknamePopover(trigger, names) {
    if (!trigger || !trigger.parentNode || !Array.isArray(names)) return false;
    closeProfileNicknamePopover();
    const popover = createElement(
      "div",
      null,
      "wfr-profile-name-popover"
    );
    popover.id = "wfr-profile-name-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "本地记录过的昵称");
    popover.setAttribute("tabindex", "-1");
    const header = createElement("div", null, "wfr-profile-name-popover-header");
    header.append(createElement("strong", "本地记录过的昵称"));
    const closeButton = createElement(
      "button",
      "关闭",
      "wfr-profile-name-close"
    );
    closeButton.type = "button";
    closeButton.setAttribute("aria-label", "关闭昵称列表");
    header.append(closeButton);
    popover.append(header);
    appendNicknamePages(popover, names);
    trigger.parentNode.append(popover);
    trigger.setAttribute("aria-expanded", "true");

    const onDocumentClick = (event) => {
      const target = event && event.target;
      if (
        target &&
        (popover.contains(target) || trigger.contains(target))
      ) {
        return;
      }
      closeProfileNicknamePopover();
    };
    const onKeydown = (event) => {
      if (panelRoot !== null || !event || event.defaultPrevented ||
          !popover.contains(document.activeElement) || isFriendNoteImeKeyEvent(event)) return;
      if (event.key === "Escape" && !isTextEntryElement(event.target)) {
        event.preventDefault();
        event.stopPropagation?.();
        closeProfileNicknamePopover(true);
        return;
      }
      if (event.key === "Tab") {
        trapDialogTabKey(event, popover);
      }
    };
    activeProfileNicknamePopover = {
      root: popover,
      trigger,
      onDocumentClick,
      onKeydown,
    };
    closeButton.addEventListener("click", () => {
      closeProfileNicknamePopover(true);
    });
    if (typeof document.addEventListener === "function") {
      document.addEventListener("click", onDocumentClick, true);
      document.addEventListener("keydown", onKeydown);
    }
    if (typeof closeButton.focus === "function") closeButton.focus();
    return true;
  }

  function renderProfileExtras(context) {
    const root = createElement(
      "section",
      null,
      "wfr-profile-extras wfr-root"
    );
    root.id = PROFILE_EXTRAS_ID;
    root.setAttribute("aria-label", "Weibo Toolkit 本地记录");
    applyThemeToRoot(root);

    const facts = context.facts;
    if (facts.historicalNames.length > 0) {
      const row = createElement("div", null, "wfr-profile-name-row");
      const trigger = createElement(
        "button",
        `历史昵称：${facts.historicalNames.length} 个`,
        "wfr-profile-name-trigger"
      );
      trigger.type = "button";
      trigger.setAttribute("aria-expanded", "false");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", "wfr-profile-name-popover");
      trigger.addEventListener("click", () => {
        if (
          activeProfileNicknamePopover &&
          activeProfileNicknamePopover.trigger === trigger
        ) {
          closeProfileNicknamePopover(true);
          return;
        }
        if (!isCurrentOwner(context.ownerUid)) return syncRelationshipOwner();
        openProfileNicknamePopover(trigger, facts.historicalNames);
      });
      row.append(trigger);
      root.append(row);
    }
    if (facts.recentRelationshipEvent !== null) {
      addProfileLine(
        root,
        "最近记录",
        `${formatProfileDate(facts.recentRelationshipEvent.observedAt)} · ${facts.recentRelationshipEvent.label}`,
        facts.recentRelationshipEvent.observedAt
      );
    }
    if (facts.earliestLocalRecord !== null) {
      addProfileLine(
        root,
        "最早本地记录",
        formatProfileDate(facts.earliestLocalRecord),
        facts.earliestLocalRecord
      );
    }
    if (context.visit.ok && context.visit.previousVisitedAt !== null) {
      addProfileLine(
        root,
        "上次访问",
        formatProfileVisitTime(context.visit.previousVisitedAt),
        context.visit.previousVisitedAt
      );
    }
    if (context.visit.ok) {
      addProfileLine(
        root,
        "累计访问次数",
        `${context.visit.count} 次`,
        null,
        "当前浏览器中 Toolkit 记录的累计访问次数"
      );
    }
    return root;
  }

  function profileContextHasContent(context) {
    return Boolean(
      context &&
        (context.visit.ok ||
          context.facts.historicalNames.length > 0 ||
          context.facts.earliestLocalRecord !== null ||
          context.facts.recentRelationshipEvent !== null)
    );
  }

  function removeProfileExtrasNode() {
    closeProfileNicknamePopover();
    if (typeof document.getElementById !== "function") return;
    const node = document.getElementById(PROFILE_EXTRAS_ID);
    if (node && node.parentNode) node.parentNode.removeChild(node);
  }

  function disconnectProfileExtrasObserver() {
    if (profileExtrasObserver) profileExtrasObserver.disconnect();
    profileExtrasObserver = null;
  }

  function cancelProfileExtrasDiscovery() {
    if (profileExtrasDiscoveryTimer !== null) {
      clearTimeout(profileExtrasDiscoveryTimer);
      profileExtrasDiscoveryTimer = null;
    }
    profileExtrasDiscoveryCount = 0;
  }

  function teardownProfileExtras(resetContext = true) {
    disconnectProfileExtrasObserver();
    cancelProfileExtrasDiscovery();
    removeProfileExtrasNode();
    if (resetContext) activeProfileContext = null;
  }

  function scheduleProfileExtrasEnsure() {
    if (profileExtrasEnsureScheduled) return;
    profileExtrasEnsureScheduled = true;
    setTimeout(() => {
      profileExtrasEnsureScheduled = false;
      ensureProfileExtras();
    }, 0);
  }

  function observeProfileHost(observer, point) {
    observer.disconnect();
    observePageAncestors(observer, point.host);
    observer.observe(point.host, { childList: true });
    if (couldBeCustomProfilePathname(location.pathname)) {
      for (const section of profileHeaderSections(point)) {
        observer.observe(section, { childList: true, subtree: true, attributes: true, attributeFilter: ["href"] });
      }
    }
  }

  function scheduleProfileExtrasDiscovery() {
    if (
      profileExtrasDiscoveryTimer !== null ||
      profileExtrasDiscoveryCount >= 20
    ) {
      return;
    }
    profileExtrasDiscoveryTimer = setTimeout(() => {
      profileExtrasDiscoveryTimer = null;
      profileExtrasDiscoveryCount += 1;
      ensureProfileExtras();
    }, 250);
  }

  // The storage key covers every profile. A change to another UID must
  // not turn this page's own visit into the displayed previous visit.
  function changedProfileVisits(ownerUid) {
    const context = activeProfileContext;
    if (context?.ownerUid !== ownerUid) return;
    const loaded = loadProfileVisits(ownerUid);
    if (!loaded.ok) return;
    const saved = loaded.visits[context.targetUid];
    if (saved?.count === context.visit.count && saved?.lastVisitedAt === context.visit.lastVisitedAt) return;
    return loaded.visits;
  }

  function refreshActiveProfile(ownerUid, restoredVisits) {
    const facts = refreshProfileFriendNoteHistory(ownerUid);
    const context = activeProfileContext;
    if (!context || context.ownerUid !== ownerUid || !isCurrentOwner(ownerUid) ||
        resolveProfileRouteTargetUid() !== context.targetUid) return;
    context.facts = facts || loadProfileLocalFacts(ownerUid, context.targetUid);
    if (restoredVisits !== undefined) {
      const visit = restoredVisits?.[context.targetUid];
      context.visit = visit
        ? { ok: true, count: visit.count, lastVisitedAt: visit.lastVisitedAt, previousVisitedAt: visit.lastVisitedAt }
        : { ok: false };
    }
    // Keep the route context: rebuilding it would record a second visit.
    removeProfileExtrasNode();
    ensureProfileExtras();
  }

  function ensureProfileExtras() {
    if (!pageCleanupPreferences.showProfileExtras) {
      const targetUid = resolveProfileRouteTargetUid();
      const owner = determineCurrentUid();
      const sameRecordedRoute = Boolean(
        activeProfileContext &&
          owner.ok &&
          activeProfileContext.ownerUid === owner.uid &&
          activeProfileContext.targetUid === targetUid
      );
      teardownProfileExtras(!sameRecordedRoute);
      return false;
    }
    const targetUid = resolveProfileRouteTargetUid();
    const owner = determineCurrentUid();
    if (!owner.ok || targetUid === null || targetUid === owner.uid) {
      if (
        owner.ok &&
        typeof location !== "undefined" &&
        location.origin === WEIBO_MAIN_ORIGIN &&
        couldBeCustomProfilePathname(location.pathname)
      ) {
        removeProfileExtrasNode();
        disconnectProfileExtrasObserver();
        scheduleProfileExtrasDiscovery();
        return false;
      }
      teardownProfileExtras();
      return false;
    }
    if (
      activeProfileContext === null ||
      activeProfileContext.ownerUid !== owner.uid ||
      activeProfileContext.targetUid !== targetUid
    ) {
      teardownProfileExtras();
      const visitedAt = new Date().toISOString();
      const ownerUid = owner.uid;
      if (pageLockManager() === null) {
        activeProfileContext = {
          ownerUid,
          targetUid,
          facts: loadProfileLocalFacts(ownerUid, targetUid),
          visit: recordProfileVisit(ownerUid, targetUid, visitedAt),
        };
      } else {
        const context = {
          ownerUid,
          targetUid,
          facts: loadProfileLocalFacts(ownerUid, targetUid),
          visit: { ok: false, pending: true },
        };
        activeProfileContext = context;
        void withExclusiveStateLock(
          PROFILE_VISIT_LOCK_PREFIX + ownerUid,
          async () => recordProfileVisit(ownerUid, targetUid, visitedAt)
        )
          .then((visitResult) => {
            if (activeProfileContext !== context) return;
            // An untakable lock must not cost the visit: recording without it
            // is what this path did before the lock existed.
            context.visit =
              visitResult && visitResult.failureKind === "STATE_LOCK_UNAVAILABLE"
                ? recordProfileVisit(ownerUid, targetUid, visitedAt)
                : visitResult;
            removeProfileExtrasNode();
            ensureProfileExtras();
          })
          // Best effort only: the context keeps the visit, so the next route
          // change or host mutation re-ensures and renders it.
          .catch(() => {});
      }
    }

    if (!profileContextHasContent(activeProfileContext)) {
      removeProfileExtrasNode();
      disconnectProfileExtrasObserver();
      cancelProfileExtrasDiscovery();
      return false;
    }

    const point = findProfileExtrasInsertionPoint();
    if (!point) {
      removeProfileExtrasNode();
      disconnectProfileExtrasObserver();
      scheduleProfileExtrasDiscovery();
      return false;
    }
    if (profileExtrasDiscoveryTimer !== null) {
      clearTimeout(profileExtrasDiscoveryTimer);
      profileExtrasDiscoveryTimer = null;
    }
    profileExtrasDiscoveryCount = 0;
    let root = document.getElementById(PROFILE_EXTRAS_ID);
    if (!root || root.parentNode !== point.host) {
      removeProfileExtrasNode();
      root = renderProfileExtras(activeProfileContext);
      point.host.insertBefore(root, point.before);
    }
    profileExtrasObserver ||= new MutationObserver(scheduleProfileExtrasEnsure);
    observeProfileHost(profileExtrasObserver, point);
    return true;
  }

  function parseToolkitReleaseVersion(value) {
    if (typeof value !== "string") return null;
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(
      value
    );
    if (!match) return null;
    const parts = match.slice(1).map(Number);
    return parts.every(Number.isSafeInteger) ? parts : null;
  }

  function compareToolkitReleaseVersions(left, right) {
    const leftParts = parseToolkitReleaseVersion(left);
    const rightParts = parseToolkitReleaseVersion(right);
    if (leftParts === null || rightParts === null) return null;
    for (let index = 0; index < 3; index += 1) {
      if (leftParts[index] !== rightParts[index]) {
        return leftParts[index] < rightParts[index] ? -1 : 1;
      }
    }
    return 0;
  }

  function getBundledChangelog(version) {
    return parseToolkitReleaseVersion(version) !== null &&
      hasOwn(CHANGELOG_BY_VERSION, version)
      ? CHANGELOG_BY_VERSION[version]
      : null;
  }

  function bundledReleaseVersionsThrough(currentVersion) {
    if (parseToolkitReleaseVersion(currentVersion) === null) return [];
    return Object.keys(CHANGELOG_BY_VERSION)
      .filter((version) => {
        const comparison = compareToolkitReleaseVersions(
          version,
          currentVersion
        );
        return comparison !== null && comparison <= 0;
      })
      .sort((left, right) => compareToolkitReleaseVersions(right, left));
  }

  function loadSeenChangelogVersion() {
    try {
      const value = GM_getValue(CHANGELOG_SEEN_VERSION_KEY, null);
      return parseToolkitReleaseVersion(value) !== null ? value : null;
    } catch (_) {
      return null;
    }
  }

  function saveSeenChangelogVersion(version) {
    if (parseToolkitReleaseVersion(version) === null) return false;
    try {
      GM_setValue(CHANGELOG_SEEN_VERSION_KEY, version);
      return GM_getValue(CHANGELOG_SEEN_VERSION_KEY, null) === version;
    } catch (_) {
      return false;
    }
  }

  function shouldAutoShowBundledChangelog(version) {
    const rolloutComparison = compareToolkitReleaseVersions(
      version,
      AUTO_CHANGELOG_FROM_VERSION
    );
    return (
      rolloutComparison !== null &&
      rolloutComparison >= 0 &&
      getBundledChangelog(version) !== null &&
      loadSeenChangelogVersion() !== version
    );
  }

  function appendChangelogSections(body, changelog) {
    for (const [property, title] of [
      ["added", "新增"],
      ["improved", "改进"],
      ["fixed", "修复"],
    ]) {
      const entries = changelog[property];
      if (!Array.isArray(entries) || entries.length === 0) continue;
      body.append(createElement("h3", title));
      const list = createElement("ul", null, "wfr-changelog-list");
      for (const entry of entries) list.append(createElement("li", entry));
      body.append(list);
    }
  }

  function appendNewYearGreeting(body, version) {
    if (version !== NEW_YEAR_GREETING_VERSION || Date.now() >= NEW_YEAR_GREETING_END) return;
    const greeting = createElement("div", null, "wfr-new-year");
    for (let index = 0; index < 3; index += 1) {
      const firework = createElement("i");
      firework.setAttribute("aria-hidden", "true");
      greeting.append(firework);
    }
    const cat = createElement("pre", NEW_YEAR_CAT);
    cat.setAttribute("aria-hidden", "true");
    greeting.append(
      cat,
      createElement("strong", "新年快乐")
    );
    body.append(greeting);
    // The drawing is 251px wide with MS PGothic metrics; other fonts misalign it.
    if (Math.abs(cat.offsetWidth - 251) > 12) cat.remove();
  }

  function showBundledChangelog(version) {
    const changelog = getBundledChangelog(version);
    if (changelog === null) return false;
    let body;
    try {
      body = showPanel(`Weibo Toolkit v${version} 更新说明`);
      appendNewYearGreeting(body, version);
      appendChangelogSections(body, changelog);
      const actions = createElement("div", null, "wfr-actions");
      const acknowledge = createElement(
        "button",
        "知道了",
        "wfr-button wfr-primary"
      );
      acknowledge.type = "button";
      acknowledge.addEventListener("click", closePanel);
      actions.append(acknowledge);
      body.append(actions);
    } catch (_) {
      panelDismissHandler = null;
      closePanel();
      return false;
    }
    panelDismissHandler = () => {
      saveSeenChangelogVersion(version);
    };
    return true;
  }

  function showUpdateHistory(currentVersion = APP_VERSION) {
    const versions = bundledReleaseVersionsThrough(currentVersion);
    if (versions.length === 0) return false;
    const body = showPanel("更新记录", true);
    for (const version of versions) {
      const details = createElement("details", null, "wfr-release-history");
      details.open = version === currentVersion;
      details.append(createElement("summary", `v${version}`));
      const content = createElement(
        "div",
        null,
        "wfr-release-history-content"
      );
      appendChangelogSections(content, CHANGELOG_BY_VERSION[version]);
      details.append(content);
      body.append(details);
    }
    return true;
  }

  function maybeAutoShowBundledChangelog(version = APP_VERSION) {
    if (
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      panelRoot !== null ||
      !shouldAutoShowBundledChangelog(version)
    ) {
      return false;
    }
    // A modal notice takes focus. While the user is typing on the page it is
    // left for the next page load; nothing is marked as seen.
    if (isTextEntryElement(document.activeElement)) return false;
    return showBundledChangelog(version);
  }

  function scheduleBundledChangelogAutoShow() {
    if (!shouldAutoShowBundledChangelog(APP_VERSION)) return;
    setTimeout(() => {
      maybeAutoShowBundledChangelog(APP_VERSION);
    }, 1500);
  }
