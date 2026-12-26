// 交给浏览器选择显示器，在浮窗内按实际所在屏幕的工作区校正。副屏坐标可以为负。
(() => {
  if (globalThis.levitateLayout) return;
  const limit = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));

  async function restore(width, height, settings, privateWindow, key = "floatBounds") {
    if (!settings.rememberWindow || privateWindow) return null;
    const saved = (await chrome.storage.local.get(key).catch(() => ({})))[key];
    if (!saved || ![saved.left, saved.top, saved.width, saved.height, saved.ratio, saved.frameW, saved.frameH]
      .every(Number.isFinite)) return null;
    const same = settings.width === saved.defaultWidth && settings.lockRatio === saved.lockRatio;
    const w = limit(same ? saved.width : width + saved.frameW, 220, 7680);
    const h = limit(same && Math.abs(width / height - saved.ratio) < .025
      ? saved.height : (w - saved.frameW) * height / width + saved.frameH, 120, 7680);
    return {
      width: w, height: h,
      left: Math.round(saved.left + (saved.right ? saved.width - w : 0)),
      top: Math.round(saved.top + (saved.bottom ? saved.height - h : 0)),
    };
  }

  // 普通窗口监听用户完成移动/缩放的事件。兼容窗口复用已有巡检。
  async function watch(win, width, height, settings, signal, legacy = false) {
    const key = legacy ? "compatBounds" : "floatBounds";
    const current = legacy ? null : await chrome.windows.getCurrent();
    const privateWindow = legacy ? settings.privateWindow : current.incognito;
    const config = { defaultWidth: settings.width, lockRatio: settings.lockRatio, ratio: width / height };
    let timer, last, pending;
    if (signal.aborted) return;

    function save() {
      clearTimeout(timer);
      if (!pending || !settings.rememberWindow || privateWindow || !chrome.runtime?.id) return;
      chrome.storage.local.set({ [key]: pending }).catch(() => {});
      pending = null;
    }
    function align(value, min, max, fit) {
      if (fit) value = limit(value, min, max);
      if (!settings.snapEdges) return value;
      if (Math.abs(value - min) <= 12) return min;
      return Math.abs(value - max) <= 12 ? max : value;
    }
    function changed(box, fit = false) {
      if (signal.aborted || win.closed || win.document.fullscreenElement ||
          (box.state && box.state !== "normal") || box.width < 150 || box.height < 90) return;
      const { availLeft: x, availTop: y, availWidth: w, availHeight: h } = win.screen;
      if (!w || !h || (legacy && box.width >= w && box.height >= h)) return;
      if (!fit && last && last.left === box.left && last.top === box.top &&
          last.width === box.width && last.height === box.height) return;
      last = box;
      const width = fit ? Math.min(w, box.width) : box.width;
      const height = fit ? Math.min(h, box.height) : box.height;
      const left = align(box.left, x, x + w - width, fit);
      const top = align(box.top, y, y + h - height, fit);
      if (left !== box.left || top !== box.top || width !== box.width || height !== box.height) {
        if (legacy) {
          if (width !== win.outerWidth || height !== win.outerHeight) win.resizeTo(width, height);
          win.moveTo(left, top);
        } else chrome.windows.update(current.id, { left, top, width, height }).catch(() => {});
      }
      if (!settings.rememberWindow || privateWindow) return;
      pending = {
        ...config, left, top, width, height, right: left + width === x + w, bottom: top + height === y + h,
        frameW: Math.max(0, win.outerWidth - win.innerWidth), frameH: Math.max(0, win.outerHeight - win.innerHeight),
      };
      clearTimeout(timer);
      timer = setTimeout(save, 240);
    }
    function boundsChanged(box) {
      if (box.id === current.id) changed(box);
    }
    function readLegacy() {
      return { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight };
    }
    win.screen.addEventListener("change", () => {
      if (legacy) changed(readLegacy(), true);
      else chrome.windows.get(current.id).then(box => changed(box, true)).catch(() => {});
    }, { signal });
    signal.addEventListener("abort", () => {
      save();
      if (!legacy && chrome.runtime?.id) chrome.windows.onBoundsChanged.removeListener(boundsChanged);
    }, { once: true });
    if (!legacy) {
      chrome.windows.onBoundsChanged.addListener(boundsChanged);
      changed(current, true);
      return;
    }
    const initial = await restore(width, height, settings, privateWindow, key);
    if (signal.aborted || win.closed) return;
    // 兼容窗口可能带地址栏，等系统外框实际就绪后补足内容区。
    win.requestAnimationFrame(() => {
      if (signal.aborted || win.closed) return;
      const w = initial?.width ?? width + Math.max(0, win.outerWidth - win.innerWidth);
      const h = initial?.height ?? height + Math.max(0, win.outerHeight - win.innerHeight);
      if (w !== win.outerWidth || h !== win.outerHeight) win.resizeTo(w, h);
      if (initial) win.moveTo(initial.left, initial.top);
      win.requestAnimationFrame(() => {
        if (!signal.aborted && !win.closed) changed(readLegacy(), true);
      });
    });
    return () => { if (!win.closed) changed(readLegacy()); };
  }
  globalThis.levitateLayout = { restore, watch };
})();
