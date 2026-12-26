// 一个浮窗只有一个在用的视频。换集时把帧、字幕、遮罩和临时倍速一起交还给旧节点。
(() => {
  if (globalThis.createLevitateSource) return;
  const { clock } = globalThis.levitateVideoTools;

  // canvas 不含浏览器合成的字幕。只显示网页已开启的原生字幕轨，不改 mode 或加载外部文件。
  function bindCaptions(video, display, signal) {
    const tracks = video.textTracks;
    let showing = [];
    function render() {
      const lines = [];
      for (const track of showing) {
        for (const cue of Array.from(track.activeCues || [])) {
          const text = cue.getCueAsHTML?.().textContent || cue.text;
          if (text) lines.push(text);
        }
      }
      display(lines.join("\n"));
    }
    function detach() {
      for (const track of showing) track.removeEventListener("cuechange", render);
      showing = [];
    }
    function sync() {
      detach();
      showing = Array.from(tracks).filter(track =>
        track.mode === "showing" && (track.kind === "subtitles" || track.kind === "captions"));
      for (const track of showing) track.addEventListener("cuechange", render);
      render();
    }
    for (const event of ["change", "addtrack", "removetrack"]) {
      tracks.addEventListener(event, sync, { signal });
    }
    signal.addEventListener("abort", detach, { once: true });
    sync();
  }

  // 浮窗收到首帧后再覆盖原画面。保留视频的布局、样式和播放状态，避免触发网站的自动暂停。
  function sourceCover(video, close, signal, focus) {
    let host, parent, label, progress, pending = 0;
    let lastTime, lastDuration, paused;
    const resize = new ResizeObserver(schedule);
    const mutations = new MutationObserver(schedule);

    function schedule() {
      if (!pending && host && !signal.aborted) pending = requestAnimationFrame(refresh);
    }
    function setStyle(name, value) {
      if (host.style.getPropertyValue(name) !== value) host.style.setProperty(name, value, "important");
    }
    function refresh() {
      cancelAnimationFrame(pending);
      pending = 0;
      if (!host || signal.aborted) return;
      if (!video.isConnected || video.ownerDocument !== document) {
        host.remove();
        return;
      }
      // 后台标签不反复强制布局，回到前台时由 visibilitychange 重新对齐。
      if (document.hidden && host.isConnected) return;
      if (parent !== video.parentNode || host.parentNode !== parent) {
        resize.disconnect();
        mutations.disconnect();
        parent = video.parentNode;
        parent.append(host);
        resize.observe(video);
        if (video.parentElement) resize.observe(video.parentElement);
        mutations.observe(parent, { childList: true });
        mutations.observe(video, { attributes: true, attributeFilter: ["class", "style", "slot"] });
      }
      if (host.slot !== video.slot) host.slot = video.slot;
      // 原生全屏的视频位于浏览器顶层，普通兄弟节点即使提高 z-index 也无法遮住它。
      const fullscreen = video.matches(":fullscreen");
      if (host.showPopover) {
        if (fullscreen && !host.matches(":popover-open")) {
          host.popover = "manual";
          try { host.showPopover(); } catch { /* 页面正在退出全屏，等待下一次布局 */ }
        } else if (!fullscreen && host.hasAttribute("popover")) {
          host.removeAttribute("popover");
        }
      }
      const rect = video.getBoundingClientRect();
      const style = getComputedStyle(video);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility === "visible" &&
        style.opacity !== "0";
      setStyle("visibility", visible ? "visible" : "hidden");
      if (!visible) return;
      setStyle("position", fullscreen || style.position === "fixed" ? "fixed" : "absolute");
      setStyle("z-index", String(Math.max(30, (Number(style.zIndex) || 0) + 1)));
      // 与视频共用父节点，随页面一起滚动和裁剪。按实测位置补偿父级的缩放及边距。
      const box = host.getBoundingClientRect();
      const sx = box.width / parseFloat(host.style.width) || 1;
      const sy = box.height / parseFloat(host.style.height) || 1;
      function adjust(name, delta, scale) {
        if (Math.abs(delta) < 0.25) return;
        host.style.setProperty(name, parseFloat(host.style[name]) + delta / scale + "px", "important");
      }
      adjust("left", rect.left - box.left, sx);
      adjust("top", rect.top - box.top, sy);
      adjust("width", rect.width - box.width, sx);
      adjust("height", rect.height - box.height, sy);
      const narrow = rect.width < 160;
      label.toggleAttribute("hidden", narrow || rect.height < 108);
      progress.toggleAttribute("hidden", narrow || rect.height < 78);
      const seconds = Math.floor(video.currentTime);
      if (progress.hidden || (seconds === lastTime && paused === video.paused && lastDuration === video.duration)) return;
      lastTime = seconds;
      lastDuration = video.duration;
      paused = video.paused;
      const time = Number.isFinite(lastDuration) ? clock(seconds) + " / " + clock(lastDuration)
        : lastDuration === Infinity ? "直播" : "正在加载…";
      progress.textContent = (paused ? "暂停中 · " : "") + time;
    }
    function show() {
      if (host || signal.aborted) return;
      host = document.createElement("div");
      host.style.cssText = "all:initial!important;position:absolute!important;display:block!important;" +
        "left:0!important;top:0!important;width:1px!important;height:1px!important;" +
        "overflow:hidden!important;background:#10151d!important;pointer-events:auto!important";
      const root = host.attachShadow({ mode: "closed" });
      const content = document.createElement("div");
      content.style.cssText = "height:100%;display:flex;flex-direction:column;justify-content:center;" +
        "align-items:center;gap:10px;color:#d5dce5;font:14px/1.4 system-ui,sans-serif;text-align:center";
      label = document.createElement("span");
      label.textContent = "视频已在浮窗中打开";
      progress = document.createElement("span");
      progress.style.cssText = "font-variant-numeric:tabular-nums;color:#afbdcb;font-size:13px";
      const actions = document.createElement("div");
      actions.style.cssText = "display:flex;flex-wrap:wrap;justify-content:center;gap:6px";
      function action(text, handler, primary) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.style.cssText = "border:1px solid #42615f;border-radius:16px;font:inherit;padding:5px 10px;cursor:pointer;" +
          (primary ? "background:#79e4d0;color:#10231f" : "background:#233b40;color:#d5f5ef");
        b.addEventListener("click", async event => {
          event.stopPropagation();
          if (!event.isTrusted) return;
          try {
            const result = await handler();
            if (result?.error) label.textContent = "找不到浮窗，请返回网页播放";
          } catch { label.textContent = "请从任务栏切回浮窗"; }
        }, { signal });
        actions.append(b);
      }
      action("找回浮窗", focus, true);
      action("返回网页", close, false);
      for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "keydown"]) {
        content.addEventListener(type, event => event.stopPropagation(), { signal });
      }
      content.append(label, progress, actions);
      root.append(content);
      window.addEventListener("resize", schedule, { signal });
      document.addEventListener("scroll", schedule, { capture: true, passive: true, signal });
      document.addEventListener("fullscreenchange", schedule, { signal });
      document.addEventListener("visibilitychange", schedule, { signal });
      refresh();
    }
    function remove() {
      cancelAnimationFrame(pending);
      pending = 0;
      mutations.disconnect();
      resize.disconnect();
      host?.remove();
      host = parent = null;
    }
    signal.addEventListener("abort", remove, { once: true });
    return { show, refresh };
  }

  function playerArea(node) {
    return node && node !== document.body && node !== document.documentElement && node.ownerDocument === document
      ? node : null;
  }
  function locationOf(video) {
    const parent = video.parentNode, outer = playerArea(parent?.parentNode);
    const previous = new WeakSet((outer || playerArea(parent))?.querySelectorAll("video"));
    return { parent, outer, previous, width: video.clientWidth, height: video.clientHeight,
      url: location.href, duration: video.duration };
  }

  function replacement(place, old) {
    const area = place.parent?.isConnected ? playerArea(place.parent) : place.outer;
    // 不在整页挑选新目标。只接续同一个播放器区域中新出现且已经开始播放的唯一视频。
    if (!area?.isConnected || area.ownerDocument !== document) return null;
    const candidates = [...area.querySelectorAll("video")].filter(v => !place.previous.has(v) &&
      !v.paused && !v.ended && !v.error && !v.mediaKeys && !v.srcObject && !v.loop && v.readyState >= 2 &&
      v.videoWidth && v.videoHeight && v.clientWidth >= 150 && v.clientHeight >= 84 &&
      getComputedStyle(v).visibility === "visible" && getComputedStyle(v).opacity !== "0");
    if (candidates.length !== 1) return null;
    const next = candidates[0];
    if (next.closest('.ad-showing, .ad-container, .video-ad, [data-ad], [data-advertisement], [data-ad-slot], [aria-label*="广告"]')) return null;
    if (next.muted && !old.muted) return null;
    if (next.clientWidth < place.width * .7 || next.clientHeight < place.height * .7) return null;
    if (place.duration > 180 && next.duration < 65) return null;
    const nearEnd = old.ended || (Number.isFinite(place.duration) && old.currentTime >= place.duration - 5);
    const sameSlot = next.parentNode === place.parent;
    // 上级容器重建时需要额外的切集信号，避免接管同页另一块播放器。
    if (!sameSlot && !nearEnd && location.href === place.url) return null;
    if (!nearEnd && location.href === place.url && !(old.id && next.id === old.id) &&
        !(old.className && next.className === old.className && next.duration >= 65)) return null;
    return next;
  }

  globalThis.createLevitateSource = (initial, settings, hooks, handlers, signal) => {
    let video, attached, cover, playback, place, reconnect;
    let missing = 0, candidate, failed = false;
    function fail(reason) {
      if (failed || signal.aborted) return;
      failed = true;
      attached.abort();
      handlers.fail(reason);
    }
    function update(event) {
      if (signal.aborted || failed) return;
      if (video.mediaKeys || event?.type === "encrypted") return fail("protected");
      if (video.error && video.isConnected) return fail("error");
      // 站点在同一元素上换源，也要作废上一段视频尚在编码或传输的画面。
      if (event?.type === "emptied" && video.isConnected) return attach(video);
      if (event?.type === "durationchange") place.duration = video.duration;
      handlers.state(event);
    }
    function attach(next) {
      attached?.abort();
      video = next;
      place = locationOf(video);
      attached = new AbortController();
      const binding = attached.signal;
      cover = sourceCover(video, handlers.close, binding, handlers.focus);
      playback = createLevitatePlayback(video, hooks, handlers.flash, binding);
      for (const type of ["timeupdate", "play", "pause", "ended", "seeked", "volumechange", "playing",
        "ratechange", "resize", "emptied", "waiting", "loadeddata", "canplay", "durationchange", "encrypted", "error"]) {
        video.addEventListener(type, update, { signal: binding });
      }
      reconnect = handlers.bind(video, binding, cover, fail);
      if (binding.aborted) return;
      bindCaptions(video, handlers.caption, binding);
      hooks.recall(video);
      if (video.error || video.mediaKeys) update();
    }
    function poll() {
      if (signal.aborted || failed) return;
      cover.refresh();
      if (video.isConnected && video.ownerDocument === document) {
        if (place.parent !== video.parentNode) place = locationOf(video);
        if (missing) update();
        reconnect?.(missing > 0);
        missing = 0;
        candidate = null;
        return;
      }
      if (++missing === 1) {
        playback.cancelTemporary();
        update({ type: "detached" });
        if (settings.followNext) handlers.flash("正在等待下一段视频…");
      }
      if (settings.followNext) {
        const next = replacement(place, video);
        // 连续两次观察到同一目标才接续，跳过切换过程中的瞬时节点。
        if (next && candidate === next) {
          missing = 0;
          candidate = null;
          attach(next);
          if (!failed) handlers.flash("已接续下一段视频");
          return;
        }
        candidate = next;
      }
      if (missing >= (settings.followNext ? 7 : 3)) fail("detached");
    }
    signal.addEventListener("abort", () => attached?.abort(), { once: true });
    attach(initial);
    return {
      poll, get temporary() { return playback.temporary; },
      cancelTemporary() { playback.cancelTemporary(); },
      displayed() { if (!failed && !signal.aborted && !video.error && !video.mediaKeys) cover.show(); },
      command(type, value) {
        if (failed || signal.aborted) return;
        playback.command(type, value);
      },
    };
  };
})();
