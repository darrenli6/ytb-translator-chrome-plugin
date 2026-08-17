const PANEL_ID = 'supadata-transcript-panel-host';
const FLOAT_ID  = 'supadata-float-sub';
const BATCH = 30;
const AHEAD = 15;

type TranscriptChunk = { text: string; offset?: number; duration?: number };
type TranscriptResponse = {
  content?: string | TranscriptChunk[];
  lang?: string;
  availableLangs?: string[];
};

interface FloatSettings {
  fontSize: number;    // 14–40, default 24
  origColor: string;   // default '#999999'
  transColor: string;  // default '#ffffff'
  bgOpacity: number;   // 10–100, default 85
}

const DEFAULT_SETTINGS: FloatSettings = {
  fontSize: 24,
  origColor: '#999999',
  transColor: '#ffffff',
  bgOpacity: 85,
};

// Module-level settings, loaded from storage on init
let gSettings: FloatSettings = { ...DEFAULT_SETTINGS };

interface PanelState {
  chunks: TranscriptChunk[];
  translations: Map<number, string>;  // index → translated text
  translating: boolean;
  nextBatchStart: number;             // Infinity = not yet triggered
  stopSync: (() => void) | null;
}

export default defineContentScript({
  matches: ['*://www.youtube.com/*', '*://m.youtube.com/*'],
  runAt: 'document_idle',
  main() {
    browser.storage.local.get('floatSettings').then((stored) => {
      if (stored.floatSettings) {
        gSettings = { ...DEFAULT_SETTINGS, ...(stored.floatSettings as Partial<FloatSettings>) };
      }
    });
    watchNavigation();
  },
});

// ── Navigation watcher ────────────────────────────────────────────────────────

function watchNavigation() {
  let lastUrl = '';
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    document.getElementById(PANEL_ID)?.remove();
    document.getElementById(FLOAT_ID)?.remove();
    if (location.pathname === '/watch') {
      let tries = 0;
      const poll = setInterval(() => {
        tries++;
        if (tryMount() || tries > 40) clearInterval(poll);
      }, 250);
    }
  }, 600);
}

// ── Mount ─────────────────────────────────────────────────────────────────────

function tryMount(): boolean {
  if (document.getElementById(PANEL_ID)) return true;
  const target =
    document.querySelector<HTMLElement>('#secondary #secondary-inner') ??
    document.querySelector<HTMLElement>('#secondary-inner') ??
    document.querySelector<HTMLElement>('#secondary');
  if (!target) return false;
  const host = document.createElement('div');
  host.id = PANEL_ID;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = styles + markup;
  target.prepend(host);
  initPanel(shadow);
  return true;
}

// ── Panel init ────────────────────────────────────────────────────────────────

