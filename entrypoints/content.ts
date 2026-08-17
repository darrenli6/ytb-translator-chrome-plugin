const PANEL_ID       = 'supadata-transcript-panel-host';
const FLOAT_ID       = 'supadata-float-sub';
const NOTEBOOK_ID    = 'supadata-notebook';
const NOTEBOOK_BTN_ID = 'supadata-notebook-btn';
const TITLE_LOGO_ID   = 'supadata-title-logo';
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
  timeOffset: number;  // ms, -5000~+5000, default 0
}

const DEFAULT_SETTINGS: FloatSettings = {
  fontSize: 24,
  origColor: '#999999',
  transColor: '#ffffff',
  bgOpacity: 85,
  timeOffset: 0,
};

// Module-level settings, loaded from storage on init
let gSettings: FloatSettings = { ...DEFAULT_SETTINGS };

// Currently playing subtitle (updated by showFloat, read by notebook sync)
let gCurrentSubtitle: { text: string; translation: string | null; time: string } | null = null;

// Debounce timer for notebook autosave
let gNotebookSaveTimer = 0;

// Current video ID (null when not on a watch page)
let gCurrentVideoId: string | null = null;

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
    createNotebookBtn();   // created once, persists across navigation
    // Hide button initially when not on a watch page
    if (location.pathname !== '/watch') {
      const btn = document.getElementById(NOTEBOOK_BTN_ID);
      if (btn) btn.style.display = 'none';
    }
    watchNavigation();
  },
});

// ── Navigation watcher ────────────────────────────────────────────────────────

