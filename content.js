// 思源学堂课件下载助手 — content script / userscript body
// 在课件详情页 https://lms.xjtu.edu.cn/course/{cid}/learning-activity#/{aid}
// 为每个附件追加 ⬇ 下载按钮，调 /api/uploads/{id}/url 拿签名 URL 触发原生下载。
//
// v0.2 起新增"课程回放（lesson 类型）下载"，覆盖：
//   * 单 lesson 详情页：iframe 上方注入两路下载按钮（老师路 / 电脑路）
//   * Lesson 列表页 /course/{cid}/lesson#/：每行末注入 ⬇，点击展开两路选择气泡
//
// 此文件是单一来源（single source of truth）：
//   * 作为 Manifest V3 扩展的 content script 加载（见 manifest.json）
//   * 由 scripts/build-userscript.py 拼上 Tampermonkey 头后输出到
//     dist/xjtu-lms-downloader.user.js，供 userscript 用户使用
// 修改时切勿引入 chrome.* API。回放下载用到 GM_xmlhttpRequest（跨域调 RMS），
// 扩展版会检测缺失并降级展示提示，不影响 material 课件流程。

(() => {
  const TAG = '[XJTU LMS Downloader]';
  const DL_ATTR = 'data-xjtu-dl';
  const BAR_ATTR = 'data-xjtu-dl-bar';
  const LIST_BTN_FLAG = 'xjtuLessonBtn';
  const ROUTE_ACTIVITY = /^\/course\/(\d+)\/learning-activity\/?$/;
  const ROUTE_LESSON_LIST = /^\/course\/(\d+)\/lesson\/?$/;
  const HASH_RE = /^#\/(\d+)/;
  const OBSERVE_TIMEOUT_MS = 8000;
  const IFRAME_WAIT_MS = 6000;

  // ===== SVG 图标（跨浏览器渲染一致，避免 Unicode 字符的字体回退问题）=====
  const ICON_DOWNLOAD = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true" style="vertical-align:middle;display:inline-block;"><path d="M8 1a1 1 0 0 1 1 1v7.586l2.293-2.293a1 1 0 1 1 1.414 1.414l-4 4a1 1 0 0 1-1.414 0l-4-4a1 1 0 1 1 1.414-1.414L7 9.586V2a1 1 0 0 1 1-1zm-5 12h10a1 1 0 1 1 0 2H3a1 1 0 1 1 0-2z"/></svg>';
  const ICON_LOADING = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true" style="vertical-align:middle;display:inline-block;animation:xjtu-dl-spin 1s linear infinite;"><path d="M8 2a6 6 0 0 1 6 6 1 1 0 1 1-2 0 4 4 0 0 0-4-4 1 1 0 0 1 0-2z"/></svg>';
  const ICON_FAIL = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="18" height="18" fill="currentColor" aria-hidden="true" style="vertical-align:middle;display:inline-block;"><path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM7 4h2v5H7V4zm0 7h2v2H7v-2z"/></svg>';

  // 注入一次旋转动画 keyframes
  if (!document.getElementById('xjtu-dl-style')) {
    const st = document.createElement('style');
    st.id = 'xjtu-dl-style';
    st.textContent = '@keyframes xjtu-dl-spin { to { transform: rotate(360deg); } }';
    document.head.appendChild(st);
  }

  // ===== 路由检测 =====
  function detectPage() {
    const path = location.pathname;
    let m;
    if ((m = path.match(ROUTE_ACTIVITY))) {
      const hm = location.hash.match(HASH_RE);
      if (!hm) return { kind: 'none' };
      return { kind: 'activity', courseId: m[1], activityId: hm[1] };
    }
    if ((m = path.match(ROUTE_LESSON_LIST))) {
      return { kind: 'lesson_list', courseId: m[1] };
    }
    return { kind: 'none' };
  }

  // ===== 状态 =====
  let currentSig = null;
  let activeObserver = null;
  let activeTimeout = null;

  function disconnectObserver() {
    if (activeObserver) { activeObserver.disconnect(); activeObserver = null; }
    if (activeTimeout) { clearTimeout(activeTimeout); activeTimeout = null; }
  }
  function clearInjections() {
    document.querySelectorAll(`[${DL_ATTR}],[${BAR_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll(`[data-${LIST_BTN_FLAG}]`).forEach((el) => { delete el.dataset[LIST_BTN_FLAG]; });
  }
  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    const mb = bytes / 1024 / 1024;
    return mb < 1024 ? `${mb.toFixed(0)} MB` : `${(mb / 1024).toFixed(2)} GB`;
  }
  function triggerDownload(url, name) {
    const link = document.createElement('a');
    link.href = url;
    if (name) link.download = name;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  // ===== 通用：LMS 同源 API =====
  async function fetchActivity(activityId) {
    const r = await fetch(`/api/activities/${activityId}?sub_course_id=0`, { credentials: 'include' });
    if (!r.ok) throw new Error(`activity ${r.status}`);
    return r.json();
  }
  async function fetchUploadReferences(activityId) {
    const r = await fetch(`/api/activities/${activityId}/upload_references`, { credentials: 'include' });
    if (!r.ok) throw new Error(`upload_references ${r.status}`);
    const d = await r.json();
    return Array.isArray(d?.references) ? d.references : [];
  }
  async function fetchCourseActivities(courseId) {
    const r = await fetch(`/api/courses/${courseId}/activities?sub_course_id=0`, { credentials: 'include' });
    if (!r.ok) throw new Error(`activities ${r.status}`);
    return (await r.json()).activities || [];
  }
  async function fetchPlayerUrl(lessonActivityId) {
    const r = await fetch(`/api/lessons/${lessonActivityId}/player-url?from_page=course`, { credentials: 'include' });
    if (!r.ok) throw new Error(`player-url ${r.status}`);
    return (await r.json()).url;
  }

  // ===== Material 附件流程（v0.1.x）=====
  function findAttachmentRows() {
    return [...document.querySelectorAll('.attachment-body .attachment-row')];
  }
  function makeAttachmentAnchor(ref) {
    const a = document.createElement('a');
    a.innerHTML = ICON_DOWNLOAD;
    a.href = '#';
    a.setAttribute(DL_ATTR, '1');
    a.setAttribute('title', `下载 ${ref.upload?.name || ''}`);
    a.style.cssText = 'color:#2c84e6;cursor:pointer;margin-left:16px;text-decoration:none;user-select:none;display:inline-block;line-height:1;vertical-align:middle';
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      a.innerHTML = ICON_LOADING;
      try {
        const resp = await fetch(`/api/uploads/${ref.upload_id}/url`, { credentials: 'include' });
        if (!resp.ok) throw new Error(`uploads/${ref.upload_id}/url ${resp.status}`);
        const data = await resp.json();
        if (!data?.url) throw new Error('empty url');
        triggerDownload(data.url, ref.upload?.name || '');
        a.innerHTML = ICON_DOWNLOAD;
      } catch (err) {
        console.warn(TAG, '下载失败', ref.upload_id, err);
        a.innerHTML = ICON_FAIL;
        a.setAttribute('title', `下载失败：${err.message}`);
      }
    });
    return a;
  }
  function injectAttachmentButtons(refs) {
    const rows = findAttachmentRows();
    if (rows.length !== refs.length) return 0;
    let n = 0;
    for (let i = 0; i < refs.length; i++) {
      const row = rows[i], ref = refs[i];
      if (!ref.upload_id) continue;
      if (row.querySelector(`[${DL_ATTR}]`)) { n++; continue; }
      row.appendChild(makeAttachmentAnchor(ref));
      n++;
    }
    return n;
  }
  async function processMaterialActivity(activityId) {
    let refs;
    try { refs = await fetchUploadReferences(activityId); }
    catch (err) { console.warn(TAG, 'fetchReferences 失败', err); return; }
    if (refs.length === 0) return;
    console.log(TAG, `activity ${activityId} 共 ${refs.length} 个附件`);
    const tryIt = () => {
      const n = injectAttachmentButtons(refs);
      if (n === refs.length) { disconnectObserver(); console.log(TAG, `已注入 ${n} 个附件按钮`); return true; }
      return false;
    };
    if (tryIt()) return;
    activeObserver = new MutationObserver(() => tryIt());
    activeObserver.observe(document.body, { childList: true, subtree: true });
    activeTimeout = setTimeout(() => {
      const n = injectAttachmentButtons(refs);
      console.warn(TAG, `${OBSERVE_TIMEOUT_MS}ms 超时，注入 ${n}/${refs.length}`);
      disconnectObserver();
    }, OBSERVE_TIMEOUT_MS);
  }

  // ===== Lesson 回放流程（v0.2 新增）=====
  function parsePlayerUrl(playerUrl) {
    try {
      const u = new URL(playerUrl);
      const m = u.pathname.match(/lesson-activity\/([^/]+)\/detail/);
      return {
        replayCode: m ? m[1] : null,
        embedToken: u.searchParams.get('token'),
      };
    } catch { return { replayCode: null, embedToken: null }; }
  }

  // 跨域请求封装（Tampermonkey GM_xmlhttpRequest）
  // 扩展版没有这个 API，会抛出明确错误供 UI 提示用户切换 Tampermonkey
  function gmFetch({ url, method, headers }) {
    return new Promise((resolve, reject) => {
      const GM = typeof GM_xmlhttpRequest !== 'undefined' ? GM_xmlhttpRequest
        : (typeof window !== 'undefined' && window.GM_xmlhttpRequest) || null;
      if (!GM) {
        reject(new Error('Chrome 扩展版暂不支持回放下载，请改用 Tampermonkey 版本'));
        return;
      }
      GM({
        method: method || 'GET',
        url,
        headers: headers || {},
        timeout: 15000,
        onload: (r) => {
          if (r.status >= 200 && r.status < 300) {
            try { resolve(JSON.parse(r.responseText)); }
            catch { resolve(r.responseText); }
          } else { reject(new Error(`HTTP ${r.status}`)); }
        },
        onerror: () => reject(new Error('网络错误')),
        ontimeout: () => reject(new Error('请求超时')),
      });
    });
  }
  async function exchangeRmsUserJwt(embedToken) {
    const d = await gmFetch({
      url: `https://rms-v5.xjtu.edu.cn/api/v1/auth/embed-token?token=${encodeURIComponent(embedToken)}`,
    });
    if (!d?.data) throw new Error('embed-token 响应无 data');
    return d.data;
  }
  async function fetchLessonCaptureVideos(replayCode, lessonActivityId, userJwt) {
    const d = await gmFetch({
      url: `https://rms-v5.xjtu.edu.cn/api/embed/lesson-activities/captures/${replayCode}?lesson_activity_id=${lessonActivityId}`,
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    return d?.data?.videos || [];
  }
  async function loadLessonVideos(lessonActivityId) {
    const playerUrl = await fetchPlayerUrl(lessonActivityId);
    const { replayCode, embedToken } = parsePlayerUrl(playerUrl);
    if (!replayCode || !embedToken) throw new Error('解析 player-url 失败');
    const userJwt = await exchangeRmsUserJwt(embedToken);
    return fetchLessonCaptureVideos(replayCode, lessonActivityId, userJwt);
  }

  function describeLabel(label) {
    if (label === 'INSTRUCTOR') return { title: '老师路', desc: '教室画面 + 环境音' };
    if (label === 'ENCODER') return { title: '电脑路', desc: 'PPT 画面 + 麦克风音频' };
    return { title: label || '未知', desc: '' };
  }
  function makeLessonDetailButton(v) {
    const { title, desc } = describeLabel(v.label);
    const size = formatSize(v.size);
    const a = document.createElement('a');
    a.setAttribute(DL_ATTR, '1');
    a.href = v.download_url || '#';
    if (v.download_url) a.download = '';
    a.style.cssText = 'display:inline-flex;align-items:center;gap:8px;padding:8px 14px;background:#2c84e6;color:white;border-radius:6px;text-decoration:none;font-size:13px;line-height:1.2;font-family:inherit';
    a.innerHTML =
      `${ICON_DOWNLOAD}` +
      `<span style="color:white;font-weight:600">${title}</span>` +
      `<span style="opacity:0.92">${size}</span>` +
      `<span style="opacity:0.85;font-size:12px">· ${desc}</span>` +
      (v.is_best_audio ? '<span style="background:#fff3cd;color:#664d03;padding:2px 7px;border-radius:10px;font-size:11px;font-weight:600">♪ 最佳音质</span>' : '');
    return a;
  }
  function makeLessonBar(videos, lessonActivityId) {
    const bar = document.createElement('div');
    bar.setAttribute(BAR_ATTR, String(lessonActivityId));
    bar.style.cssText = 'padding:12px 14px;background:#eef6ff;border:1px solid #c8e0ff;border-radius:6px;margin:10px 0;display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-family:inherit';
    const title = document.createElement('div');
    title.style.cssText = 'width:100%;color:#333;font-size:13px';
    title.innerHTML = '<strong>下载课程回放</strong> <span style="color:#666;font-size:12px;">（两路都含音视频，自由选择；下载后可用本地播放器打开。需要自定义音视频组合？README 提供 ffmpeg 一行命令）</span>';
    bar.appendChild(title);
    for (const v of videos) bar.appendChild(makeLessonDetailButton(v));
    return bar;
  }
  function makeLessonErrorBar(err, lessonActivityId) {
    const bar = document.createElement('div');
    bar.setAttribute(BAR_ATTR, String(lessonActivityId));
    bar.style.cssText = 'padding:10px 14px;background:#fef0f0;border:1px solid #fbc4c4;border-radius:6px;margin:10px 0;color:#900;font-size:13px;font-family:inherit';
    bar.textContent = `回放下载不可用：${err.message}`;
    return bar;
  }
  function makeLessonLoadingBar(lessonActivityId) {
    const bar = document.createElement('div');
    bar.setAttribute(BAR_ATTR, String(lessonActivityId));
    bar.style.cssText = 'padding:10px 14px;background:#eef6ff;border:1px solid #c8e0ff;border-radius:6px;margin:10px 0;color:#2c84e6;font-size:13px;font-family:inherit';
    bar.innerHTML = `${ICON_LOADING} 正在获取回放下载链接…`;
    return bar;
  }
  function findLessonInsertAnchor() {
    // 优先：iframe 父级（保证 bar 紧贴播放器上方）
    const iframe = document.querySelector('iframe[src*="rms-v5.xjtu.edu.cn"]');
    if (iframe && iframe.parentElement) return { container: iframe.parentElement, before: iframe };
    // 兜底：主内容容器
    const mc = document.querySelector('.main-container');
    if (mc) return { container: mc, before: mc.firstElementChild };
    return null;
  }
  async function waitFor(predicate, timeoutMs, intervalMs) {
    const deadline = Date.now() + (timeoutMs || 5000);
    while (Date.now() < deadline) {
      const v = predicate();
      if (v) return v;
      await new Promise((r) => setTimeout(r, intervalMs || 200));
    }
    return null;
  }
  async function processLessonActivity(activityId) {
    // 等 iframe 渲染好（保证 bar 紧贴播放器上方插入）
    await waitFor(() => document.querySelector('iframe[src*="rms-v5.xjtu.edu.cn"]'), IFRAME_WAIT_MS, 200);
    const anchor = findLessonInsertAnchor();
    if (!anchor) { console.warn(TAG, 'lesson 找不到插入锚点'); return; }
    // 先插 loading bar
    const loadingBar = makeLessonLoadingBar(activityId);
    anchor.container.insertBefore(loadingBar, anchor.before);
    try {
      const videos = await loadLessonVideos(activityId);
      loadingBar.remove();
      if (!videos.length) {
        anchor.container.insertBefore(makeLessonErrorBar(new Error('未找到可下载视频'), activityId), anchor.before);
        return;
      }
      const bar = makeLessonBar(videos, activityId);
      anchor.container.insertBefore(bar, anchor.before);
      console.log(TAG, `lesson ${activityId} 注入 ${videos.length} 路下载按钮`);
    } catch (err) {
      loadingBar.remove();
      console.warn(TAG, 'lesson 加载失败', err);
      anchor.container.insertBefore(makeLessonErrorBar(err, activityId), anchor.before);
    }
  }

  // ===== Lesson 列表页 =====
  function makeLessonListButton(lessonActivityId) {
    const a = document.createElement('a');
    a.innerHTML = ICON_DOWNLOAD;
    a.href = '#';
    a.setAttribute(DL_ATTR, '1');
    a.setAttribute('title', '下载回放（点击展开两路）');
    a.style.cssText = 'color:#2c84e6;cursor:pointer;margin-left:16px;text-decoration:none;user-select:none;display:inline-block;line-height:1;vertical-align:middle;position:relative';
    let popup = null;
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (popup) { popup.remove(); popup = null; a.innerHTML = ICON_DOWNLOAD; return; }
      a.innerHTML = ICON_LOADING;
      try {
        const videos = await loadLessonVideos(lessonActivityId);
        a.innerHTML = ICON_DOWNLOAD;
        if (!videos.length) throw new Error('没有可下载视频');
        popup = document.createElement('div');
        popup.setAttribute(DL_ATTR, '1');
        popup.style.cssText = 'position:absolute;top:24px;right:0;z-index:9999;background:white;border:1px solid #ddd;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,0.15);padding:6px;display:flex;flex-direction:column;gap:2px;min-width:240px;font-family:inherit';
        for (const v of videos) {
          const { title, desc } = describeLabel(v.label);
          const size = formatSize(v.size);
          const item = document.createElement('a');
          item.href = v.download_url || '#';
          if (v.download_url) item.download = '';
          item.style.cssText = 'display:flex;align-items:center;gap:8px;padding:8px 10px;color:#2c84e6;text-decoration:none;font-size:13px;border-radius:4px';
          item.onmouseenter = () => { item.style.background = '#eef6ff'; };
          item.onmouseleave = () => { item.style.background = 'transparent'; };
          item.innerHTML =
            `${ICON_DOWNLOAD}` +
            `<div style="line-height:1.4"><strong>${title}</strong> <span style="color:#666">${size}</span>${v.is_best_audio ? ' <span title="最佳音质" style="color:#996600">♪</span>' : ''}<br>` +
            `<span style="font-size:11px;color:#888">${desc}</span></div>`;
          item.addEventListener('click', () => { setTimeout(() => { if (popup) { popup.remove(); popup = null; a.innerHTML = ICON_DOWNLOAD; } }, 100); });
          popup.appendChild(item);
        }
        a.parentElement.appendChild(popup);
        // 点击外部关闭气泡
        const onDocClick = (ev) => {
          if (popup && !popup.contains(ev.target) && ev.target !== a) {
            popup.remove(); popup = null; a.innerHTML = ICON_DOWNLOAD;
            document.removeEventListener('click', onDocClick, true);
          }
        };
        document.addEventListener('click', onDocClick, true);
      } catch (err) {
        a.innerHTML = ICON_FAIL;
        a.setAttribute('title', `加载失败：${err.message}`);
      }
    });
    return a;
  }
  async function processLessonList(courseId) {
    let lessons;
    try { lessons = (await fetchCourseActivities(courseId)).filter((a) => a.type === 'lesson'); }
    catch (err) { console.warn(TAG, 'lesson 列表 fetch 失败', err); return; }
    if (!lessons.length) return;
    const titleToId = new Map(lessons.map((l) => [l.title, l.id]));
    console.log(TAG, `lesson 列表 ${lessons.length} 节`);
    const tryIt = () => {
      const titleEls = [...document.querySelectorAll('a.title.ng-binding.ng-scope')];
      let n = 0;
      for (const el of titleEls) {
        const title = el.textContent.trim();
        const lessonId = titleToId.get(title);
        if (!lessonId) continue;
        if (el.dataset[LIST_BTN_FLAG]) { n++; continue; }
        const row = el.closest('[class*="lesson"], [class*="activity"], li');
        if (!row) continue;
        row.appendChild(makeLessonListButton(lessonId));
        el.dataset[LIST_BTN_FLAG] = '1';
        n++;
      }
      return n;
    };
    if (tryIt() === lessons.length) return;
    activeObserver = new MutationObserver(() => {
      if (tryIt() === lessons.length) { disconnectObserver(); console.log(TAG, '列表页所有 lesson 按钮已注入'); }
    });
    activeObserver.observe(document.body, { childList: true, subtree: true });
    activeTimeout = setTimeout(() => {
      const n = tryIt();
      console.warn(TAG, `lesson 列表 ${OBSERVE_TIMEOUT_MS}ms 超时，注入 ${n}/${lessons.length}`);
      disconnectObserver();
    }, OBSERVE_TIMEOUT_MS);
  }

  // ===== 主流程 =====
  async function run() {
    const page = detectPage();
    const sig = JSON.stringify(page);
    if (sig === currentSig) return;
    disconnectObserver();
    clearInjections();
    currentSig = sig;
    if (page.kind === 'none') return;

    if (page.kind === 'activity') {
      let activity;
      try { activity = await fetchActivity(page.activityId); }
      catch (err) { console.warn(TAG, 'activity fetch 失败', err); return; }
      if (activity?.type === 'lesson') {
        await processLessonActivity(page.activityId);
      } else {
        await processMaterialActivity(page.activityId);
      }
    } else if (page.kind === 'lesson_list') {
      await processLessonList(page.courseId);
    }
  }
  function safeRun() {
    Promise.resolve().then(run).catch((err) => console.warn(TAG, 'run 异常', err));
  }

  // ===== SPA URL 变化监听 =====
  // hashchange / popstate 不会被 history.pushState 触发，
  // LMS 课件列表 → 详情这种内部跳转用的是 pushState，
  // 所以 monkey-patch 让 pushState/replaceState 也派发事件。
  const LOCATION_EVENT = 'xjtu-lms-dl-locationchange';
  ['pushState', 'replaceState'].forEach((method) => {
    const orig = history[method];
    if (typeof orig !== 'function') return;
    history[method] = function (...args) {
      const ret = orig.apply(this, args);
      window.dispatchEvent(new Event(LOCATION_EVENT));
      return ret;
    };
  });
  window.addEventListener(LOCATION_EVENT, safeRun);
  window.addEventListener('hashchange', safeRun);
  window.addEventListener('popstate', safeRun);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeRun);
  } else {
    safeRun();
  }

  console.log(TAG, 'content script loaded');
})();
