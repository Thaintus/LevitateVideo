// 扩展浮窗和兼容窗口共用一套控件。
(() => {
  if (globalThis.createLevitateControls) return;

  const WIDTHS = [320, 480, 640, 960];
  const ICONS = {
    play: "M7 4 L20 12 L7 20 Z",
    pause: "M8 5 V19 M16 5 V19",
    sound: "M3 9 H7 L12 5 V19 L7 15 H3 Z M16 8 Q20 12 16 16 M19 5 Q26 12 19 19",
    silent: "M3 9 H7 L12 5 V19 L7 15 H3 Z M16 10 L21 15 M21 10 L16 15",
    size: "M4 10 V5 H10 M14 5 H20 V10 M20 14 V19 H14 M10 19 H4 V14",
    close: "M6 6 L18 18 M18 6 L6 18",
  };

  const { dimensions, clock, seekBounds } = globalThis.levitateVideoTools;

  function controls(win, video, settings, hooks, signal, close) {
    const doc = win.document;
    const send = hooks.send;
    function add(parent, tag, id, text) {
      const node = doc.createElement(tag);
      if (id) node.id = id;
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    }
    function button(parent, id, title, action, text) {
      const b = add(parent, "button", id, text);
      b.type = "button";
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", action, { signal });
      return b;
    }
    function icon(b, name, label) {
      if (b.dataset.icon === name) return;
      b.dataset.icon = name;
      b.title = label;
      b.setAttribute("aria-label", label);
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = doc.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", ICONS[name]);
      path.setAttribute("fill", name === "play" ? "currentColor" : "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", name === "pause" ? "3.5" : "1.8");
      path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("stroke-linecap", "round");
      svg.append(path);
      b.replaceChildren(svg);
    }

    const canvas = add(doc.body, "canvas", "picture");
    canvas.setAttribute("aria-label", "视频画面");
    const captions = add(doc.body, "div", "captions");
    function displayCaption(text) {
      captions.textContent = text;
      captions.hidden = !text;
    }
    displayCaption("");
    const loading = add(doc.body, "div", "loading");
    loading.setAttribute("role", "status");
    function updateLoading() {
      loading.toggleAttribute("hidden", video.readyState >= 2);
      if (!loading.hidden) {
        const text = video.paused ? "点击画面开始播放" : "视频加载中…";
        if (loading.textContent !== text) loading.textContent = text;
      }
    }
    const notice = add(doc.body, "div", "notice");
    notice.setAttribute("role", "status");
    notice.hidden = true;
    const bar = add(doc.body, "div", "bar");
    const play = button(bar, "play", "播放", togglePlay);
    const seek = add(bar, "input", "seek");
    seek.type = "range";
    seek.min = "0";
    seek.max = "10000";
    seek.setAttribute("aria-label", "播放进度");
    const time = add(bar, "span", "time");
    const elapsed = add(time, "span");
    const total = add(time, "span");
    total.className = "total";
    const volumeWrap = add(bar, "div", "volumeWrap");
    const mute = button(volumeWrap, "mute", "静音", toggleMute);
    const volumePanel = add(volumeWrap, "div", "volumePanel");
    volumePanel.hidden = true;
    const volumeText = add(volumePanel, "output", "volumeText");
    const volume = add(volumePanel, "input", "volume");
    volume.type = "range";
    volume.min = "0";
    volume.max = "100";
    volume.step = "1";
    volume.setAttribute("aria-label", "音量");
    volume.setAttribute("aria-orientation", "vertical");
    volumeText.setAttribute("for", volume.id);
    mute.setAttribute("aria-controls", volumePanel.id);
    mute.setAttribute("aria-expanded", "false");
    const preview = add(doc.body, "div", "seekPreview");
    preview.hidden = true;
    const rate = button(bar, "rate", "播放速度（单箭头 0.01×，双箭头或 ↑ ↓ 0.1×，0 复位）", () => menu(speeds));
    const size = button(bar, "size", "尺寸与控制栏背景", () => menu(sizes));
    icon(size, "size", size.title);
    icon(button(bar, "close", "关闭", close), "close", "关闭窗口 (Esc)");

    const speeds = add(doc.body, "div", "speeds");
    const sizes = add(doc.body, "div", "sizes");
    for (const [box, trigger] of [[speeds, rate], [sizes, size]]) {
      box.className = "menu";
      box.hidden = true;
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", trigger.title);
      trigger.setAttribute("aria-controls", box.id);
      trigger.setAttribute("aria-expanded", "false");
    }
    // 未打开菜单时只需要底栏，避免为每次观看创建整套预设、图标和滑块。
    let presets, updateStepper, opacity, opacityValue;
    bar.style.setProperty("--opacity", String(settings.barOpacity));
    function populatePresets() {
      const buttons = settings.speedPresets.map(r => {
        const b = doc.createElement("button");
        b.type = "button";
        b.dataset.rate = String(r);
        b.textContent = r + "×";
        b.setAttribute("aria-label", "播放速度 " + r + "×");
        return b;
      });
      presets.replaceChildren(...buttons);
    }
    function buildSpeeds() {
      presets = add(speeds, "div", "presets");
      populatePresets();
      presets.addEventListener("click", event => {
        const target = event.target.closest("[data-rate]");
        if (target) speed(Number(target.dataset.rate));
      }, { signal });
      updateStepper = globalThis.createLevitateSpeedControl(add(speeds, "div"), speed, signal);
    }
    function buildSizes() {
      for (const w of WIDTHS) {
        button(sizes, "", "宽度 " + w + " 像素", () => resize(w), w + " px");
      }
      const appearance = add(sizes, "div", "appearance");
      const opacityLabel = add(appearance, "label", "", "控制栏背景不透明度");
      opacityValue = add(appearance, "output", "opacityValue");
      opacity = add(appearance, "input", "barOpacity");
      opacity.type = "range";
      opacity.min = "0";
      opacity.max = "1";
      opacity.step = "0.01";
      opacityLabel.htmlFor = opacity.id;
      opacityValue.setAttribute("for", opacity.id);
      opacity.valueAsNumber = settings.barOpacity;
      previewOpacity();
      opacity.addEventListener("input", previewOpacity, { signal });
      opacity.addEventListener("change", event => {
        const value = opacity.valueAsNumber;
        if (!event.isTrusted || !Number.isFinite(value) || value < 0 || value > 1) return;
        pendingOpacity = value;
        win.clearTimeout(opacityTimer);
        opacityTimer = win.setTimeout(saveOpacity, 200);
      }, { signal });
    }
    function previewOpacity() {
      const value = opacity.valueAsNumber;
      bar.style.setProperty("--opacity", String(value));
      opacityValue.textContent = Math.round(value * 100) + "%";
      opacity.setAttribute("aria-valuetext", opacityValue.textContent);
    }
    // 拖动时只更新当前窗口。合并连续按键产生的 change，关窗时立即保存最后的值。
    let opacityTimer, pendingOpacity;
    async function saveOpacity() {
      if (pendingOpacity === undefined || !chrome.runtime?.id) return;
      const barOpacity = pendingOpacity;
      pendingOpacity = undefined;
      try {
        await chrome.storage.sync.set({ barOpacity });
      } catch {
        flash("当前窗口已调整，未能保存到设置");
      }
    }
    let settingsRequest = 0;
    async function syncSettings(updates, area) {
      if (area !== "sync" || signal.aborted) return;
      const request = ++settingsRequest;
      const fresh = await chrome.runtime.sendMessage({ type: "read-settings" }).catch(() => null);
      if (!fresh || signal.aborted || request !== settingsRequest) return;
      const presetsChanged = fresh.speedPresets.join() !== settings.speedPresets.join();
      const followChanged = fresh.followNext !== settings.followNext;
      const hidingChanged = fresh.autoHideMs !== settings.autoHideMs || fresh.minimalBar !== settings.minimalBar;
      Object.assign(settings, fresh);
      if (presets && presetsChanged) {
        populatePresets();
        updateSpeed();
      }
      if (followChanged && hooks.resize) send("follow-next", settings.followNext);
      if (!opacity) {
        bar.style.setProperty("--opacity", String(settings.barOpacity));
      } else if (pendingOpacity === undefined && !opacity.matches(":active") && fresh.barOpacity !== opacity.valueAsNumber) {
        opacity.valueAsNumber = fresh.barOpacity;
        previewOpacity();
        show();
      }
      if (hidingChanged) {
        win.clearTimeout(hideTimer);
        hideTimer = null;
        show();
        if (minimal() && !bar.matches(":hover")) hide();
      }
    }
    chrome.storage.onChanged.addListener(syncSettings);

    let hideTimer = null, hideAt = 0, hintTimer, resizeTimer, releaseTimer;
    let dragging = false, keyboardFocus = false;
    let failed = false;
    function flash(message, duration = 1350) {
      if (failed || signal.aborted) return;
      win.clearTimeout(hintTimer);
      notice.textContent = message;
      notice.hidden = false;
      if (duration) hintTimer = win.setTimeout(() => { notice.hidden = true; }, duration);
    }
    function fail(message) {
      if (failed || signal.aborted) return;
      cancelGesture();
      flash(message, 0);
      failed = true;
      hintTimer = win.setTimeout(close, 2600);
    }
    function minimal() { return settings.minimalBar && !!settings.autoHideMs; }
    function hide() {
      if (dragging || !settings.autoHideMs || !speeds.hidden || !sizes.hidden || !volumePanel.hidden) return;
      if (keyboardFocus && bar.contains(doc.activeElement)) return;
      preview.hidden = true;
      doc.body.classList.add("quiet");
    }
    function hideWhenIdle() {
      hideTimer = null;
      if (signal.aborted || dragging || !speeds.hidden || !sizes.hidden) return;
      const remaining = hideAt - performance.now();
      if (remaining > 0) hideTimer = win.setTimeout(hideWhenIdle, Math.ceil(remaining));
      else hide();
    }
    function show() {
      if (signal.aborted) return;
      if (doc.body.classList.contains("quiet")) {
        doc.body.classList.remove("quiet");
        update(true);
      }
      if (!settings.autoHideMs || dragging || !speeds.hidden || !sizes.hidden) return;
      hideAt = performance.now() + settings.autoHideMs;
      if (hideTimer === null) hideTimer = win.setTimeout(hideWhenIdle, settings.autoHideMs);
    }
    function menu(which) {
      const opening = which?.hidden;
      speeds.hidden = !(opening && which === speeds);
      sizes.hidden = !(opening && which === sizes);
      if (!speeds.hidden) {
        if (!updateStepper) buildSpeeds();
        updateSpeed();
      }
      if (!sizes.hidden && !opacity) buildSizes();
      rate.setAttribute("aria-expanded", String(!speeds.hidden));
      size.setAttribute("aria-expanded", String(!sizes.hidden));
      hideVolume();
      preview.hidden = true;
      show();
    }
    function togglePlay() {
      send("play");
      if (!minimal()) show();
    }
    function toggleMute() { send("mute"); }
    async function fullscreen() {
      try {
        if (doc.fullscreenElement) await doc.exitFullscreen();
        else await doc.documentElement.requestFullscreen();
      } catch { flash("当前窗口暂时无法全屏"); }
    }
    function updateSpeed() {
      const value = Number(video.playbackRate.toFixed(2));
      if (rate.textContent !== value + "×") rate.textContent = value + "×";
      if (speeds.hidden) return;
      updateStepper(value);
      for (const b of presets.children) {
        b.setAttribute("aria-pressed", String(Number(b.dataset.rate) === value));
      }
    }
    function speed(value) {
      // 五键行保持展开，方便连续调节。选择预设或按 0 时收起。
      if (typeof value === "number") menu();
      send("speed", value);
    }
    function resize(width) {
      menu();
      const { w, h } = dimensions(video, width, settings.lockRatio, win.screen);
      if (hooks.resize) {
        hooks.resize(w, h).catch(() => flash("请拖动窗口边缘调整大小"));
        return { resized: true };
      }
      const extraWidth = Math.max(0, win.outerWidth - win.innerWidth);
      const extraHeight = Math.max(0, win.outerHeight - win.innerHeight);
      try {
        win.resizeTo(w + extraWidth, h + extraHeight);
        win.clearTimeout(resizeTimer);
        resizeTimer = win.setTimeout(() => {
          if (Math.abs(canvas.clientWidth - w) > 10 || Math.abs(canvas.clientHeight - h) > 10) {
            flash("尺寸受限，可拖动窗口边缘调整");
          }
        }, 350);
        return { resized: true };
      } catch {
        flash("请拖动窗口边缘调整大小");
        return { error: "resize" };
      }
    }
    function cycle() {
      const width = canvas.clientWidth;
      return resize(WIDTHS.find(w => w > width + 8) || WIDTHS[0]);
    }

    // 直播只在确有可回看的范围时允许操作；点播也避免跳进不可定位的区间。
    function bounds() {
      return hooks.resize ? video.range : seekBounds(video);
    }
    function jump(target) { send("seek", target); }
    function position() {
      const range = bounds();
      return range ? range.start + (range.end - range.start) * seek.valueAsNumber / 10000 : video.currentTime;
    }
    function updateProgress() {
      const range = bounds();
      const live = video.duration === Infinity;
      const t = dragging ? position() : video.currentTime;
      if (!dragging) {
        seek.toggleAttribute("disabled", !range);
        const fraction = range ? (t - range.start) / (range.end - range.start) : t / video.duration;
        const pct = Number.isFinite(fraction) ? Math.max(0, Math.min(10000, Math.round(10000 * fraction))) : 0;
        if (seek.valueAsNumber !== pct) seek.valueAsNumber = pct;
      }
      const fill = seek.valueAsNumber / 100 + "%";
      if (seek.style.getPropertyValue("--fill") !== fill) seek.style.setProperty("--fill", fill);
      const currentText = live ? (range && range.end - t > 3 ? "−" + clock(range.end - t) : "直播") : clock(t);
      const totalText = live ? "" : " / " + clock(video.duration);
      if (elapsed.textContent !== currentText || total.textContent !== totalText) {
        elapsed.textContent = currentText;
        total.textContent = totalText;
        time.classList.toggle("live", live);
        seek.setAttribute("aria-valuetext", currentText + totalText);
      }
    }
    function updateButtons() {
      const paused = video.paused || video.ended;
      const muted = video.muted || video.volume === 0;
      icon(play, paused ? "play" : "pause", paused ? "播放 (空格)" : "暂停 (空格)");
      icon(mute, muted ? "silent" : "sound", muted ? "取消静音 (M)" : "静音 (M)");
      const percent = muted ? 0 : Math.round(video.volume * 100);
      if ((!volumeText.textContent || volume.valueAsNumber !== percent) && volumeFrame == null && !volume.matches(":active")) {
        volume.valueAsNumber = percent;
        updateVolumeText();
      }
    }
    let volumeTimer, volumeFrame;
    function updateVolumeText() {
      const label = volume.value + "%";
      if (label !== volumeText.textContent) {
        volumeText.textContent = label;
        volume.setAttribute("aria-valuetext", label);
      }
    }
    function showVolume() {
      if (!speeds.hidden || !sizes.hidden) return;
      win.clearTimeout(volumeTimer);
      volumePanel.hidden = false;
      mute.setAttribute("aria-expanded", "true");
      preview.hidden = true;
      show();
    }
    function hideVolume() {
      win.clearTimeout(volumeTimer);
      volumePanel.hidden = true;
      mute.setAttribute("aria-expanded", "false");
    }
    function laterHideVolume() {
      win.clearTimeout(volumeTimer);
      volumeTimer = win.setTimeout(() => {
        if (volume.matches(":active") || (keyboardFocus && volumeWrap.contains(doc.activeElement))) return;
        hideVolume();
        show();
      }, 240);
    }
    volumeWrap.addEventListener("pointerenter", showVolume, { signal });
    volumeWrap.addEventListener("pointerleave", laterHideVolume, { signal });
    volumeWrap.addEventListener("focusin", showVolume, { signal });
    volumeWrap.addEventListener("focusout", laterHideVolume, { signal });
    volume.addEventListener("input", () => {
      updateVolumeText();
      if (volumeFrame == null) volumeFrame = win.requestAnimationFrame(() => {
        volumeFrame = null;
        send("volume", volume.valueAsNumber);
      });
    }, { signal });
    volume.addEventListener("change", () => {
      if (volumeFrame != null) {
        win.cancelAnimationFrame(volumeFrame);
        volumeFrame = null;
        send("volume", volume.valueAsNumber);
      }
      if (!volumeWrap.matches(":hover")) laterHideVolume();
    }, { signal });
    seek.addEventListener("pointermove", event => {
      const range = bounds();
      if (!range || !speeds.hidden || !sizes.hidden) return;
      const rect = seek.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
      const t = range.start + fraction * (range.end - range.start);
      const text = video.duration === Infinity ? "−" + clock(range.end - t) : clock(t);
      if (preview.textContent !== text) preview.textContent = text;
      preview.style.left = Math.max(38, Math.min(win.innerWidth - 38, event.clientX)) + "px";
      preview.hidden = false;
    }, { signal });
    seek.addEventListener("pointerleave", () => { preview.hidden = true; }, { signal });
    function endDrag() {
      win.clearTimeout(releaseTimer);
      dragging = false;
      updateProgress();
      show();
    }
    seek.addEventListener("pointerdown", () => {
      win.clearTimeout(releaseTimer);
      dragging = true;
      show();
    }, { signal });
    seek.addEventListener("input", () => { dragging = true; updateProgress(); }, { signal });
    seek.addEventListener("change", () => { jump(position()); endDrag(); }, { signal });
    seek.addEventListener("pointercancel", endDrag, { signal });
    // 拖到滑块外松手或原地点击，不一定产生 change。让原生 change 先读取最终值。
    win.addEventListener("pointerup", () => {
      if (dragging) releaseTimer = win.setTimeout(endDrag, 0);
    }, { signal });
    win.addEventListener("blur", () => {
      keyboardFocus = false;
      if (dragging) endDrag();
      if (!speeds.hidden || !sizes.hidden || !volumePanel.hidden) menu();
      if (minimal()) hide();
    }, { signal });

    const cancelGesture = bindLevitateGestures(win, canvas, rate, {
      send, toggle: togglePlay, fullscreen,
      playing: () => !video.paused && !video.ended,
      dismiss(pointer) {
        if (!speeds.hidden || !sizes.hidden || !volumePanel.hidden) { menu(); return true; }
        if (pointer === "touch" && doc.body.classList.contains("quiet")) { show(); return true; }
        return false;
      },
    }, signal);
    doc.addEventListener("pointerdown", event => {
      keyboardFocus = false;
      if (event.target === canvas || rate.contains(event.target) || size.contains(event.target) ||
          volumeWrap.contains(event.target)) return;
      if (!speeds.contains(event.target) && !sizes.contains(event.target)) menu();
    }, { signal });
    doc.addEventListener("pointermove", event => {
      if (!minimal() || event.clientY >= win.innerHeight - Math.min(58, win.innerHeight * .35) ||
          dragging || bar.contains(event.target)) show();
    }, { signal });
    doc.documentElement.addEventListener("pointerleave", () => {
      preview.hidden = true;
      if (minimal() && !dragging && !volume.matches(":active") && !opacity?.matches(":active")) {
        hideVolume();
        if (!keyboardFocus) menu();
        hide();
      }
    }, { signal });
    doc.addEventListener("focusin", show, { signal });
    doc.addEventListener("keydown", e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.code === "Tab") { keyboardFocus = true; show(); return; }
      if ((e.target === opacity || e.target === volume) && e.code.startsWith("Arrow")) return;
      if (e.code === "Space" && keyboardFocus && e.target.tagName === "BUTTON") return;
      if (e.code === "Escape") {
        if (!speeds.hidden || !sizes.hidden || !volumePanel.hidden) menu();
        else if (doc.fullscreenElement) fullscreen();
        else close();
      } else if (e.code === "Space") { if (!e.repeat) togglePlay(); }
      else if (e.code === "ArrowLeft") send("skip", -10);
      else if (e.code === "ArrowRight") send("skip", 10);
      else if (e.code === "ArrowUp") speed(e.shiftKey ? "speed-fine-up" : "speed-up");
      else if (e.code === "ArrowDown") speed(e.shiftKey ? "speed-fine-down" : "speed-down");
      else if (e.code === "KeyR") { if (!e.repeat) send("replay"); }
      else if (e.code === "KeyF") { if (!e.repeat) fullscreen(); }
      else if (e.key === "0") speed(1);
      else if (e.key.toLowerCase() === "m") { if (!e.repeat) toggleMute(); }
      else return;
      e.preventDefault();
      if (!minimal()) show();
    }, { signal });
    signal.addEventListener("abort", () => {
      if (chrome.runtime?.id) chrome.storage.onChanged.removeListener(syncSettings);
      win.clearTimeout(volumeTimer);
      if (volumeFrame != null) win.cancelAnimationFrame(volumeFrame);
      win.clearTimeout(opacityTimer);
      saveOpacity();
      win.clearTimeout(hideTimer);
      win.clearTimeout(hintTimer);
      win.clearTimeout(resizeTimer);
      win.clearTimeout(releaseTimer);
    }, { once: true });

    function update(rateChanged) {
      updateLoading();
      if (doc.body.classList.contains("quiet") || doc.hidden) return;
      updateProgress();
      updateButtons();
      if (rateChanged) updateSpeed();
    }
    function sourceChanged(next) {
      cancelGesture(false);
      if (volumeFrame != null) win.cancelAnimationFrame(volumeFrame);
      volumeFrame = null;
      dragging = false;
      win.clearTimeout(releaseTimer);
      preview.hidden = true;
      displayCaption("");
      if (next) {
        video = next;
        update(true);
      }
    }
    doc.addEventListener("visibilitychange", () => { if (!doc.hidden) update(true); }, { signal });
    update(true);
    if (minimal()) hide();
    else show();
    return { canvas, cycle, flash, fail, displayCaption, update, sourceChanged };
  }

  globalThis.createLevitateControls = controls;
})();
