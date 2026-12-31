// 只处理浮窗内的用户输入。单击等候第二次按下，双击和长按不会先触发暂停。
(() => {
  if (globalThis.bindLevitateGestures) return;

  globalThis.bindLevitateGestures = (win, canvas, rate, actions, signal) => {
    const doc = win.document;
    let down, click, holdTimer, clickTimer;
    function clearClick() {
      win.clearTimeout(clickTimer);
      click = null;
    }
    function cancel(release = true) {
      clearClick();
      win.clearTimeout(holdTimer);
      const active = down;
      down = null;
      if (release && active?.held) actions.send("hold", false);
      if (active && canvas.hasPointerCapture(active.id)) canvas.releasePointerCapture(active.id);
    }
    canvas.addEventListener("pointerdown", event => {
      if (!event.isPrimary || event.button !== 0 || down) return;
      if (actions.dismiss(event.pointerType)) return clearClick();
      const x = event.clientX, y = event.clientY;
      const region = x < win.innerWidth * .30 ? -1 : x > win.innerWidth * .70 ? 1 : 0;
      const double = click && click.region === region && Math.hypot(x - click.x, y - click.y) <= 40;
      clearClick();
      down = { id: event.pointerId, x, y, region, double };
      canvas.setPointerCapture(event.pointerId);
      if (!double && actions.playing()) {
        holdTimer = win.setTimeout(() => {
          if (!down || signal.aborted) return;
          down.held = true;
          actions.send("hold", true);
        }, 420);
      }
    }, { signal });
    canvas.addEventListener("pointermove", event => {
      if (down?.id !== event.pointerId || down.held) return;
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10) cancel();
    }, { signal });
    canvas.addEventListener("pointerup", event => {
      if (down?.id !== event.pointerId) return;
      const active = down;
      cancel();
      if (active.held) return;
      if (active.double) {
        if (active.region) actions.send("skip", active.region * 10);
        else actions.fullscreen();
        return;
      }
      click = active;
      clickTimer = win.setTimeout(() => {
        click = null;
        if (!signal.aborted) actions.toggle();
      }, 260);
    }, { signal });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      canvas.addEventListener(type, event => { if (down?.id === event.pointerId) cancel(); }, { signal });
    }
    canvas.addEventListener("contextmenu", event => {
      if (down?.held || event.pointerType === "touch") event.preventDefault();
    }, { signal });
    win.addEventListener("blur", () => cancel(), { signal });
    doc.addEventListener("visibilitychange", () => { if (doc.hidden) cancel(); }, { signal });
    signal.addEventListener("abort", () => cancel(false), { once: true });

    // 合并触控板的微小增量。不要拦截浏览器缩放、菜单滚动或滑块操作。
    let delta = 0, lastTime = -Infinity, lastMode;
    doc.addEventListener("wheel", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || !event.isTrusted ||
          event.target.closest(".menu, #volumePanel, #seek")) return;
      const amount = event.deltaY || (event.shiftKey ? event.deltaX : 0);
      if (!amount) return;
      event.preventDefault();
      const mode = event.shiftKey ? "fine" : rate.contains(event.target) ? "speed" : "volume";
      if (mode !== lastMode || event.timeStamp - lastTime > 180 || delta * amount < 0) delta = 0;
      lastMode = mode;
      lastTime = event.timeStamp;
      delta += event.deltaMode ? Math.sign(amount) * 36 : amount;
      if (Math.abs(delta) < 36) return;
      const up = delta < 0;
      delta = 0;
      if (mode === "volume") actions.send("volume-step", up ? 5 : -5);
      else {
        cancel();
        actions.send("speed", (mode === "fine" ? "speed-fine-" : "speed-") + (up ? "up" : "down"));
      }
    }, { signal, passive: false });
    return cancel;
  };
})();
