import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: {
    name: 'YouTube 字幕翻译',
    description: '获取 YouTube 字幕并通过 DeepSeek 逐行翻译',
    permissions: ['storage'],
    host_permissions: [
      'https://api.supadata.ai/*',
      'https://api.deepseek.com/*',
    ],
  },
});
