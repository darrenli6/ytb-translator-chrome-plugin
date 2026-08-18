<p align="center">
  <img src="public/logo.svg" width="96" height="96" alt="SubSync Logo" />
</p>

<h1 align="center">SubSync — YouTube Subtitle Translator</h1>

<p align="center">
  Real-time bilingual subtitles for YouTube, powered by Supadata &amp; DeepSeek AI
</p>

<p align="center">
  <a href="README-zh.md">中文</a> ·
  <a href="README.md"><b>English</b></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Extension-4285F4?logo=googlechrome&logoColor=white" alt="Chrome Extension"/>
  <img src="https://img.shields.io/badge/Built%20with-WXT-22d3ee" alt="WXT"/>
  <img src="https://img.shields.io/badge/AI-DeepSeek-6366f1" alt="DeepSeek"/>
  <img src="https://img.shields.io/badge/License-MIT-22c55e" alt="MIT"/>
</p>

---

## 📸 Preview

<p align="center">
  <img src="public/t.png" alt="SubSync Screenshot" width="860" />
</p>

<p align="center">
  <img src="public/zsxq.png" alt="SubSync Screenshot" width="860" />
</p>

## ✨ Features

- **Auto-load** — Subtitles are fetched automatically when you open a YouTube video
- **Sync highlight** — The side panel scrolls and highlights the currently playing line in real time
- **Floating overlay** — A draggable bilingual subtitle bar floats at the bottom of the page
- **Smart batch translation** — Clicking **Translate** starts from your current playback position; the next batch of 30 is pre-fetched as you watch, so translation is always ahead
- **Timestamp seek** — Click any timestamp in the panel to jump the video to that moment
- **Customizable overlay** — Adjust font size, text colors, and background opacity from the settings panel (⚙)
- **Persistent settings** — All API keys and overlay preferences are saved locally; nothing is uploaded to any server

## 📦 Installation

### From source

```bash
# 1. Clone the repo
git clone https://github.com/your-username/youtube-subtitle-translator.git
cd youtube-subtitle-translator

# 2. Install dependencies
pnpm install

# 3. Build
npx wxt build

# 4. Load in Chrome
#    Open chrome://extensions → Enable Developer Mode → Load unpacked → select .output/chrome-mv3
```

## 🔑 Setup

You need two free API keys:

| Service | Purpose | Get Key |
|---------|---------|---------|
| **Supadata** | Fetch YouTube subtitles | [supadata.ai](https://supadata.ai/) |
| **DeepSeek** | AI translation | [platform.deepseek.com](https://platform.deepseek.com/) |

After installing the extension, click its icon in the toolbar → paste your keys → **Save**.

## 🚀 Usage

1. Open any YouTube video
2. The side panel appears automatically and loads subtitles
3. Click **翻译 / Translate** to start translating from the current timestamp
4. The floating subtitle bar at the bottom shows bilingual text as the video plays
5. Drag the floating bar to reposition it anywhere on screen
6. Click ⚙ in the panel header to customize font size, colors, and opacity
7. Click any timestamp to seek the video to that point

## 🛠 Tech Stack

| Layer | Technology |
|-------|-----------|
| Extension framework | [WXT](https://wxt.dev/) |
| UI | React + TypeScript |
| Subtitle API | [Supadata](https://supadata.ai/) |
| Translation | [DeepSeek Chat](https://platform.deepseek.com/) |
| Storage | `chrome.storage.local` |

## 📄 License

MIT © 2025
