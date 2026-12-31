// node checks/session.cjs。用同一文档里的两个视频检验快捷键与面板共用的命令路径。
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const tab = { id: 1, url: "https://player.test/" };
const other = { windowId: 21, tabId: 20, documentUrl: "extension://test/float.html?tab=2&doc=b&id=second" };
const events = {};
const document = {
  addEventListener(type, fn) { events[type] = fn; },
  querySelectorAll: () => videos,
  createTreeWalker: () => ({ nextNode: () => null }),
  documentElement: { append() {} },
  createElement: () => ({
    style: {}, remove() {}, setAttribute() {}, attachShadow: () => ({ append() {} }),
    addEventListener(type, fn) { events[type] = fn; },
  }),
};
class Element {}
class HTMLVideoElement extends Element {}
const videos = [0, 1].map(() => Object.assign(new HTMLVideoElement(), {
  ownerDocument: document, isConnected: true, readyState: 4,
  videoWidth: 640, videoHeight: 360, playbackRate: 1, currentTime: 10,
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
  getAttribute: () => null, checkVisibility: () => true,
  addEventListener(type, listener) {
    assert.equal(this[type], undefined);
    this[type] = listener;
  },
}));
let contexts = [other], focus = 0, reads = 0, serial = 0;
const event = { addListener() {} };
let receive, sibling, restoreRate, saved = { lastFloat: { id: "second" } };
const context = vm.createContext({
  self: new EventTarget(), importScripts() {}, window: new EventTarget(), document, NodeFilter: { SHOW_ELEMENT: 1 }, URL, performance,
  innerWidth: 640, innerHeight: 360, Element, HTMLVideoElement,
  clearTimeout, setTimeout: () => 1, getSettings: async () => ({}),
  shortcuts: async () => ({}), splitShortcut: () => [],
  fetch: async () => ({ ok: true, text: async () => "" }),
  createLevitateProjection: (video, _, hooks) => ({ id: String(++serial), video, close: hooks.closed, flash() {} }),
  createLevitatePlayer: (video, _, hooks) => ({
    video, win: {}, focused: true, focus: () => focus++, close: hooks.closed, flash() {},
    cancelTemporary() {
      if (restoreRate) video.playbackRate = restoreRate;
      restoreRate = null;
    },
  }),
  chrome: {
    runtime: {
      id: "test", onInstalled: event, onMessage: { addListener(fn) { receive = fn; } },
      sendMessage: async data => data.type === "can-retry"
        ? new Promise(resolve => assert(receive(data, { tab, documentId: "a" }, resolve))) : null,
      getURL: path => "extension://test/" + path,
      getContexts: async ({ incognito }) => incognito ? [] : contexts,
    },
    scripting: { async executeScript({ target, func, args }) {
      assert.equal(target.tabId, tab.id);
      if (target.allFrames) reads++;
      const rows = [{ documentId: "a", result: await func(...args) }];
      if (sibling && target.allFrames) rows.push({ documentId: "b", result: [sibling] });
      return rows;
    } },
    commands: { onCommand: event },
    storage: { session: { get: async () => saved }, sync: { onChanged: event } },
  },
});
for (const file of ["commands.js", "media.js", "background.js"]) {
  vm.runInContext(readFileSync(join(__dirname, "../src", file), "utf8"), context, { filename: file });
}

