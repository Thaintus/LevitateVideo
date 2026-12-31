// 一个浮窗只有一个在用的视频。换集时把帧、字幕、遮罩和临时倍速一起交还给旧节点。
(() => {
  if (globalThis.createLevitateSource) return;
  const { clock, seekBounds } = globalThis.levitateVideoTools;

  // canvas 不含浏览器或站点合成的字幕。优先使用原生轨道，只在明确的字幕容器内读取文本。
  function bindCaptions(video, display, signal) {
    const tracks = video.textTracks;
    let showing = [], overlay, observer, previous, visible;
    function overlayVisible() {
      return overlay instanceof HTMLElement && overlay.isConnected &&
        !overlay.closest('[hidden], .dplayer-subtitle-hide, .vjs-hidden, .plyr:not(.plyr--captions-active)') &&
        overlay.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    function render() {
      const lines = [];
      for (const track of showing) {
        if (!track.activeCues) continue;
        for (const cue of track.activeCues) {
          const text = /[<&]/.test(cue.text) ? cue.getCueAsHTML?.().textContent ?? cue.text : cue.text;
          if (text) lines.push(text);
        }
      }
      visible = !showing.length && overlayVisible();
      if (visible) lines.push(overlay.innerText.trim().slice(0, 2000));
      const text = lines.join("\n");
      if (previous === text) return;
      previous = text;
      display(text);
    }
    function findOverlay() {
      // 部分播放器在开启字幕后才创建容器。复用换集巡检，避免观察整个网页。
      const player = showing.length ? null : video.closest(".dplayer, .plyr, .video-js, .html5-video-player, .bpx-player-container, .art-video-player");
      const next = player?.querySelector(
        ".dplayer-subtitle, .plyr__captions, .vjs-text-track-display, .ytp-caption-window-container, .bpx-player-subtitle-wrap, .art-subtitle"
      );
      if (next === overlay) {
        // 父容器样式和淡出动画可能只改变可见性，不会触发字幕自身的变动。
        if (overlay && visible !== overlayVisible()) render();
        return false;
      }
      observer?.disconnect();
      overlay = next;
      if (overlay instanceof HTMLElement) {
        observer ??= new MutationObserver(render);
        observer.observe(overlay, {
          childList: true, characterData: true, subtree: true, attributes: true,
          attributeFilter: ["hidden", "class", "style"],
        });
        if (player.matches(".plyr")) observer.observe(player, { attributeFilter: ["class"] });
      }
      render();
      return true;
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
      if (!findOverlay()) render();
    }
    for (const event of ["change", "addtrack", "removetrack"]) {
      tracks.addEventListener(event, sync, { signal });
    }
    signal.addEventListener("abort", () => { observer?.disconnect(); detach(); }, { once: true });
    sync();
    return findOverlay;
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

  // 部分播放器切换清晰度时会重建视频。只认短时间内同一位置、时长和进度都吻合的点播。
  function sameProgram(video, quality) {
    if (!quality || quality.parent !== video.parentNode || location.href !== quality.url) return false;
    const elapsed = (performance.now() - quality.at) / 1000;
    return elapsed <= 8 && Math.abs(video.duration - quality.duration) <= 2 &&
      Math.abs(video.currentTime - quality.time) <= 2 + (quality.paused ? 0 : elapsed * Math.max(1, quality.rate));
  }

  function replacement(place, old, quality, followNext) {
    const area = place.parent?.isConnected ? playerArea(place.parent) : place.outer;
    // 不在整页挑选新目标。只接续同一个播放器区域中新出现的唯一视频。
    if (!area?.isConnected || area.ownerDocument !== document) return null;
    const videos = area.querySelectorAll("video");
    // 浏览器可能把后台自动播放停在首帧。只接回原位同 ID 的唯一长视频，仍由用户点击播放。
    function waitingToStart(v) {
      return document.hidden && videos.length === 1 && v.autoplay && v.currentTime === 0 &&
        v.parentNode === place.parent && old.id && v.id === old.id && Number.isFinite(v.duration) && v.duration >= 65;
    }
    const candidates = [...videos].filter(v => !place.previous.has(v) &&
      !v.ended && !v.error && !v.mediaKeys && !v.srcObject && v.readyState >= 2 &&
      ((followNext && !v.loop && (!v.paused || waitingToStart(v))) || sameProgram(v, quality)) &&
      v.videoWidth && v.videoHeight && v.clientWidth >= 150 && v.clientHeight >= 84 &&
      v.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
    if (candidates.length !== 1) return null;
    const next = candidates[0];
    if (next.closest('.ad-showing, .ad-container, .video-ad, [data-ad], [data-advertisement], [data-ad-slot], [aria-label*="广告"]')) return null;
    if (next.clientWidth < place.width * .7 || next.clientHeight < place.height * .7) return null;
    if (sameProgram(next, quality)) return next;
    if (next.muted && !old.muted) return null;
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
    let video, attached, cover, playback, place, reconnect, findCaptions;
    let site, menuSession = 0, quality;
    function prepareQuality() {
      if (!Number.isFinite(video.duration) || video.srcObject) return;
      playback.cancelTemporary();
      quality = {
        at: performance.now(), url: location.href, parent: video.parentNode, duration: video.duration,
        paused: video.paused, time: video.currentTime, rate: video.playbackRate, muted: video.muted, volume: video.volume,
      };
    }
    function restoreQuality(from = video) {
      if (!sameProgram(video, quality)) return;
      const state = quality;
      quality = null;
      // 清晰度切换沿用本次观看的选择，避免站点记忆覆盖刚刚恢复的 1×。
      hooks.carrySpeed(from, video);
      if (state.paused && !video.paused) video.pause();
      if (state.muted) video.muted = true;
      if (video.volume !== state.volume) video.volume = state.volume;
      if (video.playbackRate !== state.rate) {
        try { video.playbackRate = state.rate; } catch { handlers.flash("此画质不支持原倍速"); }
      }
      if (!state.paused && video.paused && !video.ended && !video.error && !video.mediaKeys) {
        const binding = attached.signal;
        video.play().catch(() => {
          if (!binding.aborted && video.paused) handlers.flash("画质已切换，点击画面继续播放");
        });
      }
    }
    function closeMenu() {
      site?.stop();
      site = null;
    }
    let missing = 0, candidate, failed = false, returning = false;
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
      if (quality?.reloading && video.readyState >= 2) restoreQuality();
      if (event?.type === "durationchange") place.duration = video.duration;
      handlers.state(event);
    }
    // 暂停时直播窗口仍会向前移动，部分站点只更新可回看的范围，不会触发 timeupdate。
    let liveRange;
    function refreshLiveRange() {
      if (video.duration !== Infinity || (!video.paused && video.readyState >= 3)) return;
      const range = seekBounds(video);
      if (liveRange !== undefined && range?.start === liveRange?.start && range?.end === liveRange?.end) return;
      liveRange = range;
      handlers.state({ type: "progress" });
    }
    function attach(next) {
      const previous = video;
      attached?.abort();
      attached = new AbortController();
      video = next;
      liveRange = undefined;
      place = locationOf(video);
      if (quality) {
        quality.reloading = true;
        if (video.readyState >= 2) restoreQuality(previous);
      }
      const binding = attached.signal;
      binding.addEventListener("abort", closeMenu, { once: true });
      cover = sourceCover(video, handlers.close, binding, handlers.focus);
      playback = createLevitatePlayback(video, hooks, handlers.flash, binding);
      for (const type of ["timeupdate", "play", "pause", "ended", "seeked", "volumechange", "playing",
        "ratechange", "resize", "emptied", "waiting", "loadeddata", "canplay", "durationchange", "encrypted", "error"]) {
        video.addEventListener(type, update, { signal: binding });
      }
      video.addEventListener("progress", refreshLiveRange, { signal: binding });
      reconnect = handlers.bind(video, binding, cover, fail);
      if (binding.aborted) return;
      findCaptions = bindCaptions(video, handlers.caption, binding);
      hooks.recall(video);
      if (video.error || video.mediaKeys) update();
    }
    let lastPoll = -Infinity;
    function poll() {
      if (signal.aborted || failed) return;
      // 原网页忙碌时，小窗发出的多次检查可能同时抵达。不能据此判定换集超时或新节点稳定。
      const now = performance.now();
      if (now - lastPoll < 500) return;
      lastPoll = now;
      if (quality && now - quality.at > 8000) quality = null;
      cover.refresh();
      if (video.isConnected && video.ownerDocument === document) {
        if (place.parent !== video.parentNode) place = locationOf(video);
        findCaptions?.();
        refreshLiveRange();
        site?.poll();
        if (missing) update();
        reconnect?.(missing > 0);
        missing = 0;
        candidate = null;
        return;
      }
      if (++missing === 1) {
        if (site) handlers.site({ session: null });
        closeMenu();
        playback.cancelTemporary();
        update({ type: "detached" });
        if (quality) handlers.flash("正在切换画质…");
        else if (settings.followNext) handlers.flash("正在等待下一段视频…");
      }
      if (settings.followNext || quality) {
        const next = replacement(place, video, quality, settings.followNext);
        // 连续两次观察到同一目标才接续，跳过切换过程中的瞬时节点。
        if (next && candidate === next) {
          missing = 0;
          candidate = null;
          const switching = sameProgram(next, quality);
          if (!switching) quality = null;
          attach(next);
          if (!failed) handlers.flash(switching ? "画质已切换" :
            next.paused ? "下一段已暂停，点击画面播放" : "已接续下一段视频");
          return;
        }
        candidate = next;
      }
      if (missing >= (settings.followNext || quality ? 7 : 3)) fail("detached");
    }
    signal.addEventListener("abort", () => attached?.abort(), { once: true });
    attach(initial);
    return {
      poll, get temporary() { return playback.temporary; },
      cancelTemporary() { playback.cancelTemporary(); },
      displayed() { if (!failed && !signal.aborted && !video.error && !video.mediaKeys) cover.show(); },
      command(type, value) {
        if (failed || signal.aborted) return;
        if (type === "site") {
          if (value === "close") return closeMenu();
          if (value === "open") {
            closeMenu();
            if (!video.isConnected) return handlers.site({ session: null });
            site = createLevitateSiteControls(video, ++menuSession, handlers.site, handlers.flash, prepareQuality);
          } else if (site && video.isConnected) {
            quality = null;
            site.activate(value);
          }
          return;
        }
        if (type === "return-to-page") {
          if (returning) return;
          returning = true;
          chrome.runtime.sendMessage({ type }).catch(() => false).then(ok => {
            returning = false;
            if (signal.aborted) return;
            if (ok) handlers.close();
            else handlers.flash("没能切回原页面，请重试或手动切换标签页");
          });
          return;
        }
        // 旧节点离开后，迟到的命令不能取消画质恢复，也不能转给新节点。
        if (video.isConnected) quality = null;
        playback.command(type, value);
      },
    };
  };
})();
