// 每个可访问的文档仅有一个隔离环境实例。页面脚本不能直接发起扩展命令。
(() => {
  if (globalThis.levitate) return;

  let session = null;
  let nextId = 0, generation = 0;
  const metadata = new WeakMap();
  const targets = new Map(); // 仅保留上次查询的弱引用
  let lastTouched = null;
  let shadowVideos = [], scannedAt = -Infinity;

  function info(video) {
    let item = metadata.get(video);
    if (!item) {
      item = { id: ++nextId, ref: new WeakRef(video) };
      metadata.set(video, item);
      // loadstart 不穿过 Shadow DOM。只给已经见过的视频注册一次，不保留节点强引用。
      video.addEventListener("loadstart", onLoadStart);
    }
    return item;
  }

  function usable(video) {
    return video?.isConnected && video.ownerDocument === document && !video.error &&
      video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0;
  }

  function onLoadStart(event) {
    const item = metadata.get(event.target);
    if (event.isTrusted && item) {
      item.id = ++nextId;
      item.recalled = false;
    }
  }

  function shown(video) {
    return video.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function preview(video) {
    return video.loop && (video.muted || video.volume === 0) && lastTouched?.deref() !== video;
  }

  function score(video) {
    const r = video.getBoundingClientRect();
    const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(0, r.left));
    const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(0, r.top));
    const visible = w * h > 0 && shown(video);
    const playing = !video.paused && !video.ended;
    let points = Math.min(1e7, visible ? w * h : r.width * r.height);
    if (visible) points += 4e7;
    // 自动播放的无声循环常用作背景。保留在选择列表里，点击后仍可主动选中。
    if (preview(video)) points -= 1e7;
    else if (playing) {
      points += 4e7;
      if (!video.muted && video.volume > 0) points += 1e7;
      else if (!visible) points -= 1e7;
    }
    if (lastTouched?.deref() === video) points += 1e7;
    return points;
  }

  function collectShadow(root) {
    // 逐个访问，避免在长网页上为所有元素分配一个完整的 NodeList。
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let element;
    while ((element = walker.nextNode())) {
      if (root !== document && element instanceof HTMLVideoElement) shadowVideos.push(info(element).ref);
      const shadow = /** @type {Element} */ (element).shadowRoot;
      if (shadow) collectShadow(shadow);
    }
  }

  function findVideos(mode) {
    const videos = [...document.querySelectorAll("video")].filter(usable);
    // 刚点击的正片可能在开放的 Shadow DOM 中，快捷键首轮也要考虑它。
    const touched = lastTouched?.deref();
    if (usable(touched) && !videos.includes(touched)) videos.push(touched);
    // 面板提供完整列表。快捷键优先走普通 DOM，连续加减速时复用刚找到的组件。
    const now = performance.now();
    const deep = !videos.some(v => !v.paused && !preview(v) && shown(v));
    if (mode === "picker" || (deep && (mode !== "speed" || now - scannedAt > 1000))) {
      shadowVideos = [];
      collectShadow(document);
      scannedAt = now;
    }
    for (const ref of shadowVideos) {
      const video = ref.deref();
      if (usable(video) && !videos.includes(video)) videos.push(video);
    }
    return videos;
  }

  function inspect(mode) {
    if (session?.win?.closed) session.close();
    if (mode === "owner" && !session) return [];
    const videos = session ? [session.video] : findVideos(mode);
    targets.clear();
    return videos.map(video => {
      const { id, ref, previous } = info(video);
      targets.set(id, ref);
      return {
        id, generation, score: session ? 0 : score(video), active: !!session,
        projectionReady: !!globalThis.createLevitateProjection,
        playerReady: !!globalThis.createLevitatePlayer,
        focused: !!session?.focused,
        sessionId: session?.id || null,
        rate: video.playbackRate, previous, paused: video.paused,
        width: video.videoWidth, height: video.videoHeight,
        duration: Number.isFinite(video.duration) ? video.duration : null,
        time: Math.floor(video.currentTime || 0),
        label: (video.getAttribute("aria-label") || video.title || "").trim().slice(0, 60),
      };
    });
  }

  // 一次加载只尝试恢复一次。用户和网站的显式选择优先，恢复不会反向写入。
  function recall(video) {
    if (!usable(video) || video.srcObject || !Number.isFinite(video.duration)) return;
    const item = info(video);
    if (item.recalled) return;
    const token = item.recalled = {};
    if (video.playbackRate !== 1 || !chrome.runtime?.id) return;
    const src = video.currentSrc;
    chrome.runtime.sendMessage({ type: "read-speed" }).then(rate => {
      if (item.recalled !== token || !usable(video) || src !== video.currentSrc ||
          video.playbackRate !== 1 || session?.temporary || !Number.isFinite(rate) || rate === 1 || rate < 0.25 || rate > 4) return;
      video.playbackRate = rate;
      video.preservesPitch = true;
      item.previous = rate;
    }).catch(() => {});
  }

  // 以 0.01× 为整数单位，在原播放器上逐次累加，快速连点也不依赖浮窗回传的旧值。
  const SPEED_STEPS = {
    "speed-down": -10, "speed-fine-down": -1,
    "speed-fine-up": 1, "speed-up": 10,
  };
  function setSpeed(video, value, displayed) {
    const item = info(video);
    const before = video.playbackRate;
    let hundredths;
    if (Object.hasOwn(SPEED_STEPS, value)) {
      hundredths = Math.round(video.playbackRate * 100) + SPEED_STEPS[value];
    } else if (value === "speed-toggle") {
      // 回听中显示 1×，取消回听就可能已经恢复了原倍速，不能紧接着又切回 1×。
      const previous = before === 1 ? item.previous || 1 : before;
      hundredths = displayed === 1 ? Math.round(previous * 100) : 100;
    } else if (value === "speed-reset" || value === "speed-forget") {
      hundredths = 100;
    } else if (Number.isFinite(value)) {
      hundredths = Math.round(value * 100);
    } else {
      return { error: "speed" };
    }
    const rate = Math.max(25, Math.min(400, hundredths)) / 100;
    try {
      video.playbackRate = rate;
      video.preservesPitch = true;
    } catch {
      return { error: "speed" };
    }
    item.recalled = true;
    if (value === "speed-forget") item.previous = undefined;
    else if (rate !== 1) item.previous = rate;
    else if (before !== 1 && before >= 0.25 && before <= 4) item.previous = before;
    if (chrome.runtime?.id && rate !== 1 && before !== rate) {
      chrome.runtime.sendMessage({ type: "save-speed", rate }).catch(() => {});
    }
    return { rate, previous: item.previous };
  }

  let toast, toastTimer;
  function dismiss() {
    clearTimeout(toastTimer);
    toastTimer = null;
    toast?.remove();
    toast = null;
  }

  function notify(text, retry) {
    dismiss();
    toast = document.createElement("div");
    const label = document.createElement(retry ? "button" : "div");
    label.textContent = text;
    label.style.cssText = "all:initial;position:fixed;right:12px;top:12px;padding:9px 14px;" +
      "color:white;background:rgba(15,20,30,.92);border-radius:20px;font:600 14px system-ui;" +
      "z-index:2147483647;box-shadow:0 3px 16px #0003";
    if (retry) {
      label.setAttribute("type", "button");
      label.style.cursor = "pointer";
      label.addEventListener("click", event => {
        if (!event.isTrusted) return;
        event.stopPropagation();
        dismiss();
        return retry(event);
      });
    } else {
      label.setAttribute("role", "status");
      label.style.pointerEvents = "none";
    }
    toast.attachShadow({ mode: "closed" }).append(label);
    document.documentElement.append(toast);
    toastTimer = setTimeout(dismiss, retry ? 10000 : 1500);
    const current = toastTimer;
    return () => { if (toastTimer === current) dismiss(); };
  }

  function run(command, id, options, retrying = false) {
    if (session?.win?.closed) session.close();
    // 面板和快捷键可交错操作。即使重新打开的是同一视频，旧面板也不能关闭新会话。
    const video = session?.video || targets.get(id)?.deref();
    if (metadata.get(video)?.id !== id || (!retrying && options?.generation !== generation)) {
      return { error: "changed" };
    }
    if (command === "focus-float") {
      if (!session?.win) return { error: "inactive" };
      session.focus();
      return { focused: true };
    }
    if (command === "toggle-pip" && session) {
      session.close();
      return { closed: true };
    }
    if (command === "cycle-size") return session ? session.cycle() : { error: "inactive" };

    if (!usable(video)) return { error: "changed" };
    if (command === "toggle-pip" || command === "compatibility") {
      dismiss();
      if (video.mediaKeys) return { error: "protected" };
      if (options?.compatibility && !retrying && (!session?.id || options.sessionId !== session.id)) {
        return { error: "changed" };
      }
      const create = options?.compatibility ? globalThis.createLevitatePlayer : globalThis.createLevitateProjection;
      if (!options?.settings || !create) return { error: "changed" };
      let player;
      player = create(video, options, {
        setSpeed, recall,
        carrySpeed(from, to) {
          const item = info(to);
          item.recalled = true;
          item.previous = metadata.get(from)?.previous;
        },
        confirmPin(activate) {
          chrome.runtime.sendMessage({ type: "return-to-page" }).catch(() => {});
          return notify("点此确认置顶浮窗", event => {
            if (session === player) activate(event);
          });
        },
        focused: () => {
          if (chrome.runtime?.id) chrome.runtime.sendMessage({ type: "focused" }).catch(() => {});
        },
        closed: () => {
          if (session === player) {
            session = null;
            generation++;
          }
        },
      });
      if (player.error === "blocked" && !retrying) {
        // 仅拦截重试需要记住旧会话，避免兼容窗的长期回调保留第一段视频。
        const previous = session;
        notify("小窗被拦截，点击重试", async () => {
          if (!chrome.runtime?.id) return;
          const ok = await chrome.runtime.sendMessage({ type: "can-retry", id: previous?.id }).catch(() => false);
          if (!ok || (session && session !== previous)) return notify("浮窗已变化，请重新选择视频");
          const result = run(command, id, options, true);
          if (result.error) notify(result.error === "blocked" ? "请允许此网站弹出窗口后重试" : "请重新选择视频");
        });
      }
      if (player.error) return player;
      session?.close();
      session = player;
      generation++;
      recall(video);
      return player.ready || { opened: true };
    }
    if (!["speed-reset", "speed-toggle", "speed-forget"].includes(command) &&
        !Object.hasOwn(SPEED_STEPS, command)) return { error: "failed" };
    const displayed = video.playbackRate;
    session?.cancelTemporary?.();
    const result = setSpeed(video, command, displayed);
    if (command === "speed-forget" && !result.error) {
      return chrome.runtime.sendMessage({ type: "forget-speed" }).then(ok =>
        ok ? result : { error: "forget" }, () => ({ error: "forget" }));
    }
    if (!result.error) {
      const label = command === "speed-toggle" && !result.previous
        ? "请先选择一个倍速" : "播放速度 " + result.rate + "×";
      if (session) session.flash(label);
      else notify(label + (options?.openKey ? "  ·  " + options.openKey + " 小窗" : ""));
    }
    return result;
  }

  document.addEventListener("pointerdown", event => {
    if (!event.isTrusted) return;
    let target = event.target;
    if (target instanceof Element && target.shadowRoot) target = event.composedPath()[0];
    if (target instanceof HTMLVideoElement) lastTouched = info(target).ref;
  }, true);
  document.addEventListener("playing", event => {
    const video = event.target;
    if (!event.isTrusted || !(video instanceof HTMLVideoElement)) return;
    // 不给无声循环背景、缩略图或隐藏的预加载视频套用播放偏好。
    if (video !== session?.video) {
      if (video.loop && video.muted) return;
      const rect = video.getBoundingClientRect();
      if (rect.width < 160 || rect.height < 90 || rect.bottom <= 0 || rect.top >= innerHeight ||
          rect.left >= innerWidth || rect.right <= 0 || !shown(video)) return;
    }
    recall(video);
  }, true);
  window.addEventListener("pagehide", () => {
    session?.close();
    dismiss();
    targets.clear();
  });

  globalThis.levitate = { inspect, run };
})();