async function check() {
  const { listVideos, runCommand, findFloat } = context;
  videos[0].muted = videos[0].loop = videos[1].paused = true;
  const [b, a] = (await listVideos(tab)).videos;
  assert.equal(b.id, 2, "暂停的正片优先于无声循环背景");
  assert.equal(a.id, 1, "循环背景仍可手选");
  videos[0].muted = videos[0].loop = videos[1].paused = false;
  videos[0].checkVisibility = () => false;
  assert.equal((await listVideos(tab)).videos[0].id, b.id);
  videos[0].checkVisibility = () => true;
  // 面板列表返回后，另一个视频文档先打开了窗口。
  sibling = { id: 9, active: true, sessionId: "child" };
  assert.equal((await runCommand(tab, "speed-up", a)).error, "changed");
  assert.equal((await runCommand(tab, "toggle-pip", b)).error, "changed");
  assert.equal(videos[0].playbackRate, 1);
  sibling = null;
  assert((await runCommand(tab, "toggle-pip", b)).opened);
  assert.equal((await runCommand(tab, "speed-up", a)).error, "changed");
  assert.equal((await runCommand(tab, "toggle-pip", a)).error, "changed");
  assert.equal((await runCommand(tab, "toggle-pip", b)).error, "changed");
  assert.equal(videos[1].playbackRate, 1);
  const [opened] = (await listVideos(tab)).videos;
  assert((await runCommand(tab, "toggle-pip", opened)).closed);
  const reopened = (await listVideos(tab)).videos[1];
  assert((await runCommand(tab, "toggle-pip", reopened)).opened);
  assert.equal((await runCommand(tab, "toggle-pip", opened)).error, "changed");

  // 用户可在拦截提示上重试，此时普通浮窗可能已经关闭。
  const create = context.createLevitatePlayer;
  async function blockAndClose() {
    context.createLevitatePlayer = () => ({ error: "blocked" });
    assert.equal((await runCommand(tab, "compatibility")).error, "blocked");
    assert((await runCommand(tab, "toggle-pip")).closed);
    context.createLevitatePlayer = create;
  }
  await blockAndClose();
  sibling = { id: 9, active: true, sessionId: "child" };
  await events.click({ isTrusted: true, stopPropagation() {} });
  assert.equal((await context.inspectTab(tab.id, "owner")).length, 1, "不可用旧提示打开第二个浮窗");
  sibling = null;
  assert((await runCommand(tab, "toggle-pip", (await listVideos(tab)).videos[1])).opened);
  await blockAndClose();
  await events.click({ isTrusted: true, stopPropagation() {} });
  const before = reads;
  const lookup = listVideos(tab);
  const local = await findFloat(tab, { lookup });
  assert.equal(reads, before + 1);
  assert(local.focused && local.active && local.tabId === tab.id);
  assert((await runCommand(tab, "focus-float")).focused);
  contexts = [];
  assert((await runCommand(tab, "focus-float")).focused);
  assert.equal(focus, 2);
  saved = { lastFloat: { id: "closed" }, owner: { tabId: tab.id, documentId: "a" } };
  const unrelated = { id: 42, url: "https://other.test/" };
  const empty = { lookup: Promise.resolve({ error: "missing" }) };
  assert.equal((await findFloat(unrelated, empty)).tabId, tab.id);
  saved.owner.documentId = "gone";
  assert.equal(await findFloat(unrelated, empty), undefined);
  const queue = { documentId: "gone" };
  assert.equal((await runCommand(tab, "speed-up", undefined, queue)).error, "changed");
  assert.equal(videos[1].playbackRate, 1);
  for (const rate of [1.1, 1.2, 1.3]) assert.equal((await runCommand(tab, "speed-up", local)).rate, rate);
  // 回听时按钮显示 1×，取消回听已恢复 1.3×，再点击才应切回 1×。
  restoreRate = videos[1].playbackRate;
  videos[1].playbackRate = 1;
  for (const rate of [1.3, 1, 1.3]) assert.equal((await runCommand(tab, "speed-toggle", local)).rate, rate);
  videos[1].loadstart({ isTrusted: true, target: videos[1] });
  assert.equal((await runCommand(tab, "speed-up", local)).error, "changed");
  assert((await runCommand(tab, "toggle-pip")).closed);
  contexts = [other];
  assert.equal((await findFloat(tab)).windowId, other.windowId);
  assert.equal(await findFloat({ ...tab, incognito: true }), undefined);
  // 普通 DOM 中另有视频在播，用户刚点击的组件内视频仍应参与首次快捷键选择。
  document.querySelectorAll = () => [videos[0]];
  const host = Object.assign(new Element(), { shadowRoot: {} });
  events.pointerdown({ target: host, isTrusted: true, composedPath: () => [videos[1], host] });
  for (const mode of ["window", "speed"]) {
    assert.equal((await listVideos(tab, mode)).videos[0].rate, 1.3);
  }
  console.log("PASS 视频选择、过期操作、连续调速、兼容窗重试与找回、隐身隔离");
}
check().catch(error => { console.error(error); process.exitCode = 1; });
