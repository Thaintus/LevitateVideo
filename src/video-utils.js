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

  globalThis.levitateVideoTools = { dimensions, clock, seekBounds };
})();
