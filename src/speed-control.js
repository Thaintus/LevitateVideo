// 工具栏、扩展浮窗和兼容窗口共用。只发送调速意图，显示播放器确认的倍速。
(() => {
  if (globalThis.createLevitateSpeedControl) return;

  globalThis.createLevitateSpeedControl = (row, change, signal) => {
    const doc = row.ownerDocument;
    row.className = "stepper";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "播放速度");

    function button(command, title) {
      const b = doc.createElement("button");
      b.type = "button";
      b.dataset.command = command;
      b.title = title;
      b.setAttribute("aria-label", title);
      b.addEventListener("click", () => change(command), { signal });
      row.append(b);
      return b;
    }
    function arrow(command, step) {
      const b = button(command, (step < 0 ? "减速 " : "加速 ") + Math.abs(step) + "×");
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = doc.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", Math.abs(step) === 0.1 ? "M5 5l7 7-7 7 M12 5l7 7-7 7" : "M9 5l7 7-7 7");
      if (step < 0) path.setAttribute("transform", "rotate(180 12 12)");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2.25");
      path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("stroke-linecap", "round");
      svg.append(path);
      b.append(svg);
      return b;
    }

    const down = arrow("speed-down", -0.1);
    const fineDown = arrow("speed-fine-down", -0.01);
    const reset = button("speed-toggle", "切换常用倍速");
    const fineUp = arrow("speed-fine-up", 0.01);
    const up = arrow("speed-up", 0.1);

    return function update(playbackRate, disabled = false) {
      const rate = Number(playbackRate.toFixed(2));
      const text = rate + "×";
      if (reset.textContent !== text) {
        reset.textContent = text;
        reset.title = rate === 1 ? "切回上一次倍速" : "临时恢复 1×";
        reset.setAttribute("aria-label", "当前 " + text + "，" + reset.title);
      }
      down.disabled = fineDown.disabled = disabled || rate <= 0.25;
      up.disabled = fineUp.disabled = disabled || rate >= 4;
      reset.disabled = disabled;
      return rate;
    };
  };
})();
