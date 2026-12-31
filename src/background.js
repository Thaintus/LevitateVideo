// MV3 service worker. 冷启动时按需读取设置，不依赖异步预热完成的时间。
importScripts("common.js", "shortcut.js", "commands.js", "window-layout.js");

// 2.x 注册过跨会话保留的 MAIN 脚本。升级后只使用 manifest 中的隔离脚本。
async function removeOldScripts() {
  const list = await chrome.scripting.getRegisteredContentScripts({
    ids: ["levitate-runtime", "levitate-bridge"],
  });
  if (list.length) await chrome.scripting.unregisterContentScripts({ ids: list.map(s => s.id) });
}
// 迁移只需在安装或更新时执行，不在每次唤醒后台时查询注册脚本。
chrome.runtime.onInstalled.addListener(() => {
  removeOldScripts().catch(() => {});
  shortcuts().catch(() => {});
});

// 普通扩展弹窗，由浏览器保留系统标题栏。窗口地址和目标文档均由扩展确定。
const sessionIdPattern = /^[a-f0-9]{32}$/;
const opening = new Set();
async function openFloat(message, sender) {
  if (!Number.isInteger(sender.tab?.id) || !sender.documentId || !sessionIdPattern.test(message.id)) {
    return { error: "failed" };
  }
  const url = new URL(chrome.runtime.getURL("float.html"));
  url.search = new URLSearchParams({ tab: String(sender.tab.id), doc: sender.documentId, id: message.id }).toString();
  const width = Math.round(bounded(message.width, 220, 3840, 640));
  const height = Math.round(bounded(message.height, 120, 3840, 360));
  // windows.create 返回时浮窗脚本可能还没加载，按来源标签查询正在导航的窗口也能识别它。
  const prefix = chrome.runtime.getURL("float.html?tab=" + sender.tab.id + "&");
  const [placed, existing] = await Promise.all([
    levitateLayout.restore(width, height, message.settings, sender.tab.incognito).catch(() => null),
    chrome.tabs.query({ windowType: "popup", url: prefix + "*" }),
  ]);
  if (existing.some(tab => tab.incognito === sender.tab.incognito &&
      !(tab.pendingUrl || tab.url)?.startsWith(prefix + "doc=" + sender.documentId + "&"))) {
    return { error: "changed" };
  }
  const create = bounds => chrome.windows.create({
    url: url.href, type: "popup", incognito: sender.tab.incognito, ...bounds,
  });
  let created;
  if (placed) {
    url.searchParams.set("placed", "1");
    created = await create(placed).catch(() => null);
    url.searchParams.delete("placed");
  }
  if (!created) created = await create({ width, height: height + 36 });
  return created ? { opened: true } : { error: "failed" };
}

// 只转交一次 MessagePort。视频帧直接在源文档与浮窗间传递，后台不参与逐帧转发。
self.addEventListener("message", event => {
  const { source, ports: [port] } = event;
  if (!port || !source || !("url" in source) || source.url !== chrome.runtime.getURL("relay.html") ||
      !sessionIdPattern.test(event.data?.id)) return;
  event.waitUntil((async () => {
    const views = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const target = views.find(view => view.url.startsWith(chrome.runtime.getURL("float.html?")) &&
      new URL(view.url).searchParams.get("id") === event.data.id);
    if (target) target.postMessage({ type: "frames", id: event.data.id }, [port]);
    else port.close();
  })());
});

