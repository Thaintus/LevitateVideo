const $ = id => document.getElementById(id);
let tab, videos = [], selected, busy = false, canRemember = false;
const speedQueue = [];
const updateStepper = globalThis.createLevitateSpeedControl($("speedControl"), adjustSpeed);

function duration(seconds) {
  const sec = Math.floor(seconds);
  const minutes = Math.floor(sec / 60);
  const pad = n => String(n).padStart(2, "0");
  return (minutes < 60 ? minutes : Math.floor(minutes / 60) + ":" + pad(minutes % 60)) + ":" + pad(sec % 60);
}

function describe(video) {
  const state = video.paused ? "已暂停" : "播放中";
  const detail = video.duration === null ? "直播" : duration(video.time) + " / " + duration(video.duration);
  return [state, detail, video.width + "×" + video.height].join(" · ");
}

function update() {
  const locked = busy || speedQueue.length > 0;
  $("go").disabled = $("videos").disabled = locked || !selected;
  $("refresh").disabled = locked;
  $("forget").disabled = locked;
  $("memory").hidden = !selected || !canRemember;
  $("action").textContent = selected?.active ? "关闭浮窗" : "打开浮窗";
  updateStepper(selected?.rate ?? 1, busy || !selected);
  if (!selected) return;
  $("speedHint").textContent = selected.cleared ? "已清除，恢复 1×"
    : selected.rate !== 1 ? "点击倍速数字切换 1×"
    : selected.previous ? "点击数字切回 " + selected.previous + "×" : "单箭头 0.01×，双箭头 0.1×";
  $("status").textContent = videos.length > 1 ? "选择视频（" + videos.length + "）" : describe(selected);
}

function error(code) {
  $("error").hidden = !code;
  $("error").textContent = code ? ERRORS[code] || ERRORS.failed : "";
}

async function refresh() {
  busy = true;
  selected = null;
  $("focusFloat").hidden = true;
  $("status").textContent = "正在查找视频…";
  $("videos").hidden = true;
  error();
  update();
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const lookup = listVideos(tab);
    const [list, target] = await Promise.all([lookup, findFloat(tab, { lookup }).catch(() => null)]);
    $("focusFloat").hidden = !target;
    videos = list.videos || [];
    selected = videos[0];
    const owner = selected && selected.tabId !== tab.id ? await chrome.tabs.get(selected.tabId).catch(() => null) : tab;
    canRemember = !owner?.incognito && !!siteOf(owner?.url);
    if (list.error) {
      $("status").textContent = list.error === "missing" ? "当前页面没有可播放的视频" : "无法访问此页面";
      error(list.error);
    }
    $("videos").replaceChildren();
    if (videos.length > 1) {
      videos.forEach((video, index) => {
        const label = (index + 1) + ". " + describe(video) + (video.label ? " · " + video.label : "");
        $("videos").append(new Option(label, index));
      });
      $("videos").hidden = false;
    }
  } catch {
    $("status").textContent = "未能获取视频信息";
    error("failed");
  } finally {
    busy = false;
    update();
  }
}

// 只锁定视频选择和开窗，调速按钮继续接受点击。按原顺序执行，包括中途复位。
async function adjustSpeed(command) {
  if (busy || !selected) return;
  speedQueue.push(command);
  if (speedQueue.length > 1) return;
  error();
  update();
  try {
    while (speedQueue.length) {
      const result = await runCommand(tab, speedQueue[0], selected);
      if (result.error || !validRate(result.rate)) {
        error(result.error || "speed");
        break;
      }
      selected.rate = result.rate;
      selected.previous = result.previous;
      selected.cleared = speedQueue[0] === "speed-forget";
      speedQueue.shift();
      updateStepper(selected.rate);
    }
  } finally {
    speedQueue.length = 0;
    update();
  }
}

async function toggleWindow() {
  if (busy || speedQueue.length || !selected) return;
  busy = true;
  error();
  update();
  const result = await runCommand(tab, "toggle-pip", selected);
  if (result.opened || result.closed) return window.close();
  if (result.error) error(result.error);
  busy = false;
  update();
}

$("videos").addEventListener("change", () => {
  selected = videos[$("videos").selectedIndex];
  error();
  update();
});
$("refresh").addEventListener("click", refresh);
$("opts").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("editShortcuts").addEventListener("click", editShortcuts);
$("go").addEventListener("click", toggleWindow);
$("forget").addEventListener("click", () => adjustSpeed("speed-forget"));
$("focusFloat").addEventListener("click", async () => {
  const result = selected?.active && !selected.sessionId ? await runCommand(tab, "focus-float", selected)
    : await focusFloat(tab, selected?.sessionId);
  if (result.focused) window.close();
  else error(result.error);
});

shortcuts().then(keys => {
  if (keys["toggle-pip"]) renderKeys($("toggleKeys"), keys["toggle-pip"]);
  for (const b of $("speedControl").querySelectorAll("button")) {
    const key = splitShortcut(keys[b.dataset.command]).join("+");
    if (key) b.title += " (" + key + ")";
  }
  const parts = ["down", "up"].map(name => splitShortcut(keys["speed-" + name]).join("+"));
  $("speedKeys").textContent = parts.every(Boolean) ? parts.join("  /  ") + " 调速" : "可自定义调速键";
});
refresh();
