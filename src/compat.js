// 仅当用户主动切换到兼容窗口时注入，复用已连接的来源脚本和播放控制。
(() => {
  if (globalThis.createLevitatePlayer) return;
  const { dimensions } = globalThis.levitateVideoTools;

  // 只画可见范围所需的像素，不读取、编码或导出画面。
  // 网页可见时随视频帧刷新；网页退入后台时改用可见小窗自己的刷新时钟。
  function mirror(video, win, canvas, signal, fail, cover) {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("canvas");
    let frame = null, animation = null, watchdog = null, lastFrame = 0;
    let width = 0, height = 0, paintedAt = -Infinity, waiting = false;
    const doc = win.document;
    function fit() {
      if (!video.videoWidth || !video.videoHeight) return;
      const scale = Math.min(1, win.devicePixelRatio * Math.min(
        canvas.clientWidth / video.videoWidth, canvas.clientHeight / video.videoHeight
      ));
      width = Math.max(1, Math.round(video.videoWidth * scale));
      height = Math.max(1, Math.round(video.videoHeight * scale));
    }
    function paint() {
      if (signal.aborted || doc.hidden || !width || video.readyState < 2) return;
      if (video.mediaKeys) return fail("protected");
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      try {
        ctx.drawImage(video, 0, 0, width, height);
      } catch {
        return fail("draw");
      }
      cover.show();
    }
    function cancel() {
      if (frame !== null) video.cancelVideoFrameCallback(frame);
      if (animation !== null) win.cancelAnimationFrame(animation);
      if (watchdog !== null) win.clearTimeout(watchdog);
      frame = animation = watchdog = null;
    }
    function active() {
      return !signal.aborted && !waiting && !doc.hidden && !video.paused && !video.ended && video.isConnected;
    }
    function fromWindow(now) {
      animation = null;
      if (!active()) return;
      // 原标签被隐藏时合成帧回调可能暂停，限制高刷新率显示器上的重复绘制。
      if (now === undefined || now - paintedAt >= 15) {
        paintedAt = now ?? -Infinity;
        paint();
      }
      if (!signal.aborted) animation = win.requestAnimationFrame(fromWindow);
    }
    function fromVideo() {
      frame = null;
      if (!active()) return;
      paint();
      if (signal.aborted) return;
      frame = video.requestVideoFrameCallback(fromVideo);
      lastFrame = performance.now();
      if (watchdog === null) watchdog = win.setTimeout(checkFrames, 300);
    }
    // 源视频滚出视口或所在 frame 不再提交合成帧时，仍能从小窗刷新。
    function checkFrames() {
      watchdog = null;
      if (!active()) return;
      const remaining = 300 - (performance.now() - lastFrame);
      if (remaining > 0) watchdog = win.setTimeout(checkFrames, Math.ceil(remaining));
      else { cancel(); fromWindow(); }
    }
    function refresh() {
      cancel();
      fit();
      if (active()) {
        if (document.hidden || !video.requestVideoFrameCallback) fromWindow();
        else fromVideo();
      } else paint(); // 暂停、逐次跳转或重新显示时也要呈现最新的一帧
    }
    signal.addEventListener("abort", cancel, { once: true });
    for (const type of ["pause", "ended", "seeked", "loadeddata", "resize"]) {
      video.addEventListener(type, refresh, { signal });
    }
    video.addEventListener("waiting", () => { waiting = true; cancel(); }, { signal });
    video.addEventListener("playing", () => { waiting = false; refresh(); }, { signal });
    win.addEventListener("resize", refresh, { signal });
    document.addEventListener("visibilitychange", refresh, { signal });
    doc.addEventListener("visibilitychange", refresh, { signal });
    refresh();
    return function reconnect(wasDetached) {
      // 节点在两次巡检之间被移除又插回时，帧回调可能已停且没有新的 playing 事件。
      if (waiting && video.readyState >= 3) waiting = false;
      if (wasDetached || (active() && frame === null && animation === null)) refresh();
    };
  }

  globalThis.createLevitatePlayer = (video, { settings, css }, hooks) => {
    const { w, h } = dimensions(video, settings.width, settings.lockRatio, window.screen);
    // 不复用站点命名窗口，避免误改其他标签的文档。
    let win;
    try {
      win = window.open("", "_blank", "popup=1,resizable=yes,width=" + w + ",height=" + h);
    } catch {
      return { error: "blocked" };
    }
    if (!win) return { error: "blocked" };
    const abort = new AbortController();
    let monitor;
    function finish() {
      if (abort.signal.aborted) return;
      clearInterval(monitor);
      abort.abort();
      hooks.closed();
    }
    function close() {
      if (abort.signal.aborted) return;
      finish();
      if (!win.closed) win.close();
    }
    try {
      const doc = win.document;
      doc.title = "Levitate Video";
      doc.documentElement.lang = "zh-CN";
      try { win.history.replaceState(null, "", location.origin + "/"); } catch {}
      try {
        const sheet = new doc.defaultView.CSSStyleSheet();
        sheet.replaceSync(css);
        doc.adoptedStyleSheets = [sheet];
      } catch {
        const style = doc.createElement("style");
        style.textContent = css;
        doc.head.append(style);
      }
      win.addEventListener("pagehide", finish, { once: true, signal: abort.signal });
      win.addEventListener("focus", hooks.focused, { signal: abort.signal });
      let source, pollLayout;
      const ui = createLevitateControls(win, video, settings, {
        send: (type, value) => source?.command(type, value),
      }, abort.signal, close);
      source = createLevitateSource(video, settings, hooks, {
        close, focus: () => win.focus(), flash: ui.flash, caption: ui.displayCaption,
        bind(current, binding, cover, fail) {
          video = current;
          ui.sourceChanged(video);
          return mirror(video, win, ui.canvas, binding, fail, cover);
        },
        state: event => ui.update(!event || event.type === "ratechange"),
        fail(reason) {
          ui.fail(reason === "protected" ? "此视频需要在原网页观看" :
            reason === "draw" ? "无法显示当前画面，请回到原网页" :
            reason === "error" ? "视频加载失败，请回到原网页" : "原播放器已移除，请在新视频上重新打开");
        },
      }, abort.signal);
      hooks.focused();
      levitateLayout.watch(win, w, h, settings, abort.signal, true)
        .then(poll => { pollLayout = poll; }).catch(() => {});
      monitor = setInterval(() => {
        if (win.closed) return finish();
        if (!chrome.runtime?.id) return close();
        pollLayout?.();
        source.poll();
      }, 1000);
      return {
        win, close, cycle: ui.cycle, flash: ui.flash, get video() { return video; },
        get temporary() { return source.temporary; },
        cancelTemporary: source.cancelTemporary,
      };
    } catch {
      close();
      return { error: "unsupported" };
    }
  };
})();
