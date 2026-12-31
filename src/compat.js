// 仅当用户主动切换到兼容窗口时注入，复用已连接的来源脚本和播放控制。
(() => {
  if (globalThis.createLevitatePlayer) return;
  const { dimensions, frameInterval, MAX_FRAME_INTERVAL, pastLiveEdge } = globalThis.levitateVideoTools;

  // 只画可见范围所需的像素，不读取、编码或导出画面。
  // 网页可见时随视频帧刷新；网页退入后台时改用可见小窗自己的刷新时钟。
  function mirror(video, view, signal, fail, cover) {
    const { win, canvas } = view;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("canvas");
    let frame = null, timer = null, watchdog = null, lastFrame = 0;
    let width = 0, height = 0, nextAt = 0, waiting = false;
    const doc = win.document;
    const measure = frameInterval(video);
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
      if (timer !== null) win.clearTimeout(timer);
      if (watchdog !== null) win.clearTimeout(watchdog);
      frame = timer = watchdog = null;
      nextAt = 0;
    }
    function active() {
      // 绑定时可能已经错过 waiting，只有当前帧时保留一次静态绘制。
      return !signal.aborted && !waiting && !doc.hidden && video.readyState >= 3 &&
        !video.paused && !video.ended && video.isConnected;
    }
    function fromWindow() {
      timer = null;
      if (!active()) return;
      // 原页隐藏时按实际视频帧率唤醒，避免每次屏幕刷新都重复绘制。
      const now = performance.now(), step = measure(now);
      nextAt = Math.max(nextAt || now, now - step * .5) + step;
      paint();
      if (!signal.aborted) timer = win.setTimeout(fromWindow, Math.ceil(nextAt - performance.now()));
    }
    function fromVideo() {
      frame = null;
      if (!active()) return;
      paint();
      if (signal.aborted) return;
      frame = video.requestVideoFrameCallback(fromVideo);
      lastFrame = performance.now();
      measure(lastFrame);
      if (watchdog === null) watchdog = win.setTimeout(checkFrames, 300);
    }
    // 源视频滚出视口或所在 frame 不再提交合成帧时，仍能从小窗刷新。
    function checkFrames() {
      watchdog = null;
      if (!active()) return cancel();
      const now = performance.now(), elapsed = now - lastFrame;
      const slow = elapsed >= 300 && measure(now, true) >= MAX_FRAME_INTERVAL;
      const remaining = (slow ? 1000 : 300) - elapsed;
      if (remaining > 0) watchdog = win.setTimeout(checkFrames, Math.ceil(remaining));
      else {
        cancel();
        if (slow) fromVideo();
        else fromWindow();
      }
    }
    function refresh() {
      cancel();
      if (view.sleeping) return;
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
    document.addEventListener("freeze", cancel, { signal });
    document.addEventListener("resume", refresh, { signal });
    doc.addEventListener("visibilitychange", refresh, { signal });
    refresh();
    return function reconnect(wasDetached) {
      // 节点在两次巡检之间被移除又插回时，帧回调可能已停且没有新的 playing 事件。
      if (pastLiveEdge(video)) return cancel();
      if (waiting && video.readyState >= 3) waiting = false;
      if (wasDetached || (active() && frame === null && timer === null)) refresh();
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
      win.addEventListener("pagehide", finish, { once: true, signal: abort.signal });
      let source, pollLayout, bindMirror;
      const view = createLevitateView(win, () => video, settings, {
        wake: () => chrome.runtime.sendMessage({ type: "return-to-page" }),
        css, focus: hooks.focused, confirmPin: hooks.confirmPin, changed: () => bindMirror?.(),
        send: (type, value) => source?.command(type, value),
        poll() {
          pollLayout?.();
          source.poll();
        },
      }, abort.signal, close);
      // 先唤醒界面，再让当前绘制器恢复，暂停中的视频也需要补画一帧。
      document.addEventListener("resume", view.resume, { signal: abort.signal });
      source = createLevitateSource(video, settings, hooks, {
        close, focus: () => view.win.focus(), flash: text => view.ui.flash(text), caption: view.displayCaption,
        site: data => view.ui.siteControls(data),
        bind(current, binding, cover, fail) {
          video = current;
          view.ui.sourceChanged(video);
          let poll;
          bindMirror = () => {
            if (binding.aborted) return;
            const active = AbortSignal.any([binding, view.signal]);
            poll = mirror(video, view, active, fail, cover);
          };
          bindMirror();
          return missing => poll?.(missing);
        },
        state: event => view.ui.update(!event || event.type === "ratechange"),
        fail(reason) {
          view.ui.fail(reason === "protected" ? "此视频需要在原网页观看" :
            reason === "draw" ? "无法显示当前画面，请回到原网页" :
            reason === "error" ? "视频加载失败，请回到原网页" : "原播放器已移除，请在新视频上重新打开");
        },
      }, abort.signal);
      document.addEventListener("freeze", () => {
        source.cancelTemporary();
        view.suspend();
      }, { signal: abort.signal });
      hooks.focused();
      levitateLayout.watch(win, w, h, settings, abort.signal, true)
        .then(poll => { pollLayout = poll; }).catch(() => {});
      monitor = setInterval(() => {
        if (win.closed) return finish();
        if (!chrome.runtime?.id) close();
      }, 5000);
      return {
        win, close, focus() { view.win.focus(); hooks.focused(); },
        get focused() { return view.win.document.hasFocus(); },
        cycle: () => view.ui.cycle(), flash: text => view.ui.flash(text), get video() { return video; },
        get temporary() { return source.temporary; },
        cancelTemporary: source.cancelTemporary,
      };
    } catch {
      close();
      return { error: "unsupported" };
    }
  };
})();
