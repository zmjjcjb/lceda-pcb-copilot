/* JLCEDA Pro PCB Copilot Studio v2.0 — Zero-dependency offline frontend */
(function () {
  'use strict';

  const STAGE_META = [
    { key: 'requirements', label: '需求澄清' },
    { key: 'architecture', label: '方案选型' },
    { key: 'schematic', label: '原理图' },
    { key: 'simulation', label: '仿真验证' },
    { key: 'pcb', label: 'PCB 布线' },
    { key: 'release', label: '审查发布' },
  ];
  const STATUS_LABEL = {
    pending: '未开始',
    in_progress: '进行中',
    draft: '草稿',
    done: '已完成',
    stale: '待更新',
    blocked: '受阻',
    skipped: '已跳过',
  };
  const ICONS = {
    sun: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    moon: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
    layers: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 10 5-10 5L2 7l10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/></svg>',
    coin: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9 8h6M9 12h6M12 8v8"/></svg>',
    bolt: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
    clock: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    shield: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
    gauge: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>',
    doc: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
    img: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4.5-4.5L7 20"/></svg>',
    terminal: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
    pin: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
    chip: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></svg>',
  };
  const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const PROV_LABEL = {
    user: ['你指定', 'pill-ok'],
    datasheet: ['手册', 'pill-accent'],
    derived: ['推导', 'pill-purple'],
    agent_proposed: ['AI提议', 'pill-warn'],
    assumed: ['假设', 'pill-danger'],
  };
  const DIM_LABELS = {
    routing: '走线美学 (5秒法则)',
    returnPath: '叠层 / 回流 / SI',
    solderability: '焊接友好 / DFA',
    placement: '布局秩序 / 机械',
    viaDiscipline: '过孔与工艺规范',
    silkscreen: '丝印与人体工学',
  };

  const SNAPSHOT = window.__STUDIO_SNAPSHOT__ || null;

  function readSavedTheme() {
    try { return localStorage.getItem('pcb-studio-theme'); } catch { return null; }
  }
  function saveTheme(val) {
    try { localStorage.setItem('pcb-studio-theme', val); } catch { /* ignore file:// restriction */ }
  }

  const store = {
    projects: [],
    examples: [],
    currentId: null,
    state: null,
    tab: 'overview',
    confirmStage: 'requirements',
    schPage: 'system', // 'system' | sheet.id | 'img:<rel>'
    schWatermark: false,
    schHighlights: true,
    schAnnotate: false,
    pcbLayers: 'all',
    pcbTheme: 'dark',
    pcbRatsnest: true,
    pcbNet: '',
    pcbOverlay: 'audit', // 'none' | 'audit' | 'craft'
    pcbAnnotate: false,
    craftProfile: 'balanced',
    liveCraft: null,
    auditFilter: 'all',
    selectedDoc: null,
    docCache: {},
    sse: null,
    viewerAbort: null,
    theme: readSavedTheme() || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtBytes(n) {
    const v = Number(n || 0);
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / (1024 * 1024)).toFixed(2)} MB`;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('#toast');
    const txt = $('#toast-text', el);
    if (txt) txt.textContent = msg;
    else el.textContent = msg;
    el.classList.remove('hidden', 'is-running');
    void el.offsetWidth;
    el.classList.add('is-running');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2850);
  }

  function updateNavIndicator() {
    const nav = $('.sidebar-nav');
    const ind = $('#nav-indicator');
    const active = $('.nav-item.active', nav || document);
    if (!nav || !ind || !active) return;
    requestAnimationFrame(() => {
      const top = active.offsetTop;
      const h = active.offsetHeight;
      if (h > 0) {
        ind.style.height = `${h}px`;
        ind.style.transform = `translateY(${top}px)`;
        ind.style.opacity = '1';
      }
    });
  }

  function switchTab(nextTab) {
    store.tab = nextTab;
    renderSidebar();
    const mc = $('#main-content');
    if (mc) {
      mc.scrollTop = 0;
      mc.classList.remove('view-enter');
      void mc.offsetWidth;
      mc.classList.add('view-enter');
    }
    renderActiveTab();
  }

  function animateKpiNumbers(root = document) {
    if (prefersReducedMotion()) return;
    $$('[data-count-to]', root).forEach((el) => {
      const target = Number(el.dataset.countTo);
      if (!Number.isFinite(target)) return;
      const prefix = el.dataset.countPrefix || '';
      const suffix = el.dataset.countSuffix || '';
      const decimals = Number(el.dataset.countDecimals || 0);
      const start = performance.now();
      const dur = 460;
      const tick = (now) => {
        const t = Math.min(1, (now - start) / dur);
        const eased = 1 - Math.pow(1 - t, 3);
        const val = target * eased;
        el.textContent = `${prefix}${decimals > 0 ? val.toFixed(decimals) : Math.round(val)}${suffix}`;
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  function copyText(text) {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast('已复制到剪贴板')).catch(() => showToast(text));
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); showToast('已复制到剪贴板'); } catch { showToast(text); }
      ta.remove();
    }
  }

  function openModal({ title, bodyHtml, footHtml, onMount, wide = false }) {
    $('#modal-box').classList.toggle('modal-wide', Boolean(wide));
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = bodyHtml;
    $('#modal-foot').innerHTML = footHtml;
    $('#modal-backdrop').classList.remove('hidden');
    if (onMount) onMount($('#modal-box'));
  }

  function closeModal() {
    $('#modal-backdrop').classList.add('hidden');
    $('#modal-box').classList.remove('modal-wide');
  }

  function projectFileUrl(relPath, { download = false } = {}) {
    const q = new URLSearchParams({ path: relPath });
    if (download) q.set('download', '1');
    return `/api/project/${encodeURIComponent(store.currentId)}/file?${q.toString()}`;
  }

  function normalizeDatasheetRef(ds, fallbackFile = '', fallbackPage = null, fallbackDocId = '') {
    if (typeof ds === 'string' && ds.trim()) {
      const [filePart, pagePart] = ds.trim().split('#page=');
      return { file: filePart.trim(), page: pagePart ? Math.max(1, Number(pagePart) || 1) : (fallbackPage ? Math.max(1, Number(fallbackPage) || 1) : 1), documentId: fallbackDocId || '' };
    }
    if (ds && typeof ds === 'object') {
      const file = String(ds.file || ds.path || fallbackFile || '').trim();
      const page = Math.max(1, Number(ds.page || fallbackPage || 1) || 1);
      const documentId = String(ds.documentId || ds.docId || fallbackDocId || '').trim();
      if (file || documentId) return { file, page, documentId, label: ds.label || '' };
    }
    if (fallbackFile) return { file: String(fallbackFile).trim(), page: Math.max(1, Number(fallbackPage || 1) || 1), documentId: String(fallbackDocId || '').trim() };
    return null;
  }

  function openPdfModal({ file, page = 1, title = '', documentId = '' }) {
    if (!file || SNAPSHOT || store.state?.readOnly) {
      showToast('离线快照/只读示例请直接打开本地 sources/ 目录查看 PDF');
      return;
    }
    const startPage = Math.max(1, Number(page) || 1);
    const buildSrc = (p) => `${projectFileUrl(file)}#page=${p}&navpanes=0&zoom=page-width`;
    const fileName = file.split('/').pop() || file;
    openModal({
      title: title || `数据手册预览 · ${fileName}`,
      wide: true,
      bodyHtml: `
        <div class="pdf-bar">
          <span>文件：<code>${esc(file)}</code></span>
          ${documentId ? `<span class="pill pill-accent">DocID: ${esc(documentId)}</span>` : ''}
          <label style="display:inline-flex;align-items:center;gap:6px;margin-left:auto;">
            第 <input id="pdf-page-input" type="number" min="1" value="${startPage}" /> 页
            <button id="pdf-page-go" class="btn btn-sm" type="button">跳转</button>
          </label>
          <a id="pdf-open-tab" class="btn btn-sm" href="${esc(buildSrc(startPage))}" target="_blank" rel="noopener">新标签页打开</a>
          <a class="btn btn-sm" href="${esc(projectFileUrl(file, { download: true }))}">下载 PDF</a>
        </div>
        <iframe id="pdf-viewer-frame" class="pdf-frame" title="${esc(fileName)}" src="${esc(buildSrc(startPage))}"></iframe>
        <p style="font-size:11.5px;color:var(--muted);margin-top:6px;">提示：使用浏览器内置离线 PDF 阅读器（零外网 CDN）；若当前环境未启用内嵌 PDF，请点击右上角「新标签页打开」或「下载 PDF」。</p>`,
      footHtml: '<button id="pdf-close" class="btn" type="button">关闭</button>',
      onMount: (box) => {
        const jump = () => {
          const p = Math.max(1, Number($('#pdf-page-input', box).value) || 1);
          const next = buildSrc(p);
          const frame = $('#pdf-viewer-frame', box);
          // Reassign src via blank hop when same file to force page hash update
          frame.src = 'about:blank';
          requestAnimationFrame(() => { frame.src = next; });
          $('#pdf-open-tab', box).href = next;
        };
        $('#pdf-page-go', box).addEventListener('click', jump);
        $('#pdf-page-input', box).addEventListener('keydown', (e) => { if (e.key === 'Enter') jump(); });
        $('#pdf-close', box).addEventListener('click', closeModal);
      },
    });
  }

  function openImageLightbox({ url, title, downloadUrl = '', subtitle = '' }) {
    openModal({
      title: title || '高清图预览',
      wide: true,
      bodyHtml: `
        ${subtitle ? `<p style="font-size:12px;color:var(--muted);margin-bottom:8px;">${esc(subtitle)}</p>` : ''}
        <img class="lightbox-img" src="${esc(url)}" alt="${esc(title || '')}" />`,
      footHtml: `${downloadUrl ? `<a class="btn" href="${esc(downloadUrl)}">下载原图</a>` : ''}<button id="lb-close" class="btn btn-primary" type="button">关闭</button>`,
      onMount: (box) => {
        $('#lb-close', box).addEventListener('click', closeModal);
      },
    });
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', store.theme);
    saveTheme(store.theme);
    const btn = $('#btn-theme');
    const ico = $('.theme-ico', btn);
    const lbl = $('.theme-label', btn);
    if (ico && lbl) {
      ico.innerHTML = store.theme === 'dark' ? ICONS.sun : ICONS.moon;
      lbl.textContent = store.theme === 'dark' ? '浅色' : '深色';
    } else if (btn) {
      btn.textContent = store.theme === 'dark' ? '浅色' : '深色';
    }
  }

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // Minimal XSS-safe Markdown renderer (escapes HTML first)
  function renderMarkdown(raw) {
    const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inCode = false;
    let codeBuf = [];
    let listType = null;
    let tableRows = [];

    const inline = (s) => {
      let t = esc(s);
      t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
      t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      t = t.replace(/\*([^*]+)\*/g, '<em>$1</em>');
      t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|#[^)\s]*)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      return t;
    };
    const flushList = () => {
      if (listType) { out.push(`</${listType}>`); listType = null; }
    };
    const flushTable = () => {
      if (tableRows.length === 0) return;
      const parseRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = parseRow(tableRows[0]);
      const hasSep = tableRows.length > 1 && /^\s*\|?[\s:-]+\|/.test(tableRows[1]);
      const body = tableRows.slice(hasSep ? 2 : 1).map(parseRow);
      out.push('<div class="table-wrap"><table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
      for (const r of body) out.push('<tr>' + r.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
      out.push('</tbody></table></div>');
      tableRows = [];
    };

    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        flushList(); flushTable();
        if (!inCode) { inCode = true; codeBuf = []; }
        else { out.push(`<div class="pre-wrap"><button class="btn btn-sm pre-copy-btn" type="button" data-copy-pre="1">复制</button><pre><code>${esc(codeBuf.join('\n'))}</code></pre></div>`); inCode = false; }
        continue;
      }
      if (inCode) { codeBuf.push(line); continue; }
      if (/^\s*\|.+\|\s*$/.test(line)) { flushList(); tableRows.push(line); continue; }
      flushTable();
      if (!line.trim()) { flushList(); continue; }
      const hm = line.match(/^(#{1,4})\s+(.+)$/);
      if (hm) { flushList(); out.push(`<h${hm[1].length}>${inline(hm[2])}</h${hm[1].length}>`); continue; }
      if (/^---+$/.test(line.trim())) { flushList(); out.push('<hr style="border:none;border-top:1px solid var(--border);margin:12px 0;" />'); continue; }
      if (line.trim().startsWith('>')) { flushList(); out.push(`<blockquote>${inline(line.trim().replace(/^>\s?/, ''))}</blockquote>`); continue; }
      const ulm = line.match(/^\s*[-*]\s+(.+)$/);
      if (ulm) {
        if (listType !== 'ul') { flushList(); out.push('<ul>'); listType = 'ul'; }
        out.push(`<li>${inline(ulm[1])}</li>`);
        continue;
      }
      const olm = line.match(/^\s*\d+\.\s+(.+)$/);
      if (olm) {
        if (listType !== 'ol') { flushList(); out.push('<ol>'); listType = 'ol'; }
        out.push(`<li>${inline(olm[1])}</li>`);
        continue;
      }
      flushList();
      out.push(`<p>${inline(line)}</p>`);
    }
    flushList(); flushTable();
    if (inCode) out.push(`<div class="pre-wrap"><button class="btn btn-sm pre-copy-btn" type="button" data-copy-pre="1">复制</button><pre><code>${esc(codeBuf.join('\n'))}</code></pre></div>`);
    return out.join('\n');
  }

  // Parse & sanitize SVG safely before inserting into DOM
  function parseSafeSvg(svgText) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgText, 'image/svg+xml');
    const svg = doc.querySelector('svg');
    if (!svg || doc.querySelector('parsererror')) return null;
    const forbidden = svg.querySelectorAll('script, foreignObject, iframe, object, embed');
    forbidden.forEach((n) => n.remove());
    svg.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith('on') || val.startsWith('javascript:')) {
          el.removeAttribute(attr.name);
        }
      }
    });
    return document.importNode(svg, true);
  }

  // ---------- SSE Live Updates ----------

  function setLiveStatus(kind, text) {
    const pill = $('#live-pill');
    pill.className = `pill live-pill ${kind}`;
    $('#live-text').textContent = text;
  }

  let reloadTimer = null;
  function connectSse(projectId) {
    if (SNAPSHOT) { setLiveStatus('pill-purple', '离线只读快照'); return; }
    if (store.sse) { store.sse.close(); store.sse = null; }
    const url = projectId ? `/api/events?project=${encodeURIComponent(projectId)}` : '/api/events';
    const es = new EventSource(url);
    store.sse = es;
    es.onopen = () => setLiveStatus('pill-ok', '实时同步');
    es.addEventListener('hello', () => setLiveStatus('pill-ok', '实时同步'));
    es.addEventListener('update', () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        if (store.currentId) loadProject(store.currentId, { silent: true, fromSse: true });
        else loadHub();
      }, 280);
    });
    es.onerror = () => setLiveStatus('pill-warn', '重连中...');
  }

  // ---------- Data Loading ----------

  async function loadProjectList() {
    if (SNAPSHOT) {
      store.projects = [SNAPSHOT.state];
      store.examples = [];
      renderProjectPicker();
      return;
    }
    const data = await apiJson('/api/projects');
    store.projects = data.projects || [];
    store.examples = data.examples || [];
    renderProjectPicker();
    return data;
  }

  function renderProjectPicker() {
    const sel = $('#project-select');
    if (SNAPSHOT) {
      sel.innerHTML = `<option value="${esc(SNAPSHOT.state.id)}">${esc(SNAPSHOT.state.name)} (快照)</option>`;
      sel.disabled = true;
      return;
    }
    const opts = ['<option value="">— 工程大厅 —</option>'];
    if (store.projects.length > 0) {
      opts.push('<optgroup label="我的工程 (projects/)">');
      for (const p of store.projects) {
        const mark = p.pendingConfirm ? ' ●待确认' : p.openAnnotations ? ` (${p.openAnnotations}批注)` : '';
        opts.push(`<option value="${esc(p.id)}" ${p.id === store.currentId ? 'selected' : ''}>${esc(p.name)}${esc(mark)}</option>`);
      }
      opts.push('</optgroup>');
    }
    if (store.examples.length > 0) {
      opts.push('<optgroup label="内置只读示例 (examples/)">');
      for (const e of store.examples) {
        opts.push(`<option value="${esc(e.id)}" ${e.id === store.currentId ? 'selected' : ''}>${esc(e.name)} (示例)</option>`);
      }
      opts.push('</optgroup>');
    }
    sel.innerHTML = opts.join('');
  }

  async function loadHub() {
    store.currentId = null;
    store.state = null;
    history.replaceState(null, '', '/');
    $('#workspace-view').classList.add('hidden');
    $('#hub-view').classList.remove('hidden');
    $('#mode-pills').innerHTML = '';
    updateTopbarButtons();
    await loadProjectList();
    renderHub();
    connectSse('');
  }

  async function loadProject(id, { silent = false, fromSse = false } = {}) {
    if (SNAPSHOT) {
      store.currentId = SNAPSHOT.state.id;
      store.state = SNAPSHOT.state;
      store.liveCraft = SNAPSHOT.state.craft || null;
      store.docCache = { ...(SNAPSHOT.docs || {}) };
    } else {
      const prevId = store.currentId;
      store.currentId = id;
      const url = `/?project=${encodeURIComponent(id)}`;
      if (location.search !== `?project=${encodeURIComponent(id)}`) history.replaceState(null, '', url);
      const data = await apiJson(`/api/project/${encodeURIComponent(id)}/state`);
      store.state = data;
      if (prevId !== id) {
        store.schPage = 'system';
        store.pcbNet = '';
        store.liveCraft = data.craft || null;
        store.craftProfile = data.ir?.meta?.craftProfile || 'balanced';
        store.selectedDoc = null;
        store.docCache = {};
        if (data.confirm?.activeStage) store.confirmStage = data.confirm.activeStage;
        connectSse(id);
      } else if (data.craft) {
        store.liveCraft = data.craft;
      }
      if (!silent) await loadProjectList();
    }
    $('#hub-view').classList.add('hidden');
    $('#workspace-view').classList.remove('hidden');
    renderProjectPicker();
    renderTopbarPills();
    updateTopbarButtons();
    renderSidebar();
    const modalOpen = !$('#modal-backdrop').classList.contains('hidden');
    const editingConfirm = store.tab === 'confirm' && Boolean($('#main-content textarea:focus, #main-content input:focus'));
    if (fromSse && (modalOpen || editingConfirm)) {
      showToast('工程文件已更新（侧边栏已同步，点击刷新可重载当前页）');
      return;
    }
    renderActiveTab();
  }

  function updateTopbarButtons() {
    const hasProj = Boolean(store.state);
    const ro = Boolean(store.state?.readOnly);
    $('#btn-refresh').classList.toggle('hidden', Boolean(SNAPSHOT));
    $('#btn-render').classList.toggle('hidden', !hasProj || ro || Boolean(SNAPSHOT));
    $('#btn-export-html').classList.toggle('hidden', !hasProj || ro || Boolean(SNAPSHOT));
    $('#btn-shutdown').classList.toggle('hidden', Boolean(SNAPSHOT));
  }

  function renderTopbarPills() {
    const st = store.state;
    if (!st) { $('#mode-pills').innerHTML = ''; return; }
    const ir = st.ir || {};
    const layers = ir.pcb?.stackup?.layers || st.meta?.layers || 2;
    const pcbMode = ir.meta?.pcbMode;
    const profile = ir.meta?.craftProfile || 'balanced';
    const routeMode = ir.meta?.pcbRouteMode;
    const pills = [`<span class="pill">${layers}L</span>`];
    if (st.readOnly) pills.push(`<span class="pill pill-purple">${st.isSnapshot ? '离线快照' : '只读示例'}</span>`);
    if (pcbMode === 'master') pills.push(`<span class="pill pill-purple">大师模式 · ${esc(profile)}</span>`);
    else if (pcbMode === 'standard') pills.push('<span class="pill pill-accent">标准模式</span>');
    else pills.push('<span class="pill pill-warn">PCB模式未设</span>');
    if (routeMode) pills.push(`<span class="pill">${esc(routeMode)}</span>`);
    else pills.push('<span class="pill pill-warn">画法未设</span>');
    $('#mode-pills').innerHTML = pills.join('');
  }

  // ---------- Hub View ----------

  function renderHub() {
    const renderCard = (p, idx) => {
      const segs = STAGE_META.map((s) => `<div class="stage-seg ${esc(p.stages?.[s.key]?.status || 'pending')}" title="${esc(s.label)}"></div>`).join('');
      const badges = [];
      badges.push(`<span class="pill">${p.layers || 2}L</span>`);
      if (p.isExample) badges.push('<span class="pill pill-purple">只读示例</span>');
      if (p.pendingConfirm) badges.push('<span class="pill pill-warn">待确认</span>');
      if (p.openAnnotations > 0) badges.push(`<span class="pill pill-warn">${p.openAnnotations} 批注</span>`);
      if (p.blockers !== null && p.blockers !== undefined) {
        badges.push(`<span class="pill ${p.blockers > 0 ? 'pill-danger' : 'pill-ok'}">${p.blockers > 0 ? `${p.blockers} Blocker` : '0 Blocker'}</span>`);
      }
      if (p.craftScore !== null && p.craftScore !== undefined) {
        badges.push(`<span class="pill pill-accent">工艺 ${p.craftScore}</span>`);
      }
      const modeText = `${p.pcbMode || '模式未设'} / ${p.pcbRouteMode || '画法未设'}`;
      const dateMatch = String(p.id || '').match(/_(\d{8})$/);
      const cardTag = p.isExample ? 'example' : (dateMatch ? dateMatch[1] : p.id);
      return `
        <article class="proj-card spotlight-card" style="--i:${idx}" data-open-id="${esc(p.id)}">
          <div class="proj-card-head">
            <h3>${esc(p.name)}</h3>
            <span class="pill">${esc(cardTag)}</span>
          </div>
          <p class="desc">${esc(p.description || '暂无简介 — 可在 AI 对话中补充需求并生成 design-ir.json。')}</p>
          <div class="pill-row">${badges.join('')}</div>
          <div class="stage-bar">${segs}</div>
          <div class="proj-card-meta">
            <span>${esc(modeText)}</span>
            <span>${esc(p.updatedAt ? fmtTime(p.updatedAt) : (p.isExample ? '随仓附带' : ''))}</span>
          </div>
        </article>`;
    };

    const projHtml = store.projects.length > 0
      ? `<div class="hub-grid">${store.projects.map(renderCard).join('')}</div>`
      : `<div class="card empty-state"><div class="empty-ico">${ICONS.chip}</div><strong>projects/ 目录里还没有工程</strong>点击右上角「新建工程」，或直接在 AI 聊天框里说「帮我画一块 XXX 板子」。</div>`;

    const exHtml = store.examples.length > 0
      ? `<div class="section-title">内置只读示例（<code>examples/</code>）</div><div class="hub-grid">${store.examples.map(renderCard).join('')}</div>`
      : '';

    const heroTraces = `
      <svg class="hub-hero-bg" viewBox="0 0 1100 220" preserveAspectRatio="xMidYMid slice" fill="none" aria-hidden="true">
        <path d="M-10 56 H190 L226 92 H420 L460 52 H690 L735 97 H1120" stroke="#5eead4" stroke-opacity="0.18" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <path class="hub-trace" d="M-10 56 H190 L226 92 H420 L460 52 H690 L735 97 H1120" stroke="#5eead4" stroke-opacity="0.72" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M1120 164 H880 L842 126 H610 L568 168 H300 L262 130 H-10" stroke="#fbbf24" stroke-opacity="0.16" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        <path class="hub-trace-b" d="M1120 164 H880 L842 126 H610 L568 168 H300 L262 130 H-10" stroke="#fbbf24" stroke-opacity="0.65" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="420" cy="92" r="5" fill="#0b3b34" stroke="#5eead4" stroke-width="2"/>
        <circle cx="690" cy="52" r="5" fill="#0b3b34" stroke="#5eead4" stroke-width="2"/>
        <circle cx="568" cy="168" r="5" fill="#0b3b34" stroke="#fbbf24" stroke-width="2"/>
        <circle cx="842" cy="126" r="4.5" fill="#0b3b34" stroke="#fbbf24" stroke-width="2"/>
      </svg>`;

    $('#hub-view').innerHTML = `
      <div class="hub-inner">
        <div class="hub-hero">
          ${heroTraces}
          <div class="hub-hero-content">
            <span class="hub-eyebrow">JLCEDA Pro · 离线本地监督工作台</span>
            <h1>硬件工程大厅</h1>
            <p>所有工程统一保存在 <code>projects/</code>（已忽略 Git），嘉立创 <code>.eprj3</code> 严格隔离在 <code>eda/</code> 子目录内，零外网依赖、安全只读审图。</p>
            <div class="hub-stats">
              <span class="hub-stat">我的工程 <strong>${store.projects.length}</strong></span>
              <span class="hub-stat">内置示例 <strong>${store.examples.length}</strong></span>
              <span class="hub-stat">运行模式 <strong>127.0.0.1 离线</strong></span>
            </div>
          </div>
          <div class="hub-hero-actions">
            <button id="btn-new-proj" class="btn btn-primary" type="button">+ 新建工程</button>
          </div>
        </div>
        <div class="section-title">我的工程（${store.projects.length}）</div>
        ${projHtml}
        ${exHtml}
      </div>`;

    $$('[data-open-id]', $('#hub-view')).forEach((el) => {
      el.addEventListener('click', () => loadProject(el.dataset.openId));
    });
    $('#btn-new-proj')?.addEventListener('click', openNewProjectModal);
  }

  function openNewProjectModal() {
    openModal({
      title: '新建 PCB 工程（projects/）',
      bodyHtml: `
        <label class="field-label" for="np-name">工程名称（支持中文，目录名自动转为安全 ASCII + 日期）</label>
        <input id="np-name" class="input-ctrl" placeholder="例如：stm32_car 或 电赛小车" />
        <label class="field-label" for="np-layers">板层数</label>
        <select id="np-layers" class="select-ctrl" style="width:100%;max-width:none;">
          <option value="2" selected>2 层板（TOP / BOTTOM）</option>
          <option value="4">4 层板（TOP / In1(GND) / In2(PWR) / BOTTOM）</option>
          <option value="6">6 层板</option>
        </select>
        <label class="field-label" for="np-desc">一句话简介（可选）</label>
        <textarea id="np-desc" class="textarea-ctrl" placeholder="例如：STM32F103 主控，双路电机驱动 + OLED + 5 路循迹"></textarea>
        <p style="font-size:12px;color:var(--muted);margin-top:8px;">PCB 质量模式与布线画法默认留空，可在进入工程后的「待我确认」页或 Stage 1 对话中再选。</p>`,
      footHtml: `
        <button id="np-cancel" class="btn" type="button">取消</button>
        <button id="np-create" class="btn btn-primary" type="button">创建并打开</button>`,
      onMount: (box) => {
        $('#np-name', box).focus();
        $('#np-cancel', box).addEventListener('click', closeModal);
        $('#np-create', box).addEventListener('click', async () => {
          const name = $('#np-name', box).value.trim();
          if (!name) { showToast('请输入工程名称'); return; }
          try {
            const res = await apiJson('/api/projects', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name,
                layers: Number($('#np-layers', box).value),
                description: $('#np-desc', box).value.trim(),
              }),
            });
            closeModal();
            showToast(`已创建 ${res.id}`);
            await loadProject(res.id);
          } catch (err) {
            showToast(`创建失败：${err.message}`);
          }
        });
      },
    });
  }

  // ---------- Sidebar ----------

  function renderSidebar() {
    const st = store.state;
    const stages = st.ir?.workflow?.stages || {};
    let doneCount = 0;
    $('#stage-stepper').innerHTML = STAGE_META.map((s, idx) => {
      const cur = stages[s.key]?.status || 'pending';
      if (cur === 'done' || cur === 'skipped') doneCount += 1;
      return `
        <li class="stage-step ${esc(cur)}" title="${esc(stages[s.key]?.note || '')}">
          <span class="s-num">${cur === 'done' ? '✓' : cur === 'skipped' ? '–' : idx + 1}</span>
          <span>${esc(s.label)}</span>
          <span class="s-tag">${esc(STATUS_LABEL[cur] || cur)}</span>
        </li>`;
    }).join('');
    const sumEl = $('#stepper-summary');
    if (sumEl) sumEl.textContent = `${doneCount}/${STAGE_META.length}`;

    const openAnns = (st.annotations || []).filter((a) => a.status === 'open');
    const schAnns = openAnns.filter((a) => a.target === 'sch' || a.target === 'system').length;
    const pcbAnns = openAnns.filter((a) => a.target === 'pcb').length;
    const blockers = st.audit?.counts?.blocker || 0;
    const unsetModes = !st.readOnly && (!st.ir?.meta?.pcbMode || !st.ir?.meta?.pcbRouteMode);
    const confirmBadge = st.confirm?.activeStage ? '待办' : unsetModes ? '未设' : '';

    const setBadge = (tab, text) => {
      const el = $(`[data-badge="${tab}"]`);
      if (!el) return;
      if (text) { el.textContent = text; el.classList.remove('hidden'); }
      else el.classList.add('hidden');
    };
    setBadge('confirm', confirmBadge);
    setBadge('bom', st.kpis?.openDeferredCount ? `${st.kpis.openDeferredCount}延后` : '');
    setBadge('schematic', schAnns ? String(schAnns) : '');
    setBadge('pcb', pcbAnns ? String(pcbAnns) : '');
    setBadge('audit', blockers ? `${blockers}` : '');

    $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === store.tab));
    updateNavIndicator();

    const recent = (st.events || []).slice(-4).reverse();
    $('#mini-events').innerHTML = recent.length > 0
      ? recent.map((ev) => `<div class="mini-ev ${esc(ev.level)}"><span class="ev-time">${esc(fmtTime(ev.ts))}</span>${esc(ev.message)}</div>`).join('')
      : '<div style="font-size:11.5px;color:var(--muted);padding:4px 6px;">暂无记录</div>';
  }

  // ---------- Active Tab Dispatch ----------

  function renderActiveTab() {
    if (!store.state) return;
    switch (store.tab) {
      case 'overview': renderOverview(); break;
      case 'confirm': renderConfirm(); break;
      case 'bom': renderBom(); break;
      case 'schematic': renderSchematic(); break;
      case 'pcb': renderPcb(); break;
      case 'audit': renderAudit(); break;
      case 'docs': renderDocs(); break;
      default: renderOverview();
    }
  }

  // ---------- Tab 1: Overview ----------

  function renderOverview() {
    const st = store.state;
    const ir = st.ir || {};
    const k = st.kpis || {};
    const openAnns = (st.annotations || []).filter((a) => a.status === 'open');
    const banners = [];

    if (st.confirm?.activeStage) {
      const req = st.confirm.stages?.[st.confirm.activeStage]?.request;
      banners.push(`
        <div class="banner banner-warn">
          <div><strong>等待你确认（${esc(st.confirm.activeStage)}）</strong>：${esc(req?.title || '请查看并提交决定')}</div>
          <button class="btn btn-primary btn-sm" data-goto="confirm" type="button">前往确认</button>
        </div>`);
    } else if (!st.readOnly && (!ir.meta?.pcbMode || !ir.meta?.pcbRouteMode)) {
      banners.push(`
        <div class="banner banner-info">
          <div><strong>提醒：PCB 双轴模式尚未设定</strong> — 请选择质量轴（<code>standard</code> / <code>master</code>）与布线画法轴（<code>router</code> / <code>hybrid</code> / <code>manual</code>）。</div>
          <button class="btn btn-primary btn-sm" data-goto="confirm" type="button">去选择</button>
        </div>`);
    }

    if (!st.readOnly && st.appProjectDir?.status === 'warn') {
      banners.push(`
        <div class="banner banner-warn">
          <div><strong>嘉立创 EDA V4.1 白名单提示</strong>：<code>projects/</code> 尚未加入 <code>APP_PROJECT_DIR</code>，打开 <code>.epro2</code> 可能误报 ZIP 格式错误。请关闭嘉立创 EDA 后运行：<code>.\\scripts\\doctor.ps1 -Workspace .\\projects -FixAppProjectDir</code></div>
        </div>`);
    }

    if (openAnns.length > 0) {
      banners.push(`
        <div class="banner banner-info">
          <div>当前有 <strong>${openAnns.length}</strong> 条未处理的审图批注。</div>
          <button id="btn-copy-ann-prompt" class="btn btn-sm" type="button">复制给 AI 的提示词</button>
        </div>`);
    }

    const blockers = st.audit?.counts?.blocker;
    const craft = store.liveCraft || st.craft;

    const reqRows = (ir.requirements?.items || []).map((r) => {
      const [pl, pc] = PROV_LABEL[r.provenance] || [r.provenance || '-', ''];
      return `<tr><td class="cell-nowrap"><code>${esc(r.id)}</code></td><td class="cell-nowrap">${esc(r.category || '-')}</td><td>${esc(r.text)}</td><td class="cell-nowrap"><span class="pill ${pc}">${esc(pl)}</span></td><td>${esc(r.verification || '-')}</td></tr>`;
    }).join('');

    const events = (st.events || []).slice(-30).reverse().map((ev) => `
      <div class="tl-item ${esc(ev.level)}">
        <div class="tl-meta-stack">
          <span class="tl-time">${esc(fmtTime(ev.ts))}</span>
          <span class="pill">${esc(ev.stage)}</span>
        </div>
        <span class="tl-msg">${esc(ev.message)}</span>
      </div>`).join('');

    const stagesMap = ir.workflow?.stages || {};
    const doneStages = STAGE_META.filter((s) => ['done', 'skipped'].includes(stagesMap[s.key]?.status)).length;
    const pct = Math.round((doneStages / STAGE_META.length) * 100);
    const miniCirc = 2 * Math.PI * 11;
    const miniOffset = miniCirc * (1 - pct / 100);
    const kpiCost = Number(k.bomCostPerBoard ?? 0);
    const kpiWatt = Number(k.totalInputMaxW ?? 0);

    $('#main-content').innerHTML = `
      <div class="page-head">
        <div>
          <h2>${esc(st.name)}</h2>
          <p>${esc(ir.meta?.description || st.meta?.description || '实时工程监督总览')}</p>
        </div>
        <div class="pill-row">
          <div class="overview-progress-pill" title="六阶段完成度">
            <svg class="ring-svg" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
              <circle class="ring-track" cx="14" cy="14" r="11"/>
              <circle class="ring-mini-fill" cx="14" cy="14" r="11" fill="none" stroke-width="3.2" stroke-linecap="round"
                stroke-dasharray="${miniCirc.toFixed(2)}" stroke-dashoffset="${miniCirc.toFixed(2)}" data-target-offset="${miniOffset.toFixed(2)}"/>
            </svg>
            <span style="font-size:12px;font-weight:700;">${doneStages}/${STAGE_META.length} · ${pct}%</span>
          </div>
          <span class="pill">版本 ${esc(ir.meta?.version || 'V1.0')}</span>
          <span class="pill">环境 ${esc((ir.meta?.ambientTempC || [0, 50]).join('~'))} °C</span>
          <span class="pill">周期 ${esc(ir.meta?.lifecycle || 'new')}</span>
        </div>
      </div>
      ${banners.join('')}
      <div class="kpi-grid">
        <div class="kpi-card spotlight-card" style="--i:0;--kpi-accent:linear-gradient(90deg,#0d9488,#2dd4bf);">
          <div class="kpi-head"><span class="kpi-label">模块 / 电源轨</span><span class="kpi-ico">${ICONS.layers}</span></div>
          <div class="kpi-val">${k.moduleCount ?? 0} / ${k.railCount ?? 0}</div>
          <div class="kpi-sub">已确认 ${k.confirmedModules ?? 0} · 板外 ${k.offboardModuleCount ?? 0}</div>
        </div>
        <div class="kpi-card spotlight-card" style="--i:1;--kpi-accent:linear-gradient(90deg,#d97706,#fbbf24);">
          <div class="kpi-head"><span class="kpi-label">单板 BOM 估算</span><span class="kpi-ico" style="color:var(--warn);background:var(--warn-soft);">${ICONS.coin}</span></div>
          <div class="kpi-val" data-count-to="${kpiCost}" data-count-prefix="¥" data-count-decimals="2">¥${kpiCost.toFixed(2)}</div>
          <div class="kpi-sub">${k.bomLineCount ?? 0} 贴装项 · 扩展库 ${k.extendedUniqueCount ?? 0}</div>
        </div>
        <div class="kpi-card spotlight-card" style="--i:2;--kpi-accent:linear-gradient(90deg,#0284c7,#38bdf8);">
          <div class="kpi-head"><span class="kpi-label">最大输入功耗</span><span class="kpi-ico" style="color:var(--accent-2);background:rgba(2,132,199,0.12);">${ICONS.bolt}</span></div>
          <div class="kpi-val" data-count-to="${kpiWatt}" data-count-suffix=" W" data-count-decimals="2">${kpiWatt.toFixed(2)} W</div>
          <div class="kpi-sub">总损耗 ${Number(k.totalLossMaxW ?? 0).toFixed(2)} W</div>
        </div>
        <div class="kpi-card spotlight-card" style="--i:3;--kpi-accent:${(k.openBlockingDeferredCount || 0) > 0 ? 'linear-gradient(90deg,#dc2626,#f87171)' : 'linear-gradient(90deg,#64748b,#94a3b8)'};">
          <div class="kpi-head"><span class="kpi-label">延后项</span><span class="kpi-ico" style="color:${(k.openBlockingDeferredCount || 0) > 0 ? 'var(--danger)' : 'var(--muted)'};background:${(k.openBlockingDeferredCount || 0) > 0 ? 'var(--danger-soft)' : 'var(--surface-hover)'};">${ICONS.clock}</span></div>
          <div class="kpi-val" style="color:${(k.openBlockingDeferredCount || 0) > 0 ? 'var(--danger)' : 'inherit'}" data-count-to="${k.openDeferredCount ?? 0}">${k.openDeferredCount ?? 0}</div>
          <div class="kpi-sub">阻断发布 ${k.openBlockingDeferredCount ?? 0}</div>
        </div>
        <div class="kpi-card spotlight-card" style="--i:4;--kpi-accent:${blockers > 0 ? 'linear-gradient(90deg,#dc2626,#f87171)' : blockers === 0 ? 'linear-gradient(90deg,#059669,#34d399)' : 'linear-gradient(90deg,#64748b,#94a3b8)'};">
          <div class="kpi-head"><span class="kpi-label">静态审查</span><span class="kpi-ico" style="color:${blockers > 0 ? 'var(--danger)' : blockers === 0 ? 'var(--ok)' : 'var(--muted)'};background:${blockers > 0 ? 'var(--danger-soft)' : blockers === 0 ? 'var(--ok-soft)' : 'var(--surface-hover)'};">${ICONS.shield}</span></div>
          <div class="kpi-val" style="color:${blockers > 0 ? 'var(--danger)' : blockers === 0 ? 'var(--ok)' : 'inherit'}">${blockers === undefined ? '未运行' : `${blockers} B`}</div>
          <div class="kpi-sub">${st.audit ? `${st.audit.counts.warning} Warning` : '点击审查页运行'}</div>
        </div>
        <div class="kpi-card spotlight-card" style="--i:5;--kpi-accent:${craft?.blocked ? 'linear-gradient(90deg,#dc2626,#f87171)' : 'linear-gradient(90deg,#0d9488,#6d28d9)'};">
          <div class="kpi-head"><span class="kpi-label">PCB 工艺分</span><span class="kpi-ico" style="color:${craft?.blocked ? 'var(--danger)' : 'var(--purple)'};background:${craft?.blocked ? 'var(--danger-soft)' : 'var(--purple-soft)'};">${ICONS.gauge}</span></div>
          <div class="kpi-val" style="color:${craft?.blocked ? 'var(--danger)' : 'inherit'}" ${craft ? `data-count-to="${Number(craft.score)}" data-count-decimals="${Number.isInteger(Number(craft.score)) ? 0 : 2}"` : ''}>${craft ? `${craft.score}` : '—'}</div>
          <div class="kpi-sub">${craft ? `${esc(craft.effectiveGrade)} · ${esc(craft.profile)}` : '无 PCB 或未评分'}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-title"><span>EDA 资产与快捷入口</span></div>
          <div class="table-wrap">
            <table>
              <tbody>
                <tr><th>工程目录</th><td><code>${esc(st.projectDir)}</code></td></tr>
                <tr><th>EDA 隔离目录</th><td><code>${esc(st.eda?.dir || '尚未导入或创建')}</code></td></tr>
                <tr><th>原理图</th><td>${st.eda?.sheets?.length || 0} 页 (${st.eda?.eschFiles?.length || 0} 文件)</td></tr>
                <tr><th>PCB</th><td>${st.eda?.epcbFiles?.length || 0} 文件 ${st.eda?.archives?.length ? `· ${st.eda.archives.length} 归档` : ''}</td></tr>
                <tr><th>原始资料 / 仿真</th><td>${st.files?.sources?.length || 0} 资料 · ${st.files?.sim?.length || 0} 仿真文件</td></tr>
                <tr><th>导出包</th><td>draft: ${st.files?.exportsDraft?.length || 0} · verified: ${st.files?.exportsVerified?.length || 0}</td></tr>
              </tbody>
            </table>
          </div>
          <div class="action-row">
            <button class="btn btn-sm" data-goto="schematic" type="button">看原理图 / 框图</button>
            <button class="btn btn-sm" data-goto="pcb" type="button">看 PCB / 工艺分</button>
            <button class="btn btn-sm" data-goto="docs" type="button">看报告 / 导出</button>
          </div>
        </div>
        <div class="card">
          <div class="card-title"><span>工作台记录（最近 ${Math.min(30, (st.events || []).length)} 条）</span></div>
          <div class="timeline" style="max-height:280px;overflow-y:auto;">${events || '<div class="empty-state" style="padding:20px;">暂无事件记录</div>'}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-title"><span>需求清单</span><span class="pill">${(ir.requirements?.items || []).length} 条</span></div>
        ${ir.requirements?.summary ? `<p style="margin-bottom:10px;color:var(--text-soft);">${esc(ir.requirements.summary)}</p>` : ''}
        ${reqRows ? `<div class="table-wrap"><table><thead><tr><th>ID</th><th>分类</th><th>需求描述</th><th>来源</th><th>验证方式</th></tr></thead><tbody>${reqRows}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">尚未录入需求条目</div>'}
      </div>`;

    requestAnimationFrame(() => {
      $$('[data-target-offset]', $('#main-content')).forEach((el) => {
        el.style.strokeDashoffset = el.dataset.targetOffset;
      });
    });
    animateKpiNumbers($('#main-content'));

    $$('[data-goto]', $('#main-content')).forEach((b) => {
      b.addEventListener('click', () => switchTab(b.dataset.goto));
    });
    $('#btn-copy-ann-prompt')?.addEventListener('click', () => {
      copyText(`请处理我在 PCB Copilot Studio 监督页留下的 ${openAnns.length} 条审图批注（运行 node scripts/project-manager.mjs check-annotations 查看）。`);
    });
  }

  // ---------- Tab 2: Confirm Gate ----------

  function renderConfirm() {
    const st = store.state;
    const ir = st.ir || {};
    const ro = Boolean(st.readOnly);
    const stage = store.confirmStage;
    const entry = st.confirm?.stages?.[stage] || {};
    const req = entry.request;
    const prevDec = entry.decision;

    const stageTabs = STAGE_META.map((s) => {
      const se = st.confirm?.stages?.[s.key];
      const dot = st.confirm?.activeStage === s.key ? ' ●' : se?.status === 'confirmed' ? ' ✓' : '';
      return `<button class="btn btn-sm ${stage === s.key ? 'active' : ''}" data-cstage="${s.key}" type="button">${esc(s.label)}${dot}</button>`;
    }).join('');

    let selectedPcbMode = prevDec?.choices?.pcbMode || ir.meta?.pcbMode || 'master';
    let selectedProfile = prevDec?.choices?.craftProfile || ir.meta?.craftProfile || 'balanced';
    let selectedRouteMode = prevDec?.choices?.pcbRouteMode || ir.meta?.pcbRouteMode || 'hybrid';
    let selectedQuality = prevDec?.choices?.qualityTier || ir.meta?.qualityTier || 'balanced';
    let selectedDrawMode = prevDec?.choices?.drawMode || ir.meta?.drawMode || 'hybrid';

    const showDualAxis = stage === 'requirements' || stage === 'pcb';
    const dualAxisHtml = showDualAxis ? `
      <div class="field-label">PCB 质量 / 工艺轴（<code>meta.pcbMode</code>）</div>
      <div class="choice-grid" id="cg-pcbmode">
        <button type="button" class="choice-card ${selectedPcbMode === 'standard' ? 'selected' : ''}" data-val="standard">
          <strong>standard · 标准模式</strong>
          <span>快速收敛连通性、基础 DFM/EMC 与 DRC 0，不强制多轮抛光。</span>
        </button>
        <button type="button" class="choice-card ${selectedPcbMode === 'master' ? 'selected' : ''}" data-val="master">
          <strong>master · 大师模式</strong>
          <span>6 维工艺/美观/焊接评分 + 4 档画像 + <code>pcb-master</code> 专职抛光。</span>
        </button>
      </div>
      <div id="profile-wrap" class="${selectedPcbMode === 'master' ? '' : 'hidden'}">
        <div class="field-label">大师工艺画像（<code>meta.craftProfile</code>）</div>
        <div class="choice-grid" id="cg-profile">
          <button type="button" class="choice-card ${selectedProfile === 'balanced' ? 'selected' : ''}" data-val="balanced"><strong>balanced（默认）</strong><span>工程均衡：回流、美学、焊接全面兼顾</span></button>
          <button type="button" class="choice-card ${selectedProfile === 'hand-solder' ? 'selected' : ''}" data-val="hand-solder"><strong>hand-solder</strong><span>手焊友好：强化热焊盘、防立碑与烙铁头空间</span></button>
          <button type="button" class="choice-card ${selectedProfile === 'smt-compact' ? 'selected' : ''}" data-val="smt-compact"><strong>smt-compact</strong><span>紧凑贴片：侧重高密度回流与过孔纪律</span></button>
          <button type="button" class="choice-card ${selectedProfile === 'exam' ? 'selected' : ''}" data-val="exam"><strong>exam</strong><span>比赛 / 展示板：强化 5 秒美学、丝印与可读性</span></button>
        </div>
      </div>
      <div class="field-label">PCB 布线画法轴（<code>meta.pcbRouteMode</code>）</div>
      <div class="choice-grid cols-3" id="cg-routemode">
        <button type="button" class="choice-card spotlight-card ${selectedRouteMode === 'router' ? 'selected' : ''}" data-val="router">
          <strong>router · 布线器</strong>
          <span>快、极省 token、下限高；批量求解后 <code>plan-apply</code>。</span>
        </button>
        <button type="button" class="choice-card spotlight-card ${selectedRouteMode === 'hybrid' ? 'selected' : ''}" data-val="hybrid">
          <strong>hybrid · 混合 <span class="pill pill-ok" style="font-size:10px;padding:0 6px;margin-left:3px;">推荐</span></strong>
          <span>关键网（电源/热回路/去耦/晶振/差分）精控锁定 + 其余批量求解。</span>
        </button>
        <button type="button" class="choice-card spotlight-card ${selectedRouteMode === 'manual' ? 'selected' : ''}" data-val="manual">
          <strong>manual · AI 手绘</strong>
          <span>上限最高，但慢且耗 token；强制单网 2–3 次止损。</span>
        </button>
      </div>
      ${stage === 'requirements' ? `
      <div class="grid-2" style="margin-top:8px;">
        <div>
          <label class="field-label" for="cf-qt">原理图质量档（<code>qualityTier</code>）</label>
          <select id="cf-qt" class="select-ctrl" style="width:100%;max-width:none;">
            <option value="balanced" ${selectedQuality === 'balanced' ? 'selected' : ''}>balanced（均衡）</option>
            <option value="quality" ${selectedQuality === 'quality' ? 'selected' : ''}>quality（高严谨）</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="cf-dm">原理图画法（<code>drawMode</code>）</label>
          <select id="cf-dm" class="select-ctrl" style="width:100%;max-width:none;">
            <option value="hybrid" ${selectedDrawMode === 'hybrid' ? 'selected' : ''}>hybrid（结合排版器，快省 token）</option>
            <option value="manual" ${selectedDrawMode === 'manual' ? 'selected' : ''}>manual（AI 精细手排）</option>
          </select>
        </div>
      </div>` : ''}` : '';

    const reqHtml = req ? `
      <div class="banner banner-info" style="display:block;">
        <strong>AI 发起的确认请求：${esc(req.title)}</strong>
        ${req.summary ? `<p style="margin-top:6px;white-space:pre-wrap;">${esc(req.summary)}</p>` : ''}
        ${req.questions?.length ? `<ul style="margin:6px 0 0 18px;">${req.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ul>` : ''}
        <div style="font-size:11px;color:var(--muted);margin-top:6px;">发起时间：${esc(fmtTime(req.requestedAt))}</div>
      </div>` : '<p style="color:var(--muted);font-size:13px;margin-bottom:10px;">当前阶段没有挂起的 AI 主动请求，你也可以随时主动提交决定写入 <code>studio/confirm.json</code>。</p>';

    const prevHtml = prevDec ? `
      <div class="banner banner-ok" style="display:block;">
        <strong>上次提交（${esc(fmtTime(prevDec.submittedAt))}）</strong>：动作 <code>${esc(prevDec.action)}</code>
        ${prevDec.note ? `<p style="margin-top:4px;white-space:pre-wrap;">备注：${esc(prevDec.note)}</p>` : ''}
      </div>` : '';

    $('#main-content').innerHTML = `
      <div class="page-head">
        <div>
          <h2>阶段确认闸门（Confirm Gate）</h2>
          <p>你的选择会安全写入 <code>studio/confirm.json</code>，由 AI 读取并同步到 <code>design-ir.json</code>（网页绝不直接改动 <code>.eprj3</code> 源文件）。</p>
        </div>
      </div>
      <div class="pill-row" style="margin-bottom:14px;">${stageTabs}</div>
      ${ro ? '<div class="banner banner-warn">当前为只读模式，无法提交确认。</div>' : ''}
      <div class="card">
        ${reqHtml}
        ${prevHtml}
        ${dualAxisHtml}
        <label class="field-label" for="cf-note">补充说明 / 修改意见</label>
        <textarea id="cf-note" class="textarea-ctrl" placeholder="例如：主控改用 STM32F103C8T6，板框 60×40mm，电源接口放左侧...">${esc(prevDec?.note || '')}</textarea>
        <div class="action-row">
          <button id="cf-approve" class="btn btn-ok" type="button" ${ro ? 'disabled' : ''}>批准并继续</button>
          ${stage === 'architecture' ? `<button id="cf-draft" class="btn btn-primary" type="button" ${ro ? 'disabled' : ''}>先画初版（带延后项授权）</button>` : ''}
          <button id="cf-revise" class="btn btn-warn" type="button" ${ro ? 'disabled' : ''}>要求修改</button>
        </div>
      </div>`;

    $$('[data-cstage]', $('#main-content')).forEach((b) => {
      b.addEventListener('click', () => { store.confirmStage = b.dataset.cstage; renderConfirm(); });
    });
    const bindGroup = (id, onChange) => {
      const wrap = $(id, $('#main-content'));
      if (!wrap) return;
      $$('.choice-card', wrap).forEach((card) => {
        card.addEventListener('click', () => {
          $$('.choice-card', wrap).forEach((c) => c.classList.remove('selected'));
          card.classList.add('selected');
          onChange(card.dataset.val);
        });
      });
    };
    bindGroup('#cg-pcbmode', (v) => {
      selectedPcbMode = v;
      $('#profile-wrap')?.classList.toggle('hidden', v !== 'master');
    });
    bindGroup('#cg-profile', (v) => { selectedProfile = v; });
    bindGroup('#cg-routemode', (v) => { selectedRouteMode = v; });

    async function submit(action) {
      const choices = showDualAxis ? {
        pcbMode: selectedPcbMode,
        craftProfile: selectedProfile,
        pcbRouteMode: selectedRouteMode,
        ...(stage === 'requirements' ? { qualityTier: $('#cf-qt').value, drawMode: $('#cf-dm').value } : {}),
      } : {};
      const note = $('#cf-note').value.trim();
      try {
        await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stage, action, choices, note }),
        });
        const chatHint = `我在监督网页提交了【${stage}】阶段确认（${action}），请读取 studio/confirm.json 并继续。`;
        showToast('确认已保存！');
        await loadProject(store.currentId, { silent: true });
        openModal({
          title: '确认已保存到 studio/confirm.json',
          bodyHtml: `<p>回到 AI 聊天框发送下面这句话即可继续：</p><pre style="margin-top:10px;white-space:pre-wrap;">${esc(chatHint)}</pre>`,
          footHtml: `<button id="cm-copy" class="btn btn-primary" type="button">复制提示词</button><button id="cm-ok" class="btn" type="button">关闭</button>`,
          onMount: (box) => {
            $('#cm-copy', box).addEventListener('click', () => copyText(chatHint));
            $('#cm-ok', box).addEventListener('click', closeModal);
          },
        });
      } catch (err) {
        showToast(`提交失败：${err.message}`);
      }
    }
    $('#cf-approve')?.addEventListener('click', () => submit('approve'));
    $('#cf-draft')?.addEventListener('click', () => submit('draft'));
    $('#cf-revise')?.addEventListener('click', () => submit('revise'));
  }

  // ---------- Tab 3: Architecture & BOM ----------

  function renderBom() {
    const st = store.state;
    const ir = st.ir || {};
    const pt = st.powerTree || { rails: [], errors: [], warnings: [], autoDeferred: [] };
    const mods = ir.modules || [];
    const bom = ir.bom || [];
    const deferred = [...(ir.deferred || []), ...(pt.autoDeferred || []).map((d) => ({ ...d, auto: true }))];

    const railRows = (pt.rails || []).map((r) => {
      const hr = r.headroomPct;
      const hrCls = hr === null || hr === undefined ? '' : hr < 0 ? 'danger' : hr < 20 ? 'warn' : 'ok';
      return `<tr>
        <td><strong>${esc(r.id)}</strong><div style="font-size:11px;color:var(--muted);">${esc(r.name || '')}</div></td>
        <td><code>${esc(r.parentRailId || 'ROOT')}</code></td>
        <td class="num">${r.voltageV ?? '?'} V</td>
        <td>${esc(r.converterType || '-')}</td>
        <td class="num">${r.directMaxA} A</td>
        <td class="num">${r.reflectedMaxA} A</td>
        <td class="num"><strong>${r.totalMaxA} A</strong></td>
        <td class="num">${r.lossMaxW} W</td>
        <td><span class="pill ${hrCls ? `pill-${hrCls}` : ''}">${hr ?? '?'}%</span></td>
      </tr>`;
    }).join('');

    const modCards = mods.map((m) => {
      const kindLabel = m.kind === 'offboard' ? '板外模块' : m.kind === 'boardMating' ? '板端对接' : '板载集成';
      const params = (m.params || []).map((p) => {
        const [pl, pc] = PROV_LABEL[p.provenance] || [p.provenance || '-', ''];
        return `<div style="display:flex;justify-content:space-between;font-size:12px;padding:2px 0;"><span>${esc(p.name)}</span><span><strong>${esc(p.value)}</strong> <span class="pill ${pc}" style="font-size:10px;padding:0 5px;">${esc(pl)}</span></span></div>`;
      }).join('');
      return `
        <div class="card" style="margin-bottom:0;">
          <div class="card-title">
            <span>${esc(m.name || m.id)}</span>
            <span class="pill ${m.kind === 'offboard' ? '' : 'pill-accent'}">${kindLabel}</span>
          </div>
          <p style="font-size:12.5px;color:var(--muted);margin-bottom:8px;">${esc(m.summary || '')}</p>
          ${params}
        </div>`;
    }).join('');

    const sourceFiles = st.files?.sources || [];
    const sourcePdfs = sourceFiles.filter((f) => /\.pdf$/i.test(f.name));
    const canOpenPdf = !SNAPSHOT && !st.readOnly;
    const candidates = Array.isArray(ir.candidates) ? ir.candidates : (Array.isArray(ir.selectionDecisions) ? ir.selectionDecisions : []);

    const findMatchingPdf = (mpn, lcsc) => {
      const keys = [lcsc, mpn].map((x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '')).filter((k) => k.length >= 4);
      for (const f of sourcePdfs) {
        const fn = f.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (keys.some((k) => fn.includes(k) || (k.length >= 6 && fn.includes(k.slice(0, 8))))) return f.path;
      }
      return '';
    };

    const renderDsBtn = (dsRef, labelOverride = '', titlePrefix = '') => {
      if (!dsRef || !dsRef.file) {
        if (dsRef?.documentId) return `<span class="pill" title="手册编号">${esc(dsRef.documentId)} · P.${dsRef.page || 1}</span>`;
        return '—';
      }
      const txt = labelOverride || `手册 P.${dsRef.page || 1}`;
      if (!canOpenPdf) return `<span class="pill" title="请在本地 sources/ 查看">${esc(txt)}</span>`;
      return `<button class="btn btn-sm" type="button" data-open-pdf="${esc(dsRef.file)}" data-pdf-page="${dsRef.page || 1}" data-pdf-title="${esc(`${titlePrefix ? `${titlePrefix} · ` : ''}${dsRef.file.split('/').pop()} (P.${dsRef.page || 1})`)}" data-pdf-docid="${esc(dsRef.documentId || '')}">${esc(txt)}</button>`;
    };

    const candGroupsHtml = candidates.map((g) => {
      const opts = Array.isArray(g.options) ? g.options : [];
      const cards = opts.map((o) => {
        const dsRef = normalizeDatasheetRef(o.datasheet, o.datasheetFile || findMatchingPdf(o.mpn, o.lcsc), o.datasheetPage, o.documentId);
        const bullets = (o.highlights || o.pros || []).slice(0, 4).map((x) => `<li>${esc(x)}</li>`).join('');
        return `
          <div class="cand-card ${o.selected ? 'selected' : ''}">
            <div class="cand-head">
              <div>
                <div class="cand-mpn">${esc(o.mpn || o.name || '-')}</div>
                <div style="font-size:11.5px;color:var(--muted);">${esc(o.package || '')}${o.lcsc ? ` · <code>${esc(o.lcsc)}</code>` : ''}</div>
              </div>
              <span class="pill ${o.selected ? 'pill-ok' : ''}">${o.selected ? '已选用 ✓' : esc(o.badge || '备选')}</span>
            </div>
            <div class="cand-chips">
              ${o.unitPrice !== undefined ? `<span class="pill">¥${Number(o.unitPrice).toFixed(2)}</span>` : ''}
              ${o.stock !== undefined ? `<span class="pill">库存 ${esc(o.stock)}</span>` : ''}
              ${o.lcscTier ? `<span class="pill ${o.lcscTier === 'basic' ? 'pill-ok' : 'pill-warn'}">${esc(o.lcscTier)}</span>` : ''}
              ${o.keySpec ? `<span class="pill pill-accent">${esc(o.keySpec)}</span>` : ''}
            </div>
            ${bullets ? `<ul class="cand-bullets">${bullets}</ul>` : ''}
            ${o.reason ? `<div class="cand-reason">${esc(o.reason)}</div>` : ''}
            <div class="cand-foot">
              <span style="font-size:11px;color:var(--muted);">${o.documentId ? `<code>${esc(o.documentId)}</code>` : ''}</span>
              ${dsRef?.file ? renderDsBtn(dsRef, `查看手册 P.${dsRef.page || 1}`, o.mpn || g.role) : ''}
            </div>
          </div>`;
      }).join('');
      return `
        <div class="cand-group">
          <div class="cand-group-head">
            <strong>${esc(g.role || g.title || g.id || '器件对比')}${g.refdes ? ` · <code>${esc(g.refdes)}</code>` : ''}</strong>
            <span class="pill">${opts.length} 个候选</span>
          </div>
          <div class="cand-grid">${cards}</div>
        </div>`;
    }).join('');

    const bomRows = bom.map((b) => {
      const dsRef = normalizeDatasheetRef(b.datasheet, b.datasheetFile || findMatchingPdf(b.mpn, b.lcsc), b.datasheetPage, b.documentId);
      return `
      <tr style="${b.addIntoBom === false ? 'opacity:0.55;' : ''}">
        <td><strong>${esc(b.refdes)}</strong></td>
        <td>${esc(b.module || '-')}</td>
        <td>${esc(b.mpn || '-')}</td>
        <td><code>${esc(b.lcsc || '—')}</code></td>
        <td>${esc(b.package || '-')}</td>
        <td class="num">${b.qty ?? 1}</td>
        <td class="num">${b.unitPrice !== undefined ? `¥${Number(b.unitPrice).toFixed(2)}` : '—'}</td>
        <td class="num">${b.stock ?? '—'}</td>
        <td><span class="pill ${b.lcscTier === 'basic' ? 'pill-ok' : b.lcscTier === 'extended' ? 'pill-warn' : ''}">${esc(b.lcscTier || '-')}</span></td>
        <td>${b.canPaster === true ? '✓' : b.canPaster === false ? '手焊' : '—'}</td>
        <td>${renderDsBtn(dsRef, dsRef?.page ? `P.${dsRef.page}` : '手册', `${b.refdes} ${b.mpn || ''}`)}</td>
        <td style="font-size:11.5px;color:var(--muted);">${esc((b.alternates || []).join(', ') || '—')}</td>
      </tr>`;
    }).join('');

    const pdfStripHtml = sourcePdfs.map((f) => renderDsBtn({ file: f.path, page: 1 }, `📄 ${f.name} (${fmtBytes(f.size)})`, f.name)).join('');

    const defRows = deferred.map((d) => `
      <tr>
        <td><code>${esc(d.id || 'AUTO')}</code></td>
        <td>${esc(d.category || '-')}</td>
        <td>${esc(d.summary)}</td>
        <td><span class="pill ${d.status === 'closed' ? 'pill-ok' : d.blocksRelease ? 'pill-danger' : 'pill-warn'}">${esc(d.status === 'closed' ? '已关闭' : d.blocksRelease ? '阻断发布' : '待补')}</span></td>
        <td style="font-size:12px;color:var(--muted);">${esc(d.closeEvidence || '—')}</td>
      </tr>`).join('');

    $('#main-content').innerHTML = `
      <div class="page-head"><div><h2>方案架构、供电树与 BOM</h2><p>由 <code>design-ir.json</code> 经 <code>design-ledger.mjs</code> 实时折算。</p></div></div>
      ${(pt.errors || []).map((e) => `<div class="banner banner-danger">${esc(e)}</div>`).join('')}
      <div class="card">
        <div class="card-title"><span>供电树自底向上折算</span><span class="pill">输入 ${pt.totalInputTypW ?? 0}W 典型 / ${pt.totalInputMaxW ?? 0}W 峰值</span></div>
        ${railRows ? `<div class="table-wrap"><table><thead><tr><th>电源轨</th><th>上级</th><th class="num">电压</th><th>拓扑</th><th class="num">直连</th><th class="num">下级折算</th><th class="num">总计</th><th class="num">损耗</th><th>余量</th></tr></thead><tbody>${railRows}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">尚未定义电源轨</div>'}
      </div>
      ${candGroupsHtml ? `
      <div class="card" id="candidate-cards">
        <div class="card-title"><span>核心器件候选对比</span><span class="pill pill-accent">${candidates.length} 组决策</span></div>
        ${candGroupsHtml}
      </div>` : ''}
      <div class="card">
        <div class="card-title"><span>BOM 物料清单</span><span class="pill">${bom.length} 行</span></div>
        ${bomRows ? `<div class="table-wrap"><table><thead><tr><th>位号</th><th>模块</th><th>型号</th><th>立创 C 号</th><th>封装</th><th class="num">数量</th><th class="num">单价</th><th class="num">库存</th><th>档位</th><th>SMT</th><th>手册</th><th>替代料</th></tr></thead><tbody>${bomRows}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">尚未录入 BOM</div>'}
      </div>
      ${sourcePdfs.length ? `
      <div class="card">
        <div class="card-title"><span>数据手册 PDF 预览（<code>sources/</code>）</span><span class="pill">${sourcePdfs.length} 份 · 支持 #page=N 跳转</span></div>
        <div class="source-strip">${pdfStripHtml}</div>
      </div>` : ''}
      <div class="card">
        <div class="card-title"><span>模块划分（${mods.length}）</span></div>
        ${modCards ? `<div class="grid-2">${modCards}</div>` : '<div class="empty-state" style="padding:18px;">尚未录入模块</div>'}
      </div>
      <div class="card">
        <div class="card-title"><span>延后项账本（Deferred Ledger）</span><span class="pill">${deferred.length} 条</span></div>
        ${defRows ? `<div class="table-wrap"><table><thead><tr><th>ID</th><th>分类</th><th>说明</th><th>状态</th><th>关闭依据</th></tr></thead><tbody>${defRows}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">暂无延后项</div>'}
      </div>`;

    $$('[data-open-pdf]').forEach((btn) => {
      btn.addEventListener('click', () => openPdfModal({
        file: btn.dataset.openPdf,
        page: Number(btn.dataset.pdfPage) || 1,
        title: btn.dataset.pdfTitle || '',
        documentId: btn.dataset.pdfDocid || '',
      }));
    });
  }

  // ---------- Interactive Pan/Zoom SVG Viewer + Pin Helper ----------

  function mountInteractiveViewer({ stageEl, statusEl, target, pageKey, isAnnotate, svgText, imgUrl, categories, onReload }) {
    if (store.viewerAbort) store.viewerAbort.abort();
    const ac = new AbortController();
    store.viewerAbort = ac;
    const ro = Boolean(store.state?.readOnly);
    stageEl.innerHTML = '<div class="viewer-canvas"></div><div class="viewer-status">滚轮缩放 · 拖拽平移</div>';
    const canvas = $('.viewer-canvas', stageEl);
    const status = $('.viewer-status', stageEl);

    let scale = 1;
    let tx = 0;
    let ty = 0;
    let contentW = 1000;
    let contentH = 700;

    const applyTransform = (smooth = false) => {
      canvas.classList.toggle('smooth-zoom', smooth);
      canvas.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
      status.textContent = `${Math.round(scale * 100)}%${isAnnotate() && !ro ? ' · 批注模式（点击图面落针）' : ' · 滚轮缩放 / 拖拽平移'}`;
    };

    const fit = (smooth = false) => {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      scale = Math.min((rect.width - 28) / contentW, (rect.height - 28) / contentH);
      if (!Number.isFinite(scale) || scale <= 0) scale = 1;
      tx = (rect.width - contentW * scale) / 2;
      ty = (rect.height - contentH * scale) / 2;
      applyTransform(smooth);
    };

    if (svgText) {
      const svgEl = parseSafeSvg(svgText);
      if (!svgEl) {
        stageEl.innerHTML = '<div class="empty-state">SVG 解析失败</div>';
        return { fit, zoom: () => {} };
      }
      const vb = (svgEl.getAttribute('viewBox') || '').trim().split(/\s+/).map(Number);
      if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        contentW = Number(svgEl.getAttribute('width')) || 1200;
        contentH = Math.round(contentW * (vb[3] / vb[2]));
      } else {
        contentW = Number(svgEl.getAttribute('width')) || 1170;
        contentH = Number(svgEl.getAttribute('height')) || 825;
      }
      svgEl.setAttribute('width', String(contentW));
      svgEl.setAttribute('height', String(contentH));
      canvas.style.width = `${contentW}px`;
      canvas.style.height = `${contentH}px`;
      canvas.appendChild(svgEl);
      fit();
    } else if (imgUrl) {
      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = pageKey;
      img.onload = () => {
        contentW = img.naturalWidth || 1200;
        contentH = img.naturalHeight || 800;
        canvas.style.width = `${contentW}px`;
        canvas.style.height = `${contentH}px`;
        fit();
      };
      canvas.appendChild(img);
    }

    // Draw pins for this view
    const pins = (store.state?.annotations || []).filter((a) => a.target === target && a.page === pageKey && a.xPct !== null && a.yPct !== null);
    pins.forEach((a, idx) => {
      const pin = document.createElement('div');
      pin.className = `pin-marker ${a.status === 'resolved' ? 'resolved' : ''}`;
      pin.style.left = `${a.xPct}%`;
      pin.style.top = `${a.yPct}%`;
      pin.title = `#${idx + 1} [${a.category}] ${a.text}`;
      pin.innerHTML = `<span>${idx + 1}</span>`;
      pin.addEventListener('click', (e) => {
        e.stopPropagation();
        showToast(`#${idx + 1} [${a.category}] ${a.text}`);
      });
      canvas.appendChild(pin);
    });

    let dragging = false;
    let moved = false;
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;

    // Hover & drag info
    stageEl.addEventListener('mousemove', (e) => {
      if (dragging) {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) moved = true;
        tx += e.clientX - lastX;
        ty += e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        applyTransform();
        return;
      }
      const el = e.target.closest?.('[data-native-id], [data-net]');
      if (el && statusEl) {
        const nid = el.getAttribute('data-native-id') || '';
        const net = el.getAttribute('data-net') || '';
        statusEl.textContent = [net ? `NET: ${net}` : '', nid].filter(Boolean).join(' · ');
      }
    }, { signal: ac.signal });

    stageEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      downX = e.clientX;
      downY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
      if (!isAnnotate()) stageEl.classList.add('dragging');
    }, { signal: ac.signal });
    window.addEventListener('mouseup', () => {
      dragging = false;
      stageEl.classList.remove('dragging');
    }, { signal: ac.signal });

    stageEl.addEventListener('click', (e) => {
      if (moved || ro || !isAnnotate()) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const xPct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
      const yPct = Math.max(0, Math.min(100, ((e.clientY - rect.top) / rect.height) * 100));
      const hit = e.target.closest?.('[data-native-id], [data-net]');
      const nativeId = hit?.getAttribute('data-native-id') || '';
      const net = hit?.getAttribute('data-net') || '';
      openAddAnnotationModal({ target, page: pageKey, xPct, yPct, nativeId, net, categories, onReload });
    });

    stageEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = stageEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const next = Math.max(0.15, Math.min(12, scale * factor));
      tx = mx - (mx - tx) * (next / scale);
      ty = my - (my - ty) * (next / scale);
      scale = next;
      applyTransform();
    }, { passive: false });

    const zoom = (factor) => {
      const rect = stageEl.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      const next = Math.max(0.15, Math.min(12, scale * factor));
      tx = cx - (cx - tx) * (next / scale);
      ty = cy - (cy - ty) * (next / scale);
      scale = next;
      applyTransform(true);
    };

    return { fit, zoom, applyTransform };
  }

  function openAddAnnotationModal({ target, page, xPct, yPct, nativeId, net, categories, onReload }) {
    openModal({
      title: `新增审图批注 (${xPct.toFixed(1)}%, ${yPct.toFixed(1)}%)`,
      bodyHtml: `
        ${nativeId || net ? `<p style="font-size:12px;color:var(--muted);margin-bottom:8px;">命中元素：<code>${esc(net ? `NET=${net} ` : '')}${esc(nativeId)}</code></p>` : ''}
        <label class="field-label" for="an-cat">问题分类</label>
        <select id="an-cat" class="select-ctrl" style="width:100%;max-width:none;">
          ${categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
        </select>
        <label class="field-label" for="an-text">修改指令（给 AI 看）</label>
        <textarea id="an-text" class="textarea-ctrl" placeholder="例如：把 R12 挪到 U2 引脚 2mm 以内，避免压丝印..."></textarea>`,
      footHtml: `<button id="an-cancel" class="btn" type="button">取消</button><button id="an-save" class="btn btn-primary" type="button">保存批注</button>`,
      onMount: (box) => {
        $('#an-text', box).focus();
        $('#an-cancel', box).addEventListener('click', closeModal);
        $('#an-save', box).addEventListener('click', async () => {
          const text = $('#an-text', box).value.trim();
          if (!text) { showToast('请输入批注内容'); return; }
          try {
            await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/annotations`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ target, page, xPct, yPct, nativeId, net, category: $('#an-cat', box).value, text }),
            });
            closeModal();
            showToast('批注已保存');
            await onReload();
          } catch (err) {
            showToast(`保存失败：${err.message}`);
          }
        });
      },
    });
  }

  function renderAnnotationPanel(panelEl, target, pageKey, onReload) {
    const ro = Boolean(store.state?.readOnly);
    const items = (store.state?.annotations || []).filter((a) => a.target === target && a.page === pageKey);
    const openCount = items.filter((a) => a.status === 'open').length;
    panelEl.innerHTML = `
      <div class="card-title" style="margin-bottom:8px;">
        <span>本页批注 (${items.length})</span>
        ${openCount ? `<button id="ann-copy" class="btn btn-sm" type="button">复制提示</button>` : ''}
      </div>
      ${ro ? '<p style="font-size:11.5px;color:var(--muted);margin-bottom:8px;">只读模式，不可添加批注。</p>' : '<p style="font-size:11.5px;color:var(--muted);margin-bottom:8px;">打开「点选批注」后点击左侧图面即可落针。</p>'}
      ${items.length === 0 ? `<div class="empty-state" style="padding:26px 14px;"><div class="empty-ico">${ICONS.pin}</div>本页暂无批注</div>` : items.map((a, idx) => `
        <div class="ann-item ${a.status === 'resolved' ? 'resolved' : ''}">
          <div class="ann-item-head">
            <span class="ann-num">${idx + 1}</span>
            <span class="pill" style="font-size:10.5px;">${esc(a.category)}</span>
            <span style="margin-left:auto;color:var(--muted);font-size:10.5px;">${a.status === 'resolved' ? '已处理' : '待处理'}</span>
          </div>
          <div class="ann-text">${esc(a.text)}</div>
          ${a.net || a.nativeId ? `<div class="ann-meta">${esc(a.net ? `NET:${a.net} ` : '')}${esc(a.nativeId || '')}</div>` : ''}
          ${a.resolutionNote ? `<div class="ann-meta" style="color:var(--ok);">处理：${esc(a.resolutionNote)}</div>` : ''}
          ${ro ? '' : `<div class="ann-actions">
            <button class="btn btn-sm" data-toggle-ann="${esc(a.id)}" data-next="${a.status === 'resolved' ? 'open' : 'resolved'}" type="button">${a.status === 'resolved' ? '重开' : '标为已处理'}</button>
            <button class="btn btn-sm btn-danger-ghost" data-del-ann="${esc(a.id)}" type="button">删除</button>
          </div>`}
        </div>`).join('')}`;

    $('#ann-copy', panelEl)?.addEventListener('click', () => {
      copyText(`请处理我在监督页（${target}/${pageKey}）留下的 ${openCount} 条审图批注。`);
    });
    $$('[data-toggle-ann]', panelEl).forEach((b) => {
      b.addEventListener('click', async () => {
        await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/annotations/${encodeURIComponent(b.dataset.toggleAnn)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: b.dataset.next }),
        });
        await onReload();
      });
    });
    $$('[data-del-ann]', panelEl).forEach((b) => {
      b.addEventListener('click', async () => {
        await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/annotations/${encodeURIComponent(b.dataset.delAnn)}`, { method: 'DELETE' });
        await onReload();
      });
    });
  }

  // ---------- Tab 4: Schematic Preview ----------

  async function renderSchematic() {
    const st = store.state;
    const ro = Boolean(st.readOnly);
    const sheets = st.eda?.sheets || [];
    const pngs = (st.files?.preview || []).filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f.name) && /sch|sheet/i.test(f.name));

    const options = [{ id: 'system', label: 'P1 · 系统框图 (design-ir)' }];
    sheets.forEach((s, i) => options.push({ id: s.id, label: `P${i + 2} · ${s.title} (${s.fileName})`, sheet: s }));
    if (!SNAPSHOT) pngs.forEach((p) => options.push({ id: `img:${p.path}`, label: `PNG · ${p.name}`, img: p.path }));

    if (!options.some((o) => o.id === store.schPage)) store.schPage = 'system';
    const cur = options.find((o) => o.id === store.schPage);
    const target = cur.id === 'system' ? 'system' : 'sch';

    $('#main-content').innerHTML = `
      <div class="page-head">
        <div><h2>原理图与系统框图</h2><p>离线矢量渲染自 <code>design-ir.json</code> 与 <code>.esch2</code>（支持悬停查看 <code>data-native-id</code> 与点击落针批注）。</p></div>
        <span id="sch-hover" class="pill">就绪</span>
      </div>
      <div class="viewer-layout">
        <div class="viewer-shell">
          <div class="viewer-toolbar">
            <select id="sch-select" class="select-ctrl">${options.map((o) => `<option value="${esc(o.id)}" ${o.id === store.schPage ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
            ${!SNAPSHOT && !cur.img ? `<button id="sch-wm" class="btn btn-sm ${store.schWatermark ? 'active' : ''}" type="button">草稿水印</button>` : ''}
            ${!SNAPSHOT && cur.sheet ? `<button id="sch-hl" class="btn btn-sm ${store.schHighlights ? 'active' : ''}" type="button">审计高亮</button>` : ''}
            <button id="sch-zi" class="btn btn-sm" type="button" title="放大">+</button>
            <button id="sch-zo" class="btn btn-sm" type="button" title="缩小">−</button>
            <button id="sch-fit" class="btn btn-sm" type="button">适配</button>
            ${ro ? '' : `<button id="sch-ann-btn" class="btn btn-sm ${store.schAnnotate ? 'active' : ''}" type="button">点选批注</button>`}
          </div>
          <div id="sch-stage" class="viewer-stage ${store.schAnnotate && !ro ? 'annotate-mode' : ''}"><div class="empty-state">加载中...</div></div>
        </div>
        <div id="sch-ann-panel" class="ann-panel"></div>
      </div>`;

    const reload = async () => { await loadProject(store.currentId, { silent: true }); };
    renderAnnotationPanel($('#sch-ann-panel'), target, cur.id, reload);

    let svgText = null;
    let imgUrl = null;
    try {
      if (SNAPSHOT) {
        svgText = cur.id === 'system' ? SNAPSHOT.svgs.system : SNAPSHOT.svgs.sch?.[cur.id];
      } else if (cur.img) {
        imgUrl = `/api/project/${encodeURIComponent(store.currentId)}/file?path=${encodeURIComponent(cur.img)}`;
      } else if (cur.id === 'system') {
        const qs = store.schWatermark ? '?watermark=' + encodeURIComponent('草稿 · 未通过审核门') : '';
        const res = await fetch(`/api/project/${encodeURIComponent(store.currentId)}/svg/system${qs}`);
        if (res.ok) svgText = await res.text();
      } else if (cur.sheet) {
        const params = new URLSearchParams({
          file: cur.sheet.file,
          page: String(cur.sheet.pageIndex),
          highlights: store.schHighlights ? '1' : '0',
          watermark: store.schWatermark ? '草稿 · 未通过审核门' : '',
        });
        const res = await fetch(`/api/project/${encodeURIComponent(store.currentId)}/svg/sch?${params}`);
        if (res.ok) svgText = await res.text();
      }
    } catch {
      svgText = null;
    }

    let ctrl = { fit: () => {}, zoom: () => {}, applyTransform: () => {} };
    if (svgText || imgUrl) {
      ctrl = mountInteractiveViewer({
        stageEl: $('#sch-stage'),
        statusEl: $('#sch-hover'),
        target,
        pageKey: cur.id,
        isAnnotate: () => store.schAnnotate,
        svgText,
        imgUrl,
        categories: ['连线', '选型', '标注', '排版', '供电', '其他'],
        onReload: reload,
      });
    } else {
      $('#sch-stage').innerHTML = '<div class="empty-state"><strong>暂无可渲染的原理图</strong>完成 Stage 2 架构录入或 Stage 3 原理图后会自动出现。</div>';
    }

    $('#sch-select').addEventListener('change', (e) => { store.schPage = e.target.value; renderSchematic(); });
    $('#sch-wm')?.addEventListener('click', () => { store.schWatermark = !store.schWatermark; renderSchematic(); });
    $('#sch-hl')?.addEventListener('click', () => { store.schHighlights = !store.schHighlights; renderSchematic(); });
    $('#sch-zi').addEventListener('click', () => ctrl.zoom(1.25));
    $('#sch-zo').addEventListener('click', () => ctrl.zoom(0.8));
    $('#sch-fit').addEventListener('click', () => ctrl.fit(true));
    $('#sch-ann-btn')?.addEventListener('click', () => {
      store.schAnnotate = !store.schAnnotate;
      $('#sch-ann-btn').classList.toggle('active', store.schAnnotate);
      $('#sch-stage').classList.toggle('annotate-mode', store.schAnnotate);
      ctrl.applyTransform();
    });
  }

  // ---------- Tab 5: PCB & Craft Score ----------

  async function renderPcb() {
    const st = store.state;
    const ro = Boolean(st.readOnly);
    const hasPcb = (st.eda?.epcbFiles?.length || 0) > 0;
    const nets = st.nets || [];

    const layerBtns = [
      ['all', '全部'],
      ['top', '顶层'],
      ['bottom', '底层'],
      ...(SNAPSHOT ? [] : [['inner', '内层']]),
      ['silk', '丝印'],
    ].map(([v, l]) => `<button class="btn btn-sm ${store.pcbLayers === v ? 'active' : ''}" data-layer="${v}" type="button">${l}</button>`).join('');

    $('#main-content').innerHTML = `
      <div class="page-head">
        <div><h2>PCB 2D 预览与大师工艺分</h2><p>实时渲染自 <code>.epcb2</code>（支持分层过滤、飞线、网络高亮、点选批注与 6 维工艺分）。</p></div>
        <span id="pcb-hover" class="pill">${hasPcb ? esc(st.eda.epcbFiles[0]) : '无 PCB 文件'}</span>
      </div>
      ${hasPcb ? `
      <div class="viewer-layout">
        <div class="viewer-shell">
          <div class="viewer-toolbar">
            ${layerBtns}
            ${!SNAPSHOT ? `
            <select id="pcb-net" class="select-ctrl" style="max-width:160px;">
              <option value="">高亮网络（全部）</option>
              ${nets.map((n) => `<option value="${esc(n)}" ${n === store.pcbNet ? 'selected' : ''}>${esc(n)}</option>`).join('')}
            </select>
            <button id="pcb-rn" class="btn btn-sm ${store.pcbRatsnest ? 'active' : ''}" type="button">飞线</button>
            <select id="pcb-ov" class="select-ctrl" style="max-width:136px;">
              <option value="audit" ${store.pcbOverlay === 'audit' ? 'selected' : ''}>标记：审计</option>
              <option value="craft" ${store.pcbOverlay === 'craft' ? 'selected' : ''}>标记：工艺扣分</option>
              <option value="none" ${store.pcbOverlay === 'none' ? 'selected' : ''}>标记：关闭</option>
            </select>
            <button id="pcb-th" class="btn btn-sm" type="button">${store.pcbTheme === 'dark' ? '亮底' : '暗底'}</button>` : ''}
            <button id="pcb-zi" class="btn btn-sm" type="button" title="放大">+</button>
            <button id="pcb-zo" class="btn btn-sm" type="button" title="缩小">−</button>
            <button id="pcb-fit" class="btn btn-sm" type="button">适配</button>
            ${ro ? '' : `<button id="pcb-ann-btn" class="btn btn-sm ${store.pcbAnnotate ? 'active' : ''}" type="button">点选批注</button>`}
          </div>
          <div id="pcb-stage" class="viewer-stage ${store.pcbTheme === 'dark' ? 'pcb-dark' : ''} ${store.pcbAnnotate && !ro ? 'annotate-mode' : ''}"><div class="empty-state">加载 PCB 中...</div></div>
        </div>
        <div id="pcb-ann-panel" class="ann-panel"></div>
      </div>
      <div id="craft-card" class="card" style="margin-top:16px;"></div>` : `
      <div class="card empty-state"><strong>尚未检测到 <code>.epcb2</code> PCB 文件</strong>${st.isExample ? '当前内置示例仅包含 <code>design-ir.json</code>（可在「原理图预览」查看系统框图）。' : '请将嘉立创 <code>.eprj3</code> 工程导入 <code>eda/</code> 或先完成 Stage 5 布局布线。'}</div>`}
      <div id="pcb-gallery"></div>`;

    const galleryImgs = (st.files?.preview || []).filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.name));
    if (galleryImgs.length > 0 && !SNAPSHOT && !ro) {
      const badgeFor = (name) => {
        const n = name.toLowerCase();
        if (n.includes('3d')) return '3D 渲染';
        if (n.includes('top')) return '顶层导出';
        if (n.includes('bot')) return '底层导出';
        if (n.includes('sch')) return '原理图';
        if (n.includes('iso') || n.includes('angle') || n.includes('persp')) return '3D 视角';
        return '高清导出';
      };
      const cards = galleryImgs.map((f) => {
        const url = projectFileUrl(f.path);
        const dl = projectFileUrl(f.path, { download: true });
        return `
          <button class="gallery-card" type="button" data-lb-url="${esc(url)}" data-lb-dl="${esc(dl)}" data-lb-title="${esc(f.name)}" data-lb-sub="${esc(`${f.path} · ${fmtBytes(f.size)}`)}">
            <div class="gallery-thumb">
              <img src="${esc(url)}" alt="${esc(f.name)}" loading="lazy" />
              <span class="gallery-badge">${esc(badgeFor(f.name))}</span>
            </div>
            <div class="gallery-meta"><strong>${esc(f.name)}</strong><span>${fmtBytes(f.size)}</span></div>
          </button>`;
      }).join('');
      $('#pcb-gallery').innerHTML = `
        <div class="card" style="margin-top:16px;">
          <div class="card-title"><span>高清导出图 / 3D PNG 画廊（<code>preview/</code>）</span><span class="pill pill-accent">${galleryImgs.length} 张 · 点击放大</span></div>
          <div class="gallery-grid">${cards}</div>
        </div>`;
      $$('[data-lb-url]', $('#pcb-gallery')).forEach((el) => {
        el.addEventListener('click', () => openImageLightbox({
          url: el.dataset.lbUrl,
          downloadUrl: el.dataset.lbDl,
          title: el.dataset.lbTitle,
          subtitle: el.dataset.lbSub,
        }));
      });
    }

    if (!hasPcb) return;

    const pageKey = st.eda.epcbFiles[0];
    const reload = async () => { await loadProject(store.currentId, { silent: true }); };
    renderAnnotationPanel($('#pcb-ann-panel'), 'pcb', pageKey, reload);

    let svgText = null;
    try {
      if (SNAPSHOT) {
        svgText = SNAPSHOT.svgs.pcb?.[store.pcbLayers] || SNAPSHOT.svgs.pcb?.all;
      } else {
        const params = new URLSearchParams({
          layers: store.pcbLayers,
          theme: store.pcbTheme,
          ratsnest: store.pcbRatsnest ? '1' : '0',
          highlightNet: store.pcbNet,
          audit: store.pcbOverlay === 'audit' ? '1' : '0',
          craft: store.pcbOverlay === 'craft' ? '1' : '0',
          profile: store.craftProfile,
        });
        const res = await fetch(`/api/project/${encodeURIComponent(store.currentId)}/svg/pcb?${params}`);
        if (res.ok) svgText = await res.text();
      }
    } catch {
      svgText = null;
    }

    let ctrl = { fit: () => {}, zoom: () => {}, applyTransform: () => {} };
    if (svgText) {
      ctrl = mountInteractiveViewer({
        stageEl: $('#pcb-stage'),
        statusEl: $('#pcb-hover'),
        target: 'pcb',
        pageKey,
        isAnnotate: () => store.pcbAnnotate,
        svgText,
        categories: ['走线', '布局', '焊接', '丝印', '禁布', '过孔', '其他'],
        onReload: reload,
      });
    } else {
      $('#pcb-stage').innerHTML = '<div class="empty-state">PCB 渲染失败</div>';
    }

    $$('[data-layer]').forEach((b) => b.addEventListener('click', () => { store.pcbLayers = b.dataset.layer; renderPcb(); }));
    $('#pcb-net')?.addEventListener('change', (e) => { store.pcbNet = e.target.value; renderPcb(); });
    $('#pcb-rn')?.addEventListener('click', () => { store.pcbRatsnest = !store.pcbRatsnest; renderPcb(); });
    $('#pcb-ov')?.addEventListener('change', (e) => { store.pcbOverlay = e.target.value; renderPcb(); });
    $('#pcb-th')?.addEventListener('click', () => { store.pcbTheme = store.pcbTheme === 'dark' ? 'light' : 'dark'; renderPcb(); });
    $('#pcb-zi').addEventListener('click', () => ctrl.zoom(1.25));
    $('#pcb-zo').addEventListener('click', () => ctrl.zoom(0.8));
    $('#pcb-fit').addEventListener('click', () => ctrl.fit(true));
    $('#pcb-ann-btn')?.addEventListener('click', () => {
      store.pcbAnnotate = !store.pcbAnnotate;
      $('#pcb-ann-btn').classList.toggle('active', store.pcbAnnotate);
      $('#pcb-stage').classList.toggle('annotate-mode', store.pcbAnnotate);
      ctrl.applyTransform();
    });

    await renderCraftCard();
  }

  async function renderCraftCard() {
    const el = $('#craft-card');
    if (!el) return;
    let c = store.liveCraft;
    if (!SNAPSHOT && (!c || c.profile !== store.craftProfile)) {
      try {
        c = await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/craft?profile=${encodeURIComponent(store.craftProfile)}`);
        store.liveCraft = c;
      } catch {
        c = store.state?.craft || null;
      }
    }
    if (!c) {
      el.innerHTML = '<div class="empty-state" style="padding:18px;">暂无工艺评分数据</div>';
      return;
    }
    const totalScore = Math.max(0, Math.min(100, Number(c.score ?? 0)));
    const ringR = 40;
    const ringCirc = 2 * Math.PI * ringR;
    const ringTarget = ringCirc * (1 - totalScore / 100);
    const ringColor = c.blocked ? '#ef4444' : totalScore >= 88 ? '#10b981' : totalScore >= 72 ? '#14b8a6' : totalScore >= 55 ? '#f59e0b' : '#ef4444';

    const dims = Object.entries(c.dimensions || {}).map(([k, d], i) => {
      const score = Number(d.score ?? 0);
      const cls = score >= 88 ? 'ok' : score >= 72 ? '' : score >= 55 ? 'warn' : 'danger';
      return `
        <div class="dim-row">
          <span>${esc(DIM_LABELS[k] || k)}</span>
          <div class="bar-track"><div class="bar-fill ${cls}" style="transition-delay:${i * 55}ms" data-bar-width="${Math.max(0, Math.min(100, score))}%"></div></div>
          <span class="num">${score.toFixed(1)}</span>
        </div>`;
    }).join('');
    const fixes = (c.topFixes || []).map((f) => `<tr><td class="cell-nowrap"><code>${esc(f.rule)}</code></td><td class="num">-${f.points}</td><td>${esc(f.message)}</td></tr>`).join('');

    el.innerHTML = `
      <div class="card-title">
        <span>PCB 大师 6 维工艺评分</span>
        ${!SNAPSHOT ? `<select id="craft-prof" class="select-ctrl" style="width:auto;min-width:155px;">
          ${['balanced', 'hand-solder', 'smt-compact', 'exam'].map((p) => `<option value="${p}" ${p === store.craftProfile ? 'selected' : ''}>画像：${p}</option>`).join('')}
        </select>` : `<span class="pill">画像：${esc(c.profile)}</span>`}
      </div>
      ${c.blocked ? `<div class="banner banner-danger">存在 ${c.blockingCount} 项硬阻断缺陷（必须先修复，不以美观分掩盖）</div>` : ''}
      <div class="craft-header">
        <div class="grade-ring-box ${c.blocked ? 'blocked' : ''}">
          <svg class="grade-ring-svg" width="96" height="96" viewBox="0 0 96 96" aria-hidden="true">
            <circle class="grade-ring-track" cx="48" cy="48" r="${ringR}"/>
            <circle class="grade-ring-fill" cx="48" cy="48" r="${ringR}" stroke="${ringColor}"
              stroke-dasharray="${ringCirc.toFixed(2)}" stroke-dashoffset="${ringCirc.toFixed(2)}" data-target-offset="${ringTarget.toFixed(2)}"/>
          </svg>
          <div class="grade-center">
            <span class="g-letter" style="color:${ringColor}">${esc(c.blocked ? 'F' : c.rawGrade)}</span>
            <span class="g-score">${c.score}/100</span>
          </div>
        </div>
        <div style="flex:1;min-width:200px;">
          <strong>${esc(c.profileLabel || c.profile)}</strong>
          <p style="color:var(--muted);margin-top:3px;font-size:13px;">${esc(c.verdict)}</p>
          <div class="pill-row" style="margin-top:8px;">
            <span class="pill">${c.copperLayers}L</span>
            ${c.boardSizeMm ? `<span class="pill">${Number(c.boardSizeMm.width).toFixed(1)} × ${Number(c.boardSizeMm.height).toFixed(1)} mm</span>` : ''}
          </div>
        </div>
      </div>
      <div style="margin-bottom:14px;">${dims}</div>
      ${fixes ? `<div class="field-label">优先抛光项（Top ${c.topFixes.length}）</div><div class="table-wrap"><table><thead><tr><th>规则</th><th class="num">扣分</th><th>说明</th></tr></thead><tbody>${fixes}</tbody></table></div>` : ''}`;

    requestAnimationFrame(() => {
      const ringEl = $('.grade-ring-fill', el);
      if (ringEl) ringEl.style.strokeDashoffset = ringEl.dataset.targetOffset;
      $$('[data-bar-width]', el).forEach((b) => { b.style.width = b.dataset.barWidth; });
    });

    $('#craft-prof', el)?.addEventListener('change', (e) => {
      store.craftProfile = e.target.value;
      renderCraftCard();
    });
  }

  // ---------- Tab 6: Audit & Trials ----------

  function renderAudit() {
    const st = store.state;
    const ro = Boolean(st.readOnly);
    const audit = st.audit;
    const trials = st.trials;

    const allFindings = audit ? [
      ...(audit.findings?.blocker || []).map((f) => ({ ...f, sev: 'blocker' })),
      ...(audit.findings?.warning || []).map((f) => ({ ...f, sev: 'warning' })),
      ...(audit.findings?.info || []).map((f) => ({ ...f, sev: 'info' })),
      ...(audit.findings?.pass || []).map((f) => ({ ...f, sev: 'pass' })),
    ] : [];
    const filtered = store.auditFilter === 'all' ? allFindings : allFindings.filter((f) => f.sev === store.auditFilter);

    const sevPill = { blocker: 'pill-danger', warning: 'pill-warn', info: 'pill-accent', pass: 'pill-ok' };
    const fRows = filtered.map((f) => `
      <tr>
        <td><span class="pill ${sevPill[f.sev] || ''}">${esc(f.sev.toUpperCase())}</span></td>
        <td><code>${esc(f.rule || '-')}</code></td>
        <td style="font-size:12px;">${esc(f.file || '-')}</td>
        <td>${esc(f.message)}</td>
      </tr>`).join('');

    const trialBlocks = (trials?.rounds || []).map((r) => {
      const rows = (r.trials || []).map((t) => {
        const m = t.metrics || {};
        const lenStr = Number.isFinite(Number(m.totalTraceLengthMm)) ? Number(m.totalTraceLengthMm).toFixed(2) : '-';
        const drcText = m.drc ? (m.drc.passed ? 'PASS' : `${m.drc.total} err`) : (m.auditBlockers ?? '-');
        return `
        <tr>
          <td><code>${esc(t.id)}</code></td>
          <td>${esc(t.engine || '-')}${t.routeMode ? ` <span class="pill" style="font-size:10px;">${esc(t.routeMode)}</span>` : ''}</td>
          <td class="num">${m.unroutedBreaks ?? '-'}</td>
          <td class="num">${m.viaCount ?? '-'}</td>
          <td class="num">${lenStr}</td>
          <td class="num">${esc(drcText)}</td>
          <td class="num">${m.craft?.score ?? '-'}</td>
          <td><span class="pill ${t.status === 'adopted' ? 'pill-ok' : t.status === 'discarded' ? 'pill-danger' : ''}">${esc(t.status)}</span></td>
        </tr>`;
      }).join('');
      return `
        <div class="card">
          <div class="card-title"><span>Round ${r.round} ${r.note ? `· ${esc(r.note)}` : ''}</span><span class="pill">${esc(r.mode || 'standard')}${r.routeMode ? ` · ${esc(r.routeMode)}` : ''}</span></div>
          ${rows ? `<div class="table-wrap"><table><thead><tr><th>ID</th><th>引擎</th><th class="num">断网</th><th class="num">过孔</th><th class="num">线长(mm)</th><th class="num">Blocker</th><th class="num">工艺分</th><th>状态</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<div style="color:var(--muted);font-size:12.5px;">本轮暂无试布记录</div>'}
        </div>`;
    }).join('');

    $('#main-content').innerHTML = `
      <div class="page-head">
        <div><h2>确定性静态审查与试布台账</h2><p>静态审查（<code>eprj3-audit.mjs</code>）仅做离线只读分析，不替代嘉立创原生 DRC 与人工视觉复核。</p></div>
        ${!ro && !SNAPSHOT ? `<button id="btn-run-audit" class="btn btn-primary btn-sm" type="button">立即运行审查</button>` : ''}
      </div>
      <div class="card">
        <div class="card-title">
          <span>审查结果${audit ? `（${esc(fmtTime(audit.generatedAt))}）` : ''}</span>
          <div class="pill-row">
            ${['all', 'blocker', 'warning', 'info', 'pass'].map((k) => {
              const cnt = k === 'all' ? allFindings.length : (audit?.counts?.[k] || 0);
              return `<button class="btn btn-sm ${store.auditFilter === k ? 'active' : ''}" data-af="${k}" type="button">${k} (${cnt})</button>`;
            }).join('')}
          </div>
        </div>
        ${!audit ? '<div class="empty-state" style="padding:20px;">尚未运行静态审查</div>' : fRows ? `<div class="table-wrap"><table><thead><tr><th>级别</th><th>规则</th><th>文件</th><th>详情</th></tr></thead><tbody>${fRows}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">该筛选条件下无条目</div>'}
      </div>
      <div class="section-title">PCB 试布与回滚台账（<code>pcb-trials.mjs</code>）</div>
      ${trialBlocks || '<div class="card empty-state" style="padding:20px;">暂无试布台账（Stage 5 运行 <code>pcb-trials.mjs begin-round</code> 后出现）。</div>'}`;

    $$('[data-af]').forEach((b) => b.addEventListener('click', () => { store.auditFilter = b.dataset.af; renderAudit(); }));
    $('#btn-run-audit')?.addEventListener('click', async () => {
      const btn = $('#btn-run-audit');
      btn.disabled = true;
      btn.textContent = '审查中...';
      try {
        await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/audit`, { method: 'POST' });
        showToast('静态审查完成');
        await loadProject(store.currentId, { silent: true });
      } catch (err) {
        showToast(`审查失败：${err.message}`);
        btn.disabled = false;
        btn.textContent = '立即运行审查';
      }
    });
  }

  // ---------- Tab 7: Docs & Exports ----------

  async function renderDocs() {
    const st = store.state;
    const docs = st.files?.docs || [];
    const sims = st.files?.sim || [];
    const draft = st.files?.exportsDraft || [];
    const verified = st.files?.exportsVerified || [];
    const allViewable = [...docs, ...sims.filter((f) => /\.(log|cir|asc|txt|md|png|jpe?g|webp|svg)$/i.test(f.name))];

    if (!store.selectedDoc && allViewable.length > 0) store.selectedDoc = allViewable[0].path;

    const iconForDoc = (name) => {
      if (/\.(png|jpe?g|webp|svg)$/i.test(name)) return ICONS.img;
      if (/\.(log|cir|asc)$/i.test(name)) return ICONS.terminal;
      return ICONS.doc;
    };
    const listHtml = allViewable.map((d) => `
      <button class="doc-btn ${store.selectedDoc === d.path ? 'active' : ''}" data-doc="${esc(d.path)}" type="button">
        <span class="doc-ico">${iconForDoc(d.name)}</span>
        <span class="doc-btn-body">
          <strong>${esc(d.name)}</strong>
          <span class="doc-size">${esc(d.path)} · ${fmtBytes(d.size)}</span>
        </span>
      </button>`).join('');

    const fileRows = (arr) => arr.map((f) => `
      <tr>
        <td><code>${esc(f.path)}</code></td>
        <td class="num">${fmtBytes(f.size)}</td>
        <td>${!SNAPSHOT && !st.readOnly ? `<a class="btn btn-sm" href="/api/project/${encodeURIComponent(store.currentId)}/file?path=${encodeURIComponent(f.path)}&download=1">下载</a>` : '—'}</td>
      </tr>`).join('');

    $('#main-content').innerHTML = `
      <div class="page-head"><div><h2>文档报告、仿真日志与交付导出</h2><p>浏览 <code>BOM_SPEC.md</code>、<code>docs/01~04-*.md</code> 确定性报告、SPICE 日志及 <code>exports/</code> 产物。</p></div></div>
      <div class="docs-layout" style="margin-bottom:18px;">
        <div class="doc-list">${listHtml || '<div class="card empty-state" style="padding:18px;">暂无文档</div>'}</div>
        <div id="doc-viewer" class="card md-body" style="min-height:260px;"><div class="empty-state">选择左侧文件查看</div></div>
      </div>
      <div class="grid-2">
        <div class="card">
          <div class="card-title"><span>正式发布包（<code>exports/verified/</code>）</span><span class="pill ${st.releaseManifests?.verified ? 'pill-ok' : ''}">${st.releaseManifests?.verified ? '已通过门禁' : '空'}</span></div>
          ${verified.length ? `<div class="table-wrap"><table><thead><tr><th>文件</th><th class="num">大小</th><th>操作</th></tr></thead><tbody>${fileRows(verified)}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">暂无已验证发布包</div>'}
        </div>
        <div class="card">
          <div class="card-title"><span>草稿导出包（<code>exports/draft/</code>）</span><span class="pill pill-warn">${draft.length} 文件</span></div>
          ${draft.length ? `<div class="table-wrap"><table><thead><tr><th>文件</th><th class="num">大小</th><th>操作</th></tr></thead><tbody>${fileRows(draft)}</tbody></table></div>` : '<div class="empty-state" style="padding:18px;">暂无草稿包</div>'}
        </div>
      </div>`;

    $$('[data-doc]').forEach((b) => b.addEventListener('click', () => { store.selectedDoc = b.dataset.doc; renderDocs(); }));

    if (store.selectedDoc) {
      const viewer = $('#doc-viewer');
      if (/\.(png|jpe?g|webp|svg)$/i.test(store.selectedDoc)) {
        if (SNAPSHOT || st.readOnly) {
          viewer.innerHTML = '<div class="empty-state">离线快照未嵌入此图片</div>';
        } else {
          const url = projectFileUrl(store.selectedDoc);
          const dl = projectFileUrl(store.selectedDoc, { download: true });
          viewer.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><strong>${esc(store.selectedDoc.split('/').pop())}</strong><a class="btn btn-sm" href="${esc(dl)}">下载原图</a></div><div class="doc-img-wrap"><img src="${esc(url)}" alt="${esc(store.selectedDoc)}" /></div>`;
        }
        return;
      }
      let content = store.docCache[store.selectedDoc];
      if (content === undefined && !SNAPSHOT) {
        viewer.innerHTML = '<div class="empty-state">读取中...</div>';
        try {
          const res = await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/doc?path=${encodeURIComponent(store.selectedDoc)}`);
          content = res.content;
          store.docCache[store.selectedDoc] = content;
        } catch (err) {
          viewer.innerHTML = `<div class="empty-state">读取失败：${esc(err.message)}</div>`;
          return;
        }
      }
      if (content === undefined) {
        viewer.innerHTML = '<div class="empty-state">离线快照未嵌入此文件</div>';
      } else if (/\.md$/i.test(store.selectedDoc)) {
        viewer.innerHTML = renderMarkdown(content);
      } else {
        viewer.innerHTML = `<div class="pre-wrap"><button class="btn btn-sm pre-copy-btn" type="button" data-copy-pre="1">复制</button><pre><code>${esc(content)}</code></pre></div>`;
      }
      $$('[data-copy-pre]', viewer).forEach((btn) => {
        btn.addEventListener('click', () => {
          const codeEl = $('code', btn.parentElement);
          copyText(codeEl ? codeEl.textContent : '');
        });
      });
    }
  }

  // ---------- Global Wiring ----------

  function init() {
    applyTheme();
    $('#btn-theme').addEventListener('click', () => {
      store.theme = store.theme === 'dark' ? 'light' : 'dark';
      applyTheme();
    });
    $('#btn-home').addEventListener('click', () => { if (!SNAPSHOT) loadHub(); });
    $('#project-select').addEventListener('change', (e) => {
      if (SNAPSHOT) return;
      if (e.target.value) loadProject(e.target.value);
      else loadHub();
    });
    $('#btn-refresh').addEventListener('click', () => {
      const ico = $('.ico-spin-target', $('#btn-refresh'));
      if (ico) {
        ico.classList.remove('is-spinning');
        void ico.offsetWidth;
        ico.classList.add('is-spinning');
      }
      if (store.currentId) loadProject(store.currentId);
      else loadHub();
      showToast('已刷新');
    });
    $('#btn-render').addEventListener('click', async () => {
      if (!store.currentId) return;
      const btn = $('#btn-render');
      const lbl = $('.btn-label', btn);
      btn.disabled = true;
      btn.classList.add('btn-busy');
      if (lbl) lbl.textContent = '渲染中...';
      try {
        const res = await apiJson(`/api/project/${encodeURIComponent(store.currentId)}/render-previews`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: store.pcbTheme }),
        });
        showToast(`已生成 ${res.files?.length || 0} 张离线 SVG`);
        await loadProject(store.currentId, { silent: true });
      } catch (err) {
        showToast(`渲染失败：${err.message}`);
      } finally {
        btn.disabled = false;
        btn.classList.remove('btn-busy');
        if (lbl) lbl.textContent = '渲染预览';
      }
    });
    $('#btn-export-html').addEventListener('click', () => {
      if (!store.currentId) return;
      window.location.href = `/api/project/${encodeURIComponent(store.currentId)}/export-html`;
    });
    $('#btn-shutdown').addEventListener('click', () => {
      openModal({
        title: '停止本地 Studio 服务？',
        bodyHtml: '<p>停止后页面将断开连接，所有已保存的批注与确认记录保留在 <code>studio/</code> 目录中。随时可重新运行 <code>open-studio.cmd</code> 启动。</p>',
        footHtml: '<button id="sd-cancel" class="btn" type="button">取消</button><button id="sd-ok" class="btn btn-danger-ghost" type="button" style="border-color:var(--danger);">确认退出</button>',
        onMount: (box) => {
          $('#sd-cancel', box).addEventListener('click', closeModal);
          $('#sd-ok', box).addEventListener('click', async () => {
            closeModal();
            try { await fetch('/api/shutdown', { method: 'POST' }); } catch { /* ignore */ }
            if (store.sse) store.sse.close();
            setLiveStatus('pill-danger', '服务已停止');
            showToast('Studio 服务已停止');
          });
        },
      });
    });

    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    $('#modal-close').addEventListener('click', closeModal);
    $('#modal-backdrop').addEventListener('click', (e) => { if (e.target === $('#modal-backdrop')) closeModal(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#modal-backdrop').classList.contains('hidden')) closeModal();
    });
    window.addEventListener('resize', updateNavIndicator, { passive: true });
    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest?.('.spotlight-card');
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    }, { passive: true });

    if (SNAPSHOT) {
      loadProject(SNAPSHOT.state.id);
      return;
    }

    const params = new URLSearchParams(location.search);
    const wanted = params.get('project');
    loadProjectList().then((data) => {
      const id = wanted || data?.defaultProject;
      if (id) loadProject(id);
      else loadHub();
    }).catch((err) => {
      setLiveStatus('pill-danger', '连接失败');
      $('#hub-view').classList.remove('hidden');
      $('#hub-view').innerHTML = `<div class="empty-state"><strong>无法连接 Studio 服务</strong>${esc(err.message)}</div>`;
    });
  }

  init();
})();
