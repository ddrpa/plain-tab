# 素页 (Plain Tab)

一个轻量、可自部署的浏览器新标签页扩展：展示每日必应高清壁纸（离线时回退本地内置壁纸）和你的常用网站快捷入口。

> 本项目偏向个人自用与自定义，不打算上架浏览器扩展商店，直接面向本地构建与自部署。

## 构建与安装

需要 **Node.js >= 20** 和 **pnpm**。

```bash
pnpm install
pnpm build
```

构建产物默认输出到 `dist/`：

- `dist/chromium/`：适用于 Chrome、Edge、Brave 等 Chromium 内核浏览器（使用 `background.service_worker`）
- `dist/firefox/`：适用于 Firefox（使用 `background.scripts` 并保留 `gecko.id`）

也可以按需单独构建指定目标：

```bash
pnpm build:chromium   # 仅构建 dist/chromium
pnpm build:firefox    # 仅构建 dist/firefox
```

### Chrome / Edge / Brave 等 Chromium 浏览器

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`）
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」，选择 `dist/chromium` 目录（请保留该目录不要删除；后续修改配置或样式后重新 `pnpm build`，在扩展管理页点击刷新即可生效）

### Firefox

打开 `about:debugging#/runtime/this-firefox`，点击「临时载入附加组件…」，选择 `dist/firefox/manifest.json`（正式版 Firefox 强制校验商店签名，重启浏览器后需重新加载）。

## 日常使用

- 点击工具栏扩展图标打开设置弹窗，每行输入一个网址或 Markdown 链接 `[名称](网址)`，点击「保存」即可通过浏览器账号（`storage.sync`）同步。
- 若希望获取更准确的站点图标，可在弹窗中点击「读取站点图标」按需授权对应域名；默认仅按 `/favicon.ico` 推测，找不到时显示域名首字母。

## 个人定制

修改以下位置后重新运行 `pnpm build` 即可：

- **预置站点图标**：`public/site-icons/` 目录与 `public/bookmarks.js` 中的 `PREPARED_ICONS`
- **离线默认壁纸与页脚文案**：`public/fallback_background.webp` 与 `index.pug`
- **必应壁纸地区**：`public/background.js` 中的 `mkt=zh-CN`
- **页面与弹窗样式**：`style.scss`、`public/popup.css`
- **Firefox 扩展 ID**：`public/manifest.json` 中的 `browser_specific_settings.gecko.id`

## 权限说明

| 权限 | 类型 | 用途 |
| --- | --- | --- |
| `storage` | 必选 | 保存收藏列表（`storage.sync`）和壁纸、图标缓存（`storage.local`） |
| `https://cn.bing.com/*` | 必选 | 请求每日壁纸接口 `HPImageArchive.aspx` |
| `http://*/*`、`https://*/*` | 可选 | 点击「读取站点图标」并授权后，以无凭据模式读取收藏站点的首页 HTML 解析 `<link rel="icon">` |

## 测试

```bash
pnpm test
```
