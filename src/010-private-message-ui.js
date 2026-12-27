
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
      .wfr-pm-export-root { color-scheme: light; --wfr-pm-bg: #faf9f6; --wfr-pm-text: #1f2328; --wfr-pm-border: #dcdad2; --wfr-pm-hover-bg: #f0eee8; --wfr-pm-accent: #3d6b5e; --wfr-pm-muted: #656963; position: absolute; top: 10px; right: 58px; z-index: 20; display: inline-flex; align-items: center; justify-content: flex-end; gap: 4px; max-width: min(520px, calc(100% - 68px)); font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", system-ui, sans-serif; }
      .wfr-pm-export-root.wfr-theme-dark { color-scheme: dark; --wfr-pm-bg: #1e2022; --wfr-pm-text: #e6e8eb; --wfr-pm-border: #383c40; --wfr-pm-hover-bg: #292d30; --wfr-pm-accent: #68a694; --wfr-pm-muted: #9aa0a6; }
      @media (prefers-color-scheme: dark) {
        .wfr-pm-export-root.wfr-theme-system { color-scheme: dark; --wfr-pm-bg: #1e2022; --wfr-pm-text: #e6e8eb; --wfr-pm-border: #383c40; --wfr-pm-hover-bg: #292d30; --wfr-pm-accent: #68a694; --wfr-pm-muted: #9aa0a6; }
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
