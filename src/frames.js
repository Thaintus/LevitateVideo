// 每次最多接收一个取帧请求。可见视频跟随实际呈现回调，后台或无回调时由浮窗定时请求。
(() => {
  if (globalThis.createLevitateFrames) return;
  const { frameInterval, MAX_FRAME_INTERVAL } = globalThis.levitateVideoTools;
  globalThis.createLevitateFrames = (video, send, signal) => {
    const measure = frameInterval(video);
    let canvas, context, reader, jpegSide = 1280, useBitmap = true;
    let waiting, target, callback, timer, deadline, retryAt = 0, nextAt = 0, latest = 0;
    const size = { resizeWidth: 0, resizeHeight: 0 };

    function cancelWait() {
      if (callback != null) video.cancelVideoFrameCallback(callback);
      callback = waiting = target = null;
    }
    function releaseCanvas() {
      reader?.abort();
      reader = null;
      if (canvas) canvas.width = 0;
      canvas = context = null;
    }
    signal.addEventListener("abort", () => {
      cancelWait();
      clearTimeout(timer);
      releaseCanvas();
    }, { once: true });
    document.addEventListener("visibilitychange", () => {
      retryAt = 0;
      if (waiting) resume();
    }, { signal });
    video.addEventListener("pause", resume, { signal });

    function encode(request, started, step) {
      const hidden = document.hidden;
      function done(data) {
        if (signal.aborted || request.seq !== latest) return;
        const cost = performance.now() - started;
        const budget = hidden ? 12 : 45;
        if (cost > budget) jpegSide = Math.max(640, jpegSide - 160);
        else if (cost < budget * .45) jpegSide = Math.min(1280, jpegSide + 80);
        // 后台帧慢时降低取帧频率，低帧率视频无需反复编码同一张图。
        const interval = hidden ? Math.max(step, cost * 4) : 55;
        send("image", { seq: request.seq, data, interval });
      }
      // 隐藏标签的 toBlob 可能等满一秒才执行。只在此时直接编码，前台仍使用异步 Blob。
      if (hidden) {
        const data = canvas.toDataURL("image/jpeg", .88);
        if (!request.binary || !("fromBase64" in Uint8Array) || typeof Uint8Array.fromBase64 !== "function") {
          return done(data);
        }
        // 支持二进制消息时，避免把整段数据网址传给浮窗再通过 fetch 读取。
        const bytes = Uint8Array.fromBase64(data.slice(data.indexOf(",") + 1));
        return done(new Blob([bytes], { type: "image/jpeg" }));
      }
      canvas.toBlob(blob => {
        if (signal.aborted || request.seq !== latest) return;
        if (!blob) return send("image-error", { seq: request.seq });
        if (request.binary) return done(blob);
        reader?.abort();
        const file = reader = new FileReader();
        file.onload = () => {
          done(file.result);
          reader = null;
        };
        file.onerror = () => {
          reader = null;
          send("image-error", { seq: request.seq });
        };
        file.readAsDataURL(blob);
      }, "image/jpeg", .88);
    }
    function synced(now) {
      return !document.hidden && video.isConnected && video.readyState >= 3 && !video.paused && !video.ended &&
        video.requestVideoFrameCallback && now >= retryAt;
    }
    function resume() {
      const request = waiting, pipe = target;
      cancelWait();
      if (request) paint(request, pipe);
    }
    function onFrame(now) {
      callback = null;
      // 上限约 60 帧，允许一次刷新周期的抖动，避免误丢相邻的有效帧。
      if (target && nextAt - now > 17) {
        callback = video.requestVideoFrameCallback(onFrame);
        return;
      }
      nextAt = Math.max(now, nextAt) + 1000 / 60;
      resume();
    }
    function checkWait() {
      timer = null;
      if (!waiting) return;
      const now = performance.now();
      const remaining = deadline - now;
      if (remaining > 0) {
        timer = setTimeout(checkWait, Math.ceil(remaining));
        return;
      }
      // 画面滚出视口或播放器停止提交合成帧时，不让后续每一帧都等超时。
      if (measure(now, true) < MAX_FRAME_INTERVAL) retryAt = now + 3000;
      resume();
    }

    async function paint(request, pipe) {
      if (signal.aborted) return;
      if (video.mediaKeys) return send("protected");
      const seq = request.seq;
      if (!video.isConnected || video.readyState < (request.force ? 2 : 3) || !video.videoWidth || !video.videoHeight) {
        if (pipe) pipe.postMessage({ type: "empty", seq, interval: 100 });
        else send("empty", { seq });
        return;
      }
      const now = performance.now();
      const step = measure(now);
      const maxSide = pipe ? 3840 : jpegSide;
      const scale = Math.min(1, Math.min(request.width, maxSide) / video.videoWidth,
        Math.min(request.height, maxSide) / video.videoHeight);
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      let bitmap;
      try {
        // 直接按显示尺寸生成位图。普通路径交给浮窗，JPEG 也优先接收位图而不重绘。
        if (pipe || useBitmap) {
          if (pipe && request.force && (video.paused || video.ended)) {
            // 停住的最后一帧要独立于解码缓冲。后台跳转时，直接交接的视频纹理可能稍后变黑。
            const still = new OffscreenCanvas(width, height);
            still.getContext("2d", { alpha: false, willReadFrequently: true }).drawImage(video, 0, 0, width, height);
            bitmap = still.transferToImageBitmap();
          } else {
            size.resizeWidth = width;
            size.resizeHeight = height;
            bitmap = await createImageBitmap(video, size);
          }
          if (signal.aborted || seq !== latest) return bitmap.close();
          if (pipe) {
            pipe.postMessage({ type: "bitmap", seq, interval: synced(now) ? 0 : step, bitmap }, [bitmap]);
            return;
          }
        }
        if (!canvas) {
          canvas = document.createElement("canvas");
          context = canvas.getContext(useBitmap ? "bitmaprenderer" : "2d", { alpha: false });
        }
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        if (bitmap) context.transferFromImageBitmap(bitmap);
        else context.drawImage(video, 0, 0, width, height);
        encode(request, now, step);
      } catch (error) {
        bitmap?.close();
        if (signal.aborted || seq !== latest) return;
        if (error.name === "SecurityError") return send("restricted");
        if (!pipe && !useBitmap) return send("image-error", { seq });
        // 位图不可用时仅切换一次。重新创建画布才能切换绘图上下文。
        useBitmap = false;
        releaseCanvas();
        if (pipe) send("use-images");
        else return paint(request, null);
      }
    }

    return function draw(request, pipe) {
      // 两条通道的请求可能乱序到达，旧请求也可能仍在异步生成位图。
      if (signal.aborted || request.seq < latest) return;
      latest = request.seq;
      if (waiting) cancelWait();
      if (pipe && canvas) releaseCanvas();
      const now = performance.now();
      if (request.force || !synced(now)) {
        return paint(request, pipe);
      }
      waiting = request;
      target = pipe;
      callback = video.requestVideoFrameCallback(onFrame);
      // 连续播放时只移动截止时间，复用已有的超时检查。
      const step = measure(now);
      // 极低帧率时延长等待上限，新画面仍会通过帧回调立即唤醒。
      const delay = step >= MAX_FRAME_INTERVAL ? 1000 : Math.max(150, 2 * step);
      deadline = now + delay;
      if (timer == null) timer = setTimeout(checkWait, delay);
    };
  };
})();
