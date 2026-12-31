// node checks/frames.cjs。模拟视频回调和时钟，不依赖浏览器或第三方包。
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const document = new EventTarget();
let now = 0, count = 0, frame, timer, size, closed = 0;
const sent = [];
const video = Object.assign(new EventTarget(), {
  isConnected: true, videoWidth: 1920, videoHeight: 1080, readyState: 4,
  getVideoPlaybackQuality: () => ({ totalVideoFrames: count }),
  requestVideoFrameCallback(fn) { assert(!frame); frame = fn; return 1; },
  cancelVideoFrameCallback() { frame = null; },
});
const context = vm.createContext({
  document, performance: { now: () => now },
  setTimeout(fn) { assert(!timer); timer = fn; return 1; },
  clearTimeout() { timer = null; },
  createImageBitmap(source, options) {
    assert.equal(source, video);
    size = [options.resizeWidth, options.resizeHeight];
    return Promise.resolve({ close() { closed++; } });
  },
});
for (const name of ["video-utils.js", "frames.js"]) {
  vm.runInContext(readFileSync(join(__dirname, "../src", name), "utf8"), context, { filename: name });
}

async function check() {
  const measure = context.levitateVideoTools.frameInterval(video);
  measure(0);
  count = 30;
  assert.equal(measure(1000), 1000 / 30);
  count += 15;
  assert.equal(measure(2000), 1000 / 15);
  document.hidden = true;
  assert.equal(measure(2700), 1000 / 15); // 后台计数没有变化时沿用估值
  document.hidden = false;
  assert.equal(measure(2850, true), 200); // 超时且没有新帧
  count += 2;
  assert.equal(measure(4250), 200); // 两帧跨越 1.4 秒，不能误判为暂停
  assert.equal(measure(6600), 15); // 长时间停顿后恢复

  const controller = new AbortController();
  const draw = context.createLevitateFrames(video, type => sent.push(type), controller.signal);
  const pipe = { postMessage: m => sent.push(m) };
  const request = (seq, force = false) => draw({ seq, force, width: 480, height: 300 }, pipe);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const tick = () => {
    const callback = frame;
    frame = null;
    callback(now);
    return settle();
  };

  request(1, true);
  await settle();
  assert.deepEqual(size, [480, 270]);
  assert.equal(sent[0].interval, 0);
  request(2);
  assert.equal(sent.length, 1); // 等待新帧，不重复取当前帧
  now = 33;
  await tick();
  assert.equal(sent[1].seq, 2);
  request(3);
  document.hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await settle();
  assert(!frame && sent[2].interval > 0);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));

  request(4);
  now += 500;
  count += 15;
  const timeout = timer;
  timer = null;
  timeout();
  await settle();
  assert(!frame && sent[3].interval > 0); // 未收到合成帧，退回定时请求
  video.readyState = 2; // 缓冲耗尽，只允许显式刷新当前画面
  request(5);
  await settle();
  assert.equal(sent[4].type, "empty");
  assert(sent[4].interval > 0);
  request(5, true);
  await settle();
  assert.equal(sent.pop().type, "bitmap");
  // 跨窗暂停截图必须独立于解码器，尺寸仍按实际可见范围限制。
  let copied;
  const still = {};
  context.OffscreenCanvas = class {
    constructor(w, h) { assert.deepEqual([w, h], [480, 270]); }
    getContext(type, options) {
      assert.equal(type, "2d");
      assert.equal(options.willReadFrequently, true);
      return { drawImage(source, ...rect) { copied = [source === video, ...rect]; } };
    }
    transferToImageBitmap() { return still; }
  };
  document.hidden = video.paused = true;
  await request(5, true);
  assert.deepEqual(copied, [true, 0, 0, 480, 270]);
  assert.equal(sent.pop().bitmap, still);
  document.hidden = video.paused = false;
  video.readyState = 4;
  video.mediaKeys = {};
  request(6, true);
  assert.equal(sent[5], "protected");
  video.mediaKeys = null;
  pipe.postMessage = () => { throw new Error("transfer failed"); };
  request(7, true);
  await settle();
  assert.equal(sent[6], "use-images");
  assert.equal(closed, 1);

  now += 3500;
  request(8);
  assert(frame && timer);
  request(9, true);
  controller.abort();
  await settle();
  assert(!frame && !timer);
  assert.equal(closed, 2);
  assert.equal(sent.length, 7); // 换集后异步生成的旧图必须释放
  // JPEG 在浏览器不提供位图上下文时只尝试一次，然后复用 2D 画布。
  const contexts = [], images = [];
  let canvas;
  document.createElement = () => (canvas = {
    getContext(type) {
      contexts.push(type);
      return type === "2d" ? { drawImage() {} } : null;
    },
    toBlob(done) { done({}); },
    toDataURL() { return "data:image/jpeg;base64,AA=="; },
  });
  const fallback = new AbortController();
  const jpeg = context.createLevitateFrames(video, type => images.push(type), fallback.signal);
  for (const seq of [1, 2]) {
    await jpeg({ seq, force: true, binary: true, width: 1920, height: 1080 }, null);
  }
  assert.deepEqual(images, ["image", "image"]);
  assert.deepEqual(contexts, ["bitmaprenderer", "2d"]);
  assert.equal(closed, 3);
  assert.equal(canvas.width, 1280);
  // 中继慢于首帧时，迟到的位图通道应接手并立即释放备用画布。
  await jpeg({ seq: 3, force: true, width: 640, height: 360 }, { postMessage: m => images.push(m.type) });
  assert.equal(images.at(-1), "bitmap");
  assert.equal(canvas.width, 0);
  document.hidden = video.paused = true;
  const stillJpeg = context.createLevitateFrames(video, (type, data) => images.push(data?.data), fallback.signal);
  const hidden = { seq: 3, force: true, binary: true, width: 640, height: 360 };
  context.Uint8Array = {};
  await stillJpeg(hidden, null);
  assert.equal(images.at(-1), "data:image/jpeg;base64,AA==");
  context.Blob = Blob;
  context.Uint8Array.fromBase64 = data => Buffer.from(data, "base64");
  await stillJpeg({ ...hidden, seq: 4 }, null);
  assert.equal(images.at(-1).type, "image/jpeg");
  assert.deepEqual([...new Uint8Array(await images.at(-1).arrayBuffer())], [0]);
  await stillJpeg({ ...hidden, seq: 5, binary: false }, null);
  assert.equal(images.at(-1), "data:image/jpeg;base64,AA==");
  document.hidden = video.paused = false;
  fallback.abort();
  assert.equal(canvas.width, 0);

  // JPEG 回调晚于位图通道交接，或旧请求比新请求晚到，都不应误报受限。
  const delayed = new AbortController();
  let deliver;
  const relay = context.createLevitateFrames(video, (type, data) => images.push([type, data.seq]), delayed.signal);
  const packet = { seq: 1, force: true, binary: true, width: 640, height: 360 };
  images.length = 0;
  await relay(packet, null);
  canvas.toBlob = done => { deliver = done; };
  await relay({ ...packet, seq: 2 }, null);
  deliver(null);
  assert.deepEqual(images.at(-1), ["image-error", 2]);
  await relay({ ...packet, seq: 3 }, null);
  await relay({ ...packet, seq: 4 }, { postMessage: m => images.push([m.type, m.seq]) });
  deliver(null);
  await relay(packet, null);
  assert.deepEqual(images, [["image", 1], ["image-error", 2], ["bitmap", 4]]);
  assert.equal(canvas.width, 0);
  delayed.abort();

  // 位图创建失败后，同一视频复用 2D 通道。关窗后晚到的 JPEG 不能再发出去。
  const failed = new AbortController();
  let attempts = 0, finish;
  context.createImageBitmap = async () => { attempts++; throw new Error("bitmap failed"); };
  contexts.length = images.length = 0;
  const retry = context.createLevitateFrames(video, type => images.push(type), failed.signal);
  const paused = { seq: 1, force: true, binary: true, width: 640, height: 360 };
  await retry(paused, pipe);
  await retry({ ...paused, seq: 2 }, null);
  canvas.toBlob = done => { finish = done; };
  await retry({ ...paused, seq: 3 }, null);
  failed.abort();
  finish({});
  assert.deepEqual(images, ["use-images", "image"]);
  assert.deepEqual(contexts, ["2d"]);
  assert.equal(attempts, 1);
  assert.equal(canvas.width, 0);
  // 先走 2D 备用画面再收到中继时，位图仍不可用也要能退回原通道。
  const late = new AbortController();
  images.length = 0;
  const slow = context.createLevitateFrames(video, type => images.push(type), late.signal);
  await slow(paused, null);
  await slow({ ...paused, seq: 2 }, pipe);
  await slow({ ...paused, seq: 3 }, null);
  late.abort();
  assert.deepEqual(images, ["image", "use-images", "image"]);
  console.log("PASS 取帧节奏、后台切换、超时恢复、受限视频、JPEG 降级及换集回收");
}
check().catch(error => { console.error(error); process.exitCode = 1; });
