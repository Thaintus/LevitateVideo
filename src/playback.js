// 命令在真实的 video 上执行。浮窗只发送操作，不使用可能已经过时的时间、音量或倍速。
(() => {
  if (globalThis.createLevitatePlayback) return;

  function seekTarget(video, target, step = 0) {
    const ranges = video.seekable;
    if (!ranges.length || !Number.isFinite(target)) return null;
    const first = video.duration === Infinity ? ranges.length - 1 : 0;
    let previous = ranges.start(first);
    for (let i = first; i < ranges.length; ++i) {
      const start = ranges.start(i), end = ranges.end(i);
      if (target < start) {
        // 在区间空隙中按方向跳转，避免反复按快进或快退仍卡在同一端点。
        if (step) return step > 0 ? start : previous;
        return target - previous < start - target ? previous : start;
      }
      if (target <= end) return target;
      previous = end;
    }
    return previous;
  }

  // 回听需要连续片段。MSE 可定位的总区间内仍可能有未缓存的空洞，手动跳转不受此限制。
  function replayStart(video, end) {
    const seekable = video.seekable;
    if (!seekable.length) return null;
    let start = end - 8;
    // 普通 HTTP 点播能按需读取未缓存的片段，跳转后仍应尽量回听完整的 8 秒。
    const stream = video.duration === Infinity || video.srcObject || video.currentSrc?.startsWith("blob:");
    for (const ranges of [seekable, stream ? video.buffered : null]) {
      if (!ranges?.length) continue;
      let i = ranges.length - 1;
      while (i >= 0 && ranges.start(i) > end) --i;
      if (i < 0 || ranges.end(i) < end - .1) return null;
      start = Math.max(start, ranges.start(i));
    }
    return start;
  }

  globalThis.createLevitatePlayback = (video, hooks, flash, signal) => {
    let temporary, timer, lastTarget, audible = video.volume || 0.5;
    function cancelTemporary(restorePause = true) {
      const previous = temporary;
      if (!previous) return;
      temporary = null;
      clearTimeout(timer);
      try {
        if (restorePause && previous.wasPaused && !video.paused) video.pause();
        // 网站或用户中途改速时，保留新选择。
        if (video.playbackRate === previous.rate) video.playbackRate = previous.before;
      } catch { return; }
    }
    function finishReplay() {
      cancelTemporary();
      flash("回听结束 · " + video.playbackRate + "×");
    }
    function failReplay(state, message) {
      if (temporary !== state) return;
      cancelTemporary();
      // play() 被拒绝时撤回这次跳转，但不能覆盖后续的手动定位。
      if (video.isConnected && !video.error && Math.abs(video.currentTime - state.start) < 0.4) {
        try { video.currentTime = state.end; } catch { /* 播放器已不允许跳转 */ }
      }
      flash(message);
    }
    function checkReplay() {
      if (temporary?.kind !== "replay" || video.seeking || temporary.starting) return;
      clearTimeout(timer);
      const left = temporary.end - video.currentTime;
      if (left <= 0.03) finishReplay();
      else if (!video.paused && video.readyState >= 3) {
        timer = setTimeout(checkReplay, Math.max(60, Math.min(1000, left * 1000)));
      }
    }
    function replay() {
      if (temporary?.kind === "replay") return finishReplay();
      cancelTemporary();
      const end = video.currentTime;
      const start = replayStart(video, end);
      if (start == null || end - start < 0.2 || video.seeking) return flash("当前没有可回听的片段");
      const state = { kind: "replay", rate: 1, before: video.playbackRate, wasPaused: video.paused,
        starting: true, end, start };
      temporary = state;
      lastTarget = null;
      try {
        video.playbackRate = 1;
        video.currentTime = start;
        if (state.wasPaused) video.play().catch(() => failReplay(state, "请播放后再回听"));
        flash("原速回听 " + Number((end - start).toFixed(1)) + " 秒");
      } catch {
        failReplay(state, "播放器暂时无法回听");
      }
    }
    function hold(on) {
      if (!on) {
        if (temporary?.kind === "hold") {
          cancelTemporary();
          flash("播放速度 " + Number(video.playbackRate.toFixed(2)) + "×");
        }
        return;
      }
      if (video.paused || video.ended || temporary?.kind === "hold") return;
      const wasPaused = temporary?.wasPaused;
      cancelTemporary(false);
      const before = video.playbackRate;
      if (before >= 4) {
        if (wasPaused) video.pause();
        return flash("已是最高倍速");
      }
      const rate = Math.min(4, Math.max(2, Math.round(before * 150) / 100));
      temporary = { kind: "hold", before, rate, wasPaused };
      try {
        video.playbackRate = rate;
        flash("临时加速 " + rate + "×");
      } catch {
        cancelTemporary();
        flash("播放器不支持临时加速");
      }
    }
    function seek(type, value) {
      const relative = type === "skip", live = type === "go-live";
      if (live && video.duration !== Infinity) return flash("当前不是直播");
      cancelTemporary();
      const base = video.seeking && lastTarget != null ? lastTarget : video.currentTime;
      const range = video.duration === Infinity ? globalThis.levitateVideoTools.seekBounds(video) : null;
      let target = live ? range?.end : relative ? seekTarget(video, base + value, value) : seekTarget(video, value);
      if (target == null) return flash(live ? "直播暂时不能跳转" : "此视频暂时不能跳转");
      // MediaSource 的区间终点可能还没有可解码帧。拖到最右和快进到末尾也要落在区间内。
      if (range && target >= range.end) target = Math.max(range.start, range.end - .25);
      if (live && !video.seeking && base >= target && base <= range.end) return flash("已在直播位置");
      // 直播回看范围会向前移动，按后退时不能跳到更晚的位置。
      if (relative && (target - base) * value <= 0) return flash(value > 0 ? "已到末尾" : "已到可回看起点");
      try {
        video.currentTime = target;
        lastTarget = target;
        if (live) flash("已回到直播");
        if (relative) flash((value > 0 ? "快进 " : "快退 ") + Math.round(Math.abs(target - base)) + " 秒");
      } catch { flash("播放器暂时不能跳转"); }
    }
    function volume(type, value) {
      try {
        if (type === "mute") {
          if (video.volume === 0 || video.muted) {
            if (video.volume === 0) video.volume = audible;
            video.muted = false;
          } else video.muted = true;
        } else {
          if (!Number.isFinite(value)) return;
          const percent = type === "volume-step" ? (video.muted ? 0 : Math.round(video.volume * 100)) + value : value;
          video.volume = Math.min(100, Math.max(0, Math.round(percent))) / 100;
          video.muted = video.volume === 0;
        }
        if (video.volume > 0) audible = video.volume;
        flash(video.muted ? "已静音" : "音量 " + Math.round(video.volume * 100) + "%");
      } catch { flash("此网站不允许调整音量"); }
    }
    function command(type, value) {
      if (signal.aborted) return;
      if (type === "hold" && !value) return hold(false);
      if (!video.isConnected || video.mediaKeys || video.error) return;
      if (type === "play") {
        cancelTemporary(false);
        if (video.paused || video.ended) video.play().catch(() => flash("请在原网页点击播放"));
        else video.pause();
      } else if (type === "speed") {
        const displayed = video.playbackRate;
        cancelTemporary();
        const result = hooks.setSpeed(video, value, displayed);
        if (result.error) flash("播放器不支持这个倍速");
        else if (value === "speed-toggle" && !result.previous) flash("请先选择一个倍速");
        else flash("播放速度 " + result.rate + "×");
      } else if (type === "mute" || type === "volume" || type === "volume-step") volume(type, value);
      else if (type === "seek" || type === "skip" || type === "go-live") seek(type, value);
      else if (type === "replay") replay();
      else if (type === "hold") hold(value);
    }

    for (const type of ["pause", "ended", "emptied", "error"]) {
      video.addEventListener(type, () => {
        // 用户可能已经开始下一次回听，忽略上一次操作迟到的暂停通知。
        if (type === "pause" && !video.paused) return;
        cancelTemporary(false);
      }, { signal });
    }
    video.addEventListener("ratechange", () => {
      if (temporary && video.playbackRate !== temporary.rate) cancelTemporary();
    }, { signal });
    video.addEventListener("seeking", () => {
      if (temporary?.kind === "replay" && temporary.starting &&
          Math.abs(video.currentTime - temporary.start) < 0.4) return;
      cancelTemporary();
    }, { signal });
    video.addEventListener("seeked", () => {
      if (video.seeking) return;
      lastTarget = null;
      if (temporary?.kind === "replay") temporary.starting = false;
      checkReplay();
    }, { signal });
    video.addEventListener("timeupdate", checkReplay, { signal });
    video.addEventListener("playing", checkReplay, { signal });
    signal.addEventListener("abort", () => cancelTemporary(), { once: true });
    return { command, cancelTemporary, get temporary() { return !!temporary; } };
  };
})();
