// 在仓库根目录运行 node checks/playback.cjs，无需安装依赖。
const assert = require("node:assert/strict");
require("../src/video-utils.js");
require("../src/playback.js");

const abort = new AbortController();
const video = Object.assign(new EventTarget(), {
  isConnected: true, readyState: 4, duration: 90, currentTime: 8, playbackRate: 1.8,
  volume: 1, muted: true, paused: true,
  seekable: { length: 2, start: i => [0, 20][i], end: i => [10, 90][i] },
  async play() { this.paused = false; },
  pause() { this.paused = true; },
});
const { command } = createLevitatePlayback(video, {}, () => {}, abort.signal);
const { seekBounds } = levitateVideoTools;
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
assert.deepEqual([video.currentTime, video.playbackRate, video.paused], [22, 1, false]);
video.currentTime = 30;
video.dispatchEvent(new Event("seeked"));
assert.deepEqual([video.playbackRate, video.paused], [1.8, true]);
command("replay");
video.dispatchEvent(new Event("seeked"));
command("replay"); // 再按 R，提前结束也应恢复回听前的暂停状态
assert.deepEqual([video.playbackRate, video.paused], [1.8, true]);

command("volume-step", 5);
assert.deepEqual([video.volume, video.muted], [.05, false]);
video.duration = Infinity;
assert.deepEqual(seekBounds(video), { start: 20, end: 90 });
command("seek", 0);
assert.equal(video.currentTime, 20);
video.seekable.length = 0;
assert.equal(seekBounds(video), null);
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
console.log("播放检查通过");
