// node checks/preferences.cjs。用受控的存储和时钟验证后台写入及窗口恢复。
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const data = { speeds: { "speed:a.test": { rate: 1.5, t: 1 } } };
let message, timer, failures = 0, writes = 0;
const local = {
  async get(keys) {
    return structuredClone(typeof keys === "string" ? { [keys]: data[keys] } : { ...keys, ...data });
  },
  async set(values) {
    writes++;
    if (failures) {
      failures--;
      throw new Error("模拟存储写入失败");
    }
    Object.assign(data, structuredClone(values));
  },
};
const event = { addListener() {} };
const chrome = {
  runtime: { id: "test", onInstalled: event, onMessage: { addListener(fn) { message = fn; } } },
  commands: { onCommand: event },
  storage: { local, sync: { onChanged: event, get: async defaults => defaults } },
};
const context = vm.createContext({
  chrome, URL, importScripts() {}, self: new EventTarget(),
  setTimeout(fn, delay) { assert(!timer); return timer = { fn, delay }; },
  clearTimeout(handle) { if (handle === timer) timer = null; },
});
for (const file of ["common.js", "window-layout.js", "background.js"]) {
  vm.runInContext(readFileSync(join(__dirname, "../src", file), "utf8"), context, { filename: file });
}
function send(type, rate, url = "https://a.test/watch", incognito = false) {
  return new Promise(resolve => assert(message({ type, rate }, { tab: { url, incognito } }, resolve)));
}
async function tick() {
  const { fn } = timer;
  timer = null;
  fn();
  await vm.runInContext("storageQueue", context);
}

async function checkSpeeds() {
  data.recentRates = [1.3333];
  assert(!context.validPresetRate(1.3333) && context.validPresetRate(1.81));
  failures = 1;
  for (const rate of [1.6, 1.7, 1.8]) await send("save-speed", rate);
  assert.equal(timer.delay, 300);
  await tick();
  assert.equal(await send("read-speed"), 1.8);
  assert.equal(data.speeds["speed:a.test"].rate, 1.5);
  await tick();
  assert.equal(data.speeds["speed:a.test"].rate, 1.8);
  assert.equal(writes, 2);
  assert(!timer);

  failures = 1;
  await send("save-speed", 2);
  await tick();
  const newest = send("save-speed", 2.5);
  await tick(); // 重试计时器到期时，队列中已有更新的命令
  await newest;
  assert.equal(timer?.delay, 300);
  await tick();
  assert.equal(data.speeds["speed:a.test"].rate, 2.5);
  assert.deepEqual(data.recentRates, [2.5, 1.8]);
  assert(!timer);

  failures = 1;
  await send("save-speed", 3);
  await tick();
  assert(await send("forget-speed"));
  assert.equal(await send("read-speed"), null);
  assert(!timer);
  assert.equal(await send("save-speed", 1.9, "https://a.test/", true), null);
  assert.equal(await send("save-speed", 1.9, "file:///clip.webm"), null);
  assert(!timer);

  failures = 2;
  await send("save-speed", 1.25);
  await tick();
  await tick();
  assert(!timer); // 永久故障不会让后台持续重试
  assert.equal(await send("read-speed"), 1.25);
  for (let i = 0; i < 205; i++) await send("save-speed", 1.1 + (i % 8) / 10, "https://s" + i + ".test");
  await tick();
  assert.equal(Object.keys(data.speeds).length, 200);
  assert.equal(data.recentRates.length, 5);
}

async function checkLayout() {
  const { restore, watch } = context.levitateLayout;
  const settings = { width: 960, rememberWindow: true, lockRatio: true, snapEdges: true };
  const dock = data.floatBounds = {
    width: 968, height: 576, left: -968, top: 464, right: true, bottom: true,
    ratio: 16 / 9, frameW: 8, frameH: 36, lockRatio: true, defaultWidth: 960,
  };
  const portrait = await restore(523, 930, settings, false);
  assert.deepEqual({ ...portrait }, { left: -531, top: 74, width: 531, height: 966 });
  data.compatBounds = { ...dock, width: 600, height: 480 };
  const manual = await restore(960, 540, settings, false, "compatBounds");
  assert.deepEqual([manual.width, manual.height], [600, 480]);
  assert.equal(await restore(960, 540, settings, true), null);
  assert.equal(await restore(960, 540, { ...settings, rememberWindow: false }, false), null);

  // 实际所在屏幕更矮，保持右下锚点和内容区比例。
  const screen = Object.assign(new EventTarget(), { availLeft: -1280, availTop: 0, availWidth: 1280, availHeight: 720 });
  const win = { screen, document: {}, outerWidth: 531, outerHeight: 966, innerWidth: 523, innerHeight: 930 };
  const controller = new AbortController();
  let box;
  chrome.windows = {
    getCurrent: async () => ({ ...portrait, top: 720 - portrait.height, id: 1 }),
    onBoundsChanged: { ...event, removeListener() {} },
    async update(id, bounds) { box = bounds; },
  };
  await watch(win, 523, 930, settings, controller.signal);
  controller.abort();
  assert.deepEqual({ ...box }, { left: -393, top: 0, width: 393, height: 720 });
  assert(data.floatBounds.right && data.floatBounds.bottom && !timer);

  // 旧兼容窗宽高都超出新工作区时仍需校正，不能误判成最大化。
  data.compatBounds = { ...dock, top: -76 };
  Object.assign(screen, { availLeft: -800, availWidth: 800, availHeight: 500 });
  win.requestAnimationFrame = fn => fn();
  win.resizeTo = (w, h) => Object.assign(win, {
    outerWidth: w, outerHeight: h, innerWidth: w - 8, innerHeight: h - 36,
  });
  win.moveTo = (screenX, screenY) => Object.assign(win, { screenX, screenY });
  const legacy = new AbortController();
  await watch(win, 640, 360, settings, legacy.signal, true);
  legacy.abort();
  assert.deepEqual([win.screenX, win.screenY, win.outerWidth, win.outerHeight], [-800, 18, 800, 482]);
  assert(!timer);
}
checkSpeeds().then(checkLayout).then(() => {
  console.log("PASS 倍速写入、有限重试、清除、隐身、记录上限及窗口恢复");
}).catch(error => { console.error(error); process.exitCode = 1; });
