// 命令在真实的 video 上执行。浮窗只发送操作，不使用可能已经过时的时间、音量或倍速。
(() => {
  if (globalThis.createLevitatePlayback) return;

  function seekTarget(video, target) {
    const ranges = video.seekable;
    if (!ranges.length || !Number.isFinite(target)) return null;
    const first = video.duration === Infinity ? ranges.length - 1 : 0;
    let previous = ranges.start(first);
    for (let i = first; i < ranges.length; ++i) {
      const start = ranges.start(i), end = ranges.end(i);
      if (target < start) return target - previous < start - target ? previous : start;
      if (target <= end) return target;
      previous = end;
    }
    return previous;
  }

  globalThis.createLevitatePlayback = (video, hooks, flash, signal) => {
    let temporary, timer, lastTarget, audible = video.volume || 0.5;
    function cancelTemporary(complete = false) {
      const previous = temporary;
      if (!previous) return;
      temporary = null;
      clearTimeout(timer);
      // 网站或用户中途改速时，保留新选择。
      if (video.playbackRate !== previous.rate) return;
      try {
        video.playbackRate = previous.before;
        if (previous.wasPaused && (complete || signal.aborted)) video.pause();
      } catch { return; }
      if (complete) flash("回听结束 · " + previous.before + "×");
    }
    function checkReplay() {
      if (temporary?.kind !== "replay" || video.seeking || temporary.starting) return;
      clearTimeout(timer);
      const left = temporary.end - video.currentTime;
      if (left <= 0.03) cancelTemporary(true);
      else if (!video.paused && video.readyState >= 2) {
        timer = setTimeout(checkReplay, Math.max(60, Math.min(1000, left * 1000)));
      }
    }
    function replay() {
      if (temporary?.kind === "replay") return cancelTemporary(true);
      cancelTemporary();
      const end = video.currentTime;
      const start = seekTarget(video, end - 8);
      if (start == null || end - start < 0.2 || video.seeking) return flash("当前没有可回听的片段");
      const state = { kind: "replay", rate: 1, before: video.playbackRate, wasPaused: video.paused,
        starting: true, end, start };
      temporary = state;
      try {
        video.playbackRate = 1;
        video.currentTime = start;
        if (state.wasPaused) video.play().catch(() => {
          if (temporary !== state) return;
          cancelTemporary();
          flash("请播放后再回听");
        });
        flash("原速回听 " + Math.round(end - start) + " 秒");
      } catch {
        cancelTemporary();
        flash("播放器暂时无法回听");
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
      cancelTemporary();
      const before = video.playbackRate;
      if (before >= 4) return flash("已是最高倍速");
      const rate = Math.min(4, Math.max(2, Math.round(before * 150) / 100));
      temporary = { kind: "hold", before, rate };
      try {
        video.playbackRate = rate;
        flash("临时加速 " + rate + "×");
      } catch {
        cancelTemporary();
        flash("播放器不支持临时加速");
      }
    }
    function seek(value, relative) {
      cancelTemporary();
      const base = video.seeking && lastTarget != null ? lastTarget : video.currentTime;
      const target = seekTarget(video, relative ? base + value : value);
      if (target == null) return flash("此视频暂时不能跳转");
      try {
        video.currentTime = target;
        lastTarget = target;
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
        if (video.paused || video.ended) video.play().catch(() => flash("请在原网页点击播放"));
        else video.pause();
      } else if (type === "speed") {
        cancelTemporary();
        const result = hooks.setSpeed(video, value);
        if (result.error) flash("播放器不支持这个倍速");
        else if (value === "speed-toggle" && !result.previous) flash("请先选择一个倍速");
        else flash("播放速度 " + result.rate + "×");
      } else if (type === "mute" || type === "volume" || type === "volume-step") volume(type, value);
      else if (type === "seek" || type === "skip") seek(value, type === "skip");
      else if (type === "replay") replay();
      else if (type === "hold") hold(value);
    }

    for (const type of ["pause", "ended", "emptied", "error"]) {
      video.addEventListener(type, () => cancelTemporary(), { signal });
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
