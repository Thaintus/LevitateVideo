// 在仓库根目录运行 node checks/playback.cjs，无需安装依赖。
const assert = require("node:assert/strict");
require("../src/video-utils.js");
require("../src/playback.js");

const abort = new AbortController();
let secondStart = 20, latest = 90;
const video = Object.assign(new EventTarget(), {
  isConnected: true, readyState: 4, duration: 90, currentTime: 8, playbackRate: 1.8,
  volume: 1, muted: true, paused: true,
  seekable: { length: 2, start: i => i ? secondStart : 0, end: i => i ? latest : 10 },
  async play() { this.paused = false; },
  pause() { this.paused = true; },
});
let notice;
const { command, cancelTemporary } = createLevitatePlayback(video, {
  setSpeed(video, value) {
    video.playbackRate = value;
    return { rate: value };
  },
}, text => { notice = text; }, abort.signal);
const { seekBounds, pastLiveEdge } = levitateVideoTools;
assert.deepEqual(seekBounds(video), { start: 0, end: 90 });
command("seek", 13);
assert.equal(video.currentTime, 10);
video.seeking = true;
command("skip", 10);
video.currentTime = 10; // 播放器仍返回上一次的时间
command("skip", 10);
assert.equal(video.currentTime, 30);
video.seeking = false;
video.dispatchEvent(new Event("seeked"));
command("replay");
video.dispatchEvent(new Event("pause")); // 上次暂停的事件晚于本次回听到达
assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [22, 1, false]);
video.currentTime = 30;
video.dispatchEvent(new Event("seeked"));
assert.deepEqual([video.playbackRate, video.paused], [1.8, true]);
command("replay");
video.dispatchEvent(new Event("seeked"));
command("replay"); // 再按 R，提前结束也应恢复回听前的暂停状态
assert.deepEqual([video.playbackRate, video.paused], [1.8, true]);

// 原站打断回听时，保留网页新选的速度或进度，并恢复用户原有的暂停状态。
command("replay");
video.dispatchEvent(new Event("seeked"));
video.playbackRate = 1.5;
video.dispatchEvent(new Event("ratechange"));
assert.deepEqual([video.playbackRate, video.paused], [1.5, true]);
video.currentTime = 30;
video.playbackRate = 1.8;
command("replay");
video.dispatchEvent(new Event("seeked"));
video.currentTime = 28;
video.dispatchEvent(new Event("seeking"));
assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [28, 1.8, true]);

// 相对跳转沿按键方向跨过不可用区间，绝对跳转仍选择最近端点。
secondStart = 50;
command("seek", 20);
assert.equal(video.currentTime, 10);
command("skip", 10);
assert.equal(video.currentTime, 50);
command("skip", -10);
assert.equal(video.currentTime, 10);
command("go-live");
assert.equal(video.currentTime, 10); // 点播不能跳往直播边缘

// 回听不跨过 seekable 或 buffered 的空洞，显式跳转仍可请求未缓存的位置。
video.currentTime = 52;
command("replay");
assert.equal(video.currentTime, 50);
cancelTemporary();
video.currentSrc = "blob:example";
video.buffered = { length: 2, start: i => i ? 64 : 0, end: i => i ? 80 : 61 };
video.currentTime = 68;
command("replay");
assert.equal(video.currentTime, 64);
assert.match(notice, /回听 4 秒/);
cancelTemporary();
command("seek", 63);
assert.equal(video.currentTime, 63);
command("replay");
assert.equal(video.currentTime, 63);
assert.match(notice, /没有可回听/);
video.currentSrc = "https://player.test/file";
video.currentTime = 68;
command("replay");
assert.equal(video.currentTime, 60);
cancelTemporary();
delete video.buffered;

