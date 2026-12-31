// 普通浮窗是会话的所有者。切换置顶时只移动画布，视频、解码器和连接一直留在原处。
(() => {
  if (globalThis.createLevitateView) return;

  function style(win, css) {
    try {
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(css);
      win.document.adoptedStyleSheets = [sheet];
    } catch {
      const element = win.document.createElement("style");
      element.textContent = css;
      win.document.head.append(element);
    }
  }

  globalThis.createLevitateView = (host, getVideo, settings, hooks, signal, close) => {
    const canvas = host.document.createElement("canvas");
    canvas.id = "picture";
    if (hooks.css) style(host, hooks.css);
    let win = host, ui, binding, back, cancelConfirm, busy = false, caption = "";

    // 原网页冻结期间不能排队操作播放器。只在真正收到休眠事件时创建提示。
    let sleep;
    function suspend() {
      if (sleep || signal.aborted) return;
      ui.cancelGesture(false);
      const doc = win.document;
      sleep = doc.createElement("dialog");
      sleep.id = "sleep";
      const label = doc.createElement("p");
      label.id = "sleepText";
      label.textContent = "原网页已休眠";
      sleep.setAttribute("aria-labelledby", label.id);
      const wake = doc.createElement("button");
      wake.id = "wake";
      wake.textContent = "切回原页唤醒";
      wake.addEventListener("click", async event => {
        if (!event.isTrusted || !sleep?.open) return;
        if (!await hooks.wake().catch(() => false)) label.textContent = "请手动切回原网页";
      });
      sleep.addEventListener("keydown", event => event.stopPropagation());
      sleep.addEventListener("cancel", close);
      sleep.append(label, wake);
      doc.body.append(sleep);
      sleep.showModal();
    }
    function resume() {
      if (!sleep || signal.aborted) return;
      sleep.close();
      sleep.remove();
      sleep = null;
      ui.update(true);
      if (getVideo().paused) ui.flash("原网页已恢复，点击画面继续播放", 2500);
    }

    function mount(target) {
      ui?.cancelGesture();
      binding?.abort();
      binding = new AbortController();
      win = target;
      ui = createLevitateControls(win, getVideo(), settings, {
        send(type, value) {
          // 休眠时仍需同步接续设置、停止已收起的菜单巡检，禁止积压播放指令。
          if (!sleep || type === "follow-next" || (type === "site" && value === "close")) hooks.send(type, value);
        },
        resize: hooks.resize, canvas, pinned: win !== host, togglePin,
      }, binding.signal, close);
      ui.displayCaption(caption);
      if (sleep) {
        sleep.close();
        win.document.body.append(sleep);
        sleep.showModal();
      }
      if (win !== host) {
        // 某些窗口不能自动最小化。保留一个可操作的返回入口，避免两处重复绘制。
        back = host.document.createElement("button");
        back.id = "returnToFloat";
        back.textContent = "已置顶 · 变回普通浮窗";
        back.addEventListener("click", togglePin, { signal: binding.signal });
        host.document.body.append(back);
        win.addEventListener("pagehide", () => {
          if (win === target && !signal.aborted) close();
        }, { signal: binding.signal });
      } else {
        back?.remove();
        back = null;
      }
      // 后台原页的定时器可能几十秒才触发一次。由当前小窗驱动换集、字幕和菜单检查。
      const monitor = target.setInterval(() => {
        if (!sleep && !ui.failed) hooks.poll();
      }, 1000);
      binding.signal.addEventListener("abort", () => target.clearInterval(monitor), { once: true });
      win.addEventListener("focus", hooks.focus, { signal: binding.signal });
    }

    async function restore() {
      const child = win;
      mount(host);
      hooks.changed();
      child.close();
      if (hooks.park) await hooks.park(false).catch(() => host.focus());
      else host.focus();
    }

    async function togglePin(event) {
      if (!event.isTrusted || busy || signal.aborted || ui.failed) return;
      cancelConfirm?.();
      cancelConfirm = null;
      const pip = (hooks.css ? window : host).documentPictureInPicture;
      if (win === host && !pip?.requestWindow) {
        return ui.flash("当前浏览器或页面不支持置顶");
      }
      if (host.document.fullscreenElement) return ui.flash("请先退出全屏再置顶");
      busy = true;
      let child;
      try {
        if (win !== host) return await restore();
        // 兼容窗是 about:blank，画中画须由原站顶层文档在用户激活期间申请。
        if (hooks.css) {
          if (window !== window.top) return ui.flash("此嵌入视频的兼容窗口无法置顶");
          if (pip.window) return ui.flash("请先关闭此网页的其他画中画");
          if (!navigator.userActivation.isActive) {
            cancelConfirm = hooks.confirmPin(togglePin);
            return ui.flash("请点原网页右上角的「确认置顶浮窗」", 4000);
          }
        }
        child = await pip.requestWindow({
          width: host.innerWidth, height: host.innerHeight, disallowReturnToOpener: true,
        });
        if (signal.aborted || child.closed || ui.failed) { child.close(); return; }
        child.document.documentElement.lang = "zh-CN";
        child.document.title = "Levitate Video";
        style(child, hooks.css || Array.from(host.document.styleSheets[0].cssRules, rule => rule.cssText).join("\n"));
        mount(child);
        hooks.changed();
        hooks.focus();
        if (hooks.park) await hooks.park(true).catch(() => {}); // 有返回入口，最小化失败不影响置顶。
      } catch {
        if (signal.aborted) return;
        if (child && win === child) {
          mount(host);
          hooks.changed();
        }
        child?.close();
        ui.flash("无法切换置顶，请检查浏览器的画中画权限", 2500);
      } finally { busy = false; }
    }

    mount(host);
    signal.addEventListener("abort", () => {
      cancelConfirm?.();
      binding.abort();
      sleep?.remove();
      back?.remove();
      if (win !== host && !win.closed) win.close();
      canvas.width = 0;
    }, { once: true });
    return {
      canvas, suspend, resume,
      get sleeping() { return !!sleep; },
      get win() { return win; },
      get signal() { return binding.signal; },
      get ui() { return ui; },
      displayCaption(text) { caption = text; ui.displayCaption(text); },
    };
  };
})();
