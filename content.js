// 思源学堂课件下载助手 — content script / userscript body
// 在课件详情页 https://lms.xjtu.edu.cn/course/{cid}/learning-activity#/{aid}
// 为每个附件追加 ⬇ 下载按钮，调 /api/uploads/{id}/url 拿签名 URL 触发原生下载。
//
// 此文件是单一来源（single source of truth）：
//   * 作为 Manifest V3 扩展的 content script 加载（见 manifest.json）
//   * 由 scripts/build-userscript.py 拼上 Tampermonkey 头后输出到
//     dist/xjtu-lms-downloader.user.js，供 userscript 用户使用
// 修改时切勿引入 chrome.* API，否则会破坏 userscript 兼容性。

(() => {
  const TAG = '[XJTU LMS Downloader]';
  const DL_ATTR = 'data-xjtu-dl';
  const ROUTE_RE = /^\/course\/\d+\/learning-activity\/?$/;
  const HASH_RE = /^#\/(\d+)/;
  const OBSERVE_TIMEOUT_MS = 8000;

  let currentActivityId = null;
  let activeObserver = null;
  let activeTimeout = null;

  function getActivityIdFromLocation() {
    if (!ROUTE_RE.test(location.pathname)) return null;
    const m = location.hash.match(HASH_RE);
    return m ? m[1] : null;
  }

  async function fetchReferences(activityId) {
    const url = `/api/activities/${activityId}/upload_references`;
    const resp = await fetch(url, { credentials: 'include' });
    if (!resp.ok) throw new Error(`upload_references ${resp.status}`);
    const data = await resp.json();
    return Array.isArray(data?.references) ? data.references : [];
  }

  function findAttachmentRows() {
    // LMS 课件详情页里每个附件就是一个 .attachment-row，按 DOM 顺序对应
    // /api/activities/{aid}/upload_references 的 references 数组顺序
    return [...document.querySelectorAll('.attachment-body .attachment-row')];
  }

  // 内联 SVG：跨浏览器渲染一致，避免 Unicode ⬇ 在不同字体回退下大小不一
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

  function makeDownloadAnchor(ref) {
    const a = document.createElement('a');
    a.innerHTML = ICON_DOWNLOAD;
    a.href = '#';
    a.setAttribute(DL_ATTR, '1');
    a.setAttribute('title', `下载 ${ref.upload?.name || ''}`);
    a.style.cssText = [
      'color: #2c84e6',
      'cursor: pointer',
      'margin-left: 16px',
      'text-decoration: none',
      'user-select: none',
      'display: inline-block',
      'line-height: 1',
      'vertical-align: middle',
    ].join(';');
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      a.innerHTML = ICON_LOADING;
      try {
        const resp = await fetch(`/api/uploads/${ref.upload_id}/url`, { credentials: 'include' });
        if (!resp.ok) throw new Error(`uploads/${ref.upload_id}/url ${resp.status}`);
        const data = await resp.json();
        if (!data?.url) throw new Error('empty url');
        const link = document.createElement('a');
        link.href = data.url;
        link.download = ref.upload?.name || '';
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        a.innerHTML = ICON_DOWNLOAD;
      } catch (err) {
        console.warn(TAG, '下载失败', ref.upload_id, err);
        a.innerHTML = ICON_FAIL;
        a.setAttribute('title', `下载失败：${err.message}`);
      }
    });
    return a;
  }

  function injectForRefs(refs) {
    const rows = findAttachmentRows();
    if (rows.length !== refs.length) return 0; // DOM 还没渲染齐，等下一次回调
    let injected = 0;
    for (let i = 0; i < refs.length; i++) {
      const row = rows[i];
      const ref = refs[i];
      if (!ref.upload_id) continue;
      if (row.querySelector(`[${DL_ATTR}]`)) {
        injected++;
        continue;
      }
      row.appendChild(makeDownloadAnchor(ref));
      injected++;
    }
    return injected;
  }

  function disconnectObserver() {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }
    if (activeTimeout) {
      clearTimeout(activeTimeout);
      activeTimeout = null;
    }
  }

  function removeInjectedButtons() {
    document.querySelectorAll(`[${DL_ATTR}]`).forEach((el) => el.remove());
  }

  async function run() {
    const activityId = getActivityIdFromLocation();
    if (activityId === currentActivityId) return;
    disconnectObserver();
    removeInjectedButtons();
    currentActivityId = activityId;
    if (!activityId) return;

    let refs;
    try {
      refs = await fetchReferences(activityId);
    } catch (err) {
      console.warn(TAG, 'fetchReferences 失败', err);
      return;
    }
    if (refs.length === 0) return;
    console.log(TAG, `activity ${activityId} 共 ${refs.length} 个附件`);

    const tryInject = () => {
      const injected = injectForRefs(refs);
      if (injected === refs.length) {
        disconnectObserver();
        console.log(TAG, `已注入 ${injected} 个下载按钮`);
        return true;
      }
      return false;
    };

    if (tryInject()) return;

    activeObserver = new MutationObserver(() => {
      tryInject();
    });
    activeObserver.observe(document.body, { childList: true, subtree: true });

    activeTimeout = setTimeout(() => {
      if (activeObserver) {
        const final = injectForRefs(refs);
        console.warn(TAG, `8s 超时，注入 ${final}/${refs.length} 个`);
        disconnectObserver();
      }
    }, OBSERVE_TIMEOUT_MS);
  }

  function safeRun() {
    Promise.resolve()
      .then(run)
      .catch((err) => console.warn(TAG, 'run 异常', err));
  }

  // 监听 SPA URL 变化：hashchange / popstate 都不会被 history.pushState 触发，
  // 但 LMS 课件列表 → 课件详情这种内部跳转用的是 pushState，
  // 所以这里 monkey-patch 一下让 pushState/replaceState 也派发事件。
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
