<p align="center">
  <img src="public/logo.svg" width="96" height="96" alt="SubSync Logo" />
</p>

<h1 align="center">SubSync — YouTube 字幕翻译</h1>

<p align="center">
  基于 Supadata &amp; DeepSeek AI 的 YouTube 实时双语字幕扩展
</p>

<p align="center">
  <a href="README-zh.md"><b>中文</b></a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-扩展程序-4285F4?logo=googlechrome&logoColor=white" alt="Chrome Extension"/>
  <img src="https://img.shields.io/badge/构建工具-WXT-22d3ee" alt="WXT"/>
  <img src="https://img.shields.io/badge/AI-DeepSeek-6366f1" alt="DeepSeek"/>
  <img src="https://img.shields.io/badge/许可证-MIT-22c55e" alt="MIT"/>
</p>

---

## 📸 界面预览

<p align="center">
  <img src="public/t.png" alt="SubSync 界面截图" width="860" />
</p>

<p align="center">
  <img src="public/zsxq.png" alt="zsxq" width="860" />
</p>

## ✨ 功能特性

- **自动加载** — 打开 YouTube 视频后，侧边栏自动获取字幕，无需手动操作
- **播放同步** — 侧边面板实时高亮当前播放行，并自动滚动跟随
- **悬浮字幕** — 页面底部显示可拖动的双语字幕条，原文 + 译文同时呈现
- **智能分批翻译** — 点击「翻译」从当前播放位置开始翻译前 30 条；播放到第 15 条时自动预翻译下一批，始终保持翻译超前于播放
- **时间戳跳转** — 点击字幕面板中的任意时间戳，视频立即跳转到对应位置
- **悬浮字幕自定义** — 通过面板右上角 ⚙ 按钮调节字体大小、文字颜色、背景透明度
- **本地存储** — API Key 及所有设置仅保存在本地，不会上传至任何服务器

## 📦 安装方式

### 从源码构建

```bash
# 1. 克隆仓库
git clone https://github.com/your-username/youtube-subtitle-translator.git
cd youtube-subtitle-translator

# 2. 安装依赖
pnpm install

# 3. 构建
npx wxt build

# 4. 加载到 Chrome
#    打开 chrome://extensions → 开启开发者模式 → 加载已解压的扩展程序 → 选择 .output/chrome-mv3
```

## 🔑 配置 API Key

需要两个免费 API Key：

| 服务 | 用途 | 获取地址 |
|------|------|---------|
| **Supadata** | 获取 YouTube 字幕 | [supadata.ai](https://supadata.ai/) |
| **DeepSeek** | AI 翻译 | [platform.deepseek.com](https://platform.deepseek.com/) |

安装扩展后，点击工具栏中的扩展图标 → 粘贴 API Key → 点击**保存设置**。

## 🚀 使用方法

1. 打开任意 YouTube 视频
2. 侧边面板自动出现并加载字幕
3. 点击「**翻译**」从当前时间戳开始翻译
4. 底部悬浮字幕条随视频播放实时显示双语内容
5. 鼠标拖动悬浮条可移动至屏幕任意位置
6. 点击面板标题栏的 ⚙ 可自定义字体大小、颜色和透明度
7. 点击字幕面板中的任意时间戳可跳转视频

## 🛠 技术栈

| 层级 | 技术 |
|------|------|
| 扩展框架 | [WXT](https://wxt.dev/) |
| 前端 | React + TypeScript |
| 字幕获取 | [Supadata](https://supadata.ai/) |
| AI 翻译 | [DeepSeek Chat](https://platform.deepseek.com/) |
| 数据存储 | `chrome.storage.local` |

## 📄 开源许可

MIT © 2025
