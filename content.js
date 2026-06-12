// 思源学堂课件下载助手 — content script / userscript body
// 在课件详情页 https://lms.xjtu.edu.cn/course/{cid}/learning-activity#/{aid}
// 为每个附件追加 ⬇ 下载按钮，调 /api/uploads/{id}/url 拿签名 URL 触发原生下载。
//
// v0.2 起新增"课程回放（lesson 类型）下载"，覆盖：
//   * 单 lesson 详情页：iframe 上方注入两路下载按钮（老师路 / 电脑路）
//   * Lesson 列表页 /course/{cid}/lesson#/：每行末注入 ⬇，点击展开两路选择气泡
//
// v0.3 起附件下载改为 DOM-driven —— 不再依赖路由，扫所有 .attachment-body .attachment-row
// 并通过 AngularJS scope 读 upload.id。自动覆盖：
//   * /learning-activity#/{aid}              单课件详情
//   * /learning-activity/full-screen#/{aid}  章节页跳转的全屏视图
//   * /courseware#/                          课件总览页（"查看文件"折叠展开）
//   * /content#/                             章节页（同样有"查看文件"）
//
// 此文件是单一来源（single source of truth）：
//   * 作为 Manifest V3 扩展的 content script 加载（见 manifest.json）
//   * 由 scripts/build-userscript.py 拼上 Tampermonkey 头后输出到
//     dist/xjtu-lms-downloader.user.js，供 userscript 用户使用
// 修改时切勿引入 chrome.* API。回放下载用到 GM_xmlhttpRequest（跨域调 RMS），
// 扩展版会检测缺失并降级展示提示，不影响 material 课件流程。

