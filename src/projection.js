// 源网页仍是唯一播放器。控制走扩展端口，图像走一次性交接的 MessagePort。
(() => {
  if (globalThis.createLevitateProjection) return;
  const { dimensions, seekBounds } = globalThis.levitateVideoTools;

  function snapshot(video) {
    return {
      paused: video.paused, ended: video.ended, readyState: video.isConnected ? video.readyState : 0,
      currentTime: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : 0,
      live: video.duration === Infinity, range: seekBounds(video), muted: video.muted, volume: video.volume,
      playbackRate: video.playbackRate, videoWidth: video.videoWidth, videoHeight: video.videoHeight,
    };
  }

  function openFrameChannel(id, receive, signal) {
    let frame = document.createElement("iframe");
    const { port1, port2 } = new MessageChannel();
    const url = chrome.runtime.getURL("relay.html");
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "display:none!important";
    function detach() {
      clearTimeout(timeout);
      frame?.remove();
      frame = null;
    }
    const timeout = setTimeout(detach, 5000);
    frame.addEventListener("load", () => {
      try {
        // 会话标识不出现在网页 DOM 或 iframe 地址中。只向指定的扩展源发送端口。
        frame.contentWindow.postMessage({ type: "levitate-frames", id }, chrome.runtime.getURL("").slice(0, -1), [port2]);
      } catch { detach(); }
    }, { once: true, signal });
    port1.onmessage = ({ data }) => {
      if (data?.type === "ready") detach();
      if (data?.type === "frame") receive(data, port1);
    };
    signal.addEventListener("abort", () => {
      detach();
      port1.close();
      port2.close();
    }, { once: true });
    frame.src = url;
    document.documentElement.append(frame);
  }

  globalThis.createLevitateProjection = (video, { settings }, hooks) => {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
    const { w, h } = dimensions(video, settings.width, settings.lockRatio, screen);
    const controller = new AbortController();
    const { signal } = controller;
    let link, monitor, source, draw, revision = 0, closed = false;
    const connectTimer = setTimeout(close, 15000);

    // 画面受限时释放绘图和视频监听，只保留能切换兼容窗口的会话。
    function stopStreaming() {
      controller.abort();
      clearInterval(monitor);
      draw = source = null;
    }
    function close() {
      if (closed) return;
      closed = true;
      stopStreaming();
      clearTimeout(connectTimer);
      if (chrome.runtime?.id) chrome.runtime.onConnect.removeListener(connect);
      try { link?.disconnect(); } catch { /* 标签已销毁 */ }
      hooks.closed();
    }
    function send(type, data = {}) {
      if (signal.aborted || !link) return;
      try { link.postMessage({ type, ...data }); } catch { close(); }
    }
    function flash(text) { send("flash", { text }); }
    function command({ type, value, ...args }) {
      if (type === "stop-stream") return stopStreaming();
      if (signal.aborted) return;
      if (type === "poll") return source.poll();
      if (type === "frame") {
        if (args.revision === revision) draw?.(args, null);
        return;
      }
      if (type === "displayed") {
        if (value === revision) source.displayed();
        return;
      }
      if (type === "follow-next") {
        settings.followNext = value === true;
        return;
      }
      // 换集后，旧视频发出的拖动、调速等命令不能作用到新视频。
      if (type === "return-to-page" || args.revision === revision) source.command(type, value);
    }

    function connect(port) {
      if (port.name !== "levitate:" + id || port.sender?.id !== chrome.runtime.id ||
          !port.sender.url?.startsWith(chrome.runtime.getURL("float.html?"))) return;
      chrome.runtime.onConnect.removeListener(connect);
      clearTimeout(connectTimer);
      link = port;
      port.onDisconnect.addListener(close);
      port.onMessage.addListener(command);
      source = createLevitateSource(video, settings, hooks, {
        close, flash, fail: reason => send(reason),
        focus: () => chrome.runtime.sendMessage({ type: "focus-float", id }),
        bind(current, binding) {
          video = current;
          draw = createLevitateFrames(video, send, binding);
          // 旧版 Chrome 将空 Blob 序列化为 {}。协商一次即可，不根据版本号猜测传输能力。
          if (revision++ === 0) send("init", { video: snapshot(video), settings, width: w, height: h, revision, probe: new Blob() });
          else send("source", { video: snapshot(video), revision });
        },
        state(event) {
          const redraw = !event || ["pause", "ended", "seeked", "resize", "playing", "loadeddata", "canplay"].includes(event.type);
          send("state", { video: snapshot(video), redraw });
        },
        caption: text => send("captions", { text }),
        site: data => send("site", { data }),
      }, signal);
      if (signal.aborted) return;
      // 标签休眠会暂停脚本和取帧，先通知浮窗停下超时检查。恢复时以播放器的实际状态为准。
      document.addEventListener("freeze", () => {
        source.cancelTemporary();
        send("freeze");
      }, { signal });
      document.addEventListener("resume", () => send("resume", { video: snapshot(video) }), { signal });
      // 仅在扩展被卸载或重载且端口未通知时兜底清理。
      monitor = setInterval(() => {
        if (!chrome.runtime?.id) close();
      }, 5000);
      try {
        openFrameChannel(id, (request, pipe) => {
          if (request.revision === revision) draw?.(request, pipe);
        }, signal);
      } catch { send("use-images"); }
    }

    chrome.runtime.onConnect.addListener(connect);
    const ready = chrome.runtime.sendMessage({ type: "open-float", id, width: w, height: h, settings })
      .catch(() => null).then(result => {
        if (!result?.opened) close();
        return result || { error: "failed" };
      });
    return {
      id, ready, close, flash, get video() { return video; },
      get temporary() { return source?.temporary; },
      cancelTemporary() { source?.cancelTemporary(); },
      cycle() { send("cycle"); return { resized: true }; },
    };
  };
})();
