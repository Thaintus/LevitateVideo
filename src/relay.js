// 仅接收父文档发来的一次性帧端口。此页没有控制播放器或创建窗口的入口。
function forward(event) {
  if (window.parent === window || event.source !== window.parent ||
      event.data?.type !== "levitate-frames" || !/^[a-f0-9]{32}$/.test(event.data.id) ||
      event.ports.length !== 1) return;
  window.removeEventListener("message", forward);
  if (!navigator.serviceWorker) return;
  navigator.serviceWorker.ready.then(({ active }) => {
    active?.postMessage({ id: event.data.id }, [event.ports[0]]);
  }).catch(() => {});
}
window.addEventListener("message", forward);
