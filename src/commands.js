// 两个入口都在用户触发命令的扩展上下文里调用 executeScript。
// 先在各文档只读查找，再只让选中的文档执行一次，避免嵌入页重复开窗。
const ERRORS = {
  unavailable: "此页面不允许扩展操作。请在普通视频网页使用，并检查网站访问权限。",
  missing: "没有找到可用视频。请先在网页中播放视频。",
  changed: "网页中的视频已切换，请重新选择。",
  blocked: "小窗被拦截。请点击网页右上角的重试按钮，或允许此网站弹出窗口。",
  protected: "此视频使用受保护的播放方式，请在原网页观看。",
  unsupported: "无法显示此视频，原网页仍可正常操作。",
  inactive: "请先打开视频窗口。",
  speed: "当前播放器不支持这个倍速。",
  forget: "清除本站倍速失败，请稍后重试。",
  resize: "未能调整大小，请拖动窗口边缘。",
  failed: "操作未完成，请刷新视频网页后重试。",
};

async function inspectTab(tabId, mode) {
  const inspect = target => chrome.scripting.executeScript({
    target, args: [mode],
    func: mode => globalThis.levitate?.inspect(mode) ?? null,
  });
  // 部分站点混有权限受限的 frame；至少保留对主文档的访问。
  let frames = await inspect({ tabId, allFrames: true }).catch(() => inspect({ tabId }));
  // 安装或更新之前就已打开的页面，没有新的静态内容脚本。
  if (mode !== "owner") {
    const missing = frames.filter(f => !f.result && f.documentId);
    const extra = await Promise.all(missing.map(async ({ documentId }) => {
      const target = { tabId, documentIds: [documentId] };
      try {
        await chrome.scripting.executeScript({ target, files: ["media.js"] });
        return await inspect(target);
      } catch {
        return []; // 忽略已导航、销毁或无权限的子文档
      }
    }));
    frames.push(...extra.flat());
  }
  return frames.flatMap(({ documentId, result }) =>
    (result || []).map(item => ({ ...item, tabId, documentId })));
}

async function listVideos(tab, mode = "picker") {
  if (!Number.isInteger(tab?.id) || tab.id < 0) return { error: "unavailable" };
  try {
    // 扩展浮窗有自己的标签页，快捷键应送回创建它的那个文档。
    if (tab.url?.startsWith(chrome.runtime.getURL("float.html?"))) {
      const params = new URL(tab.url).searchParams;
      const owner = await inspectTab(Number(params.get("tab")), "owner");
      const active = owner.find(v => v.documentId === params.get("doc") && v.sessionId === params.get("id"));
      return active ? { videos: [active] } : { error: "inactive" };
    }
    // 从小窗内按浏览器快捷键时，真正的播放器仍在 opener 的某一帧。
    if (tab.title === "Levitate Video" || !tab.url || tab.url === "about:blank") {
      const key = tab.incognito ? "privateOwner" : "owner";
      const saved = tab.openerTabId == null ? (await chrome.storage.session.get(key))[key] : null;
      const tabId = tab.openerTabId ?? saved?.tabId;
      if (Number.isInteger(tabId) && tabId !== tab.id) {
        const owner = await inspectTab(tabId, "owner").catch(() => []);
        const active = owner.find(v => v.focused && (!saved || saved.documentId === v.documentId));
        if (active) return { videos: [active] };
      }
    }
    const videos = await inspectTab(tab.id, mode);
    const active = videos.find(v => v.active);
    if (active) return { videos: [active] };
    videos.sort((a, b) => b.score - a.score);
    return videos.length ? { videos } : { error: "missing" };
  } catch {
    return { error: "unavailable" };
  }
}

