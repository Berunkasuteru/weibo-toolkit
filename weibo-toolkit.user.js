// ==UserScript==
// @name         Weibo Toolkit - Friend Radar
// @namespace    local.weibo-toolkit
// @version      0.15.0
// @description  Local-first Weibo toolkit with private friend notes, relationship tracking, follower tools, PM export, and optional page enhancements.
// @name:zh-CN         Weibo Toolkit · 微博工具箱
// @description:zh-CN  记录微博关注与粉丝变化，为好友添加私人备注和标签，筛选粉丝，导出单聊记录。支持页面净化，数据保存在本地。
// @match        https://weibo.com/*
// @match        https://api.weibo.com/chat*
// @license      MPL-2.0
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  function isPrivateMessageSurface() {
    return (
      typeof location !== "undefined" &&
      location.origin === "https://api.weibo.com" &&
      typeof location.pathname === "string" &&
      location.pathname.startsWith("/chat")
    );
  }

  function normalizePrivateMessageId(value) {
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    }
    if (typeof value === "string") {
      const candidate = value.trim();
      return /^[1-9]\d*$/.test(candidate) ? candidate : null;
    }
    return null;
  }

  function comparePrivateMessageIds(left, right) {
    return left.length === right.length
      ? left.localeCompare(right)
      : left.length - right.length;
  }

  function decrementPrivateMessageId(value) {
    try {
      const result = BigInt(value) - 1n;
      return result > 0n ? result.toString() : null;
    } catch (_) {
      return null;
    }
  }

  function registerPrivateMessageCursor(seenCursors, cursor) {
    if (seenCursors.has(cursor)) throw new Error("REPEATED_CURSOR");
    seenCursors.add(cursor);
  }

  function privateMessageParticipantChanged(expectedUid, currentUid) {
    const expected = normalizePrivateMessageId(expectedUid);
    const current = normalizePrivateMessageId(currentUid);
    return !expected || !current || expected !== current;
  }

  function privateMessageLongRunBoundary(
    successfulPages,
    restInterval = 100,
    emergencyFuse = 5000
  ) {
    if (
      !Number.isSafeInteger(successfulPages) ||
      successfulPages <= 0
    ) {
      return null;
    }
    if (successfulPages >= emergencyFuse) return "SAFETY_FUSE";
    if (successfulPages % restInterval === 0) return "AUTO_REST";
    return null;
  }

  function privateMessageSafetyFuseTermination(kind, action) {
    if (action === "cancel") return "CANCELLED";
    if (action === "export" && kind === "SAFETY_FUSE") return "SAFETY_FUSE";
    return "INVALID";
  }

  function classifyPrivateMessageSender(senderId, ownerUid, participantUid) {
    const sender = normalizePrivateMessageId(senderId);
    if (!sender) return null;
    if (sender === ownerUid) return "A";
    if (sender === participantUid) return "B";
    return null;
  }

  function normalizePrivateMessageText(value) {
    if (typeof value !== "string" || value.length === 0) return "";
    // A message can contain literal comparisons, URLs and code. Interpret
    // only explicit line breaks and converted emoji with an alt label.
    let text = value.replace(/<br\s*\/?>|<img\s(?:[^<>"']|"[^"]*"|'[^']*')*>/gi, (tag) => {
      if (/^<br/i.test(tag)) return "\n";
      const attributes = tag.matchAll(/([^\s=<>/'"]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g);
      for (const [, name, double, single, bare] of attributes) {
        if (name.toLowerCase() === "alt") return (double ?? single ?? bare) || tag;
      }
      return tag;
    });
    if (text.includes("&")) {
      const template = document.createElement("template");
      template.innerHTML = text.replace(/</g, "&lt;");
      text = template.content.textContent;
    }
    return text.replace(/\r\n?/g, "\n");
  }

  function escapePrivateMessageLineField(value) {
    let escaped = "";
    for (const character of String(value).replace(/\r\n?/g, "\n")) {
      const code = character.codePointAt(0);
      if (character === "\\") escaped += "\\\\";
      else if (character === "\t") escaped += "\\t";
      else if (character === "\n") escaped += "\\n";
      else if (code < 0x20 || code === 0x7f) {
        escaped += `\\x${code.toString(16).toUpperCase().padStart(2, "0")}`;
      } else escaped += character;
    }
    // Keep literal markup in the AI_3 text field without creating tags or
    // image embeds when the .md file is opened in a Markdown preview.
    return escaped.replace(/<(?=[^<>]*>)/g, "\\x3C").replace(/!(?=\[)/g, "\\x21");
  }

  function safePrivateMessageTypeCode(value) {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
      return value.trim();
    }
    return "未知";
  }

  function privateMessageCompactMarkers(message) {
    const markers = [];
    if (Array.isArray(message.pic_infos) && message.pic_infos.length > 0) {
      markers.push(`I${message.pic_infos.length}`);
    }
    if (Array.isArray(message.url_objects) && message.url_objects.length > 0) {
      markers.push("L");
    }
    if (
      Array.isArray(message.additional_messages) &&
      message.additional_messages.length > 0
    ) {
      markers.push("X:add");
    }
    if (
      Object.prototype.hasOwnProperty.call(message, "recall_status") &&
      message.recall_status !== null &&
      String(message.recall_status) !== "0"
    ) {
      markers.push("X:recall");
    }

    const dmType = safePrivateMessageTypeCode(message.dm_type);
    const subType = safePrivateMessageTypeCode(message.sub_type);
    const mediaType = safePrivateMessageTypeCode(message.media_type);
    if (dmType !== "1") {
      markers.push(`X:dm=${dmType}`);
    }
    if (subType !== "0") {
      markers.push(`X:sub=${subType}`);
    }
    if (!["0", "1"].includes(mediaType)) {
      markers.push(`X:media=${mediaType}`);
    } else if (mediaType === "1" && !markers.some((marker) => /^I\d+$/.test(marker))) {
      markers.push("X:media=1");
    }
    return [...new Set(markers)];
  }

  function parsePrivateMessageTimestamp(value) {
    if (
      !(
        (typeof value === "string" && value.trim()) ||
        (typeof value === "number" && Number.isFinite(value))
      )
    ) {
      return { source: "时间不可用", compact: false };
    }
    const source = String(value).replace(/[\r\n]+/g, " ").trim();
    const months = {
      Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
      Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
    };
    const weibo = source.match(
      /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+[+-]\d{4}\s+(\d{4})$/
    );
    if (weibo) {
      return {
        source,
        compact: true,
        date: `${weibo[6]}-${months[weibo[1]]}-${weibo[2].padStart(2, "0")}`,
        minute: `${weibo[3]}:${weibo[4]}`,
        second: `${weibo[3]}:${weibo[4]}:${weibo[5]}`,
      };
    }
    const iso = source.match(
      /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/
    );
    if (iso) {
      return {
        source,
        compact: true,
        date: `${iso[1]}-${iso[2]}-${iso[3]}`,
        minute: `${iso[4]}:${iso[5]}`,
        second: `${iso[4]}:${iso[5]}:${iso[6] || "00"}`,
      };
    }
    return { source, compact: false };
  }

  function normalizePrivateMessageRecord(message, ownerUid, participantUid) {
    const direction = classifyPrivateMessageSender(
      message.sender_id,
      ownerUid,
      participantUid
    );
    if (!direction) throw new Error("UNEXPECTED_SENDER");
    const body = normalizePrivateMessageText(message.text);
    const markers = privateMessageCompactMarkers(message);
    return {
      speaker: direction,
      timestamp: parsePrivateMessageTimestamp(message.created_at),
      body,
      markers,
    };
  }

  function sanitizeFilenameSegment(value, maxLength = 40) {
    if (typeof value !== "string") return "";
    const cleaned = value
      .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, " ")
      .replace(/_+/g, "_")
      .replace(/^[\s._]+|[\s._]+$/g, "");
    if (!cleaned) return "";
    return Array.from(cleaned)
      .slice(0, maxLength)
      .join("")
      .replace(/^[\s._]+|[\s._]+$/g, "");
  }

  function privateMessageFilename(
    exportedAt,
    participantName = "",
    participantUid = ""
  ) {
    const timestamp = exportedAt
      .toISOString()
      .replace(/[-:]/g, "")
      .replace("T", "-")
      .replace(/\.\d{3}Z$/, "");
    const label =
      sanitizeFilenameSegment(participantName) ||
      sanitizeFilenameSegment(participantUid);
    return label ? `微博私信_${label}_${timestamp}.md` : `微博私信_${timestamp}.md`;
  }

  function validatePrivateMessagePage(data, expectedCursor, seenIds) {
    if (!data || typeof data !== "object" || !Array.isArray(data.direct_messages)) {
      throw new Error("UNEXPECTED_SCHEMA");
    }
    const messages = data.direct_messages;
    if (messages.length === 0) {
      return { messages, nextCursor: null, naturalEnd: true };
    }
    const ids = [];
    const withinPage = new Set();
    for (const message of messages) {
      if (!message || typeof message !== "object" || Array.isArray(message)) {
        throw new Error("UNEXPECTED_SCHEMA");
      }
      const id = normalizePrivateMessageId(message.id);
      const sender = normalizePrivateMessageId(message.sender_id);
      if (!id || !sender) throw new Error("UNEXPECTED_SCHEMA");
      if (
        Object.prototype.hasOwnProperty.call(message, "mid") &&
        !normalizePrivateMessageId(message.mid)
      ) {
        throw new Error("UNEXPECTED_SCHEMA");
      }
      if (withinPage.has(id) || seenIds.has(id)) throw new Error("DUPLICATE_MESSAGE");
      if (expectedCursor !== "0" && comparePrivateMessageIds(id, expectedCursor) > 0) {
        throw new Error("PAGINATION_NOT_OLDER");
      }
      withinPage.add(id);
      ids.push(id);
    }
    for (let index = 1; index < ids.length; index += 1) {
      if (comparePrivateMessageIds(ids[index], ids[index - 1]) >= 0) {
        throw new Error("MESSAGE_ORDER_UNEXPECTED");
      }
    }
    const oldest = ids[ids.length - 1];
    const nextCursor = decrementPrivateMessageId(oldest);
    if (!nextCursor) throw new Error("PAGINATION_CURSOR_INVALID");
    if (
      expectedCursor !== "0" &&
      comparePrivateMessageIds(nextCursor, expectedCursor) >= 0
    ) {
      throw new Error("PAGINATION_NOT_PROGRESSING");
    }
    return { messages, ids, nextCursor, naturalEnd: false };
  }

  function privateMessageAi3TimeToken(record, useSeconds, context) {
    if (!record.timestamp.compact) {
      context.date = null;
      context.hour = null;
      context.minute = null;
      return `@T:${escapePrivateMessageLineField(record.timestamp.source)}`;
    }
    const exactTime = useSeconds
      ? record.timestamp.second
      : record.timestamp.minute;
    const [hour, minute, second] = exactTime.split(":");
    let token;
    if (context.date !== record.timestamp.date) {
      token = `@${record.timestamp.date} ${exactTime}`;
    } else if (context.hour !== hour) {
      token = `@${exactTime}`;
    } else if (context.minute !== minute) {
      token = exactTime.slice(3);
    } else if (useSeconds) {
      token = `:${second}`;
    } else {
      // A second record in the same minute would have made `useSeconds` true
      // for both. Keep this branch explicit rather than relying on that global
      // counting invariant for parseability.
      token = minute;
    }
    context.date = record.timestamp.date;
    context.hour = hour;
    context.minute = minute;
    return token;
  }

  function renderPrivateMessageAi3Record(record, timeToken) {
    const speakerAndFlags = [record.speaker, ...record.markers].join("|");
    return `${timeToken}\t${speakerAndFlags}\t${escapePrivateMessageLineField(record.body)}`;
  }

  function buildPrivateMessageMarkdown(records, termination) {
    const compactDates = records
      .map((record) => record.timestamp)
      .filter((timestamp) => timestamp.compact)
      .map((timestamp) => timestamp.date);
    const allDatesKnown = compactDates.length === records.length;
    const range =
      records.length > 0 && allDatesKnown
        ? `${compactDates[0]}~${compactDates[compactDates.length - 1]}`
        : "未知";
    const minuteCounts = new Map();
    for (const record of records) {
      if (!record.timestamp.compact) continue;
      const key = `${record.timestamp.date}|${record.timestamp.minute}`;
      minuteCounts.set(key, (minuteCounts.get(key) || 0) + 1);
    }
    const blocks = [
      "# 微博私信｜AI分析版",
      "FORMAT=WEIBO_PM_AI_3",
      "P=A,B",
      "IDENTITY_MAPPING=OMITTED",
      "T=@date/time anchor;MM[:SS]=same hour;:SS=same minute",
      "C=I<n>:图片数;L:链接/卡片;X:特殊或未支持消息",
      `N=${records.length}`,
      `RANGE=${range}`,
      `END=${termination}`,
      "SCOPE=仅包含本次导出时微博当前接口可访问并返回的该会话消息；已删除、撤回、不可访问或未被接口返回的内容可能缺失。",
      "",
    ];
    const timeContext = { date: null, hour: null, minute: null };
    for (const record of records) {
      const minuteKey = record.timestamp.compact
        ? `${record.timestamp.date}|${record.timestamp.minute}`
        : "";
      const useSeconds =
        record.timestamp.compact && minuteCounts.get(minuteKey) > 1;
      blocks.push(
        renderPrivateMessageAi3Record(
          record,
          privateMessageAi3TimeToken(record, useSeconds, timeContext)
        )
      );
    }
    // The trailing tab is the body field of a media-only message.
    if (records.length === 0) blocks.pop();
    return `${blocks.join("\n")}\n`;
  }

  function privateMessageConversationChanged(expectedParticipantUid) {
    const current = privateMessageConversationContext();
    return (
      !current.ok ||
      privateMessageParticipantChanged(
        expectedParticipantUid,
        current.participantUid
      )
    );
  }

  function privateMessageConversationContext() {
    const selected = document.querySelector(".sessionlist.active");
    const ownerUid = normalizePrivateMessageId(
      document.querySelector(".user .left .hidden, .user .hidden")?.textContent || ""
    );
    const participantUid = normalizePrivateMessageId(
      selected?.querySelector(".hidden")?.textContent || ""
    );
    const participantName = selected?.querySelector(".username")?.textContent?.trim() || "";
    const messageSurface = document.querySelector(".right-container .message");
    // Weibo renders this header control only in ordinary one-on-one chats.
    const addUser = messageSurface?.querySelector("header.header .set .add-user");
    const composer = document.querySelector(".right-container textarea");
    if (
      !selected ||
      !ownerUid ||
      !participantUid ||
      ownerUid === participantUid ||
      !participantName ||
      !messageSurface ||
      !addUser ||
      !composer
    ) {
      return { ok: false, reason: "UNSUPPORTED_CONVERSATION" };
    }
    return {
      ok: true,
      ownerUid,
      participantUid,
      participantName: participantName.replace(/[\r\n]+/g, " ").trim(),
      messageSurface,
    };
  }

  // The File System Access API lives on the page realm. Userscript sandboxes do
  // not always mirror it, so the page window is preferred and the sandbox
  // window is the fallback. No new @grant is required: unsafeWindow is already
  // requested by this script.
  function resolveSaveFilePickerWindow() {
    try {
      if (
        typeof unsafeWindow !== "undefined" &&
        unsafeWindow &&
        typeof unsafeWindow.showSaveFilePicker === "function"
      ) {
        return unsafeWindow;
      }
    } catch (_) {
      // A blocked page realm simply means the picker is unavailable.
    }
    try {
      if (
        typeof window !== "undefined" &&
        window &&
        typeof window.showSaveFilePicker === "function"
      ) {
        return window;
      }
    } catch (_) {
      // Same: unavailable, never fatal.
    }
    return null;
  }

  async function abortWritableStreamQuietly(writable) {
    if (!writable || typeof writable.abort !== "function") return;
    try {
      await writable.abort();
    } catch (_) {
      // The write already failed; cleanup errors add nothing.
    }
  }

  function installPrivateMessageExportModule() {
    const ENDPOINT = "/webim/2/direct_messages/conversation.json";
    const PAGE_SIZE = 100;
    const REQUEST_DELAY_MS = 750;
    const REQUEST_TIMEOUT_MS = 30000;
    const AUTO_REST_PAGES = 100;
    const AUTO_REST_MS = 5000;
    // Final pathological-loop fuse: 5,000 proven 15-message pages is a
    // theoretical 75,000 records, not a supported-history guarantee.
    const MAX_PM_HISTORY_REQUESTS = 5000;
    const SOURCE = "209678993";
    const ROOT_ID = "wfr-pm-export-root";
    let generation = 0;
    let task = null;
    let choosingFile = false;
    let root = null;
    let scheduled = false;
    let controlConversation = null;
    // A write may finish while a different chat owns the shared toolbar.
    // Retain only the affected account/conversation pair until its next export.
    const failedWrites = new Set();
    const conversationKey = (session) => session.ownerUid + "/" + session.participantUid;

    function setUi(mode, text) {
      if (!root) return;
      const button = root.querySelector("button");
      const status = root.querySelector("span");
      const checkpoint = root.querySelector(".wfr-pm-export-checkpoint");
      if (!button || !status || !checkpoint) return;
      const active = document.activeElement;
      const disabled = mode === "disabled";
      const buttonText = mode === "running" ? "取消" : "导出 Markdown";
      const statusText = text || "";
      if (button.disabled !== disabled) button.disabled = disabled;
      if (button.textContent !== buttonText) button.textContent = buttonText;
      if (button.hidden !== (mode === "checkpoint")) {
        button.hidden = mode === "checkpoint";
      }
      if (checkpoint.hidden !== (mode !== "checkpoint")) {
        checkpoint.hidden = mode !== "checkpoint";
      }
      if (status.textContent !== statusText) {
        status.textContent = statusText;
        status.scrollLeft = 0;
      }
      if (status.title !== statusText) status.title = statusText;
      if (root.dataset.mode !== mode) root.dataset.mode = mode;
      if ((active === button && (disabled || button.hidden)) || (checkpoint.hidden && checkpoint.contains(active))) {
        if (mode === "checkpoint") checkpoint.querySelector("button").focus();
        else if (statusText) status.focus();
      } else if (active === status && !disabled && !button.hidden && !statusText) {
        button.focus();
      }
    }

    function sameConversation(context, session) {
      return context.ok && context.ownerUid === session?.ownerUid &&
        context.participantUid === session.participantUid;
    }

    function setIdleUi(context, statusContext, text) {
      if (!context.ok) {
        controlConversation = null;
        setUi("disabled", "仅支持当前普通单聊");
        return;
      }
      controlConversation = { ownerUid: context.ownerUid, participantUid: context.participantUid };
      const message = sameConversation(context, statusContext) ? text : "";
      setUi("idle", message || (failedWrites.has(conversationKey(context)) ? failureText("FILE_WRITE_FAILED") : ""));
    }

    const privateMessagePickerWindow = resolveSaveFilePickerWindow;

    function ensureControl() {
      scheduled = false;
      const context = privateMessageConversationContext();
      // Abort pending reads even when the chat surface itself disappears.
      // A file already being committed must finish without exposing its status.
      const switched = task && !sameConversation(context, task.session);
      if (switched && !task.cancelled && !task.saving) cancelExport();
      const messageSurface = document.querySelector(".right-container .message");
      if (!messageSurface) {
        root = null;
        controlConversation = null;
        return;
      }
      const existing = document.getElementById(ROOT_ID);
      if (existing && existing.parentNode !== messageSurface) existing.remove();
      root = document.getElementById(ROOT_ID);
      if (!root) {
        root = document.createElement("div");
        root.id = ROOT_ID;
        root.className = "wfr-pm-export-root";
        applyThemeToRoot(root);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wfr-pm-export-button";
        const status = document.createElement("span");
        status.className = "wfr-pm-export-status";
        status.setAttribute("role", "status");
        status.setAttribute("tabindex", "0");
        status.setAttribute("aria-live", "polite");
        const checkpoint = document.createElement("div");
        checkpoint.className = "wfr-pm-export-checkpoint";
        checkpoint.hidden = true;
        for (const [action, text] of [
          ["export", "导出当前已读取"],
          ["cancel", "取消"],
        ]) {
          const choice = document.createElement("button");
          choice.type = "button";
          choice.className = "wfr-pm-export-choice";
          choice.dataset.action = action;
          choice.textContent = text;
          choice.addEventListener("click", () => handleCheckpointAction(action));
          checkpoint.append(choice);
        }
        button.addEventListener("click", () => {
          if (task) cancelExport();
          else void beginExport();
        });
        root.append(button, status, checkpoint);
        messageSurface.append(root);
      }
      if (switched) setUi("disabled", "");
      else if (choosingFile) setUi("disabled", "正在选择保存位置…");
      else if (task?.saving) setUi("disabled", "正在保存文件…");
      else if (task?.cancelled) setUi("disabled", "正在取消…");
      else if (task?.checkpoint) setUi("checkpoint", task.progress);
      else if (task) setUi("running", task.progress);
      else setIdleUi(context, controlConversation, root.querySelector("span")?.textContent);
    }

    function scheduleEnsure() {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(ensureControl);
    }

    function requestUrl(participantUid, cursor) {
      const url = new URL(ENDPOINT, location.origin);
      url.searchParams.set("convert_emoji", "1");
      url.searchParams.set("count", String(PAGE_SIZE));
      url.searchParams.set("max_id", cursor);
      url.searchParams.set("uid", participantUid);
      url.searchParams.set("is_include_group", "0");
      url.searchParams.set("from_contacts", "1");
      url.searchParams.set("source", SOURCE);
      url.searchParams.set("t", String(Date.now()));
      return url;
    }

    async function requestPage(session, cursor, controller) {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, REQUEST_TIMEOUT_MS);
      let response;
      let body;
      try {
        response = await fetch(requestUrl(session.participantUid, cursor).href, {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          cache: "no-store",
          redirect: "follow",
          signal: controller.signal,
        });
        body = await response.text();
      } catch (error) {
        if (timedOut && !task?.cancelled) throw new Error("REQUEST_TIMEOUT");
        throw error;
      } finally {
        clearTimeout(timer);
      }
      const contentType = response.headers.get("content-type") || "";
      if (response.status === 401 || looksLikeLoginUrl(response.url)) throw new Error("LOGIN_REQUIRED");
      if (!response.ok) throw new Error("HTTP_ERROR");
      if (!/(?:application|text)\/[^;]*json/i.test(contentType)) {
        throw new Error("UNEXPECTED_CONTENT_TYPE");
      }
      let data;
      try {
        data = JSON.parse(body);
      } catch (_) {
        throw new Error("NON_JSON_RESPONSE");
      }
      if (String(data?.error_code || "") === "21301") {
        throw new Error("LOGIN_REQUIRED");
      }
      return data;
    }

    function throwIfStale(session, token) {
      if (!task || task.token !== token || generation !== token) {
        throw new Error("USER_CANCELLED");
      }
      if (privateMessageConversationChanged(session.participantUid)) {
        throw new Error("CONVERSATION_CHANGED");
      }
      const owner = normalizePrivateMessageId(
        document.querySelector(".user .left .hidden, .user .hidden")?.textContent || ""
      );
      if (owner !== session.ownerUid) throw new Error("ACCOUNT_CHANGED");
    }

    function waitForSafetyFuse() {
      return new Promise((resolve) => {
        task.controller = null;
        task.checkpoint = { kind: "SAFETY_FUSE", resolve };
        task.progress = `已读取 ${task.recordsRead} 条 · 达到绝对安全上限`;
        setUi("checkpoint", task.progress);
      });
    }

    function handleCheckpointAction(action) {
      const checkpoint = task?.checkpoint;
      if (!checkpoint) return;
      const outcome = privateMessageSafetyFuseTermination(
        checkpoint.kind,
        action
      );
      if (outcome === "INVALID") return;
      task.checkpoint = null;
      if (outcome === "CANCELLED") {
        generation += 1;
        task.cancelled = true;
        setUi("disabled", "正在取消…");
      } else {
        setUi("disabled", "正在生成 Markdown…");
      }
      checkpoint.resolve(outcome);
    }

    async function collectHistory(session, token) {
      const seenIds = new Set();
      const seenCursors = new Set(["0"]);
      const newestToOldest = [];
      let cursor = "0";
      for (
        let requestNumber = 1;
        requestNumber <= MAX_PM_HISTORY_REQUESTS;
        requestNumber += 1
      ) {
        throwIfStale(session, token);
        const controller = new AbortController();
        task.controller = controller;
        if (requestNumber > 1) {
          await cancellableDelay(REQUEST_DELAY_MS, controller.signal);
          throwIfStale(session, token);
        }
        const data = await requestPage(session, cursor, controller);
        throwIfStale(session, token);
        const page = validatePrivateMessagePage(data, cursor, seenIds);
        if (page.naturalEnd) {
          return {
            records: newestToOldest.reverse(),
            termination: "NATURAL_END",
          };
        }
        for (let index = 0; index < page.messages.length; index += 1) {
          const message = page.messages[index];
          const id = page.ids[index];
          const record = normalizePrivateMessageRecord(
            message,
            session.ownerUid,
            session.participantUid
          );
          seenIds.add(id);
          newestToOldest.push(record);
        }
        registerPrivateMessageCursor(seenCursors, page.nextCursor);
        cursor = page.nextCursor;
        task.recordsRead = newestToOldest.length;
        task.progress = `正在读取：${newestToOldest.length} 条 · ${requestNumber} 页`;
        setUi("running", task.progress);
        const boundary = privateMessageLongRunBoundary(
          requestNumber,
          AUTO_REST_PAGES,
          MAX_PM_HISTORY_REQUESTS
        );
        if (boundary === "AUTO_REST") {
          const reading = task.progress;
          task.progress = `已读取 ${task.recordsRead} 条 · 长对话短暂休息中…`;
          setUi("running", task.progress);
          await cancellableDelay(AUTO_REST_MS, controller.signal);
          throwIfStale(session, token);
          task.progress = reading;
          setUi("running", reading);
        } else if (boundary === "SAFETY_FUSE") {
          const outcome = await waitForSafetyFuse();
          if (outcome === "CANCELLED") throw new Error("USER_CANCELLED");
          if (outcome === "SAFETY_FUSE") {
            return {
              records: newestToOldest.reverse(),
              termination: outcome,
            };
          }
        }
      }
      throw new Error("REQUEST_CEILING");
    }

    function downloadMarkdown(markdown, filename) {
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      const objectUrl = URL.createObjectURL(blob);
      let link;
      try {
        link = document.createElement("a");
        link.href = objectUrl;
        link.download = filename;
        link.hidden = true;
        document.body.append(link);
        link.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        link?.remove();
      }
    }

    // Opened only once the Markdown exists, so no writable stream is left open
    // across the whole PM network read.
    async function writeMarkdownToChosenFile(fileHandle, markdown) {
      let writable;
      try {
        writable = await fileHandle.createWritable();
      } catch (_) {
        throw new Error("FILE_WRITE_FAILED");
      }
      try {
        await writable.write(markdown);
        await writable.close();
      } catch (_) {
        await abortWritableStreamQuietly(writable);
        throw new Error("FILE_WRITE_FAILED");
      }
    }

    // One action, best available save behavior. Where the browser offers a save
    // picker the user picks the destination first; everywhere else the original
    // browser-download path runs unchanged.
    //
    // Ordering matters: the picker is requested directly from the click, before
    // any network work, because the user activation would otherwise be gone by
    // the time a long conversation finished reading.
    async function beginExport() {
      if (choosingFile) return;
      const context = privateMessageConversationContext();
      if (!context.ok) {
        setUi("disabled", "仅支持当前普通单聊");
        return;
      }
      const picker = privateMessagePickerWindow();
      if (picker === null) {
        await startExport(context);
        return;
      }
      const startedAt = new Date();
      let fileHandle;
      choosingFile = true;
      setUi("disabled", "正在选择保存位置…");
      try {
        fileHandle = await picker.showSaveFilePicker.call(picker, {
          suggestedName: privateMessageFilename(
            startedAt,
            context.participantName,
            context.participantUid
          ),
          types: [
            {
              description: "Markdown",
              accept: { "text/markdown": [".md"] },
            },
          ],
        });
      } catch (error) {
        // Cancelling is a normal outcome, not an export failure, and nothing is
        // written to Downloads instead.
        setIdleUi(
          privateMessageConversationContext(),
          context,
          error?.name === "AbortError" ? "已取消" : "未能选择保存位置，未开始导出"
        );
        return;
      } finally {
        choosingFile = false;
        scheduleEnsure();
      }
      // The filename and the first page request belong to the same conversation.
      // collectHistory checks both captured UIDs before making that request.
      await startExport(context, { fileHandle, startedAt });
    }

    function failureText(code) {
      const messages = {
        LOGIN_REQUIRED: "登录状态异常",
        HTTP_ERROR: "读取失败，未生成文件",
        REQUEST_TIMEOUT: "请求超时，未生成文件",
        UNEXPECTED_CONTENT_TYPE: "返回类型发生变化",
        NON_JSON_RESPONSE: "返回内容不是有效 JSON",
        UNEXPECTED_SCHEMA: "返回结构发生变化",
        DUPLICATE_MESSAGE: "检测到重复消息，已停止",
        MESSAGE_ORDER_UNEXPECTED: "消息顺序无法可靠确认",
        PAGINATION_CURSOR_INVALID: "分页游标无效",
        PAGINATION_NOT_PROGRESSING: "分页未继续向更早历史移动",
        PAGINATION_NOT_OLDER: "分页返回了超出历史边界的消息",
        REPEATED_CURSOR: "检测到重复分页状态",
        UNEXPECTED_SENDER: "消息发送者不属于当前单聊双方",
        CONVERSATION_CHANGED: "当前会话已切换，导出已停止",
        ACCOUNT_CHANGED: "登录账号发生变化，导出已停止",
        REQUEST_CEILING: "达到安全请求上限，未生成文件",
        FILE_WRITE_FAILED: "写入失败，请检查所选文件",
        USER_CANCELLED: "已取消",
        AbortError: "已取消",
      };
      return messages[code] || "导出失败，未生成文件";
    }

    async function startExport(context, options = {}) {
      failedWrites.delete(conversationKey(context));
      const token = ++generation;
      const session = {
        ownerUid: context.ownerUid,
        participantUid: context.participantUid,
        participantName: context.participantName,
        // A chosen-location run keeps the moment the picker was opened, so the
        // written file matches the name the picker suggested.
        startedAt: options.startedAt || new Date(),
      };
      task = {
        token,
        session,
        controller: null,
        checkpoint: null,
        saving: false,
        recordsRead: 0,
        progress: "正在读取：0 条 · 0 页",
      };
      privateMessageExportInFlight = true;
      syncBeforeUnloadGuard();
      setUi("running", task.progress);
      try {
        const result = await collectHistory(session, token);
        throwIfStale(session, token);
        // One formatter, one filename rule: both destinations write exactly the
        // same bytes.
        const markdown = buildPrivateMessageMarkdown(
          result.records,
          result.termination
        );
        const filename = privateMessageFilename(
          session.startedAt,
          session.participantName,
          session.participantUid
        );
        if (options.fileHandle) {
          task.saving = true;
          setUi("disabled", "正在保存文件…");
          await writeMarkdownToChosenFile(options.fileHandle, markdown);
        } else {
          downloadMarkdown(markdown, filename);
        }
        const characterCount = [...markdown].length;
        const bytes = new Blob([markdown]).size;
        const size =
          bytes >= 1024 * 1024
            ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
            : `${Math.ceil(bytes / 1024)} KB`;
        setIdleUi(
          privateMessageConversationContext(),
          session,
          `${result.termination === "NATURAL_END" ? "已导出" : "已导出当前已读取"} ${result.records.length.toLocaleString()} 条 · ${characterCount.toLocaleString()} 字符 · ${size}`
        );
      } catch (error) {
        const code =
          error?.name === "AbortError"
            ? "AbortError"
            : error?.message || error?.name;
        if (task?.token === token) {
          if (code === "FILE_WRITE_FAILED") failedWrites.add(conversationKey(session));
          const visible = privateMessageConversationContext();
          const contextChanged = code === "ACCOUNT_CHANGED" || code === "CONVERSATION_CHANGED";
          setIdleUi(visible, contextChanged ? visible : session, failureText(code));
        }
      } finally {
        if (task?.token === token) {
          task = null;
          privateMessageExportInFlight = false;
          syncBeforeUnloadGuard();
        }
        scheduleEnsure();
      }
    }

    function cancelExport() {
      if (!task || task.saving) return;
      if (task.checkpoint) {
        handleCheckpointAction("cancel");
        return;
      }
      generation += 1;
      task.cancelled = true;
      task.controller?.abort();
      setUi("disabled", "正在取消…");
    }

    const style = document.createElement("style");
    style.id = "wfr-pm-export-style";
    style.textContent = `
      .wfr-pm-export-root { color-scheme: light; --wfr-pm-bg: #ffffff; --wfr-pm-text: #223041; --wfr-pm-border: #d5dce4; --wfr-pm-hover-bg: #f1f5f8; --wfr-pm-accent: #265a80; --wfr-pm-muted: #5b6776; position: absolute; top: 10px; right: 58px; z-index: 20; display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; max-width: min(520px, calc(100% - 68px)); font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", system-ui, sans-serif; }
      .wfr-pm-export-root.wfr-theme-dark { color-scheme: dark; --wfr-pm-bg: #17202a; --wfr-pm-text: #e5eaf0; --wfr-pm-border: #34414f; --wfr-pm-hover-bg: #212c38; --wfr-pm-accent: #8fc0e4; --wfr-pm-muted: #97a4b3; }
      @media (prefers-color-scheme: dark) {
        .wfr-pm-export-root.wfr-theme-system { color-scheme: dark; --wfr-pm-bg: #17202a; --wfr-pm-text: #e5eaf0; --wfr-pm-border: #34414f; --wfr-pm-hover-bg: #212c38; --wfr-pm-accent: #8fc0e4; --wfr-pm-muted: #97a4b3; }
      }
      .wfr-pm-export-button, .wfr-pm-export-choice { appearance: none; border: 1px solid var(--wfr-pm-border); border-radius: 8px; background: var(--wfr-pm-bg); color: var(--wfr-pm-text); font: inherit; font-weight: 500; cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }
      .wfr-pm-export-button { padding: 5px 6px; white-space: nowrap; flex: none; }
      .wfr-pm-export-button:hover:not(:disabled), .wfr-pm-export-choice:hover:not(:disabled) { border-color: var(--wfr-pm-accent); background: var(--wfr-pm-hover-bg); color: var(--wfr-pm-accent); }
      .wfr-pm-export-button:focus-visible, .wfr-pm-export-choice:focus-visible, .wfr-pm-export-status:focus-visible { outline: 2px solid var(--wfr-pm-accent); outline-offset: 2px; }
      .wfr-pm-export-button:disabled, .wfr-pm-export-choice:disabled { opacity: .55; cursor: default; }
      .wfr-pm-export-button[hidden] { display: none; }
      .wfr-pm-export-status { max-width: min(260px, 100%); box-sizing: border-box; padding: 4px; border: 1px solid var(--wfr-pm-border); border-radius: 8px; background: var(--wfr-pm-bg); color: var(--wfr-pm-muted); font: 11px/1.4 "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-variant-numeric: tabular-nums; white-space: nowrap; min-width: 0; overflow-x: auto; scrollbar-width: thin; }
      .wfr-pm-export-status:empty { display: none; }
      .wfr-pm-export-checkpoint { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; max-width: 100%; overflow-x: auto; scrollbar-width: thin; }
      .wfr-pm-export-checkpoint[hidden] { display: none; }
      .wfr-pm-export-choice { padding: 4px 8px; }
      .wfr-pm-export-choice:focus-visible { outline-offset: -2px; }
      @media (prefers-reduced-motion: reduce) {
        .wfr-pm-export-button, .wfr-pm-export-choice { transition: none; }
      }
    `;
    document.head.append(style);
    ensureControl();
    // Weibo can switch the selected session or initialize the chat header by
    // changing classes on existing nodes.
    const observer = new MutationObserver((mutations) => {
      const chatChanged = mutations.some(({ type, target }) => {
        if (type === "childList") return true;
        if (type === "characterData") {
          return target.parentElement?.closest(
            ".user .hidden, .sessionlist.active .hidden, .sessionlist.active .username"
          );
        }
        return (
          target.classList.contains("sessionlist") ||
          target.closest(".right-container .message header")
        );
      });
      if (chatChanged) scheduleEnsure();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
      characterData: true,
    });
  }

  const ENDPOINT = "/ajax/friendships/friends";
  const REQUEST_DELAY_MS = 750;
  const OBJECT_URL_REVOKE_DELAY_MS = 1000;
  const MAX_REQUESTS = 500;
  const APP_VERSION = "0.15.0";
  const SCHEMA_VERSION = 1;
  const STORAGE_PREFIX = "weiboToolkit.friendRadar.v1.";
  const FOLLOWER_SNAPSHOT_SCHEMA_VERSION = 1;
  const FOLLOWER_SNAPSHOT_STORAGE_PREFIX =
    "weiboToolkit.followerSnapshot.v1.";
  const FOLLOWER_PAGE_SIZE = 20;
  const FOLLOWER_REQUEST_DELAY_MS = 500;
  const FOLLOWER_MAX_DATA_PAGES = 500;
  const FOLLOWER_MAX_TERMINAL_VERIFICATION_REQUESTS = 1;
  const FOLLOWER_COMPLETION = "COMPLETE_API_VISIBLE";
  const FOLLOWER_REMOVE_ENDPOINT = "/ajax/profile/destroyFollowers";
  // Temporary reconciliation state for removals this Toolkit itself performed and
  // validated. It is not a removal history: it holds only a UID and the moment
  // the success was validated, it is consumed by the next successful Snapshot,
  // and it expires on its own.
  const FOLLOWER_REMOVAL_PENDING_SCHEMA_VERSION = 1;
  const FOLLOWER_REMOVAL_PENDING_STORAGE_PREFIX =
    "weiboToolkit.followerRemovalPending.v1.";
  const FOLLOWER_REMOVAL_PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const FOLLOWER_FILTER_STATE = Object.freeze({
    TRUE: "TRUE",
    FALSE: "FALSE",
    UNKNOWN: "UNKNOWN",
  });
  const FOLLOWER_EVENT = Object.freeze({
    VISIBLE_FOLLOWER_ADDED: "VISIBLE_FOLLOWER_ADDED",
    VISIBLE_FOLLOWER_DISAPPEARED: "VISIBLE_FOLLOWER_DISAPPEARED",
  });
  const FOLLOWER_EVENT_LABELS = Object.freeze({
    [FOLLOWER_EVENT.VISIBLE_FOLLOWER_ADDED]: "新增到API可见粉丝",
    [FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED]:
      "从API可见粉丝中消失",
  });
  const BACKUP_FORMAT = "weibo-toolkit.friend-radar";
  // v1 carried Friend Radar durable state only. v2 adds the Follower Snapshot
  // durable state as a sibling field; v3 adds the user's hand-written Friend
  // Notes the same way. Each version covers exactly the modules it names, so v1
  // and v2 files stay restorable forever and never touch what they predate.
  const BACKUP_VERSION = 4;
  const SUPPORTED_BACKUP_VERSIONS = Object.freeze([1, 2, 3, 4]);
  const BACKUP_MIME = "application/json;charset=utf-8";
  const AUTO_INTERVAL_PREFIX = "weiboToolkit.friendRadar.autoInterval.v1.";
  const AUTO_ATTEMPT_PREFIX = "weiboToolkit.friendRadar.autoAttempt.v1.";
  const AUTO_OUTCOME_PREFIX = "weiboToolkit.friendRadar.autoOutcome.v1.";
  const FOLLOWER_AUTO_INTERVAL_PREFIX =
    "weiboToolkit.followerSnapshot.autoInterval.v1.";
  const FOLLOWER_AUTO_ATTEMPT_PREFIX =
    "weiboToolkit.followerSnapshot.autoAttempt.v1.";
  const FOLLOWER_AUTO_OUTCOME_PREFIX =
    "weiboToolkit.followerSnapshot.autoOutcome.v1.";
  const AUTO_STARTUP_DELAY_MS = 5000;
  const AUTO_ATTEMPT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
  const AUTO_STATUS_DURATION_MS = 5000;
  const AUTO_INTERVAL_HOURS = Object.freeze([0, 24, 48, 72, 168, 360]);
  const LAUNCHER_LABEL = "Weibo Toolkit";
  // Toolkit-level appearance preference, deliberately outside the versioned
  // Friend Radar state and outside backup v1.
  const THEME_KEY = "weiboToolkit.theme.v1";
  const DEFAULT_THEME = "system";
  const BROWSE_TAB_KEY = "weiboToolkit.ui.browseTab.v1";
  const HIDE_HOT_SEARCH_KEY = "weiboToolkit.page.hideHotSearch.v1";
  const HIDE_SUGGESTED_PEOPLE_KEY = "weiboToolkit.page.hideSuggestedPeople.v1";
  const HIDE_RIGHT_SIDEBAR_KEY = "weiboToolkit.page.hideRightSidebar.v1";
  const HIDE_TOP_RECOMMEND_KEY = "weiboToolkit.page.hideTopRecommend.v1";
  const HIDE_TOP_VIDEO_KEY = "weiboToolkit.page.hideTopVideo.v1";
  const PREFER_LATEST_FEED_KEY = "weiboToolkit.page.preferLatestFeed.v1";
  const HIDE_LATEST_RECOMMENDED_KEY =
    "weiboToolkit.page.hideLatestRecommended.v1";
  const STRONG_FEED_PROMOTION_FILTER_KEY =
    "weiboToolkit.page.strongFeedPromotionFilter.v1";
  const AUTO_EXPAND_LONG_POSTS_KEY =
    "weiboToolkit.page.autoExpandLongPosts.v1";
  const SHOW_PROFILE_EXTRAS_KEY =
    "weiboToolkit.page.showProfileExtras.v1";
  const PROFILE_VISIT_STORAGE_PREFIX =
    "weiboToolkit.profileVisits.v1.";
  const CHANGELOG_SEEN_VERSION_KEY =
    "weiboToolkit.ui.lastSeenChangelogVersion.v1";
  const USAGE_ENABLED_KEY = "weiboToolkit.usage.enabled.v1";
  const USAGE_CORNER_KEY = "weiboToolkit.usage.corner.v1";
  const USAGE_STORAGE_PREFIX = "weiboToolkit.usage.v1.";
  const USAGE_LOCK_PREFIX = "weibo-toolkit-usage-state-";
  const USAGE_STATE_VERSION = 1;
  const USAGE_INACTIVITY_MS = 60 * 1000;
  const USAGE_HEARTBEAT_MS = 10 * 1000;
  const USAGE_MAX_HEARTBEAT_GAP_MS = 15 * 1000;
  const USAGE_FLUSH_MS = 20 * 1000;
  const USAGE_POST_DWELL_MS = 800;
  const USAGE_POST_VISIBILITY_RATIO = 0.5;
  const USAGE_RETENTION_DAYS = 90;
  const USAGE_CORNER_ID = "wfr-usage-corner";
  const LATEST_FEED_SESSION_MARKER =
    "weiboToolkit.page.latestFeedNormalized.v1";
  const PAGE_PREFERENCE_STYLE_ID = "wfr-page-preferences-style";
  const LATEST_RECOMMENDED_HIDDEN_CLASS =
    "wfr-latest-recommended-hidden";
  const STRONG_FEED_PROMOTION_HIDDEN_CLASS =
    "wfr-strong-feed-promotion-hidden";
  const STRONG_FEED_PROMOTION_TAG_TEXTS = Object.freeze([
    "荐读",
    "广告",
    "推荐",
    "推广",
  ]);
  const AUTO_EXPAND_INTERSECTION_RATIO = 0.25;
  const PROFILE_EXTRAS_ID = "wfr-profile-extras";
  const WEIBO_MAIN_ORIGIN = "https://weibo.com";
  const AUTO_CHANGELOG_FROM_VERSION = "0.8.1";
  const NEW_YEAR_GREETING_VERSION = "0.15.0";
  // Local time; the window runs past the 2027 Spring Festival.
  const NEW_YEAR_GREETING_END = new Date(2027, 2, 1).getTime();
  const NEW_YEAR_CAT = [
    "　　　　　　 　 _y'\"￣￣￣￣｀＞'\"￣￣〉",
    "　<´￣￣∨´: : : : : : : : : : : : : : :.＼三〈",
    "　 ∨￣｀７: : : : : : : : : : : : ＼: : : :.:.∨j{’",
    "　　∨ｲ_/: : : : : : : : : :ﾊ: : : : :＼ : :.:.|八",
    ".　　 }从: : : : : :.＿＿/ .!ﾊ ＿＿ヾ: :.|ﾍ.i",
    ".　　 |: :.!: :.＞'\"　rﾍ　｀ヽ〈　　爪 ｀ヽ!:.:.|",
    ".　　 |: ∧:.｀ー──一'\"　｀ー─一''ﾉ∨",
    ".　　 |: ::∧: :.i.:|　　　(＿人＿)　 .／￣ ヽ",
    ".　　 |:.:/:∧: | ﾄ-z イ￣｀ヽ＿ イ{　　 　 .}",
    ".　　 Ⅳ从人ﾚﾍ∧　　　　.}　　　廴＿_,ノ",
    "　 　 　 　 　 　/　廴＿_,ノ 　 　　|",
    ".　　　　 　 　 /　　　　　　　 　 　.|",
  ].join("\n");
  const PROFILE_TAB_LABELS = Object.freeze([
    "精选",
    "微博",
    "视频",
    "音频",
    "相册",
  ]);
  const CHANGELOG_BY_VERSION = Object.freeze({
    "0.15.0": Object.freeze({
      added: Object.freeze([
        "关系时间线合并同一 UID 的关系雷达与粉丝变化记录，按观察时间排列并标明来源",
        "本次更新按账号汇总，可搜索曾用名、筛选有档案的人，再查看完整时间线或编辑档案",
        "全局搜索合并关注、粉丝、历史事件与友人档案，可按 UID、昵称、备注和标签查找",
        "粉丝体检新增快捷条件和可移除的筛选标签，批量预览可逐人核对 UID、取消选择并查看预计等待时间",
        "恢复备份前可按 UID 核对友人档案的增删、备注和标签差异，私人内容默认收起",
      ]),
      improved: Object.freeze([
        "更新整体配色与版式，关注用蓝色、粉丝用紫色标示，名单以细线分隔",
        "首页展示首次使用提示、正在进行的更新和本页最近一次手动更新摘要",
        "关注名单、关系事件、粉丝变化和友人档案采用紧凑布局，支持按历史昵称查找",
        "关系概览可直接筛选互关或单向关注，历史统计默认收起",
        "移除内容重复的「查看状态」页，相关信息可在首页、关系概览和更新结果中查看",
        "其他标签页更新数据后，首页和未读数同步刷新，已打开的名单可保留筛选并手动刷新",
        "手动更新显示已用时间，收起后可从右下角直接回到进度页",
      ]),
      fixed: Object.freeze([
        "部分关系数据无法读取时提示记录可能不完整，从时间线返回时保留列表位置和操作焦点",
        "切换账号或其他标签页恢复备份后，重新核对事件身份和档案版本，避免旧页面改动新记录",
      ]),
    }),
    "0.14.2": Object.freeze({
      added: Object.freeze([
        "为 Greasy Fork 提供简体中文脚本名称、简介和使用说明",
      ]),
    }),
    "0.14.1": Object.freeze({
      improved: Object.freeze([
        "调整面板标题、事件卡片字段和按钮文字的对齐，窄窗口下更新与回看按钮显示在说明下方",
        "按 UID 打开档案、展开粉丝体检筛选和加载更多结果时，键盘焦点跟随当前操作",
        "关系事件和关注名单按账号显示剩余数量，绘制列表时一次统计各账号的历史事件数",
        "粉丝变化翻页和导出复用筛选结果，移除记录按搜索结果导出并显示条数",
        "单个移除默认聚焦取消，批量移除的确认按钮旁保留不可自动恢复的提示",
      ]),
      fixed: Object.freeze([
        "普通单聊切换后会更新导出按钮，导出结果只在所属登录账号和会话中显示",
        "选择文件或读取私信时切换会话或登录账号会停止导出，文件写入期间显示保存状态",
        "导出列表及恢复备份写入前再次核对登录账号，拒绝恢复事件 ID 重复的备份",
        "关系事件标为已读后保留操作位置，关闭详情后不再因保存完成而重新弹出",
        "清除粉丝变化前再次核对登录账号，按观察时间刷新列表及对应的粉丝快照信息",
        "从友人档案返回粉丝变化时恢复卡片焦点，批量移除停止后将焦点移到结果",
      ]),
    }),
    "0.14.0": Object.freeze({
      added: Object.freeze([
        "可单独隐藏右栏「你可能感兴趣的人」，也可直接点选有标题的卡片来屏蔽，支持撤销和逐项恢复",
        "手动更新后可只看本次变化，关闭面板后也可从首页回看当前账号在本页的上一次手动更新",
        "首页未读数可直接打开未读关系事件，左下角新增 GitHub 与 Greasy Fork 项目入口",
      ]),
      improved: Object.freeze([
        "更新结果优先显示变化和失败原因，请求数、跨页重复与零变化项收进「扫描详情」",
        "关系事件的批量标记与导出跟随筛选，全部已读或没有匹配时可一键返回完整列表",
        "粉丝变化导出显示匹配条数，只在未筛选时提供清空全部记录的确认",
        "浏览体验记住上次打开的页签，保存失败和设置生效条件直接显示在对应开关旁",
      ]),
    }),
    "0.13.0": Object.freeze({
      added: Object.freeze([
        "首页新增“一键全部更新”，按顺序执行关系雷达与粉丝快照更新，支持两步进度、分步取消与合并结果页",
        "备份升级为 Backup v4，扩展覆盖移除记录、体检预设、使用统计与主页访问记录，兼容旧版 v1–v3 备份",
        "友人档案支持按 UID 直接新建或查看，并支持按当前筛选导出友人档案、关系概览及粉丝变化的 CSV / Markdown",
        "粉丝体检新增友人档案与标签筛选、粉丝数与微博数下限、注册时间截止及按粉丝数/微博数降序排序",
        "关系事件新增事件类型与仅看未读筛选，支持在事件卡片和详情页直接标为已读",
      ]),
      improved: Object.freeze([
        "关系事件、粉丝变化、关系概览及粉丝体检支持按友人档案内容与标签搜索，并在列表中展示档案摘要",
        "私信导出文件名自动附带已清洗的聊天对象昵称或 UID",
        "信息流友人档案入口固定为轻量图标按钮，消除行内重排抖动，同时保留已备注与历史昵称提示",
      ]),
    }),
    "0.12.1": Object.freeze({
      added: Object.freeze([
        "关系雷达手动更新支持中途取消，关系事件支持搜索改名事件的旧昵称",
        "粉丝体检新增重置筛选，并可从体检卡片和移除记录直接打开主页或友人档案",
      ]),
      improved: Object.freeze([
        "关系事件、粉丝变化、关系概览、友人档案、粉丝体检和移除记录从子页面返回时保留展开条数与滚动位置",
        "自动更新间隔改为选择即保存；私信导出接入深浅色主题与 30 秒请求超时保护",
        "优化多档案与长信息流的本地记录索引性能，补充信息流书签曾用名提示与关闭标签页前的未完成操作保护",
      ]),
      fixed: Object.freeze([
        "修复私信页面启动顺序导致的初始化异常，以及粉丝体检未知移除结果在往返子页面后丢失隔离状态的问题",
      ]),
    }),
    "0.12.0": Object.freeze({
      added: Object.freeze([
        "关系概览新增当前可见关注名单，可按互关或单向关注筛选，按昵称、微博备注或 UID 搜索",
        "微博计步器新增近 7 天、近 30 天汇总和历史每日明细，浏览条数按日累计",
        "粉丝变化支持按昵称或 UID 搜索，并可从事件卡片打开主页或写友人档案",
      ]),
      improved: Object.freeze([
        "从关系概览、关系事件或粉丝变化进入档案与时间线后，可返回原入口并保留筛选条件",
        "调整深浅色主题、字体、控件和卡片样式，以及私信导出控件的宽度约束",
      ]),
      fixed: Object.freeze([
        "切换工具箱面板时也检查档案未保存修改，拒绝离开后保留原草稿与编辑状态",
        "工具箱面板打开时，Esc 不再同时关闭底层的历史昵称浮层或信息流档案卡片",
        "自动更新失败时优先显示具体原因，正确提示请求超时、请求安全上限和浏览器锁不可用",
      ]),
    }),
    "0.11.0": Object.freeze({
      added: Object.freeze([
        "粉丝体检可保存筛选方案、按粉丝数等排序，并可按筛选结果的顺序一次选满 200 个",
        "移除记录：成功移除的粉丝会尽力写入本地记录，可搜索和导出 CSV",
        "手动更新进行中可回到进度页；离开后才完成的更新，结果可在首页查看",
        "关系事件按账号归并显示，并可从事件卡片直接写友人档案",
      ]),
      improved: Object.freeze([
        "已移除的账号不再列出，可以连续处理多批，无需先更新粉丝快照",
        "批量选择默认跳过快照中你也关注或有友人档案的账号，仍可逐个勾选",
        "友人档案有未保存修改时，关闭或返回前先确认；保存进行中不能离开",
        "批量移除中某个账号的操作长时间未完成时，提示退出方式及其后果",
      ]),
    }),
    "0.10.2": Object.freeze({
      improved: Object.freeze([
        "粉丝体检支持跨页手动保留选择，每批最多移除 200 个；修改筛选条件会清空选择",
        "长面板随内容增长，粉丝体检操作栏贴底显示，滚动预留随操作栏高度变化更新",
        "调整事实卡片和事件行，扫描进度改为吃豆人动画，尊重减少动态效果偏好",
      ]),
      fixed: Object.freeze([
        "批量执行期间保护面板和停止入口，拒绝忙碌时的选择变更",
        "选择或账号状态变化时作废旧确认，执行前重新核对名单，避免重试结果待确认的账号",
        "修复窄窗口中的长昵称、错误码、设置页签和历史昵称浮层溢出，以及确认按钮被底栏遮挡的问题",
      ]),
    }),
    "0.10.1": Object.freeze({
      improved: Object.freeze([
        "工具箱首页改为模块布局，统一深浅色主题、控件和状态显示",
        "补齐面板和页签的键盘操作与焦点恢复，输入时延后新功能通知",
        "重写项目介绍，明确功能范围、本地数据与操作边界",
      ]),
      fixed: Object.freeze([
        "修复多标签页关系雷达更新时，较晚返回的旧结果可能覆盖新快照的问题",
        "修复雷达本地数据损坏后无法打开工具箱或用备份恢复的问题",
        "关注和粉丝读取增加请求期限，粉丝取消可中断读取并阻止等待提交的写入",
        "修复扫描结果可能替换当前面板、恢复结果可能覆盖新草稿的问题",
      ]),
    }),
    "0.10.0": Object.freeze({
      added: Object.freeze([
        "新增友人档案：为账号写私人备注、添加标签，并按昵称、UID、备注或标签搜索",
        "新增可选主页和信息流友人档案；点击作者旁的书签即可查看、添加或编辑",
        "备份升级为 Backup v3，包含友人档案；恢复旧 v1/v2 备份不会影响已有档案",
      ]),
      improved: Object.freeze([
        "友人卡片默认先查看，主动编辑后才显示表单；没有实际修改时可直接关闭",
        "信息流入口使用轻量书签，支持无评语纯转发的昵称位置；卡片过高时内部滚动",
      ]),
      fixed: Object.freeze([
        "保护跨标签编辑与同页草稿，避免较新的备注被静默覆盖",
        "信息流节点复用时重新校验作者；原微博消失后有修改的草稿停靠在窗口内",
        "输入法组词期间的回车不会添加标签或触发保存",
      ]),
    }),
    "0.9.5": Object.freeze({
      improved: Object.freeze([
        "改进推广内容过滤在不同信息流结构下的识别与恢复行为",
        "改进自动更新状态记录的一致性，避免不同更新尝试的结果被错误对应",
      ]),
      fixed: Object.freeze([
        "修复部分内嵌推广模块可能导致正常微博整条被隐藏的问题",
        "修复备份恢复与粉丝快照并发更新时可能覆盖较新本地状态或产生错误变化记录的问题",
        "修复部分备份恢复失败情况下状态提示不够准确的问题",
      ]),
    }),
    "0.9.4": Object.freeze({
      improved: Object.freeze([
        "改进信息流页面增强的内部更新机制，减少无意义的重复处理和资源占用",
      ]),
      fixed: Object.freeze([
        "修复推广过滤在部分页面结构下可能反复触发自身更新的问题",
        "修复首页与个人主页快速切换时，信息流页面增强可能未能重新绑定的问题",
        "修复微博信息流容器被重新创建后，页面增强可能继续停留在旧容器的问题",
      ]),
    }),
    "0.9.3": Object.freeze({
      improved: Object.freeze([
        "优化原创长微博自动展开时机：滚动过程中不再展开，并优先在当前阅读位置稳定后处理",
        "隐藏信息流推广内容时改进虚拟列表布局处理，减少被隐藏卡片留下大块空白",
      ]),
      fixed: Object.freeze([
        "修复长微博在已经划过后从页面上方迟到展开，导致当前阅读位置明显位移的问题",
        "修复部分推广卡片隐藏后仍保留原有虚拟列表高度、形成大面积空白的问题",
      ]),
    }),
    "0.9.2": Object.freeze({
      improved: Object.freeze([
        "自动展开调整为“自动展开原创长微博”，并支持首页、“最新微博”和数字 UID 个人主页；转发微博保持折叠",
        "改进信息流推广内容识别，并增强对当前微博卡片结构和虚拟列表复用的适配",
      ]),
      fixed: Object.freeze([
        "修复页面加载时信息流尚未挂载，导致推广过滤或自动展开可能需要切换设置后才会启动的问题",
        "修复正常滚动和虚拟列表复用过程中，新出现的推广卡片或原创长微博可能漏处理的问题",
      ]),
    }),
    "0.9.1": Object.freeze({
      added: Object.freeze([
        "新增可选“强力规则”，可进一步尝试隐藏推荐、广告等推广标签和明确广告模块",
        "新增“自动展开长微博”，可在首页和“最新微博”中自动展开进入视野的外层长微博",
      ]),
      improved: Object.freeze([
        "“页面设置”整理为“浏览体验”，并分为“信息流 / 增强 / 净化”三个页签",
        "整理页面功能与启动任务的生命周期边界，减少互相干扰",
      ]),
    }),
    "0.9.0": Object.freeze({
      improved: Object.freeze([
        "项目源码拆分为可维护的有序源码片段，发布脚本仍保持单文件",
        "新增可复现构建与源码/发布文件一致性校验",
      ]),
    }),
    "0.8.3": Object.freeze({
      improved: Object.freeze([
        "“隐藏荐读”现在同时支持首页和“最新微博”",
      ]),
      fixed: Object.freeze([
        "修复首页中明确标记为“荐读”的内容不会被该设置隐藏的问题",
      ]),
    }),
    "0.8.2": Object.freeze({
      improved: Object.freeze([
        "项目说明改为中文主导，安装、隐私与功能边界更清晰",
        "新增公开核心回归测试，便于验证关键数据语义与导出安全",
      ]),
    }),
    "0.8.1": Object.freeze({
      added: Object.freeze([
        "最新微博可隐藏明确标记为“荐读”的内容",
        "个人主页可显示 Toolkit 本地小档案",
        "新增“微博计步器”，可在本地查看网页版活跃时间和浏览数量",
      ]),
      improved: Object.freeze(["新增版本更新提示，可查看历史更新记录"]),
    }),
    "0.8.0": Object.freeze({
      added: Object.freeze([
        "新增默认关闭的“页面设置”",
        "每个标签页可优先一次进入按时间排序的“最新微博”",
        "可独立隐藏微博热搜、整个右侧栏、顶部推荐或顶部视频入口",
      ]),
    }),
    "0.7.1": Object.freeze({
      improved: Object.freeze([
        "自动更新设置可显示最近一次自动尝试的成功、失败或安全跳过结果",
        "粉丝体检筛选布局更清晰，并支持公开微博数上限",
      ]),
      fixed: Object.freeze([
        "粉丝快照自动更新不再依据不可靠的接口总数提前放弃扫描",
      ]),
    }),
    "0.7.0": Object.freeze({
      added: Object.freeze([
        "新增粉丝快照与中性的粉丝变化记录",
        "新增本地粉丝体检筛选",
        "支持逐个或最多 50 个一批、逐项确认并顺序执行的移除粉丝操作",
        "备份升级为 v2，可包含粉丝快照和粉丝变化记录",
        "私信 Markdown 导出可在支持的浏览器中先选择保存位置",
      ]),
    }),
    "0.6.0": Object.freeze({
      added: Object.freeze([
        "可将当前普通一对一私信会话导出为紧凑的 Markdown 对话记录",
        "支持顺序读取较长历史、进度显示、取消和分页完整性校验",
      ]),
    }),
    "0.5.2": Object.freeze({
      improved: Object.freeze([
        "Toolkit 外观可选择跟随系统、浅色或深色",
        "改善浅色模式下的启动器可读性，并集中显示自动更新与外观设置",
      ]),
    }),
    "0.5.1": Object.freeze({
      added: Object.freeze([
        "启动器新增未读事件提示，并可查看关系概览",
        "关系事件可导出为 CSV 或 Markdown",
      ]),
      improved: Object.freeze([
        "用户脚本菜单简化为一个“打开工具箱”入口",
        "Toolkit 自有界面支持跟随系统深色外观",
      ]),
    }),
    "0.5.0": Object.freeze({
      added: Object.freeze([
        "新增备份恢复：验证账号和文件后预览并完整替换本地关系雷达状态",
        "新增默认关闭的页面打开时自动更新，可选择多个固定间隔",
      ]),
    }),
    "0.4.0": Object.freeze({
      added: Object.freeze([
        "立即更新时显示当前页、请求数和已验证记录数",
        "新增事件详情和按 UID 归并的个人关系时间线",
        "事件列表可按昵称或 UID 搜索",
      ]),
    }),
    "0.3.2": Object.freeze({
      improved: Object.freeze([
        "单次关系雷达扫描请求上限从 30 提高到 100",
        "达到请求上限时显示已请求、已读取和接口报告总数",
      ]),
    }),
    "0.3.1": Object.freeze({
      improved: Object.freeze(["在用户脚本元数据中明确标注 MPL-2.0 许可"]),
    }),
    "0.3.0": Object.freeze({
      added: Object.freeze([
        "关系雷达可按稳定 UID 保存可见关注快照并比较后续变化",
        "记录新增、消失、关注你的状态变化和昵称变化",
        "提供独立的 Weibo Toolkit 启动器和用户脚本菜单入口",
        "可手动导出当前账号的本地 JSON 备份",
      ]),
    }),
  });
  const THEME_VALUES = Object.freeze(["system", "light", "dark"]);
  const THEME_CHOICES = Object.freeze([
    ["system", "跟随系统"],
    ["light", "浅色"],
    ["dark", "深色"],
  ]);

  const EVENT = Object.freeze({
    VISIBLE_FOLLOWING_ADDED: "VISIBLE_FOLLOWING_ADDED",
    VISIBLE_FOLLOWING_DISAPPEARED: "VISIBLE_FOLLOWING_DISAPPEARED",
    FOLLOW_ME_GAINED: "FOLLOW_ME_GAINED",
    FOLLOW_ME_LOST: "FOLLOW_ME_LOST",
    SCREEN_NAME_CHANGED: "SCREEN_NAME_CHANGED",
  });

  const EVENT_LABELS = Object.freeze({
    [EVENT.VISIBLE_FOLLOWING_ADDED]: "出现在你的可见关注列表",
    [EVENT.VISIBLE_FOLLOWING_DISAPPEARED]: "从你的可见关注列表消失",
    [EVENT.FOLLOW_ME_GAINED]: "开始关注你",
    [EVENT.FOLLOW_ME_LOST]: "停止关注你",
    [EVENT.SCREEN_NAME_CHANGED]: "昵称已更改",
  });

  const FAILURE_LABELS = Object.freeze({
    UID_UNAVAILABLE: "无法可靠识别当前登录账号。",
    ACCOUNT_CHANGED_DURING_SCAN: "当前登录账号与本页不一致或已变化，请刷新微博后重试。",
    SESSION_UNVERIFIED: "无法核实当前登录账号，请刷新微博并确认登录后重试。",
    STALE_SCAN: "扫描结果早于当前已保存快照。",
    RADAR_SCAN_CANCELLED: "读取已取消。",
    LOGIN_REQUIRED: "登录已失效，请重新登录。",
    HTTP_ERROR: "接口返回 HTTP 错误。",
    CHALLENGE_OR_UNEXPECTED_RESPONSE: "收到验证页面或意外 HTML。",
    NON_JSON_RESPONSE: "接口未返回有效 JSON。",
    UNEXPECTED_CONTENT_TYPE: "接口响应类型异常。",
    UNEXPECTED_SCHEMA: "接口数据结构异常。",
    PAGINATION_FAILURE: "分页链不可信。",
    NETWORK_ERROR: "网络请求失败。",
    PERSISTENCE_ERROR: "本地保存失败。",
    CONCURRENT_MODIFICATION:
      "检测到另一个微博标签页正在修改关系雷达数据，本次操作未保存。请在其中一个标签页重新操作。",
    STORAGE_ERROR: "本地状态无法读取。",
    BACKUP_EXPORT_ERROR: "备份导出失败。",
    BACKUP_RESTORE_ERROR: "备份恢复失败。",
    EVENT_EXPORT_ERROR: "事件导出失败。",
    UPDATE_ALREADY_RUNNING: "另一个关系扫描正在进行。",
    STATE_LOCK_UNAVAILABLE:
      "暂时无法安全地保存本地数据，本次操作未保存。请稍后重试。",
    UNKNOWN_FAILURE: "未知失败。",
  });

  const hasOwn = (value, key) =>
    Object.prototype.hasOwnProperty.call(value, key);

  let updateRunning = false;
  let automaticUpdateOwnerUid = null;
  let followerUpdateRunning = false;
  let privateMessageExportInFlight = false;
  let beforeUnloadGuardInstalled = false;
  // A manual scan in this tab, so its progress panel can be reopened after it
  // was closed, and the outcome of one that finished while the user was
  // elsewhere. Both live only as long as the page: they are a convenience for
  // this visit, not a record.
  let manualRadarRun = null;
  let manualFollowerRun = null;
  let manualAllRun = null;
  let unseenManualRadarResult = null;
  let unseenManualFollowerResult = null;
  let unseenManualAllResult = null;
  const lastManualUpdateByOwner = new Map();
  let followerRemovalInFlight = false;
  let backupRestoreSelecting = false;
  let backupRestoreRunning = false;
  let usagePreviewOwnerUid = null;
  let usageGeneration = 0;

  function anyRelationshipTaskBusy() {
    return (
      updateRunning ||
      followerUpdateRunning ||
      followerRemovalInFlight ||
      backupRestoreRunning ||
      manualAllRun !== null
    );
  }
  let panelRoot = null;
  let panelCache = null;
  let panelSizeFixed = false;
  let panelReturnFocus = null;
  let panelHeaderButtons = [];
  let panelExitLocked = false;
  let launcherButton = null;
  let launcherLabel = null;
  let launcherBadge = null;
  let launcherStatusTimer = null;
  let launcherStatusOwnerUid = null;
  let currentTheme = DEFAULT_THEME;
  let pageCleanupPreferences = null;
  let pagePreferenceStyleNode = null;
  let preferLatestFeed = false;
  let pageRouteHookInstalled = false;
  let pageRouteSyncScheduled = false;
  let latestFeedNavigationPending = false;
  let latestRecommendedObserver = null;
  let latestRecommendedRoot = null;
  let latestRecommendedDiscoveryObserver = null;
  let latestRecommendedDiscoveryHost = null;
  let longPostIntersectionObserver = null;
  let longPostObservedControls = new Set();
  let longPostClickedControlStates = new WeakMap();
  let profileExtrasObserver = null;
  let profileExtrasDiscoveryTimer = null;
  let profileExtrasDiscoveryCount = 0;
  let profileExtrasEnsureScheduled = false;
  let activeProfileContext = null;
  let activeProfileNicknamePopover = null;
  let usageEnabledPreference = false;
  let usageCornerPreference = false;
  let usageRuntimeOwnerUid = null;
  let usageState = null;
  let usageSessionOwnerUid = null;
  let usageSessionActiveSeconds = 0;
  let usageSessionPostIds = new Set();
  let usagePending = { activeSeconds: 0, postIds: new Set() };
  let usageLastActivityMonotonic = Number.NEGATIVE_INFINITY;
  let usageLastHeartbeatMonotonic = null;
  let usageHeartbeatTimer = null;
  let usageFlushTimer = null;
  let usageFlushInFlight = null;
  let usageListenersInstalled = false;
  let usageFeedRoot = null;
  let usageFeedObserver = null;
  let usageFeedMutationsScheduled = false;
  let usagePendingMutations = [];
  let usageIntersectionObserver = null;
  let usageFeedDiscoveryTimer = null;
  let usageFeedDiscoveryCount = 0;
  let usageCardStates = new Map();
  let usageCornerButton = null;
  let panelDismissHandler = null;

  function normalizeStableUid(value) {
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    }
    if (typeof value === "string") {
      const candidate = value.trim();
      return /^[1-9]\d*$/.test(candidate) ? candidate : null;
    }
    return null;
  }

  function normalizeNonNegativeInteger(value) {
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
  }

  function determineCurrentUid() {
    try {
      if (typeof unsafeWindow !== "undefined" && unsafeWindow.$CONFIG) {
        const uid = normalizeStableUid(unsafeWindow.$CONFIG.uid);
        if (uid !== null) {
          return { ok: true, uid, method: "unsafeWindow.$CONFIG.uid" };
        }
      }
    } catch (_) {
      // A blocked or missing page global is not evidence of an authenticated UID.
    }
    return { ok: false, failureKind: "UID_UNAVAILABLE" };
  }

  function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function cancellableDelay(milliseconds, cancelSignal) {
    if (!cancelSignal) return delay(milliseconds);
    if (cancelSignal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        cancelSignal.removeEventListener("abort", onAbort);
        resolve();
      };
      const timer = setTimeout(() => {
        cancelSignal.removeEventListener("abort", onAbort);
        resolve();
      }, milliseconds);
      cancelSignal.addEventListener("abort", onAbort);
    });
  }

  function clearNode(node) {
    if (!node) return;
    while (node.childNodes.length > 0) node.removeChild(node.childNodes[0]);
  }

  function handleBeforeUnload(event) {
    if (!shouldProtectPageUnload()) return;
    event.preventDefault();
    event.returnValue = "";
  }

  function shouldProtectPageUnload() {
    return Boolean(
      privateMessageExportInFlight ||
        backupRestoreRunning ||
        followerRemovalInFlight ||
        anyFriendNoteEditorHasUnsavedChanges()
    );
  }

  function syncBeforeUnloadGuard() {
    if (
      typeof window === "undefined" ||
      !window ||
      typeof window.addEventListener !== "function" ||
      typeof window.removeEventListener !== "function"
    ) {
      return;
    }
    const needed = shouldProtectPageUnload();
    if (needed && !beforeUnloadGuardInstalled) {
      window.addEventListener("beforeunload", handleBeforeUnload);
      beforeUnloadGuardInstalled = true;
    } else if (!needed && beforeUnloadGuardInstalled) {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      beforeUnloadGuardInstalled = false;
    }
  }

  const SCAN_REQUEST_TIMEOUT_MS = 30000;
  const SESSION_HOME_URL = WEIBO_MAIN_ORIGIN + "/";

  // One read request for a scan, with a deadline that also covers reading the
  // body. A request that never settles would otherwise keep the running flag
  // set for the life of the page. cancelSignal, when given, ends the wait too;
  // the caller decides whether an aborted request was a cancellation.
  async function fetchScanPage(href, cancelSignal) {
    const home = href === SESSION_HOME_URL;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SCAN_REQUEST_TIMEOUT_MS);
    const forwardCancel = () => controller.abort();
    if (cancelSignal) {
      if (cancelSignal.aborted) controller.abort();
      else cancelSignal.addEventListener("abort", forwardCancel);
    }
    const networkFailure = (error, httpStatus) => {
      const failure = {
        ok: false,
        failureKind: "NETWORK_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
      if (typeof httpStatus === "number") failure.httpStatus = httpStatus;
      if (timedOut) failure.reason = "REQUEST_TIMEOUT";
      return failure;
    };
    try {
      let response;
      try {
        response = await fetch(href, {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: home ? "text/html" : "application/json" },
          cache: "no-store",
          redirect: home ? "manual" : "follow",
          signal: controller.signal,
        });
      } catch (error) {
        return networkFailure(error);
      }
      try {
        return { ok: true, response, body: await response.text() };
      } catch (error) {
        return networkFailure(error, response.status);
      }
    } finally {
      clearTimeout(timer);
      if (cancelSignal) cancelSignal.removeEventListener("abort", forwardCancel);
    }
  }

  // A loaded tab can keep A's $CONFIG after another tab signs in as B.
  // Only read the desktop home page's guarded JSON assignment. Do not run
  // scripts, load subresources or infer the viewer from a profile or list.
  function sessionUidFromHome(html) {
    let uid = null;
    for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
      const config = /\btry\s*\{\s*window\.\$CONFIG\s*=\s*(\{[\s\S]*?\})\s*;\s*\}\s*catch\s*\(/g;
      for (const [, literal] of script.matchAll(config)) {
        if (uid !== null) return null;
        let data;
        try {
          data = JSON.parse(literal);
        } catch (_) {
          return null;
        }
        if (!isPlainObject(data.user)) return null;
        uid = normalizeStableUid(data.user.id);
        if (uid === null ||
            (hasOwn(data.user, "idstr") && normalizeStableUid(data.user.idstr) !== uid) ||
            (hasOwn(data, "uid") && normalizeStableUid(data.uid) !== uid)) return null;
      }
    }
    return uid;
  }

  async function verifySessionOwner(ownerUid, cancelSignal) {
    const changed = { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN" };
    const unverified = { ok: false, failureKind: "SESSION_UNVERIFIED" };
    if (location.origin !== WEIBO_MAIN_ORIGIN) return unverified;
    if (!isCurrentOwner(ownerUid)) return changed;
    const fetched = await fetchScanPage(SESSION_HOME_URL, cancelSignal);
    if (!fetched.ok) return fetched;
    const { response, body } = fetched;
    if (!response.ok || response.status !== 200 || response.redirected || response.url !== SESSION_HOME_URL ||
        !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) return unverified;
    const uid = sessionUidFromHome(body);
    if (uid === null) return unverified;
    return uid === ownerUid && isCurrentOwner(ownerUid) ? { ok: true } : changed;
  }

  // No session result is reused across scans or the two stages of "update
  // all". Keep network reads outside the short snapshot write locks.
  async function scanWithVerifiedSession(ownerUid, cancelKind, scan, {
    isCancelled, cancelSignal: signal, beforeFirstRequest,
  }) {
    const cancelled = () => signal?.aborted || isCancelled?.();
    const stopped = { ok: false, failureKind: cancelKind, requestsMade: 0 };
    if (cancelled()) return stopped;
    const before = await verifySessionOwner(ownerUid, signal);
    if (cancelled()) return stopped;
    if (!before.ok) return { ...before, requestsMade: 0 };
    // A stale tab must not start the real owner's automatic scan cooldown.
    if (beforeFirstRequest) {
      const permission = beforeFirstRequest();
      if (!permission.ok) return { ...permission, requestsMade: 0, failedPage: 1 };
    }
    const result = await scan();
    if (!result.ok) return result;
    const { requestsMade } = result;
    if (cancelled()) return { ...stopped, requestsMade };
    const after = await verifySessionOwner(ownerUid, signal);
    if (cancelled()) return { ...stopped, requestsMade };
    return after.ok ? result : { ...after, requestsMade };
  }

  function buildRequestUrl(ownerUid, page) {
    const url = new URL(ENDPOINT, location.origin);
    url.searchParams.set("uid", ownerUid);
    url.searchParams.set("page", String(page));
    return url;
  }

  function looksLikeLoginUrl(url) {
    try {
      const parsed = new URL(url);
      return (
        parsed.hostname === "passport.weibo.com" ||
        /(^|\/)login(?:\/|$)/i.test(parsed.pathname)
      );
    } catch (_) {
      return false;
    }
  }

  function looksLikeHtml(contentType, body) {
    return (
      /text\/html|application\/xhtml\+xml/i.test(contentType) ||
      /^\s*(?:<!doctype\s+html|<html\b)/i.test(body)
    );
  }

  async function requestFollowingPage(ownerUid, page, cancelSignal) {
    const url = buildRequestUrl(ownerUid, page);
    const fetched = await fetchScanPage(url.href, cancelSignal);
    if (!fetched.ok) return fetched;
    const { response, body } = fetched;
    const contentType = response.headers.get("content-type") || "unavailable";

    let data = null;
    let validJson = false;
    try {
      data = JSON.parse(body);
      validJson = true;
    } catch (_) {
      // Classified below without treating malformed input as an empty result.
    }

    if (looksLikeLoginUrl(response.url) || response.status === 401) {
      return { ok: false, failureKind: "LOGIN_REQUIRED", httpStatus: response.status };
    }
    if (!response.ok) {
      return { ok: false, failureKind: "HTTP_ERROR", httpStatus: response.status };
    }
    if (looksLikeHtml(contentType, body)) {
      return {
        ok: false,
        failureKind: "CHALLENGE_OR_UNEXPECTED_RESPONSE",
        httpStatus: response.status,
      };
    }
    if (!validJson) {
      return { ok: false, failureKind: "NON_JSON_RESPONSE", httpStatus: response.status };
    }
    if (!/(?:application|text)\/[^;]*json/i.test(contentType)) {
      return {
        ok: false,
        failureKind: "UNEXPECTED_CONTENT_TYPE",
        httpStatus: response.status,
      };
    }
    return { ok: true, data };
  }

  function validateAndConvertUser(user) {
    if (!user || typeof user !== "object" || Array.isArray(user)) {
      return { ok: false, reason: "USER_RECORD_NOT_OBJECT" };
    }

    const requiredFields = [
      "id",
      "idstr",
      "screen_name",
      "following",
      "follow_me",
      "remark",
    ];
    for (const field of requiredFields) {
      if (!hasOwn(user, field)) {
        return { ok: false, reason: `MISSING_USER_FIELD:${field}` };
      }
    }

    const id = normalizeStableUid(user.id);
    const idstr = normalizeStableUid(user.idstr);
    if (id === null || idstr === null || id !== idstr) {
      return { ok: false, reason: "UNUSABLE_OR_CONFLICTING_STABLE_UID" };
    }
    if (typeof user.screen_name !== "string") {
      return { ok: false, reason: "INVALID_SCREEN_NAME" };
    }
    if (typeof user.following !== "boolean") {
      return { ok: false, reason: "INVALID_FOLLOWING_VALUE" };
    }
    if (typeof user.follow_me !== "boolean") {
      return { ok: false, reason: "INVALID_FOLLOW_ME_VALUE" };
    }
    if (typeof user.remark !== "string" && user.remark !== null) {
      return { ok: false, reason: "INVALID_REMARK_VALUE" };
    }

    return {
      ok: true,
      record: {
        uid: idstr,
        screenName: user.screen_name,
        following: user.following,
        followsMe: user.follow_me,
        remark: user.remark,
      },
    };
  }

  function validatePageData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, reason: "TOP_LEVEL_NOT_OBJECT" };
    }
    if (hasOwn(data, "ok") && ![1, "1", true].includes(data.ok)) {
      return { ok: false, reason: "API_OK_INDICATOR_NOT_SUCCESS" };
    }
    if (!Array.isArray(data.users)) {
      return { ok: false, reason: "USERS_ARRAY_MISSING_OR_INVALID" };
    }
    if (!hasOwn(data, "total_number")) {
      return { ok: false, reason: "TOTAL_NUMBER_MISSING" };
    }
    if (!hasOwn(data, "previous_cursor") || !hasOwn(data, "next_cursor")) {
      return { ok: false, reason: "CURSOR_FIELD_MISSING" };
    }
    return { ok: true };
  }

  function reportScanProgress(onProgress, progress) {
    if (typeof onProgress !== "function") return;
    try {
      onProgress(progress);
    } catch (_) {
      // Progress presentation is advisory only and must never affect the scan.
    }
  }

  async function scanFollowing(ownerUid, onProgress, isCancelled, options) {
    const recordsByUid = new Map();
    const seenNextCursors = new Set();
    const seenPaginationStates = new Set();
    let initialReportedTotal = null;
    let reportedTotal = null;
    let maxReportedTotal = 0;
    let reportedTotalChanged = false;
    let previousPageNextCursor = null;
    let requestsMade = 0;

    for (let page = 1; page <= MAX_REQUESTS; page += 1) {
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "RADAR_SCAN_CANCELLED", requestsMade };
      }
      if (requestsMade > 0) {
        await cancellableDelay(REQUEST_DELAY_MS, options.cancelSignal);
      }
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "RADAR_SCAN_CANCELLED", requestsMade };
      }
      const ownerBeforeRequest = determineCurrentUid();
      if (!ownerBeforeRequest.ok || ownerBeforeRequest.uid !== ownerUid) {
        return {
          ok: false,
          failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
          requestsMade,
          failedPage: page,
        };
      }
      requestsMade += 1;

      const response = await requestFollowingPage(
        ownerUid,
        page,
        options.cancelSignal
      );
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "RADAR_SCAN_CANCELLED", requestsMade };
      }
      if (!response.ok) {
        return { ...response, requestsMade, failedPage: page };
      }

      const validation = validatePageData(response.data);
      if (!validation.ok) {
        return {
          ok: false,
          failureKind: "UNEXPECTED_SCHEMA",
          reason: validation.reason,
          requestsMade,
          failedPage: page,
        };
      }

      const pageTotal = normalizeNonNegativeInteger(response.data.total_number);
      const previousCursor = normalizeNonNegativeInteger(
        response.data.previous_cursor
      );
      const nextCursor = normalizeNonNegativeInteger(response.data.next_cursor);
      if (pageTotal === null) {
        return {
          ok: false,
          failureKind: "UNEXPECTED_SCHEMA",
          reason: "INVALID_TOTAL_NUMBER",
          requestsMade,
          failedPage: page,
        };
      }
      if (previousCursor === null || nextCursor === null) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "INVALID_CURSOR_VALUE",
          requestsMade,
          failedPage: page,
        };
      }
      if (initialReportedTotal === null) initialReportedTotal = pageTotal;
      else if (pageTotal !== reportedTotal) reportedTotalChanged = true;
      reportedTotal = pageTotal;
      if (pageTotal > maxReportedTotal) maxReportedTotal = pageTotal;
      if (
        (page === 1 && previousCursor !== 0) ||
        (page > 1 && previousCursor !== previousPageNextCursor)
      ) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "PREVIOUS_CURSOR_CHAIN_BROKEN",
          requestsMade,
          failedPage: page,
        };
      }

      const paginationState = `${page}:${previousCursor}:${nextCursor}`;
      if (seenPaginationStates.has(paginationState)) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "REPEATED_PAGINATION_STATE",
          requestsMade,
          failedPage: page,
        };
      }
      seenPaginationStates.add(paginationState);

      for (let index = 0; index < response.data.users.length; index += 1) {
        const converted = validateAndConvertUser(response.data.users[index]);
        if (!converted.ok) {
          return {
            ok: false,
            failureKind: "UNEXPECTED_SCHEMA",
            reason: converted.reason,
            requestsMade,
            failedPage: page,
            failedRecordIndex: index,
          };
        }
        if (recordsByUid.has(converted.record.uid)) {
          return {
            ok: false,
            failureKind: "PAGINATION_FAILURE",
            reason: "DUPLICATE_STABLE_UID",
            requestsMade,
            failedPage: page,
          };
        }
        recordsByUid.set(converted.record.uid, converted.record);
      }

      reportScanProgress(onProgress, {
        page,
        requestsMade,
        visibleRecordsCollected: recordsByUid.size,
        reportedTotal,
      });

      if (nextCursor === 0) {
        if (recordsByUid.size > reportedTotal) {
          if (reportedTotalChanged && recordsByUid.size <= maxReportedTotal) {
            reportedTotal = recordsByUid.size;
          } else {
            return {
              ok: false,
              failureKind: "PAGINATION_FAILURE",
              reason: "VISIBLE_COUNT_EXCEEDS_REPORTED_TOTAL",
              requestsMade,
              failedPage: page,
            };
          }
        }
        const records = [...recordsByUid.values()].sort((a, b) =>
          a.uid.localeCompare(b.uid)
        );
        return {
          ok: true,
          requestsMade,
          reportedTotalChanged,
          snapshot: {
            capturedAt: new Date().toISOString(),
            reportedTotal,
            visibleCount: records.length,
            unresolvedRelationCount: reportedTotal - records.length,
            records,
          },
        };
      }

      const cursorKey = String(nextCursor);
      if (seenNextCursors.has(cursorKey)) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "REPEATED_NEXT_CURSOR",
          requestsMade,
          failedPage: page,
        };
      }
      seenNextCursors.add(cursorKey);
      previousPageNextCursor = nextCursor;
    }

    return {
      ok: false,
      failureKind: "PAGINATION_FAILURE",
      reason: "HARD_REQUEST_CEILING_REACHED",
      requestsMade,
      visibleRecordsCollected: recordsByUid.size,
      reportedTotal,
    };
  }

  function storageKey(ownerUid) {
    return `${STORAGE_PREFIX}${ownerUid}`;
  }

  function emptyState(ownerUid) {
    return {
      schemaVersion: SCHEMA_VERSION,
      ownerUid,
      latestSnapshot: null,
      events: [],
    };
  }

  function isPlainObject(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  function isValidStoredRecord(record) {
    return Boolean(
      isPlainObject(record) &&
        typeof record.uid === "string" &&
        normalizeStableUid(record.uid) === record.uid &&
        typeof record.screenName === "string" &&
        typeof record.following === "boolean" &&
        typeof record.followsMe === "boolean" &&
        (typeof record.remark === "string" || record.remark === null)
    );
  }

  function isValidStoredSnapshot(snapshot) {
    if (
      !isPlainObject(snapshot) ||
      typeof snapshot.capturedAt !== "string" ||
      !Number.isFinite(Date.parse(snapshot.capturedAt)) ||
      !Number.isSafeInteger(snapshot.reportedTotal) ||
      snapshot.reportedTotal < 0 ||
      !Number.isSafeInteger(snapshot.visibleCount) ||
      snapshot.visibleCount < 0 ||
      !Number.isSafeInteger(snapshot.unresolvedRelationCount) ||
      snapshot.unresolvedRelationCount < 0 ||
      !Array.isArray(snapshot.records) ||
      snapshot.visibleCount !== snapshot.records.length ||
      snapshot.reportedTotal - snapshot.visibleCount !==
        snapshot.unresolvedRelationCount
    ) {
      return false;
    }

    const seenUids = new Set();
    for (const record of snapshot.records) {
      if (!isValidStoredRecord(record) || seenUids.has(record.uid)) return false;
      seenUids.add(record.uid);
    }
    return true;
  }

  function isValidStoredEvent(event) {
    if (
      !isPlainObject(event) ||
      typeof event.id !== "string" ||
      event.id.length === 0 ||
      !Object.values(EVENT).includes(event.type) ||
      typeof event.detectedAt !== "string" ||
      !Number.isFinite(Date.parse(event.detectedAt)) ||
      typeof event.subjectUid !== "string" ||
      normalizeStableUid(event.subjectUid) !== event.subjectUid ||
      typeof event.displayName !== "string" ||
      typeof event.read !== "boolean" ||
      !isPlainObject(event.previous) ||
      !isPlainObject(event.current)
    ) {
      return false;
    }

    if (event.type === EVENT.VISIBLE_FOLLOWING_ADDED) {
      return event.previous.visible === false && event.current.visible === true;
    }
    if (event.type === EVENT.VISIBLE_FOLLOWING_DISAPPEARED) {
      return event.previous.visible === true && event.current.visible === false;
    }
    if (event.type === EVENT.FOLLOW_ME_GAINED) {
      return event.previous.followsMe === false && event.current.followsMe === true;
    }
    if (event.type === EVENT.FOLLOW_ME_LOST) {
      return event.previous.followsMe === true && event.current.followsMe === false;
    }
    return (
      typeof event.previous.screenName === "string" &&
      typeof event.current.screenName === "string"
    );
  }

  // Marking and clearing both target IDs. A repeated ID would affect more
  // than the event the user chose, even if both records are valid in isolation.
  function storedEventsError(events, validEvent, invalidReason) {
    if (!Array.isArray(events)) return invalidReason;
    const ids = new Set();
    for (const event of events) {
      if (!validEvent(event)) return invalidReason;
      if (ids.has(event.id)) return "DUPLICATE_EVENT_ID";
      ids.add(event.id);
    }
    return null;
  }

  function radarStateError(state, ownerUid) {
    if (
      !isPlainObject(state) ||
      state.schemaVersion !== SCHEMA_VERSION ||
      state.ownerUid !== ownerUid ||
      (state.latestSnapshot !== null && !isValidStoredSnapshot(state.latestSnapshot))
    ) {
      return "INVALID_STATE";
    }
    return storedEventsError(state.events, isValidStoredEvent, "INVALID_STATE");
  }

  function invalidatePanelState(domain) {
    if (!panelCache) return;
    panelCache[domain] = null;
    if (domain !== "notes") {
      panelCache.facts = null;
      panelCache.rows = null;
    }
  }

  // Keep at most one validated string per domain during a panel visit.
  // Every caller still reads GM storage, including inside write locks. The
  // parsed states are read-only, and all edits construct replacement states.
  function readPanelState(domain, ownerUid, raw, parse) {
    const saved = panelCache?.[domain];
    if (saved && saved.state.ownerUid === ownerUid && saved.raw === raw) return saved;
    invalidatePanelState(domain);
    const loaded = parse(raw, ownerUid);
    if (panelCache && loaded.ok) panelCache[domain] = loaded;
    return loaded;
  }

  function radarStateFromRaw(raw, ownerUid) {
    if (raw === null) return { ok: true, state: emptyState(ownerUid), raw: null };
    if (typeof raw !== "string") {
      return { ok: false, failureKind: "STORAGE_ERROR", reason: "STATE_NOT_STRING" };
    }
    const state = JSON.parse(raw);
    const error = radarStateError(state, ownerUid);
    if (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: error === "INVALID_STATE" ? "STATE_SCHEMA_INVALID" : error,
      };
    }
    return { ok: true, state, raw };
  }

  function loadState(ownerUid) {
    try {
      const raw = GM_getValue(storageKey(ownerUid), null);
      return readPanelState("radar", ownerUid, raw ?? null, radarStateFromRaw);
    } catch (error) {
      invalidatePanelState("radar");
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // Cross-tab serialization for the Friend Radar durable state, mirroring the
  // follower one. GM storage has no atomic compare-and-swap, so the check inside
  // persistState below is an integrity check only: this lock is what actually
  // serializes tabs. It is owner-scoped and held only for local storage work —
  // never across a scan, a delay, or a UI wait.
  const FRIEND_RADAR_STATE_LOCK_PREFIX = "weibo-toolkit-friend-radar-state-";

  function stateLockUnavailable(reason, error) {
    const result = {
      ok: false,
      failureKind: "STATE_LOCK_UNAVAILABLE",
      reason,
    };
    if (error) result.errorName = error.name ? String(error.name) : "Error";
    return result;
  }

  async function withExclusiveStateLock(lockName, transaction) {
    const lockManager = pageLockManager();
    if (lockManager === null) {
      return stateLockUnavailable("LOCK_UNAVAILABLE");
    }
    try {
      return await lockManager.request.call(
        lockManager,
        lockName,
        { mode: "exclusive" },
        async (lock) => {
          if (lock === null) {
            return stateLockUnavailable("LOCK_NOT_ACQUIRED");
          }
          return await transaction();
        }
      );
    } catch (error) {
      return stateLockUnavailable("LOCK_REQUEST_FAILED", error);
    }
  }

  // Keep the existing automatic-update lock name so open tabs share it.
  // Unlike short storage transactions, a scan can span many requests. Do
  // not queue another scan or a restore behind a busy account.
  function relationshipTaskLockName(ownerUid) {
    return "weibo-toolkit-friend-radar-auto-" + ownerUid;
  }

  async function withRelationshipTaskLock(ownerUid, operation) {
    if (!ownerUid) return { ok: false, failureKind: "UID_UNAVAILABLE" };
    const locks = pageLockManager();
    if (!locks) return stateLockUnavailable("LOCK_UNAVAILABLE");
    try {
      return await locks.request(relationshipTaskLockName(ownerUid),
        { mode: "exclusive", ifAvailable: true }, (lock) => {
          if (!lock) return { ok: false, failureKind: "UPDATE_ALREADY_RUNNING" };
          if (!isCurrentOwner(ownerUid)) {
            return { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN", reason: "OWNER_UID_MISMATCH" };
          }
          return operation();
        }
      );
    } catch (error) {
      return stateLockUnavailable("LOCK_REQUEST_FAILED", error);
    }
  }

  async function withFriendRadarStateLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      FRIEND_RADAR_STATE_LOCK_PREFIX + ownerUid,
      transaction
    );
  }

  // Callers hold the corresponding state lock. A manager can silently
  // discard writes, so compare the readback with both the old and new value.
  function persistRelationshipState(key, state, expectedRaw) {
    try {
      const serialized = JSON.stringify(state);
      if (GM_getValue(key, null) !== expectedRaw) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      GM_setValue(key, serialized);
      const verified = GM_getValue(key, null);
      if (verified === serialized) return { ok: true };
      return verified === expectedRaw
        ? { ok: false, failureKind: "PERSISTENCE_ERROR", unchanged: true }
        : { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  function persistState(ownerUid, state, expectedRaw) {
    return persistRelationshipState(storageKey(ownerUid), state, expectedRaw);
  }

  function snapshotMap(snapshot) {
    return new Map(snapshot.records.map((record) => [record.uid, record]));
  }

  function makeEvent(type, detectedAt, subjectUid, displayName, previous, current, index) {
    return {
      id: `${detectedAt}:${index + 1}:${type}:${subjectUid}`,
      type,
      detectedAt,
      subjectUid,
      displayName,
      read: false,
      previous,
      current,
    };
  }

  function diffSnapshots(previousSnapshot, currentSnapshot) {
    const previous = snapshotMap(previousSnapshot);
    const current = snapshotMap(currentSnapshot);
    const events = [];
    const detectedAt = currentSnapshot.capturedAt;

    const addedUids = [...current.keys()]
      .filter((uid) => !previous.has(uid))
      .sort();
    for (const uid of addedUids) {
      const record = current.get(uid);
      events.push(
        makeEvent(
          EVENT.VISIBLE_FOLLOWING_ADDED,
          detectedAt,
          uid,
          record.screenName,
          { visible: false },
          { visible: true },
          events.length
        )
      );
    }

    const disappearedUids = [...previous.keys()]
      .filter((uid) => !current.has(uid))
      .sort();
    for (const uid of disappearedUids) {
      const record = previous.get(uid);
      events.push(
        makeEvent(
          EVENT.VISIBLE_FOLLOWING_DISAPPEARED,
          detectedAt,
          uid,
          record.screenName,
          { visible: true },
          { visible: false },
          events.length
        )
      );
    }

    const sharedUids = [...current.keys()]
      .filter((uid) => previous.has(uid))
      .sort();
    for (const uid of sharedUids) {
      const before = previous.get(uid);
      const after = current.get(uid);

      if (before.screenName !== after.screenName) {
        events.push(
          makeEvent(
            EVENT.SCREEN_NAME_CHANGED,
            detectedAt,
            uid,
            after.screenName,
            { screenName: before.screenName },
            { screenName: after.screenName },
            events.length
          )
        );
      }
      if (before.followsMe === false && after.followsMe === true) {
        events.push(
          makeEvent(
            EVENT.FOLLOW_ME_GAINED,
            detectedAt,
            uid,
            after.screenName,
            { followsMe: false },
            { followsMe: true },
            events.length
          )
        );
      } else if (before.followsMe === true && after.followsMe === false) {
        events.push(
          makeEvent(
            EVENT.FOLLOW_ME_LOST,
            detectedAt,
            uid,
            after.screenName,
            { followsMe: true },
            { followsMe: false },
            events.length
          )
        );
      }
    }

    return events;
  }

  function prepareSuccessfulUpdate(ownerUid, previousState, snapshot) {
    if (previousState.ownerUid !== ownerUid) {
      return { ok: false, failureKind: "STORAGE_ERROR", reason: "OWNER_UID_MISMATCH" };
    }
    const baselineCreated = previousState.latestSnapshot === null;
    const newEvents = baselineCreated
      ? []
      : diffSnapshots(previousState.latestSnapshot, snapshot);
    return {
      ok: true,
      baselineCreated,
      newEvents,
      state: {
        schemaVersion: SCHEMA_VERSION,
        ownerUid,
        latestSnapshot: snapshot,
        events: [...previousState.events, ...newEvents],
      },
    };
  }

  function markEventsReadByIds(state, eventIds) {
    if (!(eventIds instanceof Set) || eventIds.size === 0) return state;
    return {
      ...state,
      events: state.events.map((event) =>
        eventIds.has(event.id) && !event.read ? { ...event, read: true } : event
      ),
    };
  }

  // Unread is derived from events[].read on demand. No unread counter is persisted,
  // and nothing here may change read state.
  function countUnreadEvents(events) {
    return events.filter((event) => !event.read).length;
  }

  function formatUnreadBadge(unreadEventCount) {
    if (!Number.isSafeInteger(unreadEventCount) || unreadEventCount <= 0) {
      return null;
    }
    return unreadEventCount > 99 ? "99+" : String(unreadEventCount);
  }

  // Read-only derivation over the already validated snapshot and stored events.
  // Current counts describe the latest snapshot; historical counts are event
  // occurrences, so one UID can contribute several times to the same type.
  function deriveRelationshipOverview(state) {
    const historicalEventCounts = {};
    for (const type of Object.values(EVENT)) historicalEventCounts[type] = 0;
    for (const event of state.events) {
      if (hasOwn(historicalEventCounts, event.type)) {
        historicalEventCounts[event.type] += 1;
      }
    }

    const snapshot = state.latestSnapshot;
    let current = null;
    if (snapshot !== null) {
      // Every snapshot record is an account the user follows, so "one-way" is
      // exactly the visible records not observed as following back.
      const mutual = snapshot.records.filter((record) => record.followsMe).length;
      current = {
        capturedAt: snapshot.capturedAt,
        visibleFollowing: snapshot.visibleCount,
        mutual,
        oneWay: snapshot.visibleCount - mutual,
      };
    }

    return {
      hasBaseline: snapshot !== null,
      current,
      totalEvents: state.events.length,
      unreadEvents: countUnreadEvents(state.events),
      historicalEventCounts,
    };
  }

  function checkScanFreshness(state, snapshot) {
    if (state.latestSnapshot === null) return { ok: true };
    const storedTime = Date.parse(state.latestSnapshot.capturedAt);
    const scanTime = Date.parse(snapshot.capturedAt);
    if (!Number.isFinite(storedTime) || !Number.isFinite(scanTime)) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "INVALID_SNAPSHOT_TIMESTAMP",
      };
    }
    if (storedTime > scanTime) {
      return { ok: false, failureKind: "STALE_SCAN" };
    }
    return { ok: true };
  }

  async function performUpdate(
    onProgress,
    beforeFirstRequest,
    isCancelled,
    options = {}
  ) {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) return uidResult;

    // The snapshot this scan will be diffed against is read before the first
    // request. Only the snapshot is compared at commit time, not the whole
    // stored value: marking events read during a scan is legitimate and is
    // merged below, while a snapshot another tab saved or restored meanwhile
    // makes this scan's pages older than the stored ones in an unknowable way.
    const baseline = loadState(uidResult.uid);
    if (!baseline.ok) return baseline;
    const scanStartSnapshot = JSON.stringify(baseline.state.latestSnapshot);

    const scan = await scanWithVerifiedSession(
      uidResult.uid, "RADAR_SCAN_CANCELLED",
      () => scanFollowing(uidResult.uid, onProgress, isCancelled, options),
      { isCancelled, cancelSignal: options.cancelSignal, beforeFirstRequest }
    );
    if (!scan.ok) return scan;

    // The scan is finished before the lock is taken. Everything below is a short
    // local transaction over state read inside the lock. A snapshot that is no
    // longer the scan-start one discards the scan whole: no diff, no events, no
    // write. Completion time alone cannot order two overlapping scans.
    const committed = await withFriendRadarStateLock(
      uidResult.uid,
      async () => {
        if (typeof isCancelled === "function" && isCancelled()) {
          return {
            ok: false,
            failureKind: "RADAR_SCAN_CANCELLED",
            requestsMade: scan.requestsMade,
          };
        }
        if (!isCurrentOwner(uidResult.uid)) {
          return { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN" };
        }
        const loaded = loadState(uidResult.uid);
        if (!loaded.ok) return loaded;
        if (JSON.stringify(loaded.state.latestSnapshot) !== scanStartSnapshot) {
          return {
            ok: false,
            failureKind: "CONCURRENT_MODIFICATION",
            reason: "SNAPSHOT_CHANGED_DURING_SCAN",
          };
        }

        const freshness = checkScanFreshness(loaded.state, scan.snapshot);
        if (!freshness.ok) return freshness;

        const prepared = prepareSuccessfulUpdate(
          uidResult.uid,
          loaded.state,
          scan.snapshot
        );
        if (!prepared.ok) return prepared;

        const persisted = persistState(uidResult.uid, prepared.state, loaded.raw);
        if (!persisted.ok) return persisted;
        return { ok: true, prepared };
      }
    );
    if (!committed.ok) return committed;
    const prepared = committed.prepared;
    notifyScanCommit(uidResult.uid);

    return {
      ok: true,
      ownerUid: uidResult.uid,
      snapshot: scan.snapshot,
      requestsMade: scan.requestsMade,
      reportedTotalChanged: scan.reportedTotalChanged === true,
      baselineCreated: prepared.baselineCreated,
      newEvents: prepared.newEvents,
      totalStoredEvents: prepared.state.events.length,
    };
  }

  function normalizeFollowerOptionalBoolean(value) {
    return typeof value === "boolean" ? value : null;
  }

  function normalizeFollowerOptionalCount(value) {
    return normalizeNonNegativeInteger(value);
  }

  function normalizeFollowerOptionalVerifiedType(value) {
    if (typeof value === "number" && Number.isSafeInteger(value)) return value;
    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
  }

  function normalizeFollowerOptionalDate(value) {
    if (typeof value !== "string") return null;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
  }

  function normalizeFollowerOptionalString(value) {
    return typeof value === "string" ? value : null;
  }

  function normalizeFollowerRecord(user) {
    if (!isPlainObject(user)) {
      return { ok: false, reason: "USER_RECORD_NOT_OBJECT" };
    }
    if (!hasOwn(user, "id") || !hasOwn(user, "idstr")) {
      return { ok: false, reason: "MEMBERSHIP_IDENTIFIER_MISSING" };
    }
    const id = normalizeStableUid(user.id);
    const idstr = normalizeStableUid(user.idstr);
    if (id === null || idstr === null || id !== idstr) {
      return { ok: false, reason: "UNUSABLE_OR_CONFLICTING_STABLE_UID" };
    }
    const sourceText =
      isPlainObject(user.origin_source_info) &&
      typeof user.origin_source_info.text === "string"
        ? user.origin_source_info.text
        : null;
    return {
      ok: true,
      record: {
        uid: idstr,
        screenName: normalizeFollowerOptionalString(user.screen_name),
        ownerFollowing: normalizeFollowerOptionalBoolean(user.following),
        followMe: normalizeFollowerOptionalBoolean(user.follow_me),
        followersCount: normalizeFollowerOptionalCount(user.followers_count),
        friendsCount: normalizeFollowerOptionalCount(user.friends_count),
        statusesCount: normalizeFollowerOptionalCount(user.statuses_count),
        createdAt: normalizeFollowerOptionalDate(user.created_at),
        verified: normalizeFollowerOptionalBoolean(user.verified),
        verifiedType: normalizeFollowerOptionalVerifiedType(user.verified_type),
        sourceText,
        optionalMetadataConflict: false,
      },
    };
  }

  const FOLLOWER_OPTIONAL_RECORD_FIELDS = Object.freeze([
    "screenName",
    "ownerFollowing",
    "followMe",
    "followersCount",
    "friendsCount",
    "statusesCount",
    "createdAt",
    "verified",
    "verifiedType",
    "sourceText",
  ]);

  function mergeFollowerRecords(existing, incoming) {
    let conflictObserved = existing.record.optionalMetadataConflict;
    for (const field of FOLLOWER_OPTIONAL_RECORD_FIELDS) {
      if (existing.conflicts.has(field)) continue;
      const before = existing.record[field];
      const after = incoming[field];
      if (before === null) {
        existing.record[field] = after;
      } else if (after !== null && before !== after) {
        existing.record[field] = null;
        existing.conflicts.add(field);
        conflictObserved = true;
      }
    }
    existing.record.optionalMetadataConflict = conflictObserved;
    return conflictObserved;
  }

  function buildFollowerRequestUrl(ownerUid, page) {
    const url = new URL(ENDPOINT, location.origin);
    url.searchParams.set("uid", ownerUid);
    url.searchParams.set("relate", "fans");
    url.searchParams.set("type", "fans");
    url.searchParams.set("fansSortType", "followTime");
    url.searchParams.set("count", String(FOLLOWER_PAGE_SIZE));
    url.searchParams.set("page", String(page));
    return url;
  }

  async function requestFollowerPage(ownerUid, page, cancelSignal) {
    const url = buildFollowerRequestUrl(ownerUid, page);
    const fetched = await fetchScanPage(url.href, cancelSignal);
    if (!fetched.ok) return fetched;
    const { response, body } = fetched;
    const contentType = response.headers.get("content-type") || "unavailable";
    let data = null;
    let validJson = false;
    try {
      data = JSON.parse(body);
      validJson = true;
    } catch (_) {
      // Classified below.
    }
    if (looksLikeLoginUrl(response.url) || response.status === 401) {
      return { ok: false, failureKind: "LOGIN_REQUIRED", httpStatus: response.status };
    }
    if (!response.ok || response.status !== 200) {
      return { ok: false, failureKind: "HTTP_ERROR", httpStatus: response.status };
    }
    if (looksLikeHtml(contentType, body)) {
      return {
        ok: false,
        failureKind: "CHALLENGE_OR_UNEXPECTED_RESPONSE",
        httpStatus: response.status,
      };
    }
    if (!validJson) {
      return {
        ok: false,
        failureKind: "NON_JSON_RESPONSE",
        httpStatus: response.status,
      };
    }
    if (!/(?:application|text)\/[^;]*json/i.test(contentType)) {
      return {
        ok: false,
        failureKind: "UNEXPECTED_CONTENT_TYPE",
        httpStatus: response.status,
      };
    }
    return { ok: true, data };
  }

  function createFollowerTriStateTracker() {
    return { anyTrue: false, observedFalse: 0, unknown: false };
  }

  function observeFollowerTriState(tracker, data, field) {
    if (!hasOwn(data, field) || typeof data[field] !== "boolean") {
      tracker.unknown = true;
      return;
    }
    if (data[field] === true) tracker.anyTrue = true;
    else tracker.observedFalse += 1;
  }

  function finishFollowerTriState(tracker) {
    if (tracker.anyTrue) return FOLLOWER_FILTER_STATE.TRUE;
    if (!tracker.unknown && tracker.observedFalse > 0) {
      return FOLLOWER_FILTER_STATE.FALSE;
    }
    return FOLLOWER_FILTER_STATE.UNKNOWN;
  }

  function createFollowerTotalTracker() {
    return { observed: false, invalid: false, conflict: false, value: null };
  }

  function observeFollowerTotal(tracker, data, field) {
    if (!hasOwn(data, field)) return;
    const value = normalizeNonNegativeInteger(data[field]);
    if (value === null) {
      tracker.invalid = true;
      return;
    }
    if (!tracker.observed) {
      tracker.observed = true;
      tracker.value = value;
    } else if (tracker.value !== value) {
      tracker.conflict = true;
    }
  }

  function finishFollowerTotal(tracker) {
    return tracker.observed && !tracker.invalid && !tracker.conflict
      ? tracker.value
      : null;
  }

  function validateFollowerPageData(data, page) {
    if (!isPlainObject(data)) {
      return { ok: false, reason: "TOP_LEVEL_NOT_OBJECT" };
    }
    if (!hasOwn(data, "ok") || ![1, "1", true].includes(data.ok)) {
      return { ok: false, reason: "API_OK_INDICATOR_NOT_SUCCESS" };
    }
    if (!Array.isArray(data.users)) {
      return { ok: false, reason: "USERS_ARRAY_MISSING_OR_INVALID" };
    }
    const previousCursor = hasOwn(data, "previous_cursor")
      ? normalizeNonNegativeInteger(data.previous_cursor)
      : null;
    const nextCursor = hasOwn(data, "next_cursor")
      ? normalizeNonNegativeInteger(data.next_cursor)
      : null;
    if (previousCursor === null || nextCursor === null) {
      return { ok: false, reason: "INVALID_CURSOR_VALUE" };
    }
    if (page === 1 && previousCursor !== 0) {
      return { ok: false, reason: "FIRST_PAGE_PREVIOUS_CURSOR_NOT_ZERO" };
    }
    const nextPage = hasOwn(data, "next_page")
      ? normalizeNonNegativeInteger(data.next_page)
      : null;
    if (hasOwn(data, "next_page") && nextPage === null) {
      return { ok: false, reason: "INVALID_NEXT_PAGE_VALUE" };
    }
    return { ok: true, previousCursor, nextCursor, nextPage };
  }

  function reportFollowerScanProgress(onProgress, progress) {
    if (typeof onProgress !== "function") return;
    try {
      onProgress(progress);
    } catch (_) {
      // Presentation cannot affect scan integrity.
    }
  }

  async function scanFollowers(ownerUid, onProgress, isCancelled, options = {}) {
    const recordsByUid = new Map();
    const seenPaginationStates = new Set();
    const hasFilteredFans = createFollowerTriStateTracker();
    const sinkStrategy = createFollowerTriStateTracker();
    const totalNumber = createFollowerTotalTracker();
    const displayTotalNumber = createFollowerTotalTracker();
    const followersCount = createFollowerTotalTracker();
    let requestsMade = 0;
    let dataPagesRead = 0;
    let terminalVerificationRequests = 0;
    let rawRecordCount = 0;
    let crossPageDuplicateCount = 0;
    let optionalMetadataConflictObserved = false;
    let previousPageWasNonempty = false;
    const finalRequestPage =
      FOLLOWER_MAX_DATA_PAGES + FOLLOWER_MAX_TERMINAL_VERIFICATION_REQUESTS;

    for (let page = 1; page <= finalRequestPage; page += 1) {
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "FOLLOWER_SCAN_CANCELLED", requestsMade };
      }
      if (requestsMade > 0) {
        await cancellableDelay(FOLLOWER_REQUEST_DELAY_MS, options.cancelSignal);
      }
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "FOLLOWER_SCAN_CANCELLED", requestsMade };
      }
      const ownerBeforeRequest = determineCurrentUid();
      if (!ownerBeforeRequest.ok || ownerBeforeRequest.uid !== ownerUid) {
        return {
          ok: false,
          failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
          requestsMade,
          failedPage: page,
        };
      }

      requestsMade += 1;
      const request = await requestFollowerPage(
        ownerUid,
        page,
        options.cancelSignal
      );
      // Checked before the request outcome: a cancellation aborts the request,
      // and that must be reported as the cancellation it is.
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "FOLLOWER_SCAN_CANCELLED", requestsMade };
      }
      if (!request.ok) return { ...request, requestsMade, failedPage: page };
      const validation = validateFollowerPageData(request.data, page);
      if (!validation.ok) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: validation.reason,
          requestsMade,
          failedPage: page,
        };
      }
      const paginationState =
        String(validation.previousCursor) +
        ":" +
        String(validation.nextCursor) +
        ":" +
        String(request.data.users.length);
      if (seenPaginationStates.has(paginationState)) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "REPEATED_PAGINATION_STATE",
          requestsMade,
          failedPage: page,
        };
      }
      seenPaginationStates.add(paginationState);

      observeFollowerTriState(
        hasFilteredFans,
        request.data,
        "has_filtered_fans"
      );
      observeFollowerTriState(
        sinkStrategy,
        request.data,
        "use_sink_stragety"
      );
      observeFollowerTotal(totalNumber, request.data, "total_number");
      observeFollowerTotal(
        displayTotalNumber,
        request.data,
        "display_total_number"
      );
      observeFollowerTotal(followersCount, request.data, "followers_count");

      if (request.data.users.length === 0) {
        terminalVerificationRequests += 1;
        // A first-page empty list needs positive evidence. Missing counts,
        // filtering and contradictory pagination are not a zero-fan baseline.
        const confirmedEmpty = page === 1 && finishFollowerTotal(totalNumber) === 0 &&
          [displayTotalNumber, followersCount].every((total) =>
            !total.invalid && (!total.observed || total.value === 0)
          ) &&
          ["has_filtered_fans", "use_sink_stragety"].every((key) =>
            !hasOwn(request.data, key) || request.data[key] === false
          ) &&
          (validation.nextPage === null || validation.nextPage === 0);
        if ((!previousPageWasNonempty && !confirmedEmpty) || validation.nextCursor !== 0) {
          return {
            ok: false,
            failureKind: "PAGINATION_FAILURE",
            reason: "UNEXPECTED_TERMINAL_PAGE",
            requestsMade,
            failedPage: page,
          };
        }
        const hasFilteredFansState = finishFollowerTriState(hasFilteredFans);
        const sinkStrategyState = finishFollowerTriState(sinkStrategy);
        const records = [...recordsByUid.values()]
          .map((entry) => entry.record)
          .sort((left, right) => left.uid.localeCompare(right.uid));
        return {
          ok: true,
          requestsMade,
          snapshot: {
            schemaVersion: FOLLOWER_SNAPSHOT_SCHEMA_VERSION,
            ownerUid,
            capturedAt: new Date().toISOString(),
            completion: FOLLOWER_COMPLETION,
            pageSizeRequested: FOLLOWER_PAGE_SIZE,
            dataPagesRead,
            terminalVerificationRequests,
            requestsMade,
            rawRecordCount,
            uniqueRecordCount: records.length,
            crossPageDuplicateCount,
            hasFilteredFansState,
            sinkStrategyState,
            filteredVisibilityObserved:
              hasFilteredFansState === FOLLOWER_FILTER_STATE.TRUE ||
              sinkStrategyState === FOLLOWER_FILTER_STATE.TRUE,
            optionalMetadataConflictObserved,
            totalNumber: finishFollowerTotal(totalNumber),
            displayTotalNumber: finishFollowerTotal(displayTotalNumber),
            followersCount: finishFollowerTotal(followersCount),
            terminalEvidence: {
              page,
              recordCount: 0,
              previousCursor: validation.previousCursor,
              nextCursor: validation.nextCursor,
              nextPage: validation.nextPage,
            },
            records,
          },
        };
      }

      if (page > FOLLOWER_MAX_DATA_PAGES) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "FOLLOWER_SAFETY_CEILING_REACHED",
          requestsMade,
          failedPage: page,
          visibleRecordsCollected: recordsByUid.size,
        };
      }

      dataPagesRead += 1;
      previousPageWasNonempty = true;
      const pageUids = new Set();
      rawRecordCount += request.data.users.length;
      for (let index = 0; index < request.data.users.length; index += 1) {
        const normalized = normalizeFollowerRecord(request.data.users[index]);
        if (!normalized.ok) {
          return {
            ok: false,
            failureKind: "UNEXPECTED_SCHEMA",
            reason: normalized.reason,
            requestsMade,
            failedPage: page,
            failedRecordIndex: index,
          };
        }
        if (pageUids.has(normalized.record.uid)) {
          return {
            ok: false,
            failureKind: "PAGINATION_FAILURE",
            reason: "UNEXPECTED_WITHIN_PAGE_DUPLICATE",
            requestsMade,
            failedPage: page,
          };
        }
        pageUids.add(normalized.record.uid);
        const existing = recordsByUid.get(normalized.record.uid);
        if (existing) {
          crossPageDuplicateCount += 1;
          if (mergeFollowerRecords(existing, normalized.record)) {
            optionalMetadataConflictObserved = true;
          }
        } else {
          recordsByUid.set(normalized.record.uid, {
            record: normalized.record,
            conflicts: new Set(),
          });
        }
      }
      reportFollowerScanProgress(onProgress, {
        page,
        requestsMade,
        rawRecordCount,
        uniqueRecordCount: recordsByUid.size,
        crossPageDuplicateCount,
      });
    }

    return {
      ok: false,
      failureKind: "PAGINATION_FAILURE",
      reason: "FOLLOWER_SAFETY_CEILING_REACHED",
      requestsMade,
      visibleRecordsCollected: recordsByUid.size,
    };
  }

  function followerStorageKey(ownerUid) {
    return FOLLOWER_SNAPSHOT_STORAGE_PREFIX + ownerUid;
  }

  function emptyFollowerState(ownerUid) {
    return {
      schemaVersion: FOLLOWER_SNAPSHOT_SCHEMA_VERSION,
      ownerUid,
      latestSnapshot: null,
      events: [],
    };
  }

  function isValidFollowerOptionalValue(value, type) {
    return value === null || typeof value === type;
  }

  function isValidFollowerStoredRecord(record) {
    return Boolean(
      isPlainObject(record) &&
        typeof record.uid === "string" &&
        normalizeStableUid(record.uid) === record.uid &&
        isValidFollowerOptionalValue(record.screenName, "string") &&
        isValidFollowerOptionalValue(record.ownerFollowing, "boolean") &&
        isValidFollowerOptionalValue(record.followMe, "boolean") &&
        (record.followersCount === null ||
          (Number.isSafeInteger(record.followersCount) &&
            record.followersCount >= 0)) &&
        (record.friendsCount === null ||
          (Number.isSafeInteger(record.friendsCount) &&
            record.friendsCount >= 0)) &&
        (record.statusesCount === null ||
          (Number.isSafeInteger(record.statusesCount) &&
            record.statusesCount >= 0)) &&
        (record.createdAt === null ||
          (typeof record.createdAt === "string" &&
            Number.isFinite(Date.parse(record.createdAt)))) &&
        isValidFollowerOptionalValue(record.verified, "boolean") &&
        (record.verifiedType === null ||
          Number.isSafeInteger(record.verifiedType)) &&
        isValidFollowerOptionalValue(record.sourceText, "string") &&
        typeof record.optionalMetadataConflict === "boolean"
    );
  }

  function isValidFollowerFilterState(value) {
    return Object.values(FOLLOWER_FILTER_STATE).includes(value);
  }

  function isValidFollowerStoredSnapshot(snapshot) {
    if (
      !isPlainObject(snapshot) ||
      snapshot.schemaVersion !== FOLLOWER_SNAPSHOT_SCHEMA_VERSION ||
      typeof snapshot.ownerUid !== "string" ||
      normalizeStableUid(snapshot.ownerUid) !== snapshot.ownerUid ||
      typeof snapshot.capturedAt !== "string" ||
      !Number.isFinite(Date.parse(snapshot.capturedAt)) ||
      snapshot.completion !== FOLLOWER_COMPLETION ||
      snapshot.pageSizeRequested !== FOLLOWER_PAGE_SIZE ||
      !Number.isSafeInteger(snapshot.dataPagesRead) ||
      snapshot.dataPagesRead < 0 ||
      snapshot.dataPagesRead > FOLLOWER_MAX_DATA_PAGES ||
      snapshot.terminalVerificationRequests !== 1 ||
      !Number.isSafeInteger(snapshot.requestsMade) ||
      snapshot.requestsMade !==
        snapshot.dataPagesRead + snapshot.terminalVerificationRequests ||
      !Number.isSafeInteger(snapshot.rawRecordCount) ||
      snapshot.rawRecordCount < snapshot.dataPagesRead ||
      !Number.isSafeInteger(snapshot.uniqueRecordCount) ||
      snapshot.uniqueRecordCount < 0 ||
      (snapshot.uniqueRecordCount === 0) !== (snapshot.dataPagesRead === 0) ||
      !Number.isSafeInteger(snapshot.crossPageDuplicateCount) ||
      snapshot.crossPageDuplicateCount < 0 ||
      snapshot.rawRecordCount - snapshot.uniqueRecordCount !==
        snapshot.crossPageDuplicateCount ||
      !isValidFollowerFilterState(snapshot.hasFilteredFansState) ||
      !isValidFollowerFilterState(snapshot.sinkStrategyState) ||
      typeof snapshot.filteredVisibilityObserved !== "boolean" ||
      snapshot.filteredVisibilityObserved !==
        (snapshot.hasFilteredFansState === FOLLOWER_FILTER_STATE.TRUE ||
          snapshot.sinkStrategyState === FOLLOWER_FILTER_STATE.TRUE) ||
      typeof snapshot.optionalMetadataConflictObserved !== "boolean" ||
      !isPlainObject(snapshot.terminalEvidence) ||
      !Number.isSafeInteger(snapshot.terminalEvidence.page) ||
      snapshot.terminalEvidence.page !== snapshot.dataPagesRead + 1 ||
      snapshot.terminalEvidence.recordCount !== 0 ||
      !Number.isSafeInteger(snapshot.terminalEvidence.previousCursor) ||
      snapshot.terminalEvidence.previousCursor < 0 ||
      snapshot.terminalEvidence.nextCursor !== 0 ||
      !(
        snapshot.terminalEvidence.nextPage === null ||
        (Number.isSafeInteger(snapshot.terminalEvidence.nextPage) &&
          snapshot.terminalEvidence.nextPage >= 0)
      ) ||
      !Array.isArray(snapshot.records) ||
      snapshot.records.length !== snapshot.uniqueRecordCount
    ) {
      return false;
    }
    for (const field of ["totalNumber", "displayTotalNumber", "followersCount"]) {
      if (
        snapshot[field] !== null &&
        (!Number.isSafeInteger(snapshot[field]) || snapshot[field] < 0)
      ) {
        return false;
      }
    }
    if (snapshot.dataPagesRead === 0) {
      return snapshot.rawRecordCount === 0 && snapshot.totalNumber === 0 &&
        [snapshot.displayTotalNumber, snapshot.followersCount].every((n) => n === null || n === 0) &&
        snapshot.terminalEvidence.previousCursor === 0 &&
        (snapshot.terminalEvidence.nextPage === 0 || snapshot.terminalEvidence.nextPage === null) &&
        !snapshot.filteredVisibilityObserved && !snapshot.optionalMetadataConflictObserved;
    }
    const seen = new Set();
    for (const record of snapshot.records) {
      if (!isValidFollowerStoredRecord(record) || seen.has(record.uid)) {
        return false;
      }
      seen.add(record.uid);
    }
    return true;
  }

  function isValidFollowerStoredEvent(event) {
    return Boolean(
      isPlainObject(event) &&
        typeof event.id === "string" &&
        event.id.length > 0 &&
        Object.values(FOLLOWER_EVENT).includes(event.type) &&
        typeof event.uid === "string" &&
        normalizeStableUid(event.uid) === event.uid &&
        typeof event.observedAt === "string" &&
        Number.isFinite(Date.parse(event.observedAt)) &&
        isValidFollowerOptionalValue(event.displayName, "string")
    );
  }

  function followerStateError(state, ownerUid) {
    if (
      !isPlainObject(state) ||
      state.schemaVersion !== FOLLOWER_SNAPSHOT_SCHEMA_VERSION ||
      state.ownerUid !== ownerUid ||
      (state.latestSnapshot !== null &&
        (!isValidFollowerStoredSnapshot(state.latestSnapshot) ||
          state.latestSnapshot.ownerUid !== ownerUid))
    ) {
      return "INVALID_FOLLOWER_STATE";
    }
    return storedEventsError(state.events, isValidFollowerStoredEvent, "INVALID_FOLLOWER_STATE");
  }

  function followerStateFromRaw(raw, ownerUid) {
    if (raw === null) return { ok: true, state: emptyFollowerState(ownerUid), raw: null };
    if (typeof raw !== "string") {
      return { ok: false, failureKind: "STORAGE_ERROR", reason: "FOLLOWER_STATE_NOT_STRING" };
    }
    const state = JSON.parse(raw);
    const error = followerStateError(state, ownerUid);
    if (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: error === "INVALID_FOLLOWER_STATE" ? "FOLLOWER_STATE_SCHEMA_INVALID" : error,
      };
    }
    return { ok: true, state, raw };
  }

  function loadFollowerState(ownerUid) {
    try {
      const raw = GM_getValue(followerStorageKey(ownerUid), null);
      return readPanelState("followers", ownerUid, raw ?? null, followerStateFromRaw);
    } catch (error) {
      invalidatePanelState("followers");
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function persistFollowerState(ownerUid, state, expectedRaw) {
    return persistRelationshipState(followerStorageKey(ownerUid), state, expectedRaw);
  }

  // Cross-tab serialization for the follower state's local read-modify-write
  // transactions. GM_getValue/GM_setValue offer no atomic compare-and-swap, so
  // the check-then-set inside persistFollowerState is an integrity check, not a
  // cross-tab guarantee: this lock is what actually serializes tabs.
  //
  // The lock is owner-scoped, so two accounts never block each other, and it is
  // held only for local storage work. Network scanning, follower-removal POSTs
  // and batch pacing all stay outside it.
  const FOLLOWER_STATE_LOCK_PREFIX = "weibo-toolkit-follower-state-";

  // The transaction body must stay short and purely local. It is awaited while
  // the lock is held, so it must never fetch, wait, or open UI.
  async function withFollowerStateLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      FOLLOWER_STATE_LOCK_PREFIX + ownerUid,
      transaction
    );
  }

  // In-flight and unanswered requests are not evidence of a successful
  // removal. Keep them out of the snapshot, backups and event reconciliation.
  function followerRemovalGuardKey(ownerUid) {
    return "weiboToolkit.followerRemovalGuard.v1." + ownerUid;
  }

  function readFollowerRemovalGuard(ownerUid, capturedAt) {
    try {
      const raw = GM_getValue(followerRemovalGuardKey(ownerUid), null);
      if (raw === null) return { capturedAt, uids: new Set() };
      if (typeof raw !== "string") return null;
      const guard = JSON.parse(raw);
      if (
        !isPlainObject(guard) ||
        guard.ownerUid !== ownerUid ||
        typeof guard.capturedAt !== "string" ||
        !Number.isFinite(Date.parse(guard.capturedAt)) ||
        !Array.isArray(guard.uids) ||
        !guard.uids.every((uid) => typeof uid === "string" && normalizeStableUid(uid) === uid)
      ) return null;
      // A restored older snapshot cannot resolve a request from a later one.
      // Preserve the later time even if another UID is removed in the meantime.
      return Date.parse(guard.capturedAt) < Date.parse(capturedAt)
        ? { capturedAt, uids: new Set() }
        : { capturedAt: guard.capturedAt, uids: new Set(guard.uids) };
    } catch (_) {
      return null;
    }
  }

  // Reserve before the POST so even a reload cannot make a pending request
  // retryable. Never hold the state lock while waiting for Weibo.
  async function setFollowerRemovalGuard(baseline, uid, reserve) {
    const { ownerUid, latestSnapshot } = baseline.state;
    const { capturedAt } = latestSnapshot;
    return withFollowerStateLock(ownerUid, () => {
      if (reserve) {
        if (!isCurrentOwner(ownerUid)) {
          return { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL" };
        }
        if (latestSnapshot.requiresRemovalRefresh) {
          return { ok: false, failureKind: "REMOVAL_SNAPSHOT_CHANGED" };
        }
        // Most requests in a batch see the exact state validated on opening.
        // Clearing event history changes those bytes without replacing the snapshot.
        if (GM_getValue(followerStorageKey(ownerUid), null) !== baseline.raw) {
          const fresh = loadFollowerState(ownerUid);
          if (
            !fresh.ok ||
            JSON.stringify(fresh.state.latestSnapshot) !== JSON.stringify(latestSnapshot)
          ) {
            return { ok: false, failureKind: "REMOVAL_SNAPSHOT_CHANGED" };
          }
        }
        // A different tab may have finished between preview and lock grant.
        const loaded = loadFollowerRemovalPending(ownerUid);
        if (!loaded.ok) return { ok: false, failureKind: "REMOVAL_GUARD_UNAVAILABLE" };
        const entry = loaded.pending[uid];
        if (confirmedRemovalApplies(entry, Date.parse(capturedAt))) {
          return { ok: false, failureKind: "REMOVAL_ALREADY_CONFIRMED" };
        }
      }
      const guard = readFollowerRemovalGuard(ownerUid, capturedAt);
      if (guard === null) return { ok: false };
      const { uids } = guard;
      if (reserve) {
        if (uids.has(uid)) return { ok: false, failureKind: "REMOVAL_ALREADY_PENDING" };
        uids.add(uid);
        // A backup can be newer than the old snapshot but still predate
        // this POST. Only observations after both can resolve uncertainty.
        guard.capturedAt = new Date(Math.max(Date.parse(guard.capturedAt), Date.now())).toISOString();
      } else if (!uids.delete(uid)) {
        // A newer snapshot may already have superseded this request.
        return { ok: true };
      }
      const key = followerRemovalGuardKey(ownerUid);
      const raw = uids.size ? JSON.stringify({ ownerUid, capturedAt: guard.capturedAt, uids: [...uids] }) : null;
      if (raw === null) GM_deleteValue(key);
      else GM_setValue(key, raw);
      return { ok: GM_getValue(key, null) === raw };
    });
  }

  function followerRemovalPendingKey(ownerUid) {
    return FOLLOWER_REMOVAL_PENDING_STORAGE_PREFIX + ownerUid;
  }

  function confirmedRemovalApplies(entry, snapshotTime) {
    // A backup from a faster clock can predate the reviewed snapshot yet
    // appear newer than the confirmation. Require a time later than both.
    return entry && (entry.confirmedAt >= snapshotTime || entry.snapshotTime >= snapshotTime);
  }

  function isValidFollowerRemovalPendingEntry(entry) {
    return Boolean(
      isPlainObject(entry) &&
        Number.isFinite(entry.confirmedAt) &&
        (!hasOwn(entry, "snapshotTime") || Number.isFinite(entry.snapshotTime))
    );
  }

  function isValidFollowerRemovalPendingState(state, ownerUid) {
    if (
      !isPlainObject(state) ||
      state.schemaVersion !== FOLLOWER_REMOVAL_PENDING_SCHEMA_VERSION ||
      state.ownerUid !== ownerUid ||
      !isPlainObject(state.pending)
    ) {
      return false;
    }
    for (const uid of Object.keys(state.pending)) {
      if (
        normalizeStableUid(uid) !== uid ||
        !isValidFollowerRemovalPendingEntry(state.pending[uid])
      ) {
        return false;
      }
    }
    return true;
  }

  // These entries also prevent another tab from repeating a confirmed POST
  // on the same snapshot. Only a fresh scan may retire malformed entries.
  function loadFollowerRemovalPending(ownerUid) {
    let raw;
    try {
      raw = GM_getValue(followerRemovalPendingKey(ownerUid), null);
    } catch (_) {
      return { ok: false, pending: {} };
    }
    if (raw === null) return { ok: true, pending: {} };
    try {
      const state = typeof raw === "string" && JSON.parse(raw);
      if (isValidFollowerRemovalPendingState(state, ownerUid)) {
        return { ok: true, pending: state.pending };
      }
    } catch (_) {
      // The value was readable but not valid JSON.
    }
    return { ok: false, malformed: true, pending: {} };
  }

  function saveFollowerRemovalPending(ownerUid, pending) {
    try {
      const key = followerRemovalPendingKey(ownerUid);
      const raw = Object.keys(pending).length === 0 ? null : JSON.stringify({
        schemaVersion: FOLLOWER_REMOVAL_PENDING_SCHEMA_VERSION,
        ownerUid,
        pending,
      });
      if (raw === null) GM_deleteValue(key);
      else GM_setValue(key, raw);
      return GM_getValue(key, null) === raw
        ? { ok: true }
        : { ok: false, failureKind: "PERSISTENCE_ERROR" };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function prunedFollowerRemovalPending(pending, nowMs) {
    const kept = {};
    for (const uid of Object.keys(pending)) {
      const entry = pending[uid];
      if (nowMs - entry.confirmedAt < FOLLOWER_REMOVAL_PENDING_TTL_MS) {
        kept[uid] = entry;
      }
    }
    return kept;
  }

  // Unlocked helper: the caller must already hold the follower state lock. The
  // read happens here, inside the transaction, so a concurrently recorded UID is
  // merged instead of overwritten.
  function mergeConfirmedFollowerRemoval(ownerUid, canonicalUid, nowMs, snapshotTime) {
    const loaded = loadFollowerRemovalPending(ownerUid);
    if (!loaded.ok) return { ok: false, failureKind: "STORAGE_ERROR" };
    // Prune on the next scan. A different removal days later must not
    // re-enable a previously confirmed UID on the same old snapshot.
    loaded.pending[canonicalUid] = { confirmedAt: nowMs, snapshotTime };
    return saveFollowerRemovalPending(ownerUid, loaded.pending);
  }

  // Called only after a removal response has been fully validated as successful.
  // A local failure leaves the pre-request guard in place. It never changes
  // the outcome returned by Weibo.
  async function recordConfirmedFollowerRemoval(ownerUid, uid, nowMs, snapshotTime) {
    const canonicalUid = normalizeStableUid(uid);
    if (canonicalUid === null || canonicalUid !== uid) return { ok: false };
    return await withFollowerStateLock(ownerUid, async () =>
      mergeConfirmedFollowerRemoval(ownerUid, canonicalUid, nowMs, snapshotTime)
    );
  }

  function followerFilteringFingerprint(snapshot) {
    if (
      snapshot.hasFilteredFansState === FOLLOWER_FILTER_STATE.UNKNOWN ||
      snapshot.sinkStrategyState === FOLLOWER_FILTER_STATE.UNKNOWN
    ) {
      return null;
    }
    return (
      snapshot.hasFilteredFansState + "/" + snapshot.sinkStrategyState
    );
  }

  function makeFollowerEvent(type, record, observedAt, index) {
    return {
      id:
        observedAt +
        ":" +
        String(index + 1) +
        ":" +
        type +
        ":" +
        record.uid,
      type,
      uid: record.uid,
      observedAt,
      displayName: record.screenName,
    };
  }

  function diffFollowerSnapshots(previousSnapshot, currentSnapshot) {
    const previousFingerprint = followerFilteringFingerprint(previousSnapshot);
    const currentFingerprint = followerFilteringFingerprint(currentSnapshot);
    if (
      previousFingerprint === null ||
      currentFingerprint === null ||
      previousFingerprint !== currentFingerprint
    ) {
      return {
        events: [],
        suppressed: true,
        reason: "FILTERING_FINGERPRINT_CHANGED_OR_UNKNOWN",
      };
    }
    const previous = new Map(
      previousSnapshot.records.map((record) => [record.uid, record])
    );
    const current = new Map(
      currentSnapshot.records.map((record) => [record.uid, record])
    );
    const events = [];
    const added = [...current.keys()]
      .filter((uid) => !previous.has(uid))
      .sort();
    for (const uid of added) {
      events.push(
        makeFollowerEvent(
          FOLLOWER_EVENT.VISIBLE_FOLLOWER_ADDED,
          current.get(uid),
          currentSnapshot.capturedAt,
          events.length
        )
      );
    }
    const disappeared = [...previous.keys()]
      .filter((uid) => !current.has(uid))
      .sort();
    for (const uid of disappeared) {
      events.push(
        makeFollowerEvent(
          FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED,
          previous.get(uid),
          currentSnapshot.capturedAt,
          events.length
        )
      );
    }
    return { events, suppressed: false, reason: null };
  }

  // Reconciliation runs only for a fully validated successful Snapshot.
  //
  // A pending UID that is absent from the new Snapshot is consumed, because the
  // Toolkit already has direct evidence for why it left: it sent the removal for
  // that exact UID and Weibo validated it. Its ordinary disappearance event is
  // dropped and no replacement event is invented.
  //
  // A pending UID still present in the new Snapshot is kept: API membership may
  // simply not be reflected yet, and nothing is fabricated either way.
  //
  // When event generation is globally suppressed (filtering fingerprint changed
  // or unknown), an absent pending UID is still consumed. No ordinary event would
  // have been emitted for it anyway, so keeping the marker would only let it
  // suppress an unrelated future disappearance. The existing fingerprint guard
  // itself is untouched.
  function reconcileFollowerRemovalPending(pending, snapshot, disappearedUids, nowMs) {
    const live = prunedFollowerRemovalPending(pending, nowMs);
    const present = new Set(snapshot.records.map((record) => record.uid));
    const suppressedUids = new Set();
    const remaining = {};
    for (const uid of Object.keys(live)) {
      if (present.has(uid)) {
        remaining[uid] = live[uid];
        continue;
      }
      if (disappearedUids.has(uid)) suppressedUids.add(uid);
    }
    return {
      pending: remaining,
      suppressedUids,
      changed: Object.keys(remaining).length !== Object.keys(pending).length,
    };
  }

  function prepareSuccessfulFollowerUpdate(
    ownerUid,
    previousState,
    snapshot,
    pendingRemovals = {},
    nowMs = Date.now()
  ) {
    if (previousState.ownerUid !== ownerUid || snapshot.ownerUid !== ownerUid) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FOLLOWER_OWNER_UID_MISMATCH",
      };
    }
    const baselineCreated = previousState.latestSnapshot === null;
    const diff = baselineCreated
      ? { events: [], suppressed: false, reason: null }
      : diffFollowerSnapshots(previousState.latestSnapshot, snapshot);
    const disappearedUids = new Set(
      diff.events
        .filter(
          (event) => event.type === FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED
        )
        .map((event) => event.uid)
    );
    const reconciled = reconcileFollowerRemovalPending(
      pendingRemovals,
      snapshot,
      disappearedUids,
      nowMs
    );
    const keptEvents = diff.events.filter(
      (event) => !reconciled.suppressedUids.has(event.uid)
    );
    return {
      ok: true,
      baselineCreated,
      newEvents: keptEvents,
      eventsSuppressed: diff.suppressed,
      eventsSuppressedReason: diff.reason,
      reconciledRemovalUids: [...reconciled.suppressedUids].sort(),
      pendingRemovals: reconciled.pending,
      pendingRemovalsChanged: reconciled.changed,
      state: {
        schemaVersion: FOLLOWER_SNAPSHOT_SCHEMA_VERSION,
        ownerUid,
        latestSnapshot: snapshot,
        events: [...previousState.events, ...keptEvents],
      },
    };
  }

  async function performFollowerUpdate(onProgress, isCancelled, options = {}) {
    const ownerAtStart = determineCurrentUid();
    if (!ownerAtStart.ok) return ownerAtStart;
    // Event edits are independent. Compare the complete snapshot (including
    // restored older snapshots) and merge into fresh events at commit.
    const baseline = loadFollowerState(ownerAtStart.uid);
    if (!baseline.ok) return baseline;
    const scanStartSnapshot = JSON.stringify(baseline.state.latestSnapshot);
    const scan = await scanWithVerifiedSession(
      ownerAtStart.uid, "FOLLOWER_SCAN_CANCELLED",
      () => scanFollowers(ownerAtStart.uid, onProgress, isCancelled, options),
      { isCancelled, cancelSignal: options.cancelSignal, beforeFirstRequest: options.beforeFirstRequest }
    );
    if (!scan.ok) return scan;
    // The whole scan is finished before the lock is taken. Everything below is a
    // short local transaction over freshly read state: nothing computed before
    // the lock is written back, so a removal another tab confirmed meanwhile is
    // merged rather than erased.
    const committed = await withFollowerStateLock(
      ownerAtStart.uid,
      async () => {
        // Waiting for the lock can take a while, and the cancel control is
        // still live then. Nothing has been written yet, so a cancellation
        // requested meanwhile is honoured here, before the first write.
        if (typeof isCancelled === "function" && isCancelled()) {
          return {
            ok: false,
            failureKind: "FOLLOWER_SCAN_CANCELLED",
            requestsMade: scan.requestsMade,
          };
        }
        if (!isCurrentOwner(ownerAtStart.uid)) {
          return { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN" };
        }
        const fresh = loadFollowerState(ownerAtStart.uid);
        if (!fresh.ok) return fresh;
        if (JSON.stringify(fresh.state.latestSnapshot) !== scanStartSnapshot) {
          return { ok: false, failureKind: "CONCURRENT_MODIFICATION", reason: "SNAPSHOT_CHANGED_DURING_SCAN" };
        }
        if (fresh.state.latestSnapshot !== null) {
          const storedTime = Date.parse(fresh.state.latestSnapshot.capturedAt);
          const scanTime = Date.parse(scan.snapshot.capturedAt);
          if (!Number.isFinite(storedTime) || storedTime > scanTime) {
            return {
              ok: false,
              failureKind: "STALE_SCAN",
              reason: "FOLLOWER_STALE_SCAN",
            };
          }
        }
        const pendingBefore = loadFollowerRemovalPending(ownerAtStart.uid);
        // A failed read can hide a confirmed removal. Preserve the baseline
        // for retry. A readable but malformed record still takes the existing
        // recovery path after a complete scan.
        if (!pendingBefore.ok && !pendingBefore.malformed) {
          return { ok: false, failureKind: "STORAGE_ERROR", reason: "REMOVAL_PENDING_UNREADABLE",
            requestsMade: scan.requestsMade };
        }
        const prepared = prepareSuccessfulFollowerUpdate(
          ownerAtStart.uid,
          fresh.state,
          scan.snapshot,
          pendingBefore.pending,
          Date.now()
        );
        if (!prepared.ok) return prepared;
        const persisted = persistFollowerState(
          ownerAtStart.uid,
          prepared.state,
          fresh.raw
        );
        if (!persisted.ok) return persisted;
        // A successful scan is the only operation that retires the whole
        // previous snapshot's guard. A failed scan must leave it in place.
        const guardKey = followerRemovalGuardKey(ownerAtStart.uid);
        try {
          if (GM_getValue(guardKey, null) !== null) GM_deleteValue(guardKey);
        } catch (_) {
          // The new snapshot is already durable. A stale guard is also
          // excluded by capturedAt when the hygiene view next opens.
        }
        // Only a persisted successful Snapshot may consume reconciliation state,
        // and it is stored separately from the Snapshot itself.
        if (prepared.pendingRemovalsChanged || pendingBefore.malformed) {
          saveFollowerRemovalPending(
            ownerAtStart.uid,
            prepared.pendingRemovals
          );
        }
        return { ok: true, prepared };
      }
    );
    if (!committed.ok) return committed;
    const prepared = committed.prepared;
    notifyScanCommit(ownerAtStart.uid);
    return {
      ok: true,
      ownerUid: ownerAtStart.uid,
      snapshot: scan.snapshot,
      requestsMade: scan.requestsMade,
      baselineCreated: prepared.baselineCreated,
      newEvents: prepared.newEvents,
      eventsSuppressed: prepared.eventsSuppressed,
      eventsSuppressedReason: prepared.eventsSuppressedReason,
      reconciledRemovalUids: prepared.reconciledRemovalUids,
      totalStoredEvents: prepared.state.events.length,
    };
  }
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

  function usageLocalDateKey(nowValue = Date.now()) {
    const date = new Date(nowValue);
    if (Number.isNaN(date.getTime())) return null;
    const pad = (part) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
      date.getDate()
    )}`;
  }

  function isValidUsageDateKey(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
    );
  }

  function isValidUsagePostId(value) {
    return typeof value === "string" && /^[A-Za-z0-9]{5,32}$/.test(value);
  }

  function emptyUsageState(dateKey) {
    return {
      version: USAGE_STATE_VERSION,
      currentDay: {
        date: dateKey,
        activeSeconds: 0,
        uniquePostIds: [],
      },
      days: {},
    };
  }

  function isValidUsageState(state) {
    if (
      !isPlainObject(state) ||
      state.version !== USAGE_STATE_VERSION ||
      !isPlainObject(state.currentDay) ||
      !isValidUsageDateKey(state.currentDay.date) ||
      typeof state.currentDay.activeSeconds !== "number" ||
      !Number.isFinite(state.currentDay.activeSeconds) ||
      state.currentDay.activeSeconds < 0 ||
      state.currentDay.activeSeconds > 86400 ||
      !Array.isArray(state.currentDay.uniquePostIds) ||
      !isPlainObject(state.days)
    ) {
      return false;
    }
    const postIds = new Set();
    for (const postId of state.currentDay.uniquePostIds) {
      if (!isValidUsagePostId(postId) || postIds.has(postId)) return false;
      postIds.add(postId);
    }
    const dayEntries = Object.entries(state.days);
    if (dayEntries.length > USAGE_RETENTION_DAYS) return false;
    for (const [dateKey, day] of dayEntries) {
      if (
        !isValidUsageDateKey(dateKey) ||
        dateKey >= state.currentDay.date ||
        !isPlainObject(day) ||
        typeof day.activeSeconds !== "number" ||
        !Number.isFinite(day.activeSeconds) ||
        day.activeSeconds < 0 ||
        day.activeSeconds > 86400 ||
        !Number.isSafeInteger(day.uniquePosts) ||
        day.uniquePosts < 0
      ) {
        return false;
      }
    }
    return true;
  }

  function usageRetentionCutoff(nowValue) {
    const date = new Date(nowValue);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (USAGE_RETENTION_DAYS - 1));
    return usageLocalDateKey(date.getTime());
  }

  function rollUsageStateToDate(state, dateKey, nowValue = Date.now()) {
    if (state.currentDay.date >= dateKey) return state;
    const days = {
      ...state.days,
      [state.currentDay.date]: {
        activeSeconds: state.currentDay.activeSeconds,
        uniquePosts: state.currentDay.uniquePostIds.length,
      },
    };
    const cutoff = usageRetentionCutoff(nowValue);
    for (const storedDate of Object.keys(days)) {
      if (storedDate < cutoff || storedDate >= dateKey) delete days[storedDate];
    }
    return {
      version: USAGE_STATE_VERSION,
      currentDay: {
        date: dateKey,
        activeSeconds: 0,
        uniquePostIds: [],
      },
      days,
    };
  }

  function usageDateKeyDaysAgo(baseDateKey, daysAgo) {
    if (!isValidUsageDateKey(baseDateKey)) return null;
    const [year, month, day] = baseDateKey.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    date.setDate(date.getDate() - daysAgo);
    return usageLocalDateKey(date.getTime());
  }

  // Storage keeps IDs for its latest date only. After a clock change or an
  // import from another time zone, project the local day without moving that
  // date backwards on disk. Archived counts cannot tell us which IDs overlap.
  const ARCHIVED_USAGE_COUNT = Symbol("archivedUsageCount");

  function usageForLocalDay(state, date, now, previousDay) {
    if (!state) return emptyUsageState(date);
    if (state.currentDay.date <= date) return rollUsageStateToDate(state, date, now);
    const local = emptyUsageState(date);
    local.currentDay.activeSeconds = state.days[date]?.activeSeconds || 0;
    local[ARCHIVED_USAGE_COUNT] = state.days[date]?.uniquePosts || 0;
    if (previousDay?.date === date) local.currentDay.uniquePostIds = previousDay.uniquePostIds;
    const cutoff = usageRetentionCutoff(now);
    for (const [key, value] of Object.entries(state.days)) {
      if (key >= cutoff && key < date) local.days[key] = value;
    }
    return local;
  }

  function usageTodayPostCount(state) {
    return Math.max(state[ARCHIVED_USAGE_COUNT] || 0, state.currentDay.uniquePostIds.length);
  }

  function deriveUsageHistorySummary(state) {
    const todayKey = state.currentDay.date;
    const todayEntry = {
      date: todayKey,
      activeSeconds: state.currentDay.activeSeconds,
      uniquePosts: usageTodayPostCount(state),
    };
    const historyDays = Object.entries(state.days)
      .map(([date, day]) => ({
        date,
        activeSeconds: day.activeSeconds,
        uniquePosts: day.uniquePosts,
      }))
      .filter((day) => day.activeSeconds > 0 || day.uniquePosts > 0)
      .sort((left, right) => right.date.localeCompare(left.date));
    const allDays = [todayEntry, ...historyDays];
    function sumWindow(windowDays) {
      const cutoff = usageDateKeyDaysAgo(todayKey, windowDays - 1);
      let activeSeconds = 0;
      let uniquePosts = 0;
      let activeDays = 0;
      for (const day of allDays) {
        if (cutoff !== null && (day.date < cutoff || day.date > todayKey)) {
          continue;
        }
        activeSeconds += day.activeSeconds;
        uniquePosts += day.uniquePosts;
        if (day.activeSeconds > 0 || day.uniquePosts > 0) activeDays += 1;
      }
      return { activeSeconds, uniquePosts, activeDays };
    }
    return {
      last7Days: sumWindow(7),
      last30Days: sumWindow(30),
      historyDays,
    };
  }

  function usageStorageKey(ownerUid) {
    return USAGE_STORAGE_PREFIX + ownerUid;
  }

  function loadUsageState(ownerUid, nowValue = Date.now(), localDay = null) {
    const dateKey = usageLocalDateKey(nowValue);
    if (dateKey === null) return { ok: false, failureKind: "STORAGE_ERROR" };
    const loaded = loadUsageStateForBackup(ownerUid);
    if (!loaded.ok) return loaded;
    let state = loaded.state;
    if (localDay && (usagePending.activeSeconds > 0 || usagePending.postIds.size)) {
      state = mergeUsageActivity(state, localDay, usagePending, nowValue).state;
    }
    return { ok: true, state: usageForLocalDay(state, dateKey, nowValue, localDay), raw: loaded.raw };
  }

  function persistUsageState(ownerUid, state, previousRaw) {
    if (!isValidUsageState(state)) {
      return { ok: false, failureKind: "PERSISTENCE_ERROR" };
    }
    const key = usageStorageKey(ownerUid);
    let raw;
    let writeError;
    try {
      raw = JSON.stringify(state);
      if (raw === previousRaw) return { ok: true, state, raw };
      GM_setValue(key, raw);
    } catch (error) {
      if (!raw) return { ok: false, failureKind: "PERSISTENCE_ERROR" };
      writeError = error;
    }
    // A write can land before the manager reports an error. Always verify
    // the bytes under the same lock before deciding whether to retry.
    try {
      const actual = GM_getValue(key, null);
      if (actual === raw) return { ok: true, state, raw };
      if (actual !== previousRaw) return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      return { ok: false, failureKind: "PERSISTENCE_ERROR", errorName: writeError?.name };
    } catch (error) {
      return { ok: false, failureKind: "PERSISTENCE_ERROR", errorName: error?.name, unverified: true };
    }
  }

  async function withUsageStateLock(ownerUid, transaction) {
    return await withExclusiveStateLock(USAGE_LOCK_PREFIX + ownerUid, transaction);
  }

  function loadUsageStateForBackup(ownerUid) {
    try {
      const raw = GM_getValue(usageStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") {
        return { ok: true, state: null, raw: null };
      }
      if (typeof raw !== "string") {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "USAGE_STATE_UNREADABLE",
        };
      }
      const parsed = JSON.parse(raw);
      if (!isValidUsageState(parsed)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "USAGE_STATE_UNREADABLE",
        };
      }
      return { ok: true, state: parsed, raw };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "USAGE_STATE_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // A reset can replace the same bytes, or leave storage empty. Its counter
  // lives outside the backup so a tab opened before it can discard stale deltas.
  function readUsageGeneration(ownerUid) {
    try {
      const value = GM_getValue("weiboToolkit.usageGeneration.v1." + ownerUid, 0);
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    } catch (_) {
      return null;
    }
  }

  // Caller holds the usage lock. Publish the new generation before replacing
  // the data, including a deletion. Undo it only on a proven clean failure.
  function replaceUsageRaw(ownerUid, nextRaw, previousRaw, expectedGeneration) {
    const key = usageStorageKey(ownerUid);
    const generationKey = "weiboToolkit.usageGeneration.v1." + ownerUid;
    const before = readUsageGeneration(ownerUid);
    if (before === null || !Number.isSafeInteger(before + 1)) {
      return { ok: false, failureKind: "STORAGE_ERROR" };
    }
    if (expectedGeneration !== undefined && before !== expectedGeneration) {
      return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
    }
    try {
      GM_setValue(generationKey, before + 1);
      if (readUsageGeneration(ownerUid) === before + 1) {
        if (nextRaw === null) GM_deleteValue(key);
        else GM_setValue(key, nextRaw);
        if (GM_getValue(key, null) === nextRaw) return { ok: true };
      }
    } catch (_) {
      // A throwing write can have landed. Read once before deciding to roll back.
    }
    try {
      const observed = GM_getValue(key, null);
      if (restoreValueToken({}, observed) !== restoreValueToken({}, previousRaw)) {
        return { ok: false, failureKind: "PERSISTENCE_ERROR", outcomeUnknown: true };
      }
      // The generation write can land even when its verification failed.
      // Only undo our own generation, with unchanged statistics under lock.
      if (readUsageGeneration(ownerUid) === before + 1) {
        if (before === 0) GM_deleteValue(generationKey);
        else GM_setValue(generationKey, before);
      }
    } catch (_) {
      return { ok: false, failureKind: "PERSISTENCE_ERROR", outcomeUnknown: true };
    }
    return { ok: false, failureKind: "PERSISTENCE_ERROR", outcomeUnknown: readUsageGeneration(ownerUid) !== before };
  }

  function reloadUsageStateAfterRestore(ownerUid) {
    if (usageRuntimeOwnerUid !== ownerUid) return false;
    const generation = readUsageGeneration(ownerUid);
    const loaded = loadUsageState(ownerUid);
    if (generation === null || !loaded.ok) return false;
    usageState = loaded.state;
    usageGeneration = generation;
    usagePending = { activeSeconds: 0, postIds: new Set() };
    usageSessionActiveSeconds = 0;
    usageSessionPostIds.clear();
    usageLastHeartbeatMonotonic = usageMonotonicNow();
    syncUsageCorner();
    return true;
  }

  function usageMonotonicNow() {
    try {
      if (typeof performance !== "undefined" && performance.now) {
        return performance.now();
      }
    } catch (_) {
      // Date.now remains a monotonic-enough fallback only for this tab session.
    }
    return Date.now();
  }

  function mergeUsagePendingIntoState(state, activeSeconds, postIds) {
    const mergedIds = new Set(state.currentDay.uniquePostIds);
    for (const postId of postIds) mergedIds.add(postId);
    return {
      ...state,
      currentDay: {
        ...state.currentDay,
        activeSeconds: Math.min(
          86400,
          state.currentDay.activeSeconds + activeSeconds
        ),
        uniquePostIds: [...mergedIds].sort(),
      },
    };
  }

  function usageDayRecord(state, date) {
    return state?.currentDay.date === date ? state.currentDay : state?.days[date];
  }

  // Another tab may have added posts or seconds after a failed readback.
  // Within a generation both grow monotonically. If the attempted totals are
  // still present, count only later activity; otherwise retry the full delta.
  function mergeUsageActivity(stored, day, pending, now) {
    const date = day.date;
    const previous = usageDayRecord(stored, date);
    const attempt = pending.unverified;
    let seconds = pending.activeSeconds;
    if (attempt && previous && previous.activeSeconds >= attempt.total) {
      const ids = stored.currentDay.date === date && new Set(previous.uniquePostIds);
      if (!ids || attempt.posts.every((id) => ids.has(id))) {
        seconds = Math.max(0, seconds - attempt.seconds);
      }
    }
    let state = stored || emptyUsageState(date);
    if (state.currentDay.date <= date) {
      state = rollUsageStateToDate(state, date, now);
      state = mergeUsagePendingIntoState(state, seconds, pending.postIds);
    } else if (date >= usageRetentionCutoff(now)) {
      // Only a lower bound is known once another tab has archived the IDs.
      const days = { ...state.days };
      days[date] = {
        activeSeconds: Math.min(86400, (previous?.activeSeconds || 0) + seconds),
        uniquePosts: Math.max(previous?.uniquePosts || 0, day.uniquePostIds.length),
      };
      const keys = Object.keys(days);
      if (keys.length > USAGE_RETENTION_DAYS) {
        const oldest = keys.sort()[0];
        if (oldest < date) delete days[oldest];
      }
      state = { ...state, days };
    }
    return { state: rollUsageStateToDate(state, usageLocalDateKey(now), now), seconds };
  }

  async function flushUsageState() {
    if (usageFlushInFlight !== null) return await usageFlushInFlight;
    if (usagePreviewOwnerUid !== null && usagePreviewOwnerUid === usageRuntimeOwnerUid) {
      return { ok: true, deferred: true };
    }
    if (
      usageRuntimeOwnerUid === null ||
      usageState === null ||
      (usagePending.activeSeconds <= 0 && usagePending.postIds.size === 0)
    ) {
      return { ok: true, state: usageState };
    }
    const ownerUid = usageRuntimeOwnerUid;
    const generation = usageGeneration;
    // Keep the original owner's bucket live until the lock is granted.
    // More events for this day can arrive while another tab holds the lock.
    const pending = usagePending;
    const day = usageState.currentDay;
    const pendingDate = day.date;
    usageFlushInFlight = withUsageStateLock(ownerUid, async () => {
      const current = readUsageGeneration(ownerUid);
      if (current === null) return { ok: false, failureKind: "STORAGE_ERROR" };
      if (current !== generation) return { ok: true, replaced: true };
      // Read before rolling forward: the pending deltas belong to the date
      // captured above, even when this lock is granted after midnight.
      const loaded = loadUsageStateForBackup(ownerUid);
      if (!loaded.ok) return loaded;
      const now = Date.now();
      const { state, seconds } = mergeUsageActivity(loaded.state, day, pending, now);
      const written = persistUsageState(ownerUid, state, loaded.raw);
      pending.activeSeconds = seconds;
      const target = usageDayRecord(state, pendingDate);
      pending.unverified = written.unverified && seconds > 0 && target
        ? { seconds, total: target.activeSeconds, posts: [...pending.postIds] }
        : null;
      if (written.ok && usageRuntimeOwnerUid === ownerUid && usagePending === pending) {
        // Adopt the new day and consume the deltas together, before yielding.
        pending.activeSeconds = 0;
        pending.postIds.clear();
        usageState = usageForLocalDay(state, usageLocalDateKey(now), now, day);
      }
      return written;
    });
    const result = await usageFlushInFlight;
    usageFlushInFlight = null;
    if (result.ok && usageRuntimeOwnerUid === ownerUid && usagePending === pending) {
      if (result.replaced) {
        return reloadUsageStateAfterRestore(ownerUid)
          ? { ok: true, state: usageState }
          : { ok: false, failureKind: "STORAGE_ERROR" };
      }
      syncUsageCorner();
    }
    return result;
  }

  async function ensureUsageCurrentDay(nowValue = Date.now()) {
    if (usageState === null || usagePreviewOwnerUid === usageRuntimeOwnerUid) return false;
    const generation = readUsageGeneration(usageRuntimeOwnerUid);
    if (generation === null) return false;
    if (generation !== usageGeneration && !reloadUsageStateAfterRestore(usageRuntimeOwnerUid)) return false;
    const dateKey = usageLocalDateKey(nowValue);
    if (dateKey === null) return false;
    if (usageState.currentDay.date === dateKey) return true;
    const pending = usagePending;
    const flushed = await flushUsageState();
    if (!flushed.ok || usageState === null || pending !== usagePending ||
        pending.activeSeconds > 0 || pending.postIds.size) {
      return false;
    }
    // The no-pending path did not need a write. It must still adopt a day
    // that another tab may already have started.
    if (usageState.currentDay.date !== dateKey) {
      const current = loadUsageState(usageRuntimeOwnerUid, nowValue);
      if (!current.ok || current.state.currentDay.date !== dateKey) return false;
      usageState = current.state;
    }
    syncUsageCorner();
    return true;
  }

  function isUsageFeedRoute() {
    return Boolean(
      typeof location !== "undefined" &&
        location.origin === WEIBO_MAIN_ORIGIN &&
        (location.pathname === "/" || location.pathname === "/mygroups")
    );
  }

  function extractUsagePostId(card) {
    if (!card || !hasClass(card, "wbpro-scroller-item")) return null;
    const header = resolvePageFeedPromotionHeader(card);
    if (!header) return null;
    const stack = [header];
    while (stack.length > 0) {
      const node = stack.pop();
      if (node.tagName === "A" && typeof node.href === "string") {
        try {
          const url = new URL(node.href, WEIBO_MAIN_ORIGIN);
          const match = /^\/[1-9]\d*\/([A-Za-z0-9]{5,32})\/?$/.exec(
            url.pathname
          );
          if (url.origin === WEIBO_MAIN_ORIGIN && match) return match[1];
        } catch (_) {
          // A malformed or unrelated header link is not a post identity.
        }
      }
      stack.push(...elementChildren(node));
    }
    return null;
  }

  function clearUsageCardDwell(cardState) {
    if (cardState && cardState.dwellTimer !== null) {
      clearTimeout(cardState.dwellTimer);
      cardState.dwellTimer = null;
    }
  }

  function cleanupDisconnectedUsageCards() {
    for (const [card, cardState] of usageCardStates) {
      if (
        card.isConnected === false ||
        !usageFeedRoot ||
        !usageFeedRoot.contains(card)
      ) {
        clearUsageCardDwell(cardState);
        if (usageIntersectionObserver) usageIntersectionObserver.unobserve(card);
        usageCardStates.delete(card);
      }
    }
  }

  function registerUsageCard(card) {
    if (!card || !usageIntersectionObserver) return;
    const postId = hasClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS) ? null : extractUsagePostId(card);
    const existing = usageCardStates.get(card);
    if (postId === null) {
      if (existing) {
        clearUsageCardDwell(existing);
        usageIntersectionObserver.unobserve(card);
        usageCardStates.delete(card);
      }
      return;
    }
    if (existing && existing.postId === postId) return;
    if (existing) {
      clearUsageCardDwell(existing);
      usageIntersectionObserver.unobserve(card);
    }
    usageCardStates.set(card, {
      postId,
      visibleRatio: 0,
      dwellTimer: null,
    });
    usageIntersectionObserver.observe(card);
  }

  function collectUsageCards(node, cards) {
    if (!node) return;
    let current = node.nodeType === 1 ? node : node.parentElement;
    while (current && current !== usageFeedRoot) {
      if (hasClass(current, "wbpro-scroller-item")) {
        cards.add(current);
        break;
      }
      current = current.parentElement;
    }
    if (node.nodeType !== 1 || typeof node.querySelectorAll !== "function") {
      return;
    }
    if (hasClass(node, "wbpro-scroller-item")) cards.add(node);
    for (const card of node.querySelectorAll(".wbpro-scroller-item")) {
      cards.add(card);
    }
  }

  function processUsageFeedMutations(mutations) {
    if (!usageEnabledPreference || !isUsageFeedRoute()) {
      teardownUsageFeedTracking();
      return;
    }
    if (findLatestFeedRoot() !== usageFeedRoot) {
      installUsageFeedTrackingForRoute();
      return;
    }
    if (!usageFeedRoot) return;
    const cards = new Set();
    for (const mutation of mutations) {
      if (!usageFeedRoot.contains(mutation.target)) continue;
      collectUsageCards(mutation.target, cards);
      for (const node of mutation.addedNodes || []) collectUsageCards(node, cards);
    }
    for (const card of cards) registerUsageCard(card);
    cleanupDisconnectedUsageCards();
  }

  function scheduleUsageFeedMutations(mutations) {
    if (Array.isArray(mutations) && mutations.length > 0) {
      usagePendingMutations.push(...mutations);
    }
    if (usageFeedMutationsScheduled) return;
    usageFeedMutationsScheduled = true;
    const scheduleFrame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (callback) => setTimeout(callback, 0);
    scheduleFrame(() => {
      usageFeedMutationsScheduled = false;
      const queued = usagePendingMutations;
      usagePendingMutations = [];
      if (queued.length > 0) processUsageFeedMutations(queued);
    });
  }

  function isUsageCardStillHalfVisible(card) {
    if (!card || typeof card.getBoundingClientRect !== "function") return false;
    const rect = card.getBoundingClientRect();
    if (!rect || rect.width <= 1 || rect.height <= 1) return false;
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(card);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return false;
    }
    const viewportWidth =
      typeof window !== "undefined" && Number.isFinite(window.innerWidth)
        ? window.innerWidth
        : 0;
    const viewportHeight =
      typeof window !== "undefined" && Number.isFinite(window.innerHeight)
        ? window.innerHeight
        : 0;
    if (viewportWidth <= 0 || viewportHeight <= 0) return false;
    const visibleWidth = Math.max(
      0,
      Math.min(rect.right, viewportWidth) - Math.max(rect.left, 0)
    );
    const visibleHeight = Math.max(
      0,
      Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0)
    );
    return (
      (visibleWidth * visibleHeight) / (rect.width * rect.height) >=
      USAGE_POST_VISIBILITY_RATIO
    );
  }

  function noteUsageActivity() {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    usageLastActivityMonotonic = usageMonotonicNow();
  }

  async function recordQualifiedUsagePost(postId) {
    if (!usageEnabledPreference || !isValidUsagePostId(postId)) return false;
    const owner = determineCurrentUid();
    if (!owner.ok || owner.uid !== usageRuntimeOwnerUid) return false;
    if (!(await ensureUsageCurrentDay()) || !usageEnabledPreference ||
        owner.uid !== usageRuntimeOwnerUid || !isCurrentOwner(owner.uid) ||
        usagePreviewOwnerUid === owner.uid) return false;
    noteUsageActivity();
    let changed = false;
    if (!usageSessionPostIds.has(postId)) {
      usageSessionPostIds.add(postId);
      changed = true;
    }
    if (!usageState.currentDay.uniquePostIds.includes(postId)) {
      usageState.currentDay.uniquePostIds.push(postId);
      usagePending.postIds.add(postId);
      changed = true;
    }
    if (changed) syncUsageCorner();
    return changed;
  }

  async function finishUsageCardDwell(card, capturedPostId) {
    const cardState = usageCardStates.get(card);
    if (cardState) cardState.dwellTimer = null;
    const owner = determineCurrentUid();
    if (
      !usageEnabledPreference ||
      !isUsageFeedRoute() ||
      !owner.ok ||
      owner.uid !== usageRuntimeOwnerUid ||
      !cardState ||
      cardState.postId !== capturedPostId ||
      cardState.visibleRatio < USAGE_POST_VISIBILITY_RATIO ||
      document.visibilityState !== "visible" ||
      hasClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS) ||
      card.isConnected === false ||
      !usageFeedRoot ||
      !usageFeedRoot.contains(card) ||
      extractUsagePostId(card) !== capturedPostId ||
      !isUsageCardStillHalfVisible(card)
    ) {
      return false;
    }
    return await recordQualifiedUsagePost(capturedPostId);
  }

  function processUsageIntersections(entries) {
    for (const entry of entries) {
      const cardState = usageCardStates.get(entry.target);
      if (!cardState) continue;
      cardState.visibleRatio =
        entry.isIntersecting === true && Number.isFinite(entry.intersectionRatio)
          ? entry.intersectionRatio
          : 0;
      clearUsageCardDwell(cardState);
      if (cardState.visibleRatio >= USAGE_POST_VISIBILITY_RATIO &&
          !hasClass(entry.target, LATEST_RECOMMENDED_HIDDEN_CLASS)) {
        const capturedPostId = cardState.postId;
        cardState.dwellTimer = setTimeout(
          () => finishUsageCardDwell(entry.target, capturedPostId),
          USAGE_POST_DWELL_MS
        );
      }
    }
  }

  function teardownUsageFeedTracking(resetDiscovery = true) {
    if (usageFeedObserver) usageFeedObserver.disconnect();
    if (usageIntersectionObserver) usageIntersectionObserver.disconnect();
    if (resetDiscovery && usageFeedDiscoveryTimer !== null) {
      clearTimeout(usageFeedDiscoveryTimer);
    }
    for (const cardState of usageCardStates.values()) {
      clearUsageCardDwell(cardState);
    }
    usageFeedRoot = null;
    usageFeedObserver = null;
    usageFeedMutationsScheduled = false;
    usagePendingMutations = [];
    usageIntersectionObserver = null;
    if (resetDiscovery) {
      usageFeedDiscoveryTimer = null;
      usageFeedDiscoveryCount = 0;
    }
    usageCardStates = new Map();
  }

  function scheduleUsageFeedDiscovery() {
    if (usageFeedDiscoveryTimer !== null) return;
    if (usageFeedDiscoveryCount >= PAGE_FEED_ROOT_DISCOVERY_MAX_ATTEMPTS) {
      if (typeof MutationObserver === "function") {
        usageFeedObserver = observePageLayout(
          () => findLatestFeedRoot() || document.querySelector(".homeWrap"),
          installUsageFeedTrackingForRoute
        );
      }
      return;
    }
    usageFeedDiscoveryTimer = setTimeout(() => {
      usageFeedDiscoveryTimer = null;
      usageFeedDiscoveryCount += 1;
      installUsageFeedTrackingForRoute();
    }, PAGE_FEED_ROOT_DISCOVERY_DELAY_MS);
  }

  function installUsageFeedTrackingForRoute() {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) {
      teardownUsageFeedTracking();
      return false;
    }
    if (!isUsageFeedRoute()) {
      teardownUsageFeedTracking();
      return false;
    }
    const root = findLatestFeedRoot();
    if (!root) {
      teardownUsageFeedTracking(false);
      const host = document.querySelector?.(".homeWrap");
      if (host && typeof MutationObserver === "function") {
        usageFeedObserver = observeFeedDiscovery(host, () => {
          if (findLatestFeedRoot() || document.querySelector(".homeWrap") !== host) {
            installUsageFeedTrackingForRoute();
          }
        });
      } else {
        scheduleUsageFeedDiscovery();
      }
      return false;
    }
    if (
      usageFeedRoot === root &&
      usageFeedObserver &&
      usageIntersectionObserver
    ) {
      return true;
    }
    teardownUsageFeedTracking();
    if (
      typeof IntersectionObserver !== "function" ||
      typeof MutationObserver !== "function"
    ) {
      return false;
    }
    usageFeedRoot = root;
    usageIntersectionObserver = new IntersectionObserver(
      processUsageIntersections,
      { threshold: [0, USAGE_POST_VISIBILITY_RATIO, 1] }
    );
    for (const card of root.querySelectorAll(".wbpro-scroller-item")) {
      registerUsageCard(card);
    }
    usageFeedObserver = observePageRegion(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["id", "href", "data-index", "data-active", "class"],
    }, scheduleUsageFeedMutations);
    return true;
  }

  function usageDocumentIsActive(nowMonotonic) {
    if (
      !usageEnabledPreference ||
      usageRuntimeOwnerUid === null ||
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN ||
      document.visibilityState !== "visible" ||
      typeof document.hasFocus !== "function" ||
      !document.hasFocus()
    ) {
      return false;
    }
    return nowMonotonic - usageLastActivityMonotonic <= USAGE_INACTIVITY_MS;
  }

  async function runUsageHeartbeat(nowMonotonic = usageMonotonicNow()) {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) return false;
    const owner = determineCurrentUid();
    if (!owner.ok || owner.uid !== usageRuntimeOwnerUid) {
      stopUsageTracking(false);
      usageRuntimeOwnerUid = null;
      usageState = null;
      return false;
    }
    if (!(await ensureUsageCurrentDay()) || !usageEnabledPreference ||
        owner.uid !== usageRuntimeOwnerUid || !isCurrentOwner(owner.uid) ||
        usagePreviewOwnerUid === owner.uid) return false;
    if (usageLastHeartbeatMonotonic === null) {
      usageLastHeartbeatMonotonic = nowMonotonic;
      return false;
    }
    const elapsedMilliseconds = Math.max(
      0,
      nowMonotonic - usageLastHeartbeatMonotonic
    );
    usageLastHeartbeatMonotonic = nowMonotonic;
    if (!usageDocumentIsActive(nowMonotonic)) return false;
    const addedSeconds =
      Math.min(elapsedMilliseconds, USAGE_MAX_HEARTBEAT_GAP_MS) / 1000;
    if (addedSeconds <= 0) return false;
    usageState.currentDay.activeSeconds = Math.min(
      86400,
      usageState.currentDay.activeSeconds + addedSeconds
    );
    usageSessionActiveSeconds += addedSeconds;
    usagePending.activeSeconds += addedSeconds;
    syncUsageCorner();
    return true;
  }

  function scheduleUsageHeartbeat() {
    if (usageHeartbeatTimer !== null || !usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    usageHeartbeatTimer = setTimeout(async () => {
      usageHeartbeatTimer = null;
      await runUsageHeartbeat();
      scheduleUsageHeartbeat();
    }, USAGE_HEARTBEAT_MS);
  }

  function scheduleUsageFlush() {
    if (usageFlushTimer !== null || !usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    usageFlushTimer = setTimeout(async () => {
      usageFlushTimer = null;
      await flushUsageState();
      scheduleUsageFlush();
    }, USAGE_FLUSH_MS);
  }

  function handleUsageVisibilityChange() {
    if (document.visibilityState !== "visible") void flushUsageState();
  }

  function handleUsagePageHide() {
    void flushUsageState();
  }

  function installUsageActivityListeners() {
    if (usageListenersInstalled) return;
    for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      document.addEventListener(type, noteUsageActivity, {
        passive: type === "wheel" || type === "touchstart",
      });
    }
    window.addEventListener("scroll", noteUsageActivity, { passive: true });
    document.addEventListener(
      "visibilitychange",
      handleUsageVisibilityChange
    );
    window.addEventListener("pagehide", handleUsagePageHide);
    usageListenersInstalled = true;
  }

  function removeUsageActivityListeners() {
    if (!usageListenersInstalled) return;
    for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      document.removeEventListener(type, noteUsageActivity);
    }
    window.removeEventListener("scroll", noteUsageActivity);
    document.removeEventListener(
      "visibilitychange",
      handleUsageVisibilityChange
    );
    window.removeEventListener("pagehide", handleUsagePageHide);
    usageListenersInstalled = false;
  }

  function startUsageTracking(fromUserAction = false) {
    if (!usageEnabledPreference) return { ok: false, reason: "DISABLED" };
    const owner = determineCurrentUid();
    if (!owner.ok) return owner;
    if (pageLockManager() === null) {
      return { ok: false, failureKind: "STATE_LOCK_UNAVAILABLE" };
    }
    if (usageRuntimeOwnerUid === owner.uid && usageState !== null) {
      installUsageActivityListeners();
      installUsageFeedTrackingForRoute();
      scheduleUsageHeartbeat();
      scheduleUsageFlush();
      syncUsageCorner();
      if (fromUserAction) noteUsageActivity();
      return { ok: true };
    }
    const generation = readUsageGeneration(owner.uid);
    if (generation === null) return { ok: false, failureKind: "STORAGE_ERROR" };
    const loaded = loadUsageState(owner.uid);
    if (!loaded.ok) return loaded;
    usageGeneration = generation;
    usageRuntimeOwnerUid = owner.uid;
    usageState = loaded.state;
    usagePending = { activeSeconds: 0, postIds: new Set() };
    usageLastHeartbeatMonotonic = usageMonotonicNow();
    usageLastActivityMonotonic = Number.NEGATIVE_INFINITY;
    if (usageSessionOwnerUid !== owner.uid) {
      usageSessionOwnerUid = owner.uid;
      usageSessionActiveSeconds = 0;
      usageSessionPostIds = new Set();
    }
    installUsageActivityListeners();
    installUsageFeedTrackingForRoute();
    scheduleUsageHeartbeat();
    scheduleUsageFlush();
    if (fromUserAction) noteUsageActivity();
    syncUsageCorner();
    return { ok: true };
  }

  function stopUsageTracking(flushPending = true) {
    if (usageHeartbeatTimer !== null) clearTimeout(usageHeartbeatTimer);
    if (usageFlushTimer !== null) clearTimeout(usageFlushTimer);
    usageHeartbeatTimer = null;
    usageFlushTimer = null;
    removeUsageActivityListeners();
    teardownUsageFeedTracking();
    removeUsageCorner();
    usageLastHeartbeatMonotonic = null;
    usageLastActivityMonotonic = Number.NEGATIVE_INFINITY;
    if (flushPending) void flushUsageState();
  }

  function handleUsageRouteChange() {
    if (!usageEnabledPreference || usageRuntimeOwnerUid === null) return;
    void flushUsageState();
    installUsageFeedTrackingForRoute();
  }

  function latestFeedWasNormalizedInThisTab() {
    try {
      return (
        typeof sessionStorage !== "undefined" &&
        sessionStorage.getItem(LATEST_FEED_SESSION_MARKER) === "1"
      );
    } catch (_) {
      // An unavailable session boundary must disable automatic navigation.
      return true;
    }
  }

  function markLatestFeedNormalizedInThisTab() {
    try {
      if (typeof sessionStorage === "undefined") return false;
      sessionStorage.setItem(LATEST_FEED_SESSION_MARKER, "1");
      return sessionStorage.getItem(LATEST_FEED_SESSION_MARKER) === "1";
    } catch (_) {
      return false;
    }
  }

  function maybeNormalizeHomeToLatest() {
    if (!isCanonicalWeiboHome()) {
      latestFeedNavigationPending = false;
      return false;
    }
    if (
      !preferLatestFeed ||
      latestFeedNavigationPending ||
      latestFeedWasNormalizedInThisTab()
    ) {
      return false;
    }
    const target = resolveLatestFeedUrl();
    if (target === null || typeof location.assign !== "function") return false;
    const current =
      typeof location.href === "string"
        ? location.href
        : location.origin + location.pathname;
    if (current === target) return false;
    if (!markLatestFeedNormalizedInThisTab()) return false;
    latestFeedNavigationPending = true;
    try {
      location.assign(target);
      return true;
    } catch (_) {
      latestFeedNavigationPending = false;
      return false;
    }
  }

  function syncPageRouteFeatures() {
    syncRelationshipOwner();
    maybeNormalizeHomeToLatest();
    syncSidebarCards();
    installLatestFeedRecommendationFilter();
    ensureProfileExtras();
    ensureProfileFriendNotes();
    handleUsageRouteChange();
  }

  function schedulePageRouteSync() {
    if (pageRouteSyncScheduled) return;
    pageRouteSyncScheduled = true;
    setTimeout(() => {
      pageRouteSyncScheduled = false;
      syncPageRouteFeatures();
    }, 0);
  }

  function installPageRouteHook() {
    if (
      pageRouteHookInstalled ||
      typeof location === "undefined" ||
      location.origin !== WEIBO_MAIN_ORIGIN
    ) {
      return;
    }
    let routeWindow;
    let routeHistory;
    try {
      routeWindow =
        typeof unsafeWindow !== "undefined" && unsafeWindow
          ? unsafeWindow
          : window;
      routeHistory = routeWindow.history;
    } catch (_) {
      return;
    }
    pageRouteHookInstalled = true;
    for (const method of ["pushState", "replaceState"]) {
      try {
        const original = routeHistory?.[method];
        if (typeof original !== "function") continue;
        routeHistory[method] = function (...args) {
          const result = original.apply(this, args);
          schedulePageRouteSync();
          return result;
        };
      } catch (_) {
        // A host can freeze either method. Keep the other hook and popstate.
      }
    }
    if (typeof routeWindow.addEventListener === "function") {
      routeWindow.addEventListener("popstate", schedulePageRouteSync);
    }
  }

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

  const FOLLOWER_HYGIENE_PAGE_SIZE = 50;
  // A Toolkit product safety limit on one deliberate manual batch, not a claim
  // about any Weibo server rate limit. A selection may be built up across
  // several reviewed pages; two hundred sequential writes spaced by
  // FOLLOWER_BATCH_REMOVE_DELAY_MS mean about ten minutes of inter-write
  // pauses, which the execution-phase progress and stop control are built for.
  const FOLLOWER_BATCH_MAX_SELECTION = 200;
  const FOLLOWER_BATCH_REMOVE_DELAY_MS = 3000;
  const FOLLOWER_BATCH_STALL_HINT_MS = 20000;

  function normalizeHygieneThreshold(value) {
    if (value === null || typeof value === "undefined" || value === "") {
      return null;
    }
    return normalizeNonNegativeInteger(value);
  }

  function normalizeHygieneDate(value) {
    // Date.parse accepts year zero, but a native date input would clear it.
    if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
      return null;
    }
    const timestamp = Date.parse(value + "T00:00:00.000Z");
    if (!Number.isFinite(timestamp)) return null;
    return new Date(timestamp).toISOString().slice(0, 10) === value
      ? value
      : null;
  }

  // UI-only grouping of the raw 关注来源 string. It never rewrites what the
  // Snapshot stored: cards keep showing the exact API string, and this table is
  // consulted only when filtering and when naming a match reason.
  //
  // Rules are deliberately narrow and explicit, derived from the source strings
  // actually observed in this repository's fixtures and probes
  // (兴趣推荐, 微博推荐, 搜索, HUAWEI Mate 40 Pro, 普通来源, 来源, 另一来源, 空值):
  //   RECOMMENDATION  exact 兴趣推荐/微博推荐/好友推荐, or a value ending in 推荐
  //   PROFILE         exact 个人主页/主页/他人主页
  //   SEARCH          exact 搜索/微博搜索/搜索结果, or a value ending in 搜索
  //   OTHER           any other known, non-empty value, device and client names
  //                   among them: the card already shows the exact string, so a
  //                   separate phone-client category earned nothing
  //   UNKNOWN         no source metadata at all (null/empty/blank)
  const FOLLOWER_SOURCE_UNKNOWN = "UNKNOWN";
  const FOLLOWER_SOURCE_CATEGORIES = Object.freeze([
    // Grouped labels only: the rule set covers every recommendation source, so
    // the category is 推荐 rather than the narrower 兴趣推荐.
    Object.freeze({ key: "RECOMMENDATION", label: "推荐" }),
    Object.freeze({ key: "PROFILE", label: "个人主页" }),
    Object.freeze({ key: "SEARCH", label: "搜索" }),
    Object.freeze({ key: "OTHER", label: "其他来源" }),
    Object.freeze({ key: FOLLOWER_SOURCE_UNKNOWN, label: "来源未知" }),
  ]);
  const FOLLOWER_SOURCE_CATEGORY_KEYS = Object.freeze(
    FOLLOWER_SOURCE_CATEGORIES.map((category) => category.key)
  );
  const FOLLOWER_SOURCE_RECOMMENDATION_ALIASES = Object.freeze([
    "兴趣推荐",
    "微博推荐",
    "好友推荐",
  ]);
  const FOLLOWER_SOURCE_PROFILE_ALIASES = Object.freeze([
    "个人主页",
    "主页",
    "他人主页",
  ]);
  const FOLLOWER_SOURCE_SEARCH_ALIASES = Object.freeze([
    "搜索",
    "微博搜索",
    "搜索结果",
  ]);

  function followerSourceCategoryLabel(key) {
    const category = FOLLOWER_SOURCE_CATEGORIES.find(
      (candidate) => candidate.key === key
    );
    return category ? category.label : key;
  }

  function classifyFollowerSource(sourceText) {
    const value = typeof sourceText === "string" ? sourceText.trim() : "";
    if (value === "") return FOLLOWER_SOURCE_UNKNOWN;
    if (
      FOLLOWER_SOURCE_RECOMMENDATION_ALIASES.includes(value) ||
      value.endsWith("推荐")
    ) {
      return "RECOMMENDATION";
    }
    if (FOLLOWER_SOURCE_PROFILE_ALIASES.includes(value)) return "PROFILE";
    if (
      FOLLOWER_SOURCE_SEARCH_ALIASES.includes(value) ||
      value.endsWith("搜索")
    ) {
      return "SEARCH";
    }
    return "OTHER";
  }

  function normalizeHygieneSourceCategories(raw) {
    if (!Array.isArray(raw)) return [];
    const selected = [];
    for (const key of FOLLOWER_SOURCE_CATEGORY_KEYS) {
      if (raw.includes(key)) selected.push(key);
    }
    return selected;
  }

  function normalizeHygieneFilters(raw) {
    const query = typeof raw.query === "string" ? raw.query.trim() : "";
    const noteMode =
      raw.noteMode === "WITH_NOTE" || raw.noteMode === "WITHOUT_NOTE"
        ? raw.noteMode
        : "ALL";
    const noteTag = typeof raw.noteTag === "string" ? raw.noteTag.trim() : "";
    const statusesMax = normalizeHygieneThreshold(raw.statusesMax);
    const statusesMin = normalizeHygieneThreshold(raw.statusesMin);
    const followersMax = normalizeHygieneThreshold(raw.followersMax);
    const followersMin = normalizeHygieneThreshold(raw.followersMin);
    const friendsMax = normalizeHygieneThreshold(raw.friendsMax);
    const createdAfter = normalizeHygieneDate(raw.createdAfter);
    const createdBefore = normalizeHygieneDate(raw.createdBefore);
    const filters = {
      mode: raw.mode === "ANY" ? "ANY" : "ALL",
      query,
      noteMode,
      noteTag,
      ownerNotFollowing: raw.ownerNotFollowing === true,
      statusesMax,
      statusesMin,
      followersMax,
      followersMin,
      friendsMax,
      createdAfter,
      createdBefore,
      unverified: raw.unverified === true,
      // The whole source group is one criterion: the selected categories are
      // OR-ed with each other, and that single outcome then takes part in the
      // global ALL/ANY combination.
      sourceCategories: normalizeHygieneSourceCategories(raw.sourceCategories),
    };
    filters.activeCount =
      Number(filters.query !== "") +
      Number(filters.noteMode !== "ALL") +
      Number(filters.noteTag !== "") +
      Number(filters.ownerNotFollowing) +
      Number(filters.statusesMax !== null) +
      Number(filters.statusesMin !== null) +
      Number(filters.followersMax !== null) +
      Number(filters.followersMin !== null) +
      Number(filters.friendsMax !== null) +
      Number(filters.createdAfter !== null) +
      Number(filters.createdBefore !== null) +
      Number(filters.unverified) +
      Number(filters.sourceCategories.length > 0);
    return filters;
  }

  function followerCreatedDate(record) {
    if (typeof record.createdAt !== "string") return null;
    const timestamp = Date.parse(record.createdAt);
    if (!Number.isFinite(timestamp)) return null;
    return formatDate(timestamp);
  }

  function getHygieneMatchReasons(record, filters, notesByUid = null) {
    const reasons = [];
    const noteRecord =
      notesByUid !== null && hasOwn(notesByUid, record.uid)
        ? notesByUid[record.uid]
        : null;
    if (filters.query !== "") {
      const needle = filters.query.toLowerCase();
      const category = classifyFollowerSource(record.sourceText);
      const haystack = [
        record.screenName || "",
        record.uid || "",
        record.sourceText || "",
        followerSourceCategoryLabel(category),
      ]
        .join("\n")
        .toLowerCase();
      const noteMatched =
        noteRecord !== null && friendNoteMatchesSearchText(noteRecord, needle);
      if (haystack.includes(needle) || noteMatched) {
        reasons.push("关键词匹配 " + filters.query);
      }
    }
    if (filters.noteMode === "WITH_NOTE" && noteRecord !== null) {
      reasons.push("有友人档案");
    } else if (
      filters.noteMode === "WITHOUT_NOTE" &&
      notesByUid !== null &&
      noteRecord === null
    ) {
      reasons.push("无友人档案");
    }
    if (
      filters.noteTag !== "" &&
      noteRecord !== null &&
      Array.isArray(noteRecord.tags) &&
      noteRecord.tags.includes(filters.noteTag)
    ) {
      reasons.push("友人标签 " + filters.noteTag);
    }
    if (filters.ownerNotFollowing && record.ownerFollowing === false) {
      reasons.push("未关注 TA");
    }
    if (
      filters.statusesMax !== null &&
      record.statusesCount !== null &&
      record.statusesCount <= filters.statusesMax
    ) {
      reasons.push("API显示公开微博数 ≤ " + String(filters.statusesMax));
    }
    if (
      filters.statusesMin !== null &&
      record.statusesCount !== null &&
      record.statusesCount >= filters.statusesMin
    ) {
      reasons.push("API显示公开微博数 ≥ " + String(filters.statusesMin));
    }
    if (
      filters.followersMax !== null &&
      record.followersCount !== null &&
      record.followersCount <= filters.followersMax
    ) {
      reasons.push("API显示粉丝数 ≤ " + String(filters.followersMax));
    }
    if (
      filters.followersMin !== null &&
      record.followersCount !== null &&
      record.followersCount >= filters.followersMin
    ) {
      reasons.push("API显示粉丝数 ≥ " + String(filters.followersMin));
    }
    if (
      filters.friendsMax !== null &&
      record.friendsCount !== null &&
      record.friendsCount <= filters.friendsMax
    ) {
      reasons.push("API显示关注数 ≤ " + String(filters.friendsMax));
    }
    const createdDate = followerCreatedDate(record);
    if (
      filters.createdAfter !== null &&
      createdDate !== null &&
      createdDate > filters.createdAfter
    ) {
      reasons.push("注册时间晚于 " + filters.createdAfter);
    }
    if (
      filters.createdBefore !== null &&
      createdDate !== null &&
      createdDate < filters.createdBefore
    ) {
      reasons.push("注册时间早于 " + filters.createdBefore);
    }
    if (filters.unverified && record.verified === false) {
      reasons.push("API显示为未认证");
    }
    if (filters.sourceCategories.length > 0) {
      const category = classifyFollowerSource(record.sourceText);
      if (filters.sourceCategories.includes(category)) {
        // Exactly one reason for the whole group, so ALL keeps counting one
        // criterion per selected condition.
        reasons.push(
          category === FOLLOWER_SOURCE_UNKNOWN
            ? "来源未知"
            : "来源 " + followerSourceCategoryLabel(category)
        );
      }
    }
    return reasons;
  }

  function recordMatchesHygieneFilters(record, filters, notesByUid = null) {
    if (filters.activeCount === 0) return false;
    const reasons = getHygieneMatchReasons(record, filters, notesByUid);
    return filters.mode === "ANY"
      ? reasons.length > 0
      : reasons.length === filters.activeCount;
  }

  function filterFollowerSnapshot(snapshot, rawFilters, notesByUid = null) {
    const filters = normalizeHygieneFilters(rawFilters);
    if (filters.activeCount === 0) {
      return { filters, matches: [] };
    }
    const matches = [];
    for (const record of snapshot.records) {
      const reasons = getHygieneMatchReasons(record, filters, notesByUid);
      const matched =
        filters.mode === "ANY"
          ? reasons.length > 0
          : reasons.length === filters.activeCount;
      if (matched) matches.push({ record, reasons });
    }
    return { filters, matches };
  }

  function paginateFollowerHygieneMatches(matches, requestedPage) {
    const totalResults = matches.length;
    const totalPages =
      totalResults === 0
        ? 0
        : Math.ceil(totalResults / FOLLOWER_HYGIENE_PAGE_SIZE);
    const normalizedRequestedPage =
      Number.isSafeInteger(requestedPage) && requestedPage > 0
        ? requestedPage
        : 1;
    const page =
      totalPages === 0
        ? 1
        : Math.min(normalizedRequestedPage, totalPages);
    const start = (page - 1) * FOLLOWER_HYGIENE_PAGE_SIZE;
    return {
      totalResults,
      totalPages,
      page,
      records:
        totalPages === 0
          ? []
          : matches.slice(start, start + FOLLOWER_HYGIENE_PAGE_SIZE),
      hasPrevious: totalPages > 0 && page > 1,
      hasNext: totalPages > 0 && page < totalPages,
    };
  }

  function hygieneFact(value, formatter) {
    if (value === null || typeof value === "undefined") return "未知";
    return typeof formatter === "function" ? formatter(value) : String(value);
  }

  // Same facts as before, one wrapping line. Unknown stays unknown: a missing
  // count is never rendered as 0 and a missing flag is never rendered as false.
  function hygieneFactLine(record) {
    return [
      "公开微博 " + hygieneFact(record.statusesCount),
      "粉丝 " + hygieneFact(record.followersCount),
      "关注 " + hygieneFact(record.friendsCount),
      "注册 " +
        hygieneFact(record.createdAt, (value) => formatDate(value)),
      "认证 " +
        hygieneFact(record.verified, (value) => (value ? "是" : "否")),
      "来源 " +
        hygieneFact(record.sourceText === "" ? null : record.sourceText),
    ].join(" · ");
  }

  function readWeiboXsrfToken() {
    try {
      const match = document.cookie.match(
        /(?:^|;\s*)XSRF-TOKEN=([^;]*)/
      );
      if (!match) return null;
      const token = decodeURIComponent(match[1]);
      return token !== "" ? token : null;
    } catch (_) {
      return null;
    }
  }

  function normalizeWeiboVersionHeader(value) {
    if (typeof value !== "string" && typeof value !== "number") return null;
    const normalized = String(value).trim();
    return normalized === "" ? null : normalized;
  }

  function resolveFollowerRemovalSecurityContext() {
    const xsrfToken = readWeiboXsrfToken();
    let clientVersion = null;
    let serverVersion = null;
    try {
      if (typeof unsafeWindow !== "undefined" && unsafeWindow.$VERSION) {
        clientVersion = normalizeWeiboVersionHeader(
          unsafeWindow.$VERSION.CLIENT
        );
        serverVersion = normalizeWeiboVersionHeader(
          unsafeWindow.$VERSION.SERVER
        );
      }
    } catch (_) {
      // Missing page-realm version metadata prevents the write.
    }
    if (
      xsrfToken === null ||
      clientVersion === null ||
      serverVersion === null
    ) {
      return {
        ok: false,
        failureKind: "REMOVAL_SECURITY_CONTEXT_UNAVAILABLE",
        requestSent: false,
      };
    }
    return { ok: true, xsrfToken, clientVersion, serverVersion };
  }

  function removalNoteUnchanged(ownerUid, uid, reviewedNotes) {
    const current = loadFriendNotesState(ownerUid);
    if (!current.ok || reviewedNotes === null) return !current.ok && reviewedNotes === null;
    // Check only the target. With the snapshot pinned, its note is the
    // remaining input to both the active filters and the protection warning.
    return friendNoteRecordToken(current.state.notes[uid] || null) ===
      friendNoteRecordToken(reviewedNotes[uid] || null);
  }

  async function removeSingleFollower(record, baseline, reviewedNotes, cancelSignal) {
    const uid = record.uid;
    const canonicalUid = normalizeStableUid(uid);
    if (canonicalUid === null || canonicalUid !== uid) {
      return {
        ok: false,
        failureKind: "REMOVAL_INVALID_UID",
        requestSent: false,
      };
    }
    const { ownerUid, latestSnapshot } = baseline.state;
    // A new snapshot must not clear the reservation while the POST is in
    // flight. The pacing delay between requests holds no storage/task lock.
    const result = await withRelationshipTaskLock(ownerUid, () =>
      removeFollowerUnderLock(record, baseline, reviewedNotes, cancelSignal)
    );
    if (result.failureKind === "UPDATE_ALREADY_RUNNING") {
      const pending = readFollowerRemovalGuard(ownerUid, latestSnapshot.capturedAt);
      return {
        ok: false, requestSent: false,
        failureKind: pending?.uids.has(uid) ? "REMOVAL_ALREADY_PENDING" : "REMOVAL_TASK_BUSY",
      };
    }
    if (result.failureKind === "ACCOUNT_CHANGED_DURING_SCAN") {
      return { ...result, failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL", requestSent: false };
    }
    return result;
  }

  async function removeFollowerUnderLock(record, baseline, reviewedNotes, cancelSignal) {
    const uid = record.uid;
    if (cancelSignal?.aborted) return { ok: false, failureKind: "REMOVAL_STOPPED", requestSent: false };
    const reserved = await setFollowerRemovalGuard(baseline, uid, true);
    if (!reserved.ok) {
      return {
        ok: false,
        failureKind: reserved.failureKind || "REMOVAL_GUARD_UNAVAILABLE",
        requestSent: false,
      };
    }
    // Check each item after the lock wait. A stop may cancel this read, but
    // must never abort a POST whose outcome would then be unknown.
    const session = cancelSignal?.aborted
      ? null
      : await verifySessionOwner(baseline.state.ownerUid, cancelSignal);
    let result;
    try {
      if (cancelSignal?.aborted) {
        result = { ok: false, failureKind: "REMOVAL_STOPPED", requestSent: false };
      } else if (!session.ok) {
        result = {
          ok: false, requestSent: false,
          failureKind: session.failureKind === "ACCOUNT_CHANGED_DURING_SCAN"
            ? session.failureKind : "SESSION_UNVERIFIED",
        };
      } else if (!removalNoteUnchanged(baseline.state.ownerUid, uid, reviewedNotes)) {
        result = { ok: false, failureKind: "REMOVAL_NOTE_CHANGED", requestSent: false };
      } else {
        result = await requestFollowerRemoval(uid, baseline.state);
      }
    } catch (error) {
      return {
        ok: false,
        failureKind: "REMOVAL_NETWORK_OUTCOME_UNKNOWN",
        requestSent: true,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    if (!result.ok && followerRemovalOutcomeIsUncertain(result)) return result;
    if (result.ok && !(await appendFollowerRemovalLog(baseline.state.ownerUid, record))) {
      result.logFailed = true;
    }
    if (result.confirmationFailed) return { ...result, guardReleaseFailed: true };
    const cleared = await setFollowerRemovalGuard(baseline, uid, false);
    return cleared.ok ? result : { ...result, guardReleaseFailed: true };
  }

  async function requestFollowerRemoval(canonicalUid, { ownerUid: expectedOwnerUid, latestSnapshot }) {
    const ownerBefore = determineCurrentUid();
    if (!ownerBefore.ok || ownerBefore.uid !== expectedOwnerUid) {
      return {
        ok: false,
        failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL",
        requestSent: false,
      };
    }
    const security = resolveFollowerRemovalSecurityContext();
    if (!security.ok) return security;

    const body = new URLSearchParams();
    body.set("uid", canonicalUid);
    let response;
    try {
      response = await fetch(
        new URL(FOLLOWER_REMOVE_ENDPOINT, location.origin).href,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "X-Requested-With": "XMLHttpRequest",
            "X-XSRF-TOKEN": security.xsrfToken,
            "client-version": security.clientVersion,
            "server-version": security.serverVersion,
          },
          body,
          cache: "no-store",
          redirect: "error",
        }
      );
    } catch (error) {
      return {
        ok: false,
        failureKind: "REMOVAL_NETWORK_OUTCOME_UNKNOWN",
        requestSent: true,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }

    const contentType = response.headers.get("content-type") || "";
    let responseBody;
    try {
      responseBody = await response.text();
    } catch (error) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
    if (response.status !== 200 || !response.ok) {
      return {
        ok: false,
        failureKind: "REMOVAL_HTTP_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (
      !/(?:application|text)\/[^;]*json/i.test(contentType) ||
      looksLikeHtml(contentType, responseBody)
    ) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    let data;
    try {
      data = JSON.parse(responseBody);
    } catch (_) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (!isPlainObject(data) || !hasOwn(data, "ok")) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (typeof data.ok !== "number" || !Number.isFinite(data.ok)) {
      return {
        ok: false,
        failureKind: "REMOVAL_RESPONSE_OUTCOME_UNKNOWN",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    if (data.ok <= 0) {
      return {
        ok: false,
        failureKind: "REMOVAL_API_FAILURE",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    const ownerAfter = determineCurrentUid();
    if (!ownerAfter.ok || ownerAfter.uid !== expectedOwnerUid) {
      return {
        ok: false,
        failureKind: "ACCOUNT_CHANGED_DURING_REMOVAL",
        requestSent: true,
        httpStatus: response.status,
      };
    }
    // Direct evidence: this exact UID was sent, Weibo answered with a validated
    // numeric ok > 0, and the owner never changed. Recorded here so both the
    // single and the batch path share one definition of "confirmed success".
    // Keep the reservation if local reconciliation cannot be verified.
    const confirmed = await recordConfirmedFollowerRemoval(
      expectedOwnerUid,
      canonicalUid,
      Date.now(),
      Date.parse(latestSnapshot.capturedAt)
    );
    return {
      ok: true,
      confirmationFailed: !confirmed.ok,
      requestSent: true,
      httpStatus: response.status,
    };
  }

  function buildHygieneCheckbox(text) {
    const label = createElement("label", null, "wfr-hygiene-check");
    const input = createElement("input");
    input.type = "checkbox";
    label.append(input, createElement("span", text));
    return { label, input };
  }

  // Order of the filtered results. It decides which accounts "fill" takes
  // first, so unknown values always sort last instead of counting as zero.
  const FOLLOWER_HYGIENE_SORTS = Object.freeze([
    ["SNAPSHOT", "快照顺序"],
    ["FOLLOWERS_ASC", "粉丝数从少到多"],
    ["FOLLOWERS_DESC", "粉丝数从多到少"],
    ["STATUSES_ASC", "公开微博数从少到多"],
    ["STATUSES_DESC", "公开微博数从多到少"],
    ["CREATED_DESC", "注册时间从新到旧"],
    ["CREATED_ASC", "注册时间从旧到新"],
  ]);

  function sortHygieneMatches(matches, sort) {
    let key = null;
    if (sort === "FOLLOWERS_ASC") key = (record) => record.followersCount;
    else if (sort === "FOLLOWERS_DESC") {
      key = (record) =>
        record.followersCount === null ? null : -record.followersCount;
    } else if (sort === "STATUSES_ASC") key = (record) => record.statusesCount;
    else if (sort === "STATUSES_DESC") {
      key = (record) =>
        record.statusesCount === null ? null : -record.statusesCount;
    } else if (sort === "CREATED_ASC" || sort === "CREATED_DESC") {
      const sign = sort === "CREATED_ASC" ? 1 : -1;
      key = (record) =>
        record.createdAt === null ? null : sign * Date.parse(record.createdAt);
    }
    if (key === null) return matches;
    return matches
      .map((match, index) => ({ match, index, value: key(match.record) }))
      .sort((left, right) => {
        if (left.value === null || right.value === null) {
          if (left.value === right.value) return left.index - right.index;
          return left.value === null ? 1 : -1;
        }
        return left.value - right.value || left.index - right.index;
      })
      .map((entry) => entry.match);
  }

  // A local record of the accounts this Toolkit removed. Removal cannot be
  // undone, so this is the only place to look up afterwards who went and when.
  // Backup v4 includes the most recent entries stored for this account.
  const FOLLOWER_REMOVAL_LOG_PREFIX = "weiboToolkit.followerRemovalLog.v1.";
  const FOLLOWER_REMOVAL_LOG_LIMIT = 5000;

  function followerRemovalLogStorageKey(ownerUid) {
    return FOLLOWER_REMOVAL_LOG_PREFIX + ownerUid;
  }

  async function withFollowerRemovalLogLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      "weibo-toolkit-follower-removal-log-" + ownerUid,
      transaction
    );
  }

  function isValidFollowerRemovalLogEntry(entry) {
    return Boolean(
      isPlainObject(entry) &&
        typeof entry.uid === "string" &&
        normalizeStableUid(entry.uid) === entry.uid &&
        (entry.screenName === null || typeof entry.screenName === "string") &&
        typeof entry.removedAt === "string" &&
        Number.isFinite(Date.parse(entry.removedAt))
    );
  }

  function isValidFollowerRemovalLogState(value, expectedOwnerUid) {
    return Boolean(
      isPlainObject(value) &&
        value.schemaVersion === 1 &&
        value.ownerUid === expectedOwnerUid &&
        Array.isArray(value.entries) &&
        value.entries.length <= FOLLOWER_REMOVAL_LOG_LIMIT &&
        value.entries.every(isValidFollowerRemovalLogEntry)
    );
  }

  function loadFollowerRemovalLogForBackup(ownerUid) {
    try {
      const raw = GM_getValue(followerRemovalLogStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") {
        return { ok: true, state: null, raw: null };
      }
      if (typeof raw !== "string") {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
        };
      }
      const parsed = JSON.parse(raw);
      if (!isValidFollowerRemovalLogState(parsed, ownerUid)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
        };
      }
      return { ok: true, state: parsed, raw };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FOLLOWER_REMOVAL_LOG_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // An unreadable log is reported as such. It is never treated as empty: the
  // next removal would then replace whatever is stored with a one-line log.
  function loadFollowerRemovalLog(ownerUid) {
    try {
      const raw = GM_getValue(followerRemovalLogStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") return { ok: true, entries: [] };
      if (typeof raw !== "string") return { ok: false };
      const parsed = JSON.parse(raw);
      if (
        !isPlainObject(parsed) ||
        parsed.schemaVersion !== 1 ||
        parsed.ownerUid !== ownerUid ||
        !Array.isArray(parsed.entries) ||
        !parsed.entries.every(isValidFollowerRemovalLogEntry)
      ) {
        return { ok: false };
      }
      return { ok: true, entries: parsed.entries };
    } catch (_) {
      return { ok: false };
    }
  }

  // Appends one confirmed removal. Tabs may remove at the same time, so the
  // stored list is read and written inside one lock. A failure here never
  // changes the outcome of the removal itself; it only means no log line.
  async function appendFollowerRemovalLog(ownerUid, record) {
    const entry = {
      uid: record.uid,
      screenName: typeof record.screenName === "string" ? record.screenName : null,
      removedAt: new Date().toISOString(),
    };
    if (!isValidFollowerRemovalLogEntry(entry)) return false;
    const result = await withExclusiveStateLock(
      "weibo-toolkit-follower-removal-log-" + ownerUid,
      async () => {
        const loaded = loadFollowerRemovalLog(ownerUid);
        if (!loaded.ok) return false;
        const entries = [...loaded.entries, entry].slice(-FOLLOWER_REMOVAL_LOG_LIMIT);
        const serialized = JSON.stringify({ schemaVersion: 1, ownerUid, entries });
        const key = FOLLOWER_REMOVAL_LOG_PREFIX + ownerUid;
        GM_setValue(key, serialized);
        return GM_getValue(key, null) === serialized;
      }
    );
    return result === true;
  }

  function buildFollowerRemovalLogCsv(entries) {
    const rows = [
      ["移除时间", "UID", "昵称"],
      ...entries.map((entry) => [entry.removedAt, entry.uid, entry.screenName || ""]),
    ];
    const body = rows.map((row) => row.map(csvField).join(",")).join("\r\n");
    return `${UTF8_BOM}${body}\r\n`;
  }

  const FOLLOWER_REMOVAL_LOG_PAGE_SIZE = 100;

  function showFollowerRemovalLog(viewState) {
    const owner = determineCurrentUid();
    if (!owner.ok) {
      showFollowerFailure(owner);
      return;
    }
    if (isPlainObject(viewState) && viewState.ownerUid !== owner.uid) return showToolkitHome();
    if (deferRelationshipView(owner.uid, () => showFollowerRemovalLog(viewState))) return;
    const view = isPlainObject(viewState)
      ? {
          query: typeof viewState.query === "string" ? viewState.query : "",
          shown:
            typeof viewState.shown === "number" &&
            Number.isFinite(viewState.shown) &&
            viewState.shown >= FOLLOWER_REMOVAL_LOG_PAGE_SIZE
              ? viewState.shown
              : FOLLOWER_REMOVAL_LOG_PAGE_SIZE,
          scrollTop:
            typeof viewState.scrollTop === "number" &&
            Number.isFinite(viewState.scrollTop)
              ? viewState.scrollTop
              : 0,
          onBack:
            typeof viewState.onBack === "function"
              ? viewState.onBack
              : showFollowerHygiene,
        }
      : {
          query: "",
          shown: FOLLOWER_REMOVAL_LOG_PAGE_SIZE,
          scrollTop: 0,
          onBack: showFollowerHygiene,
        };
    const body = showPanel("移除记录", ownerBackAction(owner.uid, view.onBack));
    watchRelationshipPanel(body, owner.uid, () => showFollowerRemovalLog({ ...view, ownerUid: owner.uid }), true);
    body.append(
      createElement(
        "p",
        "只记录通过 Toolkit 成功移除的粉丝，保存在当前浏览器，并随完整备份导出。最多保留最近 " +
          String(FOLLOWER_REMOVAL_LOG_LIMIT) +
          " 条。",
        "wfr-muted"
      )
    );
    const loaded = loadFollowerRemovalLog(owner.uid);
    if (!loaded.ok) {
      body.append(createElement("p", "移除记录无法读取。", "wfr-error"));
      return;
    }
    const newestFirst = loaded.entries.slice().reverse();
    addLine(body, "记录数", newestFirst.length);
    if (newestFirst.length === 0) {
      body.append(createElement("p", "还没有移除记录。", "wfr-muted wfr-empty"));
      return;
    }
    const actions = createElement("div", null, "wfr-actions");
    const exportButton = createElement("button", null, "wfr-button");
    exportButton.type = "button";
    const exportStatus = createElement("p", "", "wfr-muted wfr-hygiene-preset-status");
    exportStatus.setAttribute("role", "status");
    exportStatus.setAttribute("aria-live", "polite");
    exportButton.addEventListener("click", () => {
      if (!canExportList(owner.uid, exportStatus)) return;
      try {
        downloadFile(
          buildFollowerRemovalLogCsv(matching),
          "weibo-toolkit-removed-followers-" + owner.uid + ".csv",
          "text/csv;charset=utf-8"
        );
        exportStatus.textContent = "已请求浏览器下载。文件是明文，包含账号昵称和 UID。";
      } catch (_) {
        exportStatus.textContent = "导出未能完成。";
      }
    });
    actions.append(exportButton);

    const search = createElement("input", null, "wfr-search");
    search.type = "search";
    search.placeholder = "搜索昵称或 UID";
    search.setAttribute("aria-label", "搜索移除记录");
    search.value = view.query;
    const summary = createElement("p", "", "wfr-muted");
    summary.setAttribute("role", "status");
    summary.setAttribute("aria-live", "polite");
    const list = createElement("div", null, "wfr-event-list");
    const moreActions = createElement("div", null, "wfr-actions");
    const moreButton = createElement("button", "加载更多", "wfr-button");
    moreButton.type = "button";
    moreActions.append(moreButton);
    body.append(search, summary, actions, exportStatus, list, moreActions);

    const notesLoaded = loadFriendNotesState(owner.uid);
    const notedUids = notesLoaded.ok ? notesLoaded.state.notes : null;
    let matching = newestFirst;
    let shown = 0;
    watchRelationshipPanel(body, owner.uid, () => showFollowerRemovalLog({
      ...view, ownerUid: owner.uid, query: search.value, shown, scrollTop: body.scrollTop,
    }), true);
    function renderMore(batchSize = FOLLOWER_REMOVAL_LOG_PAGE_SIZE) {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      const next = matching.slice(shown, shown + batchSize);
      for (const entry of next) {
        const item = createElement("article", null, "wfr-event");
        item.append(createElement("h3", entry.screenName || "未知"));
        addLine(item, "时间", formatTime(entry.removedAt));
        addLine(item, "UID", entry.uid);
        const cardActions = createElement("div", null, "wfr-actions");
        cardActions.append(createFriendNoteProfileLink(entry.uid));
        if (notedUids !== null) {
          const noteButton = createElement(
            "button",
            hasOwn(notedUids, entry.uid) ? "友人档案" : "写档案",
            "wfr-button"
          );
          noteButton.type = "button";
          noteButton.addEventListener("click", () => {
            const savedView = {
              ownerUid: owner.uid,
              query: String(search.value || ""),
              shown: Math.max(FOLLOWER_REMOVAL_LOG_PAGE_SIZE, shown),
              scrollTop: Number(body.scrollTop) || 0,
              onBack: view.onBack,
            };
            showFriendNoteDetail(owner.uid, entry.uid, null, () =>
              showFollowerRemovalLog(savedView)
            );
          });
          cardActions.append(noteButton);
        }
        item.append(cardActions);
        list.append(item);
      }
      shown += next.length;
      const remaining = matching.length - shown;
      moreActions.hidden = remaining <= 0;
      moreButton.textContent = "加载更多（还有 " + String(remaining) + " 条）";
    }
    function renderList(initialLimit = FOLLOWER_REMOVAL_LOG_PAGE_SIZE) {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      clearNode(list);
      const needle = String(search.value || "").trim().toLowerCase();
      matching =
        needle === ""
          ? newestFirst
          : newestFirst.filter(
              (entry) =>
                entry.uid.includes(needle) ||
                (entry.screenName || "").toLowerCase().includes(needle)
            );
      shown = 0;
      exportStatus.textContent = "";
      exportButton.disabled = matching.length === 0;
      exportButton.textContent = needle === ""
        ? `导出全部 ${matching.length} 条（CSV）`
        : `导出匹配的 ${matching.length} 条（CSV）`;
      summary.textContent =
        needle === ""
          ? "共 " + String(newestFirst.length) + " 条移除记录"
          : "共 " +
            String(newestFirst.length) +
            " 条移除记录，匹配 " +
            String(matching.length) +
            " 条";
      if (matching.length === 0) {
        list.append(createElement("p", "没有匹配的记录。", "wfr-muted wfr-empty"));
        moreActions.hidden = true;
        return;
      }
      renderMore(initialLimit);
    }
    onCommittedInput(search, () => renderList());
    bindLoadMore(moreButton, list, renderMore, "a");
    renderList(view.shown);
    if (view.scrollTop > 0) body.scrollTop = view.scrollTop;
  }

  // Backup v4 covers saved filter sets per account. Every stored set goes
  // through normalizeHygieneFilters again.
  const FOLLOWER_HYGIENE_PRESETS_PREFIX =
    "weiboToolkit.followerHygienePresets.v1.";
  const FOLLOWER_HYGIENE_PRESET_LIMIT = 8;
  const FOLLOWER_HYGIENE_PRESET_NAME_MAX = 20;

  function hygienePresetFilters(raw) {
    const filters = normalizeHygieneFilters(isPlainObject(raw) ? raw : {});
    delete filters.activeCount;
    return filters;
  }

  function validPresetBounds(filters) {
    return isPlainObject(filters) &&
      ["statusesMax", "statusesMin", "followersMax", "followersMin", "friendsMax"].every((key) => {
        const value = filters[key];
        return value == null || value === "" || normalizeHygieneThreshold(value) !== null;
      }) &&
      ["createdAfter", "createdBefore"].every((key) => {
        const value = filters[key];
        return value == null || value === "" || normalizeHygieneDate(value) !== null;
      });
  }

  function loadHygienePresets(ownerUid) {
    try {
      const raw = GM_getValue(FOLLOWER_HYGIENE_PRESETS_PREFIX + ownerUid, null);
      if (typeof raw !== "string") return [];
      const parsed = JSON.parse(raw);
      if (!isPlainObject(parsed) || !Array.isArray(parsed.presets)) return [];
      const presets = [];
      for (const entry of parsed.presets) {
        if (
          !isPlainObject(entry) ||
          typeof entry.name !== "string" ||
          entry.name.trim() === "" ||
          entry.name.length > FOLLOWER_HYGIENE_PRESET_NAME_MAX ||
          presets.some((preset) => preset.name === entry.name)
        ) {
          continue;
        }
        presets.push({
          name: entry.name,
          filters: hygienePresetFilters(entry.filters),
          invalidBounds: !validPresetBounds(entry.filters),
        });
        if (presets.length >= FOLLOWER_HYGIENE_PRESET_LIMIT) break;
      }
      return presets;
    } catch (_) {
      return [];
    }
  }

  // Two tabs may edit the list. Every change is one read-modify-write of the
  // stored list under this lock, so a tab never writes back the list it read
  // when its panel was opened. Returns null when no lock can be had.
  async function withHygienePresetsLock(ownerUid, transaction) {
    const result = await withExclusiveStateLock(
      "weibo-toolkit-follower-hygiene-presets-" + ownerUid,
      transaction
    );
    if (
      isPlainObject(result) &&
      result.ok === false &&
      result.failureKind === "STATE_LOCK_UNAVAILABLE"
    ) {
      return null;
    }
    return result;
  }

  function saveHygienePresets(ownerUid, presets) {
    try {
      const serialized = JSON.stringify({ schemaVersion: 1, presets });
      const key = FOLLOWER_HYGIENE_PRESETS_PREFIX + ownerUid;
      GM_setValue(key, serialized);
      return GM_getValue(key, null) === serialized;
    } catch (_) {
      return false;
    }
  }

  function followerHygienePresetsStorageKey(ownerUid) {
    return FOLLOWER_HYGIENE_PRESETS_PREFIX + ownerUid;
  }

  function isValidFollowerHygienePresetsState(value) {
    if (
      !isPlainObject(value) ||
      value.schemaVersion !== 1 ||
      !Array.isArray(value.presets) ||
      value.presets.length > FOLLOWER_HYGIENE_PRESET_LIMIT
    ) {
      return false;
    }
    const seenNames = new Set();
    for (const entry of value.presets) {
      if (
        !isPlainObject(entry) ||
        typeof entry.name !== "string" ||
        entry.name.trim() === "" ||
        entry.name.length > FOLLOWER_HYGIENE_PRESET_NAME_MAX ||
        seenNames.has(entry.name) ||
        !validPresetBounds(entry.filters)
      ) {
        return false;
      }
      seenNames.add(entry.name);
    }
    return true;
  }

  function normalizeFollowerHygienePresetsState(value) {
    return {
      schemaVersion: 1,
      presets: value.presets.map((entry) => ({
        name: entry.name,
        filters: hygienePresetFilters(entry.filters),
      })),
    };
  }

  function loadFollowerHygienePresetsForBackup(ownerUid) {
    try {
      const raw = GM_getValue(followerHygienePresetsStorageKey(ownerUid), null);
      if (raw === null || typeof raw === "undefined") {
        return { ok: true, state: null, raw: null };
      }
      if (typeof raw !== "string") {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
        };
      }
      const parsed = JSON.parse(raw);
      if (!isValidFollowerHygienePresetsState(parsed)) {
        return {
          ok: false,
          failureKind: "STORAGE_ERROR",
          reason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
        };
      }
      return {
        ok: true,
        state: normalizeFollowerHygienePresetsState(parsed),
        raw,
      };
    } catch (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "FOLLOWER_HYGIENE_PRESETS_UNREADABLE",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  function buildHygieneValueInput(labelText, type, placeholder) {
    const label = createElement("label", null, "wfr-hygiene-control");
    label.append(createElement("span", labelText));
    const input = createElement("input", null, "wfr-hygiene-input");
    input.type = type;
    if (type === "number") {
      input.min = "0";
      input.step = "1";
    }
    if (placeholder) input.placeholder = placeholder;
    label.append(input);
    return { label, input };
  }

  function followerRemovalResultMessage(result) {
    if (result.failureKind === "REMOVAL_NOTE_CHANGED") {
      return "友人档案已变化或读取状态改变，未发送请求。请重新核对。";
    }
    if (result.failureKind === "REMOVAL_ALREADY_CONFIRMED") {
      return "此账号在其他页面已移除，未重复发送请求。";
    }
    if (result.failureKind === "REMOVAL_TASK_BUSY") {
      return "其他标签页正在更新、恢复或移除粉丝，未发送请求。请稍后重新核对。";
    }
    if (result.failureKind === "REMOVAL_ALREADY_PENDING") {
      return "此账号已有移除请求在等待确认。请先在微博中核实，再更新粉丝快照。";
    }
    if (result.failureKind === "REMOVAL_SNAPSHOT_CHANGED") {
      return "无法确认粉丝快照仍是原来的版本，未执行移除。请重新打开粉丝体检。";
    }
    if (result.failureKind === "REMOVAL_GUARD_UNAVAILABLE" || result.failureKind === "STATE_LOCK_UNAVAILABLE") {
      return "无法安全地保存移除保护记录，未发送请求。请检查本地存储后重试。";
    }
    if (
      result.failureKind === "REMOVAL_SECURITY_CONTEXT_UNAVAILABLE" ||
      result.failureKind === "REMOVAL_INVALID_UID"
    ) {
      return "无法取得当前微博请求所需的安全信息，未执行移除。";
    }
    if (
      result.failureKind === "ACCOUNT_CHANGED_DURING_REMOVAL" &&
      result.requestSent === false
    ) {
      return "当前登录账号已变化，未执行移除。请刷新微博后重新核对。";
    }
    if (result.failureKind === "SESSION_UNVERIFIED") {
      return "无法核实当前登录账号，未执行移除。请刷新微博并确认登录后重试。";
    }
    if (result.failureKind === "REMOVAL_API_FAILURE") {
      return "移除未成功，微博接口返回了失败结果。";
    }
    return "请求结果无法确认。没有自动重试，请先在微博中确认当前状态。";
  }

  function followerRemovalOutcomeIsUncertain(result) {
    return Boolean(
      result.failureKind === "REMOVAL_ALREADY_PENDING" ||
      (result.requestSent === true && result.failureKind !== "REMOVAL_API_FAILURE")
    );
  }

  function reportFollowerBatchCallback(callback, value) {
    if (typeof callback !== "function") return;
    try {
      callback(value);
    } catch (_) {
      // Presentation callbacks cannot change mutation sequencing.
    }
  }

  async function runFollowerRemovalBatch(records, baseline, options) {
    const total = records.length;
    let success = 0;
    let failure = 0;
    let uncertain = 0;
    const stopped = () => ({
      outcome: "STOPPED",
      total,
      success,
      failure,
      uncertain,
      notExecuted: total - success,
      stoppedByUser: true,
    });
    for (let index = 0; index < total; index += 1) {
      if (options.cancelSignal.aborted) return stopped();
      const record = records[index];
      reportFollowerBatchCallback(options.onProgress, {
        phase: "REQUESTING",
        current: index + 1,
        total,
        record,
      });
      const result = await removeSingleFollower(record, baseline, options.reviewedNotes, options.cancelSignal);
      if (result.failureKind === "REMOVAL_STOPPED") return stopped();
      reportFollowerBatchCallback(options.onResult, { record, result });
      if (!result.ok) {
        if (result.requestSent) {
          if (followerRemovalOutcomeIsUncertain(result)) uncertain += 1;
          else failure += 1;
        }
        return {
          outcome:
            uncertain > 0 ? "UNCERTAIN_FAILURE" : "KNOWN_FAILURE",
          total,
          success,
          failure,
          uncertain,
          notExecuted: total - success - failure - uncertain,
          stoppedByUser: false,
          failedRecord: record,
          failedResult: result,
        };
      }
      success += 1;
      if (options.cancelSignal.aborted) return stopped();
      if (index < total - 1) {
        reportFollowerBatchCallback(options.onProgress, {
          phase: "WAITING",
          current: index + 1,
          total,
          record,
        });
        await cancellableDelay(FOLLOWER_BATCH_REMOVE_DELAY_MS, options.cancelSignal);
      }
    }
    return {
      outcome: "COMPLETE",
      total,
      success,
      failure,
      uncertain,
      notExecuted: 0,
      stoppedByUser: false,
    };
  }

  async function startFollowerRemovalBatch(records, baseline, options) {
    if (followerRemovalInFlight) {
      return {
        outcome: "BUSY",
        total: records.length,
        success: 0,
        failure: 0,
        uncertain: 0,
        notExecuted: records.length,
        stoppedByUser: false,
      };
    }
    if (updateRunning || followerUpdateRunning) {
      return {
        outcome: "SCAN_RUNNING",
        total: records.length,
        success: 0,
        failure: 0,
        uncertain: 0,
        notExecuted: records.length,
        stoppedByUser: false,
      };
    }
    followerRemovalInFlight = true;
    syncBeforeUnloadGuard();
    try {
      return await runFollowerRemovalBatch(records, baseline, options);
    } finally {
      followerRemovalInFlight = false;
      syncBeforeUnloadGuard();
    }
  }

  function buildFollowerHygieneCard(match, removalState) {
    const record = match.record;
    const item = createElement("article", null, "wfr-event");
    const canonicalUid = normalizeStableUid(record.uid);
    const removed = removalState.successfullyRemovedUids.has(record.uid);
    const uncertain = removalState.uncertainRemovalUids.has(record.uid);
    const batchActive =
      typeof removalState.isBatchActive === "function" &&
      removalState.isBatchActive();
    const selectionEligible =
      canonicalUid !== null &&
      canonicalUid === record.uid &&
      !removed &&
      !uncertain &&
      !batchActive &&
      !followerRemovalInFlight &&
      !removalState.scanBlocked();
    let selectionInput = null;
    let selectionLabel = null;
    if (selectionEligible) {
      selectionLabel = createElement("label", null, "wfr-hygiene-check");
      selectionInput = createElement("input");
      selectionInput.type = "checkbox";
      selectionInput.checked = removalState.selectedUids.has(record.uid);
      selectionInput.addEventListener("change", () => {
        removalState.changeSelection(
          record,
          selectionInput.checked,
          selectionInput
        );
      });
      selectionLabel.append(
        selectionInput,
        createElement("span", "选择此账号")
      );
    }
    // One identity row instead of three stacked lines: checkbox, screen name and
    // a muted UID that wraps to its own line only when the name is long.
    const head = createElement("div", null, "wfr-hygiene-head");
    if (selectionLabel !== null) head.append(selectionLabel);
    head.append(
      createElement(
        "span",
        record.screenName || "未知",
        "wfr-hygiene-name"
      ),
      createElement("span", "UID " + record.uid, "wfr-hygiene-uid")
    );
    item.append(head);
    const protectedReason =
      typeof removalState.protectedReason === "function"
        ? removalState.protectedReason(record.uid)
        : null;
    if (protectedReason !== null) {
      item.append(
        createElement(
          "p",
          "批量选择会跳过：" + protectedReason,
          "wfr-hygiene-line wfr-hygiene-protected"
        )
      );
    }
    const actions = createElement("div", null, "wfr-actions");
    actions.append(createFriendNoteProfileLink(record.uid));
    if (
      canonicalUid !== null &&
      canonicalUid === record.uid &&
      !batchActive &&
      typeof removalState.noteLabel === "function" &&
      typeof removalState.openFriendNote === "function"
    ) {
      const noteText = removalState.noteLabel(record.uid);
      if (noteText !== null) {
        const noteButton = createElement("button", noteText, "wfr-button");
        noteButton.type = "button";
        noteButton.disabled =
          followerRemovalInFlight || followerUpdateRunning || updateRunning;
        noteButton.addEventListener("click", () => {
          if (
            followerRemovalInFlight ||
            (typeof removalState.isBatchActive === "function" &&
              removalState.isBatchActive())
          ) {
            return;
          }
          removalState.openFriendNote(record.uid);
        });
        actions.append(noteButton);
      }
    }
    if (removed) {
      const removedStatus = createElement(
        "p",
        "已移除（粉丝快照尚未更新）",
        "wfr-success"
      );
      item.append(removedStatus);
      if (removalState.messages.has(record.uid)) {
        item.append(createElement("p", removalState.messages.get(record.uid), "wfr-error"));
      }
      item.append(
        createElement(
          "p",
          "移除已成功。当前粉丝快照仍是操作前的数据。",
          "wfr-muted"
        )
      );
      const refreshButton = createElement(
        "button",
        "更新粉丝快照",
        "wfr-button"
      );
      const removedButton = createElement("button", "已移除", "wfr-button");
      removedButton.type = "button";
      removedButton.disabled = true;
      refreshButton.type = "button";
      refreshButton.disabled = batchActive || followerRemovalInFlight || removalState.scanBlocked();
      refreshButton.addEventListener("click", removalState.updateSnapshot);
      actions.append(removedButton, refreshButton);
    } else if (uncertain) {
      item.append(
        createElement(
          "p",
          removalState.messages.get(record.uid) ||
            "请求结果无法确认。请先在微博中确认当前状态。",
          "wfr-error"
        )
      );
      const uncertainButton = createElement(
        "button",
        "结果待确认",
        "wfr-button"
      );
      uncertainButton.type = "button";
      uncertainButton.disabled = true;
      actions.append(uncertainButton);
    } else if (canonicalUid !== null && canonicalUid === record.uid) {
      const removeButton = createElement(
        "button",
        "移除粉丝",
        "wfr-button wfr-danger"
      );
      removeButton.type = "button";
      removeButton.disabled = batchActive || followerRemovalInFlight || removalState.scanBlocked();
      const status = createElement(
        "p",
        removalState.messages.get(record.uid) || "",
        "wfr-muted"
      );
      removeButton.addEventListener("click", () => {
        if (
          followerRemovalInFlight ||
          (typeof removalState.isBatchActive === "function" && removalState.isBatchActive())
        ) {
          status.textContent = "请等待当前移除操作完成。";
          return;
        }
        if (typeof removalState.dismissSingleConfirmation === "function") {
          removalState.dismissSingleConfirmation();
        }
        removeButton.disabled = true;
        const confirmation = createElement(
          "div",
          null,
          "wfr-removal-confirm"
        );
        confirmation.append(
          createElement("h3", "确认移除这个粉丝？"),
          createElement(
            "p",
            "账号：" + (record.screenName || record.uid),
            "wfr-row"
          ),
          createElement(
            "p",
            "这会修改真实的微博关系，移除后对方将不再是你的粉丝。",
            "wfr-muted"
          ),
          createElement(
            "p",
            "Weibo Toolkit 无法自动恢复这个操作。",
            "wfr-muted"
          )
        );
        const confirmationActions = createElement(
          "div",
          null,
          "wfr-actions"
        );
        const cancelButton = createElement("button", "取消", "wfr-button");
        const confirmButton = createElement(
          "button",
          "确认移除",
          "wfr-button wfr-danger"
        );
        cancelButton.type = "button";
        confirmButton.type = "button";
        const dismissThisConfirmation = () => {
          if (confirmation.parentNode) {
            confirmation.parentNode.removeChild(confirmation);
          }
          removeButton.disabled = false;
        };
        if (typeof removalState.trackSingleConfirmation === "function") {
          removalState.trackSingleConfirmation(dismissThisConfirmation);
        }
        cancelButton.addEventListener("click", () => {
          dismissThisConfirmation();
          if (typeof removalState.clearSingleConfirmation === "function") {
            removalState.clearSingleConfirmation(dismissThisConfirmation);
          }
          removeButton.focus();
        });
        confirmButton.addEventListener("click", async () => {
          if (!panelRoot?.contains(confirmation) || followerRemovalInFlight) return;
          cancelButton.disabled = true;
          confirmButton.disabled = true;
          if (typeof removalState.clearSingleConfirmation === "function") {
            removalState.clearSingleConfirmation(dismissThisConfirmation);
          }
          status.textContent = "正在移除…";
          status.setAttribute("role", "status");
          status.setAttribute("tabindex", "-1");
          status.focus();
          await removalState.confirmRemoval(record, status);
        });
        confirmationActions.append(cancelButton, confirmButton);
        confirmation.append(confirmationActions);
        item.append(confirmation);
        cancelButton.focus();
      });
      actions.append(removeButton);
      item.append(status);
    }
    // The page already says what this list is, so the per-card 匹配条件 / 当前事实
    // headings are dropped. Both stay fully readable as compact wrapping lines.
    if (match.reasons.length > 0) {
      item.append(
        createElement(
          "p",
          match.reasons.join(" · "),
          "wfr-hygiene-line wfr-hygiene-match"
        )
      );
    }
    item.append(
      createElement(
        "p",
        hygieneFactLine(record),
        "wfr-hygiene-line wfr-hygiene-facts wfr-muted"
      )
    );
    const noteRecord =
      typeof removalState.noteRecord === "function"
        ? removalState.noteRecord(record.uid)
        : null;
    if (noteRecord !== null) {
      appendFriendNoteInlineSummary(item, noteRecord);
    }
    item.append(actions);
    if (record.optionalMetadataConflict) {
      item.append(
        createElement(
          "p",
          "部分附加信息在扫描时存在差异。",
          "wfr-muted"
        )
      );
    }
    // The owning view keeps a handle on each card so a single account's state can
    // be refreshed in place, instead of rebuilding the whole list and losing the
    // reader's scroll position.
    if (typeof removalState.registerCard === "function") {
      removalState.registerCard(record.uid, item, selectionInput);
    }
    return item;
  }

  function refreshOpenFollowerHygiene() {
    const view = relationshipPanel;
    if (view?.onScanChange && !panelExitLocked && !followerRemovalInFlight &&
        panelRoot?.contains(view.body) && isCurrentOwner(view.ownerUid)) view.onScanChange();
  }

  function showFollowerHygiene(initialViewState) {
    const restoredView = isPlainObject(initialViewState)
      ? initialViewState
      : null;
    const owner = determineCurrentUid();
    if (!owner.ok) {
      showFollowerFailure(owner);
      return;
    }
    if (restoredView && restoredView.ownerUid !== owner.uid) return showToolkitHome();
    if (deferRelationshipView(owner.uid, () => showFollowerHygiene(initialViewState))) return;
    const loaded = loadFollowerState(owner.uid);
    if (!loaded.ok) {
      showFollowerFailure(loaded);
      return;
    }
    const body = showPanel("粉丝体检", true);
    if (!panelRoot?.contains(body)) return;
    const updateSnapshot = ownerBackAction(owner.uid, () => void updateFollowersNow());
    const scanning = () => followerUpdateRunning || updateRunning;
    let wasScanning = scanning();
    let staleSnapshot = false;
    const snapshot = loaded.state.latestSnapshot;
    const scanBlocked = () => scanning() || staleSnapshot || Boolean(snapshot?.requiresRemovalRefresh);
    const scanHint = () => staleSnapshot
      ? "粉丝快照已变更或无法读取，请重新读取后核对名单。"
      : scanning() ? "关系扫描进行中，暂时无法选择或移除。"
      : "当前名单来自备份。移除粉丝前，请先更新粉丝快照。";
    if (snapshot === null) {
      watchRelationshipPanel(body, owner.uid, () => showFollowerHygiene(), true);
      body.append(
        createElement("p", "还没有可用的粉丝快照。", "wfr-muted"),
        createElement(
          "p",
          "请先更新一次粉丝快照，再开始筛选。",
          "wfr-muted"
        )
      );
      const updateButton = createElement(
        "button",
        "更新粉丝快照",
        "wfr-button wfr-primary"
      );
      updateButton.type = "button";
      updateButton.disabled = wasScanning;
      relationshipPanel.onScanChange = () => {
        if (updateButton.disabled === scanning()) return;
        if (scanning()) updateButton.disabled = true;
        else showFollowerHygiene();
      };
      updateButton.addEventListener("click", updateSnapshot);
      body.append(updateButton);
      return;
    }
    // A child view can restore the messages and selection of this snapshot only.
    const sameSnapshot = restoredView !== null &&
      restoredView.snapshotToken === JSON.stringify(snapshot);
    const previousResults =
      sameSnapshot && isPlainObject(restoredView.removalResults)
        ? restoredView.removalResults
        : null;
    const successfullyRemovedUids = new Set(previousResults?.successfullyRemovedUids);
    const uncertainRemovalUids = new Set();
    const snapshotTime = Date.parse(snapshot.capturedAt);
    // Another tab may have sent a request after these cards were drawn. Merge
    // its results before reviewing a selection, even for an off-page account.
    function refreshStoredRemovals() {
      const guard = readFollowerRemovalGuard(owner.uid, snapshot.capturedAt);
      if (guard === null) return null;
      const before = successfullyRemovedUids.size + uncertainRemovalUids.size;
      const confirmed = loadFollowerRemovalPending(owner.uid);
      if (!confirmed.ok) return null;
      const pending = confirmed.pending;
      for (const uid of Object.keys(pending)) {
        if (confirmedRemovalApplies(pending[uid], snapshotTime)) successfullyRemovedUids.add(uid);
      }
      for (const uid of guard.uids) uncertainRemovalUids.add(uid);
      return before !== successfullyRemovedUids.size + uncertainRemovalUids.size;
    }
    const removalMessages = new Map(previousResults?.messages);
    const selectedUids = new Set();
    let currentPage = 1;
    let currentPageMatches = [];
    // Every match of the current filters, across pages: the selection can span
    // pages, so the batch is drawn from here rather than from the visible page.
    let currentMatches = [];
    // Accounts the bulk selectors leave alone: the ones the user also follows
    // and the ones the user has written a note about. Ticking such a card by
    // hand still works; that is a decision about one named account.
    let protectedReasons = new Map();
    let notedUidsSnapshot = null;
    let notesRaw;
    let protectionNotice = "";

    // Recomputed whenever it is about to be relied on, because notes can be
    // added, removed or become unreadable in another tab while this panel is
    // open. What the page says is brought in line every time: the warning
    // below the summary and the note on each visible card. A protection that
    // has silently weakened would be worse than none.
    function refreshProtection(notes) {
      // A stable, freshly validated store keeps the same protection and tag
      // options across pages and edits to the removal preview.
      if (notes.ok && notes.raw === notesRaw && notedUidsSnapshot !== null) return;
      const visibleBefore = visibleProtectionSignature();
      const noted = notes.ok ? notes.state.notes : null;
      notesRaw = notes.raw;
      notedUidsSnapshot = noted;
      tagOptionsDirty = true;
      renderNoteTagOptions(noteTag.value);
      protectionNotice = notes.ok
        ? ""
        : "友人档案现在无法读取，批量选择无法跳过有档案的账号。请逐个核对名单。";
      protectedReasons = new Map();
      for (const record of snapshot.records) {
        const reasons = [];
        if (record.ownerFollowing === true) reasons.push("快照中你也关注");
        if (record.ownerFollowing === null) reasons.push("快照中关注状态未知");
        if (noted !== null && hasOwn(noted, record.uid)) reasons.push("有友人档案");
        if (reasons.length > 0) protectedReasons.set(record.uid, reasons.join("、"));
      }
      protectionLine.textContent = protectionNotice;
      protectionLine.className = notes.ok
        ? "wfr-muted wfr-hygiene-preset-status"
        : "wfr-error wfr-hygiene-preset-status";
      if (visibleProtectionSignature() !== visibleBefore) refreshVisibleCards();
    }

    // Notes can change membership as well as protection. Reapply note-dependent
    // filters before using a selection, even if the user has not changed pages.
    function refreshForSelection() {
      const changed = refreshStoredRemovals();
      if (changed === null) {
        invalidateBatchConfirmation();
        selectionMessage = "无法读取移除保护记录，请重新打开粉丝体检。";
        renderSelectionToolbar();
        return false;
      }
      const notes = loadFriendNotesState(owner.uid);
      const filtersUseNotes =
        queryInput.input.value.trim() !== "" || noteMode.value !== "ALL" || noteTag.value !== "";
      if (changed || (filtersUseNotes && notes.raw !== notesRaw)) {
        renderResults(false, notes);
      } else {
        refreshProtection(notes);
      }
      return true;
    }

    function visibleProtectionSignature() {
      return protectionSignature([...cardNodes.keys()]);
    }

    // Editing an existing note leaves its protection label unchanged. Include
    // the actual reviewed version, even when that account is on another page.
    function protectionSignature(uids) {
      return JSON.stringify([protectionNotice, uids.map((uid) => [
        uid, protectedReasons.get(uid), friendNoteRecordToken(notedUidsSnapshot?.[uid] || null),
      ])]);
    }

    let selectionMessage = "";
    let batchStatus = null;
    let batchConfirmation = null;
    let filterInputs = [];
    let filterInputTimer = null;
    const textFilters = [];
    let currentPagination = null;
    let activeSingleConfirmationDismiss = null;
    function isFilterComposing() {
      return textFilters.some((field) => field.composing());
    }
    function clearPendingFilterInput() {
      if (filterInputTimer === null) return false;
      clearTimeout(filterInputTimer);
      filterInputTimer = null;
      return true;
    }
    function flushPendingFilterInput() {
      if (filterInputTimer !== null || filterError()) {
        clearPendingFilterInput();
        renderResults(true);
      }
    }
    function dismissSingleConfirmation() {
      if (activeSingleConfirmationDismiss === null) return;
      const dismiss = activeSingleConfirmationDismiss;
      activeSingleConfirmationDismiss = null;
      dismiss();
    }
    function trackSingleConfirmation(dismiss) {
      if (batchConfirmation !== null) {
        invalidateBatchConfirmation();
        renderSelectionToolbar();
      }
      activeSingleConfirmationDismiss = dismiss;
    }
    function clearSingleConfirmation(dismiss) {
      if (activeSingleConfirmationDismiss === dismiss) {
        activeSingleConfirmationDismiss = null;
      }
    }

    let captureHygieneViewState = () => null;

    // Live handles on the currently rendered page, so selection and per-account
    // result updates never rebuild the result list.
    const cardNodes = new Map();
    const cardMatches = new Map();
    const cardSelectionInputs = new Map();
    const removalState = {
      successfullyRemovedUids,
      uncertainRemovalUids,
      scanBlocked,
      updateSnapshot,
      messages: removalMessages,
      confirmRemoval,
      selectedUids,
      changeSelection,
      registerCard,
      isBatchActive: () => Boolean(batchStatus && batchStatus.active),
      protectedReason: (uid) => protectedReasons.get(uid) || null,
      dismissSingleConfirmation,
      trackSingleConfirmation,
      clearSingleConfirmation,
      noteLabel: (uid) =>
        notedUidsSnapshot === null
          ? null
          : hasOwn(notedUidsSnapshot, uid)
            ? "友人档案"
            : "写档案",
      noteRecord: (uid) =>
        notedUidsSnapshot !== null && hasOwn(notedUidsSnapshot, uid)
          ? notedUidsSnapshot[uid]
          : null,
      openFriendNote(uid) {
        dismissSingleConfirmation();
        invalidateBatchConfirmation();
        const saved = captureHygieneViewState();
        if (!saved) return;
        showFriendNoteDetail(owner.uid, uid, null, () =>
          showFollowerHygiene(saved)
        );
      },
    };

    function registerCard(uid, element, selectionInput) {
      cardNodes.set(uid, element);
      if (selectionInput) {
        cardSelectionInputs.set(uid, selectionInput);
      } else {
        cardSelectionInputs.delete(uid);
      }
    }

    // Replaces exactly one card node. The result list keeps its identity and its
    // height, so the scroll container has no reason to move.
    function refreshCard(uid) {
      const element = cardNodes.get(uid);
      const match = cardMatches.get(uid);
      if (!element || !match || !element.parentNode) return;
      const parent = element.parentNode;
      const replacement = buildFollowerHygieneCard(match, removalState);
      parent.replaceChild(replacement, element);
    }

    function refreshVisibleCards() {
      for (const uid of [...cardNodes.keys()]) refreshCard(uid);
    }

    function invalidateBatchConfirmation() {
      if (batchConfirmation === null) return;
      // A detached confirmation must not execute its old reviewed list later.
      batchConfirmation = null;
      clearNode(batchPanel);
    }

    function clearSelection() {
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      selectedUids.clear();
      selectionMessage = "";
      for (const input of cardSelectionInputs.values()) input.checked = false;
    }

    function changeSelection(record, checked, input) {
      if (
        cardSelectionInputs.get(record.uid) !== input ||
        (batchStatus && batchStatus.active) ||
        followerRemovalInFlight || scanBlocked()
      ) {
        input.checked = selectedUids.has(record.uid);
        return;
      }
      const canonicalUid = normalizeStableUid(record.uid);
      const eligible =
        canonicalUid !== null &&
        canonicalUid === record.uid &&
        !successfullyRemovedUids.has(record.uid) &&
        !uncertainRemovalUids.has(record.uid) &&
        !followerRemovalInFlight && !scanBlocked();
      if (!checked) {
        selectedUids.delete(record.uid);
        selectionMessage = "";
      } else if (!eligible) {
        input.checked = false;
      } else if (selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION) {
        input.checked = false;
        selectionMessage =
          "一次最多选择 " +
          String(FOLLOWER_BATCH_MAX_SELECTION) +
          " 个粉丝。";
      } else {
        selectedUids.add(record.uid);
        selectionMessage = "";
      }
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      // Selection is ephemeral view state: nothing outside the toolbar depends on
      // it, so no card is rebuilt and the scroll position is untouched.
      renderSelectionToolbar();
    }

    function applyRemovalResult(record, result) {
      selectedUids.delete(record.uid);
      if (result.ok || result.failureKind === "REMOVAL_ALREADY_CONFIRMED") {
        successfullyRemovedUids.add(record.uid);
        uncertainRemovalUids.delete(record.uid);
        removalMessages.delete(record.uid);
        if (result.logFailed) removalMessages.set(record.uid, "移除记录未能保存。");
      } else {
        removalMessages.set(record.uid, followerRemovalResultMessage(result));
        if (followerRemovalOutcomeIsUncertain(result)) uncertainRemovalUids.add(record.uid);
      }
      if (result.guardReleaseFailed) {
        selectionMessage = "本地移除状态未能完整保存，请先更新粉丝快照。";
      }
      refreshCard(record.uid);
      renderSelectionToolbar();
    }

    async function confirmRemoval(record, status) {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (filterInputTimer !== null || filterError()) {
        renderResults(true);
        return;
      }
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        removalMessages.set(record.uid, "请等待当前移除操作完成。");
        refreshCard(record.uid);
        return;
      }
      if (scanBlocked()) {
        removalMessages.set(record.uid, scanHint());
        refreshCard(record.uid);
        return;
      }
      invalidateBatchConfirmation();
      // Keep the current cards (and scroll position) intact. Restore only
      // controls that were enabled, including refresh actions from a prior run.
      const enabled = [];
      for (const tag of ["button", "input", "select"]) {
        for (const control of body.querySelectorAll(tag)) {
          if (!control.disabled) enabled.push(control);
        }
      }
      followerRemovalInFlight = true;
      setPanelExitLocked(true);
      syncBeforeUnloadGuard();
      const stalled = setTimeout(() => {
        status.textContent = "移除操作仍在进行。刷新会退出，重试前请先在微博中核实结果。";
      }, FOLLOWER_BATCH_STALL_HINT_MS);
      let result;
      try {
        for (const control of enabled) control.disabled = true;
        result = await removeSingleFollower(record, loaded, notedUidsSnapshot);
      } finally {
        clearTimeout(stalled);
        followerRemovalInFlight = false;
        setPanelExitLocked(false);
        syncBeforeUnloadGuard();
        for (const control of enabled) control.disabled = false;
        syncPresetButtons();
      }
      if (!panelRoot?.contains(body) || !isCurrentOwner(owner.uid)) return showToolkitHome();
      if (result.failureKind === "REMOVAL_NOTE_CHANGED") {
        removalMessages.set(record.uid, followerRemovalResultMessage(result));
        renderResults(false);
        summaryLine.textContent += " · " + followerRemovalResultMessage(result);
        summaryLine.setAttribute("tabindex", "-1");
        summaryLine.focus();
        return;
      }
      const restoreFocus = document.activeElement === status;
      applyRemovalResult(record, result);
      if (restoreFocus) {
        const card = cardNodes.get(record.uid);
        card.setAttribute("tabindex", "-1");
        card.focus();
      }
    }

    // One compact factual line instead of four stacked rows. The filtering
    // caveat keeps its own muted line: the API result is never claimed complete.
    const summaryLine = createElement("p", "", "wfr-row wfr-hygiene-summary");
    summaryLine.setAttribute("role", "status");
    const protectionLine = createElement("p", "", "wfr-muted wfr-hygiene-preset-status");
    protectionLine.setAttribute("role", "status");
    const scanNotice = createElement("div", null, "wfr-muted wfr-hygiene-preset-status");
    scanNotice.setAttribute("role", "status");
    function renderScanNotice() {
      scanNotice.textContent = scanBlocked() ? scanHint() : "";
      if (wasScanning || !scanBlocked()) return;
      const action = createFriendNoteButton(staleSnapshot ? "重新读取快照" : "更新粉丝快照");
      action.addEventListener("click", staleSnapshot ? reloadHygiene : updateSnapshot);
      scanNotice.append(action);
    }
    renderScanNotice();
    body.append(summaryLine, protectionLine, scanNotice);
    appendFollowerVisibilityNote(body, snapshot);

    // Writes a stored filter set back into the controls. The values pass
    // through the same normalisation as typed input when they are read again.
    function applyFilters(filters) {
      mode.value = filters.mode;
      queryInput.input.value = filters.query;
      noteMode.value = filters.noteMode;
      renderNoteTagOptions(filters.noteTag, true);
      ownerNotFollowing.input.checked = filters.ownerNotFollowing;
      unverified.input.checked = filters.unverified;
      for (const [field, value] of [
        [statusesMax, filters.statusesMax],
        [statusesMin, filters.statusesMin],
        [followersMax, filters.followersMax],
        [followersMin, filters.followersMin],
        [friendsMax, filters.friendsMax],
        [createdAfter, filters.createdAfter],
        [createdBefore, filters.createdBefore],
      ]) {
        field.input.value = value === null ? "" : String(value);
      }
      for (const entry of sourceInputs) {
        entry.input.checked = filters.sourceCategories.includes(entry.key);
      }
    }

    // Collapsed by default, so the first cards start near the top. This is view
    // state only and is never persisted.
    let filtersExpanded = false;
    const quickBar = createElement("div", null, "wfr-hygiene-quick");
    quickBar.setAttribute("role", "group");
    quickBar.setAttribute("aria-label", "快捷筛选");
    const filterBar = createElement("div", null, "wfr-hygiene-bar");
    const filterSummary = createElement("div", null, "wfr-hygiene-filter-summary");
    const filterToggle = createFriendNoteButton("高级筛选");
    const resetFiltersButton = createFriendNoteButton("重置筛选");
    const removalLogButton = createElement("button", "移除记录", "wfr-button");
    removalLogButton.type = "button";
    removalLogButton.addEventListener("click", () => {
      const saved = captureHygieneViewState();
      if (!saved) return;
      showFollowerRemovalLog({
        ownerUid: owner.uid,
        onBack: () => showFollowerHygiene(saved),
      });
    });
    filterBar.append(filterSummary, resetFiltersButton, removalLogButton, filterToggle);
    body.append(quickBar, filterBar);

    const controls = createElement("div", null, "wfr-hygiene-controls");
    controls.id = "wfr-hygiene-filters";
    filterToggle.setAttribute("aria-controls", controls.id);
    const presetGroup = createElement("div", null, "wfr-hygiene-group");
    presetGroup.append(
      createElement("span", "筛选方案", "wfr-hygiene-group-label")
    );
    const presetRow = createElement("div", null, "wfr-hygiene-presets");
    const presetSelect = createElement("select", null, "wfr-select");
    presetSelect.setAttribute("aria-label", "已保存的筛选方案");
    const presetName = createElement("input", null, "wfr-hygiene-input");
    presetName.type = "text";
    presetName.maxLength = FOLLOWER_HYGIENE_PRESET_NAME_MAX;
    presetName.placeholder = "方案名称";
    presetName.setAttribute("aria-label", "方案名称");
    const presetSave = createElement("button", "保存当前条件", "wfr-button");
    const presetDelete = createElement("button", "删除方案", "wfr-button");
    presetSave.type = "button";
    presetDelete.type = "button";
    const presetStatus = createElement("p", "", "wfr-muted wfr-hygiene-preset-status");
    presetStatus.setAttribute("role", "status");
    presetRow.append(presetSelect, presetName, presetSave, presetDelete);
    presetGroup.append(presetRow, presetStatus);
    controls.append(presetGroup);
    const storedPresets = loadFollowerHygienePresetsForBackup(owner.uid);
    // Salvage readable entries for viewing only. Every edit requires a valid list under lock.
    let presets = storedPresets.ok ? storedPresets.state?.presets || [] : loadHygienePresets(owner.uid);
    const unreadablePresets = "筛选方案无法读取或数据不完整，未改动原有方案。";
    if (!storedPresets.ok) presetStatus.textContent = unreadablePresets;
    let presetBusy = false;

    function renderPresetOptions(selectedName) {
      clearNode(presetSelect);
      const placeholder = createElement(
        "option",
        presets.length === 0 ? "还没有保存的方案" : "选择已保存的方案…"
      );
      placeholder.value = "";
      presetSelect.append(placeholder);
      for (const preset of presets) {
        const option = createElement("option", preset.name);
        option.value = preset.name;
        presetSelect.append(option);
      }
      presetSelect.value = selectedName || "";
      syncCurrentPreset();
    }

    // A changed filter or a preset edited in another tab is no longer the
    // selected saved plan. Keep the editable name available for an explicit save.
    function syncCurrentPreset() {
      if (presetSelect.value) {
        const chosen = presets.find((preset) => preset.name === presetSelect.value);
        if (!chosen || filterError() ||
            JSON.stringify(chosen.filters) !== JSON.stringify(hygienePresetFilters(readFilters()))) {
          presetSelect.value = "";
          presetStatus.textContent = "";
        }
      }
      syncPresetButtons();
    }

    // A save that was waiting for its lock can finish after a batch has
    // started and disabled these controls; it must not switch one back on.
    function syncPresetButtons() {
      const busy = presetBusy || followerRemovalInFlight || Boolean(batchStatus?.active);
      presetSave.disabled = busy;
      presetDelete.disabled = busy || presetSelect.value === "";
    }

    function buildHygieneSelect(labelText, options) {
      const label = createElement("label", null, "wfr-hygiene-control");
      label.append(createElement("span", labelText));
      const select = createElement("select", null, "wfr-select");
      for (const [value, text] of options) {
        const option = createElement("option", text);
        option.value = value;
        select.append(option);
      }
      label.append(select);
      return { label, select };
    }

    const modeControl = buildHygieneSelect("匹配方式", [
      ["ALL", "匹配全部条件"],
      ["ANY", "匹配任一条件"],
    ]);
    const mode = modeControl.select;
    mode.value = "ALL";
    const sortControl = buildHygieneSelect("排序", FOLLOWER_HYGIENE_SORTS);
    const sortSelect = sortControl.select;
    sortSelect.value = "SNAPSHOT";
    const queryInput = buildHygieneValueInput(
      "关键词",
      "search",
      "昵称、UID、来源、备注或标签"
    );
    const noteModeControl = buildHygieneSelect("友人档案", [
      ["ALL", "不限"],
      ["WITH_NOTE", "仅看有档案"],
      ["WITHOUT_NOTE", "仅看无档案"],
    ]);
    const noteMode = noteModeControl.select;
    noteMode.value = "ALL";
    const noteTagControl = buildHygieneSelect("友人标签", [["", "全部标签"]]);
    const noteTag = noteTagControl.select;
    noteTag.value = "";
    let tagOptionsDirty = true;
    let listedTags = [];
    const tagPicker = createTagPicker(owner.uid, noteTag, noteTagControl.label, (tag) => "#" + tag);
    function renderNoteTagOptions(selectedTag, reset = false) {
      const current = typeof selectedTag === "string" ? selectedTag.trim() : "";
      // Most visits use only the quick filters. Build the potentially large
      // option list only when visible, and keep it on text-only note changes.
      if (filtersExpanded && tagOptionsDirty) {
        const tags = listFriendNoteTagsSorted(notedUidsSnapshot);
        if (listedTags.length !== tags.length || tags.some((tag, index) => tag !== listedTags[index])) {
          listedTags = tags;
        }
        tagOptionsDirty = false;
      }
      tagPicker.set(listedTags, current, reset);
    }
    controls.append(
      modeControl.label,
      sortControl.label,
      queryInput.label,
      noteModeControl.label,
      noteTagControl.label
    );

    const ownerNotFollowing = buildHygieneCheckbox("未关注 TA");
    const unverified = buildHygieneCheckbox("未认证");
    controls.append(ownerNotFollowing.label, unverified.label);

    const statusesMax = buildHygieneValueInput(
      "公开微博数上限",
      "number",
      "未启用"
    );
    const statusesMin = buildHygieneValueInput(
      "公开微博数下限",
      "number",
      "未启用"
    );
    const followersMax = buildHygieneValueInput(
      "粉丝数上限",
      "number",
      "未启用"
    );
    const followersMin = buildHygieneValueInput(
      "粉丝数下限",
      "number",
      "未启用"
    );
    const friendsMax = buildHygieneValueInput(
      "关注数上限",
      "number",
      "未启用"
    );
    const createdAfter = buildHygieneValueInput(
      "注册日期晚于",
      "date"
    );
    const createdBefore = buildHygieneValueInput(
      "注册日期早于",
      "date"
    );
    controls.append(
      statusesMax.label,
      statusesMin.label,
      followersMax.label,
      followersMin.label,
      friendsMax.label,
      createdAfter.label,
      createdBefore.label
    );

    // Common source categories instead of a keyword the user would have to
    // guess. Selecting several means "any of these", never "all of these".
    const sourceGroup = createElement("div", null, "wfr-hygiene-group");
    sourceGroup.append(
      createElement("span", "关注来源", "wfr-hygiene-group-label")
    );
    const sourceOptions = createElement("div", null, "wfr-hygiene-grid");
    const sourceInputs = [];
    for (const category of FOLLOWER_SOURCE_CATEGORIES) {
      const option = buildHygieneCheckbox(category.label);
      sourceInputs.push({ key: category.key, input: option.input });
      sourceOptions.append(option.label);
    }
    sourceGroup.append(sourceOptions);
    controls.append(sourceGroup);
    controls.hidden = true;
    // Shortcuts edit the actual criteria so presets, manual fields and the
    // selection review all use one filter. The source group remains an OR.
    const recommendation = sourceInputs.find((entry) => entry.key === "RECOMMENDATION").input;
    const quickFilters = [
      ["未关注 TA", ownerNotFollowing.input],
      ["未认证", unverified.input],
      ["无友人档案", noteMode, "WITHOUT_NOTE", "ALL"],
      ["公开微博 0 条", statusesMax.input, "0"],
      ["推荐来源", recommendation],
    ].map(([text, input, value, empty]) => {
      const button = createFriendNoteButton(text, "wfr-button wfr-relation-filter");
      const active = () => input.type === "checkbox" ? input.checked === true
        : input.type === "number" ? normalizeHygieneThreshold(input.value) === 0
          : input.value === value;
      button.addEventListener("click", () => {
        if (!canEditFilters(button)) return;
        setCriterion(input, active() ? empty : value ?? true);
      });
      quickBar.append(button);
      return { button, active };
    });
    const collapseActions = createElement("div", null, "wfr-actions");
    const collapseButton = createElement("button", "收起筛选", "wfr-button");
    collapseButton.type = "button";
    collapseButton.setAttribute("aria-controls", controls.id);
    collapseActions.append(collapseButton);
    controls.append(collapseActions);
    body.append(controls);

    const prompt = createElement("p", null, "wfr-muted");
    prompt.setAttribute("role", "status");
    const paginationBar = createElement("div", null, "wfr-hygiene-bar");
    const paginationSummary = createElement("span", "", "wfr-muted");
    paginationSummary.setAttribute("tabindex", "-1");
    const paginationActions = createElement("div", null, "wfr-actions");
    const previousButton = createElement("button", "上一页", "wfr-button");
    const nextButton = createElement("button", "下一页", "wfr-button");
    previousButton.type = "button";
    nextButton.type = "button";
    paginationActions.append(previousButton, nextButton);
    paginationBar.append(paginationSummary, paginationActions);

    // The selection bar sticks to the bottom of the Toolkit scroll area so the
    // controls stay reachable while reading a 50-card page. It sits after the
    // list, so at the end of the page it simply rests in normal flow.
    const selectionMessageNode = createElement("p", "", "wfr-muted");
    selectionMessageNode.setAttribute("role", "status");
    selectionMessageNode.setAttribute("aria-live", "polite");
    const selectionToolbar = createElement("div", null, "wfr-selection-bar");
    const selectionControls = createElement("div", null, "wfr-selection-row");
    const selectionCountNode = createElement("span", "", "wfr-selection-count");
    selectionCountNode.setAttribute("tabindex", "-1");
    const selectCurrentPageButton = createElement(
      "button",
      "选择当前页",
      "wfr-button"
    );
    const fillSelectionButton = createElement(
      "button",
      "按顺序选满",
      "wfr-button"
    );
    fillSelectionButton.type = "button";
    const clearSelectionButton = createElement(
      "button",
      "清除选择",
      "wfr-button"
    );
    const batchRemoveButton = createElement(
      "button",
      "预览移除",
      "wfr-button wfr-primary"
    );
    selectCurrentPageButton.type = "button";
    clearSelectionButton.type = "button";
    batchRemoveButton.type = "button";
    selectionControls.append(
      selectCurrentPageButton,
      selectionCountNode,
      fillSelectionButton,
      clearSelectionButton,
      batchRemoveButton
    );
    // Execution phase: progress and the stop control live in the same sticky bar,
    // so a long batch never leaves them scrolled out of reach. They are
    // the only stop control while a batch runs.
    const batchControls = createElement("div", null, "wfr-selection-row");
    const batchProgressNode = createElement("span", "", "wfr-selection-count");
    batchProgressNode.setAttribute("role", "status");
    batchProgressNode.setAttribute("aria-live", "polite");
    batchProgressNode.setAttribute("tabindex", "-1");
    const stopBatchButton = createElement(
      "button",
      "停止后续操作",
      "wfr-button"
    );
    stopBatchButton.type = "button";
    batchControls.append(batchProgressNode, stopBatchButton);
    batchControls.hidden = true;
    selectionToolbar.append(
      selectionControls,
      batchControls,
      selectionMessageNode
    );
    selectionToolbar.hidden = true;

    const batchPanel = createElement("div", null, "wfr-batch-panel");
    const list = createElement("div", null, "wfr-event-list");
    body.append(
      prompt,
      paginationBar,
      batchPanel,
      list,
      selectionToolbar
    );

    function clearNode(node) {
      while (node.childNodes.length > 0) {
        node.removeChild(node.childNodes[0]);
      }
    }

    function filterError() {
      let error = "";
      for (const { input } of [statusesMax, statusesMin, followersMax, followersMin, friendsMax, createdAfter, createdBefore]) {
        const normalize = input.type === "date" ? normalizeHygieneDate : normalizeHygieneThreshold;
        const bad = input.validity?.badInput || (input.value !== "" && normalize(input.value) === null);
        if (input.getAttribute("aria-invalid") !== String(bad)) input.setAttribute("aria-invalid", String(bad));
        if (bad && !error) error = input.type === "date"
          ? "注册日期无效，请填写完整的年月日或留空。"
          : "数量筛选条件必须是非负整数，请修改标出的输入框或留空。";
      }
      return error;
    }

    function readFilters() {
      return {
        mode: mode.value,
        query: queryInput.input.value,
        noteMode: noteMode.value,
        noteTag: noteTag.value,
        ownerNotFollowing: ownerNotFollowing.input.checked,
        statusesMax: statusesMax.input.value,
        statusesMin: statusesMin.input.value,
        followersMax: followersMax.input.value,
        followersMin: followersMin.input.value,
        friendsMax: friendsMax.input.value,
        createdAfter: createdAfter.input.value,
        createdBefore: createdBefore.input.value,
        unverified: unverified.input.checked,
        sourceCategories: sourceInputs
          .filter((entry) => entry.input.checked)
          .map((entry) => entry.key),
      };
    }

    function canEditFilters(button) {
      if (!panelRoot?.contains(button) || followerRemovalInFlight || batchStatus?.active ||
          isFilterComposing()) return false;
      if (isCurrentOwner(owner.uid)) return true;
      showToolkitHome();
      return false;
    }

    function setCriterion(input, value = "") {
      if (input.type === "checkbox") input.checked = value === true;
      else if (input === noteTag) renderNoteTagOptions(value);
      else input.value = value;
      renderResults(true);
    }

    function renderFilterBar(filters) {
      for (const { button, active } of quickFilters) {
        button.setAttribute("aria-pressed", String(active()));
      }
      clearNode(filterSummary);
      const matching = filters.mode === "ANY" ? "满足任一条件" : "满足全部条件";
      filterSummary.append(createElement("span",
        filters.sourceCategories.length > 1 ? matching + "，来源任选" : matching, "wfr-muted"));
      function chip(text, input, empty) {
        const button = createFriendNoteButton(text + " ×", "wfr-button wfr-hygiene-chip");
        button.setAttribute("aria-label", "取消筛选 " + text);
        const index = filterSummary.children.length;
        button.addEventListener("click", () => {
          if (!canEditFilters(button)) return;
          setCriterion(input, empty);
          const buttons = filterSummary.querySelectorAll("button");
          (buttons[index - 1] || buttons[buttons.length - 1] || quickFilters[0].button).focus();
        });
        filterSummary.append(button);
      }
      if (filters.query) chip("关键词 " + filters.query, queryInput.input);
      if (filters.noteMode !== "ALL") {
        chip(filters.noteMode === "WITH_NOTE" ? "有友人档案" : "无友人档案", noteMode, "ALL");
      }
      if (filters.noteTag) chip("标签 #" + filters.noteTag, noteTag);
      if (filters.ownerNotFollowing) chip("未关注 TA", ownerNotFollowing.input);
      if (filters.unverified) chip("未认证", unverified.input);
      for (const [label, key, field] of [
        ["公开微博≤", "statusesMax", statusesMax],
        ["公开微博≥", "statusesMin", statusesMin],
        ["粉丝≤", "followersMax", followersMax],
        ["粉丝≥", "followersMin", followersMin],
        ["关注≤", "friendsMax", friendsMax],
        ["注册晚于 ", "createdAfter", createdAfter],
        ["注册早于 ", "createdBefore", createdBefore],
      ]) {
        if (filters[key] !== null) chip(label + filters[key], field.input);
      }
      for (const { key, input } of sourceInputs) {
        if (input.checked) chip(key === FOLLOWER_SOURCE_UNKNOWN ? "来源未知" : "来源 " + followerSourceCategoryLabel(key), input);
      }
      resetFiltersButton.hidden = filters.activeCount === 0 && filters.mode === "ALL" &&
        sortSelect.value === "SNAPSHOT" && !filterError();
      filterToggle.hidden = filtersExpanded;
      controls.hidden = !filtersExpanded;
      filterToggle.setAttribute("aria-expanded", String(filtersExpanded));
      collapseButton.setAttribute("aria-expanded", String(filtersExpanded));
    }

    function renderPaginationState() {
      const batchActive = Boolean(batchStatus && batchStatus.active);
      if (currentPagination === null) {
        previousButton.disabled = true;
        nextButton.disabled = true;
        return;
      }
      const active = document.activeElement;
      previousButton.disabled = !currentPagination.hasPrevious || batchActive;
      nextButton.disabled = !currentPagination.hasNext || batchActive;
      if (!batchActive && active?.disabled && paginationActions.contains(active)) paginationSummary.focus();
    }

    function eligibleVisibleUids() {
      return currentPageMatches
        .map((match) => match.record.uid)
        .filter((uid) => cardSelectionInputs.has(uid));
    }

    function renderSelectionToolbar() {
      const active = document.activeElement;
      const batchActive = Boolean(batchStatus && batchStatus.active);
      const busy = followerRemovalInFlight || scanBlocked();
      selectionToolbar.hidden = !batchActive && (currentPageMatches.length === 0 || batchConfirmation !== null);
      setToolkitClass(body, "wfr-body-flush", !selectionToolbar.hidden);
      selectionControls.hidden = batchActive;
      batchControls.hidden = !batchActive;
      // While a batch runs the bar holds the only stop control, so it floats
      // in every window size; the style sheet keys on this class.
      selectionToolbar.className = batchActive
        ? "wfr-selection-bar wfr-selection-bar-running"
        : "wfr-selection-bar";
      selectionCountNode.textContent =
        "已选择：" +
        String(selectedUids.size) +
        " / " +
        String(FOLLOWER_BATCH_MAX_SELECTION);
      selectCurrentPageButton.disabled =
        busy ||
        selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION ||
        !eligibleVisibleUids().some((uid) => !selectedUids.has(uid));
      fillSelectionButton.disabled =
        busy ||
        batchActive ||
        selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION ||
        !currentMatches.some((match) => fillEligible(match.record));
      clearSelectionButton.disabled = selectedUids.size === 0 || busy || batchActive;
      batchRemoveButton.disabled = selectedUids.size === 0 || busy;
      if (batchActive) {
        batchProgressNode.textContent = batchStatus.stopRequested
          ? "正在等待当前操作完成…"
          : batchStatus.current > 0
            ? (batchStatus.waiting ? "等待下一次移除，已完成：" : "正在移除：") +
              String(batchStatus.current) +
              " / " +
              String(batchStatus.total)
            : "正在准备批量移除…";
        stopBatchButton.textContent = batchStatus.stopRequested
          ? "正在停止…"
          : "停止后续操作";
        if (batchStatus.stopRequested && document.activeElement === stopBatchButton) {
          batchProgressNode.focus();
        }
        stopBatchButton.disabled = batchStatus.stopRequested;
        selectionMessageNode.textContent = batchStatus.stalled
          ? "当前操作超过 " +
            String(FOLLOWER_BATCH_STALL_HINT_MS / 1000) +
            " 秒没有完成。可以继续等待；刷新页面会立即退出，但“" +
            batchStatus.currentName +
            "”的结果将无法确认。"
          : !batchStatus.waiting && batchStatus.currentName
            ? "当前账号：" + batchStatus.currentName
            : "";
        reserveSelectionBarSpace();
        return;
      }
      selectionMessageNode.textContent = selectionMessage;
      reserveSelectionBarSpace();
      if (!busy && !selectionToolbar.hidden && active?.disabled && selectionControls.contains(active)) {
        selectionCountNode.focus();
      }
    }

    // The bar floats over the bottom of the scroll area. Telling the scroller
    // how tall it currently is keeps anything scrolled or focused into view,
    // such as the batch confirmation buttons, clear of it.
    function reserveSelectionBarSpace() {
      if (!body.style) return;
      // In a small window the bar is part of the normal flow (see the style
      // sheet) and covers nothing, so nothing needs to be kept clear of it.
      const floating =
        typeof getComputedStyle !== "function" ||
        getComputedStyle(selectionToolbar).position === "sticky";
      const height =
        selectionToolbar.hidden || !floating
          ? 0
          : Number(selectionToolbar.offsetHeight) || 0;
      // A little more than the bar itself, so a focused control is not flush
      // against its top edge.
      body.style.scrollPaddingBottom =
        height > 0 ? String(Math.ceil(height) + 8) + "px" : "";
    }

    // The bar also changes height without being redrawn: narrowing the window
    // wraps its buttons. The observer is released when the panel is closed or
    // replaced; the check inside the callback is only a fallback, because a bar
    // that was hidden all along never reports a change on removal.
    if (typeof ResizeObserver === "function") {
      const barObserver = new ResizeObserver(() => {
        if (body.isConnected === false) {
          barObserver.disconnect();
          return;
        }
        reserveSelectionBarSpace();
      });
      barObserver.observe(selectionToolbar);
      panelDismissHandler = () => barObserver.disconnect();
    }

    // Deliberate, local, current-page only. Ineligible cards carry no checkbox
    // and are simply skipped; fewer than a full page is not an error.
    function selectCurrentPage() {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (isFilterComposing()) return;
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        selectionMessage = "请等待当前移除操作完成。";
        renderSelectionToolbar();
        return;
      }
      if (scanBlocked()) {
        selectionMessage = scanHint();
        renderSelectionToolbar();
        return;
      }
      // A pending filter or another tab's note can bring different accounts
      // onto this page. Select only those shown both before and after refresh.
      const visibleBefore = new Set(eligibleVisibleUids());
      flushPendingFilterInput();
      invalidateBatchConfirmation();
      if (!refreshForSelection()) return;
      let refused = 0;
      let skipped = 0;
      let newOnPage = 0;
      for (const uid of eligibleVisibleUids()) {
        if (selectedUids.has(uid)) continue;
        if (!visibleBefore.has(uid)) {
          newOnPage += 1;
          continue;
        }
        if (protectedReasons.has(uid)) {
          skipped += 1;
          continue;
        }
        if (selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION) {
          refused += 1;
          continue;
        }
        selectedUids.add(uid);
        const input = cardSelectionInputs.get(uid);
        if (input) input.checked = true;
      }
      selectionMessage =
        (newOnPage ? "名单已变化，未勾选新出现的 " + newOnPage + " 个账号。" : "") +
        (refused > 0
          ? "一次最多选择 " +
            String(FOLLOWER_BATCH_MAX_SELECTION) +
            " 个粉丝。"
          : "") + skippedProtectedText(skipped);
      renderSelectionToolbar();
    }

    function skippedProtectedText(skipped) {
      return skipped > 0
        ? "已跳过 " + String(skipped) + " 个受保护的账号，可逐个勾选。"
        : "";
    }

    function fillEligible(record) {
      return (
        normalizeStableUid(record.uid) === record.uid &&
        !protectedReasons.has(record.uid) &&
        !selectedUids.has(record.uid) &&
        !successfullyRemovedUids.has(record.uid) &&
        !uncertainRemovalUids.has(record.uid)
      );
    }

    // Tops the selection up to the batch limit in the order of the filtered
    // results, across pages. It selects accounts the user has not scrolled to,
    // so it says how many; the confirmation still lists every one of them.
    function fillSelection() {
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        selectionMessage = "请等待当前移除操作完成。";
        renderSelectionToolbar();
        return;
      }
      if (scanBlocked()) {
        selectionMessage = scanHint();
        renderSelectionToolbar();
        return;
      }
      flushPendingFilterInput();
      invalidateBatchConfirmation();
      if (!refreshForSelection()) return;
      const visible = new Set(currentPageMatches.map((match) => match.record.uid));
      let added = 0;
      let offPage = 0;
      let skipped = 0;
      for (const match of currentMatches) {
        if (selectedUids.size >= FOLLOWER_BATCH_MAX_SELECTION) break;
        const record = match.record;
        if (protectedReasons.has(record.uid) && !selectedUids.has(record.uid)) {
          skipped += 1;
        }
        if (!fillEligible(record)) continue;
        selectedUids.add(record.uid);
        added += 1;
        if (!visible.has(record.uid)) offPage += 1;
        const input = cardSelectionInputs.get(record.uid);
        if (input) input.checked = true;
      }
      selectionMessage =
        (added === 0
          ? "没有可以再选的账号。"
          : "已按顺序选中 " +
            String(added) +
            " 个" +
            (offPage > 0 ? "（" + String(offPage) + " 个不在当前页）" : "") +
            "。") + skippedProtectedText(skipped);
      renderSelectionToolbar();
    }

    function appendManualSnapshotRefresh(container) {
      const refreshButton = createElement(
        "button",
        "更新粉丝快照",
        "wfr-button"
      );
      refreshButton.type = "button";
      // A restored list blocks removals, but a scan is how it becomes usable.
      refreshButton.disabled = scanning() || staleSnapshot;
      refreshButton.addEventListener("click", updateSnapshot);
      container.append(refreshButton);
    }

    function renderBatchPanel() {
      batchConfirmation = null;
      clearNode(batchPanel);
      if (batchStatus === null) return;
      // While a batch runs, progress and the stop control are shown by the sticky
      // bar only, so the one stop control is always reachable.
      if (batchStatus.active) return;

      const summary = batchStatus.summary;
      if (summary.outcome === "COMPLETE") {
        batchPanel.append(
          createElement(
            "p",
            "已完成：" +
              String(summary.success) +
              " / " +
              String(summary.total),
            "wfr-success"
          ),
          createElement(
            "p",
            "移除已成功。已移除的账号不再列出；粉丝快照本身仍是操作前的数据。",
            "wfr-muted"
          )
        );
      } else if (summary.outcome === "STOPPED") {
        batchPanel.append(
          createElement("p", "已停止后续操作。", "wfr-muted")
        );
      } else {
        batchPanel.append(
          createElement("p", "批量移除已停止。", "wfr-error")
        );
        if (summary.failedResult && !summary.failedResult.requestSent) {
          batchPanel.append(createElement("p", followerRemovalResultMessage(summary.failedResult), "wfr-error"));
        }
      }
      addLine(batchPanel, "成功", summary.success);
      if (batchStatus.logFailures > 0) {
        batchPanel.append(createElement("p", String(batchStatus.logFailures) + " 条移除记录未能保存。", "wfr-error"));
      }
      if (summary.failure > 0) {
        addLine(batchPanel, "失败", summary.failure);
      }
      if (summary.uncertain > 0) {
        addLine(batchPanel, "结果无法确认", summary.uncertain);
      }
      addLine(batchPanel, "未执行", summary.notExecuted);
      // Straight on to the next batch, but only after a clean one: a failure or
      // an unknown result is something to look at first.
      if (
        summary.outcome === "COMPLETE" &&
        summary.failure === 0 &&
        summary.uncertain === 0 &&
        currentMatches.some((match) => fillEligible(match.record))
      ) {
        const actions = createElement("div", null, "wfr-actions");
        const nextButton = createElement(
          "button",
          "选满下一批并预览",
          "wfr-button wfr-primary"
        );
        nextButton.type = "button";
        nextButton.disabled = scanBlocked();
        nextButton.addEventListener("click", () => {
          fillSelection();
          showBatchConfirmation();
        });
        actions.append(nextButton);
        batchPanel.append(actions);
      }
      if (summary.success > 0) appendManualSnapshotRefresh(batchPanel);
    }

    // Prune against the full filtered result, never just the visible page.
    // The toolbar limit, checkbox state and reviewed list share this same set.
    function reconcileSelection() {
      if (!selectedUids.size) return [];
      const records = currentMatches
        .filter((match) =>
          selectedUids.has(match.record.uid) &&
          normalizeStableUid(match.record.uid) === match.record.uid &&
          !successfullyRemovedUids.has(match.record.uid) &&
          !uncertainRemovalUids.has(match.record.uid)
        )
        .map((match) => match.record);
      if (records.length !== selectedUids.size) {
        selectedUids.clear();
        for (const record of records) selectedUids.add(record.uid);
        selectionMessage = "已取消选择不再匹配或无法移除的账号。";
      }
      return records;
    }

    function showBatchConfirmation({ notice = "", position = null, returnTop = body.scrollTop } = {}) {
      function finishReview() {
        renderSelectionToolbar();
        body.scrollTop = returnTop;
        // A note edit in another tab may remove every match and hide the bar.
        if (!selectionToolbar.hidden) selectionCountNode.focus();
        else if (!paginationBar.hidden) paginationSummary.focus();
        else (filtersExpanded ? collapseButton : filterToggle).focus();
      }
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      if (isFilterComposing()) return;
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) {
        selectionMessage = "请等待当前移除操作完成。";
        renderSelectionToolbar();
        return;
      }
      if (scanBlocked()) {
        selectionMessage = scanHint();
        return finishReview();
      }
      flushPendingFilterInput();
      dismissSingleConfirmation();
      // The list about to be reviewed is marked with the protection as it is
      // now, not as it was when the accounts were selected.
      if (!refreshForSelection()) return finishReview();
      const records = reconcileSelection();
      if (
        records.length === 0 ||
        records.length > FOLLOWER_BATCH_MAX_SELECTION
      ) {
        return finishReview();
      }
      const reviewedUids = records.map((record) => record.uid);
      const reviewedProtection = protectionSignature(reviewedUids);
      batchStatus = null;
      batchConfirmation = null;
      clearNode(batchPanel);
      const confirmation = createElement("div", null, "wfr-removal-confirm wfr-batch-preview");
      const visible = new Set(currentPageMatches.map(({ record }) => record.uid));
      const offPage = reviewedUids.filter((uid) => !visible.has(uid)).length;
      const protectedCount = reviewedUids.filter((uid) => protectedReasons.has(uid)).length;
      // Only the pauses between consecutive successes are predictable.
      const seconds = Math.ceil((records.length - 1) * FOLLOWER_BATCH_REMOVE_DELAY_MS / 1000);
      const wait = [
        seconds >= 60 ? Math.floor(seconds / 60) + " 分" : "",
        seconds % 60 ? seconds % 60 + " 秒" : "",
      ].filter(Boolean).join(" ");
      const facts = createElement("div", null, "wfr-preview-facts");
      facts.id = "wfr-batch-removal-facts";
      facts.append(
        createElement("span", "本页 " + (records.length - offPage) + " 人"),
        createElement("span", "其他页 " + offPage + " 人"),
        createElement("span", wait ? "至少等待 " + wait : "无需间隔等待")
      );
      const guidance = createElement("p", "当前账号 UID " + owner.uid + "。" +
        (position ? "名单已更新，请重新核对。" : "请逐个核对昵称和 UID。") +
        (wait ? "逐个移除，成功后间隔 " + FOLLOWER_BATCH_REMOVE_DELAY_MS / 1000 +
          " 秒，另计请求耗时。请保持本页在前台。" : ""), "wfr-muted");
      guidance.setAttribute("role", "status");
      confirmation.append(createElement("h3", "移除预览 · " + records.length + " 个粉丝"), facts, guidance);
      if (notice) {
        const message = createElement("p", notice, "wfr-error");
        message.setAttribute("role", "status");
        confirmation.append(message);
      }
      // Every selected account stays inspectable, but the list scrolls inside the
      // confirmation so the cancel/confirm controls stay on screen however many.
      const names = createElement("ul", null, "wfr-confirm-list");
      names.setAttribute("tabindex", "0");
      names.setAttribute("aria-label", "待移除的粉丝");
      for (const [index, record] of records.entries()) {
        const reason = protectedReasons.get(record.uid);
        const name = record.screenName?.trim() || "昵称未知";
        const row = createElement("li", null, "wfr-preview-account");
        const identity = createElement("span", null, "wfr-preview-identity");
        identity.append(
          createElement("strong", name),
          createElement("small", "UID " + record.uid, "wfr-hygiene-uid")
        );
        if (reason) identity.append(createElement("span", reason, "wfr-hygiene-protected"));
        const deselect = createFriendNoteButton("取消选择", "wfr-button wfr-preview-deselect");
        deselect.setAttribute("aria-label", "取消选择 " + name + "，UID " + record.uid);
        deselect.addEventListener("click", () => {
          if (batchConfirmation !== confirmation || !panelRoot?.contains(confirmation) ||
              followerRemovalInFlight || batchStatus?.active || isFilterComposing()) return;
          if (!isCurrentOwner(owner.uid)) return showToolkitHome();
          // Keep the destructive action below the same list area when a row
          // disappears, even as a short list contracts to its last account.
          const nextPosition = {
            index, scrollTop: names.scrollTop, bodyTop: body.scrollTop,
            height: typeof getComputedStyle === "function" ? getComputedStyle(names).height : "",
          };
          invalidateBatchConfirmation();
          selectedUids.delete(record.uid);
          const input = cardSelectionInputs.get(record.uid);
          if (input) input.checked = false;
          selectionMessage = "";
          // The old confirm button and the exact list it reviewed expire together.
          if (selectedUids.size) {
            showBatchConfirmation({ position: nextPosition, returnTop });
          } else {
            finishReview();
          }
        });
        row.append(identity, deselect);
        names.append(row);
      }
      const warning = createElement("p", protectionNotice +
        (protectedCount ? "名单中有 " + protectedCount + " 个受保护账号，也将一并移除。" : "") +
        "确认后将修改真实微博关系，以上账号将不再是你的粉丝，无法自动恢复。", "wfr-error");
      warning.id = "wfr-batch-removal-warning";
      confirmation.append(names, warning);
      const actions = createElement("div", null, "wfr-actions");
      const cancel = createElement("button", "取消", "wfr-button");
      const confirm = createElement(
        "button",
        "确认移除 " + String(records.length) + " 个",
        "wfr-button wfr-danger"
      );
      cancel.type = "button";
      confirm.type = "button";
      confirm.setAttribute("aria-describedby", facts.id + " " + warning.id);
      cancel.addEventListener("click", () => {
        if (batchConfirmation !== confirmation) return;
        invalidateBatchConfirmation();
        renderSelectionToolbar();
        body.scrollTop = returnTop;
        // A filter change or a scan that started while the confirmation was open
        // can hide the toolbar or disable the button, and focusing either is a
        // no-op that drops focus to the body. The filter toggle and its collapse
        // button are always exactly one of them visible.
        if (!batchRemoveButton.disabled && !selectionToolbar.hidden) {
          batchRemoveButton.focus();
        } else {
          (filtersExpanded ? collapseButton : filterToggle).focus();
        }
      });
      confirm.addEventListener("click", async () => {
        if (
          batchConfirmation !== confirmation ||
          panelRoot === null || !panelRoot.contains(confirmation)
        ) {
          return;
        }
        if (
          followerRemovalInFlight || scanBlocked() ||
          (batchStatus && batchStatus.active)
        ) {
          invalidateBatchConfirmation();
          selectionMessage = "请等待当前操作完成后重新确认。";
          return finishReview();
        }
        if (!isCurrentOwner(owner.uid)) return showToolkitHome();
        if (isFilterComposing()) return;
        flushPendingFilterInput();
        if (!refreshForSelection()) return finishReview();
        const currentRecords = reconcileSelection();
        if (
          batchConfirmation !== confirmation ||
          currentRecords.length === 0 ||
          currentRecords.length > FOLLOWER_BATCH_MAX_SELECTION ||
          currentRecords.length !== records.length ||
          currentRecords.some((record, index) => record.uid !== records[index].uid)
        ) {
          invalidateBatchConfirmation();
          selectionMessage = "选择或账号状态已变化，请重新确认。";
          showBatchConfirmation({ notice: selectionMessage, returnTop });
          renderSelectionToolbar();
          return;
        }
        if (protectionSignature(reviewedUids) !== reviewedProtection) {
          invalidateBatchConfirmation();
          selectionMessage = "名单中有账号的友人档案或关注状态已变化，请重新核对后确认。";
          showBatchConfirmation({ notice: selectionMessage, returnTop });
          renderSelectionToolbar();
          return;
        }
        cancel.disabled = true;
        confirm.disabled = true;
        batchConfirmation = null;
        await beginBatchRemoval(records);
      });
      actions.append(cancel, confirm);
      confirmation.append(actions);
      batchPanel.append(confirmation);
      batchConfirmation = confirmation;
      renderSelectionToolbar();
      // Deliberate navigation for an explicit action, never a side effect of
      // selecting a card: the confirmation and the later progress/stop control
      // both live here.
      if (position) {
        if (position.height) names.style.height = position.height;
        body.scrollTop = position.bodyTop;
        names.scrollTop = position.scrollTop;
        const row = names.children[Math.min(position.index, records.length - 1)];
        row.querySelector("button").focus({ preventScroll: true });
        return;
      }
      if (typeof batchPanel.scrollIntoView === "function") {
        batchPanel.scrollIntoView({ block: "nearest" });
      }
      cancel.focus();
    }

    // A removal request has no deadline on purpose: aborting it would not say
    // whether Weibo carried it out. The panel is locked for the whole batch,
    // though, so a request that never returns must at least tell the user the
    // one way out and what it costs.
    let stalledRequestTimer = null;

    function clearStalledRequestWatch() {
      if (stalledRequestTimer !== null) {
        clearTimeout(stalledRequestTimer);
        stalledRequestTimer = null;
      }
      if (batchStatus && batchStatus.stalled) batchStatus.stalled = false;
    }

    function watchForStalledRequest() {
      clearStalledRequestWatch();
      stalledRequestTimer = setTimeout(() => {
        stalledRequestTimer = null;
        if (!batchStatus || !batchStatus.active) return;
        batchStatus.stalled = true;
        renderSelectionToolbar();
      }, FOLLOWER_BATCH_STALL_HINT_MS);
    }

    async function beginBatchRemoval(records) {
      let logFailures = 0;
      const stopController = new AbortController();
      const lockedControls = [...filterInputs, ...filterSummary.querySelectorAll("button")]
        .filter((control) => !control.disabled);
      batchStatus = {
        stopController,
        active: true,
        current: 0,
        total: records.length,
        currentName: "",
        stopRequested: false,
        summary: null,
      };
      setPanelExitLocked(true);
      try {
        for (const control of lockedControls) control.disabled = true;
        renderSelectionToolbar();
        renderPaginationState();
        renderBatchPanel();
        refreshVisibleCards();
        stopBatchButton.focus();
        const batchPromise = startFollowerRemovalBatch(records, loaded, {
          reviewedNotes: notedUidsSnapshot,
          cancelSignal: stopController.signal,
          onProgress(progress) {
            batchStatus.waiting = progress.phase === "WAITING";
            batchStatus.current = progress.current;
            batchStatus.currentName =
              progress.record.screenName || progress.record.uid;
            if (progress.phase === "REQUESTING") watchForStalledRequest();
            renderSelectionToolbar();
          },
          onResult(entry) {
            clearStalledRequestWatch();
            if (entry.result.logFailed) logFailures += 1;
            applyRemovalResult(entry.record, entry.result);
          },
        });
        const summary = await batchPromise;
        batchStatus = {
          active: false,
          current: summary.success + summary.failure + summary.uncertain,
          total: summary.total,
          currentName: "",
          stopRequested: summary.stoppedByUser,
          logFailures,
          summary,
        };
      } finally {
        clearStalledRequestWatch();
        batchStatus.active = false;
        for (const control of lockedControls) control.disabled = false;
        syncPresetButtons();
        setPanelExitLocked(false);
      }
      if (!panelRoot?.contains(body) || !isCurrentOwner(owner.uid)) return showToolkitHome();
      // Redraw from the first page: the accounts just removed drop out of the
      // list and the next candidates move up, ready for another batch.
      const focusWasInBatchControls = batchControls.contains(document.activeElement);
      currentPage = 1;
      renderResults(false);
      renderBatchPanel();
      if (focusWasInBatchControls) {
        const result = batchPanel.children[0];
        result.setAttribute("tabindex", "-1");
        result.focus();
      }
    }

    function renderResults(resetPage, notes) {
      if (followerRemovalInFlight || (batchStatus && batchStatus.active)) return;
      if (!panelRoot?.contains(body)) return;
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      clearPendingFilterInput();
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      if (!notes && refreshStoredRemovals() === null) {
        clearNode(body);
        // Preserve the known outcome of any POSTs, but offer no further
        // selections while the protection data cannot be verified.
        currentMatches = [];
        if (batchStatus?.summary) {
          body.append(batchPanel);
          renderBatchPanel();
        }
        body.append(createElement("p", "无法读取移除保护记录。请重新打开粉丝体检或更新粉丝快照。", "wfr-error"));
        if (!batchStatus?.summary?.success) appendManualSnapshotRefresh(body);
        return;
      }
      if (resetPage) {
        currentPage = 1;
        clearSelection();
        batchStatus = null;
        clearNode(batchPanel);
      }
      clearNode(list);
      cardNodes.clear();
      cardMatches.clear();
      cardSelectionInputs.clear();
      // A card that was just removed keeps saying so until the list is next
      // redrawn; from then on it is one of the hidden ones.
      refreshProtection(notes || loadFriendNotesState(owner.uid));
      for (const field of textFilters) {
        // A partially entered number also reports an empty string.
        field.rendered = field.input.validity?.badInput ? null : field.input.value;
      }
      const invalid = filterError();
      const result = filterFollowerSnapshot(snapshot, invalid ? {} : readFilters(), notedUidsSnapshot);
      const matches = sortHygieneMatches(
        result.matches.filter((match) => !successfullyRemovedUids.has(match.record.uid)),
        sortSelect.value
      );
      const hiddenCount = result.matches.length - matches.length;
      currentMatches = matches;
      reconcileSelection();
      summaryLine.textContent =
        "快照：" +
        formatMinute(snapshot.capturedAt) +
        " · API 可见粉丝：" +
        String(snapshot.uniqueRecordCount) +
        (result.filters.activeCount === 0
          ? ""
          : " · 匹配：" +
            String(matches.length) +
            (hiddenCount > 0
              ? "（另有 " + String(hiddenCount) + " 个已移除，不再列出）"
              : ""));
      syncCurrentPreset();
      renderFilterBar(invalid ? normalizeHygieneFilters(readFilters()) : result.filters);
      prompt.textContent = invalid || "点选上方条件查看匹配的粉丝。筛选不会自动勾选账号。";
      prompt.className = invalid ? "wfr-error" : "wfr-muted";
      prompt.hidden = result.filters.activeCount !== 0;
      if (result.filters.activeCount === 0) {
        paginationSummary.textContent = "";
        paginationActions.hidden = true;
        paginationBar.hidden = true;
        currentPageMatches = [];
        currentPagination = null;
        renderPaginationState();
        renderSelectionToolbar();
        return;
      }
      if (matches.length === 0) {
        paginationSummary.textContent =
          notedUidsSnapshot === null &&
          (result.filters.noteMode !== "ALL" || result.filters.noteTag !== "")
            ? "友人档案现在无法读取，暂无法按友人档案或标签筛选。"
            : hiddenCount > 0
              ? "符合筛选条件的粉丝都已移除。"
              : "当前快照中没有符合筛选条件的 API 可见粉丝。";
        paginationActions.hidden = true;
        paginationBar.hidden = false;
        currentPageMatches = [];
        currentPagination = null;
        renderPaginationState();
        renderSelectionToolbar();
        return;
      }
      const pagination = paginateFollowerHygieneMatches(matches, currentPage);
      currentPage = pagination.page;
      currentPageMatches = pagination.records;
      currentPagination = pagination;
      paginationSummary.textContent =
        String(pagination.totalResults) +
        " 个结果 · 第 " +
        String(pagination.page) +
        " / " +
        String(pagination.totalPages) +
        " 页";
      paginationActions.hidden = false;
      paginationBar.hidden = false;
      renderPaginationState();
      for (const match of pagination.records) {
        cardMatches.set(match.record.uid, match);
        list.append(buildFollowerHygieneCard(match, removalState));
      }
      renderSelectionToolbar();
      renderBatchPanel();
    }

    previousButton.addEventListener("click", () => {
      if (batchStatus && batchStatus.active) return;
      if (currentPage <= 1) return;
      currentPage -= 1;
      batchStatus = null;
      renderResults(false);
    });
    nextButton.addEventListener("click", () => {
      if (batchStatus && batchStatus.active) return;
      currentPage += 1;
      batchStatus = null;
      renderResults(false);
    });
    selectCurrentPageButton.addEventListener("click", selectCurrentPage);
    fillSelectionButton.addEventListener("click", fillSelection);
    clearSelectionButton.addEventListener("click", () => {
      if (
        (batchStatus && batchStatus.active) ||
        followerRemovalInFlight || scanBlocked()
      ) {
        return;
      }
      clearSelection();
      renderSelectionToolbar();
    });
    function stopRemovalBatch() {
      if (!batchStatus?.active || batchStatus.stopRequested) return;
      batchStatus.stopController.abort();
      batchStatus.stopRequested = true;
      renderSelectionToolbar();
    }
    stopBatchButton.addEventListener("click", stopRemovalBatch);
    batchRemoveButton.addEventListener("click", () => showBatchConfirmation());

    // Expanding or collapsing is pure view state: it never refilters, never
    // fetches and never writes.
    filterToggle.addEventListener("click", () => {
      filtersExpanded = true;
      renderNoteTagOptions(noteTag.value);
      renderFilterBar(normalizeHygieneFilters(readFilters()));
      (presetSelect.disabled ? collapseButton : presetSelect).focus();
    });
    resetFiltersButton.addEventListener("click", () => {
      if (!canEditFilters(resetFiltersButton)) return;
      applyFilters(normalizeHygieneFilters({}));
      sortSelect.value = "SNAPSHOT";
      presetSelect.value = "";
      presetName.value = "";
      presetStatus.textContent = "";
      syncPresetButtons();
      renderResults(true);
      quickFilters[0].button.focus();
    });
    collapseButton.addEventListener("click", () => {
      filtersExpanded = false;
      renderFilterBar(normalizeHygieneFilters(readFilters()));
      filterToggle.focus();
    });

    renderPresetOptions("");
    presetSelect.addEventListener("change", () => {
      presetStatus.textContent = "";
      syncPresetButtons();
      const chosen = presets.find((preset) => preset.name === presetSelect.value);
      if (!chosen || (batchStatus && batchStatus.active)) return;
      if (chosen.invalidBounds) {
        presetStatus.textContent = "方案中的数量或注册日期无效，未应用此方案。";
        presetSelect.value = "";
        syncPresetButtons();
        return;
      }
      presetName.value = chosen.name;
      applyFilters(chosen.filters);
      renderResults(true);
    });
    async function changePreset(name, filters) {
      if (presetBusy || followerRemovalInFlight || batchStatus?.active || !name) return;
      const deleting = filters === null;
      const original = presets.find((preset) => preset.name === name);
      if (deleting && !original) return;
      presetBusy = true;
      syncPresetButtons();
      try {
        const outcome = await withHygienePresetsLock(owner.uid, () => {
          if (!isCurrentOwner(owner.uid) || !document.body.contains(body)) return { kind: "STALE" };
          const loaded = loadFollowerHygienePresetsForBackup(owner.uid);
          if (!loaded.ok) return { kind: "UNREADABLE" };
          const latest = loaded.state?.presets || [];
          const index = latest.findIndex((preset) => preset.name === name);
          if (JSON.stringify(latest[index]) !== JSON.stringify(original)) {
            return { kind: "CLASH", latest };
          }
          if (index < 0 && latest.length >= FOLLOWER_HYGIENE_PRESET_LIMIT) return { kind: "FULL", latest };
          const next = latest.slice();
          if (deleting) next.splice(index, 1);
          else if (index < 0) next.push({ name, filters });
          else next[index] = { name, filters };
          if (!saveHygienePresets(owner.uid, next)) return { kind: "FAILED", latest };
          return { kind: "SAVED", latest: next };
        });
        if (outcome?.latest) {
          presets = outcome.latest;
          renderPresetOptions(outcome.kind === "SAVED" && !deleting ? name : "");
        }
        if (outcome?.kind === "STALE") {
          presetStatus.textContent = "当前登录账号已变化，未改动方案。";
        } else if (outcome?.kind === "UNREADABLE") {
          presetStatus.textContent = unreadablePresets;
        } else if (outcome?.kind === "CLASH") {
          presetStatus.textContent = "另一个标签页已更改方案“" + name + "”。列表已更新，请核对后再操作。";
        } else if (outcome?.kind === "FULL") {
          presetStatus.textContent = "最多保存 " + String(FOLLOWER_HYGIENE_PRESET_LIMIT) + " 个方案，请先删除一个。";
        } else if (outcome?.kind === "SAVED") {
          presetStatus.textContent = deleting
            ? "已删除方案“" + name + "”。当前筛选条件没有变化。"
            : (original ? "已更新" : "已保存") + "方案“" + name + "”。";
        } else {
          presetStatus.textContent = "无法确认方案是否已" + (deleting ? "删除" : "保存") + "，请重新打开粉丝体检查看。";
        }
      } finally {
        presetBusy = false;
        syncPresetButtons();
      }
    }

    presetSave.addEventListener("click", () => {
      const name = String(presetName.value || "").trim();
      if (name === "" || name.length > FOLLOWER_HYGIENE_PRESET_NAME_MAX) {
        presetStatus.textContent = "请填写不超过 " + FOLLOWER_HYGIENE_PRESET_NAME_MAX + " 个字的方案名称。";
        return;
      }
      const invalid = filterError();
      if (invalid) {
        presetStatus.textContent = invalid;
        return;
      }
      const filters = normalizeHygieneFilters(readFilters());
      if (filters.activeCount === 0) {
        presetStatus.textContent = "请先设置至少一个筛选条件。";
        return;
      }
      return changePreset(name, hygienePresetFilters(filters));
    });
    presetDelete.addEventListener("click", () => changePreset(presetSelect.value, null));

    filterInputs = [
      mode,
      // Not a filter, but it changes which accounts "fill" would take, so it
      // resets the selection exactly as a filter change does.
      sortSelect,
      queryInput.input,
      noteMode,
      noteTag,
      ownerNotFollowing.input,
      unverified.input,
      statusesMax.input,
      statusesMin.input,
      followersMax.input,
      followersMin.input,
      friendsMax.input,
      createdAfter.input,
      createdBefore.input,
      ...sourceInputs.map((entry) => entry.input),
    ];
    const prevDismissHandler = panelDismissHandler;
    panelDismissHandler = () => {
      clearPendingFilterInput();
      if (typeof prevDismissHandler === "function") prevDismissHandler();
    };
    for (const input of filterInputs) {
      const composing = input.tagName === "INPUT" && input.type !== "checkbox"
        ? onCommittedInput(input, () => {
            clearPendingFilterInput();
            filterInputTimer = setTimeout(() => {
              filterInputTimer = null;
              if (body.isConnected !== false) renderResults(true);
            }, 160);
          }, clearPendingFilterInput)
        : null;
      const field = composing ? { input, composing, rendered: null } : null;
      if (field) textFilters.push(field);
      input.addEventListener("change", (event) => {
        if (event.isComposing || composing?.()) return;
        // Blur fires change between pressing a chip and its click. Rebuilding
        // already rendered results here would detach the pressed button.
        if (field && filterInputTimer === null && !input.validity?.badInput &&
            field.rendered === input.value) return;
        clearPendingFilterInput();
        renderResults(true);
      });
    }
    // Disabled together with the filters while a batch runs, but they are not
    // filters themselves and must not trigger a re-filter on their own.
    filterInputs.push(
      ...tagPicker.controls,
      ...quickFilters.map(({ button }) => button),
      filterToggle,
      collapseButton,
      presetSelect,
      presetName,
      presetSave,
      presetDelete,
      resetFiltersButton,
      removalLogButton
    );
    captureHygieneViewState = () => {
      // Browsers expose incomplete numbers and dates as an empty value.
      // Rebuilding the form would silently turn them into unlimited filters.
      const unfinished = filterInputs.find((input) => input.validity?.badInput);
      if (unfinished) {
        filtersExpanded = true;
        renderNoteTagOptions(noteTag.value);
        renderResults(true);
        unfinished.focus();
        return null;
      }
      flushPendingFilterInput();
      return {
        ownerUid: owner.uid,
        snapshotToken: JSON.stringify(snapshot),
        removalResults: { successfullyRemovedUids, messages: removalMessages },
        filters: readFilters(),
        tagLookup: tagPicker.view,
        preset: presetSelect.value,
        presetName: presetName.value,
        draftPreset: presets.find((entry) => entry.name === presetName.value.trim()),
        sort: sortSelect.value,
        page: currentPage,
        scrollTop: Number(body.scrollTop) || 0,
        filtersExpanded,
        selectedUids: [...selectedUids],
      };
    };

    function reloadHygiene() {
      if (isFilterComposing() || panelExitLocked || followerRemovalInFlight || !panelRoot?.contains(body)) return;
      if (!isCurrentOwner(owner.uid)) return showToolkitHome();
      const saved = captureHygieneViewState();
      if (saved) showFollowerHygiene(saved);
    }
    watchRelationshipPanel(body, owner.uid, reloadHygiene, true);
    relationshipPanel.stopRemovalBatch = stopRemovalBatch;
    // A manual scan can run behind the menu, or an automatic one can start
    // while a list is open. Never carry a confirmation over a task boundary.
    relationshipPanel.onScanChange = () => {
      if (wasScanning === scanning() || !body.contains(scanNotice)) return;
      wasScanning = scanning();
      dismissSingleConfirmation();
      invalidateBatchConfirmation();
      if (!wasScanning) {
        const fresh = loadFollowerState(owner.uid);
        staleSnapshot = !fresh.ok || (fresh.raw !== loaded.raw &&
          JSON.stringify(fresh.state.latestSnapshot) !== JSON.stringify(snapshot));
      }
      renderScanNotice();
      refreshVisibleCards();
      renderSelectionToolbar();
      if (batchStatus) renderBatchPanel();
    };
    if (restoredView !== null) {
      if (isPlainObject(restoredView.filters)) {
        // These are the same tab's input values, including any errors that
        // must still prevent removal when returning from the log.
        applyFilters(restoredView.filters);
      }
      tagPicker.restore(restoredView.tagLookup);
      const draftName = restoredView.presetName || "";
      const currentPreset = presets.find((entry) => entry.name === draftName.trim());
      // Keep the pre-navigation baseline, including an unused draft name.
      // Reloading the options alone would make a concurrent save look reviewed.
      if (draftName && JSON.stringify(currentPreset) !== JSON.stringify(restoredView.draftPreset)) {
        if (storedPresets.ok) {
          presetStatus.textContent = "另一个标签页已更改同名方案。已保留筛选条件，请核对后重新填写方案名称。";
        }
      } else {
        presetName.value = draftName;
        presetSelect.value = restoredView.preset || "";
      }
      if (
        typeof restoredView.sort === "string" &&
        FOLLOWER_HYGIENE_SORTS.some(([value]) => value === restoredView.sort)
      ) {
        sortSelect.value = restoredView.sort;
      }
      filtersExpanded = Boolean(restoredView.filtersExpanded);
      if (
        typeof restoredView.page === "number" &&
        Number.isFinite(restoredView.page) &&
        restoredView.page >= 1
      ) {
        currentPage = Math.floor(restoredView.page);
      }
      if (sameSnapshot && Array.isArray(restoredView.selectedUids)) {
        for (const uid of restoredView.selectedUids) {
          if (
            normalizeStableUid(uid) === uid &&
            !successfullyRemovedUids.has(uid) &&
            selectedUids.size < FOLLOWER_BATCH_MAX_SELECTION
          ) {
            selectedUids.add(uid);
          }
        }
      }
      renderResults(false);
      if (
        typeof restoredView.scrollTop === "number" &&
        Number.isFinite(restoredView.scrollTop) &&
        restoredView.scrollTop > 0
      ) {
        body.scrollTop = restoredView.scrollTop;
      }
    } else {
      renderResults(true);
    }
  }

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

  // Friend Notes in the feed: a small entry beside the outer author of a Home or
  // Latest card, and one card-sized popover that reuses the Friend Notes editor.
  // Nothing new is stored: the entry state is derived from the existing notes
  // and relationship states, and the page's own nickname is only ever compared
  // with them, never recorded.
  const SHOW_FEED_FRIEND_NOTES_KEY =
    "weiboToolkit.page.showFeedFriendNotes.v1";
  const FEED_FRIEND_NOTE_CARD_ID = "wfr-feed-note-card";
  const FEED_FRIEND_NOTE_HAS_CLASS = "wfr-feed-note-has";

  // { ownerUid, data, entries: Map<card node, entry>, stale }. data is null when
  // the notes cannot be read, in which case no entry is shown at all.
  let feedFriendNotes = null;
  // { ownerUid, subjectUid, editor, root, notice, entry, onKeydown, ... }
  let feedFriendNoteCard = null;
  const suspendedFeedDrafts = new Map();

  function anyFriendNoteEditorHasUnsavedChanges() {
    return Boolean(
      panelHoldsUnsavedNote() ||
        [...suspendedProfileDrafts.values(), ...suspendedPanelDrafts.values(), ...suspendedFeedDrafts.values()]
          .some((view) => view.editor.hasUnsavedChanges()) ||
        (profileFriendNotesContext !== null &&
          profileFriendNotesContext.editor &&
          profileFriendNotesContext.editor.hasUnsavedChanges()) ||
        (feedFriendNoteCard !== null &&
          feedFriendNoteCard.editor.hasUnsavedChanges())
    );
  }

  function feedFriendNotesActiveForRoute() {
    return Boolean(
      pageCleanupPreferences.showFeedFriendNotes && isPageEnhancementFeedRoute()
    );
  }

  function feedLinkPath(link) {
    const attribute =
      typeof link.getAttribute === "function" ? link.getAttribute("href") : null;
    const href =
      typeof attribute === "string" && attribute !== "" ? attribute : link.href;
    if (typeof href !== "string" || href === "") return null;
    try {
      const url = new URL(href, WEIBO_MAIN_ORIGIN);
      return url.origin === WEIBO_MAIN_ORIGIN ? url.pathname : null;
    } catch (_) {
      return null;
    }
  }

  // Who wrote the outer post of this card, or null when the page does not prove
  // it. Only links inside the resolved outer header are evidence, so a reposted
  // author, a mention in the body and a commenter can never be candidates.
  //
  // The post's own permalink, /<UID>/<post id>, is required: it names the author
  // of exactly this post. Every /u/<UID> profile link in the same header must
  // agree with it, and all permalinks must agree with each other; any
  // disagreement skips the card. The post id segment is never read as a UID,
  // nicknames are never matched, and a custom-domain profile link is simply not
  // evidence.
  //
  // pageName is the header's own text for a /u/<UID> link of that author, used
  // for display and comparison only; it is null when absent or ambiguous.
  function resolveFeedAuthorIdentity(card) {
    const header = resolvePageFeedPromotionHeader(card);
    if (!header || typeof header.querySelectorAll !== "function") return null;
    let uid = null;
    let anchor = null;
    const profileLinks = [];
    for (const link of header.querySelectorAll("a")) {
      const path = feedLinkPath(link);
      if (path === null) continue;
      const profileUid = parseProfileUidFromPath(path);
      if (profileUid !== null) {
        profileLinks.push({ uid: profileUid, link });
        continue;
      }
      const post = /^\/([1-9]\d*)\/[A-Za-z0-9]+\/?$/.exec(path);
      if (!post) continue;
      if (uid !== null && uid !== post[1]) return null;
      if (uid === null) {
        uid = post[1];
        anchor = link;
      }
    }
    if (uid === null || normalizeStableUid(uid) !== uid || !anchor.parentNode) {
      return null;
    }
    if (profileLinks.some((candidate) => candidate.uid !== uid)) return null;
    const names = new Set();
    for (const candidate of profileLinks) {
      const text = normalizeLatestRecommendedBadgeText(
        candidate.link.textContent
      );
      if (text !== "") names.add(text);
    }
    // A pure repost can render its author as a usercard span rather than a
    // profile link. This identifies the display node only: the permalink and
    // matching numeric profile links above still establish the author UID.
    const nameSpans = Array.from(header.querySelectorAll("span")).filter(
      (span) => {
        const text = normalizeLatestRecommendedBadgeText(span.textContent);
        return (
          text !== "" &&
          span.getAttribute("title") === text &&
          span.getAttribute("usercard") === `name=@${text}`
        );
      }
    );
    const nameSpan = nameSpans.length === 1 ? nameSpans[0] : null;
    return {
      uid,
      anchor,
      // Several links can name the same verified author with different text
      // (for example the nickname and a repost label). That makes pageName
      // ambiguous, but does not invalidate the first text-bearing author link
      // as an insertion point. UID conflicts were already rejected above.
      entryAnchor:
        (nameSpan &&
          (nearestAncestorTagBefore(nameSpan, header, "A") || nameSpan)) ||
        profileLinks.find(
          (candidate) =>
            normalizeLatestRecommendedBadgeText(candidate.link.textContent) !== ""
        )?.link || anchor,
      header,
      pageName: nameSpan
        ? normalizeLatestRecommendedBadgeText(nameSpan.textContent)
        : names.size === 1 ? [...names][0] : null,
    };
  }

  // Imported names have no length limit. Bound the fixed header and tooltip
  // by Unicode code point, leaving the complete record in the scrollable body.
  function feedNamePreview(name) {
    const limit = 32;
    if (name.length <= limit) return normalizeLatestRecommendedBadgeText(name);
    const chars = Array.from(name.slice(0, limit * 2 + 1));
    return normalizeLatestRecommendedBadgeText(chars.length > limit ? chars.slice(0, limit).join("") + "…" : name);
  }

  // Historical names are already unique and exclude currentName. Count
  // differences without copying that history into every visible feed card.
  function feedNicknameHintText(pageName, { currentName, historicalNames }) {
    if (typeof pageName !== "string" || pageName === "") return "";
    let latest = currentName === pageName ? null : currentName;
    let count = latest === null ? 0 : 1;
    for (let i = historicalNames.length - 1; i >= 0; i--) {
      if (historicalNames[i] === pageName) continue;
      latest ??= historicalNames[i];
      count += 1;
    }
    if (!count) return "";
    const name = feedNamePreview(latest);
    return count === 1
      ? `本地曾记录为：${name}`
      : `本地曾记录为：${name} 等 ${count} 个`;
  }

  // One read of each state per activation, shared by every card. The verified
  // notes map and the pre-indexed local facts are reused until the data is
  // reloaded as a whole.
  function loadFeedFriendNotesData(ownerUid) {
    const notes = loadFriendNotesState(ownerUid);
    if (!notes.ok) return null;
    const friend = loadState(ownerUid);
    const follower = loadFollowerState(ownerUid);
    return {
      notes: notes.state.notes,
      factsIndex: buildProfileLocalFactsIndex(
        friend.ok ? friend.state : null,
        follower.ok ? follower.state : null
      ),
    };
  }

  function feedFriendNoteFacts(uid) {
    return feedFriendNotes.data.factsIndex.get(uid);
  }

  function reloadFeedFriendNotesData() {
    const runtime = feedFriendNotes;
    if (runtime === null) return;
    runtime.data = loadFeedFriendNotesData(runtime.ownerUid);
    runtime.stale = false;
    if (runtime.data === null) {
      clearFeedFriendNoteEntries();
      return;
    }
    const card = feedFriendNoteCard;
    if (card && card.ownerUid === runtime.ownerUid) {
      card.renderFacts(feedFriendNoteFacts(card.subjectUid));
    }
    for (const entry of runtime.entries.values()) {
      renderFeedFriendNoteEntry(entry, entry.pageName);
    }
  }

  // Relationship data can change while the Toolkit panel is open or when an
  // automatic update finishes. The cache is only flagged here and re-read by
  // the next reconcile, once no panel is open.
  function markFeedFriendNotesStale() {
    if (feedFriendNotes === null) return;
    feedFriendNotes.stale = true;
    schedulePageFeedReconcile();
  }

  // Decides whether the feed entries are active for this reconcile and keeps the
  // runtime in step with the option, the route and the logged-in owner.
  function syncFeedFriendNotes() {
    if (!feedFriendNotesActiveForRoute()) {
      teardownFeedFriendNotes();
      return false;
    }
    const owner = determineCurrentUid();
    if (!owner.ok) {
      teardownFeedFriendNotes();
      return false;
    }
    if (
      (feedFriendNotes !== null && feedFriendNotes.ownerUid !== owner.uid) ||
      (feedFriendNoteCard !== null && feedFriendNoteCard.ownerUid !== owner.uid)
    ) {
      teardownFeedFriendNotes();
    }
    const draft = suspendedFeedDrafts.get(owner.uid);
    if (draft && !feedFriendNoteCard) {
      suspendedFeedDrafts.delete(owner.uid);
      if (draft.editor.hasUnsavedChanges()) mountFeedFriendNoteCard(draft);
    }
    if (feedFriendNotes === null) {
      feedFriendNotes = {
        ownerUid: owner.uid,
        data: null,
        entries: new Map(),
        stale: false,
      };
      reloadFeedFriendNotesData();
    } else if (feedFriendNotes.stale && panelRoot === null) {
      reloadFeedFriendNotesData();
    }
    return feedFriendNotes.data !== null;
  }

  // Writes only when what should be shown has changed, so reconciling an
  // unchanged card touches nothing.
  function renderFeedFriendNoteEntry(entry, pageName) {
    const data = feedFriendNotes.data;
    const hasNote = hasOwn(data.notes, entry.uid);
    const hint = feedNicknameHintText(pageName, feedFriendNoteFacts(entry.uid));
    const signature = JSON.stringify([hasNote, pageName, hint]);
    entry.pageName = pageName;
    if (entry.signature === signature) return;
    entry.signature = signature;
    const who = pageName === null ? "这位作者" : feedNamePreview(pageName);
    entry.hasNote = hasNote;
    setToolkitClass(entry.button, FEED_FRIEND_NOTE_HAS_CLASS, hasNote);
    entry.button.setAttribute(
      "aria-label",
      hasNote
        ? `友人档案：已为${who}写过备注，打开查看${hint === "" ? "" : `；${hint}`}`
        : `友人档案：为${who}写备注${hint === "" ? "" : `；${hint}`}`
    );
    const baseTitle = hasNote ? "查看友人档案" : "为这位作者写备注";
    entry.button.setAttribute(
      "title",
      hint === "" ? baseTitle : `${baseTitle}（${hint}）`
    );
    setToolkitClass(entry.button, "wfr-feed-note-has-hint", hint !== "");
    entry.hintText = hint;
  }

  // An entry belongs to one owner and one author for its whole life. When a
  // recycled node starts showing another author, the old entry is removed and
  // marked inactive, and a new one is created; nothing is ever re-pointed.
  function createFeedFriendNoteEntry(ownerUid, uid, card) {
    const wrapper = createElement("span", null, "wfr-feed-note wfr-root");
    applyThemeToRoot(wrapper);
    const button = createFriendNoteButton("", "wfr-feed-note-entry");
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    wrapper.append(button);
    const entry = {
      ownerUid,
      uid,
      card,
      header: null,
      wrapper,
      button,
      hintText: "",
      hasNote: false,
      pageName: null,
      signature: null,
      active: true,
    };
    button.addEventListener("click", (event) => {
      // The header itself may be a link target; the entry is not part of it.
      if (event && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      if (event && typeof event.stopPropagation === "function") {
        event.stopPropagation();
      }
      // The node may already show another post while the batched pass that
      // would re-bind it has not run yet. Nothing is opened on the strength of
      // what the entry used to mean: the page is brought up to date instead.
      if (!feedFriendNoteEntryIsCurrent(entry)) {
        installLatestFeedRecommendationFilter();
        return;
      }
      toggleFeedFriendNoteCard(entry);
    });
    return entry;
  }

  // Decided at the moment of the click, from the page as it is now: the entry
  // must still be the one registered for its node, that node must still be in
  // the live feed root, the option, route and owner must still hold, and the
  // node's own header must still prove the same author UID.
  function feedFriendNoteEntryIsCurrent(entry) {
    const runtime = feedFriendNotes;
    if (
      runtime === null ||
      runtime.data === null ||
      !entry.active ||
      runtime.entries.get(entry.card) !== entry ||
      runtime.ownerUid !== entry.ownerUid ||
      !feedFriendNotesActiveForRoute()
    ) {
      return false;
    }
    const owner = determineCurrentUid();
    if (!owner.ok || owner.uid !== entry.ownerUid) return false;
    const root = latestRecommendedRoot;
    if (
      !root ||
      findLatestFeedRoot() !== root ||
      !root.contains(entry.card) ||
      !entry.card.contains(entry.wrapper) ||
      hasClass(entry.card, LATEST_RECOMMENDED_HIDDEN_CLASS)
    ) {
      return false;
    }
    const identity = resolveFeedAuthorIdentity(entry.card);
    return identity !== null && identity.uid === entry.uid;
  }

  function removeFeedFriendNoteEntry(card, entry) {
    entry.active = false;
    if (entry.wrapper.parentNode) {
      entry.wrapper.parentNode.removeChild(entry.wrapper);
    }
    if (feedFriendNotes !== null) feedFriendNotes.entries.delete(card);
    releaseFeedFriendNoteCardEntry(entry);
  }

  function reconcileFeedFriendNoteCard(card) {
    const runtime = feedFriendNotes;
    let entry = runtime.entries.get(card) || null;
    const identity = hasClass(card, LATEST_RECOMMENDED_HIDDEN_CLASS)
      ? null
      : resolveFeedAuthorIdentity(card);
    if (identity === null || identity.uid === runtime.ownerUid) {
      if (entry !== null) removeFeedFriendNoteEntry(card, entry);
      return;
    }
    if (entry !== null && entry.uid !== identity.uid) {
      removeFeedFriendNoteEntry(card, entry);
      entry = null;
    }
    if (entry === null) {
      entry = createFeedFriendNoteEntry(runtime.ownerUid, identity.uid, card);
      runtime.entries.set(card, entry);
    }
    entry.header = identity.header;
    // A small entry belongs beside the verified author name. When the header
    // has no unambiguous name link, the post permalink remains the fallback.
    // Both are insertion points only; the permalink still proves the UID.
    const anchor = identity.entryAnchor;
    const parent = anchor.parentNode;
    if (
      entry.wrapper.parentNode !== parent ||
      anchor.nextSibling !== entry.wrapper
    ) {
      const next = anchor.nextSibling;
      if (next) parent.insertBefore(entry.wrapper, next);
      else parent.append(entry.wrapper);
    }
    renderFeedFriendNoteEntry(entry, identity.pageName);
  }

  function pruneFeedFriendNoteEntries(root) {
    for (const [card, entry] of [...feedFriendNotes.entries]) {
      if (!root.contains(card)) removeFeedFriendNoteEntry(card, entry);
    }
  }

  function clearFeedFriendNoteEntries() {
    if (feedFriendNotes === null) return;
    for (const [card, entry] of [...feedFriendNotes.entries]) {
      removeFeedFriendNoteEntry(card, entry);
    }
  }

  // Leaving the feed, turning the option off or losing the owner removes every
  // Toolkit node, the open card and its listeners.
  function teardownFeedFriendNotes() {
    clearFeedFriendNoteEntries();
    // Removing the entry already docked its draft. Keep it accessible on
    // the new route, but detach the whole card if the owner has changed.
    const card = feedFriendNoteCard;
    if (card && !card.editor.hasUnsavedChanges()) closeFeedFriendNoteCard(false);
    else if (card && !isCurrentOwner(card.ownerUid)) {
      suspendedFeedDrafts.set(card.ownerUid, card);
      closeFeedFriendNoteCard(false);
    }
    feedFriendNotes = null;
  }

  function applyFeedFriendNotesTheme() {
    if (feedFriendNotes !== null) {
      for (const entry of feedFriendNotes.entries.values()) {
        applyThemeToRoot(entry.wrapper);
      }
    }
    if (feedFriendNoteCard !== null) applyThemeToRoot(feedFriendNoteCard.root);
  }

  // The same-tab save hook: the saved record itself is the new state, so the
  // cache and the entries of that author are updated without reading storage.
  function applyFeedFriendNoteSaved(ownerUid, subjectUid, record) {
    const runtime = feedFriendNotes;
    if (
      runtime === null ||
      runtime.data === null ||
      runtime.ownerUid !== ownerUid
    ) {
      return;
    }
    const notes = { ...runtime.data.notes };
    if (record === null) delete notes[subjectUid];
    else notes[subjectUid] = record;
    runtime.data.notes = notes;
    for (const entry of runtime.entries.values()) {
      if (entry.uid === subjectUid) {
        renderFeedFriendNoteEntry(entry, entry.pageName);
      }
    }
  }

  function setFeedFriendNoteCardNotice(card, text) {
    card.notice.textContent = text;
  }

  const FEED_FRIEND_NOTE_CARD_MARGIN = 12;
  const FEED_FRIEND_NOTE_CARD_DOCKED_CLASS = "wfr-feed-note-card-docked";

  // Where an anchored card goes, in viewport coordinates. Below the entry if it
  // fits, otherwise above it if that fits. Whatever was chosen is then clamped
  // into the viewport, which is also the answer when neither side has room (the
  // card may cover the entry) and while the entry is scrolled out of view. The
  // card is never taller than the usable viewport (its body scrolls instead),
  // so the clamp can always be satisfied.
  function feedFriendNoteCardMaxHeight(viewportHeight) {
    return Math.max(
      120,
      Math.min(560, viewportHeight - FEED_FRIEND_NOTE_CARD_MARGIN * 2)
    );
  }

  function computeFeedFriendNoteCardPlacement(anchor, size, viewport) {
    const margin = FEED_FRIEND_NOTE_CARD_MARGIN;
    const gap = 6;
    const maxHeight = feedFriendNoteCardMaxHeight(viewport.height);
    const height = Math.min(size.height, maxHeight);
    const width = Math.min(size.width, Math.max(0, viewport.width - margin * 2));
    const lowest = Math.max(margin, viewport.height - margin - height);
    const below = anchor.bottom + gap;
    const above = anchor.top - gap - height;
    const fitsBelow = below + height <= viewport.height - margin;
    const top = !fitsBelow && above >= margin ? above : below;
    return {
      maxHeight,
      left: Math.max(
        margin,
        Math.min(anchor.left, viewport.width - width - margin)
      ),
      top: Math.max(margin, Math.min(top, lowest)),
    };
  }

  function setFeedFriendNoteCardStyle(root, property, value) {
    if (root.style[property] !== value) root.style[property] = value;
  }

  // Runs when the card opens and whenever its size, the window or the scroll
  // position changes; all of those listeners exist only while a card is open.
  // An anchored card follows its entry. A card that has lost its entry is
  // docked to the viewport instead, so its controls can never scroll away.
  function positionFeedFriendNoteCard(event) {
    const card = feedFriendNoteCard;
    if (card === null || typeof window === "undefined") return;
    if (event?.type === "scroll" && event.target?.nodeType === 1 && card.root.contains(event.target)) return;
    const viewport = {
      width: Number(window.innerWidth) || 0,
      height: Number(window.innerHeight) || 0,
    };
    if (!(viewport.width > 0) || !(viewport.height > 0)) return;
    const docked = card.entry === null;
    setToolkitClass(card.root, FEED_FRIEND_NOTE_CARD_DOCKED_CLASS, docked);
    if (
      docked ||
      typeof card.entry.button.getBoundingClientRect !== "function" ||
      typeof card.root.getBoundingClientRect !== "function"
    ) {
      setFeedFriendNoteCardStyle(
        card.root,
        "maxHeight",
        `${feedFriendNoteCardMaxHeight(viewport.height)}px`
      );
      setFeedFriendNoteCardStyle(card.root, "left", "");
      setFeedFriendNoteCardStyle(card.root, "top", "");
      return;
    }
    const placement = computeFeedFriendNoteCardPlacement(
      card.entry.button.getBoundingClientRect(),
      card.root.getBoundingClientRect(),
      viewport
    );
    setFeedFriendNoteCardStyle(
      card.root,
      "maxHeight",
      `${placement.maxHeight}px`
    );
    setFeedFriendNoteCardStyle(
      card.root,
      "left",
      `${Math.round(placement.left + (Number(window.scrollX) || 0))}px`
    );
    setFeedFriendNoteCardStyle(
      card.root,
      "top",
      `${Math.round(placement.top + (Number(window.scrollY) || 0))}px`
    );
  }

  // Called when the entry a card was opened from stops representing its author
  // (the node was recycled, removed, or the feed root was replaced). A card with
  // nothing unsaved is closed. A card holding typed input is kept and docked to
  // the viewport, clearly labelled, because it is bound to the owner and
  // subject UID it was opened for, not to the node.
  function releaseFeedFriendNoteCardEntry(entry) {
    const card = feedFriendNoteCard;
    if (card === null || card.entry !== entry) return;
    if (!card.editor.hasUnsavedChanges()) {
      closeFeedFriendNoteCard(false);
      return;
    }
    card.entry = null;
    setFeedFriendNoteCardNotice(
      card,
      `原微博已不在页面上。此卡片仍属于 UID ${card.subjectUid}，你的输入已保留，卡片已停靠在窗口左下角。`
    );
    positionFeedFriendNoteCard();
  }

  function closeFeedFriendNoteCard(restoreFocus) {
    const card = feedFriendNoteCard;
    if (card === null) return;
    feedFriendNoteCard = null;
    syncBeforeUnloadGuard();
    if (typeof document.removeEventListener === "function") {
      document.removeEventListener("keydown", card.onKeydown);
      document.removeEventListener("click", card.onDocumentClick, true);
    }
    if (
      typeof window !== "undefined" &&
      typeof window.removeEventListener === "function"
    ) {
      window.removeEventListener("scroll", positionFeedFriendNoteCard, true);
      window.removeEventListener("resize", positionFeedFriendNoteCard);
    }
    if (card.resizeObserver) card.resizeObserver.disconnect();
    if (card.root.parentNode) card.root.parentNode.removeChild(card.root);
    const entry = card.entry;
    if (entry === null) return;
    entry.button.setAttribute("aria-expanded", "false");
    // Focus returns only to an entry that still exists and still stands for the
    // author this card was about.
    if (
      restoreFocus &&
      entry.active &&
      entry.uid === card.subjectUid &&
      entry.wrapper.parentNode &&
      entry.button.isConnected !== false
    ) {
      focusFriendNoteControl(entry.button);
    }
  }

  // A close the user asked for never discards typed input.
  function requestCloseFeedFriendNoteCard(restoreFocus) {
    const card = feedFriendNoteCard;
    if (card === null) return true;
    if (card.editor.hasUnsavedChanges()) {
      setFeedFriendNoteCardNotice(
        card,
        "有尚未保存的输入。请先保存或取消，再关闭卡片。"
      );
      focusFriendNoteControl(card.root);
      return false;
    }
    closeFeedFriendNoteCard(restoreFocus);
    return true;
  }

  function toggleFeedFriendNoteCard(entry) {
    const current = feedFriendNoteCard;
    if (current !== null && current.entry === entry) {
      requestCloseFeedFriendNoteCard(true);
      return;
    }
    // Only one card at a time, and never at the cost of another card's draft.
    if (!requestCloseFeedFriendNoteCard(false)) return;
    openFeedFriendNoteCard(entry);
  }

  function openFeedFriendNoteCard(entry) {
    const runtime = feedFriendNotes;
    const owner = determineCurrentUid();
    if (
      runtime === null ||
      !entry.active ||
      !owner.ok ||
      owner.uid !== entry.ownerUid ||
      runtime.ownerUid !== entry.ownerUid
    ) {
      return;
    }
    // Opening re-reads local state, so a note saved in another tab is shown
    // rather than the copy cached when the feed was first processed.
    reloadFeedFriendNotesData();
    if (runtime.data === null || !entry.active) return;

    // From here on the card is bound to these two UIDs, not to the node.
    const ownerUid = entry.ownerUid;
    const subjectUid = entry.uid;
    const facts = feedFriendNoteFacts(subjectUid);
    const record = hasOwn(runtime.data.notes, subjectUid)
      ? runtime.data.notes[subjectUid]
      : null;

    const root = createElement("div", null, "wfr-feed-note-card wfr-root");
    root.id = FEED_FRIEND_NOTE_CARD_ID;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "友人档案");
    root.setAttribute("tabindex", "-1");
    applyThemeToRoot(root);

    const head = createElement("div", null, "wfr-feed-note-card-head");
    const title = createElement("p", null, "wfr-feed-note-card-title");
    const pageName = entry.pageName;
    const closeButton = createFriendNoteButton("关闭");
    closeButton.setAttribute("aria-label", "关闭友人档案卡片");
    head.append(title, closeButton);

    const notice = createElement("p", "", "wfr-error wfr-feed-note-card-notice");
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");

    const editor = buildFriendNoteEditor({
      ownerUid,
      subjectUid,
      record,
      compact: true,
      onSaved: syncFriendNoteViews,
    });

    const observed = createElement("div", null, "wfr-profile-notes-observed");
    // The feed may refresh while a draft is open or docked. Update only
    // the recorded facts for the original UID, never the editor or its token.
    let factsSignature;
    function renderFacts(latest) {
      const signature = JSON.stringify(latest);
      if (signature === factsSignature) return;
      factsSignature = signature;
      clearNode(title);
      const shownName = pageName ?? latest.currentName;
      if (shownName !== null) title.append(createElement("strong", feedNamePreview(shownName)));
      title.append(createElement("span", `UID ${subjectUid}`, "wfr-muted"));
      clearNode(observed);
      observed.append(
        createElement("p", "Toolkit 本地观察记录（非实时）", "wfr-profile-notes-subhead")
      );
      const rows = friendNoteObservedRows(latest);
      if (rows.length === 0) {
        observed.append(createElement("p", "暂无此账号的本地昵称或关系记录。", "wfr-profile-row"));
      }
      for (const row of rows) {
        if (row.names) {
          observed.append(nicknameDisclosure(row.label, row.names));
          continue;
        }
        if (row.value.length <= 120) {
          addProfileLine(observed, row.label, row.value, row.exactTime);
          continue;
        }
        const details = createElement("details", null, "wfr-profile-row");
        const full = createElement("p", row.value);
        if (row.exactTime) full.title = formatMinute(row.exactTime);
        details.append(createElement("summary", row.label), full);
        observed.append(details);
      }
    }
    renderFacts(facts);

    const actions = createElement(
      "div",
      null,
      "wfr-actions wfr-compact-actions"
    );
    const detailButton = createFriendNoteButton("完整档案");
    actions.append(createFriendNoteProfileLink(subjectUid), detailButton);

    // The head and the notice stay put; everything else scrolls inside the
    // card when it is taller than the space the viewport leaves it.
    const body = createElement("div", null, "wfr-feed-note-card-body");
    body.append(editor.root, observed, actions);
    root.append(head, notice, body);

    const card = {
      ownerUid,
      subjectUid,
      editor,
      renderFacts,
      root,
      notice,
      entry,
      resizeObserver: null,
      onKeydown: (event) => {
        if (
          panelRoot !== null ||
          !event ||
          event.defaultPrevented ||
          !root.contains(document.activeElement) ||
          isFriendNoteImeKeyEvent(event)
        ) {
          return;
        }
        if (event.key === "Escape" && !isTextEntryElement(event.target)) {
          event.preventDefault();
          event.stopPropagation?.();
          requestCloseFeedFriendNoteCard(true);
          return;
        }
        if (event.key === "Tab") {
          trapDialogTabKey(event, root);
        }
      },
      onDocumentClick: (event) => {
        const target = event && event.target;
        if (
          !target ||
          root.contains(target) ||
          (card.entry !== null && card.entry.wrapper.contains(target))
        ) {
          return;
        }
        // Clicking elsewhere dismisses a card that has nothing to lose; a card
        // with typed input stays until it is saved or cancelled.
        if (!editor.hasUnsavedChanges()) closeFeedFriendNoteCard(false);
      },
    };
    closeButton.addEventListener("click", () =>
      requestCloseFeedFriendNoteCard(true)
    );
    detailButton.addEventListener("click", () => {
      if (requestCloseFeedFriendNoteCard(false)) {
        showFriendNoteDetail(ownerUid, subjectUid, null);
      }
    });

    mountFeedFriendNoteCard(card);
    // New and existing records both open in view mode.
    focusFriendNoteControl(root);
  }

  function mountFeedFriendNoteCard(card) {
    const { root, entry } = card;
    feedFriendNoteCard = card;
    document.body.append(root);
    if (entry) entry.button.setAttribute("aria-expanded", "true");
    positionFeedFriendNoteCard();
    if (typeof document.addEventListener === "function") {
      document.addEventListener("keydown", card.onKeydown);
      document.addEventListener("click", card.onDocumentClick, true);
    }
    if (
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
    ) {
      window.addEventListener("scroll", positionFeedFriendNoteCard, {
        capture: true,
        passive: true,
      });
      window.addEventListener("resize", positionFeedFriendNoteCard);
    }
    // Switching between view and edit, adding tags, a conflict box and a
    // finished save or delete all change the card's height.
    if (typeof ResizeObserver === "function") {
      card.resizeObserver = new ResizeObserver(positionFeedFriendNoteCard);
      card.resizeObserver.observe(root);
    }
    syncBeforeUnloadGuard();
  }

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
    return lines.concat(buildExportMarkdownTable(
      EVENT_EXPORT_COLUMNS, ordered.map(eventExportRow)
    ), "").join("\n");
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
        (!isValidFriendNotesState(backup.friendNotes, backup.ownerUid) ||
          hasOwn(backup.friendNotes.notes, backup.ownerUid))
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
    label: "粉丝快照和变化记录",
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
    if (typeof rawValue === "string") return "str:" + rawValue;
    // Unexpected storage types are recoverable only if the comparison
    // preserves their contents. JSON alone silently drops undefined fields
    // and makes non-finite numbers indistinguishable from null.
    const json = JSON.stringify(rawValue, function (key, value) {
      if (Object.is(value, this[key]) && (
        value === null || typeof value === "string" || typeof value === "boolean" ||
        (Number.isFinite(value) && !Object.is(value, -0)) ||
        Array.isArray(value) || Object.prototype.toString.call(value) === "[object Object]"
      )) return value;
      throw new TypeError("Cannot compare damaged storage value");
    });
    return "bad:" + typeof rawValue + ":" + json;
  }

  function encodeBackupTarget(spec, backupValue) {
    if (backupValue === null) {
      return { isDelete: true, storedValue: null, token: null };
    }
    // A backup may predate an already reconciled removal. Store this flag
    // atomically with the snapshot so even an identical restored list needs
    // a fresh observation before it can authorize another removal.
    if (spec === FOLLOWER_RESTORE && backupValue.latestSnapshot?.records.length) {
      backupValue = { ...backupValue, latestSnapshot: { ...backupValue.latestSnapshot, requiresRemovalRefresh: true } };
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

  // Caller holds this domain's lock. The token includes the stored type:
  // GM can return a fresh object on each read of the same damaged value.
  function writeRestoreDomain(ownerUid, spec, target, expectedToken) {
    if (!isCurrentOwner(ownerUid)) {
      return { ok: false, mutationAttempted: false, failureKind: "OWNER_UID_MISMATCH" };
    }
    const current = readRestoreDomain(spec, ownerUid);
    if (!current.ok) return { ...current, mutationAttempted: false };
    if (current.token !== expectedToken) {
      return { ok: false, mutationAttempted: false, failureKind: "CONCURRENT_MODIFICATION" };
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

  // Other tabs wait only for multi-domain restores. A UI refresh must never
  // compete with the non-queueing task lock used by scans and removals.
  function relationshipRestoreLockName(ownerUid) {
    return "weibo-toolkit-relationship-restore-" + ownerUid;
  }

  async function restoreValidatedBackup(validated, ...preview) {
    if (!isCurrentOwner(validated.ownerUid)) {
      return { ok: false, failureKind: "BACKUP_RESTORE_ERROR", reason: "OWNER_UID_MISMATCH" };
    }
    return withRelationshipTaskLock(
      validated.ownerUid,
      () => withExclusiveStateLock(relationshipRestoreLockName(validated.ownerUid), async () => {
        try {
          return await writeValidatedBackup(validated, ...preview);
        } catch (_) {
          return restoreStateUncertain();
        }
      })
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

    const ownerUid = validated.ownerUid;
    const radarToken = restoreValueToken(RADAR_RESTORE, expectedCurrentRaw);
    const radarTarget = {
      storedValue: validated.stateSerialized,
      token: restoreValueToken(RADAR_RESTORE, validated.stateSerialized),
    };
    const initial = await withFriendRadarStateLock(ownerUid, () => {
      if (!isCurrentOwner(ownerUid)) {
        return { ok: false, failureKind: "BACKUP_RESTORE_ERROR", reason: "OWNER_UID_MISMATCH" };
      }
      // Check all known conflicts before the first write. Each domain also
      // compares its value with the preview immediately before replacing it.
      for (const [spec, token] of remaining) {
        if (spec === NOTES_RESTORE) continue;
        const current = readRestoreDomain(spec, ownerUid);
        if (!current.ok) return current;
        if (current.token !== token) {
          return { ok: false, failureKind: "CONCURRENT_MODIFICATION", previewDomain: spec.label };
        }
      }
      const written = writeRestoreDomain(ownerUid, RADAR_RESTORE, radarTarget, radarToken);
      if (!written.ok) {
        if (written.outcomeUnknown) return restoreStateUncertain();
        if (!written.mutationAttempted && written.failureKind === "CONCURRENT_MODIFICATION") {
          return { ...written, previewDomain: "关系雷达数据" };
        }
        return { ...written, unchanged: true };
      }
      const reloaded = loadState(ownerUid);
      if (!reloaded.ok || reloaded.raw !== validated.stateSerialized) return restoreStateUncertain();
      return { ...written, state: reloaded.state };
    });
    if (!initial.ok) return initial;

    const committed = [{ spec: RADAR_RESTORE, ...initial }];
    for (const [spec, expectedToken] of remaining) {
      const target = encodeBackupTarget(spec, validated[spec.key]);
      const result = await spec.withLock(ownerUid, () => writeRestoreDomain(ownerUid, spec, target, expectedToken));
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

  function compareRestoreNotes(current, backup) {
    const diff = { added: [], changed: [], removed: [], timeOnly: [], identical: 0 };
    for (const uid of new Set([...Object.keys(current), ...Object.keys(backup)])) {
      const before = current[uid];
      const after = backup[uid];
      const note = (before?.note || "") !== (after?.note || "");
      // Tag order is visible in the editor and preserved by saveFriendNote.
      const oldTags = before?.tags || [];
      const newTags = after?.tags || [];
      const tags = oldTags.length !== newTags.length || oldTags.some((tag, i) => tag !== newTags[i]);
      const entry = { uid, before, after, note, tags };
      if (!before) diff.added.push(entry);
      else if (!after) diff.removed.push(entry);
      else if (note || tags) diff.changed.push(entry);
      else if (before.createdAt !== after.createdAt || before.updatedAt !== after.updatedAt) {
        diff.timeOnly.push(entry);
      } else diff.identical += 1;
    }
    return diff;
  }

  function buildRestoreNoteRow({ uid, before, after, note, tags }) {
    const row = createElement("article", null, "wfr-event");
    const label = !before ? "新增" : !after ? "移除"
      : note && tags ? "修改备注和标签" : note ? "修改备注" : tags ? "修改标签" : "仅时间变化";
    const sides = createElement("div", null, "wfr-restore-sides");
    for (const [title, record] of [["当前", before], ["备份", after]]) {
      if (!record) continue;
      const side = createElement("div");
      side.append(createElement("strong", title));
      if (note) side.append(record.note
        ? createElement("p", record.note, "wfr-note-text")
        : createElement("p", "（无备注）", "wfr-muted"));
      if (tags) side.append(record.tags.length
        ? buildFriendNoteTagList(record.tags)
        : createElement("p", "（无标签）", "wfr-muted"));
      if (!note && !tags) {
        // Preserve offsets and fractional seconds when those are the only differences.
        for (const [key, name] of [["createdAt", "创建"], ["updatedAt", "更新"]]) {
          if (before[key] !== after[key]) {
            side.append(createElement("p", `${name}时间 ${record[key]}`, "wfr-note-time"));
          }
        }
      }
      sides.append(side);
    }
    row.append(createElement("h4", `UID ${uid} · ${label}`, "wfr-restore-uid"), sides);
    return row;
  }

  function appendRestoreNotePreview(body, ownerUid, diff) {
    const section = createElement("section", null, "wfr-restore-notes");
    section.append(createElement("h3", "友人档案变化"));
    body.append(section);
    if (!diff) {
      section.append(createElement("p", "无法读取当前档案，无法比较备注和标签。确认后将以备份内容替换。", "wfr-error"));
      return;
    }
    const { added, changed, removed, timeOnly, identical } = diff;
    section.append(createElement("p",
      `新增 ${added.length} · 修改 ${changed.length} · 移除 ${removed.length} · 完全相同 ${identical}` +
      (timeOnly.length ? ` · 仅时间变化 ${timeOnly.length}` : ""), "wfr-list-summary"));
    if (timeOnly.length) {
      section.append(createElement("p", "仅时间变化的档案，备注和标签相同，创建或更新时间将按备份恢复。", "wfr-muted"));
    }
    const changes = [...removed, ...changed, ...added, ...timeOnly];
    if (!changes.length) return;
    const details = createElement("details", null, "wfr-scan-details");
    const page = createElement("div");
    details.append(createElement("summary", `查看 ${changes.length} 份档案的差异（含私人内容）`), page);
    section.append(details);

    // Keep private text out of the page until opened, and discard it on collapse.
    function showPage(index, moveFocus = false) {
      clearNode(page);
      if (!details.open || !panelRoot?.contains(details)) return;
      if (!isCurrentOwner(ownerUid)) {
        details.open = false;
        return showToolkitHome();
      }
      const list = createElement("div", null, "wfr-event-list");
      const start = index * FRIEND_NOTES_PAGE_SIZE;
      for (const change of changes.slice(start, start + FRIEND_NOTES_PAGE_SIZE)) {
        list.append(buildRestoreNoteRow(change));
      }
      page.append(list);
      const pages = Math.ceil(changes.length / FRIEND_NOTES_PAGE_SIZE);
      if (pages > 1) {
        const actions = createElement("div", null, "wfr-actions");
        const previous = createFriendNoteButton("上一页");
        const next = createFriendNoteButton("下一页");
        previous.disabled = index === 0;
        next.disabled = index + 1 === pages;
        previous.addEventListener("click", () => showPage(index - 1, true));
        next.addEventListener("click", () => showPage(index + 1, true));
        actions.append(previous, createElement("span", `第 ${index + 1} / ${pages} 页`), next);
        page.append(actions);
      }
      if (moveFocus) {
        const first = list.querySelector(".wfr-restore-uid");
        first.setAttribute("tabindex", "-1");
        first.focus();
      }
    }
    details.addEventListener("toggle", () => showPage(0));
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
    watchRelationshipPanel(body, validated.ownerUid, null, validated.v4DomainsCovered);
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
    const noteDiff = validated.friendNotesCovered && currentNotes.ok
      ? compareRestoreNotes(currentNotes.state.notes, validated.friendNotesState?.notes || {})
      : null;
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
    if (currentLoaded.ok) body.append(createElement("p", "建议先导出当前数据作为备份。", "wfr-muted"));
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
      if (validated.followerState?.latestSnapshot?.records.length) {
        body.append(createElement("p", "恢复的粉丝名单可查看和筛选。移除粉丝前需先更新粉丝快照。", "wfr-muted"));
      }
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
      if (noteDiff) {
        addLine(
          body,
          "恢复后将被移除的当前档案",
          `${noteDiff.removed.length} 条（备份中没有）`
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

    if (validated.friendNotesCovered) appendRestoreNotePreview(body, validated.ownerUid, noteDiff);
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
      // Keep the panel locked until the outcome is shown. Remove the private
      // preview first: switching accounts cannot dismiss a locked panel.
      clearNode(body);
      body.append(status);
      status.className = "wfr-muted";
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
    // A second tab may still be writing or rolling back the domains we are
    // about to compare. Keep both user decisions outside the restore lock.
    const result = await withExclusiveStateLock(relationshipRestoreLockName(uidResult.uid), async () => {
      if (!canPreview()) return;
      if (validated.v4DomainsCovered && usageRuntimeOwnerUid === uidResult.uid) {
        if (usageFlushInFlight) await usageFlushInFlight;
        if (!canPreview()) return;
        if (loadUsageStateForBackup(uidResult.uid).ok) {
          const flushed = await flushUsageState();
          if (!canPreview()) return;
          if (!flushed.ok) return { ...flushed, usageOperation: "flush" };
        }
      }
      return captureRestorePreview(validated);
    });
    if (result?.ok === false && canPreview()) showFailure("恢复备份", result);
  }

  function captureRestorePreview(validated) {
    const ownerUid = validated.ownerUid;
    let currentLoaded = loadState(ownerUid);
    if (!currentLoaded.ok) {
      // The comparison must remain possible even when the stored type is wrong.
      const token = readRestoreDomain(RADAR_RESTORE, ownerUid);
      if (!token.ok) return token;
      if (token.rawValue === null) return currentLoaded;
      currentLoaded = { ok: false, raw: token.rawValue };
    }

    // The follower bytes the user is about to review become this restore's
    // expected value, exactly as the Friend Radar raw already does. A v1 backup
    // touches no follower state, so it neither needs nor reads the token.
    let expectedFollowerRaw = null;
    if (validated.followerCovered) {
      const followerToken = readRestoreDomain(FOLLOWER_RESTORE, ownerUid);
      if (!followerToken.ok) return followerToken;
      expectedFollowerRaw = followerToken.rawValue;
    }
    // Friend Notes follow the same rule. For a v1/v2 backup the notes are only
    // read to tell the user they stay as they are; an unreadable value there
    // blocks nothing, because that restore never touches it.
    const friendNotesToken = readRestoreDomain(NOTES_RESTORE, ownerUid);
    if (validated.friendNotesCovered && !friendNotesToken.ok) return friendNotesToken;
    let expectedV4Tokens = null;
    if (validated.v4DomainsCovered) {
      const v4Preview = readV4RestorePreviewTokens(ownerUid);
      if (!v4Preview.ok) return v4Preview;
      expectedV4Tokens = v4Preview.tokens;
    }
    showRestorePreview(
      validated,
      currentLoaded,
      expectedFollowerRaw,
      {
        expectedRaw: friendNotesToken.ok ? friendNotesToken.rawValue : null,
        current: friendNotesToken.ok
          ? friendNotesStateFromRaw(friendNotesToken.rawValue, ownerUid)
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
    let followerStateForBackup =
      followerLoaded.raw === null ? null : followerLoaded.state;
    if (followerStateForBackup?.latestSnapshot?.requiresRemovalRefresh) {
      const { requiresRemovalRefresh, ...latestSnapshot } = followerStateForBackup.latestSnapshot;
      followerStateForBackup = { ...followerStateForBackup, latestSnapshot };
    }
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
      formatLabel: spec.label,
      filename,
      mimeType: spec.mimeType,
      content: spec.build(ownerUid, events, exportedAt),
      countLabel: "已导出事件数",
      count: events.length,
      onBack,
    });
  }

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
          ? "已开启自动进入最新微博。"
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
      "hideHotSearch"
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
      "hideRightSidebar"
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
  function appendUnseenUpdateResult(section, actions, label, result, show) {
    if (result === null) return;
    section.append(
      createElement(
        "p",
        result.ok ? "完整更新结果尚未查看。" : "请查看完整结果，核对未完成的步骤。",
        result.ok ? "wfr-success wfr-home-hint" : "wfr-error wfr-home-hint"
      )
    );
    const button = createElement("button", "查看结果", "wfr-button");
    button.type = "button";
    button.setAttribute("aria-label", `查看结果 · ${label}`);
    button.addEventListener("click", () => show());
    actions.append(button);
  }

  let toolkitHomePanelRoot = null;
  let relationshipPanel = null;
  let relationshipSync = null;

  // An open list represents what the reader selected, including the exact
  // records an export or confirmation refers to. Offer an explicit reload.
  function watchRelationshipPanel(body, ownerUid, reload = null, includeRemovals = false) {
    if (panelRoot?.contains(body)) relationshipPanel = { body, ownerUid, reload, includeRemovals };
  }

  function announceRelationshipChange(ownerUid, changed, source = "其他页面") {
    const view = relationshipPanel;
    if (!view || view.ownerUid !== ownerUid || view.notice || !panelRoot?.contains(view.body)) return;
    if (panelExitLocked || followerRemovalInFlight) {
      // Keep only a notice for this view. Never replay navigation or rebuild
      // selections when the removal finishes.
      if (view.includeRemovals && (changed || !view.pendingNotice)) view.pendingNotice = { changed, source };
      return;
    }
    const notice = createElement("div", null, "wfr-sync-notice");
    notice.setAttribute("role", "status");
    const editable = friendNoteDetailView?.editor;
    if (view.reload) {
      const message = createElement("span", changed ? source + "已更新本地记录。" : "可重新读取本地记录。");
      const refresh = createFriendNoteButton("刷新视图");
      refresh.addEventListener("click", () => {
        if (relationshipPanel !== view || panelExitLocked || followerRemovalInFlight) return;
        if (editable?.isEditing()) {
          message.textContent = "请先完成当前编辑，再刷新视图。";
          return;
        }
        if (isCurrentOwner(ownerUid)) view.reload();
        else showToolkitHome();
      });
      notice.append(message, refresh);
    } else {
      if (!changed) return;
      notice.textContent = source + "已更新本地记录。当前预览和选择已保留，请重新打开核对。";
    }
    view.body.parentNode.insertBefore(notice, view.body);
    view.notice = notice;
  }

  // A scan may finish after the user navigates away from its progress panel.
  // The manager only flags writes made in another tab as remote.
  function notifyScanCommit(ownerUid) {
    if (!isCurrentOwner(ownerUid)) return;
    announceRelationshipChange(ownerUid, true, "本页");
    markFeedFriendNotesStale();
    if (activeProfileContext || profileFriendNotesContext) setTimeout(() => refreshActiveProfile(ownerUid), 0);
  }

  function refreshOtherTabNotes(ownerUid) {
    const views = [friendNoteDetailView, feedFriendNoteCard];
    const context = profileFriendNotesContext;
    const profile = context?.ownerUid === ownerUid && context.root && resolveProfileRouteTargetUid() === context.targetUid;
    const visible = views.filter((view) => view?.ownerUid === ownerUid && document.body.contains(view.editor.root));
    // Weibo can temporarily remove the host. The same profile editor will
    // be attached again when its insertion point returns.
    if (profile && context.editor && context.root.contains(context.editor.root)) {
      visible.push({ subjectUid: context.targetUid, editor: context.editor });
    }
    if (!profile && !visible.length) return;
    const loaded = loadFriendNotesState(ownerUid);
    if (profile && loaded.ok !== Boolean(context.editor && context.root.contains(context.editor.root))) {
      rebuildProfileFriendNotes();
    }
    if (loaded.ok) {
      for (const { editor, subjectUid } of visible) editor.applySavedRecord(loaded.state.notes[subjectUid] || null, true);
    }
  }

  // A restore can already have written one domain before its first GM
  // notification reaches this tab. Read a new view under the restore lock
  // even when no notification is pending. closePanel cancels navigation.
  function deferRelationshipView(ownerUid, open) {
    // Profile controls may be mounted after the UID becomes available, before
    // the first focus or route event has bound the account's listeners.
    if (relationshipSync && relationshipSync.ownerUid !== ownerUid) syncRelationshipOwner(false);
    const sync = relationshipSync;
    if (!sync || sync.ownerUid !== ownerUid || sync.reading || !pageLockManager()) return false;
    if (panelExitLocked || followerRemovalInFlight) return true;
    sync.navigation = { open };
    // Do not leave editable removal controls mounted after capturing the
    // selection for Back. A late edit would be lost on return.
    if (sync.waiting || sync.pending.size || relationshipPanel?.includeRemovals) showRelationshipWait(sync);
    if (!sync.navigation || sync.waiting) return true;
    if (sync.pending.size) queueRelationshipRefresh(sync, "resume");
    else void flushRelationshipRefresh(sync);
    return true;
  }

  function showRelationshipWait(sync) {
    const navigation = sync.navigation;
    if (relationshipSync !== sync || !navigation || navigation.body) return;
    if (!isCurrentOwner(sync.ownerUid)) return syncRelationshipOwner();
    const body = showPanel("同步本地记录", false, true);
    if (!panelRoot?.contains(body)) {
      sync.navigation = null;
      return;
    }
    body.append(createElement("p", "正在等待其他页面完成更新…", "wfr-muted"));
    navigation.body = body;
    sync.navigation = navigation;
  }

  // Listen only to this account's keys. Ignore listener payloads and reload
  // through the normal validators. Only restores expose intermediate writes.
  // Queuing on the scan lock would preempt a pending automatic second step.
  function queueRelationshipRefresh(sync, domain) {
    if (relationshipSync !== sync || !sync.ownerUid) return;
    sync.pending.add(domain);
    if (sync.waiting) return;
    if (sync.timer !== null) clearTimeout(sync.timer);
    sync.timer = setTimeout(() => flushRelationshipRefresh(sync), sync.navigation ? 0 : 100);
  }

  async function flushRelationshipRefresh(sync) {
    if (sync.timer !== null) clearTimeout(sync.timer);
    sync.timer = null;
    if (relationshipSync !== sync || document.visibilityState === "hidden") return;
    const ownerUid = sync.ownerUid;
    if (!isCurrentOwner(ownerUid)) return syncRelationshipOwner();
    if (!pageLockManager()) return refresh();
    sync.waiting = true;
    // An uncontended read should not flash an intermediate dialog or move focus.
    const waiting = sync.navigation && !sync.navigation.body
      ? setTimeout(() => showRelationshipWait(sync), 100) : null;
    try {
      const ready = await withExclusiveStateLock(relationshipRestoreLockName(ownerUid), refresh);
      if (ready?.ok === false && relationshipSync === sync && sync.navigation) {
        showRelationshipWait(sync);
        const navigation = sync.navigation;
        if (navigation?.body && panelRoot?.contains(navigation.body)) {
          sync.navigation = null;
          clearNode(navigation.body);
          const retry = createFriendNoteButton("重试");
          retry.addEventListener("click", ownerBackAction(ownerUid, navigation.open));
          navigation.body.append(createElement("p", "暂时无法确认其他页面的写入是否完成。", "wfr-error"), retry);
        }
      }
    } finally {
      if (waiting !== null) clearTimeout(waiting);
      sync.waiting = false;
    }

    function refresh() {
      sync.waiting = false;
      if (relationshipSync !== sync || document.visibilityState === "hidden") return;
      if (!isCurrentOwner(ownerUid)) return syncRelationshipOwner();
      sync.reading = true;
      try {
        render();
      } finally {
        sync.reading = false;
      }
    }

    function render() {
      const pending = sync.pending;
      sync.pending = new Set();
      const relations = pending.has("relations") || pending.has("recheck");
      const notes = pending.has("notes") || pending.has("recheck");
      // A pending navigation replaces Home before it can render the badge.
      if (relations && (!toolkitHomePanelRoot || sync.navigation)) refreshUnreadBadge();
      const visits = pending.has("visits") || pending.has("recheck") ? changedProfileVisits(ownerUid) : undefined;
      if (relations || visits !== undefined) refreshActiveProfile(ownerUid, visits);
      if (notes) refreshOtherTabNotes(ownerUid);
      if (notes || relations) markFeedFriendNotesStale();
      const navigation = sync.navigation;
      sync.navigation = null;
      if (navigation) return navigation.open();
      const removals = relationshipPanel?.includeRemovals && pending.has("removals");
      const settings = relationshipPanel?.reload === showAutoUpdateSettings &&
        (pending.has("automatic") || pending.has("interval"));
      if (toolkitHomePanelRoot && (notes || relations || pending.has("automatic"))) refreshOpenToolkitHome();
      else if (notes || relations || removals || settings) {
        announceRelationshipChange(ownerUid, pending.has("notes") || pending.has("relations") || removals || settings);
      }
    }
  }

  function syncRelationshipOwner(reopenHome = true) {
    if (!relationshipSync) return;
    const current = determineCurrentUid();
    const ownerUid = current.ok ? current.uid : null;
    const previous = relationshipSync;
    if (ownerUid === previous.ownerUid) return;
    const sync = { ownerUid, listeners: [], timer: null, pending: new Set() };
    relationshipSync = sync;
    if (previous.timer !== null) clearTimeout(previous.timer);
    detachRelationshipListeners(previous);
    if (previous.ownerUid !== undefined) {
      panelCache = panelRoot ? {} : null;
      setLauncherStatus(LAUNCHER_LABEL);
      if (!toolkitHomePanelRoot) refreshUnreadBadge();
      // Never leave a previous owner's list, results or draft mounted. Retain
      // dirty editors in memory only, with the version they started editing.
      if (panelHoldsUnsavedNote()) {
        const draft = friendNoteDetailView;
        suspendedPanelDrafts.set(draft.ownerUid + "/" + draft.subjectUid, draft);
      }
      if (toolkitHomePanelRoot) {
        showUnreadBadge(0);
        closePanel();
        if (reopenHome) showToolkitHome();
      } else if (panelRoot && !panelExitLocked && !followerRemovalInFlight) closePanel();
      else if (relationshipPanel && panelRoot?.contains(relationshipPanel.body)) {
        // Let an already submitted operation settle under its original lock
        // without leaving the previous account's list or notes on screen.
        const view = relationshipPanel;
        view.stopRemovalBatch?.();
        const panel = view.body.parentNode;
        if (view.notice) panel.removeChild(view.notice);
        panel.removeChild(view.body);
        const status = createElement("p", backupRestoreRunning
          ? "登录账号已切换。原账号正在恢复备份，请等待操作结束。"
          : "登录账号已切换，已停止后续移除。请等待当前请求结束。", "wfr-body");
        status.setAttribute("role", "status");
        panel.append(status);
        panel.focus();
      }
      if (profileFriendNotesContext || pageCleanupPreferences?.showProfileFriendNotes) ensureProfileFriendNotes();
      if (activeProfileContext || pageCleanupPreferences?.showProfileExtras) ensureProfileExtras();
      if (feedFriendNotes || feedFriendNoteCard || suspendedFeedDrafts.size) {
        teardownFeedFriendNotes();
        schedulePageFeedReconcile();
      }
      const run = ownerUid && manualTaskFor(ownerUid);
      if (run) updateManualLauncher(run);
    }
    if (!ownerUid || typeof GM_addValueChangeListener !== "function" ||
        typeof GM_removeValueChangeListener !== "function") return;
    try {
      for (const [key, domain] of [
        [storageKey(ownerUid), "relations"], [followerStorageKey(ownerUid), "relations"],
        [friendNotesStorageKey(ownerUid), "notes"], [followerRemovalLogStorageKey(ownerUid), "removals"],
        [followerHygienePresetsStorageKey(ownerUid), "removals"],
        [profileVisitStorageKey(ownerUid), "visits"],
        [AUTO_INTERVAL_PREFIX + ownerUid, "interval"], [FOLLOWER_AUTO_INTERVAL_PREFIX + ownerUid, "interval"],
        [AUTO_ATTEMPT_PREFIX + ownerUid, "automatic"], [FOLLOWER_AUTO_ATTEMPT_PREFIX + ownerUid, "automatic"],
        [AUTO_OUTCOME_PREFIX + ownerUid, "automatic"], [FOLLOWER_AUTO_OUTCOME_PREFIX + ownerUid, "automatic"],
      ]) {
        sync.listeners.push(GM_addValueChangeListener(key, (_key, _old, _new, remote) => {
          if (remote) queueRelationshipRefresh(sync, domain);
        }));
      }
    } catch (_) {
      // An unavailable manager bridge must not interrupt startup. Fall back
      // to rechecking when this tab becomes visible again.
      detachRelationshipListeners(sync);
    }
  }

  function detachRelationshipListeners(sync) {
    for (const id of sync.listeners) {
      try {
        GM_removeValueChangeListener(id);
      } catch (_) {
        // Even a listener left behind cannot schedule work for a previous UID.
      }
    }
    sync.listeners = [];
  }

  function installRelationshipSync() {
    relationshipSync = { listeners: [], timer: null };
    syncRelationshipOwner();
    function resume(event) {
      if (document.visibilityState === "hidden") return;
      syncRelationshipOwner();
      const sync = relationshipSync;
      if (!panelRoot) {
        const saved = [...suspendedPanelDrafts.values()].find((view) =>
          view.ownerUid === sync.ownerUid && view.editor.hasUnsavedChanges());
        if (saved) showFriendNoteDetail(saved.ownerUid, saved.subjectUid, null, showToolkitHome);
      }
      // Managers without value listeners and restored background pages can
      // still catch up on visibility changes, without periodic polling.
      if (!sync.listeners.length || event.persisted) {
        queueRelationshipRefresh(sync, "recheck");
      } else if (sync.pending.size || sync.navigation) queueRelationshipRefresh(sync, "resume");
    }
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
  }

  function refreshOpenToolkitHome() {
    refreshOpenFollowerHygiene();
    if (
      panelRoot !== null &&
      panelRoot === toolkitHomePanelRoot &&
      !panelExitLocked &&
      !followerRemovalInFlight &&
      !panelHoldsUnsavedNote()
    ) {
      const body = panelRoot.querySelector(".wfr-body");
      const uidResult = determineCurrentUid();
      if (!body || !uidResult.ok || (relationshipSync && relationshipSync.ownerUid !== uidResult.uid)) return showToolkitHome();
      const active = document.activeElement;
      const restoreFocus = body.contains(active);
      const scrollTop = body.scrollTop;
      clearNode(body);
      renderToolkitHome(body, uidResult);
      body.scrollTop = scrollTop;
      if (restoreFocus) {
        const replacement = collectFocusableControls(body).find(
          (node) => node.tagName === active.tagName && node.textContent === active.textContent &&
            node.getAttribute("aria-label") === active.getAttribute("aria-label")
        );
        if (replacement) replacement.focus();
        else panelRoot.querySelector(".wfr-panel").focus({ preventScroll: true });
      }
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
    syncRelationshipOwner(false);
    const uidResult = determineCurrentUid();
    if (launcherStatusOwnerUid !== null && launcherStatusOwnerUid !== uidResult.uid) {
      setLauncherStatus(LAUNCHER_LABEL);
    }
    if (!uidResult.ok) {
      showUnreadBadge(0);
      showFailure("Weibo Toolkit", uidResult, false);
      return;
    }
    if (deferRelationshipView(uidResult.uid, showToolkitHome)) return;
    const body = showPanel("Weibo Toolkit", false, true);
    if (panelRoot === null || !panelRoot.contains(body)) return;
    toolkitHomePanelRoot = panelRoot;
    renderToolkitHome(body, uidResult);
  }

  let automaticProgress = null;

  function homeProgressText(progress) {
    if (!progress) return "正在准备列表…";
    const count = progress.uniqueRecordCount ?? progress.visibleRecordsCollected;
    return `第 ${progress.page} 页 · 已读取 ${count} 个账号`;
  }

  function appendHomeAutomaticIssue(section, ownerUid, snapshot, follower) {
    if (!snapshot && !follower) return;
    const attempt = follower ? loadFollowerLastAutomaticAttempt(ownerUid) : loadLastAutomaticAttempt(ownerUid);
    if (!attempt.ok || !attempt.value ||
        (snapshot && Date.parse(attempt.value) <= Date.parse(snapshot.capturedAt))) return;
    const outcome = loadAutomaticOutcome(follower ? FOLLOWER_AUTO_OUTCOME_PREFIX : AUTO_OUTCOME_PREFIX, ownerUid);
    if (!outcome.ok) return;
    const paired = resolveAutomaticAttemptOutcome(attempt.value, outcome.value);
    if (!paired.paired || paired.outcome.outcome === "SUCCESS") return;
    section.append(createElement("p",
      `${formatMinute(attempt.value)} 自动更新${describeAutomaticOutcome(paired.outcome)}`,
      "wfr-error wfr-home-hint"));
  }

  // Update only the live line while paging. Rebuilding Home here would reread
  // both snapshots and replace controls the user may be navigating.
  function reportHomeProgress(ownerUid, progress) {
    if (ownerUid && automaticUpdateOwnerUid === ownerUid) {
      automaticProgress = progress;
      if (progress) setLauncherStatus(`自动更新${followerUpdateRunning ? "粉丝" : "关注"} · 第 ${progress.page} 页`, null, ownerUid);
    }
    if (!toolkitHomePanelRoot || !isCurrentOwner(ownerUid)) return;
    const line = toolkitHomePanelRoot.querySelector(".wfr-home-progress");
    if (line && line.getAttribute("data-owner") === ownerUid) line.textContent = homeProgressText(progress);
  }

  function manualTaskFor(ownerUid) {
    return [manualAllRun, manualRadarRun, manualFollowerRun].find((item) => item && item.ownerUid === ownerUid);
  }

  function homeHeadline(loaded, followerLoaded, ownerUid, lastUpdate) {
    const run = manualTaskFor(ownerUid);
    const auto = automaticUpdateOwnerUid === ownerUid && (updateRunning || followerUpdateRunning);
    if (run || auto) {
      const stage = run?.stage ? `第 ${run.stage} / 2 步 · ` : auto ? "自动更新 · " : "";
      const fans = run ? isFollowerStage(run) : followerUpdateRunning;
      const cancelling = run?.isCancelled();
      return {
        title: stage + (cancelling ? "正在取消更新" : fans ? "正在读取粉丝" : "正在读取关注"),
        description: cancelling ? "正在停止读取，已保存的快照不受影响。" : homeProgressText(run ? run.latest : automaticProgress),
        running: true,
      };
    }
    if (!loaded.ok || !followerLoaded.ok) {
      return { title: "部分本地数据无法读取", description: "请核对下方状态。可在备份与设置中恢复已有备份。", failed: true };
    }
    if (lastUpdate?.headline) return lastUpdate.headline;
    const radar = loaded.state.latestSnapshot;
    const fans = followerLoaded.state.latestSnapshot;
    if (!radar && !fans) {
      return { title: "建立首次快照", description: "首次更新保存可见关注与粉丝，下次开始记录变化。已有备份可在下方恢复。" };
    }
    if (!radar || !fans) {
      return { title: radar ? "还缺一份粉丝快照" : "还缺一份关注快照",
        description: "可单独更新缺少的列表，或一键更新两份快照。" };
    }
    const unread = countUnreadEvents(loaded.state.events);
    return {
      title: unread ? `${unread} 条未读关系事件` : "关注与粉丝快照已就绪",
      description: `可见关注 ${radar.visibleCount} 人 · 可见粉丝 ${fans.uniqueRecordCount} 人`,
      unread,
    };
  }

  function renderToolkitHome(body, uidResult) {
    // Keep the restore controls available even if a snapshot cannot be read.
    const loaded = loadState(uidResult.uid);
    body.classList.add("wfr-home");
    const shortcuts = createElement("div", null, "wfr-home-find");
    const search = createFriendNoteButton("全局搜索", "wfr-button wfr-find-people");
    search.append(createElement("span", "昵称、旧昵称、UID、备注或标签"));
    search.setAttribute("aria-label", "全局搜索");
    search.addEventListener("click", ownerBackAction(uidResult.uid, () => showPeopleDirectory(uidResult.uid, showToolkitHome)));
    shortcuts.append(search);
    const grid = createElement("div", null, "wfr-home-grid");
    for (const draft of suspendedPanelDrafts.values()) {
      if (draft.ownerUid !== uidResult.uid || !draft.editor.hasUnsavedChanges()) continue;
      const resume = createFriendNoteButton(`继续编辑 UID ${draft.subjectUid} 的档案草稿`);
      resume.addEventListener("click", ownerBackAction(uidResult.uid, () =>
        showFriendNoteDetail(draft.ownerUid, draft.subjectUid, null, showToolkitHome)));
      body.append(resume);
    }
    body.append(shortcuts, grid);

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
    const followerLoaded = loadFollowerState(uidResult.uid);
    const lastUpdate = lastManualUpdateByOwner.get(uidResult.uid);
    const headline = homeHeadline(loaded, followerLoaded, uidResult.uid, lastUpdate);
    const intro = createElement("div", null, "wfr-home-intro");
    const caption = headline === lastUpdate?.headline
      ? `本页上次手动更新 · ${formatMinute(lastUpdate.completedAt)}` : "关注与粉丝";
    const allTitle = createElement("h3", headline.title, "wfr-home-module-title");
    const description = createElement("p", headline.description, "wfr-muted wfr-home-description");
    if (headline.running) {
      description.classList.add("wfr-home-progress");
      description.setAttribute("data-owner", uidResult.uid);
      description.setAttribute("role", "status");
    }
    if (headline.failed) allSection.classList.add("wfr-home-attention");
    intro.append(createElement("small", caption), allTitle, description);
    const allActions = createElement("div", null, "wfr-actions");
    const allUpdateButton = createElement(
      "button",
      allRunning ? "查看进度" : "一键全部更新",
      headline.changes || headline.unread ? "wfr-button" : "wfr-button wfr-primary"
    );
    allUpdateButton.type = "button";
    if (!allRunning && anyTaskBusy) {
      allUpdateButton.disabled = true;
    }
    allUpdateButton.addEventListener("click", ownerBackAction(uidResult.uid, () => {
      if (allRunning && manualAllRun === null) {
        const result = takeUnseenAllResult(uidResult.uid);
        if (result !== null) showAllUpdateResult(result);
        else showToolkitHome();
        return;
      }
      void updateAllNow();
    }));
    if (headline.changes) {
      allActions.append(createChangesButton(headline.changes, showToolkitHome));
    } else if (headline.unread) {
      const unread = createFriendNoteButton("查看未读", "wfr-button wfr-primary");
      unread.addEventListener("click", ownerBackAction(uidResult.uid, () => viewEvents(true)));
      allActions.append(unread);
    }
    allActions.append(allUpdateButton);
    allSection.append(intro, allActions);
    appendUnseenUpdateResult(
      allSection,
      allActions,
      "全部更新",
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
    if (lastUpdate && ![unseenManualAllResult, unseenManualRadarResult, unseenManualFollowerResult]
      .some((unseen) => unseen?.result === lastUpdate.result)) {
      const replay = createElement("button", "回看上次手动更新", "wfr-button");
      replay.type = "button";
      replay.addEventListener("click", ownerBackAction(uidResult.uid, () => {
        const latest = lastManualUpdateByOwner.get(uidResult.uid);
        if (latest) latest.open();
        else showToolkitHome();
      }));
      allActions.append(replay);
    }
    grid.append(allSection);

    const radarSection = createElement("section", null, "wfr-home-module wfr-home-following");
    grid.append(radarSection);
    radarSection.append(createElement("h3", "关系雷达", "wfr-home-module-title"));
    if (!loaded.ok) {
      showUnreadBadge(0);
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
        unreadButton.addEventListener("click", ownerBackAction(uidResult.uid, () => viewEvents(true)));
        unreadValue.append(unreadButton);
      }
      if (loaded.state.events.length >= 2000) {
        radarSection.append(
          createElement("p", "本地已累计较多事件记录，建议定期导出备份。", "wfr-muted wfr-home-hint")
        );
      }
    }

    if (autoRadarRunning) {
      radarSection.append(
        createElement("p", "后台自动更新正在进行…", "wfr-muted wfr-home-hint")
      );
    } else if (loaded.ok) {
      appendHomeAutomaticIssue(radarSection, uidResult.uid, loaded.state.latestSnapshot, false);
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
      exportButton,
      restoreButton,
      autoSettingsButton,
    ]) {
      button.type = "button";
    }
    updateButton.addEventListener("click", ownerBackAction(uidResult.uid, () => {
      // This Home was drawn while a scan ran. If that scan has ended since, the
      // button leads to its outcome; it must not quietly start another scan.
      if (radarRunning && manualRadarRun === null) {
        const result = takeUnseenRadarResult(uidResult.uid);
        if (result !== null) showRadarUpdateResult(result);
        else showToolkitHome();
        return;
      }
      void updateNow();
    }));
    eventsButton.addEventListener("click", ownerBackAction(uidResult.uid, viewEvents));
    overviewButton.addEventListener("click", ownerBackAction(uidResult.uid, showRelationshipOverview));
    exportButton.addEventListener("click", ownerBackAction(uidResult.uid, exportBackup));
    restoreButton.addEventListener("click", ownerBackAction(uidResult.uid, restoreBackup));
    autoSettingsButton.addEventListener("click", ownerBackAction(uidResult.uid, showAutoUpdateSettings));
    actions.append(
      updateButton,
      eventsButton,
      overviewButton
    );
    appendUnseenUpdateResult(
      radarSection,
      actions,
      "关系雷达",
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

    const followerSection = createElement("section", null, "wfr-home-module wfr-home-followers");
    grid.append(followerSection);
    followerSection.append(createElement("h3", "粉丝变化", "wfr-home-module-title"));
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
    } else if (followerLoaded.ok) {
      appendHomeAutomaticIssue(followerSection, uidResult.uid, followerLoaded.state.latestSnapshot, true);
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
    followerUpdateButton.addEventListener("click", ownerBackAction(uidResult.uid, () => {
      if (followerRunning && manualFollowerRun === null) {
        const result = takeUnseenFollowerResult(uidResult.uid);
        if (result !== null) showFollowerUpdateResult(result);
        else showToolkitHome();
        return;
      }
      void updateFollowersNow();
    }));
    followerEventsButton.addEventListener("click", ownerBackAction(uidResult.uid, viewFollowerEvents));
    followerHygieneButton.addEventListener("click", ownerBackAction(uidResult.uid, showFollowerHygiene));
    followerActions.append(
      followerUpdateButton,
      followerEventsButton,
      followerHygieneButton
    );
    appendUnseenUpdateResult(
      followerSection,
      followerActions,
      "粉丝快照",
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
      ? createElement("p", `已保存 ${Object.keys(friendNotesLoaded.state.notes).length} 份档案`, "wfr-muted wfr-home-description")
      : createElement("p", "友人档案本地数据无法读取。", "wfr-error wfr-home-description");
    grid.append(
      createHomeShortcut("友人档案", notesSummary, ownerBackAction(uidResult.uid, showFriendNotesManager)),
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
    button.addEventListener("click", () => {
      const owner = determineCurrentUid();
      const run = owner.ok && manualTaskFor(owner.uid);
      if (run && !panelRoot) attachManualProgress(run);
      else showToolkitHome();
    });
    const stack = createElement("div", null, "wfr-launcher-stack");
    stack.append(button);
    document.body.append(stack);
    launcherButton = button;
    refreshUnreadBadge();
  }

  // Every Toolkit colour is a custom property carried by the Toolkit roots, so a
  // theme is selected purely by which token block wins on `.wfr-root`.
  const LIGHT_THEME_TOKENS =
    "color-scheme: light; --wfr-follower: #8b4168; --wfr-overlay-bg: rgba(20,30,42,.42); --wfr-panel-bg: #fdfdfe; --wfr-panel-text: #18222e; --wfr-panel-shadow: 0 24px 64px -12px rgba(18,32,50,.28), 0 2px 8px rgba(18,32,50,.08); --wfr-border: #e2e7ed; --wfr-control-border: #7f8b99; --wfr-button-bg: #eef2f6; --wfr-button-text: #223041; --wfr-button-hover: #e1e8ef; --wfr-primary-bg: #24506f; --wfr-primary-text: #ffffff; --wfr-primary-hover: #1a4059; --wfr-accent: #265a80; --wfr-danger-bg: #ab352c; --wfr-danger-text: #fff; --wfr-danger-border: #ab352c; --wfr-danger-hover-bg: #8d2922; --wfr-success: #21664a; --wfr-error: #a5342b; --wfr-muted: #5b6776; --wfr-field-bg: #ffffff; --wfr-field-text: #18222e; --wfr-card-bg: #f4f6f9; --wfr-launcher-bg: #ffffff; --wfr-launcher-text: #223041; --wfr-launcher-border: #d5dce4; --wfr-launcher-hover-bg: #f1f5f8; --wfr-launcher-hover-border: #7f8b99; --wfr-badge-bg: #c23f22; --wfr-badge-text: #fff;";

  const DARK_THEME_TOKENS =
    "color-scheme: dark; --wfr-follower: #dfa6c4; --wfr-overlay-bg: rgba(5,9,14,.66); --wfr-panel-bg: #131a22; --wfr-panel-text: #e5eaf0; --wfr-panel-shadow: 0 24px 64px -12px rgba(0,0,0,.6), 0 2px 8px rgba(0,0,0,.3); --wfr-border: #28323e; --wfr-control-border: #6f7d8d; --wfr-button-bg: #212b36; --wfr-button-text: #e5eaf0; --wfr-button-hover: #2c3845; --wfr-primary-bg: #a9cfec; --wfr-primary-text: #0f2130; --wfr-primary-hover: #c4e0f5; --wfr-accent: #8fc0e4; --wfr-danger-bg: #9c3b33; --wfr-danger-text: #fff; --wfr-danger-border: #9c3b33; --wfr-danger-hover-bg: #b4483f; --wfr-success: #86cba9; --wfr-error: #f2a59b; --wfr-muted: #97a4b3; --wfr-field-bg: #0e141b; --wfr-field-text: #e5eaf0; --wfr-card-bg: #1a232d; --wfr-launcher-bg: #202b37; --wfr-launcher-text: #e5eaf0; --wfr-launcher-border: #34414f; --wfr-launcher-hover-bg: #2a3745; --wfr-launcher-hover-border: #6f7d8d; --wfr-badge-bg: #f0876c; --wfr-badge-text: #2b0f07;";

  function installStyles() {
    const style = createElement("style");
    style.textContent = `
      .wfr-root { ${LIGHT_THEME_TOKENS} --wfr-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif; --wfr-mono: "SFMono-Regular", "JetBrains Mono", Consolas, "Liberation Mono", ui-monospace, monospace; --wfr-radius-s: 6px; --wfr-radius-m: 8px; --wfr-radius-l: 14px; }
      .wfr-root.wfr-theme-dark { ${DARK_THEME_TOKENS} }
      @media (prefers-color-scheme: dark) {
        .wfr-root.wfr-theme-system { ${DARK_THEME_TOKENS} }
      }
      .wfr-overlay { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; background: var(--wfr-overlay-bg); padding: 32px; overflow: auto; box-sizing: border-box; }
      .wfr-panel { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; max-width: 840px; max-height: calc(100vh - 64px); min-width: 0; margin: 0 auto; overflow: hidden; background: var(--wfr-panel-bg); color: var(--wfr-panel-text); border-radius: 18px; box-shadow: var(--wfr-panel-shadow); font: 14px/1.6 var(--wfr-sans); }
      .wfr-panel:focus { outline: none; }
      .wfr-panel-fixed { align-self: start; min-height: min(640px, calc(100vh - 64px)); }
      .wfr-header { flex: 0 0 auto; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 16px; padding: 18px 28px 14px; background: var(--wfr-panel-bg); }
      .wfr-header-with-back { grid-template-columns: minmax(max-content, 6em) minmax(0, 1fr) minmax(max-content, 6em); }
      .wfr-header h2 { min-width: 0; max-height: 25vh; overflow: auto; margin: 0; font-size: 17px; font-weight: 600; line-height: 1.45; overflow-wrap: anywhere; }
      .wfr-header-with-back h2 { text-align: center; }
      .wfr-header > .wfr-button:first-child { justify-self: start; position: relative; inset-inline-start: -12px; white-space: nowrap; }
      .wfr-header > .wfr-button:last-child { justify-self: end; white-space: nowrap; position: relative; inset-inline-end: -12px; }
      .wfr-header > .wfr-button:not(:hover) { background: transparent; color: var(--wfr-muted); }
      .wfr-body { flex: 1 1 auto; min-height: 0; padding: 12px 28px 28px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--wfr-control-border) transparent; }
      .wfr-sync-notice { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 18px; color: var(--wfr-panel-text); background: color-mix(in srgb, var(--wfr-accent) 9%, var(--wfr-card-bg)); font-size: 13px; }
      .wfr-sync-notice .wfr-button { flex-shrink: 0; padding: 3px 9px; border-color: var(--wfr-border); }
      .wfr-row { margin: 8px 0; overflow-wrap: anywhere; }
      label.wfr-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .wfr-kv-group { margin: 12px 0; padding: 2px 16px; border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-kv { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin: 0; padding: 8px 0; }
      .wfr-kv + .wfr-kv { border-top: 1px solid var(--wfr-border); }
      .wfr-kv > strong { flex: 0 0 auto; color: var(--wfr-muted); font-weight: 400; }
      .wfr-kv > .wfr-value { min-width: 0; text-align: right; }
      .wfr-event .wfr-kv-group, .wfr-home-module .wfr-kv-group { margin: 0; padding: 0; border: 0; background: transparent; }
      .wfr-event .wfr-kv { display: grid; grid-template-columns: 4.5em minmax(0, 1fr); gap: 10px; margin: 3px 0; padding: 0; border-top: 0; }
      .wfr-event .wfr-kv > .wfr-value { text-align: left; }
      .wfr-body > .wfr-kv-group { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(185px, 100%), 1fr)); gap: 16px 24px; padding: 0; border: 0; background: transparent; }
      .wfr-body > .wfr-kv-group > .wfr-kv { flex-direction: column; align-items: flex-start; justify-content: flex-start; gap: 2px; padding: 0; border: 0; }
      .wfr-body > .wfr-kv-group > .wfr-kv > strong { flex: 0 1 auto; font-size: 12px; line-height: 1.45; }
      .wfr-body > .wfr-kv-group > .wfr-kv > .wfr-value { font-size: 16px; font-weight: 600; line-height: 1.4; text-align: left; overflow-wrap: anywhere; }
      .wfr-failure-code { margin: -4px 0 12px; font: 12px/1.6 var(--wfr-mono); overflow-wrap: anywhere; }
      .wfr-progress { position: relative; height: 16px; margin: 12px 0; overflow: hidden; background: radial-gradient(circle, var(--wfr-muted) 1.5px, transparent 2px) 0 50% / 14px 100% repeat-x; }
      .wfr-scan-head { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; margin-top: 4px; }
      .wfr-scan .wfr-scan-head h3 { margin: 0; font-size: 18px; }
      .wfr-scan-clock { color: var(--wfr-accent); font: 600 14px/1.5 var(--wfr-mono); }
      .wfr-scan > .wfr-kv-group { grid-template-columns: repeat(auto-fit, minmax(min(122px, 100%), 1fr)); margin-top: 20px; }
      .wfr-body.wfr-scan > .wfr-kv-group > .wfr-kv > .wfr-value { font-size: 28px; }
      .wfr-scan-activity { margin: 14px 0 24px; font-size: 14px; font-variant-numeric: tabular-nums; }
      .wfr-scan .wfr-actions { padding-top: 4px; }
      .wfr-progress::after { content: ""; position: absolute; top: 0; bottom: 0; left: 0; right: calc(100% - 8px); background: var(--wfr-panel-bg); animation: wfr-pac-eaten 5s linear infinite; }
      .wfr-progress::before { content: ""; position: absolute; z-index: 1; top: 0; left: 0; width: 16px; height: 16px; border-radius: 50%; background: #e8b004; clip-path: polygon(0 0, 100% 0, 100% 18%, 50% 50%, 100% 82%, 100% 100%, 0 100%); animation: wfr-pac-run 5s linear infinite, wfr-pac-chomp .26s ease-in-out infinite alternate; }
      @keyframes wfr-pac-run { 0% { left: 0; transform: scaleX(1); } 50% { left: calc(100% - 16px); transform: scaleX(1); } 50.01% { left: calc(100% - 16px); transform: scaleX(-1); } 100% { left: 0; transform: scaleX(-1); } }
      @keyframes wfr-pac-chomp { from { clip-path: polygon(0 0, 100% 0, 100% 18%, 50% 50%, 100% 82%, 100% 100%, 0 100%); } to { clip-path: polygon(0 0, 100% 0, 100% 50%, 50% 50%, 100% 50%, 100% 100%, 0 100%); } }
      @keyframes wfr-pac-eaten { 0% { left: 0; right: calc(100% - 8px); } 50% { left: 0; right: 8px; } 50.01% { left: calc(100% - 8px); right: 0; } 100% { left: 8px; right: 0; } }
      .wfr-empty { margin: 14px 0; padding: 38px 16px; border-radius: var(--wfr-radius-l); background: var(--wfr-card-bg); text-align: center; }
      .wfr-value { font-variant-numeric: tabular-nums; }
      .wfr-button { appearance: none; box-sizing: border-box; border: 1px solid transparent; border-radius: var(--wfr-radius-m); background: var(--wfr-button-bg); color: var(--wfr-button-text); padding: 7px 12px; font: inherit; font-size: 13px; font-weight: 500; line-height: 1.45; cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease; }
      .wfr-button:not([hidden]) { display: inline-flex; align-items: center; justify-content: center; max-width: 100%; text-align: center; overflow-wrap: anywhere; }
      .wfr-button:hover:enabled { background: var(--wfr-button-hover); }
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
      .wfr-body > .wfr-success, .wfr-body > .wfr-error { margin: 0 0 12px; padding: 10px 14px; border-radius: var(--wfr-radius-m); background: color-mix(in srgb, currentColor 8%, transparent); }
      .wfr-muted { color: var(--wfr-muted); }
      .wfr-search { width: 100%; box-sizing: border-box; margin-top: 12px; padding: 9px 12px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-search::placeholder { color: var(--wfr-muted); opacity: 1; }
      .wfr-filter-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin-top: 10px; }
      .wfr-filter-row[hidden] { display: none; }
      .wfr-card-note-summary { margin: 8px 0 0; padding: 8px 12px; border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-card-note-summary .wfr-note-tags { margin: 0 0 4px; }
      .wfr-card-note-summary .wfr-note-tags:last-child { margin-bottom: 0; }
      .wfr-card-note-summary .wfr-card-note-text { -webkit-line-clamp: 2; margin: 0; font-size: 13px; }
      .wfr-tag-preview, .wfr-alias-list { font-size: 13px; overflow-wrap: anywhere; min-width: 0; margin-block: 4px; }
      .wfr-tag-preview > summary, .wfr-alias-list > summary { cursor: pointer; color: var(--wfr-accent); }
      .wfr-name-pages { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 6px; }
      .wfr-name-pages { margin-top: 8px; font-size: 12px; font-variant-numeric: tabular-nums; }
      .wfr-name-pages .wfr-button { padding: 4px 7px; font-size: 12px; }
      .wfr-body > .wfr-alias-list { margin: 9px 0; }
      .wfr-select { max-width: 100%; padding: 7px 10px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-toggle { display: flex; align-items: center; gap: 8px; }
      .wfr-browse-tabs { display: flex; flex-wrap: wrap; box-sizing: border-box; gap: 4px; width: fit-content; max-width: 100%; margin: 0 0 20px; padding: 4px; border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
      .wfr-browse-tab { appearance: none; border: 1px solid transparent; border-radius: var(--wfr-radius-s); background: transparent; color: var(--wfr-muted); padding: 6px 15px; font: inherit; font-weight: 500; cursor: pointer; }
      .wfr-browse-tab:hover { color: var(--wfr-button-text); background: var(--wfr-card-bg); }
      .wfr-browse-tab[aria-selected="true"] { color: var(--wfr-button-text); font-weight: 600; background: var(--wfr-launcher-bg); box-shadow: 0 1px 3px rgba(18,32,50,.14); }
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
      .wfr-event-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; margin-top: 14px; }
      .wfr-event-list[hidden] { display: none; }
      .wfr-event { min-width: 0; overflow-wrap: anywhere; border-top: 1px solid var(--wfr-border); padding: 14px 0; transition: background-color 120ms ease; }
      .wfr-event-list > .wfr-event:first-child { border-top-color: transparent; }
      .wfr-event h3 { margin: 0 0 6px; font-size: 15px; font-weight: 600; }
      .wfr-event-unread h3::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 8px; border-radius: 999px; background: var(--wfr-badge-bg); vertical-align: middle; }
      .wfr-root input[type="checkbox"], .wfr-root input[type="radio"] { flex: 0 0 auto; accent-color: var(--wfr-accent); width: 15px; height: 15px; margin: 0; }
      .wfr-hygiene-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); gap: 12px 16px; margin-top: 12px; padding: 16px; border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); }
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
      .wfr-hygiene-filter-summary { flex: 1 1 240px; min-width: 0; overflow-wrap: anywhere; font-size: 13px; }
      .wfr-hygiene-quick, .wfr-hygiene-filter-summary:not([hidden]) { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
      .wfr-hygiene-quick { margin: 12px 0 6px; }
      .wfr-hygiene-quick .wfr-button, .wfr-hygiene-bar .wfr-button { padding: 5px 11px; font-size: 13px; }
      .wfr-hygiene-quick .wfr-button[aria-pressed="true"] { color: var(--wfr-primary-text); background: var(--wfr-primary-bg); }
      .wfr-hygiene-bar .wfr-hygiene-chip { display: block; min-width: 0; max-width: 100%; padding: 3px 8px; color: var(--wfr-panel-text); background: var(--wfr-card-bg); overflow-wrap: anywhere; text-align: left; }
      .wfr-hygiene-summary { margin: 8px 0 2px; }
      .wfr-hygiene-control { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-width: 0; }
      .wfr-tag-finder { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; align-items: center; gap: 5px 4px; min-width: 0; }
      .wfr-tag-finder > span:first-child { grid-column: 1 / -1; }
      .wfr-tag-finder [role="status"] { font-size: 12px; font-variant-numeric: tabular-nums; }
      .wfr-tag-finder .wfr-button { min-width: 28px; padding: 5px; font-size: 16px; }
      .wfr-tag-finder input { min-width: 0; }
      .wfr-hygiene-check { display: flex; align-items: center; gap: 8px; }
      .wfr-hygiene-input { width: 100%; max-width: none; box-sizing: border-box; padding: 7px 10px; border: 1px solid var(--wfr-control-border); border-radius: var(--wfr-radius-m); background: var(--wfr-field-bg); color: var(--wfr-field-text); font: inherit; transition: border-color 120ms ease; }
      .wfr-event-list .wfr-event { padding: 14px 0; }
      .wfr-hygiene-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
      .wfr-hygiene-head .wfr-hygiene-check { flex: 0 0 auto; }
      .wfr-hygiene-head .wfr-hygiene-check span { font-size: 13px; color: var(--wfr-muted); }
      .wfr-hygiene-name { flex: 1 1 auto; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
      .wfr-hygiene-uid { flex: 0 0 auto; color: var(--wfr-muted); font: 12px/1.6 var(--wfr-mono); }
      .wfr-hygiene-line { margin: 5px 0 0; overflow-wrap: anywhere; }
      .wfr-hygiene-protected { color: var(--wfr-accent); font-size: 12px; }
      .wfr-hygiene-facts { font-size: 13px; }
      .wfr-event > .wfr-hygiene-head ~ .wfr-muted:empty { display: none; }
      .wfr-hygiene-head ~ .wfr-actions > .wfr-button { padding: 5px 10px; }
      .wfr-hygiene-head ~ .wfr-actions > .wfr-danger:not(:hover):not(:focus-visible) { color: var(--wfr-error); background: transparent; border-color: transparent; }
      .wfr-event:has(> .wfr-hygiene-head input:checked) > .wfr-actions > .wfr-button:not(.wfr-danger, :hover) { background: var(--wfr-panel-bg); }
      .wfr-event:has(> .wfr-hygiene-head input:checked) { background: color-mix(in srgb, var(--wfr-accent) 8%, transparent); box-shadow: -12px 0 color-mix(in srgb, var(--wfr-accent) 8%, transparent), 12px 0 color-mix(in srgb, var(--wfr-accent) 8%, transparent); }
      .wfr-event .wfr-actions { margin-top: 9px; }
      .wfr-removal-confirm { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); }
      .wfr-batch-panel { margin-top: 10px; }
      .wfr-selection-bar { position: sticky; bottom: 0; z-index: 1; display: flex; flex-direction: column; gap: 6px; margin-top: 14px; padding: 9px 11px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); color: var(--wfr-panel-text); }
      .wfr-body.wfr-body-flush { padding-bottom: 0; }
      .wfr-body-flush > .wfr-event-list { margin-bottom: 24px; }
      .wfr-body-flush > .wfr-selection-bar { margin: 0 -28px; padding: 14px 28px; border-width: 1px 0 0; border-radius: 0; }
      .wfr-selection-bar[hidden], .wfr-selection-row[hidden] { display: none; }
      .wfr-selection-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .wfr-selection-count { font-weight: 600; }
      .wfr-selection-bar .wfr-muted { margin: 0; overflow-wrap: anywhere; }
      .wfr-selection-bar .wfr-muted:empty { display: none; }
      .wfr-selection-row .wfr-button:first-child + .wfr-selection-count { margin-right: auto; }
      .wfr-confirm-list { overflow-wrap: anywhere; max-height: 190px; overflow-y: auto; margin: 6px 0 10px; padding: 6px 8px 6px 26px; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-m); }
      .wfr-removal-confirm.wfr-batch-preview { padding: 15px; border-radius: var(--wfr-radius-l); }
      .wfr-batch-preview .wfr-confirm-list { max-height: clamp(130px, 29vh, 320px); padding: 2px 12px; list-style: none; background: var(--wfr-card-bg); scrollbar-width: thin; }
      .wfr-batch-preview > p { margin: 7px 0; font-size: 13px; }
      .wfr-preview-facts { display: flex; flex-wrap: wrap; gap: 5px 16px; color: var(--wfr-panel-text); font-weight: 600; font-variant-numeric: tabular-nums; }
      .wfr-preview-account { display: flex; align-items: center; gap: 6px 12px; padding: 8px 0; overflow-wrap: anywhere; }
      .wfr-preview-account + .wfr-preview-account { border-top: 1px solid var(--wfr-border); }
      .wfr-preview-identity { display: flex; flex: 1; flex-wrap: wrap; gap: 2px 8px; align-items: baseline; min-width: 0; }
      .wfr-preview-identity > * { min-width: 0; max-width: 100%; }
      .wfr-preview-identity .wfr-hygiene-uid { flex-shrink: 1; }
      .wfr-preview-account .wfr-preview-deselect { flex-shrink: 0; padding: 5px 9px; font-size: 13px; }
      .wfr-restore-notes { margin: 16px 0; padding: 15px; border-radius: var(--wfr-radius-l); background: var(--wfr-card-bg); }
      .wfr-restore-notes .wfr-scan-details { margin-bottom: 0; }
      .wfr-restore-notes .wfr-event { padding: 14px 0; }
      .wfr-restore-notes .wfr-restore-uid { margin: 0 0 9px; overflow-wrap: anywhere; }
      .wfr-restore-sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
      .wfr-restore-sides > div { min-width: 0; padding: 9px 12px; border-radius: var(--wfr-radius-m); background: var(--wfr-panel-bg); overflow-wrap: anywhere; }
      .wfr-restore-sides > div:only-child { grid-column: 1 / -1; }
      .wfr-restore-sides strong { color: var(--wfr-accent); font-size: 13px; }
      .wfr-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }
      .wfr-actions[hidden] { display: none; }
      .wfr-scan-details { margin: 12px 0; }
      .wfr-scan-details > summary { width: fit-content; color: var(--wfr-muted); cursor: pointer; }
      :is(.wfr-empty, .wfr-hygiene-controls, .wfr-sync-notice, .wfr-restore-notes) .wfr-button:not(.wfr-primary, .wfr-danger, :hover) { background: var(--wfr-panel-bg); }
      .wfr-empty > p { margin: 0 0 10px; }
      .wfr-actions .wfr-primary { margin: 0; }
      .wfr-compact-actions { margin-top: 6px; }
      .wfr-body h3 { margin: 18px 0 6px; font-size: 16px; font-weight: 600; }
      .wfr-body h3:first-child { margin-top: 0; }
      .wfr-body > h3:not(:first-child) { margin-top: 34px; }
      .wfr-home { padding-top: 8px; padding-bottom: 20px; }
      .wfr-home-description { margin: 0; font-size: 13px; line-height: 1.55; }
      .wfr-home-find { display: flex; gap: 10px; margin-bottom: 0; }
      .wfr-home-find .wfr-button { display: inline-flex; gap: 10px; align-items: center; padding: 9px 14px; border-radius: 999px; font-weight: 500; }
      .wfr-home-find .wfr-find-people { flex: 1; justify-content: flex-start; }
      .wfr-home-find span { padding-inline-start: 12px; color: var(--wfr-muted); border-inline-start: 1px solid var(--wfr-border); font-size: 13px; font-weight: 400; }
      .wfr-home-find .wfr-button::before { content: ""; display: block; width: 18px; height: 18px; flex-shrink: 0; background: var(--wfr-accent); mask: center / contain no-repeat; }
      .wfr-home-find .wfr-find-people::before { mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20' fill='none' stroke='black' stroke-width='1.8'%3E%3Ccircle cx='8.5' cy='8.5' r='6.3'/%3E%3Cpath stroke-linecap='round' d='m13 13 5 5'/%3E%3C/svg%3E"); }
      .wfr-home-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 48px; }
      .wfr-home-module { display: flex; flex-direction: column; min-width: 0; padding: 22px 0; border-top: 1px solid var(--wfr-border); }
      .wfr-home .wfr-home-module-title { margin: 0 0 8px; font-size: 16px; font-weight: 600; line-height: 1.45; }
      .wfr-home-module .wfr-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 2px 0; padding: 0; border-top: 0; }
      .wfr-home-module .wfr-row strong { flex: 0 0 auto; color: var(--wfr-muted); font-size: 13px; font-weight: 400; }
      .wfr-home-module .wfr-value { min-width: 0; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
      .wfr-home-module .wfr-home-time { color: var(--wfr-muted); font-size: 12px; font-weight: 400; }
      .wfr-home-module .wfr-kv-group { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 16px; }
      .wfr-home-module .wfr-kv-group > .wfr-kv { flex-direction: column-reverse; align-items: flex-start; justify-content: flex-end; gap: 0; margin: 0; }
      .wfr-home-module .wfr-kv-group > .wfr-kv:has(> .wfr-home-time) { grid-column: 1 / -1; order: 1; flex-flow: row wrap; justify-content: flex-start; gap: 0 8px; margin-top: 6px; }
      .wfr-home-module .wfr-kv-group > .wfr-kv:has(> .wfr-home-time) > strong { font-size: 12px; }
      .wfr-home-module .wfr-kv > .wfr-value:not(.wfr-home-time) { font-size: 32px; font-weight: 600; line-height: 1.25; letter-spacing: -.02em; text-align: left; }
      .wfr-home-following .wfr-value:not(.wfr-home-time) { color: var(--wfr-accent); }
      .wfr-home-followers .wfr-value:not(.wfr-home-time) { color: var(--wfr-follower); }
      .wfr-unread-link { min-width: 24px; min-height: 24px; border: 0; padding: 0; background: transparent; color: var(--wfr-badge-bg); font: inherit; letter-spacing: inherit; text-align: left; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 5px; cursor: pointer; }
      .wfr-directory-lead { margin: 0; font-weight: 600; }
      .wfr-directory > .wfr-kv-group { display: flex; flex-wrap: wrap; gap: 5px 20px; margin: 0 0 14px; }
      .wfr-directory > .wfr-kv-group > .wfr-kv { flex-flow: row wrap; align-items: baseline; gap: 6px; background: none; padding: 0; border: 0; }
      .wfr-directory > .wfr-kv-group > .wfr-kv > .wfr-value { font-size: 14px; }
      .wfr-directory > .wfr-kv-group > .wfr-kv > strong { font-size: 13px; }
      .wfr-directory > .wfr-actions, .wfr-directory > .wfr-event-list { margin-top: 10px; }
      .wfr-directory > .wfr-muted:empty, .wfr-alias:empty { display: none; }
      .wfr-directory > .wfr-muted:first-child { margin-top: 0; }
      .wfr-search-row:not([hidden]) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin-top: 12px; }
      .wfr-search-row:has(.wfr-tag-finder) { align-items: flex-end; }
      .wfr-search-row .wfr-tag-finder { flex: 1 1 240px; }
      .wfr-search-row .wfr-search { flex: 1 1 260px; min-width: 0; margin-top: 0; }
      .wfr-search-row .wfr-select { min-width: 0; max-width: min(100%, 260px); }
      .wfr-search-row .wfr-actions { margin: 0; }
      .wfr-list-summary, .wfr-history-warning { margin: 9px 0 0; color: var(--wfr-muted); font-size: 13px; line-height: 1.55; }
      .wfr-history-warning { flex-basis: 100%; color: var(--wfr-error); }
      .wfr-overview-history { margin: 4px 0 16px; font-size: 13px; }
      .wfr-overview-filters { display: flex; gap: 6px; flex-wrap: wrap; }
      .wfr-overview-filters .wfr-relation-filter { flex: 1; background: var(--wfr-card-bg); }
      .wfr-overview-filters .wfr-relation-filter[aria-pressed="true"] { color: var(--wfr-primary-text); font-weight: 600; background: var(--wfr-primary-bg); }
      .wfr-overview-filters .wfr-select { display: none; }
      .wfr-person-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; min-width: 0; overflow-wrap: anywhere; }
      .wfr-person-head .wfr-actions { margin: 0 0 0 auto; }
      .wfr-body .wfr-person-head > h3, .wfr-person-head .wfr-row { margin: 0; }
      .wfr-uid, .wfr-observed, .wfr-person-head .wfr-row { font-size: 12px; color: var(--wfr-muted); font-variant-numeric: tabular-nums; }
      .wfr-uid { font-family: var(--wfr-mono); }
      .wfr-directory .wfr-event-list { gap: 0; }
      .wfr-directory .wfr-person-row { display: grid; grid-template-columns: minmax(0, 1fr) fit-content(55%); align-content: center; column-gap: 10px; padding: 13px 0; }
      .wfr-person-row > :not(.wfr-actions) { grid-column: 1; min-width: 0; }
      .wfr-person-row > .wfr-actions { grid-column: 2; grid-row: 1 / span 6; align-self: center; justify-content: flex-end; gap: 4px; margin: 0; }
      .wfr-directory .wfr-actions .wfr-button, .wfr-change-detail .wfr-button { padding: 6px 9px; }
      .wfr-directory .wfr-person-row .wfr-button { padding-inline: 6px; }
      .wfr-directory .wfr-person-row .wfr-button:not(:hover) { background: transparent; border-color: transparent; }
      .wfr-person-row .wfr-button.wfr-timeline-action { color: var(--wfr-accent); }
      .wfr-person-row .wfr-clear-event { margin-inline-start: 6px; color: var(--wfr-muted); }
      .wfr-person-row .wfr-clear-event:is(:hover, :focus-visible) { color: var(--wfr-error); }
      .wfr-person-row .wfr-change-line, .wfr-person-row > p.wfr-muted, .wfr-alias { margin: 2px 0 0; font-size: 13px; }
      .wfr-change-line { display: flex; flex-wrap: wrap; gap: 0 8px; }
      .wfr-rename, .wfr-alias { color: var(--wfr-accent); }
      .wfr-person-row .wfr-card-note-summary { margin: 5px 0 0; padding: 0; background: transparent; }
      .wfr-person-row .wfr-note-tags, .wfr-person-row .wfr-note-preview { margin: 3px 0 0; }
      .wfr-person-row .wfr-note-preview { font-size: 13px; -webkit-line-clamp: 2; }
      .wfr-history { margin: 16px 0 0; }
      .wfr-history-entry { --wfr-source: var(--wfr-accent); position: relative; padding: 0 0 19px 21px; overflow-wrap: anywhere; }
      .wfr-history-follower { --wfr-source: var(--wfr-follower); }
      .wfr-history-entry:not(:last-child)::before { content: ""; position: absolute; left: 5px; top: 12px; bottom: -10px; width: 1px; background: var(--wfr-border); }
      .wfr-history-entry::after { content: ""; position: absolute; left: 1px; top: 7px; width: 9px; height: 9px; border-radius: 50%; background: var(--wfr-source); }
      .wfr-history-entry strong { font-weight: 600; }
      .wfr-history-entry > small { display: block; margin-top: 2px; }
      .wfr-history-meta { display: flex; flex-wrap: wrap; gap: 2px 12px; margin-top: 3px; color: var(--wfr-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
      .wfr-history-meta > span { color: var(--wfr-source); }
      .wfr-batch-view { display: flex; flex-direction: column; }
      .wfr-change-count { margin-inline-start: 12px; color: var(--wfr-muted); font-size: 13px; }
      .wfr-batch-view > .wfr-search-row { margin-top: 0; }
      .wfr-directory-summary { display: flex; flex-wrap: wrap; gap: 0 10px; justify-content: space-between; align-items: baseline; }
      .wfr-key-hint { color: var(--wfr-muted); font-size: 12px; }
      .wfr-batch-view .wfr-empty .wfr-button { margin-inline-start: 10px; }
      .wfr-batch-view > :not(.wfr-change-split) { flex: none; }
      .wfr-change-split:not([hidden]) { display: grid; grid-template-columns: minmax(0, 40%) minmax(0, 1fr); margin-top: 14px; min-height: 230px; flex: 1 1 430px; overflow: hidden; border: 1px solid var(--wfr-border); border-radius: var(--wfr-radius-l); }
      .wfr-change-roster, .wfr-change-detail { overflow: auto; min-width: 0; scrollbar-width: thin; scrollbar-color: var(--wfr-control-border) transparent; }
      .wfr-change-roster { padding: 9px; background: var(--wfr-card-bg); border-right: 1px solid var(--wfr-border); }
      .wfr-update-changes { list-style: none; margin: 0; padding: 0; }
      .wfr-change-person { display: flex; gap: 2px; align-items: center; margin-bottom: 3px; border-radius: var(--wfr-radius-m); }
      .wfr-change-person:focus-within, .wfr-change-person:hover { background: var(--wfr-panel-bg); }
      .wfr-person-pick { appearance: none; display: grid; grid-template-columns: minmax(0, 1fr) fit-content(50%); flex: 1; text-align: left; gap: 3px 8px; min-width: 0; border: 0; border-radius: var(--wfr-radius-m); padding: 11px 12px; font: inherit; color: var(--wfr-panel-text); background: transparent; cursor: pointer; overflow-wrap: anywhere; }
      .wfr-person-pick[aria-pressed="true"] { color: var(--wfr-accent); background: color-mix(in srgb, currentColor 12%, var(--wfr-card-bg)); }
      .wfr-person-pick > span, .wfr-person-pick small { font-size: 12px; }
      .wfr-person-pick > span { align-self: start; padding-top: 2px; font-variant-numeric: tabular-nums; }
      .wfr-person-pick > strong, .wfr-person-pick > small { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
      .wfr-person-pick small { grid-column: 1 / -1; color: var(--wfr-muted); }
      .wfr-person-pick[aria-pressed="true"] small { color: var(--wfr-panel-text); }
      .wfr-change-account { display: grid; place-items: center; width: 30px; height: 34px; color: var(--wfr-muted); font: 17px/1 var(--wfr-sans); text-decoration: none; }
      .wfr-change-account:hover { color: var(--wfr-accent); }
      .wfr-change-detail { padding: 16px 18px; overflow-wrap: anywhere; }
      .wfr-change-detail .wfr-history-entry { padding-bottom: 13px; }
      .wfr-person-sources { margin: 10px 0; padding: 8px 12px; border-radius: var(--wfr-radius-m); background: var(--wfr-card-bg); font-size: 13px; }
      .wfr-person-sources p { margin: 2px 0; }
      .wfr-history-entry:last-child { padding-bottom: 0; }
      .wfr-history + .wfr-button { margin-top: 12px; }
      .wfr-change-detail .wfr-card-note-summary { padding: 0; background: transparent; }
      .wfr-change-detail .wfr-person-head h3 { font-size: 18px; }
      .wfr-change-detail > .wfr-actions { margin-top: 10px; }
      .wfr-change-detail h4 { margin: 14px 0 0; padding-top: 10px; border-top: 1px solid var(--wfr-border); font: 600 14px/1.5 var(--wfr-sans); }
      .wfr-home-hint, .wfr-home-module > p.wfr-muted:not(.wfr-home-description) { margin: 7px 0 0; font-size: 13px; line-height: 1.5; }
      .wfr-home-module > .wfr-actions { margin-top: auto; padding-top: 16px; gap: 4px; }
      .wfr-home-module .wfr-button { padding: 6px 10px; font-size: 13px; }
      .wfr-home-module .wfr-home-text-button { padding-inline: 7px; border-color: transparent; background: transparent; }
      .wfr-home-text-button:hover:enabled { border-color: transparent; background: var(--wfr-button-hover); color: var(--wfr-accent); }
      .wfr-home-all-update { grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, auto); align-items: center; gap: 5px 20px; padding: 26px 0 28px; border-top: 0; }
      .wfr-home-intro { position: relative; padding-inline-start: 82px; min-width: 0; overflow-wrap: anywhere; }
      .wfr-home-intro::before { content: ""; position: absolute; left: 0; top: calc(50% - 32px); box-sizing: border-box; width: 64px; height: 64px; border: 1.5px solid var(--wfr-accent); border-radius: 50%; color: var(--wfr-accent); background: radial-gradient(circle at 30% 66%, var(--wfr-follower) 0 3.5px, transparent 4px), radial-gradient(circle at 66% 74%, currentColor 0 2.5px, transparent 3px), radial-gradient(circle, currentColor 0 2.5px, transparent 3px 17px, color-mix(in srgb, currentColor 45%, transparent) 17.5px 18.5px, transparent 19px), conic-gradient(from -20deg, transparent, color-mix(in srgb, currentColor 34%, transparent) 70deg, transparent 70.5deg); }
      .wfr-home-intro small { display: block; color: var(--wfr-muted); font-size: 12px; font-weight: 500; }
      .wfr-home-attention .wfr-home-intro { --wfr-accent: var(--wfr-error); }
      .wfr-home .wfr-home-intro > h3 { margin: 2px 0; font-size: 24px; line-height: 1.35; }
      .wfr-home .wfr-home-shortcut > h3 { margin: 0; }
      .wfr-home-all-update > .wfr-actions { grid-column: 2; grid-row: 1; align-self: center; justify-content: flex-end; margin: 0; max-width: 305px; padding: 0; gap: 6px; }
      .wfr-home-all-update > .wfr-home-hint { grid-column: 1 / -1; }
      .wfr-home-all-update .wfr-primary { padding: 7px 14px; font-weight: 600; }
      .wfr-home-shortcut { position: relative; gap: 4px; }
      .wfr-home-shortcut-button { appearance: none; position: static; display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; border: 0; padding: 0; background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer; }
      .wfr-home-shortcut-button::before { content: ""; position: absolute; inset: 0; border-radius: var(--wfr-radius-l); }
      .wfr-home-shortcut-button::after { content: ""; width: 7px; height: 7px; margin-inline-end: 3px; border-top: 1.5px solid; border-right: 1.5px solid; color: var(--wfr-muted); transform: rotate(45deg); }
      .wfr-home-shortcut-button:hover, .wfr-home-shortcut-button:focus-visible { color: var(--wfr-accent); }
      .wfr-home .wfr-home-shortcut-button:focus-visible { outline: none; }
      .wfr-home-shortcut-button:focus-visible::before { outline: 2px solid var(--wfr-accent); outline-offset: 2px; }
      .wfr-home-tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding-top: 18px; border-top: 1px solid var(--wfr-border); }
      .wfr-home-tools .wfr-actions { margin-top: 0; }
      .wfr-home .wfr-home-tools > h3 { margin: 0; }
      .wfr-home-tools .wfr-button:not(:hover) { background: transparent; }
      .wfr-home-tools .wfr-actions { margin-inline: -12px; }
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
      .wfr-note-link:hover { background: var(--wfr-button-hover); }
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
      .wfr-new-year { position: relative; overflow: hidden; padding: 24px 0 20px; border-bottom: 1px solid var(--wfr-border); text-align: center; }
      .wfr-new-year pre { display: block; width: max-content; margin: 0 auto -53px; padding: 0; border: 0; background: none; color: inherit; font: 16px/18px "MS PGothic", Saitamaar, Mona; letter-spacing: 0; white-space: pre; transform: scale(.7); transform-origin: 50% 0; }
      .wfr-new-year strong { font-size: 24px; letter-spacing: .12em; }
      .wfr-new-year i { position: absolute; top: 46%; left: 14%; width: 4px; height: 4px; border-radius: 50%; color: var(--wfr-accent); opacity: 0; animation: wfr-firework 1.4s ease-out .3s 3; }
      .wfr-new-year i:nth-child(2) { top: 40%; left: 84%; color: var(--wfr-follower); animation-delay: .7s; }
      .wfr-new-year i:nth-child(3) { top: 62%; left: 73%; color: var(--wfr-badge-bg); animation-delay: 1.1s; }
      @keyframes wfr-firework { 0% { box-shadow: 0 0, 0 0, 0 0, 0 0, 0 0, 0 0, 0 0, 0 0; opacity: 1; } 60% { opacity: 1; } 100% { box-shadow: 0px -30px, 21px -21px, 30px 0px, 21px 21px, 0px 30px, -21px 21px, -30px 0px, -21px -21px; opacity: 0; } }
      .wfr-changelog-list { margin: 7px 0; padding-left: 22px; }
      .wfr-changelog-link { margin-inline-start: auto; padding: 3px 7px; border-color: transparent; background: transparent; color: var(--wfr-muted); font: 12px/1.5 var(--wfr-sans); }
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
      .wfr-toolkit-launcher::before { content: ""; flex: none; box-sizing: border-box; width: 18px; height: 18px; border: 1.5px solid; border-radius: 50%; color: var(--wfr-accent); background: radial-gradient(circle, currentColor 0 1.5px, transparent 2px), conic-gradient(from -20deg, transparent, color-mix(in srgb, currentColor 55%, transparent) 80deg, transparent 80.5deg); }
      .wfr-usage-corner { padding: 5px 10px; border: 1px solid var(--wfr-launcher-border); border-radius: 999px; background: var(--wfr-launcher-bg); color: var(--wfr-launcher-text); font: 12px/1.35 var(--wfr-sans); cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease; }
      .wfr-usage-corner:hover, .wfr-usage-corner:focus-visible { border-color: var(--wfr-launcher-hover-border); background: var(--wfr-launcher-hover-bg); }
      .wfr-toolkit-launcher { display: inline-flex; align-items: center; gap: 8px; padding: 9px 15px 9px 11px; border: 1px solid var(--wfr-launcher-border); border-radius: 999px; box-shadow: 0 4px 16px -4px rgba(18,32,50,.22); background: var(--wfr-launcher-bg); color: var(--wfr-launcher-text); font: 500 13px/1.35 var(--wfr-sans); transition: background-color 120ms ease, border-color 120ms ease; }
      .wfr-toolkit-launcher:hover:enabled, .wfr-toolkit-launcher:focus-visible { border-color: var(--wfr-launcher-hover-border); background: var(--wfr-launcher-hover-bg); }
      .wfr-launcher-badge { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; min-width: 19px; height: 19px; padding: 0 6px; box-sizing: border-box; border-radius: 999px; background: var(--wfr-badge-bg); color: var(--wfr-badge-text); font-size: 12px; font-weight: 700; line-height: 1; }
      .wfr-launcher-badge[hidden] { display: none; }
      @media (max-width: 810px) {
        .wfr-directory .wfr-person-row { grid-template-columns: minmax(0, 1fr); }
        .wfr-person-row > .wfr-actions { grid-column: 1; grid-row: auto; justify-content: flex-start; margin: 5px 0 0 -7px; }
      }
      @media (min-width: 681px) and (max-height: 800px) {
        .wfr-body.wfr-home { padding-block: 4px 14px; }
        .wfr-home .wfr-home-module { padding-block: 15px; }
        .wfr-home-grid { column-gap: 36px; }
        .wfr-home-tools { padding-top: 12px; }
        .wfr-home-footer { margin-top: 7px; }
      }
      @media (max-width: 680px) {
        .wfr-key-hint { display: none; }
        .wfr-home-find span { display: none; }
        .wfr-home-find .wfr-button { gap: 6px; padding: 8px 10px; font-size: 13px; justify-content: center; }
        .wfr-restore-sides { grid-template-columns: minmax(0, 1fr); gap: 10px; }
        .wfr-preview-account { gap: 6px; }
        .wfr-batch-preview .wfr-confirm-list { padding-inline: 7px; }
        .wfr-change-split:not([hidden]) { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(108px, 32%) minmax(0, 1fr); min-height: 360px; }
        .wfr-change-roster { border: 0; border-bottom: 1px solid var(--wfr-border); }
        .wfr-change-detail { padding: 14px; }
        .wfr-home-all-update { grid-template-columns: minmax(0, 1fr); }
        .wfr-home-all-update > .wfr-actions { grid-column: 1; grid-row: auto; max-width: none; justify-content: flex-start; padding-top: 8px; }
        .wfr-home-intro { padding-inline-start: 0; }
        .wfr-home-intro::before { display: none; }
        .wfr-overlay { padding: 16px; }
        .wfr-panel { max-height: calc(100vh - 32px); }
        .wfr-panel-fixed { min-height: min(640px, calc(100vh - 32px)); }
        .wfr-body-flush > .wfr-event-list { margin-bottom: 18px; }
        .wfr-body-flush > .wfr-selection-bar { margin: 0 -18px; padding: 10px 18px; }
        .wfr-header { gap: 10px; padding: 14px 18px; }
        .wfr-body { padding: 8px 18px 18px; }
        .wfr-home-grid { grid-template-columns: minmax(0, 1fr); }
        .wfr-home-module { padding: 18px 0; }
      }
      .wfr-selection-bar-running .wfr-muted { max-height: 4.8em; overflow-y: auto; }
      @media (max-width: 360px), (max-height: 520px) {
        .wfr-selection-bar:not(.wfr-selection-bar-running) { position: static; }
      }
      @media (max-width: 480px) {
        .wfr-body { padding: 6px 14px 14px; }
        .wfr-new-year i:nth-child(3) { display: none; }
        .wfr-header { padding-inline: 14px; }
        .wfr-body-flush > .wfr-selection-bar { margin-inline: -14px; padding-inline: 14px; }
        .wfr-removal-confirm.wfr-batch-preview { padding: 10px; }
        .wfr-batch-preview .wfr-confirm-list { max-height: clamp(96px, 20vh, 156px); }
        .wfr-preview-facts { gap: 2px 10px; font-size: 13px; }
        .wfr-preview-account { padding-block: 6px; }
        .wfr-batch-preview > p { font-size: 12px; margin-block: 6px; line-height: 1.5; }
        .wfr-person-pick { padding: 7px 9px; gap: 2px 5px; }
        .wfr-person-pick small { -webkit-line-clamp: 1; }
        .wfr-change-roster { padding: 6px; }
        .wfr-change-detail { padding: 12px; }
        .wfr-change-split:not([hidden]) { margin-top: 9px; min-height: 290px; }
        .wfr-directory-summary .wfr-list-summary { margin-top: 6px; font-size: 12px; }
        .wfr-change-detail .wfr-person-head h3 { font-size: 16px; line-height: 1.4; }
        .wfr-body.wfr-scan > .wfr-kv-group { grid-template-columns: repeat(2, minmax(0,1fr)); }
        .wfr-scan .wfr-scan-head h3 { font-size: 16px; }
        .wfr-body.wfr-scan > .wfr-kv-group > .wfr-kv > .wfr-value { font-size: 18px; }
        .wfr-body.wfr-scan > .wfr-kv-group > .wfr-kv { padding: 8px 10px; }
        .wfr-hygiene-quick .wfr-button, .wfr-hygiene-bar .wfr-button { padding: 6px 8px; }
        .wfr-header-with-back { grid-template-columns: minmax(0, 1fr) auto; row-gap: 6px; }
        .wfr-header-with-back h2 { grid-column: 1 / -1; grid-row: 2; text-align: start; }
        .wfr-overview-filters .wfr-relation-filter { display: none; }
        .wfr-overview-filters .wfr-select { display: block; width: 100%; }
        .wfr-body > .wfr-kv-group { grid-template-columns: repeat(auto-fill, minmax(min(140px, 100%), 1fr)); }
      }
      @media (prefers-reduced-motion: reduce) {
        .wfr-button, .wfr-toolkit-launcher, .wfr-usage-corner, .wfr-event, .wfr-home-module,
        .wfr-search, .wfr-select, .wfr-hygiene-input, .wfr-note-textarea, .wfr-note-tag-input { transition: none; }
        .wfr-progress::before, .wfr-progress::after, .wfr-new-year i { animation: none; }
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
  installRelationshipSync();
  installPageRouteHook();
  syncPageRouteFeatures();
  if (usageEnabledPreference) startUsageTracking(false);
  scheduleNormalSurfaceStartupCoordinators();
})();
