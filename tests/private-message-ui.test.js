"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { assert, createFakeDocument } = require("./friend-notes-fixture");

const source = fs.readFileSync(path.resolve(__dirname, "..", "weibo-toolkit.user.js"), "utf8");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function openPrivateMessagePage(participantNameText = "测试会话", { pickerWait, writeWait, group = false } = {}) {
  const { document, MutationObserver } = createFakeDocument();
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const node = createElement(tag);
    node.dataset = {};
    return node;
  };
  const surface = document.createElement("div");
  const header = document.createElement("header");
  const addUser = document.createElement("i");
  addUser.className = group ? "native-control" : "add-user";
  addUser.closest = (selector) =>
    selector === ".right-container .message header" && header.contains(addUser) ? header : null;
  header.append(addUser);
  surface.append(header);
  const querySurface = surface.querySelector.bind(surface);
  surface.querySelector = (selector) => selector === "header.header .set .add-user"
    ? querySurface(".add-user") : querySurface(selector);
  const owner = document.createElement("span");
  owner.textContent = "1001";
  const participant = document.createElement("span");
  participant.textContent = "2001";
  const name = document.createElement("span");
  name.textContent = participantNameText;
  for (const [node, selector] of [
    [owner, ".user .hidden"], [participant, ".sessionlist.active .hidden"], [name, ".sessionlist.active .username"],
  ]) {
    node.closest = (selectors) => selectors.split(", ").includes(selector) ? node : null;
  }
  const session = document.createElement("div");
  session.className = "sessionlist active";
  session.querySelector = (selector) => ({
    ".hidden": participant, ".username": name,
  })[selector] || null;
  const composer = document.createElement("textarea");
  document.body.append(surface, session, composer);
  const querySelector = document.querySelector.bind(document);
  document.querySelector = (selector) => ({
    ".sessionlist.active": session.classList.contains("active") ? session : null,
    ".user .left .hidden, .user .hidden": owner,
    ".right-container .message": surface,
    ".right-container textarea": composer,
  })[selector] || querySelector(selector);

  const listeners = new Map();
  const reads = [];
  const written = [];
  let closed = false;
  let pending;
  let lastSuggestedName = null;
  const frames = [];
  // Execute the unmodified entry point: the usual test loader skips startup.
  vm.runInNewContext(source, {
    document, MutationObserver, URL, URLSearchParams, Blob, BigInt, AbortController,
    location: { origin: "https://api.weibo.com", pathname: "/chat" },
    window: {
      addEventListener: (type, listener) => listeners.set(type, listener),
      removeEventListener: (type) => listeners.delete(type),
    },
    unsafeWindow: {
      async showSaveFilePicker(options = {}) {
        lastSuggestedName = options.suggestedName || null;
        await pickerWait;
        return { async createWritable() {
          return {
            async write(markdown) { await writeWait; written.push(markdown); },
            async close() { closed = true; },
          };
        } };
      },
    },
    GM_getValue(key, fallback) {
      reads.push(key);
      return key === "weiboToolkit.theme.v1" ? "dark" : fallback;
    },
    GM_registerMenuCommand() { throw new Error("normal-page startup must not run on chat"); },
    fetch(href, options) {
      assert(new URL(href).pathname === "/webim/2/direct_messages/conversation.json",
        "the actual private-message request must run");
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, signal: options.signal };
        options.signal.addEventListener("abort", () => {
          const error = new Error("Aborted");
          error.name = "AbortError";
          reject(error);
        }, { once: true });
      });
    },
    setTimeout, clearTimeout, requestAnimationFrame(callback) { frames.push(callback); },
  }, { filename: "weibo-toolkit.user.js" });

  const root = document.getElementById("wfr-pm-export-root");
  assert(root && root.classList.contains("wfr-theme-dark"), "chat loads its saved theme and mounts export controls");
  assert(reads.length === 1 && reads[0] === "weiboToolkit.theme.v1", "chat reads no unrelated preferences");
  return {
    document,
    root,
    owner,
    participant,
    name,
    listeners,
    written,
    addUser,
    session,
    setText(target, value) {
      target.textContent = value;
      const observer = document.observers[0];
      if (observer.options.characterData && observer.options.subtree) {
        observer.callback([{ type: "characterData", target: { parentElement: target } }]);
      }
    },
    setClass(target, className) {
      target.className = className;
      const observer = document.observers[0];
      const { attributes, subtree, attributeFilter } = observer.options;
      if (observer.connected && attributes && subtree && (!attributeFilter || attributeFilter.includes("class"))) {
        observer.callback([{ type: "attributes", attributeName: "class", target }]);
      }
    },
    flushFrames: () => frames.splice(0).forEach((callback) => callback()),
    pending: () => pending,
    closed: () => closed,
    lastSuggestedName: () => lastSuggestedName,
  };
}