// 重新核对扩展窗口的文档和会话，避免对已经被浏览器复用的窗口 ID 执行操作。
async function findFloat(tab, { id = null, doc = null, lookup = null } = {}) {
  const incognito = !!tab.incognito;
  const key = incognito ? "privateFloat" : "lastFloat";
  const ownerKey = incognito ? "privateOwner" : "owner";
  const [contexts, stored] = await Promise.all([
    chrome.runtime.getContexts({ incognito }), id ? {} : chrome.storage.session.get([key, ownerKey]),
  ]);
  const last = stored[key];
  const floats = [];
  for (const context of contexts) {
    if (context.windowId < 0 || !context.documentUrl?.startsWith(chrome.runtime.getURL("float.html?"))) continue;
    const p = new URL(context.documentUrl).searchParams;
    const owner = Number(p.get("tab"));
    if (id && (p.get("id") !== id || (doc && (p.get("doc") !== doc || tab.id !== owner)))) continue;
    floats.push({ windowId: context.windowId, owner, tab: context.tabId, id: p.get("id") });
  }
  if (id) return floats[0];
  // 兼容窗不在扩展窗口列表里。优先当前标签的会话，工具栏复用已发起的查询。
  const current = (await (lookup || listVideos(tab, "owner"))).videos?.[0];
  if (current?.active) return current.sessionId ? floats.find(f => f.id === current.sessionId) : current;
  const local = floats.find(f => f.owner === tab.id || f.tab === tab.id);
  if (local) return local;
  const recent = floats.find(f => f.id === last?.id);
  if (recent) return recent;
  // 最后使用的普通窗关掉后，仍可找回此前的兼容窗。导航后旧文档不再匹配。
  const owner = last?.documentId ? last : stored[ownerKey];
  if (owner?.documentId && owner.tabId !== tab.id) {
    const owners = await inspectTab(owner.tabId, "owner").catch(() => []);
    const legacy = owners.find(v => v.documentId === owner.documentId && !v.sessionId);
    if (legacy) return legacy;
  }
  return floats[0];
}

async function focusFloat(tab, id, doc) {
  try {
    const target = await findFloat(tab, { id, doc });
    if (!target) return { error: "inactive" };
    if (target.windowId !== undefined) {
      // 置顶时普通浮窗停在后台。优先找回它所属的画中画，避免同时弹出两个窗口。
      const pinned = await chrome.runtime.sendMessage({ type: "focus-pinned", id: target.id }).catch(() => false);
      if (!pinned) {
        const current = await chrome.windows.get(target.windowId);
        const change = current.state === "minimized" ? { state: "normal", focused: true } : { focused: true };
        await chrome.windows.update(current.id, change);
      }
      // 已经聚焦的窗口不一定再次收到 focus 事件。
      const key = tab.incognito ? "privateFloat" : "lastFloat";
      await chrome.storage.session.set({ [key]: { id: target.id } }).catch(() => {});
      return { focused: true };
    }
    return runCommand(tab, "focus-float", target);
  } catch { return { error: "inactive" }; }
}

let playerStyle, keyText = "", keyReadAt = -Infinity;
async function windowShortcut() {
  if (performance.now() - keyReadAt > 1500) {
    const keys = await shortcuts().catch(() => ({}));
    keyText = splitShortcut(keys["toggle-pip"]).join("+");
    keyReadAt = performance.now();
  }
  return keyText;
}

async function getPlayerStyle() {
  if (!playerStyle) {
    const response = await fetch(chrome.runtime.getURL("player.css"));
    if (!response.ok) throw new Error("player.css");
    playerStyle = await response.text();
  }
  return playerStyle;
}

async function runCommand(tab, command, selected, queue) {
  try {
    if (command === "focus-float" && !selected) return focusFloat(tab);
    if (!selected) {
      const list = await listVideos(tab, command.startsWith("speed-") ? "speed" : "window");
      if (list.error) return list;
      selected = list.videos[0];
    } else if (!selected.active) {
      // 旧面板还停在主文档时，快捷键可能已打开子文档的播放器，反之亦然。
      const owners = await inspectTab(selected.tabId, "owner");
      if (owners.length) return { error: "changed" };
    }
    const { tabId, documentId, id } = selected;
    if (queue) {
      if (queue.documentId && queue.documentId !== documentId) return { error: "changed" };
      queue.documentId = documentId;
    }
    const target = { tabId, documentIds: [documentId] };
    const options = { generation: selected.generation };
    if ((command === "toggle-pip" && !selected.active) || command === "compatibility") {
      const compatibility = command === "compatibility";
      const files = compatibility
        ? ["window-layout.js", "speed-control.js", "gestures.js", "player.js", "view.js", "compat.js"]
        : ["video-utils.js", "playback.js", "site-controls.js", "source.js", "frames.js", "projection.js"];
      const [settings, css] = await Promise.all([
        getSettings(), compatibility ? getPlayerStyle() : null,
        (compatibility ? selected.playerReady : selected.projectionReady)
          ? null : chrome.scripting.executeScript({ target, files }),
      ]);
      settings.privateWindow = !!tab.incognito;
      Object.assign(options, { settings, css, compatibility, sessionId: selected.sessionId || null });
    } else if (command.startsWith("speed-") && !selected.active) {
      options.openKey = await windowShortcut();
    }
    const [reply] = await chrome.scripting.executeScript({
      target,
      args: [command, id, options],
      func: (cmd, videoId, opts) => globalThis.levitate?.run(cmd, videoId, opts),
    });
    return reply?.result || { error: "changed" };
  } catch {
    return { error: "failed" };
  }
}
