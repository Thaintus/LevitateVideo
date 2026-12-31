// 后台、工具栏和设置页共用。沿用 2.x 的设置键和倍速记录。
const DEFAULTS = Object.freeze({
  width: 640, lockRatio: true, autoHideMs: 2500, barOpacity: 0.8, rememberSpeed: true,
  rememberWindow: true, snapEdges: true, minimalBar: false, followNext: true,
  speedPresets: [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3],
});

const COMMAND_LABELS = {
  "toggle-pip": "打开 / 关闭视频窗口",
  "focus-float": "找回浮窗",
  "speed-up": "加速 0.1×",
  "speed-down": "减速 0.1×",
  "speed-reset": "恢复 1×",
  "cycle-size": "切换预设尺寸",
};

function siteOf(url) {
  try {
    const site = new URL(url);
    return /^(http|https):$/.test(site.protocol) ? site.hostname : "";
  } catch {
    return "";
  }
}

function validRate(rate) {
  return Number.isFinite(rate) && rate >= 0.25 && rate <= 4;
}

function validPresetRate(rate) {
  return validRate(rate) && Math.round(rate * 100) / 100 === rate;
}

function validPresets(list) {
  return Array.isArray(list) && list.length > 0 && list.length <= 12 &&
    list.every(validPresetRate) &&
    new Set(list).size === list.length;
}

function bounded(value, min, max, fallback) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

async function getSettings() {
  return normalizeSettings(await chrome.storage.sync.get(DEFAULTS));
}

function normalizeSettings(s) {
  return {
    width: [320, 480, 640, 960, 1280].includes(s.width) ? s.width : DEFAULTS.width,
    lockRatio: s.lockRatio !== false,
    autoHideMs: bounded(s.autoHideMs, 0, 6000, DEFAULTS.autoHideMs),
    barOpacity: bounded(s.barOpacity, 0, 1, DEFAULTS.barOpacity),
    rememberSpeed: s.rememberSpeed !== false,
    rememberWindow: s.rememberWindow !== false,
    snapEdges: s.snapEdges !== false,
    minimalBar: s.minimalBar === true,
    followNext: s.followNext !== false,
    speedPresets: validPresets(s.speedPresets) ? s.speedPresets : DEFAULTS.speedPresets,
  };
}