function watchNavigation() {
  let lastUrl = '';
  setInterval(() => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;

    // Persist current notebook before leaving
    const oldVideoId = gCurrentVideoId;
    if (oldVideoId) {
      const area = document.getElementById(`${NOTEBOOK_ID}-area`) as HTMLTextAreaElement | null;
      if (area) browser.storage.local.set({ [`nb_${oldVideoId}`]: area.value });
    }

    gCurrentSubtitle = null;
    gCurrentVideoId  = null;
    document.getElementById(PANEL_ID)?.remove();
    document.getElementById(FLOAT_ID)?.remove();
    document.getElementById(TITLE_LOGO_ID)?.remove();

    const nbBtn = document.getElementById(NOTEBOOK_BTN_ID);
    const nb    = document.getElementById(NOTEBOOK_ID);

    if (location.pathname === '/watch') {
      gCurrentVideoId = new URLSearchParams(location.search).get('v');
      if (nbBtn) nbBtn.style.display = 'flex';

      // Reset notebook area for the new video
      const area       = document.getElementById(`${NOTEBOOK_ID}-area`) as HTMLTextAreaElement | null;
      const framesArea = document.getElementById(`${NOTEBOOK_ID}-frames`) as HTMLElement | null;
      if (area) area.value = '';
      if (framesArea) { framesArea.innerHTML = ''; framesArea.style.display = 'none'; }
      if (gCurrentVideoId) {
        const key  = `nb_${gCurrentVideoId}`;
        const fkey = `nb_${gCurrentVideoId}_frames`;
        browser.storage.local.get([key, fkey]).then((stored) => {
          const savedText   = stored[key] as string | undefined;
          const savedFrames = stored[fkey] as string[] | undefined;
          const a = document.getElementById(`${NOTEBOOK_ID}-area`) as HTMLTextAreaElement | null;
          if (a && savedText) a.value = savedText;
          if (savedFrames?.length) savedFrames.forEach(addFrameToNotebook);
        });
      }

      let tries = 0;
      const poll = setInterval(() => {
        tries++;
        tryMount();
        injectTitleLogo();
        if (tries > 40) clearInterval(poll);
        else if (document.getElementById(PANEL_ID) && document.getElementById(TITLE_LOGO_ID)) clearInterval(poll);
      }, 250);
    } else {
      // Not a watch page — hide notebook controls
      if (nbBtn) nbBtn.style.display = 'none';
      if (nb)    nb.style.display    = 'none';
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
  const sOffset     = shadow.querySelector<HTMLInputElement>('.s-offset')!;
  const sOffsetVal  = shadow.querySelector<HTMLElement>('.s-offset-val')!;

  const state: PanelState = {
    chunks: [],
    translations: new Map(),
    translating: false,
    nextBatchStart: Infinity,
    stopSync: null,
  };

  // Sync inputs to current settings
  sSize.value          = String(gSettings.fontSize);
  sSizeVal.textContent = `${gSettings.fontSize}px`;
  sOrigColor.value     = gSettings.origColor;
  sTransColor.value    = gSettings.transColor;
  sOpacity.value       = String(gSettings.bgOpacity);
  sOpacityVal.textContent = `${gSettings.bgOpacity}%`;
  sOffset.value        = String(gSettings.timeOffset / 1000);
  sOffsetVal.textContent = formatOffset(gSettings.timeOffset);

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
      fontSize:   Number(sSize.value),
      origColor:  sOrigColor.value,
      transColor: sTransColor.value,
      bgOpacity:  Number(sOpacity.value),
      timeOffset: Math.round(Number(sOffset.value) * 1000),
    };
    sSizeVal.textContent    = `${gSettings.fontSize}px`;
    sOpacityVal.textContent = `${gSettings.bgOpacity}%`;
    sOffsetVal.textContent  = formatOffset(gSettings.timeOffset);
    applyFloatSettings(gSettings);
    browser.storage.local.set({ floatSettings: gSettings });
  }
  sSize.addEventListener('input', onSettingChange);
  sOrigColor.addEventListener('input', onSettingChange);
  sTransColor.addEventListener('input', onSettingChange);
  sOffset.addEventListener('input', onSettingChange);
  sOpacity.addEventListener('input', onSettingChange);

  // ── Load transcript ──
  async function doLoad(force = false) {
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
    setStatus(status, force ? '正在重新获取字幕…' : '正在获取字幕…', 'loading');

    try {
      const result = await browser.runtime.sendMessage({
        type: 'supadata-transcript',
        url,
        force,
      }) as TranscriptResponse & { fromCache?: boolean };

      const chunks = extractChunks(result);
      if (!chunks.length) {
        content.innerHTML = '<div class="empty">这个视频没有可用字幕。</div>';
        setStatus(status, '没有找到字幕', 'error');
        return;
      }

      state.chunks = chunks;
      const langLabel = result.lang ? result.lang.toUpperCase() : 'AUTO';
      const cacheTag = result.fromCache ? ' · 已缓存' : '';
      meta.textContent = `${langLabel} · ${chunks.length} 条字幕${cacheTag}`;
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

  refresh.addEventListener('click', (e) => { e.stopPropagation(); doLoad(true); });

  // ── Translate button: start from current video position ──
  translateBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.chunks.length) return;
    const timeMs = Math.max(0, getVideoTimeMs());
    const idx = findActiveChunk(state.chunks, timeMs);
    state.nextBatchStart = idx >= 0 ? idx : 0;
    triggerNextBatch(state, shadow, status);
  });

  // ── Timestamp click → seek ──
  content.addEventListener('click', (e) => {
    const ts = (e.target as HTMLElement).closest<HTMLElement>('.ts');
    if (ts?.dataset.offset !== undefined) {
      seekVideo(Number(ts.dataset.offset));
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
    const rawMs = getVideoTimeMs();
    if (rawMs < 0 || rawMs === prevTime) { rafId = requestAnimationFrame(tick); return; }
    prevTime = rawMs;
    {
      const timeMs = rawMs + gSettings.timeOffset;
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
          if (chunk) showFloat(chunk.text, state.translations.get(idx) ?? null, chunk.offset);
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
    } // end block
    rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
  return () => { cancelAnimationFrame(rafId); hideFloat(); };
}

// ── Video time helpers ────────────────────────────────────────────────────────

/**
 * Returns current playback position in milliseconds.
 *
 * NOTE: #movie_player.getCurrentTime() is added by YouTube's JS and lives
 * in the PAGE execution context — content scripts run in an ISOLATED world
 * and cannot access it. We instead grab the <video> element that sits
 * *inside* #movie_player (the main player container), which avoids picking
 * up ad or secondary video elements whose currentTime differs.
 */
function getVideoTimeMs(): number {
  // Primary: <video> inside YouTube's main player container
  const playerEl = document.querySelector('#movie_player .html5-main-video') as HTMLVideoElement | null;
  if (playerEl) return playerEl.currentTime * 1000;

  // Secondary: any <video> inside #movie_player
  const playerContainer = document.querySelector('#movie_player');
  if (playerContainer) {
    const v = playerContainer.querySelector<HTMLVideoElement>('video');
    if (v) return v.currentTime * 1000;
  }

  // Last resort: pick the longest-duration video on the page (main > ad)
  let best: HTMLVideoElement | null = null;
  for (const v of document.querySelectorAll<HTMLVideoElement>('video')) {
    if (!best || v.duration > best.duration) best = v;
  }
  return best ? best.currentTime * 1000 : -1;
}

function seekVideo(ms: number) {
  const playerEl = document.querySelector('#movie_player .html5-main-video') as HTMLVideoElement | null;
  if (playerEl) { playerEl.currentTime = ms / 1000; return; }

  const playerContainer = document.querySelector('#movie_player');
  if (playerContainer) {
    const v = playerContainer.querySelector<HTMLVideoElement>('video');
    if (v) { v.currentTime = ms / 1000; return; }
  }

  let best: HTMLVideoElement | null = null;
  for (const v of document.querySelectorAll<HTMLVideoElement>('video')) {
    if (!best || v.duration > best.duration) best = v;
  }
  if (best) best.currentTime = ms / 1000;
}

function formatOffset(ms: number): string {
  const s = ms / 1000;
  return s === 0 ? '0s' : (s > 0 ? `+${s}s` : `${s}s`);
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

function showFloat(original: string, translation: string | null, timeMs?: number) {
  gCurrentSubtitle = {
    text: original,
    translation,
    time: timeMs != null ? formatTime(timeMs) : '',
  };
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
  gCurrentSubtitle = null;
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
      <div class="setting-row">
        <span class="setting-label">时间偏移</span>
        <input type="range" class="s-offset" min="-5" max="5" step="0.5" value="0">
        <span class="s-offset-val setting-val">0s</span>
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

// ── Notebook ──────────────────────────────────────────────────────────────────

function createNotebookBtn() {
  if (document.getElementById(NOTEBOOK_BTN_ID)) return;

  const btn = document.createElement('button');
  btn.id = NOTEBOOK_BTN_ID;
  btn.title = '打开笔记本';
  btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" width="20" height="20">
    <rect x="4" y="2" width="14" height="20" rx="2" stroke="#78716c" stroke-width="1.8"/>
    <line x1="4" y1="6" x2="18" y2="6" stroke="#78716c" stroke-width="1.4"/>
    <line x1="8" y1="2" x2="8" y2="6" stroke="#a8a29e" stroke-width="1.4"/>
    <line x1="12" y1="2" x2="12" y2="6" stroke="#a8a29e" stroke-width="1.4"/>
    <line x1="7" y1="11" x2="15" y2="11" stroke="#d4b896" stroke-width="1.3" stroke-linecap="round"/>
    <line x1="7" y1="14.5" x2="15" y2="14.5" stroke="#d4b896" stroke-width="1.3" stroke-linecap="round"/>
    <line x1="7" y1="18" x2="12" y2="18" stroke="#d4b896" stroke-width="1.3" stroke-linecap="round"/>
  </svg>`;

  Object.assign(btn.style, {
    position:      'fixed',
    right:         '22px',
    bottom:        '172px',
    width:         '44px',
    height:        '44px',
    borderRadius:  '50%',
    background:    '#fefce8',
    border:        '1.5px solid #d6c9a0',
    boxShadow:     '0 3px 14px rgba(0,0,0,0.22)',
    cursor:        'pointer',
    display:       'flex',
    alignItems:    'center',
    justifyContent:'center',
    zIndex:        '2147483646',
    transition:    'transform .15s, box-shadow .15s',
    padding:       '0',
  });

  btn.addEventListener('mouseenter', () => {
    btn.style.transform = 'scale(1.1)';
    btn.style.boxShadow = '0 5px 20px rgba(0,0,0,0.28)';
  });
  btn.addEventListener('mouseleave', () => {
    btn.style.transform = 'scale(1)';
    btn.style.boxShadow = '0 3px 14px rgba(0,0,0,0.22)';
  });
  btn.addEventListener('click', toggleNotebook);

  document.documentElement.appendChild(btn);
}

function toggleNotebook() {
  let nb = document.getElementById(NOTEBOOK_ID);
  if (!nb) {
    nb = buildNotebook();
    document.documentElement.appendChild(nb);
    // Load per-video saved content + frames
    if (gCurrentVideoId) {
      const key  = `nb_${gCurrentVideoId}`;
      const fkey = `nb_${gCurrentVideoId}_frames`;
      browser.storage.local.get([key, fkey]).then((stored) => {
        const area = document.getElementById(`${NOTEBOOK_ID}-area`) as HTMLTextAreaElement | null;
        if (area && stored[key]) area.value = stored[key] as string;
        const frames = stored[fkey] as string[] | undefined;
        if (frames?.length) frames.forEach(addFrameToNotebook);
      });
    }
    nb.style.display = 'flex';
  } else {
    nb.style.display = nb.style.display === 'none' ? 'flex' : 'none';
  }

  const btn     = document.getElementById(NOTEBOOK_BTN_ID);
  const visible = document.getElementById(NOTEBOOK_ID)?.style.display !== 'none';
  if (btn) btn.style.background = visible ? '#fef08a' : '#fefce8';
}

function buildNotebook(): HTMLElement {
  const nb = document.createElement('div');
  nb.id = NOTEBOOK_ID;

  Object.assign(nb.style, {
    position:      'fixed',
    right:         '74px',
    bottom:        '148px',
    width:         '380px',
    height:        '340px',
    minWidth:      '280px',
    minHeight:     '200px',
    zIndex:        '2147483646',
    display:       'flex',
    flexDirection: 'column',
    borderRadius:  '10px',
    overflow:      'hidden',
    boxShadow:     '0 12px 40px rgba(0,0,0,0.28), 0 2px 8px rgba(0,0,0,0.15)',
    fontFamily:    'Georgia,"Times New Roman",serif',
  });

  // ── Header (drag handle) ──
  const header = document.createElement('div');
  header.id = `${NOTEBOOK_ID}-header`;
  Object.assign(header.style, {
    display:        'flex',
    alignItems:     'center',
    gap:            '8px',
    padding:        '9px 12px',
    background:     '#f0e6c0',
    borderBottom:   '1px solid #d6c9a0',
    cursor:         'move',
    userSelect:     'none',
    flexShrink:     '0',
  });

  const title = document.createElement('span');
  title.textContent = '📓 笔记';
  Object.assign(title.style, { flex: '1', fontSize: '13px', fontWeight: '700', color: '#5c4a1e' });

  // Screenshot button
  const shotBtn = document.createElement('button');
  shotBtn.id    = `${NOTEBOOK_ID}-shot`;
  shotBtn.innerHTML = `<svg viewBox="0 0 20 20" fill="none" width="13" height="13" style="margin-right:4px;vertical-align:-2px">
    <rect x="2" y="5" width="16" height="12" rx="2" stroke="currentColor" stroke-width="1.7"/>
    <circle cx="10" cy="11" r="3" stroke="currentColor" stroke-width="1.5"/>
    <path d="M7 5l1.5-2h3L13 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>截图`;
  shotBtn.title = '截取当前视频画面';
  Object.assign(shotBtn.style, {
    display:      'flex',
    alignItems:   'center',
    background:   '#e0f2fe',
    border:       '1px solid #7ec8e3',
    borderRadius: '6px',
    padding:      '3px 9px',
    fontSize:     '12px',
    fontWeight:   '600',
    color:        '#0369a1',
    cursor:       'pointer',
    fontFamily:   'Inter,sans-serif',
    transition:   'background .15s',
    flexShrink:   '0',
  });
  shotBtn.addEventListener('mouseenter', () => { shotBtn.style.background = '#bae6fd'; });
  shotBtn.addEventListener('mouseleave', () => { shotBtn.style.background = '#e0f2fe'; });
  shotBtn.addEventListener('click', (e) => { e.stopPropagation(); captureVideoFrame(); });

  // Sync button
  const syncBtn = document.createElement('button');
  syncBtn.id = `${NOTEBOOK_ID}-sync`;
  syncBtn.innerHTML = `<svg viewBox="0 0 20 20" fill="none" width="13" height="13" style="margin-right:4px;vertical-align:-2px">
    <path d="M3 10a7 7 0 0 1 11.9-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <path d="M17 10a7 7 0 0 1-11.9 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <polyline points="14.5,5 14.9,2.5 17.4,3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <polyline points="5.5,15 5.1,17.5 2.6,17" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>同步字幕`;
  syncBtn.title = '将当前播放字幕插入笔记';
  Object.assign(syncBtn.style, {
    display:      'flex',
    alignItems:   'center',
    background:   '#fef9c3',
    border:       '1px solid #d4b483',
    borderRadius: '6px',
    padding:      '3px 9px',
    fontSize:     '12px',
    fontWeight:   '600',
    color:        '#78450a',
    cursor:       'pointer',
    fontFamily:   'Inter,sans-serif',
    transition:   'background .15s',
    flexShrink:   '0',
  });
  syncBtn.addEventListener('mouseenter', () => { syncBtn.style.background = '#fde68a'; });
  syncBtn.addEventListener('mouseleave', () => { syncBtn.style.background = '#fef9c3'; });
  syncBtn.addEventListener('click', (e) => { e.stopPropagation(); syncToNotebook(); });

  // Close button
  const closeBtn = document.createElement('button');
  closeBtn.textContent = '×';
  Object.assign(closeBtn.style, {
    background:   'transparent',
    border:       'none',
    fontSize:     '18px',
    color:        '#a0845c',
    cursor:       'pointer',
    lineHeight:   '1',
    padding:      '0 2px',
    flexShrink:   '0',
  });
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleNotebook(); });

  header.append(title, shotBtn, syncBtn, closeBtn);

  // ── Textarea (lined paper) ──
  const area = document.createElement('textarea');
  area.id = `${NOTEBOOK_ID}-area`;
  area.placeholder = '在此记录笔记…\n点击「同步字幕」可插入当前播放字幕。';
  Object.assign(area.style, {
    flex:            '1',
    border:          'none',
    outline:         'none',
    resize:          'none',
    background:      '#fefce8',
    backgroundImage: 'repeating-linear-gradient(transparent 0px,transparent 27px,rgba(180,155,100,0.3) 27px,rgba(180,155,100,0.3) 28px)',
    lineHeight:      '28px',
    padding:         '6px 16px 8px 46px',
    fontSize:        '14px',
    color:           '#3d2b00',
    fontFamily:      'Georgia,"Times New Roman",serif',
    borderLeft:      '2.5px solid rgba(230,100,100,0.35)',
    marginLeft:      '34px',
    boxSizing:       'border-box',
    width:           'calc(100% - 34px)',
    overflowY:       'auto',
  });

  // Red margin strip (left of the blue line)
  const margin = document.createElement('div');
  Object.assign(margin.style, {
    position:   'absolute',
    left:       '0',
    top:        '0',
    width:      '34px',
    height:     '100%',
    background: '#fef3d0',
    backgroundImage: 'repeating-linear-gradient(transparent 0px,transparent 27px,rgba(180,155,100,0.3) 27px,rgba(180,155,100,0.3) 28px)',
    flexShrink: '0',
  });

  // Autosave on input (per-video key)
  area.addEventListener('input', () => {
    clearTimeout(gNotebookSaveTimer);
    gNotebookSaveTimer = window.setTimeout(() => {
      if (gCurrentVideoId) {
        browser.storage.local.set({ [`nb_${gCurrentVideoId}`]: area.value });
      }
    }, 800);
  });

  // Paper wrapper (relative for margin strip)
  const paper = document.createElement('div');
  Object.assign(paper.style, {
    position:  'relative',
    display:   'flex',
    flex:      '1',
    overflow:  'hidden',
    background:'#fefce8',
  });
  paper.append(margin, area);

  // ── Frames strip (screenshots) ──
  const framesArea = document.createElement('div');
  framesArea.id = `${NOTEBOOK_ID}-frames`;
  Object.assign(framesArea.style, {
    display:        'none',   // shown only when frames exist
    flexDirection:  'row',
    alignItems:     'center',
    gap:            '6px',
    padding:        '6px 10px',
    background:     '#f5f0e0',
    borderTop:      '1px solid #d6c9a0',
    overflowX:      'auto',
    overflowY:      'hidden',
    flexShrink:     '0',
    minHeight:      '72px',
    maxHeight:      '80px',
    scrollbarWidth: 'thin',
  });

  // ── Resize handle (bottom-right corner) ──
  const resizeGrip = document.createElement('div');
  resizeGrip.title = '拖动调整大小';
  Object.assign(resizeGrip.style, {
    position:   'absolute',
    bottom:     '0',
    right:      '0',
    width:      '18px',
    height:     '18px',
    cursor:     'nwse-resize',
    zIndex:     '20',
    display:    'flex',
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    padding:    '3px',
  });
  resizeGrip.innerHTML = `<svg viewBox="0 0 10 10" width="10" height="10">
    <path d="M2 9L9 2M5 9L9 5M8.5 9L9 8.5" stroke="#c4a97a" stroke-width="1.4" stroke-linecap="round"/>
  </svg>`;

  let resizing = false, rsx = 0, rsy = 0, rsw = 0, rsh = 0;
  resizeGrip.addEventListener('mousedown', (e) => {
    resizing = true;
    rsx = e.clientX; rsy = e.clientY;
    const r = nb.getBoundingClientRect();
    rsw = r.width; rsh = r.height;
    // Convert to top/left positioning so resizing works from any drag position
    nb.style.right  = 'auto';
    nb.style.bottom = 'auto';
    nb.style.left   = `${r.left}px`;
    nb.style.top    = `${r.top}px`;
    e.preventDefault();
    e.stopPropagation();
  });
  document.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    nb.style.width  = `${Math.max(280, rsw + e.clientX - rsx)}px`;
    nb.style.height = `${Math.max(200, rsh + e.clientY - rsy)}px`;
  });
  document.addEventListener('mouseup', () => { resizing = false; });

  nb.append(header, paper, framesArea, resizeGrip);
  setupDrag(nb, header);
  return nb;
}

