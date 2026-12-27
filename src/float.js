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
  let link, frames, view, ctx, pending = null, images = false, binary = false;
  let requested = false, force = true, lastRequest = -Infinity, timeout, animation, firstFrame = false;
  let revision = 0, seq = 0, interval = 15;
  let watchdog, deadline, width, height;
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
    try { link.postMessage({ type, value }); } catch { close(); }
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
    surface.cancelAnimationFrame(animation);
    frames?.close();
    pending = null;
  }, { once: true });

  // chrome.windows 使用外框尺寸，按实际边框差值补偿视频可用区域。
  async function resize(width, height) {
    const current = await chrome.windows.getCurrent();
    if (signal.aborted || current.state !== "normal") return;
    await chrome.windows.update(current.id, {
      width: Math.round(width + Math.max(0, outerWidth - innerWidth)),
      height: Math.round(height + Math.max(0, outerHeight - innerHeight)),
    });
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
    width = Math.ceil(surface.innerWidth * surface.devicePixelRatio);
    height = Math.ceil(surface.innerHeight * surface.devicePixelRatio);
    schedule(true);
  }
  // 活跃播放只保留一只超时计时器，不为每一帧创建和取消定时器。
  function checkFrame() {
    watchdog = null;
    if (!pending || surface.document.hidden || signal.aborted) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) watchdog = setTimeout(checkFrame, Math.ceil(remaining));
    else if (pending === "bitmap") useImages();
    else problem("没有收到视频画面，请检查原网页是否还在播放。", true);
  }
  function canDraw() {
    if (signal.aborted || surface.document.hidden || pending) return false;
    // HAVE_CURRENT_DATA 只能显示当前帧。缓冲期间等 canplay / playing 唤醒，暂停跳转仍可刷新一次。
    return force ? video.readyState >= 2 : video.readyState >= 3 && !video.paused && !video.ended;
  }
  function schedule(redraw = false) {
    if (redraw) force = true;
    if (!view || requested || (!frames && !images) || !canDraw()) return;
    requested = true;
    animation = surface.requestAnimationFrame(requestFrame);
  }
  function requestFrame(now) {
    requested = false;
    if (!canDraw()) return;
    // 一些桌面环境最小化后仍报告 visible，动画时钟降到约 1 Hz。仅在长间隔后核对窗口状态。
    if (surface === window && !force && now - lastRequest > 500) {
      lastRequest = now;
      requested = true;
      chrome.windows.getCurrent().then(win => {
        requested = false;
        schedule(win.state !== "minimized");
      }, close);
      return;
    }
    // JPEG 每帧都要编码和解码，限制到约 18 次/秒。暂停跳转、恢复和缩放仍能立即刷新。
    if (!force && now - lastRequest < (images ? 55 : interval)) return schedule();
    const request = { type: "frame", force, seq: ++seq, width, height };
    lastRequest = now;
    force = false;
    pending = images ? "image" : "bitmap";
    deadline = performance.now() + 3500;
    if (watchdog == null) watchdog = setTimeout(checkFrame, 3500);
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
    clearTimeout(timeout);
    pending = null;
    schedule(true);
  }
  async function receiveFrame(message, route) {
    if (signal.aborted || pending !== route || message.seq !== seq) {
      message.bitmap?.close();
      return;
    }
    if (route === "bitmap") interval = bounded(message.interval, 15, 200, 15);
    let image = message.bitmap;
    try {
      if (message.type === "empty" || surface.document.hidden) return;
      if (route === "image") {
        const blob = binary ? message.data : await (await fetch(message.data)).blob();
        image = await createImageBitmap(blob);
        if (signal.aborted || message.seq !== seq) return;
      }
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
      if (message.seq === seq) {
        if (route === "bitmap") useImages();
        else problem("无法显示这段视频，请尝试兼容窗口。", true);
      }
    } finally {
      image?.close();
      if (message.seq === seq) {
        pending = null;
        schedule();
      }
    }
  }

  function acceptPort(event) {
    const port = event.ports[0];
    if (!port || event.data?.type !== "frames" || event.data.id !== id ||
        event.origin !== location.origin || images || frames || signal.aborted) {
      port?.close();
      return;
    }
    frames = port;
    frames.onmessage = e => receiveFrame(e.data, "bitmap");
    frames.onmessageerror = useImages;
    frames.postMessage({ type: "ready" });
    clearTimeout(timeout);
    schedule(true);
  }

  function init(message) {
    if (view || signal.aborted) return;
    clearTimeout(timeout);
    revision = message.revision;
    binary = message.probe instanceof Blob;
    sync(message.video);
    view = createLevitateView(window, () => video, message.settings, {
      send, resize, park, focus: rememberFocus, changed: bindView,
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
    if (!frames && !images) timeout = setTimeout(useImages, 1800);
    bindView();
  }

  function receive(message) {
    if (message.type === "init") {
      try { init(message); } catch { problem("无法初始化浮窗，请尝试兼容窗口。", true); }
      return;
    }
    if (signal.aborted || !view) return;
    switch (message.type) {
      case "source":
        // 换集后旧节点的异步解码结果即使晚到，也不能覆盖新视频或遮住新网页。
        revision = message.revision;
        seq++;
        firstFrame = false;
        pending = null;
        interval = 15;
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
      case "image": receiveFrame(message, "image"); break;
      case "use-images": useImages(); break;
      case "restricted": problem("这个视频源不允许跨窗口传送画面。", true); break;
      case "protected": problem("此视频需要在原网页观看。"); break;
      case "error":
      case "detached":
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
  function bindView() {
    // 两个窗口的动画时钟起点不同。先取消旧请求，以当前可见窗口驱动单帧传输。
    surface.cancelAnimationFrame(animation);
    surface = view.win;
    requested = false;
    lastRequest = -Infinity;
    surface.addEventListener("resize", viewport, { signal: view.signal });
    surface.document.addEventListener("visibilitychange", () => {
      if (surface.document.hidden) return;
      if (pending && watchdog == null) {
        deadline = performance.now() + 3500;
        watchdog = setTimeout(checkFrame, 3500);
      }
      viewport();
    }, { signal: view.signal });
    viewport();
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
      if (error && !view) connectionFailed();
      else close();
    });
  } catch {
    connectionFailed();
  }
})();