function initPanel(shadow: ShadowRoot) {
  const header        = shadow.querySelector<HTMLElement>('.panel-header')!;
  const chevron       = shadow.querySelector<HTMLElement>('.chevron')!;
  const body          = shadow.querySelector<HTMLElement>('.panel-body')!;
  const refresh       = shadow.querySelector<HTMLButtonElement>('.refresh')!;
  const settingsBtn   = shadow.querySelector<HTMLButtonElement>('.settings-btn')!;
  const settingsPanel = shadow.querySelector<HTMLElement>('.settings-panel')!;
  const translateBtn  = shadow.querySelector<HTMLButtonElement>('.translate-btn-main')!;
  const status        = shadow.querySelector<HTMLElement>('.status')!;
  const content       = shadow.querySelector<HTMLElement>('.content')!;
  const meta          = shadow.querySelector<HTMLElement>('.meta')!;

  // Settings inputs
  const sSize       = shadow.querySelector<HTMLInputElement>('.s-size')!;
  const sSizeVal    = shadow.querySelector<HTMLElement>('.s-size-val')!;
  const sOrigColor  = shadow.querySelector<HTMLInputElement>('.s-orig-color')!;
  const sTransColor = shadow.querySelector<HTMLInputElement>('.s-trans-color')!;
  const sOpacity    = shadow.querySelector<HTMLInputElement>('.s-opacity')!;
  const sOpacityVal = shadow.querySelector<HTMLElement>('.s-opacity-val')!;

  const state: PanelState = {
    chunks: [],
    translations: new Map(),
    translating: false,
    nextBatchStart: Infinity,
    stopSync: null,
  };

  // Sync inputs to current settings
  sSize.value       = String(gSettings.fontSize);
  sSizeVal.textContent = `${gSettings.fontSize}px`;
  sOrigColor.value  = gSettings.origColor;
  sTransColor.value = gSettings.transColor;
  sOpacity.value    = String(gSettings.bgOpacity);
  sOpacityVal.textContent = `${gSettings.bgOpacity}%`;

  // ── Collapse / expand ──
  header.addEventListener('click', () => {
    const collapsed = body.classList.toggle('collapsed');
    chevron.textContent = collapsed ? '▼' : '▲';
  });

  // ── Settings toggle ──
  settingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    settingsPanel.hidden = !settingsPanel.hidden;
    settingsBtn.classList.toggle('active', !settingsPanel.hidden);
  });

  // ── Settings live-update ──
  function onSettingChange() {
    gSettings = {
      fontSize:  Number(sSize.value),
      origColor:  sOrigColor.value,
      transColor: sTransColor.value,
      bgOpacity:  Number(sOpacity.value),
    };
    sSizeVal.textContent    = `${gSettings.fontSize}px`;
    sOpacityVal.textContent = `${gSettings.bgOpacity}%`;
    applyFloatSettings(gSettings);
    browser.storage.local.set({ floatSettings: gSettings });
  }
  sSize.addEventListener('input', onSettingChange);
  sOrigColor.addEventListener('input', onSettingChange);
  sTransColor.addEventListener('input', onSettingChange);
  sOpacity.addEventListener('input', onSettingChange);

  // ── Load transcript ──
  async function doLoad() {
    const url = getVideoUrl();
    if (!url) return setStatus(status, '请打开一个 YouTube 视频页面。', 'error');

    refresh.classList.add('spinning');
    translateBtn.disabled = true;
    content.innerHTML = '<div class="empty">正在获取字幕…</div>';
    meta.textContent = '';
    state.chunks = [];
    state.translations.clear();
    state.translating = false;
    state.nextBatchStart = Infinity;
    state.stopSync?.();
    state.stopSync = null;
    hideFloat();
    setStatus(status, '正在获取字幕…', 'loading');

    try {
      const result = await browser.runtime.sendMessage({
        type: 'supadata-transcript',
        url,
      }) as TranscriptResponse;

      const chunks = extractChunks(result);
      if (!chunks.length) {
        content.innerHTML = '<div class="empty">这个视频没有可用字幕。</div>';
        setStatus(status, '没有找到字幕', 'error');
        return;
      }

      state.chunks = chunks;
      const langLabel = result.lang ? result.lang.toUpperCase() : 'AUTO';
      meta.textContent = `${langLabel} · ${chunks.length} 条字幕`;
      renderChunks(content, chunks);
      translateBtn.disabled = false;
      setStatus(status, `已加载 ${chunks.length} 条，点"翻译"开始`, 'success');
      state.stopSync = setupVideoSync(state, shadow, content, status);
    } catch (err) {
      content.innerHTML = '<div class="empty">获取字幕失败</div>';
      setStatus(status, err instanceof Error ? err.message : '获取字幕失败', 'error');
    } finally {
      refresh.classList.remove('spinning');
    }
  }

  refresh.addEventListener('click', (e) => { e.stopPropagation(); doLoad(); });

  // ── Translate button: start from current video position ──
  translateBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.chunks.length) return;
    const video = document.querySelector<HTMLVideoElement>('video');
    const timeMs = video ? video.currentTime * 1000 : 0;
    const idx = findActiveChunk(state.chunks, timeMs);
    state.nextBatchStart = idx >= 0 ? idx : 0;
    triggerNextBatch(state, shadow, status);
  });

  // ── Timestamp click → seek ──
  content.addEventListener('click', (e) => {
    const ts = (e.target as HTMLElement).closest<HTMLElement>('.ts');
    if (ts?.dataset.offset !== undefined) {
      const video = document.querySelector<HTMLVideoElement>('video');
      if (video) video.currentTime = Number(ts.dataset.offset) / 1000;
    }
  });

  // Auto-load on mount
  setTimeout(() => doLoad(), 800);
}

