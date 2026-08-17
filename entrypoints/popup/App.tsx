import { useEffect, useState } from 'react';
import './App.css';

export default function App() {
  const [supadataKey, setSupadataKey] = useState('');
  const [deepseekKey, setDeepseekKey] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    browser.storage.local.get(['supadataApiKey', 'deepseekApiKey']).then((result) => {
      setSupadataKey((result.supadataApiKey as string) || '');
      setDeepseekKey((result.deepseekApiKey as string) || '');
    });
  }, []);

  async function save() {
    await browser.storage.local.set({
      supadataApiKey: supadataKey.trim(),
      deepseekApiKey: deepseekKey.trim(),
    });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  }

  return (
    <main>
      {/* Brand */}
      <div className="brand">
        <div className="brand-dot" />
        <div className="brand-text">
          <span className="brand-eyebrow">YOUTUBE SUBTITLE</span>
          <h1>字幕翻译</h1>
        </div>
      </div>

      <p className="desc">
        打开 YouTube 视频后，侧边栏自动加载字幕并与播放进度同步。
      </p>

      {/* Supadata key */}
      <div className="card">
        <div className="card-header">
          <div className="card-icon card-icon--cyan">S</div>
          <div>
            <div className="card-name">Supadata</div>
            <div className="card-sub">字幕获取服务</div>
          </div>
          <a
            href="https://supadata.ai/"
            target="_blank"
            rel="noreferrer"
            className="card-link"
            title="获取 API Key"
          >
            获取 →
          </a>
        </div>
        <input
          value={supadataKey}
          onChange={(e) => setSupadataKey(e.target.value)}
          placeholder="sd_xxxxxxxxxxxxxxxxxxxxxxxx"
          type="password"
          spellCheck={false}
          autoComplete="off"
        />
        {!supadataKey.trim() && (
          <p className="hint">
            尚未设置，请前往{' '}
            <a href="https://supadata.ai/" target="_blank" rel="noreferrer">
              supadata.ai
            </a>{' '}
            注册后获取。
          </p>
        )}
      </div>

      {/* DeepSeek key */}
      <div className="card">
        <div className="card-header">
          <div className="card-icon card-icon--blue">D</div>
          <div>
            <div className="card-name">DeepSeek</div>
            <div className="card-sub">AI 翻译引擎</div>
          </div>
          <a
            href="https://platform.deepseek.com/"
            target="_blank"
            rel="noreferrer"
            className="card-link"
            title="获取 API Key"
          >
            获取 →
          </a>
        </div>
        <input
          value={deepseekKey}
          onChange={(e) => setDeepseekKey(e.target.value)}
          placeholder="sk-xxxxxxxxxxxxxxxxxxxxxxxx"
          type="password"
          spellCheck={false}
          autoComplete="off"
        />
        {!deepseekKey.trim() && (
          <p className="hint">
            尚未设置，请前往{' '}
            <a href="https://platform.deepseek.com/" target="_blank" rel="noreferrer">
              platform.deepseek.com
            </a>{' '}
            注册后获取。
          </p>
        )}
      </div>

      <button className={`save-btn ${saved ? 'saved' : ''}`} onClick={save}>
        {saved ? '✓ 已保存' : '保存设置'}
      </button>

      <p className="footer-note">API Key 仅保存在本地，不会上传至任何服务器。</p>
    </main>
  );
}
