// node checks/source.cjs。用可控时钟重放换集期间的巡检和用户命令。
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const document = { hidden: true };
let now;
class Observer { disconnect() {} }
const context = vm.createContext({
  document, location: { href: "https://player.test/watch" }, performance: { now: () => now },
  HTMLElement: class {}, AbortController, ResizeObserver: Observer, MutationObserver: Observer,
  cancelAnimationFrame() {},
  createLevitateSiteControls(video, session, display, flash, prepareQuality) {
    return {
      activate(action) { if (action === "quality") prepareQuality(); },
      stop() {}, poll() {},
    };
  },
});
for (const name of ["video-utils.js", "playback.js", "source.js"]) {
  vm.runInContext(readFileSync(join(__dirname, "../src", name), "utf8"), context, { filename: name });
}

function replace({ hidden = true, followNext = true, quality = false, changes = {}, extra, late, burst = false } = {}) {
  now = 0;
  document.hidden = hidden;
  const parent = { isConnected: true, ownerDocument: document, querySelectorAll: () => videos };
  function makeVideo(props) {
    return {
      parentNode: parent, ownerDocument: document, isConnected: true, id: "lesson",
      paused: true, autoplay: true, muted: true, volume: 1, playbackRate: 1, currentTime: 0, duration: 160,
      readyState: 4, videoWidth: 1280, videoHeight: 720, clientWidth: 640, clientHeight: 360,
      checkVisibility: () => true, closest: () => null, addEventListener() {},
      textTracks: Object.assign([], { addEventListener() {} }),
      play() { assert.fail("不能自动播放暂停的视频"); },
      ...props,
    };
  }
  const old = makeVideo({ currentTime: 37, playbackRate: 1.8, volume: .66 });
  const next = makeVideo({ currentTime: quality ? 37 : 0, ...changes });
  let videos = [old], active, reason;
  const stop = new AbortController();
  const source = context.createLevitateSource(old, { followNext }, { recall() {}, carrySpeed() {} }, {
    bind(video) { active = video; }, fail(error) { reason = error; },
    state() {}, site() {}, flash() {}, caption() {},
  }, stop.signal);
  if (quality) {
    source.command("site", "open");
    source.command("site", "quality");
  }
  old.isConnected = false;
  videos = extra ? [next, makeVideo({ loop: true })] : [next];
  if (late) source.command(...late);
  if (burst) {
    // 原页暂时忙碌。连续送达的旧消息既不能判定换集超时，也不能接管只出现一瞬的节点。
    for (const list of [[], [makeVideo({ paused: false })]]) {
      videos = list;
      for (let i = 0; i < 8; i++) source.poll();
      assert.equal(active, old);
      assert.equal(reason, undefined);
      now += 1000;
    }
    videos = [next];
  }
  source.poll();
  assert.equal(active, old);
  for (let i = 0; i < 7; i++) {
    now += 1000;
    source.poll();
  }
  stop.abort();
  if (active === old) assert.equal(reason, "detached");
  else assert.equal(reason, undefined);
  return active === next ? next : null;
}

assert.equal(replace({ burst: true }).paused, true);
assert.equal(replace({ hidden: false, changes: { paused: false } }).paused, false);
for (const options of [
  { hidden: false }, { followNext: false }, { extra: true },
  ...[{ id: "preview" }, { duration: 30 }, { loop: true }, { autoplay: false },
    { currentTime: 12 }, { closest: () => ({}) }, { mediaKeys: {} }].map(changes => ({ changes })),
]) assert.equal(replace(options), null);

for (const late of [["mute"], ["speed", "speed-up"], ["site", "another"]]) {
  const v = replace({ quality: true, followNext: false, late });
  assert.deepEqual([v.paused, v.currentTime, v.playbackRate, v.volume, v.muted], [true, 37, 1.8, .66, true]);
}
console.log("PASS 换集稳定性、积压巡检、暂停接续、排除无关视频与换画质时的过期命令");
