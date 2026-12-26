// 快捷键显示工具。后台只用文本部分，工具栏和设置页再渲染为键帽。
const KEY_DISPLAY = {
  Period: ".", Comma: ",", Equal: "=", Minus: "-", Slash: "/", Semicolon: ";",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Space: "空格", Enter: "回车", Tab: "Tab", Backspace: "退格", Escape: "Esc",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert", Delete: "Delete",
  MediaPlayPause: "播放/暂停", MediaNextTrack: "下一曲", MediaPrevTrack: "上一曲",
};
// Chrome 在中文界面下，getAll() 返回的部分键名本身就是本地化的（如 "Alt+句号"）。
// 用与界面语言无关的判断：把这些本地化键名归一到符号。
const KEY_LOCALIZED = { "句号": ".", "逗号": ",", "等号": "=", "减号": "-", "斜杠": "/", "分号": ";", "空格": "空格" };
const MODS = new Set(["Ctrl", "MacCtrl", "Alt", "Shift", "Meta", "Command"]);
// Chrome 在非 Mac 平台把 MacCtrl/Ctrl 统一显示为 Ctrl
const IS_MAC = /^Mac/i.test(navigator.platform || "");

// 返回各段的显示名数组，例如 ["Alt", "Shift", "V"]；无效/为空时返回 []
function splitShortcut(shortcut) {
  if (!shortcut) return [];
  return String(shortcut).split("+").map((k) => k.trim()).filter(Boolean).map((k) => {
    if (MODS.has(k)) return k === "MacCtrl" ? (IS_MAC ? "⌃" : "Ctrl") : k === "Command" || k === "Meta" ? (IS_MAC ? "⌘" : "Search") : k;
    if (KEY_LOCALIZED[k]) return KEY_LOCALIZED[k];
    return KEY_DISPLAY[k] || k.toUpperCase();
  });
}
function renderKeys(container, shortcut) {
  const parts = splitShortcut(shortcut);
  container.replaceChildren();
  if (!parts.length) {
    container.textContent = "未设置";
    return;
  }
  for (const part of parts) {
    const key = container.ownerDocument.createElement("kbd");
    key.textContent = part;
    container.append(key);
  }
}

async function shortcuts() {
  const all = await chrome.commands.getAll();
  const keys = Object.fromEntries(all.map(c => [c.name, c.shortcut]));
  const label = splitShortcut(keys["toggle-pip"]).join("+") || "未设置快捷键";
  const title = "Levitate Video · 打开 / 关闭视频窗口 (" + label + ")";
  chrome.action.setTitle({ title }).catch(() => {});
  return keys;
}

function editShortcuts() {
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
}