// 暂停回听时跳转、调速或切换画质，不能让视频意外继续播放。
video.currentTime = 70;
command("replay");
command("skip", 10);
assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [72, 1.8, true]);
command("replay");
command("seek", 80);
assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [80, 1.8, true]);
command("replay");
cancelTemporary();
assert.deepEqual([video.playbackRate, video.paused], [1.8, true]);
command("replay");
command("speed", 1.6);
assert.deepEqual([video.playbackRate, video.paused], [1.6, true]);
video.currentTime = 8;
command("replay");
command("skip", -10); // 已到可跳转范围的起点
assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [0, 1.6, true]);
for (const rate of [1.8, 4]) {
  video.currentTime = 80;
  video.playbackRate = rate;
  command("replay");
  command("hold", true);
  command("hold", false);
  assert.deepEqual([video.playbackRate, video.paused], [rate, true]);
}
video.playbackRate = 1.8;

command("volume-step", 5);
assert.deepEqual([video.volume, video.muted], [.05, false]);
video.duration = Infinity;
video.currentTime = 8; // 正在播放的内容已离开最新的回看窗口
command("skip", -10);
assert.equal(video.currentTime, 8);
assert.doesNotMatch(notice, /快退/);
command("go-live");
assert.deepEqual([video.currentTime, video.paused], [89.75, true]);
command("seek", 90);
assert.equal(video.currentTime, 89.75);
command("skip", 10);
assert.equal(video.currentTime, 89.75);
video.play();
latest = 95;
command("go-live");
assert.deepEqual([video.currentTime, video.paused], [94.75, false]);
video.currentTime = 94.93;
command("go-live");
assert.equal(video.currentTime, 94.93);
// 后台断流时浏览器时钟可能超出直播范围，不能继续把最后一帧当作实时画面。
video.currentTime = 95.4;
assert.equal(pastLiveEdge(video), false);
video.currentTime = 99;
assert.equal(pastLiveEdge(video), true);
assert.equal(pastLiveEdge({ currentTime: 99, duration: Infinity }, { start: 10, end: 95 }), true);
assert.equal(pastLiveEdge({ currentTime: 99, duration: Infinity }, null), false);
assert.equal(pastLiveEdge({ currentTime: 99, duration: 100 }), false);
command("go-live");
assert.deepEqual([video.currentTime, video.paused, pastLiveEdge(video)], [94.75, false, false]);
latest = secondStart + .1;
command("go-live");
assert.ok(video.currentTime >= secondStart && video.currentTime < latest);
video.pause();
latest = 90;
secondStart = 20;
assert.deepEqual(seekBounds(video), { start: 20, end: 90 });
command("seek", 0);
assert.equal(video.currentTime, 20);
video.seekable.length = 0;
assert.equal(seekBounds(video), null);
command("go-live");
assert.match(notice, /直播/);
assert.equal(video.currentTime, 20);
command("skip", 10);
assert.equal(video.currentTime, 20);

video.play();
command("hold", true);
assert.equal(video.playbackRate, 2.7);
video.playbackRate = 1.3;
command("hold", false);
assert.equal(video.playbackRate, 1.3);
command("hold", true);
abort.abort();
assert.equal(video.playbackRate, 1.3);
command("volume-step", 5);
assert.equal(video.volume, .05);

const interrupted = new AbortController();
video.duration = 90;
video.currentTime = 45;
video.seekable.length = 2;
video.pause();
createLevitatePlayback(video, {}, () => {}, interrupted.signal).command("replay");
assert.equal(video.paused, false);
interrupted.abort();
assert.deepEqual([video.paused, video.playbackRate], [true, 1.3]);

async function rejectedReplay() {
  const controller = new AbortController();
  const { command } = createLevitatePlayback(video, {}, () => {}, controller.signal);
  video.currentTime = 45;
  video.play = async () => { throw new Error("play denied"); };
  command("replay");
  await Promise.resolve();
  assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [45, 1.3, true]);
  command("replay");
  command("seek", 75); // 迟到的拒绝不能覆盖后续用户操作
  await Promise.resolve();
  assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [75, 1.3, true]);
  controller.abort();
}
rejectedReplay().then(() => console.log("播放检查通过"), error => {
  console.error(error);
  process.exitCode = 1;
});