function syncToNotebook() {
  if (!gCurrentSubtitle) {
    flashSyncBtn('⚠ 无字幕');
    return;
  }
  const area = document.getElementById(`${NOTEBOOK_ID}-area`) as HTMLTextAreaElement | null;
  if (!area) return;

  const { text, translation } = gCurrentSubtitle;
  const entry = translation
    ? `${text}\n→ ${translation}\n\n`
    : `${text}\n\n`;

  const pos = area.selectionStart ?? area.value.length;
  area.value = area.value.slice(0, pos) + entry + area.value.slice(pos);
  area.selectionStart = area.selectionEnd = pos + entry.length;
  area.scrollTop = area.scrollHeight;

  clearTimeout(gNotebookSaveTimer);
  if (gCurrentVideoId) {
    browser.storage.local.set({ [`nb_${gCurrentVideoId}`]: area.value });
  }
  flashSyncBtn('✓ 已同步');
}

// ── Screenshot helpers ────────────────────────────────────────────────────────

function captureVideoFrame() {
  const video =
    document.querySelector<HTMLVideoElement>('#movie_player .html5-main-video') ??
    document.querySelector<HTMLVideoElement>('#movie_player video');
  if (!video || video.readyState < 2) {
    flashShotBtn('⚠ 无画面');
    return;
  }

  const MAX_W = 320;
  const scale = Math.min(1, MAX_W / (video.videoWidth || MAX_W));
  const W = Math.round((video.videoWidth || MAX_W) * scale);
  const H = Math.round((video.videoHeight || 180) * scale);

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(video, 0, 0, W, H);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
  addFrameToNotebook(dataUrl);
  saveFrames();
  flashShotBtn('✓ 已截图');
}

