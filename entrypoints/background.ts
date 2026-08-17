// Subtitle cache TTL: 7 days
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface TranscriptCache {
  data: Record<string, unknown>;
  cachedAt: number;
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === 'supadata-transcript') {
      return fetchTranscript(message.url, message.force === true);
    }
    if (message?.type === 'translate-lines') {
      return translateLines(message.lines as string[]);
    }
  });
});

// ── Cache helpers ─────────────────────────────────────────────────────────────

function videoIdFromUrl(url: string): string | null {
  try {
    return new URL(url).searchParams.get('v');
  } catch {
    return null;
  }
}

function cacheKey(videoId: string): string {
  return `tc_${videoId}`;
}

async function readCache(videoId: string): Promise<Record<string, unknown> | null> {
  const key = cacheKey(videoId);
  const stored = await browser.storage.local.get(key);
  const entry = stored[key] as TranscriptCache | undefined;
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
    // Expired — evict in background
    browser.storage.local.remove(key);
    return null;
  }
  return entry.data;
}

async function writeCache(videoId: string, data: Record<string, unknown>): Promise<void> {
  const entry: TranscriptCache = { data, cachedAt: Date.now() };
  await browser.storage.local.set({ [cacheKey(videoId)]: entry });
}

// ── Transcript fetch (with cache) ─────────────────────────────────────────────

async function fetchTranscript(url: string, force = false) {
  const videoId = videoIdFromUrl(url);

  // Return cache unless force-refresh requested
  if (videoId && !force) {
    const cached = await readCache(videoId);
    if (cached) return { ...cached, fromCache: true };
  }

  const stored = await browser.storage.local.get('supadataApiKey');
  const apiKey = (stored.supadataApiKey as string | undefined)?.trim();

  if (!apiKey) {
    throw new Error(
      '请先在扩展弹窗中设置 Supadata API Key。\n前往 https://supadata.ai/ 注册获取。',
    );
  }

  const params = new URLSearchParams({ url, mode: 'auto' });

  const response = await fetch(`https://api.supadata.ai/v1/transcript?${params}`, {
    headers: { 'x-api-key': apiKey, accept: 'application/json' },
  });
  const body = await response.json() as {
    message?: string;
    content?: unknown;
    jobId?: string;
    lang?: string;
    availableLangs?: string[];
  };
  if (!response.ok) throw new Error(body.message || `Supadata 请求失败（${response.status}）`);
  if (body.jobId) throw new Error('字幕正在生成，请稍后再次点击获取字幕。');

  // Persist to cache
  if (videoId) await writeCache(videoId, body as Record<string, unknown>);

  return body;
}

// ── Translation ───────────────────────────────────────────────────────────────

async function translateLines(lines: string[]) {
  const stored = await browser.storage.local.get('deepseekApiKey');
  const apiKey = (stored.deepseekApiKey as string | undefined)?.trim();

  if (!apiKey) {
    throw new Error(
      '请先在扩展弹窗中设置 DeepSeek API Key。\n前往 https://platform.deepseek.com/ 注册获取。',
    );
  }

  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [
        {
          role: 'system',
          content:
            '你是专业翻译。请将用户提供的每行文本翻译成中文，保持原有编号顺序。' +
            '以JSON格式返回，格式为 {"translations": ["第1行翻译", "第2行翻译", ...]}，只返回JSON不要其他内容。',
        },
        {
          role: 'user',
          content: lines.map((line, i) => `${i + 1}. ${line}`).join('\n'),
        },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.3,
    }),
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: { message?: string } };
    throw new Error(body.error?.message || `DeepSeek 请求失败（${response.status}）`);
  }

  const data = await response.json() as { choices: Array<{ message: { content: string } }> };
  const content = data.choices[0]?.message?.content ?? '{}';
  const parsed = JSON.parse(content) as { translations?: string[] };
  const translations = (parsed.translations ?? []).map((t) =>
    t.replace(/^\s*\d+[.、．\)）]\s*/, '').trim(),
  );

  while (translations.length < lines.length) translations.push('');
  return { translations: translations.slice(0, lines.length) };
}