// ── Video sync ────────────────────────────────────────────────────────────────

function setupVideoSync(
  state: PanelState,
  shadow: ShadowRoot,
  content: HTMLElement,
  status: HTMLElement,
): () => void {
  let lastIdx = -1;
  let userScrolling = false;
  let scrollTimer = 0;

  content.addEventListener('scroll', () => {
    userScrolling = true;
    clearTimeout(scrollTimer);
    scrollTimer = window.setTimeout(() => { userScrolling = false; }, 3000);
  });

  let rafId = 0;
  let prevTime = -1;

  const tick = () => {
    const video = document.querySelector<HTMLVideoElement>('video');
    if (video && video.currentTime !== prevTime) {
      prevTime = video.currentTime;
      const timeMs = video.currentTime * 1000;
      const idx = findActiveChunk(state.chunks, timeMs);

      if (idx !== lastIdx) {
        lastIdx = idx;

        // Highlight active line in panel
        shadow.querySelector('.line.active')?.classList.remove('active');
        if (idx >= 0) {
          const line = shadow.querySelector<HTMLElement>(`.line[data-index="${idx}"]`);
          if (line) {
            line.classList.add('active');
            if (!userScrolling) line.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }

        // Update floating overlay
        if (idx >= 0) {
          const chunk = state.chunks[idx];
          if (chunk) showFloat(chunk.text, state.translations.get(idx) ?? null);
        } else {
          hideFloat();
        }
      }

      // Rolling translation trigger: when 15 chunks away from batch end
      if (
        !state.translating &&
        idx >= 0 &&
        state.nextBatchStart < state.chunks.length &&
        idx >= state.nextBatchStart - AHEAD
      ) {
        triggerNextBatch(state, shadow, status);
      }
    }
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
  return () => { cancelAnimationFrame(rafId); hideFloat(); };
}

function findActiveChunk(chunks: TranscriptChunk[], timeMs: number): number {
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (!c || c.offset == null) continue;
    if (c.offset > timeMs) break;
    const next = chunks[i + 1];
    const end = c.duration != null ? c.offset + c.duration : (next?.offset ?? Infinity);
    if (timeMs < end) return i;
  }
  return -1;
}

// ── Rolling translation ───────────────────────────────────────────────────────

async function triggerNextBatch(state: PanelState, shadow: ShadowRoot, status: HTMLElement) {
  if (state.translating || state.nextBatchStart >= state.chunks.length) return;
  state.translating = true;

  const start = state.nextBatchStart;
  const end   = Math.min(start + BATCH, state.chunks.length);
  state.nextBatchStart = end;   // advance before await to prevent double-trigger

  setStatus(status, `正在翻译第 ${start + 1}–${end} 条…`, 'loading');

  try {
    const lines = state.chunks.slice(start, end).map((c) => c.text);
    const result = await browser.runtime.sendMessage({
      type: 'translate-lines',
      lines,
    }) as { translations: string[] };

    result.translations.forEach((text, j) => {
      const i = start + j;
      state.translations.set(i, text);
      // Update panel DOM
      setTranslation(shadow, i, 'done', text);
    });

    const remaining = state.chunks.length - end;
    setStatus(
      status,
      remaining > 0
        ? `已翻译 ${end} / ${state.chunks.length} 条，播放中自动继续…`
        : `全部 ${state.chunks.length} 条翻译完成 ✓`,
      remaining > 0 ? 'loading' : 'success',
    );
  } catch (err) {
    state.nextBatchStart = start;   // reset on error to allow retry
    setStatus(status, err instanceof Error ? err.message : '翻译失败', 'error');
  } finally {
    state.translating = false;
  }
}

function setTranslation(shadow: ShadowRoot, index: number, cls: string, text: string) {
  const el = shadow.querySelector<HTMLElement>(`.line[data-index="${index}"] .translation`);
  if (el) { el.className = `translation ${cls}`; el.textContent = text; }
}

// ── Floating subtitle overlay ─────────────────────────────────────────────────

function getOrCreateFloat(): HTMLElement {
  let wrap = document.getElementById(FLOAT_ID);
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.id = FLOAT_ID;
    Object.assign(wrap.style, {
      position:   'fixed',
      bottom:     '72px',
      left:       '50%',
      transform:  'translateX(-50%)',
      maxWidth:   '920px',
      width:      '92%',
      textAlign:  'center',
      zIndex:     '2147483647',
      cursor:     'move',
      userSelect: 'none',
      fontFamily: 'Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    });
    wrap.innerHTML = `
      <div id="${FLOAT_ID}-inner" style="
        display:inline-block;
        background:rgba(0,0,0,0.85);
        backdrop-filter:blur(10px);
        -webkit-backdrop-filter:blur(10px);
        border-radius:14px;
        padding:12px 32px 16px;
        max-width:100%;
        box-shadow:0 6px 32px rgba(0,0,0,0.6);
      ">
        <p id="${FLOAT_ID}-orig"  style="margin:0;line-height:1.5"></p>
        <p id="${FLOAT_ID}-trans" style="margin:6px 0 0;font-weight:600;line-height:1.55;display:none"></p>
      </div>`;
    document.documentElement.appendChild(wrap);
    setupFloatDrag(wrap);
    applyFloatSettings(gSettings);
  }
  return wrap;
}

function showFloat(original: string, translation: string | null) {
  const wrap  = getOrCreateFloat();
  const orig  = document.getElementById(`${FLOAT_ID}-orig`);
  const trans = document.getElementById(`${FLOAT_ID}-trans`);
  wrap.style.display = 'block';
  if (orig)  orig.textContent  = original;
  if (trans) {
    trans.textContent  = translation ?? '';
    trans.style.display = translation ? 'block' : 'none';
  }
}

function hideFloat() {
  const wrap = document.getElementById(FLOAT_ID);
  if (wrap) wrap.style.display = 'none';
}

function applyFloatSettings(s: FloatSettings) {
  const inner = document.getElementById(`${FLOAT_ID}-inner`);
  const orig  = document.getElementById(`${FLOAT_ID}-orig`);
  const trans = document.getElementById(`${FLOAT_ID}-trans`);
  if (inner) inner.style.background = `rgba(0,0,0,${s.bgOpacity / 100})`;
  if (orig)  { orig.style.fontSize  = `${Math.round(s.fontSize * 0.8)}px`; orig.style.color  = s.origColor;  }
  if (trans) { trans.style.fontSize = `${s.fontSize}px`;                   trans.style.color = s.transColor; }
}

function setupFloatDrag(wrap: HTMLElement) {
  let dragging = false;
  let ox = 0, oy = 0;

  wrap.addEventListener('mousedown', (e) => {
    dragging = true;
    const r = wrap.getBoundingClientRect();
    ox = e.clientX - r.left;
    oy = e.clientY - r.top;
    // Switch from bottom-centered to explicit top/left
    wrap.style.bottom    = 'auto';
    wrap.style.left      = `${r.left}px`;
    wrap.style.top       = `${r.top}px`;
    wrap.style.transform = 'none';
    wrap.style.width     = `${r.width}px`;
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    wrap.style.left = `${e.clientX - ox}px`;
    wrap.style.top  = `${e.clientY - oy}px`;
  });

  document.addEventListener('mouseup', () => { dragging = false; });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function extractChunks(result: TranscriptResponse): TranscriptChunk[] {
  if (Array.isArray(result.content)) return result.content.filter((c) => c.text?.trim());
  if (typeof result.content === 'string') {
    return result.content.split(/\n+/).map((t) => t.trim()).filter(Boolean).map((text) => ({ text }));
  }
  return [];
}

function renderChunks(target: HTMLElement, chunks: TranscriptChunk[]) {
  target.innerHTML = chunks
    .map((chunk, i) => {
      const offset = chunk.offset;
      const ts = offset != null ? formatTime(offset) : '';
      const tsHtml = ts
        ? `<span class="ts" data-offset="${offset}" title="跳转到 ${ts}">${ts}</span>`
        : '';
      return (
        `<div class="line" data-index="${i}">` +
        `<div class="line-head">${tsHtml}<p class="original">${escapeHtml(chunk.text)}</p></div>` +
        `<p class="translation pending"></p>` +
        `</div>`
      );
    })
    .join('');
}

function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

function pad(n: number) { return String(n).padStart(2, '0'); }

function getVideoUrl() {
  return location.pathname === '/watch' && new URLSearchParams(location.search).has('v')
    ? location.href : null;
}

function setStatus(el: HTMLElement, text: string, type: string) {
  el.textContent  = text;
  el.dataset.type = type;
}

function escapeHtml(v: string) {
  return v.replace(/[&<>"']/g, (c) => (
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' } as Record<string, string>)[c] ?? c
  ));
}

// ── Markup ────────────────────────────────────────────────────────────────────

const markup = `
<div class="wrapper">
  <div class="panel-header">
    <span class="eyebrow">SUPADATA · DEEPSEEK</span>
    <div class="header-actions">
      <button class="settings-btn" title="悬浮字幕设置">⚙</button>
      <button class="translate-btn-main" disabled>翻译</button>
      <button class="refresh" title="重新获取字幕">↺</button>
      <span class="chevron">▲</span>
    </div>
  </div>
  <div class="panel-body">
    <div class="settings-panel" hidden>
      <div class="setting-row">
        <span class="setting-label">字体大小</span>
        <input type="range" class="s-size" min="14" max="42" value="24">
        <span class="s-size-val setting-val">24px</span>
      </div>
      <div class="setting-row">
        <span class="setting-label">原文颜色</span>
        <input type="color" class="s-orig-color" value="#999999">
        <span class="setting-val"></span>
      </div>
      <div class="setting-row">
        <span class="setting-label">译文颜色</span>
        <input type="color" class="s-trans-color" value="#ffffff">
        <span class="setting-val"></span>
      </div>
      <div class="setting-row">
        <span class="setting-label">背景透明度</span>
        <input type="range" class="s-opacity" min="10" max="100" value="85">
        <span class="s-opacity-val setting-val">85%</span>
      </div>
    </div>
    <div class="status" data-type="idle">正在自动加载字幕…</div>
    <div class="meta"></div>
    <section class="content"><div class="empty">正在加载…</div></section>
    <div class="footer">Supadata · DeepSeek · 可在扩展弹窗中设置 API Key</div>
  </div>
</div>`;

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = `<style>
  :host{all:initial;display:block;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin-bottom:12px}
  *{box-sizing:border-box}

  .wrapper{background:#000;border:1px solid #1c1c1c;border-radius:12px;overflow:hidden}

  /* Header */
  .panel-header{display:flex;align-items:center;justify-content:space-between;padding:11px 14px;
    cursor:pointer;user-select:none;background:#0a0a0a;border-bottom:1px solid #1a1a1a;transition:background .15s}
  .panel-header:hover{background:#111}
  .eyebrow{font-size:9px;letter-spacing:1.8px;color:#22d3ee;font-weight:800}
  .header-actions{display:flex;align-items:center;gap:7px;flex-shrink:0}
  .chevron{color:#444;font-size:11px}

  /* Header buttons */
  .settings-btn,.translate-btn-main,.refresh{
    background:transparent;border:1px solid #222;color:#666;border-radius:6px;
    font-size:12px;font-family:inherit;height:26px;padding:0 9px;
    cursor:pointer;transition:color .15s,border-color .15s,background .15s;white-space:nowrap}
  .settings-btn:hover,.refresh:hover{color:#22d3ee;border-color:#22d3ee55}
  .settings-btn.active{color:#22d3ee;border-color:#22d3ee55;background:#001a1f}
  .translate-btn-main{color:#22d3ee;border-color:#22d3ee55;font-weight:700}
  .translate-btn-main:hover:not(:disabled){background:#001a1f;border-color:#22d3ee}
  .translate-btn-main:disabled{opacity:.35;cursor:default}
  .refresh{font-size:15px;padding:0 7px}
  @keyframes spin{to{transform:rotate(360deg)}}
  .refresh.spinning{animation:spin .8s linear infinite;color:#f59e0b;border-color:#f59e0b44}

  /* Settings panel */
  .settings-panel{padding:12px 16px;border-bottom:1px solid #111;background:#060606;display:block}
  .settings-panel[hidden]{display:none}
  .setting-row{display:flex;align-items:center;gap:10px;padding:5px 0}
  .setting-label{font-size:11px;color:#555;width:70px;flex-shrink:0}
  .setting-val{font-size:11px;color:#444;min-width:36px;text-align:right;flex-shrink:0}
  input[type=range]{flex:1;accent-color:#22d3ee;cursor:pointer}
  input[type=color]{width:32px;height:24px;border:1px solid #222;border-radius:4px;cursor:pointer;
    padding:2px;background:transparent}

  /* Body */
  .panel-body{display:flex;flex-direction:column}
  .panel-body.collapsed{display:none}

  /* Status / meta */
  .status{padding:8px 15px 0;color:#555;font-size:12px;min-height:26px}
  .status[data-type=loading]{color:#f59e0b}
  .status[data-type=success]{color:#22d3ee}
  .status[data-type=error]{color:#f87171}
  .meta{padding:3px 15px 7px;color:#333;font-size:10px;letter-spacing:.5px}

  /* Scrollable content */
  .content{overflow-y:auto;max-height:62vh;padding:0 0 8px;
    scrollbar-width:thin;scrollbar-color:#1e1e1e transparent}

  /* Subtitle lines */
  .line{padding:11px 14px;border-bottom:1px solid #0f0f0f;transition:background .12s}
  .line:last-child{border-bottom:none}
  .line:hover{background:#050505}
  .line.active{background:#001a1f;border-left:2px solid #22d3ee}

  .line-head{display:flex;align-items:flex-start;gap:8px;margin-bottom:5px}

  /* Timestamp badge */
  .ts{flex-shrink:0;font-size:11px;font-weight:700;color:#22d3ee;font-variant-numeric:tabular-nums;
      letter-spacing:.5px;background:#001822;padding:2px 7px;border-radius:5px;cursor:pointer;
      transition:background .15s,color .15s;margin-top:2px}
  .ts:hover,.line.active .ts{background:#022e38;color:#67e8f9}

  .original{margin:0;color:#999;font-size:14px;line-height:1.6;flex:1}
  .line.active .original{color:#d4d4d4}

  /* Translation in panel */
  .translation{margin:0;font-size:15px;font-weight:500;line-height:1.65}
  .translation.pending{display:none}
  .translation.loading{display:block;color:#2a2a2a;font-style:italic;animation:pulse 1.2s ease-in-out infinite}
  .translation.done{display:block;color:#e5e5e5}
  .translation.error{display:block;color:#f87171;font-size:12px}
  @keyframes pulse{0%,100%{opacity:.3}50%{opacity:.9}}

  .empty{padding:28px 16px;text-align:center;color:#333;font-size:13px}
  .footer{border-top:1px solid #0f0f0f;color:#2a2a2a;font-size:10px;padding:8px 15px}
</style>`;
