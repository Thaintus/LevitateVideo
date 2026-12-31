const $ = id => document.getElementById(id);
const switches = ["lockRatio", "rememberWindow", "snapEdges", "followNext", "minimalBar", "rememberSpeed"];
const presets = $("speedPresets");
let previewTimer, statusTimer, slideTimer;
const retry = $("retrySave");
const main = document.querySelector("main");
let changes = {}, writing, editingPresets = false;

function parsePresets() {
  const parts = presets.value.trim().split(/[\s,，]+/);
  const values = parts.map(Number);
  return parts.every(part => /^(?:\d+|\d*\.\d{1,2})$/.test(part)) && validPresets(values) ? values : null;
}
// 输入框失焦的 change 先于旁边按钮的 click。只更新状态，不替换刚按下的按钮。
function showRecent() {
  const values = parsePresets();
  const buttons = $("recentRates").getElementsByTagName("button");
  $("recent").hidden = !buttons.length || !$("rememberSpeed").checked;
  for (const button of buttons) {
    const included = values?.includes(Number(button.value));
    button.disabled = !values || included || values.length >= 12;
    button.title = included ? "已在预设中" : !values ? "请先检查预设格式" :
      values.length >= 12 ? "最多 12 个预设" : "添加到预设";
  }
}
function applyPresets(values) {
  presets.setAttribute("aria-invalid", String(!values));
  $("presetError").hidden = !!values;
  if (values) {
    editingPresets = false;
    presets.value = values.join(", ");
    changes.speedPresets = values;
    save();
  }
  showRecent();
}
function updateRecent(list) {
  const rates = Array.isArray(list) ? [...new Set(list.filter(validPresetRate))].slice(0, 5) : [];
  $("recentRates").replaceChildren(...rates.map(rate => {
    const button = document.createElement("button");
    button.type = "button";
    button.value = String(rate);
    button.textContent = rate + "×";
    button.onclick = () => {
      const values = parsePresets();
      if (values) applyPresets([...values, rate]);
    };
    return button;
  }));
  showRecent();
}
presets.addEventListener("input", () => {
  editingPresets = true;
  if (!$("presetError").hidden && parsePresets()) {
    presets.setAttribute("aria-invalid", "false");
    $("presetError").hidden = true;
  }
  showRecent();
});
presets.addEventListener("change", () => applyPresets(parsePresets()));
presets.addEventListener("keydown", event => { if (event.key === "Enter") presets.blur(); });
$("resetPresets").addEventListener("click", () => applyPresets(DEFAULTS.speedPresets));

function preview() {
  const opacity = $("barOpacity").valueAsNumber;
  const seconds = $("autoHide").valueAsNumber;
  $("minimalBar").disabled = !seconds;
  $("previewHint").textContent = !seconds ? "控制栏将保持显示。" : $("minimalBar").checked
    ? "鼠标移到预览底部显示控制栏，离开时隐藏。"
    : "移动鼠标显示控制栏。背景、隐藏延时和倍速预设会同步到已打开的浮窗。";
  $("hideLabel").textContent = seconds ? seconds + " 秒" : "常显";
  $("opacityLabel").textContent = Math.round(opacity * 100) + "%";
  $("barOpacity").setAttribute("aria-valuetext", $("opacityLabel").textContent);
  $("autoHide").setAttribute("aria-valuetext", $("hideLabel").textContent);
  $("sampleBar").style.setProperty("--opacity", opacity);
  showBar();
}
function showBar() {
  clearTimeout(previewTimer);
  $("sampleBar").classList.remove("hidden");
  const delay = $("autoHide").valueAsNumber * 1000;
  if (delay) previewTimer = setTimeout(() => $("sampleBar").classList.add("hidden"), delay);
}

