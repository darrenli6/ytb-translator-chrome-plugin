export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message) => {
    if (message?.type === 'supadata-transcript') {
      return fetchTranscript(message.url, message.lang);
    }
    if (message?.type === 'translate-lines') {
      return translateLines(message.lines as string[]);
    }
  });
});

async function fetchTranscript(url: string, lang?: string) {
  const stored = await browser.storage.local.get('supadataApiKey');
  const apiKey = (stored.supadataApiKey as string | undefined)?.trim();

  if (!apiKey) {
    throw new Error(
      '请先在扩展弹窗中设置 Supadata API Key。\n前往 https://supadata.ai/ 注册获取。',
    );
  }

  const params = new URLSearchParams({ url, mode: 'auto' });
  if (lang) params.set('lang', lang);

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
  return body;
}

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
