const $ = id => document.getElementById(id);
const switches = ["lockRatio", "rememberWindow", "snapEdges", "followNext", "minimalBar", "rememberSpeed"];
const presets = $("speedPresets");
let previewTimer, statusTimer, slideTimer;
let changes = {}, recent = [];

function parsePresets() {
  const parts = presets.value.trim().split(/[\s,，]+/);
  const values = parts.map(Number);
  return parts.every(part => /^(?:\d+|\d*\.\d{1,2})$/.test(part)) && validPresets(values) ? values : null;
}
function showRecent() {
  const values = parsePresets();
  $("recent").hidden = !recent.length || !$("rememberSpeed").checked;
  $("recentRates").replaceChildren(...recent.map(rate => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = rate + "×";
    button.disabled = !values || values.includes(rate) || values.length >= 12;
    button.title = values?.includes(rate) ? "已在预设中" : "添加到预设";
    button.onclick = () => applyPresets([...values, rate]);
    return button;
  }));
}
function applyPresets(values) {
  presets.setAttribute("aria-invalid", String(!values));
  $("presetError").hidden = !!values;
  if (values) {
    presets.value = values.join(", ");
    changes.speedPresets = values;
    save();
  }
  showRecent();
}
function updateRecent(list) {
  recent = Array.isArray(list) ? list.filter(validRate).slice(0, 5) : [];
  showRecent();
}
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

function showStatus(message, error = false) {
  clearTimeout(statusTimer);
  $("saved").textContent = message;
  $("saved").classList.toggle("error", error);
  if (!error) statusTimer = setTimeout(() => { $("saved").textContent = ""; }, 1800);
}
async function save() {
  clearTimeout(slideTimer);
  if (!Object.keys(changes).length) return;
  const patch = changes;
  changes = {};
  try {
    await chrome.storage.sync.set(patch);
    showStatus("已保存");
  } catch {
    showStatus("保存失败，请稍后重试", true);
  }
}

async function load() {
  try {
    const s = await getSettings();
    $("width").value = String(s.width);
    for (const key of switches) $(key).checked = s[key];
    presets.value = s.speedPresets.join(", ");
    $("autoHide").value = String(s.autoHideMs / 1000);
    $("barOpacity").value = String(s.barOpacity);
    if (!chrome.extension.inIncognitoContext) updateRecent((await chrome.storage.local.get("recentRates")).recentRates);
  } catch {
    showStatus("无法读取设置", true);
  }
  preview();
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
window.addEventListener("pagehide", save);
chrome.storage.onChanged.addListener((updates, area) => {
  if (area === "local" && updates.recentRates && !chrome.extension.inIncognitoContext) {
    updateRecent(updates.recentRates.newValue);
  }
  if (area !== "sync" || !updates.barOpacity || "barOpacity" in changes) return;
  const slider = $("barOpacity");
  const next = bounded(updates.barOpacity.newValue, 0, 1, DEFAULTS.barOpacity);
  if (slider.matches(":active") || slider.valueAsNumber === next) return;
  slider.valueAsNumber = next;
  preview();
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