function addFrameToNotebook(dataUrl: string) {
  const framesArea = document.getElementById(`${NOTEBOOK_ID}-frames`) as HTMLElement | null;
  if (!framesArea) return;

  const wrap = document.createElement('div');
  Object.assign(wrap.style, { position: 'relative', flexShrink: '0' });

  const img = document.createElement('img');
  img.src           = dataUrl;
  img.title         = '点击查看原图';
  img.style.height  = '60px';
  img.style.borderRadius = '5px';
  img.style.border  = '1.5px solid #c8b99a';
  img.style.cursor  = 'pointer';
  img.style.display = 'block';
  img.addEventListener('click', () => { window.open(dataUrl, '_blank'); });

  const del = document.createElement('button');
  del.textContent = '×';
  Object.assign(del.style, {
    position:     'absolute',
    top:          '-5px',
    right:        '-5px',
    width:        '16px',
    height:       '16px',
    borderRadius: '50%',
    background:   '#ef4444',
    border:       'none',
    color:        '#fff',
    fontSize:     '11px',
    lineHeight:   '1',
    cursor:       'pointer',
    padding:      '0',
    display:      'flex',
    alignItems:   'center',
    justifyContent: 'center',
  });
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    wrap.remove();
    if (!framesArea.children.length) framesArea.style.display = 'none';
    saveFrames();
  });

  wrap.append(img, del);
  framesArea.appendChild(wrap);
  framesArea.style.display = 'flex';
}

