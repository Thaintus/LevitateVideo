// 两种窗口共用的视频尺寸、时间和跳转范围。
(() => {
  if (globalThis.levitateVideoTools) return;
  function clock(time) {
    if (!Number.isFinite(time)) return "0:00";
    const seconds = Math.floor(Math.max(0, time));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor(seconds / 60) % 60;
    const pad = n => String(n).padStart(2, "0");
    return (h ? h + ":" + pad(m) : m) + ":" + pad(seconds % 60);
  }

  function dimensions(video, width, lockRatio, screen) {
    const ratio = (lockRatio && video.videoWidth && video.videoHeight)
      ? video.videoWidth / video.videoHeight : 16 / 9;
    const maxHeight = Math.max(128, screen.availHeight - 110);
    const w = Math.max(220, Math.min(width, screen.availWidth - 24, Math.round(maxHeight * ratio)));
    return { w, h: Math.max(120, Math.min(maxHeight, Math.round(w / ratio))) };
  }

  // 进度条只需可跳转的首尾。跳到分段空隙时由真实播放器一侧选择最近的可用位置。
  function seekBounds(video) {
    const ranges = video.seekable;
    if (!ranges.length) return null;
    const last = ranges.length - 1;
    const start = ranges.start(video.duration === Infinity ? last : 0), end = ranges.end(last);
    return Number.isFinite(end) && end > start ? { start, end } : null;
  }

  // 无音轨的后台直播可能在断流后继续走时，甚至仍报告有充足数据。给音视频时间差留出余量。
  function pastLiveEdge(video, range) {
    if (video.duration !== Infinity) return false;
    const end = (range === undefined ? seekBounds(video) : range)?.end;
    return end != null && video.currentTime > end + .5;
  }

  // 定时取帧最多等 200 毫秒。到达上限时，优先让视频回调唤醒稀疏画面。
  const MAX_FRAME_INTERVAL = 200;
  // 后台视频帧计数会成批更新。按一段时间内实际播放的帧数估算间隔，避免逐帧猜测。
  function frameInterval(video) {
    let at = -Infinity, frames = 0, interval = 15;
    return (now, stalled = false) => {
      const elapsed = now - at;
      if (!stalled && elapsed < 650) return interval;
      const count = video.getVideoPlaybackQuality?.().totalVideoFrames;
      if (elapsed < 2000 && count > frames) {
        const sample = elapsed / (count - frames);
        // 小幅波动平滑处理，倍速或片源变化则直接跟随。
        const next = Math.abs(sample - interval) < interval * .35 ? (2 * interval + sample) / 3 : sample;
        interval = Math.max(15, Math.min(MAX_FRAME_INTERVAL, next));
      } else if (elapsed >= 2000 || !count || count < frames) {
        interval = 15;
      } else if (!document.hidden) {
        // 可见视频一段时间没有新帧，常见于幻灯片。后台计数可能停住，沿用上次估值。
        interval = MAX_FRAME_INTERVAL;
      }
      at = now;
      frames = count;
      return interval;
    };
  }

  globalThis.levitateVideoTools = { dimensions, clock, seekBounds, pastLiveEdge, frameInterval, MAX_FRAME_INTERVAL };
})();
