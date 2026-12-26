// 每个源节点独占一个绘图缓冲区，收到下一次请求才继续绘制。
(() => {
  if (globalThis.createLevitateFrames) return;
  globalThis.createLevitateFrames = (video, send, signal) => {
    let canvas, context, lastCount, paintedAt = -Infinity, direct;
    let callback, timer, reader, waiting, jpegSide = 1280;
    let sampleCount = 0, sampleAt = 0, interval = 15;
    function cancelWait() {
      if (callback != null) video.cancelVideoFrameCallback(callback);
      clearTimeout(timer);
      callback = waiting = null;
    }
    signal.addEventListener("abort", () => {
      cancelWait();
      reader?.abort();
      if (canvas) canvas.width = 0;
      canvas = context = reader = null;
    }, { once: true });
    document.addEventListener("visibilitychange", () => waiting?.(), { signal });

    function encode(request, started) {
      // 备用通道异步编码，避免在网页主线程同步生成整张 JPEG 字符串。
      canvas.toBlob(blob => {
        if (signal.aborted) return;
        if (!blob) return send("restricted");
        function done(data) {
          if (signal.aborted) return;
          const cost = performance.now() - started;
          if (cost > 45) jpegSide = Math.max(640, jpegSide - 160);
          else if (cost < 20) jpegSide = Math.min(1280, jpegSide + 80);
          send("image", { seq: request.seq, data });
        }
        if (request.binary) return done(blob);
        reader?.abort();
        const file = reader = new FileReader();
        file.onload = () => {
          done(file.result);
          reader = null;
        };
        file.onerror = () => send("restricted");
        file.readAsDataURL(blob);
      }, "image/jpeg", .88);
    }
    function draw(request, pipe, resumed = false) {
      if (signal.aborted) return;
      if (video.mediaKeys) return send("protected");
      const seq = request.seq;
      const empty = () => pipe ? pipe.postMessage({ type: "empty", seq, interval }) : send("empty", { seq });
      if (!video.isConnected || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return empty();
      const now = performance.now();
      const count = video.getVideoPlaybackQuality?.().totalVideoFrames;
      // 按实际送达的帧率调节浮窗请求频率。后台页面的合成计数可能停住，不能依赖它唤醒。
      if (count && now - sampleAt >= 500) {
        if (sampleAt && count > sampleCount) {
          interval = Math.max(15, Math.min(200, (now - sampleAt) / (count - sampleCount) * .8));
        } else interval = 15;
        sampleAt = now;
        sampleCount = count;
      }
      // 后台合成计数可能成批更新，不能把前台等待新帧的阈值照搬到后台。
      const duplicateWindow = document.hidden ? 30 : Math.max(120, interval * 1.5);
      const duplicate = count && count === lastCount && now - paintedAt < duplicateWindow;
      if (!resumed && !request.force && (duplicate || !pipe || interval > 65)) {
        if (!document.hidden && !video.paused && video.requestVideoFrameCallback) {
          // JPEG 编码和慢放优先等真实的新帧。只等待一次，移出视口或切到后台时也能继续。
          cancelWait();
          waiting = () => {
            cancelWait();
            draw(request, pipe, true);
          };
          callback = video.requestVideoFrameCallback(waiting);
          timer = setTimeout(waiting, Math.max(100, interval));
          return;
        }
        if (duplicate) return empty();
      }
      const maxSide = pipe ? 3840 : jpegSide;
      const scale = Math.min(1, Math.min(request.width, maxSide) / video.videoWidth,
        Math.min(request.height, maxSide) / video.videoHeight);
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      let bitmap;
      try {
        if (direct !== !!pipe) {
          canvas = pipe ? new OffscreenCanvas(width, height) : document.createElement("canvas");
          direct = !!pipe;
          context = canvas.getContext("2d", { alpha: false });
        }
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        context.drawImage(video, 0, 0, width, height);
        if (pipe) {
          bitmap = canvas.transferToImageBitmap();
          pipe.postMessage({ type: "bitmap", seq, interval, bitmap }, [bitmap]);
        } else encode(request, now);
        paintedAt = now;
        lastCount = count;
      } catch (error) {
        bitmap?.close();
        if (pipe && error.name !== "SecurityError") send("use-images");
        else send("restricted");
      }
    }
    return draw;
  };
})();