// 网站偏好按顶层主机名保存。把连续微调合成一次写入，读取时仍可拿到尚未落盘的最终值。
let storageQueue = Promise.resolve(), writeTimer, speedPreference;
chrome.storage.sync.onChanged.addListener(updates => {
  if (updates.rememberSpeed) speedPreference = undefined;
});
const changes = new Map();
function scheduleFlush(isRetry = false) {
  clearTimeout(writeTimer);
  const timer = setTimeout(() => {
    storageQueue = storageQueue.then(() => {
      // 等待前一条命令时可能已经重新计时，旧任务不能抢先写入。
      if (timer === writeTimer) return flushSpeeds(isRetry);
    }).catch(() => null);
  }, isRetry ? 1200 : 300);
  writeTimer = timer;
}
async function flushSpeeds(isRetry = false) {
  clearTimeout(writeTimer);
  writeTimer = null;
  if (!changes.size) return;
  // 读写共用串行队列。写入成功才清空，失败只重试一次，期间的新选择以当前值为准。
  try {
    await writeSpeeds();
    changes.clear();
  } catch (error) {
    if (!isRetry) scheduleFlush(true);
    throw error;
  }
}
async function writeSpeeds() {
  const { speeds, recentRates } = await chrome.storage.local.get({ speeds: {}, recentRates: [] });
  let recent = Array.isArray(recentRates) ? recentRates.filter(validPresetRate) : [];
  for (const [key, rate] of changes) {
    if (rate === null) delete speeds[key];
    else {
      speeds[key] = { rate, t: Date.now() };
      recent = [rate, ...recent.filter(r => r !== rate)].slice(0, 5);
    }
  }
  const keys = Object.keys(speeds);
  if (keys.length > 200) {
    keys.sort((a, b) => speeds[a].t - speeds[b].t);
    for (const oldest of keys.slice(0, -200)) delete speeds[oldest];
  }
  await chrome.storage.local.set({ speeds, recentRates: recent });
}
async function siteSpeed(message, sender) {
  const key = "speed:" + siteOf(sender.tab?.url);
  if (key === "speed:" || sender.tab.incognito) return null;
  if (message.type === "forget-speed") {
    changes.set(key, null);
    await flushSpeeds();
    return true;
  }
  // 连续调速共用一次读取。只缓存本次后台生命周期内的开关，不缓存历史记录。
  const { rememberSpeed } = await (speedPreference ??= chrome.storage.sync.get({ rememberSpeed: true })
    .catch(error => { speedPreference = undefined; throw error; }));
  if (!rememberSpeed) return null;
  if (message.type === "read-speed") {
    if (changes.has(key)) return changes.get(key);
    const { speeds } = await chrome.storage.local.get({ speeds: {} });
    const rate = speeds[key]?.rate;
    return validRate(rate) ? rate : null;
  }
  if (!validRate(message.rate) || message.rate === 1) return null;
  changes.delete(key);
  changes.set(key, message.rate);
  scheduleFlush();
  return message.rate;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "return-to-page" && sender.tab) {
    // 只回到发起会话的来源标签，不接受网页传入的 URL 或标签号。
    chrome.tabs.update(sender.tab.id, { active: true })
      .then(tab => chrome.windows.update(tab.windowId, { focused: true }))
      .then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }
  if (message?.type === "read-settings") {
    getSettings().then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.type === "focus-float" && sender.tab && sender.documentId && sessionIdPattern.test(message.id)) {
    focusFloat(sender.tab, message.id, sender.documentId).then(sendResponse);
    return true;
  }
  if (message?.type === "open-float") {
    // 面板和快捷键可在两份文档中同时选中不同的视频。窗口创建期间同一标签只接收一次请求。
    const tabId = sender.tab?.id;
    if (opening.has(tabId)) {
      sendResponse({ error: "changed" });
      return false;
    }
    opening.add(tabId);
    openFloat(message, sender).finally(() => opening.delete(tabId))
      .then(sendResponse, () => sendResponse({ error: "failed" }));
    return true;
  }
  if (message?.type === "can-retry" && sender.tab && sender.documentId) {
    // 用户点击旧的拦截提示前，另一个嵌入文档可能已开窗。允许原会话仍在或已正常关闭。
    const tabId = sender.tab.id;
    inspectTab(tabId, "owner").then(owners => {
      sendResponse(!opening.has(tabId) &&
        owners.every(owner => owner.documentId === sender.documentId && owner.sessionId === message.id));
    }, () => sendResponse(false));
    return true;
  }
  if (message?.type === "compatibility" && sender.tab &&
      sender.url?.startsWith(chrome.runtime.getURL("float.html?"))) {
    // 只接收浮窗本身的请求。通过其地址重新核对来源文档和会话。
    runCommand({ ...sender.tab, url: sender.url }, "compatibility").then(result => {
      sendResponse(result.opened ? result : { error: ERRORS[result.error] || ERRORS.failed });
    });
    return true;
  }
  if (message?.type === "focused" && sender.tab) {
    // 浏览器可能不返回 openerTabId。记录来源文档，找回前再核对会话。
    const key = sender.tab.incognito ? "privateOwner" : "owner";
    const last = sender.tab.incognito ? "privateFloat" : "lastFloat";
    const owner = { tabId: sender.tab.id, documentId: sender.documentId };
    chrome.storage.session.set({ [key]: owner, [last]: owner })
      .then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }
  if (!["read-speed", "save-speed", "forget-speed"].includes(message?.type)) return false;
  storageQueue = storageQueue.then(() => siteSpeed(message, sender)).catch(() => null);
  storageQueue.then(sendResponse).catch(() => {}); // 发起读取的文档可能已离开
  return true;
});

const badgeTimers = new Map();
function reportError(tabId, error) {
  const title = ERRORS[error] || ERRORS.failed;
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#b53e32" }).catch(() => {});
  chrome.action.setBadgeText({ tabId, text: "!" }).catch(() => {});
  chrome.action.setTitle({ tabId, title }).catch(() => {});
  clearTimeout(badgeTimers.get(tabId));
  badgeTimers.set(tabId, setTimeout(() => {
    badgeTimers.delete(tabId);
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    chrome.action.setTitle({ tabId, title: "" }).catch(() => {});
  }, 5000));
}

// 每个标签独立串行化，连续按两次开关键能对应一次打开和一次关闭。
const pending = new Map();
chrome.commands.onCommand.addListener((command, tab) => {
  if (!Number.isInteger(tab?.id) || tab.id < 0 || !Object.hasOwn(COMMAND_LABELS, command)) return;
  // 同一串按键只作用于最初的文档，等待期间导航或刷新不能把余下的指令送到新页。
  const queue = pending.get(tab.id) || {};
  const execute = async () => {
    const result = await runCommand(tab, command, undefined, queue);
    if (result.error) reportError(tab.id, result.error);
  };
  const task = (queue.tail ? queue.tail.then(execute) : execute()).finally(() => {
    if (queue.tail === task) pending.delete(tab.id);
  });
  queue.tail = task;
  pending.set(tab.id, queue);
  if (command === "toggle-pip") shortcuts().catch(() => {});
});