function showStatus(message, action = null) {
  clearTimeout(statusTimer);
  $("saved").textContent = message;
  $("saved").classList.toggle("error", !!action);
  retry.hidden = !action;
  retry.onclick = action;
  if (!action) statusTimer = setTimeout(() => { $("saved").textContent = ""; }, 1800);
}
async function save() {
  clearTimeout(slideTimer);
  if (writing || !Object.keys(changes).length) return;
  writing = changes;
  changes = {};
  let failed = false;
  try {
    await chrome.storage.sync.set(writing);
  } catch {
    failed = true;
  }
  // 失败项留到下一次重试。同一字段以等待期间的新操作为准。
  const pending = Object.keys(changes).length;
  if (failed) changes = { ...writing, ...changes };
  writing = null;
  if (pending) return save();
  if (failed) showStatus("设置未保存，已保留本页修改", save);
  else showStatus("已保存");
}
function displaySettings(s, keys = Object.keys(s)) {
  for (const key of keys) {
    if (key in changes || writing && key in writing) continue;
    if (key === "width") $("width").value = String(s.width);
    else if (switches.includes(key)) $(key).checked = s[key];
    else if (key === "speedPresets" && !editingPresets) presets.value = s.speedPresets.join(", ");
    else if (key === "autoHideMs" && !$("autoHide").matches(":active")) $("autoHide").value = String(s.autoHideMs / 1000);
    else if (key === "barOpacity" && !$("barOpacity").matches(":active")) $("barOpacity").value = String(s.barOpacity);
  }
  showRecent();
  preview();
}
async function load() {
  try {
    displaySettings(await getSettings());
    main.inert = false;
    showStatus("");
  } catch {
    showStatus("无法读取设置", load);
    return;
  }
  if (!chrome.extension.inIncognitoContext) {
    const data = await chrome.storage.local.get("recentRates").catch(() => null);
    if (data) updateRecent(data.recentRates);
  }
}

for (const key of ["width", ...switches]) {
  $(key).addEventListener("change", () => {
    changes[key] = key === "width" ? Number($(key).value) : $(key).checked;
    if (key === "minimalBar") preview();
    if (key === "rememberSpeed") showRecent();
    save();
  });
}
for (const key of ["autoHide", "barOpacity"]) {
  $(key).addEventListener("input", () => {
    preview();
    if (key === "autoHide") changes.autoHideMs = $("autoHide").valueAsNumber * 1000;
    else changes.barOpacity = $("barOpacity").valueAsNumber;
    clearTimeout(slideTimer);
    slideTimer = setTimeout(save, 250);
  });
  $(key).addEventListener("change", save);
}
window.addEventListener("pagehide", () => {
  // 直接关页时输入框可能尚未触发 change。不用未输完的内容覆盖已保存的预设。
  const values = editingPresets && parsePresets();
  if (values) changes.speedPresets = values;
  if (!writing) save();
  else if (Object.keys(changes).length) chrome.storage.sync.set(changes).catch(() => {});
});
chrome.storage.onChanged.addListener((updates, area) => {
  if (area === "local" && updates.recentRates && !chrome.extension.inIncognitoContext) {
    updateRecent(updates.recentRates.newValue);
  }
  if (area !== "sync") return;
  const patch = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (updates[key]) patch[key] = updates[key].newValue;
  }
  displaySettings(normalizeSettings(patch), Object.keys(patch));
});
$("sample").addEventListener("pointermove", event => {
  if (!$("minimalBar").checked || event.clientY >= $("sample").getBoundingClientRect().bottom - 48) showBar();
});
$("sample").addEventListener("pointerleave", () => {
  if ($("minimalBar").checked && !$("minimalBar").disabled) $("sampleBar").classList.add("hidden");
});
$("sample").addEventListener("focus", showBar);
$("previewAgain").addEventListener("click", showBar);

async function renderShortcuts() {
  const keys = await shortcuts();
  const entries = [];
  for (const [name, label] of Object.entries(COMMAND_LABELS)) {
    const row = document.createElement("div");
    const title = document.createElement("dt");
    const value = document.createElement("dd");
    title.textContent = label;
    renderKeys(value, keys[name]);
    row.append(title, value);
    entries.push(row);
  }
  $("shortcuts").replaceChildren(...entries);
}
$("editShortcuts").addEventListener("click", editShortcuts);
document.addEventListener("visibilitychange", () => { if (!document.hidden) renderShortcuts(); });
window.addEventListener("focus", renderShortcuts);
load();
renderShortcuts();
