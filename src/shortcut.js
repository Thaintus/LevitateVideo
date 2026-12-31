// 快捷键显示工具。后台只用文本部分，工具栏和设置页再渲染为键帽。
const IS_MAC = /^Mac/i.test(navigator.platform || "");
const KEY_DISPLAY = {
  Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift", MacCtrl: IS_MAC ? "⌃" : "Ctrl",
  Meta: IS_MAC ? "⌘" : "Search", Command: IS_MAC ? "⌘" : "Search",
  // Chrome 在中文界面下可能返回 "Alt+句号" 等本地化名称。
  句号: ".", 逗号: ",", 等号: "=", 减号: "-", 斜杠: "/", 分号: ";", 空格: "空格",
  Period: ".", Comma: ",", Equal: "=", Minus: "-", Slash: "/", Semicolon: ";",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  Space: "空格", Enter: "回车", Tab: "Tab", Backspace: "退格", Escape: "Esc",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert", Delete: "Delete",
  MediaPlayPause: "播放/暂停", MediaNextTrack: "下一曲", MediaPrevTrack: "上一曲",
};
// 返回各段的显示名数组，例如 ["Alt", "Shift", "V"]；无效/为空时返回 []
function splitShortcut(shortcut) {
  if (!shortcut) return [];
  return String(shortcut).split("+").map((k) => k.trim()).filter(Boolean).map(k => KEY_DISPLAY[k] || k.toUpperCase());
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
