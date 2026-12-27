// 只在用户展开「原站控制」时查找播放器内的控件。页面代码与 HTML 不进入扩展窗口。
(() => {
  if (globalThis.createLevitateSiteControls) return;
  const PLAYER = [
    "[data-player]", "[data-video-player]", "[data-player-root]", ".player", ".video-player",
    ".player-container", ".video-player-container", "#player", "#video-player", "#movie_player",
    ".html5-video-player", ".bpx-player-container", ".bilibili-player-video-wrap", ".video-js",
    ".plyr", ".dplayer", ".xgplayer", ".art-video-player", ".jwplayer", ".prism-player",
    ".txp_player", ".iqp-player", "media-controller", "media-player",
  ].join();
  const BUTTON = [
    "button", "select", 'input:is([type="button"],[type="checkbox"],[type="radio"],[type="range"])',
    '[role="button"]', '[role^="menuitem"]', '[role="switch"]', '[role="radio"]',
    '[role="checkbox"]', '[role="option"]', '[role="tab"]', "[aria-pressed]", "[aria-haspopup]",
    "[data-plyr]", "[data-quality]", "[data-player-control]", "[data-action]", "[tabindex][title]",
    "[tabindex][aria-label]", "div[title]", "span[title]", "[data-title]", "[data-tooltip]",
    ".bpx-player-ctrl-btn", ".bpx-player-ctrl-quality-menu-item", ".bpx-player-dm-switch",
    ".ytp-menuitem", ".ytp-panel-back-button", ".dplayer-icon", ".dplayer-quality-item",
    ".bpx-player-ctrl-quality", ".bpx-player-ctrl-subtitle", ".bpx-player-ctrl-setting", ".bpx-player-ctrl-eplist",
    ".dplayer-setting-item", ".vjs-menu-item", "xg-icon", "xg-select li", ".art-control",
    ".art-selector-item", ".quality-item", ".subtitle-item", ".episode-item",
  ].join();
  const MENU = '[role="menu"], [role="listbox"], .ytp-panel, .bpx-player-ctrl-quality-menu, .dplayer-quality-list, .vjs-menu, xg-select, .art-selector';
  const GROUP = ".bpx-player-ctrl-quality, .dplayer-quality, .vjs-menu-button, .art-control, .xgplayer-definition, .quality-selector, .subtitle-selector, .audio-selector";
  const CHOICE = ".bpx-player-ctrl-quality-menu-item, .dplayer-quality-item, .vjs-menu-item, .art-selector-item, xg-select li, [data-quality], .quality-item, .subtitle-item, [role=option], [role=menuitemradio]";
  const IGNORE = 'form, [form], a[href], [download], [inert], [hidden], [data-ad], [data-ad-slot], .video-ad, .ytp-ad-module, .ad-container, [contenteditable="true"]';
  const SENSITIVE = /登录|注册|充值|开通|购买|付费|订阅|支付|下单|打赏|送礼|删除|举报|收藏|点赞|投币|分享|下载|关注|发送|投稿|sign ?in|log ?in|subscribe|purchase|payment|delete|report|download|share|donate|shopping|checkout/i;
  const BASIC = /^(?:播放|暂停|继续播放|静音|取消静音|音量|播放进度|倍速|速度|播放速度|全屏|退出全屏|网页全屏|页面全屏|画中画|小窗播放|play|pause|mute|unmute|volume(?: level)?|seek|progress(?: bar)?|playback (?:speed|rate)|(?:(?:exit|enter) )?full ?screen|picture.in.picture|pip)(?:\s*[（(].*)?$/i;

  function areaOf(video) {
    // 不向上扩展到整页，也不把相邻播放器的控制条混进来。
    let area = video.parentNode, fallback;
    for (let i = 0; area && i < 9 && area !== document.body && area !== document.documentElement; i++) {
      if (area.querySelectorAll("video").length > 1) break;
      if (area instanceof ShadowRoot && area.querySelector(BUTTON)) return area;
      if (area.matches?.(PLAYER)) return area;
      if (!fallback && area.querySelector(BUTTON)) {
        const box = (area instanceof ShadowRoot ? area.host : area).getBoundingClientRect();
        const rect = video.getBoundingClientRect();
        if (box.width <= rect.width * 1.4 + 48 && box.height <= rect.height * 1.4 + 60) fallback = area;
      }
      area = area instanceof ShadowRoot ? area.host : area.parentNode;
    }
    if (!fallback && video.parentElement === document.body && document.querySelectorAll("video").length === 1) {
      return document.querySelector('body > :is([role="toolbar"], .video-controls, .player-controls)');
    }
    return fallback;
  }

  function standardName(el) {
    const key = String(el.className) + " " + (el.dataset.plyr || "");
    if (/subtitle|caption|subs-caps/i.test(key)) return "字幕";
    if (/chapters-button/i.test(key)) return "章节";
    if (/quality|definition/i.test(key)) return "画质";
    if (/audio-selector|audio-track|audio-button/i.test(key)) return "音轨";
    if (/danmu|danmaku|dm-switch/i.test(key)) return "弹幕";
    if (/setting/i.test(key)) return "设置";
    if (/eplist|playlist/i.test(key)) return "选集";
    if (/[-_]next\b/.test(key)) return "下一集";
    if (/[-_]prev(?:ious)?\b/.test(key)) return "上一集";
    if (/panel-back-button/.test(key)) return "返回上级";
    return "";
  }

  function nameOf(el) {
    if (el.matches(".vjs-menu-item")) return el.querySelector(".vjs-menu-item-text")?.innerText.trim().slice(0, 72);
    if (el.matches(".plyr__control--back")) return "返回上级";
    if (el.matches(".plyr__control--forward")) return el.querySelector("span")?.firstChild?.textContent.trim().slice(0, 72);
    const labelled = el.getAttribute("aria-labelledby");
    const root = el.getRootNode();
    const label = el.getAttribute("aria-label") || el.title || el.dataset.title || el.dataset.tooltip || el.dataset.balloon ||
      (labelled && labelled.split(/\s+/).map(id => root.getElementById(id)?.textContent).join(" ")) ||
      el.labels?.[0]?.innerText || el.querySelector("svg title, .vjs-control-text, .ytp-menuitem-label")?.textContent ||
      el.querySelector("img[alt]")?.alt || (el.type === "button" && el.value) ||
      (el.tagName !== "SELECT" && (el.innerText || el.dataset.quality));
    const text = label && label.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069\s]+/g, " ").trim();
    if (text && text.length <= 72) return text;
    return standardName(el);
  }

  function describe(el, choice = false) {
    if (!el.isConnected || el.closest(IGNORE)) return;
    if (!choice && (!el.getClientRects().length || getComputedStyle(el).visibility !== "visible")) return;
    if (el.matches('div[title],span[title],[data-title],[data-tooltip]') &&
        !el.matches('button,[tabindex],[role],[data-action],[aria-pressed],.bpx-player-ctrl-btn') &&
        (el.parentElement?.closest('button,[role="button"]') || getComputedStyle(el).cursor !== "pointer")) return;
    const label = nameOf(el);
    if (!label || SENSITIVE.test(label) || BASIC.test(label)) return;
    const disabled = el.matches(":disabled, .disabled, .is-disabled") || !!el.closest('[aria-disabled="true"]');
    const inMenu = !!el.closest(MENU) || el.matches('[role^="menuitem"],[role="option"]');
    const info = { label };
    if (disabled) info.disabled = true;
    if (inMenu) info.inMenu = true;
    const detail = el.querySelector(".ytp-menuitem-content, .plyr__menu__value")?.innerText.trim();
    if (detail && detail.length <= 24) info.detail = detail;
    if (el.tagName === "SELECT") {
      if (el.multiple) return;
      info.options = Array.from(el.options, option => ({
        label: option.label.trim().slice(0, 72),
        disabled: option.disabled || !!option.closest("optgroup:disabled,[hidden]") || SENSITIVE.test(option.label),
      }));
      info.value = el.selectedIndex;
    } else if (el.type === "range") {
      info.range = [el.min || "0", el.max || "100", el.step || "1"];
      info.value = el.valueAsNumber;
    } else {
      const checked = el.getAttribute("aria-checked") ?? el.getAttribute("aria-expanded") ??
        el.getAttribute("aria-pressed") ?? el.getAttribute("aria-selected");
      if (el.matches('input[type="radio"],input[type="checkbox"]')) info.active = el.checked;
      else if (el.matches(".dplayer-setting-item")) info.active = el.querySelector('input[type="checkbox"]')?.checked;
      else if (checked !== null) info.active = checked === "true";
      else if (el.matches(".active,.selected,.is-active,.is-selected,.vjs-selected,.bpx-state-active,.dplayer-quality-item-current,.art-current")) info.active = true;
    }
    return info;
  }

  globalThis.createLevitateSiteControls = (video, session, display, flash, prepareQuality) => {
    let last = "", timer, stopped = false, serial = 0;
    const ids = new WeakMap();
    // 静态菜单（如长选集列表）不必每秒重新构建。只等第一次变动，随后交给原有巡检。
    let checkAt = 0, loop;
    let observer;
    function invalidate() {
      observer?.disconnect();
      checkAt = 0;
    }
    function idOf(node) {
      if (!ids.has(node)) ids.set(node, ++serial);
      return ids.get(node);
    }
    function collect(watch = false) {
      const next = [];
      const area = areaOf(video);
      const roots = new Set(area ? [area] : []);
      if (area?.shadowRoot) roots.add(area.shadowRoot);
      // 只跟随播放器控件明确关联的弹出菜单，支持挂到 body 下的菜单。
      const seen = new Set();
      for (const root of roots) {
        for (const node of root.querySelectorAll("[aria-controls]")) {
          for (const id of node.getAttribute("aria-controls").split(/\s+/)) {
            const menu = node.getRootNode().getElementById(id);
            if (menu?.matches(MENU) && !root.contains(menu) && !menu.querySelector("video")) roots.add(menu);
          }
        }
        // 悬停菜单可在 CSS 中折叠。仅收集明确属于同一播放器选单的选项，保留其禁用状态。
        for (const group of root.querySelectorAll(GROUP)) {
          const label = standardName(group) || group.getAttribute("aria-label");
          if (!label || SENSITIVE.test(label) || !group.getClientRects().length || group.closest(IGNORE)) continue;
          const trigger = group.querySelector(":scope > button, .bpx-player-ctrl-quality-result");
          const choices = [], options = [];
          let value = -1;
          for (const el of group.querySelectorAll(CHOICE)) {
            if (el.closest(GROUP) !== group || !(el instanceof HTMLElement) || el.matches(".vjs-texttrack-settings")) continue;
            const option = describe(el, true);
            if (!option) continue;
            if (option.active || trigger?.innerText.trim() === option.label) value = options.length;
            choices.push(el);
            options.push({ id: idOf(el), label: option.label, disabled: option.disabled });
          }
          if (!choices.length) continue;
          if (value < 0) {
            choices.unshift(null);
            options.unshift({ id: -1, label: "请选择", disabled: true });
            value = 0;
          }
          seen.add(group);
          if (trigger) seen.add(trigger);
          choices.forEach(el => seen.add(el));
          const disabled = !!group.closest('[aria-disabled="true"], .disabled, .is-disabled');
          next.push({ choices, info: { id: idOf(group), label, options, value, disabled } });
        }
        for (const el of root.querySelectorAll(BUTTON)) {
          if (seen.has(el) || !(el instanceof HTMLElement)) continue;
          seen.add(el);
          const info = describe(el);
          if (!info) continue;
          info.id = idOf(el);
          info.options?.forEach((option, i) => { option.id = idOf(el.options[i]); });
          next.push({ el, info });
        }
      }
      next.sort((a, b) => Number(!!b.info.inMenu) - Number(!!a.info.inMenu));
      // 原生轨道不一定有网页按钮，直接使用当前播放器已经提供的轨道列表。
      const tracks = Array.from(video.textTracks).filter(t => t.kind === "captions" || t.kind === "subtitles");
      if (tracks.length && !area?.querySelector('.plyr__menu__container [data-plyr="language"]')) {
        next.push({ tracks, info: {
          id: "text", native: true, label: "字幕轨道", value: tracks.findIndex(t => t.mode === "showing") + 1,
          options: [{ id: 0, label: "关闭" }, ...tracks.map((t, i) => ({ id: idOf(t), label: t.label || t.language || "字幕 " + (i + 1) }))],
        } });
      }
      if (video.audioTracks?.length > 1) {
        const audio = Array.from(video.audioTracks);
        next.push({ audio, info: {
          id: "audio", native: true, label: "音轨", value: audio.findIndex(t => t.enabled),
          options: audio.map((t, i) => ({ id: idOf(t), label: t.label || t.language || "音轨 " + (i + 1) })),
        } });
      }
      if (Number.isFinite(video.duration) && !next.some(item => /循环|loop/i.test(item.info.label))) {
        next.push({ loop: true, info: { id: "loop", native: true, label: "循环播放", active: video.loop } });
      }
      // 只缓存独立的静态菜单。外接菜单或标签可能在容器外替换，表单和轨道也可直接改值。
      if (watch && roots.size === 1 && area?.contains(video) && !video.textTracks.length && !video.audioTracks?.length &&
          !area.querySelector("input,select,.dplayer-setting-item,[aria-controls],[aria-labelledby]")) {
        observer ??= new MutationObserver(invalidate);
        observer.observe(area, { attributes: true, childList: true, characterData: true, subtree: true });
        loop = video.loop;
        checkAt = performance.now() + 5000; // 定期复核外部 CSS 影响。
      }
      return next;
    }
    function inspect() {
      if (stopped) return;
      invalidate();
      let controls = [];
      try {
        if (video.isConnected) controls = collect(true).map(item => item.info);
      } catch { /* 不兼容的网页控件不能影响画面传送和换集。 */ }
      const key = JSON.stringify(controls);
      if (last !== key) {
        last = key;
        display({ session, controls });
      }
    }

    function activate(action) {
      if (stopped || action?.session !== session || !video.isConnected || video.error) return;
      try {
        // 点击时重新限定播放器区域，并核对真实节点。即使换成同名按钮也不会套用旧操作。
        const item = collect().find(entry => String(entry.info.id) === action.id);
        const option = item?.info.options?.[action.value];
        if (!item || item.info.disabled || item.info.label !== action.label ||
            (item.info.options && (!option || option.disabled || option.id !== action.optionId || option.label !== action.optionLabel))) {
          flash("原站控件已变化，请重新选择");
          last = "";
          return inspect();
        }
        const { info, el, choices, tracks, audio, loop } = item;
        const value = action.value;
        // 下拉框或滑块已经在浮窗改变。原站拒绝操作时也要回传原值。
        if (info.options || info.range) last = "";
        if ((info.options && /画质|清晰度|分辨率|quality|resolution/i.test(info.label)) ||
            el?.matches('[data-plyr="quality"], [data-quality], .quality-item') ||
            (info.inMenu && /^\d{3,4}p\b/i.test(info.label))) prepareQuality();
        if (loop) video.loop = !video.loop;
        else if (choices) choices[value].click();
        else if (tracks) {
          tracks.forEach((t, i) => { t.mode = i + 1 === value ? "showing" : "disabled"; });
        } else if (audio) audio[value].enabled = true;
        else {
          if (info.options || info.range) {
            if (info.range) {
              if (!Number.isFinite(value)) return;
              el.valueAsNumber = value;
            } else el.selectedIndex = value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          } else el.click();
        }
      } catch { flash("该控件需要在原网页操作"); }
      // 等待站点的点击处理、异步菜单和动画。面板保持打开时复用原有的低频巡检。
      clearTimeout(timer);
      timer = setTimeout(inspect, 160);
      inspect();
    }
    function poll() {
      if (video.loop !== loop || performance.now() >= checkAt || video.textTracks.length || video.audioTracks?.length) inspect();
    }
    function stop() {
      stopped = true;
      invalidate();
      clearTimeout(timer);
    }
    inspect();
    return { poll, activate, stop };
  };
})();