async function delayedWriteStatus() {
  let fail;
  const view = openPrivateMessagePage("会话", { writeWait: new Promise((_, reject) => { fail = reject; }) });
  const status = view.root.querySelector("span");
  await view.root.querySelector("button").click();
  view.pending().resolve({ ok: true, status: 200, headers: { get: () => "application/json" },
    text: async () => JSON.stringify({ direct_messages: [] }) });
  await tick();
  view.setText(view.participant, "3003");
  view.flushFrames();
  fail(new Error("simulated file failure"));
  await tick();
  view.flushFrames();
  assert(!status.textContent && !view.listeners.has("beforeunload"), "a different conversation sees no private status");
  status.scrollLeft = 48;
  view.setText(view.participant, "2001");
  view.flushFrames();
  assert(status.textContent.startsWith("写入失败") && status.textContent.includes("所选文件") && status.scrollLeft === 0,
    "a delayed write failure is shown from its first character in the originating chat");
  view.setText(view.owner, "9001");
  view.flushFrames();
  assert(!status.textContent, "matching participant alone cannot disclose a write failure");
}

async function redirectedLogin() {
  const view = openPrivateMessagePage();
  await view.root.querySelector("button").click();
  view.pending().resolve({
    ok: true, status: 200, url: "https://passport.weibo.com/login", headers: { get: () => "text/html" },
    text: async () => "<html>login</html>",
  });
  await tick();
  assert(view.root.querySelector("span").textContent.includes("登录状态异常") && !view.written.length,
    "a redirected login response is reported without writing a file");
}