function saveFrames() {
  if (!gCurrentVideoId) return;
  const framesArea = document.getElementById(`${NOTEBOOK_ID}-frames`);
  if (!framesArea) return;
  const frames: string[] = [];
  framesArea.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    if (img.src.startsWith('data:')) frames.push(img.src);
  });
  browser.storage.local.set({ [`nb_${gCurrentVideoId}_frames`]: frames });
}

function flashShotBtn(msg: string) {
  const btn = document.getElementById(`${NOTEBOOK_ID}-shot`);
  if (!btn) return;
  const orig = btn.innerHTML;
  btn.textContent = msg;
  btn.style.background = msg.startsWith('✓') ? '#bbf7d0' : '#fecaca';
  setTimeout(() => { btn.innerHTML = orig; btn.style.background = '#e0f2fe'; }, 1200);
}

function flashSyncBtn(msg: string) {
  const btn = document.getElementById(`${NOTEBOOK_ID}-sync`);
  if (!btn) return;
  const orig = btn.innerHTML;
  btn.textContent = msg;
  btn.style.background = msg.startsWith('✓') ? '#bbf7d0' : '#fecaca';
  setTimeout(() => { btn.innerHTML = orig; btn.style.background = '#fef9c3'; }, 1200);
}

// ── Title logo ────────────────────────────────────────────────────────────────