(() => {
  const TAG = '[XJTU LMS Downloader]';
  const ATT_ATTR = 'data-xjtu-att';        // 附件按钮专用 marker（v0.3）
  const CB_ATTR = 'data-xjtu-cb';          // 批量选择复选框 marker（v0.4）
  const DL_ATTR = 'data-xjtu-dl';          // lesson 按钮 / popup marker
  const BAR_ATTR = 'data-xjtu-dl-bar';     // lesson 下载条 marker
  const LIST_BTN_FLAG = 'xjtuLessonBtn';   // lesson 列表行 dataset flag
  const ROUTE_ACTIVITY = /^\/course\/(\d+)\/learning-activity(?:\/full-screen)?\/?$/;
  const ROUTE_LESSON_LIST = /^\/course\/(\d+)\/lesson\/?$/;
  const HASH_RE = /^#\/(\d+)/;
  const ATTACHMENT_SCAN_THROTTLE_MS = 200;
  const LESSON_OBSERVE_TIMEOUT_MS = 8000;
  const IFRAME_WAIT_MS = 6000;
  const BATCH_THROTTLE_MS = 700;           // 批量下载逐项触发间隔（避免浏览器丢下载）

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

  // ===== 跨沙箱拿页面 window =====
  // Tampermonkey 在 @grant 了任意 GM_* API 时会把脚本放进沙箱，沙箱里的
  // `window` 是个 wrapper，拿不到页面挂在 window 上的库（如 angular）。
  // unsafeWindow 才是真正的页面 window。Chrome 扩展（content script）没有
  // unsafeWindow，但扩展环境也是 isolated world 同样拿不到页面 angular —
  // 解决：注入一个 <script> 到页面执行环境（page context）来读，再通过
  // dataset 把结果回传给 isolated world。
  // 简化：只在 Tampermonkey 沙箱场景下需要 unsafeWindow；Chrome 扩展场景
  // 用 wrappedJSObject 风格 fallback（FF）或注入 <script>（Chrome）。
  // 但目前 README 已经明确扩展版不支持 lesson 回放，附件流程在扩展版需要
  // 同样的 page-context 注入。MVP 先用 unsafeWindow 修 Tampermonkey 这条
  // 主路径；扩展版的 page-context 注入留 v0.3.2。
  const pageWindow = (typeof unsafeWindow !== 'undefined') ? unsafeWindow : window;

  // ===== 路由检测（仅用于 lesson 流程）=====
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

  // ===== 状态（仅 lesson 流程使用）=====
  let currentSig = null;
  let lessonObserver = null;
  let lessonTimeout = null;

  function disconnectLessonObserver() {
    if (lessonObserver) { lessonObserver.disconnect(); lessonObserver = null; }
    if (lessonTimeout) { clearTimeout(lessonTimeout); lessonTimeout = null; }
  }
  function clearLessonInjections() {
    // 只清 lesson 相关的 UI（DL_ATTR + BAR_ATTR + LIST_BTN_FLAG + 视频批量条/复选框）；
    // 附件按钮（ATT_ATTR）由 attachment observer 管理，不动。
    document.querySelectorAll(`[${DL_ATTR}],[${BAR_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll(`[data-${LIST_BTN_FLAG}]`).forEach((el) => { delete el.dataset[LIST_BTN_FLAG]; });
    const vbar = document.getElementById('xjtu-video-bar');
    if (vbar) vbar.remove();
    document.querySelectorAll(`[${VIDEO_CB_ATTR}]`).forEach((el) => el.remove());
    resetVideoSelection();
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

  // ===== 附件按钮渲染（v0.1 起的样式，标记切到 ATT_ATTR）=====
  function makeAttachmentAnchor(uploadId, uploadName) {
    const a = document.createElement('a');
    a.innerHTML = ICON_DOWNLOAD;
    a.href = '#';
    a.setAttribute(ATT_ATTR, '1');
    a.setAttribute('title', `下载 ${uploadName || ''}`);
    a.style.cssText = 'color:#2c84e6;cursor:pointer;margin-left:16px;text-decoration:none;user-select:none;display:inline-block;line-height:1;vertical-align:middle';
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      a.innerHTML = ICON_LOADING;
      try {
        const resp = await fetch(`/api/uploads/${uploadId}/url`, { credentials: 'include' });
        if (!resp.ok) throw new Error(`uploads/${uploadId}/url ${resp.status}`);
        const data = await resp.json();
        if (!data?.url) throw new Error('empty url');
        triggerDownload(data.url, uploadName || '');
        a.innerHTML = ICON_DOWNLOAD;
      } catch (err) {
        console.warn(TAG, '下载失败', uploadId, err);
        a.innerHTML = ICON_FAIL;
        a.setAttribute('title', `下载失败：${err.message}`);
      }
    });
    return a;
  }

  // ===== 附件流程（v0.3 DOM-driven）=====
  // 扫所有 .attachment-body .attachment-row，从 AngularJS scope 拿 upload.id 注入按钮。
  // 不依赖路由，自动覆盖详情页 / 全屏页 / 课件总览 / 章节页。
  function injectAttachments() {
    const rows = document.querySelectorAll('.attachment-body .attachment-row');
    if (rows.length === 0) return 0;
    let injected = 0, pending = 0, sawAngular = false;
    for (const row of rows) {
      if (row.querySelector(`[${ATT_ATTR}]`)) continue;
      pending++; // 本轮待注入的行（已注入的行在上面 continue 掉，不计）
      let upload;
      try {
        const ng = pageWindow.angular;
        if (ng) sawAngular = true;
        upload = ng?.element?.(row)?.scope?.()?.upload;
      } catch { continue; }
      if (!upload?.id || !upload?.name) continue;
      row.appendChild(makeAttachmentCheckbox(upload));
      row.appendChild(makeAttachmentAnchor(upload.id, upload.name));
      injected++;
    }
    if (injected > 0) {
      console.log(TAG, `附件注入 ${injected} 个（DOM 内总 .attachment-row=${rows.length}）`);
    } else if (pending > 0 && !sawAngular) {
      // 只在"确有待注入的行、却因 angular 不可达而一个没注入成功"时才告警；
      // 稳态下所有行都已注入（pending=0），不再每个扫描 tick 误刷此条。
      console.warn(TAG, '检测到 .attachment-row 但拿不到 angular —— 可能 Tampermonkey 沙箱阻断了 pageWindow 访问');
    }
    return injected;
  }

  // 长期 MutationObserver + throttle：DOM 任何变化都触发扫描，但 200ms 内只跑一次
  let attachmentScanScheduled = false;
  function scheduleAttachmentScan() {
    if (attachmentScanScheduled) return;
    attachmentScanScheduled = true;
    setTimeout(() => {
      attachmentScanScheduled = false;
      try { injectAttachments(); updateBatchBar(); } catch (err) { console.warn(TAG, 'attachment 扫描异常', err); }
    }, ATTACHMENT_SCAN_THROTTLE_MS);
  }
  function startAttachmentObserver() {
    // 等 body 就绪
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', startAttachmentObserver, { once: true });
      return;
    }
    new MutationObserver(scheduleAttachmentScan).observe(document.body, { childList: true, subtree: true });
    injectAttachments(); // 也立即跑一次（应对 DOM 已经渲染好的场景）
    updateBatchBar();
  }

  // ===== 批量选择 & 一键下载（v0.4）=====
  // 复选框注入到每个 .attachment-row（与 ⬇ 同生命周期），选择态按 uploadId 跟踪，
  // 不依赖 DOM 节点——Angular 重渲染后由 injectAttachments 重新注入并恢复勾选态。
  // 下载走节流串行队列：逐个调同源 /api/uploads/{id}/url 再 triggerDownload，与单个
  // ⬇ 完全相同的机制，无需跨域 fetch / GM / @connect。个别附件因所属单元未发布而
  // 返回 403（既有限制）会被收集进失败列表，结尾汇总并可重试。
  const selected = new Map();   // uploadId -> { id, name, size }
  let barRefs = null;           // 浮动工具条的 DOM 引用集合（懒建）
  let batchRunning = false;
  let batchCancelled = false;

  function makeAttachmentCheckbox(upload) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute(CB_ATTR, '1');
    cb.dataset.uploadId = String(upload.id);
    cb.title = '勾选以批量下载';
    cb.checked = selected.has(upload.id);
    cb.style.cssText = 'margin-left:14px;width:16px;height:16px;cursor:pointer;vertical-align:middle;accent-color:#2c84e6';
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) selected.set(upload.id, { id: upload.id, name: upload.name, size: upload.size || 0 });
      else selected.delete(upload.id);
      updateBatchBar();
    });
    return cb;
  }

  function syncCheckboxes() {
    document.querySelectorAll(`[${CB_ATTR}]`).forEach((cb) => {
      cb.checked = selected.has(Number(cb.dataset.uploadId));
    });
  }

  function pageHasAttachments() {
    return !!document.querySelector('.attachment-body .attachment-row');
  }

  // 选中本页 DOM 内所有附件（含"查看文件"折叠未展开的——Angular 已预渲染进 DOM）。
  function selectAllOnPage() {
    const rows = document.querySelectorAll('.attachment-body .attachment-row');
    let added = 0;
    for (const row of rows) {
      let upload;
      try { upload = pageWindow.angular?.element?.(row)?.scope?.()?.upload; } catch { continue; }
      if (!upload?.id || !upload?.name) continue;
      if (!selected.has(upload.id)) added++;
      selected.set(upload.id, { id: upload.id, name: upload.name, size: upload.size || 0 });
    }
    console.log(TAG, `全选本页：共选中 ${selected.size} 项（本次新增 ${added}，DOM 内 .attachment-row=${rows.length}）`);
    syncCheckboxes();
    updateBatchBar();
  }

  function clearSelection() {
    selected.clear();
    syncCheckboxes();
    updateBatchBar();
  }

  function ensureBatchBar() {
    if (barRefs && document.body && document.body.contains(barRefs.root)) return barRefs;
    const root = document.createElement('div');
    root.id = 'xjtu-batch-bar';
    root.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483646;background:#fff;border:1px solid #c8e0ff;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,0.18);padding:12px 14px;font-family:system-ui,-apple-system,sans-serif;font-size:13px;color:#333;max-width:420px';

    const selRow = document.createElement('div');
    selRow.style.cssText = 'display:flex;gap:10px;align-items:center;flex-wrap:wrap';
    const info = document.createElement('div');
    info.style.cssText = 'min-width:150px';
    const btnAll = document.createElement('button');
    btnAll.textContent = '全选本页';
    const btnClear = document.createElement('button');
    btnClear.textContent = '清空';
    [btnAll, btnClear].forEach((b) => { b.style.cssText = 'padding:6px 10px;border:1px solid #d0d7de;background:#f6f8fa;border-radius:6px;cursor:pointer;font-size:13px;color:#333'; });
    const btnDl = document.createElement('button');
    btnDl.style.cssText = 'padding:6px 14px;border:none;background:#2c84e6;color:#fff;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600;display:inline-flex;align-items:center;gap:6px';
    btnDl.innerHTML = `${ICON_DOWNLOAD}<span>下载选中</span>`;
    selRow.append(info, btnAll, btnClear, btnDl);

    const progRow = document.createElement('div');
    progRow.style.cssText = 'display:none;flex-direction:column;gap:8px';
    const progText = document.createElement('div');
    progText.style.cssText = 'color:#333;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:392px';
    const progTrack = document.createElement('div');
    progTrack.style.cssText = 'height:6px;background:#e6eef7;border-radius:3px;overflow:hidden';
    const progFill = document.createElement('div');
    progFill.style.cssText = 'height:100%;width:0%;background:#2c84e6;transition:width .2s';
    progTrack.appendChild(progFill);
    const btnCancel = document.createElement('button');
    btnCancel.textContent = '取消';
    btnCancel.style.cssText = 'align-self:flex-start;padding:5px 10px;border:1px solid #d0d7de;background:#f6f8fa;border-radius:6px;cursor:pointer;font-size:12px;color:#333';
    progRow.append(progText, progTrack, btnCancel);

    root.append(selRow, progRow);
    (document.body || document.documentElement).appendChild(root);

    btnAll.addEventListener('click', selectAllOnPage);
    btnClear.addEventListener('click', clearSelection);
    btnDl.addEventListener('click', () => { if (selected.size) startBatch([...selected.values()]); });
    btnCancel.addEventListener('click', () => { batchCancelled = true; btnCancel.textContent = '正在取消…'; btnCancel.disabled = true; });

    barRefs = { root, selRow, info, btnAll, btnClear, btnDl, progRow, progText, progFill, btnCancel };
    return barRefs;
  }

  function updateBatchBar() {
    if (!pageHasAttachments() && selected.size === 0) {
      if (barRefs && barRefs.root && !batchRunning) barRefs.root.style.display = 'none';
      return;
    }
    const refs = ensureBatchBar();
    if (!batchRunning) {
      refs.root.style.display = 'block';
      refs.selRow.style.display = 'flex';
      refs.progRow.style.display = 'none';
    }
    const empty = selected.size === 0;
    let total = 0;
    selected.forEach((v) => { total += (v.size || 0); });
    const sizeStr = formatSize(total);
    refs.info.innerHTML = empty
      ? '<span style="color:#666">勾选课件批量下载</span>'
      : `已选 <b>${selected.size}</b> 项${sizeStr ? ` · 共约 <b>${sizeStr}</b>` : ''}`;
    refs.btnClear.style.display = empty ? 'none' : '';
    refs.btnDl.disabled = empty;
    refs.btnDl.style.opacity = empty ? '0.5' : '1';
    refs.btnDl.style.cursor = empty ? 'not-allowed' : 'pointer';
    refs.btnDl.querySelector('span').textContent = empty ? '下载选中' : `下载选中 (${selected.size})`;
  }

  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  async function fetchUploadUrl(id) {
    const r = await fetch(`/api/uploads/${id}/url`, { credentials: 'include' });
    if (!r.ok) {
      let msg = `HTTP ${r.status}`;
      try { const d = await r.json(); if (d?.message) msg = d.message; } catch { /* 非 JSON 错误体 */ }
      throw new Error(msg);
    }
    const d = await r.json();
    if (!d?.url) throw new Error('empty url');
    return d.url;
  }

  async function startBatch(items) {
    if (batchRunning) return;
    items = (items || []).filter((it) => it && it.id);
    if (!items.length) return;
    batchRunning = true;
    batchCancelled = false;

    const refs = ensureBatchBar();
    const oldSummary = refs.root.querySelector('[data-xjtu-summary]');
    if (oldSummary) oldSummary.remove();
    refs.root.style.display = 'block';
    refs.selRow.style.display = 'none';
    refs.progRow.style.display = 'flex';
    refs.progFill.style.width = '0%';
    refs.btnCancel.disabled = false;
    refs.btnCancel.textContent = '取消';

    const failures = [];
    let ok = 0;
    for (let i = 0; i < items.length; i++) {
      if (batchCancelled) break;
      const it = items[i];
      refs.progText.textContent = `下载中 ${i + 1}/${items.length} · ${it.name || ('#' + it.id)}`;
      refs.progFill.style.width = `${Math.round((i / items.length) * 100)}%`;
      try {
        const url = await fetchUploadUrl(it.id);
        triggerDownload(url, it.name || '');
        ok++;
      } catch (err) {
        console.warn(TAG, '批量下载失败', it.id, it.name, err);
        failures.push({ id: it.id, name: it.name, size: it.size, error: err.message });
      }
      if (i < items.length - 1 && !batchCancelled) await sleep(BATCH_THROTTLE_MS);
    }
    refs.progFill.style.width = '100%';
    batchRunning = false;
    showBatchSummary(ok, failures, items.length, batchCancelled);
  }

  function showBatchSummary(ok, failures, total, cancelled) {
    const refs = ensureBatchBar();
    refs.progRow.style.display = 'none';
    refs.selRow.style.display = 'flex';
    updateBatchBar();

    const prev = refs.root.querySelector('[data-xjtu-summary]');
    if (prev) prev.remove();
    const summary = document.createElement('div');
    summary.setAttribute('data-xjtu-summary', '1');
    summary.style.cssText = 'margin-top:8px;padding:8px 10px;border-radius:6px;font-size:12px;line-height:1.5;max-height:160px;overflow:auto;' +
      (failures.length ? 'background:#fff7e6;border:1px solid #ffd591;color:#874d00' : 'background:#f0fbf0;border:1px solid #b7eb8f;color:#237804');
    let html = `<b>${cancelled ? '已取消' : '完成'}</b>：成功 ${ok}/${total}`;
    if (failures.length) {
      html += ` · 失败 ${failures.length}<br>` +
        failures.map((f) => `· ${f.name || ('#' + f.id)}（${f.error}）`).join('<br>');
    }
    summary.innerHTML = html;
    if (failures.length) {
      const retry = document.createElement('button');
      retry.textContent = `重试失败项 (${failures.length})`;
      retry.style.cssText = 'margin-top:8px;padding:5px 12px;border:none;background:#fa8c16;color:#fff;border-radius:6px;cursor:pointer;font-size:12px';
      retry.addEventListener('click', () => { summary.remove(); startBatch(failures.map((f) => ({ id: f.id, name: f.name, size: f.size }))); });
      summary.appendChild(document.createElement('br'));
      summary.appendChild(retry);
    } else {
      setTimeout(() => { if (summary.isConnected) summary.remove(); }, 6000);
    }
    refs.root.appendChild(summary);
  }

  // ===== Lesson 回放流程（v0.2 新增，v0.3 保持不变）=====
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
    const iframe = document.querySelector('iframe[src*="rms-v5.xjtu.edu.cn"]');
    if (iframe && iframe.parentElement) return { container: iframe.parentElement, before: iframe };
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
    await waitFor(() => document.querySelector('iframe[src*="rms-v5.xjtu.edu.cn"]'), IFRAME_WAIT_MS, 200);
    const anchor = findLessonInsertAnchor();
    if (!anchor) { console.warn(TAG, 'lesson 找不到插入锚点'); return; }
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
    // 浮动批量条：勾选 + 路数开关 + 全选/清空/下载选中（视频下载走跨域 JWT，仅 Tampermonkey 版可下）
    ensureLmsVideoBar(() => lessons.map((l) => ({ key: l.id, label: l.title, load: () => loadLessonVideos(l.id) })));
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
        row.appendChild(makeVideoCheckbox(lessonId, { key: lessonId, label: title, load: () => loadLessonVideos(lessonId) }));
        row.appendChild(makeLessonListButton(lessonId));
        el.dataset[LIST_BTN_FLAG] = '1';
        n++;
      }
      return n;
    };
    if (tryIt() === lessons.length) return;
    lessonObserver = new MutationObserver(() => {
      if (tryIt() === lessons.length) { disconnectLessonObserver(); console.log(TAG, '列表页所有 lesson 按钮已注入'); }
    });
    lessonObserver.observe(document.body, { childList: true, subtree: true });
    lessonTimeout = setTimeout(() => {
      const n = tryIt();
      console.warn(TAG, `lesson 列表 ${LESSON_OBSERVE_TIMEOUT_MS}ms 超时，注入 ${n}/${lessons.length}`);
      disconnectLessonObserver();
    }, LESSON_OBSERVE_TIMEOUT_MS);
  }

  // ===== 视频回放批量下载（v1.0）—— RMS 直录播面板 & LMS 录播教材列表共用 =====
  // 与 v0.4 课件批量同构：复选框 + 全选/清空/下载选中 + 节流队列 + 进度 + 失败重试。
  // 差异：每节回放有两路（老师路 INSTRUCTOR / 电脑路 ENCODER），用顶部"路数"开关选择；
  // 体积大（每路 ~0.5–1GB），节流间隔更长。每个 item 自带 load() 拿该节 videos[]：
  //   RMS → fetchRmsCaptureVideos；LMS → loadLessonVideos。下载仍走 triggerDownload(<a download>)。
  const VIDEO_CB_ATTR = 'data-xjtu-vcb';
  const VIDEO_THROTTLE_MS = 1000;
  const videoSelected = new Map();   // key(string) -> { key, label, load:()=>Promise<videos[]> }
  let videoTrack = 'ENCODER';        // 'ENCODER' | 'INSTRUCTOR' | 'BOTH'，默认电脑路
  let videoControls = null;          // 当前已挂载的控制条 refs（RMS 面板 footer 或 LMS 浮条内）
  let videoGetAll = null;            // ()=>item[]，供"全选"
  let videoBatchRunning = false;
  let videoBatchCancelled = false;

  function makeVideoCheckbox(key, item) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute(VIDEO_CB_ATTR, '1');
    cb.dataset.vkey = String(key);
    cb.title = '勾选以批量下载';
    cb.checked = videoSelected.has(String(key));
    cb.style.cssText = 'width:16px;height:16px;cursor:pointer;flex:none;accent-color:#2c84e6';
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) videoSelected.set(String(key), item);
      else videoSelected.delete(String(key));
      refreshVideoControls();
    });
    return cb;
  }
  function videoSyncCheckboxes() {
    document.querySelectorAll(`[${VIDEO_CB_ATTR}]`).forEach((cb) => { cb.checked = videoSelected.has(String(cb.dataset.vkey)); });
  }
  function videoSelectAll() {
    if (!videoGetAll) return;
    for (const it of videoGetAll()) videoSelected.set(String(it.key), it);
    videoSyncCheckboxes();
    refreshVideoControls();
  }
  function videoClearSelection() {
    videoSelected.clear();
    videoSyncCheckboxes();
    refreshVideoControls();
  }
  function resetVideoSelection() {
    videoSelected.clear();
    videoControls = null;
    videoGetAll = null;
    videoBatchRunning = false;
    videoBatchCancelled = false;
  }
  function pickTracks(videos, mode) {
    if (mode === 'BOTH') return videos;
    const m = videos.filter((v) => v.label === mode);
    return m.length ? m : videos; // 找不到对应路时退化为全部
  }

  // 把"路数开关 + 全选/清空/下载选中 + 进度"挂进给定容器；getAll 用于全选
  function mountVideoControls(container, getAll) {
    videoGetAll = getAll;
    const root = document.createElement('div');
    root.style.cssText = 'border-top:1px solid #eef2f7;padding:8px 10px;display:flex;flex-direction:column;gap:8px;font-size:13px;flex:none';
    const trackRow = document.createElement('div');
    trackRow.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap';
    const tlabel = document.createElement('span'); tlabel.textContent = '下载'; tlabel.style.cssText = 'color:#666';
    trackRow.appendChild(tlabel);
    const seg = {};
    [{ v: 'ENCODER', t: '电脑路 ♪' }, { v: 'INSTRUCTOR', t: '老师路' }, { v: 'BOTH', t: '两路' }].forEach((o) => {
      const b = document.createElement('button');
      b.textContent = o.t;
      b.style.cssText = 'padding:3px 9px;border:1px solid #d0d7de;background:#fff;border-radius:6px;cursor:pointer;font-size:12px;color:#333';
      b.addEventListener('click', () => { videoTrack = o.v; paintSeg(); });
      seg[o.v] = b; trackRow.appendChild(b);
    });
    function paintSeg() {
      for (const v in seg) {
        const on = v === videoTrack;
        seg[v].style.background = on ? '#2c84e6' : '#fff';
        seg[v].style.color = on ? '#fff' : '#333';
        seg[v].style.borderColor = on ? '#2c84e6' : '#d0d7de';
      }
    }
    paintSeg();

    const actRow = document.createElement('div');
    actRow.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap';
    const info = document.createElement('div'); info.style.cssText = 'flex:1;min-width:80px;color:#666';
    const btnAll = document.createElement('button'); btnAll.textContent = '全选';
    const btnClear = document.createElement('button'); btnClear.textContent = '清空';
    [btnAll, btnClear].forEach((b) => { b.style.cssText = 'padding:5px 10px;border:1px solid #d0d7de;background:#f6f8fa;border-radius:6px;cursor:pointer;font-size:12px;color:#333'; });
    const btnDl = document.createElement('button');
    btnDl.style.cssText = 'padding:5px 12px;border:none;background:#2c84e6;color:#fff;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:5px';
    btnDl.innerHTML = `${ICON_DOWNLOAD}<span>下载选中</span>`;
    actRow.append(info, btnAll, btnClear, btnDl);

    const prog = document.createElement('div');
    prog.style.cssText = 'display:none;flex-direction:column;gap:6px';
    const progText = document.createElement('div'); progText.style.cssText = 'color:#333;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    const progTrack = document.createElement('div'); progTrack.style.cssText = 'height:6px;background:#e6eef7;border-radius:3px;overflow:hidden';
    const progFill = document.createElement('div'); progFill.style.cssText = 'height:100%;width:0%;background:#2c84e6;transition:width .2s';
    progTrack.appendChild(progFill);
    const btnCancel = document.createElement('button'); btnCancel.textContent = '取消';
    btnCancel.style.cssText = 'align-self:flex-start;padding:4px 10px;border:1px solid #d0d7de;background:#f6f8fa;border-radius:6px;cursor:pointer;font-size:12px;color:#333';
    prog.append(progText, progTrack, btnCancel);

    root.append(trackRow, actRow, prog);
    container.appendChild(root);

    btnAll.addEventListener('click', videoSelectAll);
    btnClear.addEventListener('click', videoClearSelection);
    btnDl.addEventListener('click', () => { if (videoSelected.size && !videoBatchRunning) startVideoBatch([...videoSelected.values()]); });
    btnCancel.addEventListener('click', () => { videoBatchCancelled = true; btnCancel.textContent = '正在取消…'; btnCancel.disabled = true; });

    videoControls = { root, info, btnDl, actRow, trackRow, prog, progText, progFill, btnCancel };
    refreshVideoControls();
    return videoControls;
  }
  // LMS 录播教材列表页用：懒建一个浮动条并把控制条挂进去
  function ensureLmsVideoBar(getAll) {
    let bar = document.getElementById('xjtu-video-bar');
    if (bar) { videoGetAll = getAll; return bar; }
    bar = document.createElement('div');
    bar.id = 'xjtu-video-bar';
    bar.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483646;width:320px;max-width:calc(100vw - 40px);background:#fff;border:1px solid #c8e0ff;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,0.18);font-family:system-ui,-apple-system,sans-serif;color:#333;overflow:hidden';
    const head = document.createElement('div');
    head.style.cssText = 'padding:9px 11px;font-weight:600;font-size:13px;display:flex;align-items:center;gap:6px';
    head.innerHTML = `${ICON_DOWNLOAD}<span>批量下载回放</span>`;
    bar.appendChild(head);
    document.body.appendChild(bar);
    mountVideoControls(bar, getAll);
    return bar;
  }
  function refreshVideoControls() {
    if (!videoControls) return;
    const n = videoSelected.size;
    const busy = videoBatchRunning;
    videoControls.info.textContent = n ? `已选 ${n} 节（视频较大，注意磁盘空间）` : '勾选要下载的回放';
    videoControls.btnDl.querySelector('span').textContent = n ? `下载选中 (${n})` : '下载选中';
    videoControls.btnDl.disabled = !n || busy;
    videoControls.btnDl.style.opacity = (!n || busy) ? '0.5' : '1';
    videoControls.btnDl.style.cursor = (!n || busy) ? 'not-allowed' : 'pointer';
  }
  async function startVideoBatch(items) {
    if (videoBatchRunning) return;
    items = (items || []).filter(Boolean);
    if (!items.length) return;
    videoBatchRunning = true;
    videoBatchCancelled = false;
    const c = videoControls;
    if (c) {
      const oldSum = c.root.querySelector('[data-xjtu-vsum]'); if (oldSum) oldSum.remove();
      c.actRow.style.display = 'none'; c.trackRow.style.display = 'none';
      c.prog.style.display = 'flex'; c.progFill.style.width = '0%';
      c.btnCancel.disabled = false; c.btnCancel.textContent = '取消';
    }
    const mode = videoTrack;
    const failures = []; let ok = 0, files = 0;
    for (let i = 0; i < items.length; i++) {
      if (videoBatchCancelled) break;
      const it = items[i];
      if (c) { c.progText.textContent = `下载中 ${i + 1}/${items.length} · ${it.label}`; c.progFill.style.width = `${Math.round((i / items.length) * 100)}%`; }
      try {
        const videos = await it.load();
        const picks = pickTracks(videos, mode).filter((v) => v.download_url);
        if (!picks.length) throw new Error('无可下载视频');
        for (const v of picks) {
          if (videoBatchCancelled) break;
          const fname = `${it.label}-${describeLabel(v.label).title}.mp4`.replace(/[\\/:*?"<>|]+/g, '_');
          triggerDownload(v.download_url, fname);
          files++;
          await sleep(VIDEO_THROTTLE_MS);
        }
        ok++;
      } catch (err) {
        console.warn(TAG, '视频批量下载失败', it.label, err);
        failures.push({ key: it.key, label: it.label, load: it.load, error: err.message });
      }
    }
    if (c) c.progFill.style.width = '100%';
    videoBatchRunning = false;
    showVideoBatchSummary(ok, failures, items.length, files, videoBatchCancelled);
  }
  function showVideoBatchSummary(ok, failures, total, files, cancelled) {
    const c = videoControls;
    if (!c) return;
    c.prog.style.display = 'none'; c.actRow.style.display = 'flex'; c.trackRow.style.display = 'flex';
    refreshVideoControls();
    const prev = c.root.querySelector('[data-xjtu-vsum]'); if (prev) prev.remove();
    const sum = document.createElement('div');
    sum.setAttribute('data-xjtu-vsum', '1');
    sum.style.cssText = 'padding:7px 9px;border-radius:6px;font-size:12px;line-height:1.5;max-height:130px;overflow:auto;' +
      (failures.length ? 'background:#fff7e6;border:1px solid #ffd591;color:#874d00' : 'background:#f0fbf0;border:1px solid #b7eb8f;color:#237804');
    let html = `<b>${cancelled ? '已取消' : '完成'}</b>：成功 ${ok}/${total} 节，共触发 ${files} 个下载`;
    if (failures.length) html += ` · 失败 ${failures.length}<br>` + failures.map((f) => `· ${f.label}（${f.error}）`).join('<br>');
    sum.innerHTML = html;
    if (failures.length) {
      const retry = document.createElement('button');
      retry.textContent = `重试失败项 (${failures.length})`;
      retry.style.cssText = 'margin-top:6px;padding:4px 10px;border:none;background:#fa8c16;color:#fff;border-radius:6px;cursor:pointer;font-size:12px';
      retry.addEventListener('click', () => { sum.remove(); startVideoBatch(failures.map((f) => ({ key: f.key, label: f.label, load: f.load }))); });
      sum.appendChild(document.createElement('br'));
      sum.appendChild(retry);
    } else {
      setTimeout(() => { if (sum.isConnected) sum.remove(); }, 8000);
    }
    c.root.appendChild(sum);
  }

  // ===== 直录播（RMS 资源管理平台 rms-v5）回放下载（v0.5）=====
  // 调课的回放可能只出现在「直录播」(RMS) 而不同步到 LMS「录播教材」。RMS 录播课程页
  //   https://rms-v5.xjtu.edu.cn/my-capture-courses/{courseId}/preview-detail
  // 按周列出该课全部次课（含调课）。这里在 RMS 页注入一个浮动面板，从同域 cookie API
  // 取全部次课，逐节懒加载两路（老师路/电脑路）下载。全程同域 fetch + <a download>，
  // 扩展/油猴一致，无需 GM/@connect（download_url 在 review-class，<a download> 直接可下）。
  const RMS_HOST = 'rms-v5.xjtu.edu.cn';
  const RMS_COURSE_RE = /\/my-capture-courses\/(\d+)(?:\/|$)/;
  const RMS_PANEL_ID = 'xjtu-rms-panel';
  let rmsPanel = null;          // { root, body, countEl }
  let rmsCurrentSig = null;

  function detectRmsCourseId() {
    if (location.hostname !== RMS_HOST) return null;
    const m = location.pathname.match(RMS_COURSE_RE);
    return m ? m[1] : null;
  }
  async function fetchRmsSchedules(courseId) {
    const r = await fetch(`/api/frontend/study-capture-courses/${courseId}/schedules?in_course_preview=false`, { credentials: 'include' });
    if (!r.ok) throw new Error(`schedules ${r.status}`);
    return (await r.json()).data || [];
  }
  async function fetchRmsCaptureVideos(courseId, captureCode) {
    const r = await fetch(`/api/frontend/study-capture-courses/${courseId}/captures/${captureCode}`, { credentials: 'include' });
    if (!r.ok) throw new Error(`capture ${r.status}`);
    const d = (await r.json()).data || {};
    return d.videos || d.lesson_videos || [];
  }
  // UTC ISO → 北京时间「MM.DD 周X HH:MM-HH:MM」
  function rmsFmtTime(startIso, endIso) {
    try {
      const tz = 'Asia/Shanghai';
      const s = new Date(startIso);
      const date = s.toLocaleDateString('zh-CN', { timeZone: tz, month: '2-digit', day: '2-digit' });
      const wk = s.toLocaleDateString('zh-CN', { timeZone: tz, weekday: 'short' });
      const st = s.toLocaleTimeString('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
      let et = '';
      if (endIso) et = new Date(endIso).toLocaleTimeString('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
      return `${date} ${wk} ${st}${et ? '-' + et : ''}`;
    } catch { return ''; }
  }

  // 两路选择气泡（固定定位，按钮 rect 计算位置，避免被面板滚动区裁剪）
  function buildRmsTrackPopup(videos, onPick) {
    const popup = document.createElement('div');
    popup.setAttribute(DL_ATTR, '1');
    popup.style.cssText = 'position:fixed;z-index:2147483647;background:white;border:1px solid #ddd;border-radius:6px;box-shadow:0 4px 12px rgba(0,0,0,0.15);padding:6px;display:flex;flex-direction:column;gap:2px;min-width:240px;font-family:inherit;font-size:13px';
    for (const v of videos) {
      const { title, desc } = describeLabel(v.label);
      const size = formatSize(v.size);
      const item = document.createElement('a');
      item.href = v.download_url || '#';
      if (v.download_url) item.download = '';
      item.style.cssText = 'display:flex;align-items:center;gap:8px;padding:8px 10px;color:#2c84e6;text-decoration:none;border-radius:4px';
      item.onmouseenter = () => { item.style.background = '#eef6ff'; };
      item.onmouseleave = () => { item.style.background = 'transparent'; };
      item.innerHTML =
        `${ICON_DOWNLOAD}` +
        `<div style="line-height:1.4"><strong>${title}</strong> <span style="color:#666">${size}</span>${v.is_best_audio ? ' <span title="最佳音质" style="color:#996600">♪</span>' : ''}<br>` +
        `<span style="font-size:11px;color:#888">${desc}</span></div>`;
      item.addEventListener('click', () => { setTimeout(onPick, 100); });
      popup.appendChild(item);
    }
    return popup;
  }
  function makeRmsCaptureButton(courseId, captureCode) {
    const a = document.createElement('a');
    a.innerHTML = ICON_DOWNLOAD;
    a.href = '#';
    a.setAttribute(DL_ATTR, '1');
    a.setAttribute('title', '下载回放（点击展开两路）');
    a.style.cssText = 'color:#2c84e6;cursor:pointer;text-decoration:none;user-select:none;display:inline-flex;line-height:1;flex:none';
    let popup = null;
    const close = () => { if (popup) { popup.remove(); popup = null; } a.innerHTML = ICON_DOWNLOAD; };
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (popup) { close(); return; }
      a.innerHTML = ICON_LOADING;
      try {
        const videos = await fetchRmsCaptureVideos(courseId, captureCode);
        a.innerHTML = ICON_DOWNLOAD;
        if (!videos.length) throw new Error('没有可下载视频');
        popup = buildRmsTrackPopup(videos, close);
        document.body.appendChild(popup);
        const r = a.getBoundingClientRect();
        const pr = popup.getBoundingClientRect();
        let left = r.right - pr.width;
        if (left < 8) left = 8;
        let top = r.bottom + 4;
        if (top + pr.height > window.innerHeight - 8) top = r.top - pr.height - 4; // 空间不够则上翻
        popup.style.left = `${Math.round(left)}px`;
        popup.style.top = `${Math.round(Math.max(8, top))}px`;
        const onDoc = (ev) => {
          if (popup && !popup.contains(ev.target) && ev.target !== a) {
            close();
            document.removeEventListener('click', onDoc, true);
          }
        };
        document.addEventListener('click', onDoc, true);
      } catch (err) {
        a.innerHTML = ICON_FAIL;
        a.setAttribute('title', `加载失败：${err.message}`);
        console.warn(TAG, 'RMS capture 加载失败', captureCode, err);
      }
    });
    return a;
  }
  function makeRmsRow(courseId, s, item) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:7px 6px;border-bottom:1px solid #f2f5f9';
    row.appendChild(makeVideoCheckbox(item.key, item));
    const info = document.createElement('div');
    info.style.cssText = 'flex:1;line-height:1.35;min-width:0';
    const room = s.classroom?.name ? `<span style="color:#999;font-size:11px"> · ${s.classroom.name}</span>` : '';
    info.innerHTML = `<div>${rmsFmtTime(s.start_time, s.end_time)}${room}</div>`;
    row.appendChild(info);
    row.appendChild(makeRmsCaptureButton(courseId, s.capture_code));
    return row;
  }

  function clearRmsPanel() {
    if (rmsPanel && rmsPanel.root) rmsPanel.root.remove();
    rmsPanel = null;
  }
  function ensureRmsPanel() {
    if (rmsPanel && rmsPanel.root && document.body.contains(rmsPanel.root)) return rmsPanel;
    const root = document.createElement('div');
    root.id = RMS_PANEL_ID;
    root.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483646;width:340px;max-width:calc(100vw - 40px);max-height:70vh;display:flex;flex-direction:column;background:#fff;border:1px solid #c8e0ff;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,0.18);font-family:system-ui,-apple-system,sans-serif;font-size:13px;color:#333';
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;gap:6px;padding:10px 12px;border-bottom:1px solid #eef2f7;cursor:pointer;user-select:none';
    const titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-weight:600;flex:1;display:flex;align-items:center;gap:6px';
    titleEl.innerHTML = `${ICON_DOWNLOAD}<span>下载课程回放</span>`;
    const countEl = document.createElement('span');
    countEl.style.cssText = 'color:#666;font-weight:400;font-size:12px';
    const toggle = document.createElement('span');
    toggle.textContent = '▾';
    toggle.style.cssText = 'color:#888;width:14px;text-align:center';
    header.append(titleEl, countEl, toggle);
    const body = document.createElement('div');
    body.style.cssText = 'overflow:auto;padding:4px 8px 8px;flex:1 1 auto;min-height:0';
    let collapsed = false;
    header.addEventListener('click', () => {
      collapsed = !collapsed;
      body.style.display = collapsed ? 'none' : 'block';
      toggle.textContent = collapsed ? '▸' : '▾';
    });
    root.append(header, body);
    document.body.appendChild(root);
    rmsPanel = { root, body, countEl };
    return rmsPanel;
  }
  async function processRmsCourse(courseId) {
    const panel = ensureRmsPanel();
    panel.body.innerHTML = `<div style="padding:10px;color:#2c84e6">${ICON_LOADING} 正在加载次课列表…</div>`;
    let schedules;
    try {
      schedules = await fetchRmsSchedules(courseId);
    } catch (err) {
      console.warn(TAG, 'RMS schedules 加载失败', err);
      panel.body.innerHTML = `<div style="padding:10px;color:#900">加载失败：${err.message}</div>`;
      return;
    }
    const items = schedules
      .filter((s) => s.capture_code && (s.status === 'FINISHED' || s.first_replay_created_at))
      .sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
    panel.countEl.textContent = `· 共 ${items.length} 节`;
    if (!items.length) {
      panel.body.innerHTML = '<div style="padding:10px;color:#666">暂无可下载的回放</div>';
      return;
    }
    panel.body.innerHTML = '';
    const allItems = [];
    let lastWeek = null;
    for (const s of items) {
      if (s.week !== lastWeek) {
        lastWeek = s.week;
        const wk = document.createElement('div');
        wk.textContent = `第${s.week}周`;
        wk.style.cssText = 'margin:8px 4px 2px;color:#888;font-size:12px;font-weight:600';
        panel.body.appendChild(wk);
      }
      const item = {
        key: s.capture_code,
        label: `第${s.week}周 ${rmsFmtTime(s.start_time, s.end_time)}`,
        load: () => fetchRmsCaptureVideos(courseId, s.capture_code),
      };
      allItems.push(item);
      panel.body.appendChild(makeRmsRow(courseId, s, item));
    }
    mountVideoControls(panel.root, () => allItems); // 面板底部：路数开关 + 全选/清空/下载选中
    console.log(TAG, `RMS 课程 ${courseId} 列出 ${items.length} 节回放`);
  }
  async function runRmsByRoute() {
    const courseId = detectRmsCourseId();
    const sig = courseId || 'none';
    if (sig === rmsCurrentSig) return;
    rmsCurrentSig = sig;
    clearRmsPanel();
    resetVideoSelection(); // 换课/离开时清空批量选择
    if (!courseId) return;
    await processRmsCourse(courseId);
  }
  function safeRunRms() {
    Promise.resolve().then(runRmsByRoute).catch((err) => console.warn(TAG, 'RMS run 异常', err));
  }

  // ===== Lesson 主流程（按路由分发；附件流程由 attachment observer 独立处理）=====
  async function runLessonByRoute() {
    const page = detectPage();
    const sig = JSON.stringify(page);
    if (sig === currentSig) return;
    disconnectLessonObserver();
    clearLessonInjections();
    currentSig = sig;
    if (page.kind === 'none') return;

    if (page.kind === 'activity') {
      let activity;
      try { activity = await fetchActivity(page.activityId); }
      catch (err) { console.warn(TAG, 'activity fetch 失败', err); return; }
      if (activity?.type === 'lesson') {
        await processLessonActivity(page.activityId);
      }
      // 非 lesson 类型：attachment observer 已经在管，这里不做事
    } else if (page.kind === 'lesson_list') {
      await processLessonList(page.courseId);
    }
  }
  function safeRunLesson() {
    Promise.resolve().then(runLessonByRoute).catch((err) => console.warn(TAG, 'lesson run 异常', err));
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
  // 按 host 分流：RMS 只跑直录播面板；LMS 跑附件 + lesson 流程。
  const ON_RMS = location.hostname === RMS_HOST;
  function safeRun() {
    if (ON_RMS) safeRunRms();
    else safeRunLesson();
  }
  window.addEventListener(LOCATION_EVENT, safeRun);
  window.addEventListener('hashchange', safeRun);
  window.addEventListener('popstate', safeRun);

  // ===== 启动 =====
  // LMS：附件 observer 永远挂着（idempotent），lesson 按路由触发。
  // RMS：仅按路由建/拆直录播面板。
  if (!ON_RMS) startAttachmentObserver();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', safeRun);
  } else {
    safeRun();
  }

  console.log(TAG, `content script loaded (v1.0 ${ON_RMS ? '直录播 RMS 回放（含批量）' : 'LMS 附件+回放（含批量）'})`);
})();