(async () => {
  await delayedWriteStatus();
  await redirectedLogin();
  const direct = openPrivateMessagePage();
  assert(!direct.root.querySelector("button").disabled,
    "an ordinary chat with the current header control and no legacy avatar class can export");
  const group = openPrivateMessagePage("测试群聊", { group: true });
  assert(group.root.querySelector("button").disabled &&
    group.root.querySelector("span").textContent === "仅支持当前普通单聊",
    "a group chat with a numeric ID and composer cannot export");
  group.setClass(group.addUser, "add-user");
  group.flushFrames();
  assert(!group.root.querySelector("button").disabled && group.root.querySelector("span").textContent === "",
    "initializing a single-chat header control by class enables export without a node insertion");
  group.setClass(group.addUser, "native-control");
  group.flushFrames();
  assert(group.root.querySelector("button").disabled,
    "removing the single-chat header class disables export without a node removal");
  direct.setClass(direct.session, "sessionlist");
  direct.flushFrames();
  assert(direct.root.querySelector("button").disabled,
    "clearing the active session class disables export while no chat is selected");
  direct.setClass(direct.session, "sessionlist active");
  direct.flushFrames();
  assert(!direct.root.querySelector("button").disabled,
    "restoring the active class enables export without remounting the session");
  const unnamed = openPrivateMessagePage("");
  assert(unnamed.root.querySelector("button").disabled, "a chat without a participant name is not ready");
  unnamed.setText(unnamed.name, "已补齐的昵称");
  unnamed.flushFrames();
  assert(!unnamed.root.querySelector("button").disabled, "updating an existing name text node enables export");

  for (const changed of ["participant", "owner"]) {
    const view = openPrivateMessagePage();
    const button = view.root.querySelector("button");
    await button.click();
    view.setText(view[changed], "3003");
    view.flushFrames();
    assert(view.pending().signal.aborted && !view.root.textContent.includes("正在读取"),
      `changing the ${changed} aborts a pending read and hides the old progress immediately`);
    await tick();
    assert(!button.disabled && !view.listeners.has("beforeunload") && !view.written.length,
      "a cancelled read releases the guard and does not write a file");
  }

  for (const changed of ["participant", "owner"]) {
    let selectFile;
    const pickerWait = new Promise((resolve) => { selectFile = resolve; });
    const view = openPrivateMessagePage("原会话", { pickerWait });
    const button = view.root.querySelector("button");
    await button.click();
    view[changed].textContent = "3003";
    selectFile();
    await tick();
    const request = view.pending();
    if (request) {
      request.resolve({ ok: true, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ direct_messages: [] }) });
      await tick();
    }
    assert(!request && !view.written.length && !view.listeners.has("beforeunload"),
      `changing the ${changed} while choosing a file must stop before the first read or write`);
    assert(!button.disabled && view.root.querySelector("span").textContent.includes("已停止"),
      "the user can start a fresh export after the conversation or login changes");
  }
  for (const switchWhileSaving of [true, false]) {
    let finishWrite;
    const writeWait = new Promise((resolve) => { finishWrite = resolve; });
    const writing = openPrivateMessagePage("写入中的会话", { writeWait });
    const writingButton = writing.root.querySelector("button");
    const status = writing.root.querySelector("span");
    writingButton.focus();
    await writingButton.click();
    writing.pending().resolve({ ok: true, headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ direct_messages: [] }) });
    await tick();
    assert(status.getAttribute("tabindex") === "0" && writing.document.activeElement === status,
      "a disabled export action transfers keyboard focus to the scrollable status");
    assert(writingButton.disabled && writing.listeners.has("beforeunload"),
      "the final write keeps its unload guard and offers no ineffective cancel action");

    // Keep the same participant selected and change the owner's existing text node.
    const switchOwner = () => {
      writing.setText(writing.owner, "3003");
      writing.flushFrames();
    };
    if (switchWhileSaving) {
      switchOwner();
      assert(status.textContent === "" && writingButton.disabled && writing.listeners.has("beforeunload"),
        "the original write stays protected without showing its status to the new account");
    }
    finishWrite();
    await tick();
    assert(writing.closed() && !writingButton.disabled && !writing.listeners.has("beforeunload"),
      "committing the original file restores the export control and releases its unload guard");
    if (!switchWhileSaving) {
      writing.flushFrames();
      assert(status.textContent.includes("已导出"), "the originating account sees the successful result");
      switchOwner();
    }
    assert(status.textContent === "",
      `the new owner sees no stale export result when switching ${switchWhileSaving ? "during" : "after"} the write`);
  }

  for (const outcome of ["success", "failure", "cancel"]) {
    const view = openPrivateMessagePage();
    const button = view.root.querySelector("button");
    assert(!view.listeners.has("beforeunload"), "idle chat installs no unload guard");
    await button.click();
    assert(view.pending() && view.listeners.has("beforeunload"), "a running export protects page unload");
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    view.listeners.get("beforeunload")(event);
    assert(prevented && event.returnValue === "", "the running guard requests the browser leave confirmation");
    if (outcome === "success") {
      view.pending().resolve({
        ok: true, status: 200, headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ direct_messages: [] }),
      });
    } else if (outcome === "failure") {
      view.pending().reject(new Error("simulated network failure"));
    } else {
      await button.click();
    }
    await tick();
    assert(!view.listeners.has("beforeunload"), `${outcome} releases the unload guard`);
    assert(!button.disabled && button.textContent === "导出 Markdown", `${outcome} restores export controls`);
    assert(view.written.length === (outcome === "success" ? 1 : 0), "only a successful read writes the chosen file");
    if (outcome === "success") assert(view.closed(), "the successful file write closes its stream");
    const status = view.root.querySelector("span").textContent;
    assert(status.includes(outcome === "success" ? "已导出" : outcome === "cancel" ? "已取消" : "导出失败"),
      `${outcome} is reported in the private-message status`);
    assert(
      /^微博私信_测试会话_\d{8}-\d{6}\.md$/.test(view.lastSuggestedName() || ""),
      `filename includes sanitized participant label: ${view.lastSuggestedName()}`
    );
    assert(!view.document.getElementById("wfr-toolkit-launcher"), "chat does not install the normal-page launcher");
  }
  const unsafeNameView = openPrivateMessagePage('a/b:c*?"<>|  d');
  await unsafeNameView.root.querySelector("button").click();
  assert(
    /^微博私信_a_b_c_ d_\d{8}-\d{6}\.md$/.test(unsafeNameView.lastSuggestedName() || ""),
    `unsafe characters in participant name are sanitized: ${unsafeNameView.lastSuggestedName()}`
  );
  await unsafeNameView.root.querySelector("button").click();
  const symbolsOnlyView = openPrivateMessagePage("///:::***");
  await symbolsOnlyView.root.querySelector("button").click();
  assert(
    /^微博私信_2001_\d{8}-\d{6}\.md$/.test(symbolsOnlyView.lastSuggestedName() || ""),
    `when participant name sanitizes to empty, filename falls back to UID: ${symbolsOnlyView.lastSuggestedName()}`
  );
  await symbolsOnlyView.root.querySelector("button").click();
  console.log("private message startup and export UI invariants passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