function injectTitleLogo() {
  if (document.getElementById(TITLE_LOGO_ID)) return;

  // Anchor to the player's bounding rect
  const player = document.querySelector<HTMLElement>('#movie_player');
  if (!player) return;

  const badge = document.createElement('button');
  badge.id          = TITLE_LOGO_ID;
  badge.textContent = 'ytb-translator-note';
  badge.title       = '显示/隐藏字幕翻译面板';

  Object.assign(badge.style, {
    position:       'fixed',
    zIndex:         '2147483640',
    background:     'linear-gradient(135deg,#061420 0%,#0a2235 100%)',
    border:         '1.5px solid rgba(34,211,238,0.4)',
    borderRadius:   '8px',
    color:          '#22d3ee',
    cursor:         'pointer',
    fontSize:       '11px',
    fontWeight:     '800',
    fontFamily:     'Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
    letterSpacing:  '0.7px',
    textTransform:  'uppercase',
    padding:        '5px 11px',
    boxShadow:      '0 0 12px rgba(34,211,238,0.22), inset 0 1px 0 rgba(255,255,255,0.06)',
    whiteSpace:     'nowrap',
    transition:     'box-shadow .2s, border-color .2s, transform .15s',
    userSelect:     'none',
  });

  const reposition = () => {
    const r = player.getBoundingClientRect();
    badge.style.top   = `${r.top + 12}px`;
    badge.style.right = `${window.innerWidth - r.right + 12}px`;
  };
  reposition();
  window.addEventListener('resize', reposition);

  badge.addEventListener('mouseenter', () => {
    badge.style.boxShadow   = '0 0 22px rgba(34,211,238,0.45), inset 0 1px 0 rgba(255,255,255,0.1)';
    badge.style.borderColor = 'rgba(34,211,238,0.8)';
    badge.style.transform   = 'scale(1.05)';
  });
  badge.addEventListener('mouseleave', () => {
    badge.style.boxShadow   = '0 0 12px rgba(34,211,238,0.22), inset 0 1px 0 rgba(255,255,255,0.06)';
    badge.style.borderColor = 'rgba(34,211,238,0.4)';
    badge.style.transform   = 'scale(1)';
  });
  badge.addEventListener('click', (e) => { e.stopPropagation(); togglePanel(); });

  document.documentElement.appendChild(badge);
}

function togglePanel() {
  const host = document.getElementById(PANEL_ID);
  if (!host?.shadowRoot) return;
  const body    = host.shadowRoot.querySelector<HTMLElement>('.panel-body');
  const chevron = host.shadowRoot.querySelector<HTMLElement>('.chevron');
  if (!body) return;
  const collapsed = body.classList.toggle('collapsed');
  if (chevron) chevron.textContent = collapsed ? '▼' : '▲';
}

function setupDrag(el: HTMLElement, handle: HTMLElement) {
  let dragging = false;
  let ox = 0, oy = 0;

  handle.addEventListener('mousedown', (e) => {
    dragging = true;
    const r = el.getBoundingClientRect();
    ox = e.clientX - r.left;
    oy = e.clientY - r.top;
    el.style.right     = 'auto';
    el.style.bottom    = 'auto';
    el.style.left      = `${r.left}px`;
    el.style.top       = `${r.top}px`;
    el.style.transform = 'none';
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    el.style.left = `${e.clientX - ox}px`;
    el.style.top  = `${e.clientY - oy}px`;
  });

  document.addEventListener('mouseup', () => { dragging = false; });
}
