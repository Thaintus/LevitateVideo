// 这个页面由 chrome.windows.create 打开，浏览器管理普通窗口的层级和系统标题栏。
(() => {
  const params = new URLSearchParams(location.search);
  const id = params.get("id"), tabId = Number(params.get("tab")), documentId = params.get("doc");
  const panel = document.getElementById("problem");
  const reason = document.getElementById("reason");
  const compat = document.getElementById("compat");
  const exit = document.getElementById("exit");
  const controller = new AbortController();
  const { signal } = controller;
  const { MAX_FRAME_INTERVAL, pastLiveEdge } = globalThis.levitateVideoTools;
  let link, frames, view, ctx, pending = null, images = false, binary = false;
  let checking = false, force = true, lastRequest = -Infinity, timeout, alarm, firstFrame = false;
  let revision = 0, seq = 0, interval = 15;
  let watchdog, deadline;
  const request = { type: "frame", force: true, seq: 0, width: 0, height: 0 };
  let surface = window, closing = false;
  const video = {};
  const lastKey = chrome.extension.inIncognitoContext ? "privateFloat" : "lastFloat";

  function rememberFocus() {
    chrome.storage.session.set({ [lastKey]: { id } }).catch(() => {});
  }

  function close() {
    if (closing) return;
    closing = true;
    controller.abort();
    try { link?.disconnect(); } catch { /* 原网页已关闭 */ }
    window.close();
  }
  function problem(text, canSwitch = false) {
    if (closing) return;
    try { link?.postMessage({ type: "stop-stream" }); } catch { /* 连接已经断开 */ }
    if (surface !== window) park(false).catch(() => {});
    controller.abort();
    panel.hidden = false;
    reason.textContent = text;
    exit.hidden = false;
    compat.hidden = !canSwitch;
    document.body.classList.remove("quiet");
  }
  function send(type, value) {
    if (signal.aborted) return;
    try { link.postMessage({ type, value, revision }); } catch { close(); }
  }

  async function wake() {
    // 休眠的文档无法处理命令。仅在用户点击时激活本次连接对应的标签。
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    return true;
  }
  exit.addEventListener("click", close);
  compat.addEventListener("click", async () => {
    compat.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ type: "compatibility" });
      if (result.opened) close();
      else reason.textContent = result.error;
    } catch {
      reason.textContent = "未能打开兼容窗口，请刷新原网页后重试。";
    } finally { compat.disabled = false; }
  });
  window.addEventListener("keydown", e => {
    if (!panel.hidden && e.code === "Escape") close();
  });
  window.addEventListener("pagehide", () => {
    controller.abort();
    if (!closing) link?.disconnect();
  }, { once: true });
  signal.addEventListener("abort", () => {
    clearTimeout(timeout);
    clearTimeout(watchdog);
    surface.clearTimeout(alarm);
    frames?.close();
    frames = view = ctx = pending = null;
    surface = window;
  }, { once: true });

  // chrome.windows 使用外框尺寸，按实际边框差值补偿视频可用区域。
  async function resize(width, height) {
    const current = await chrome.windows.getCurrent();
    if (signal.aborted || current.state !== "normal") return;
    await chrome.windows.update(current.id, levitateLayout.resizeBounds(window, width, height));
  }

  async function park(minimized) {
    const { id, state } = await chrome.windows.getCurrent();
    if (closing || (minimized && (signal.aborted || view.win === window))) return;
    if (minimized) await chrome.windows.update(id, { state: "minimized" });
    else await chrome.windows.update(id, { ...(state === "minimized" && { state: "normal" }), focused: true });
  }

  function sync(state) {
    const rateChanged = video.playbackRate !== state.playbackRate;
    Object.assign(video, state);
    if (state.live) video.duration = Infinity;
    view?.ui.update(rateChanged);
  }

  // 由可见的小窗发起下一帧请求。等待上一帧消费完成后再发，避免生产快于显示。
  function viewport() {
    request.width = Math.ceil(surface.innerWidth * surface.devicePixelRatio);
    request.height = Math.ceil(surface.innerHeight * surface.devicePixelRatio);
    schedule(true);
  }
  // 连续播放时只移动传输截止时间，复用同一个超时计时器。
  function expectFrame() {
    deadline = performance.now() + 3500;
    if (watchdog == null) watchdog = setTimeout(checkFrame, 3500);
  }
  function checkFrame() {
    watchdog = null;
    if (!pending || surface.document.hidden || signal.aborted) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) watchdog = setTimeout(checkFrame, Math.ceil(remaining));
    else if (pending === "bitmap") useImages();
    else problem("没有收到视频画面，请检查原网页是否还在播放。", true);
  }
  function canDraw() {
    if (signal.aborted || surface.document.hidden || pending || view?.sleeping || view?.ui.failed) return false;
    // HAVE_CURRENT_DATA 只能显示当前帧。缓冲期间等 canplay / playing 唤醒，暂停跳转仍可刷新一次。
    return force ? video.readyState >= 2 :
      video.readyState >= 3 && !video.paused && !video.ended && !pastLiveEdge(video, video.range);
  }
  function schedule(redraw = false) {
    if (redraw) {
      force = true;
      surface.clearTimeout(alarm);
      alarm = null;
    }
    if (!view || checking || alarm != null || (!frames && !images) || !canDraw()) return;
    // 暂停跳转时 seeked、canplay 会接连到达。等一帧再取一次，避免读到尚未提交的黑帧。
    if (force && (video.paused || video.ended)) {
      alarm = surface.setTimeout(requestFrame, 16);
      return;
    }
    // 可见视频由源端等新帧。后台和 JPEG 只等剩余的帧间隔，避免依赖可能暂停的窗口动画。
    const delay = lastRequest + interval - performance.now();
    if (force || delay <= 0) return requestFrame();
    alarm = surface.setTimeout(requestFrame, Math.ceil(delay));
  }
  function requestFrame() {
    alarm = null;
    if (!canDraw()) return;
    const now = performance.now();
    // 部分桌面最小化后仍报告 visible。时钟明显变慢时再核对，不给静止视频定时取帧。
    if (surface === window && !force && now - lastRequest > 500) {
      const binding = view.signal;
      checking = true;
      chrome.windows.getCurrent().then(win => {
        if (binding.aborted) return;
        checking = false;
        if (win.state === "minimized") {
          if (canDraw()) alarm = surface.setTimeout(requestFrame, 750);
          return;
        }
        // 慢帧视频也可能间隔很长，不强制重复当前画面。
        lastRequest = performance.now();
        schedule();
      }, close);
      return;
    }
    request.force = force;
    request.seq = ++seq;
    // 补偿定时器的取整偏差，不追赶长时间停顿期间欠下的帧。
    lastRequest = force || images || !interval ? now : Math.max(lastRequest + interval, now - interval * .5);
    force = false;
    pending = images ? "image" : "bitmap";
    expectFrame();
    try {
      if (images) link.postMessage({ ...request, binary });
      else frames.postMessage(request);
    } catch {
      if (images) problem("原播放器连接已断开。");
      else useImages();
    }
  }
  function useImages() {
    if (signal.aborted || images) return;
    frames?.close();
    frames = null;
    images = true;
    interval = 55;
    clearTimeout(timeout);
    pending = null;
    schedule(true);
  }
  function receiveFrame(message, route) {
    if (signal.aborted || pending !== route || message.seq !== seq) {
      message.bitmap?.close();
      return;
    }
    if (message.type === "image-error") return imageFailed();
    interval = bounded(message.interval, images ? 55 : 0, MAX_FRAME_INTERVAL, images ? 55 : 15);
    if (message.type === "image" && !surface.document.hidden) return decode(message);
    present(message.bitmap);
  }
  function imageFailed() {
    // 首张备用画面失败时，仍给位图通道留出本次请求剩余的等待时间。
    if (!firstFrame) pending = "relay";
    else problem("无法显示这段视频，请尝试兼容窗口。", true);
  }
  // 仅 JPEG 通道需要异步解码，普通位图接收无需每帧创建 Promise。
  async function decode(message) {
    try {
      const blob = message.data instanceof Blob ? message.data : await (await fetch(message.data)).blob();
      if (signal.aborted || message.seq !== seq) return;
      const image = await createImageBitmap(blob);
      if (signal.aborted || message.seq !== seq) return image.close();
      present(image);
    } catch {
      if (!signal.aborted && message.seq === seq) imageFailed();
    }
  }
  function present(image) {
    // 绘制失败时可能立即发起 JPEG 请求，先结束旧请求，避免清掉新请求。
    pending = null;
    try {
      // 生成或解码位图期间可能已耗尽缓冲，不再用晚到的旧帧覆盖最后画面。
      if (!image || surface.document.hidden || (!request.force && video.readyState < 3)) return;
      const canvas = view.canvas;
      if (canvas.width !== image.width) canvas.width = image.width;
      if (canvas.height !== image.height) canvas.height = image.height;
      // 直接接收位图所有权，避免在浮窗再申请一张等大的 2D 绘图缓冲。
      if (ctx.transferFromImageBitmap) ctx.transferFromImageBitmap(image);
      else ctx.drawImage(image, 0, 0);
      if (!firstFrame) {
        firstFrame = true;
        panel.hidden = true;
        send("displayed", revision);
      }
    } catch {
      if (images) imageFailed();
      else useImages();
    } finally {
      image?.close();
      schedule();
    }
  }

  function acceptPort(event) {
    const port = event.ports[0];
    if (!port || event.data?.type !== "frames" || event.data.id !== id ||
        event.origin !== location.origin || frames || signal.aborted) {
      port?.close();
      return;
    }
    // 只交接一次。位图通道就绪时作废仍在编码或解码的备用画面。
    navigator.serviceWorker.removeEventListener("message", acceptPort);
    frames = port;
    if (images) {
      images = false;
      seq++;
      pending = null;
    }
    frames.onmessage = e => receiveFrame(e.data, "bitmap");
    frames.onmessageerror = useImages;
    frames.postMessage({ type: "ready" });
    clearTimeout(timeout);
    schedule(true);
  }

  function init(message) {
    if (view || signal.aborted) return;
    clearTimeout(timeout);
    request.revision = revision = message.revision;
    binary = message.probe instanceof Blob;
    sync(message.video);
    view = createLevitateView(window, () => video, message.settings, {
      send, resize, park, wake, focus: rememberFocus, changed: bindView, poll: () => send("poll"),
    }, signal, close);
    ctx = view.canvas.getContext("bitmaprenderer", { alpha: false }) ||
      view.canvas.getContext("2d", { alpha: false });
    if (!ctx) return problem("浏览器无法创建绘图区域。");
    reason.textContent = "正在接收画面…";
    // 仅加载了元数据的暂停视频需要可点击的画面和播放按钮。
    panel.hidden = video.readyState < 2;
    const prepare = params.has("placed") ? Promise.resolve() : resize(message.width, message.height);
    prepare.catch(() => {}).then(() => {
      if (!signal.aborted) return levitateLayout.watch(window, message.width, message.height, message.settings, signal);
    }).catch(() => {});
    rememberFocus();
    // 网站阻止中继时先显示备用画面，启动较慢的中继仍可在就绪后接手。
    if (!frames && !images) timeout = setTimeout(useImages, 300);
    bindView();
  }

  function receive(message) {
    if (message.type === "init") {
      try { init(message); } catch { problem("无法初始化浮窗，请尝试兼容窗口。", true); }
      return;
    }
    if (signal.aborted || !view) return;
    switch (message.type) {
      case "freeze":
        seq++;
        pending = null;
        view.suspend();
        break;
      case "resume":
        sync(message.video);
        view.resume();
        schedule(true);
        break;
      case "source":
        // 换集后旧节点的异步解码结果即使晚到，也不能覆盖新视频或遮住新网页。
        request.revision = revision = message.revision;
        seq++;
        firstFrame = false;
        pending = null;
        interval = images ? 55 : 15;
        view.ui.sourceChanged();
        sync(message.video);
        schedule(true);
        break;
      case "state":
        sync(message.video);
        if (video.readyState < 2) panel.hidden = true;
        schedule(message.redraw);
        break;
      case "captions": view.displayCaption(message.text); break;
      case "site": view.ui.siteControls(message.data); break;
      case "flash": view.ui.flash(message.text); break;
      case "cycle": view.ui.cycle(); break;
      case "empty":
      case "image-error":
      case "image": receiveFrame(message, "image"); break;
      case "use-images": useImages(); break;
      case "restricted": problem("这个视频源不允许跨窗口传送画面。", true); break;
      case "protected": problem("此视频需要在原网页观看。"); break;
      case "error":
      case "detached":
        // 已有明确的视频错误，不让在途请求的超时覆盖提示或取消关窗。
        seq++;
        pending = null;
        send("stop-stream");
        panel.hidden = true;
        view.ui.fail(message.type === "error" ? "视频加载失败，请回到原网页" : "原播放器已移除，请重新打开");
        break;
    }
  }

  if (!/^[a-f0-9]{32}$/.test(id) || !Number.isInteger(tabId) || !documentId) {
    problem("请从视频网页打开浮窗。");
    return;
  }
  navigator.serviceWorker?.addEventListener("message", acceptPort, { signal });
  function focusPinned(message, sender, respond) {
    if (message?.type !== "focus-pinned" || message.id !== id || sender.id !== chrome.runtime.id) return;
    if (surface === window || surface.closed || signal.aborted) return respond(false);
    surface.focus();
    respond(true);
  }
  chrome.runtime.onMessage.addListener(focusPinned);
  signal.addEventListener("abort", () => chrome.runtime.onMessage.removeListener(focusPinned), { once: true });
  function resumeView() {
    if (surface.document.hidden) return;
    // 隐藏时计时器也可能被冻结。切回可见窗口后，给在途请求完整的响应时间。
    if (pending) expectFrame();
    viewport();
  }
  function bindView() {
    // 置顶和取消置顶时撤销旧窗口的等待，改由当前可见窗口请求画面。
    surface.clearTimeout(alarm);
    surface = view.win;
    checking = false;
    alarm = null;
    lastRequest = -Infinity;
    surface.addEventListener("resize", viewport, { signal: view.signal });
    surface.addEventListener("blur", () => { lastRequest = -Infinity; }, { signal: view.signal });
    surface.document.addEventListener("visibilitychange", resumeView, { signal: view.signal });
    surface.document.addEventListener("resume", resumeView, { signal: view.signal });
    resumeView();
  }
  function connectionFailed() {
    problem("原网页未连接，请刷新后重试。");
    setTimeout(close, 2600);
  }
  timeout = setTimeout(connectionFailed, 10000);
  try {
    link = chrome.tabs.connect(tabId, { name: "levitate:" + id, documentId });
    link.onMessage.addListener(receive);
    link.onDisconnect.addListener(() => {
      const error = chrome.runtime.lastError;
      if (error && !view && !signal.aborted) connectionFailed();
      else close();
    });
  } catch {
    connectionFailed();
  }
})();
