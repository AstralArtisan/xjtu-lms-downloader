# 思源学堂课件下载助手

让你**一键下载**西安交通大学"思源学堂"LMS 的所有课程资源 —— 哪怕老师没勾选"允许下载"。

支持两类内容：

- **课件附件**：PDF / PPTX / DOCX / RAR / ZIP / 视频文件 / 任意上传的文件类型
- **课程回放**：每节课的教室直播录像（**老师路** + **电脑路** 两路 MP4 自由选择）

---

## 装好之后是什么样

### 课件附件下载

无论你在以下哪种页面，每个附件最右侧都会出现一个蓝色小箭头 **⬇**，点一下就开始下载，文件名保留原样：

- 课件详情页 `/learning-activity#/{aid}`
- 章节页跳转的全屏课件页 `/learning-activity/full-screen#/{aid}` ← **v0.3 新增**
- 课件总览页 `/courseware#/`（点开"查看文件"折叠就能看到 ⬇）← **v0.3 新增**
- 章节页 `/content#/`（同上） ← **v0.3 新增**

**对比**：原来老师没开启下载时是这样（没有任何下载按钮）：

![PDF 附件原本无下载按钮，插件注入后多出蓝色 ⬇](docs/effect-pdf-no-download-btn.png)

老师开启下载时，原生"下载"按钮也照常并存：

![PPTX 附件，原生下载按钮与插件 ⬇ 共存](docs/effect-pptx-coexist.png)

### 课程回放下载（v0.2+）

走到任意"录播教材"页（`课程 → 录播教材 → 打开某节回放`），视频播放器**上方**会出现一个蓝色横条，含两路下载按钮：

- **⬇ 老师路** · ~940 MB · 教室画面 + 环境音
- **⬇ 电脑路** · ~1.13 GB · PPT 画面 + 麦克风音频 · `♪ 最佳音质`

两路都是带音视频的完整 MP4，**自由选择**——`♪` 徽章只是提示哪一路音频通常更清晰，并不剥夺你的选择。需要"PPT 画面 + 老师路环境音"等自定义组合？两路都下载，本地用一行 `ffmpeg` 命令拼即可（见下方 FAQ）。

在"录播教材"列表页（`/course/{cid}/lesson#/`），每节课行末也有 **⬇**，点击展开两路气泡选择，不强制走默认。

---

## 安装方式 A：篡改猴 Tampermonkey（**推荐**，3 步）

### 第 1 步 — 装 Tampermonkey 浏览器扩展

打开下面的链接，点击右上角蓝色"添加至 Chrome"按钮。Edge 用户可以打开下面 Edge 商店链接同样一键添加。

- Chrome：<https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo>
- Edge：<https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd>

![Chrome Web Store 上的篡改猴页面，右上有蓝色"添加至 Chrome"按钮](docs/install-tampermonkey-store.png)

> 如果浏览器弹"要添加扩展程序吗？" → 点"添加扩展程序"。

### 第 2 步 — 点这个链接安装本脚本

👉 **<https://github.com/AstralArtisan/xjtu-lms-downloader/releases/latest/download/xjtu-lms-downloader.user.js>**

点击后，Tampermonkey 会自动弹出一个**绿底安装确认页**，上面写着"思源学堂课件下载助手"以及代码预览。直接点**左上角的"安装"按钮**即可。

页面会列出脚本要的权限，包括"对 `rms-v5.xjtu.edu.cn` 和 `review-class.xjtu.edu.cn` 的跨域访问"——这是回放下载所必需的（向录播子系统拿带签名的 MP4 URL），可以放心同意。

> 如果没弹安装页、而是显示了一堆代码文本，说明 Tampermonkey 没装好或没启用。回到第 1 步检查。

### 第 3 步 — 登录思源学堂，用就完了

打开 <https://lms.xjtu.edu.cn/> 登录账号，进入任意课件详情页，每个附件最右就有蓝色 ⬇，点击即下载。回放下载在"录播教材"页同步出现。

> 以后插件**自动检查更新**（Tampermonkey 默认 24 小时一次），无需手动重装。

---

## 安装方式 B：直接装成 Chrome / Edge 扩展（备选，4 步）

适合**不想装 Tampermonkey** 的同学。但有两个折扣：

1. Chrome 会持续提示"以开发者模式运行的扩展程序"，体验略差。
2. **目前不支持课程回放下载**（MV3 跨域需要 `host_permissions` + service worker 代理，后续版本会加）。**课件附件下载完全 OK**（v0.3.2 起加了 `"world": "MAIN"` 让 content script 能访问页面 AngularJS）。

如果你只下载 PDF/PPTX 这类附件、用不到回放下载，扩展版完全够用。需要 Chrome / Edge 111+ 版本（2023 年初发布，目前用户基本都是新版）。

1. 到本仓库的 [Releases 页面](https://github.com/AstralArtisan/xjtu-lms-downloader/releases/latest) 下载 `xjtu-lms-downloader-extension.zip`，**解压**到任意文件夹（解压后是一个含 `manifest.json` 的目录，记住路径）。
2. 浏览器地址栏输入 `chrome://extensions/`（Edge 用户输入 `edge://extensions/`）回车。
3. **打开右上角"开发者模式"开关**。
4. 点左上角"**加载已解压的扩展程序**"，选刚才解压出来的文件夹。

完成。访问课件页，附件下载效果与方式 A 完全一致；回放页则会缺失下载条。

> **更新方式**：删掉旧文件夹，重新下载新版 zip 解压，再次"加载已解压的扩展程序"。或保持文件夹路径不变，覆盖文件后回到扩展页点击插件卡片右下角"刷新"按钮。

---

## 常见问题（FAQ）

**Q：点了 ⬇ 没反应？**
按 `F12` 打开"控制台 (Console)"，看是否有红色错误。最常见原因：

- LMS 会话过期 → 重新登录一次
- 附件已被老师从课程中删除 → 服务器返回 404，刷新页面看附件是否还在
- LMS 改版了 DOM 选择器 → 来仓库 [提个 issue](https://github.com/AstralArtisan/xjtu-lms-downloader/issues)，把 Console 里 `[XJTU LMS Downloader]` 开头的日志贴出来

**Q：回放下载的两路视频，电脑路自带"♪ 最佳音质"徽章是不是别下载老师路了？**
不是。两路都是完整音视频 MP4，徽章只是 hint：电脑路通常用的是教师麦克风，所以人声更清晰；老师路是教室声场。

- 想看老师本人讲课的肢体语言 → 下**老师路**
- 想看 PPT 内容 + 听清楚老师 → 下**电脑路**
- 想要"PPT 画面 + 老师路环境音"或反过来 → 两路都下，用 ffmpeg 合成：

```bash
# 例：电脑路视频 + 老师路音频
ffmpeg -i 电脑路.mp4 -i 老师路.mp4 -map 0:v -map 1:a -c copy 合成.mp4
```

**Q：Tampermonkey 装好后回放下载条提示"网络错误"或"请求超时"？**
通常是 Tampermonkey 没拿到跨域请求权限。打开 Tampermonkey 管理面板 → 找到本脚本 → 看"已授权的域名"列表里是否包含：

- `rms-v5.xjtu.edu.cn`
- `review-class.xjtu.edu.cn`

如果没有，点脚本卡片右上的"⟳"重装一次，安装页里就会请求这两个域名的权限，同意即可。

**Q：Chrome 扩展版（方式 B）的回放页为什么没出现下载条？**
MV3 扩展的跨域请求需要 `host_permissions` + service worker 代理，比 Tampermonkey 的 `GM_xmlhttpRequest` 复杂得多。当前版本扩展版只支持**课件附件**下载，**不支持回放下载**。需要回放下载请用方式 A（Tampermonkey）。

**Q：Chrome 总是弹"请停用以开发者模式运行的扩展程序"？**
这是 Chrome 对方式 B 的安全提醒。**改用方式 A（Tampermonkey）即可避免**。

**Q：会上传我的个人信息吗？**
不会。所有请求都直接打到 `lms.xjtu.edu.cn`（课件元数据 + 签名 URL）、`rms-v5.xjtu.edu.cn`（录播平台元数据）、`review-class.xjtu.edu.cn`（实际 MP4 文件）—— **都是西交大自己的域名**，复用你浏览器里已登录的 cookie。没有任何第三方域名、没有任何遥测。源代码完全公开，可自行审计 [`content.js`](content.js)。

**Q：能批量下载整门课所有课件 / 所有回放吗？**
本版还不支持。整学期所有回放约 50 GB，做"一键全部"需要并发节流和进度条，留到后续版本。

**Q：升级到 v0.3 后所有 ⬇ 都消失了？**
v0.3.0 引入了一个 Tampermonkey 沙箱兼容问题，v0.3.1 已修复。如果你卡在 v0.3.0，在 Tampermonkey 管理面板手动点"检查更新"即可拉到最新版。

---

## 想自己改 / 自己发版

### 本地开发

```bash
git clone https://github.com/AstralArtisan/xjtu-lms-downloader.git
cd xjtu-lms-downloader

# 改 content.js 后，在 Chrome 里加载已解压扩展即可立即生效。
# 注意：v0.3+ 依赖 AngularJS scope，扩展加载需要 manifest 里的
# "world": "MAIN" 配置（已包含）；如果你的浏览器太旧（Chrome < 111），
# 建议用 Tampermonkey 路径测试 —— unsafeWindow 在所有 TM 版本都有效。

# 生成 Tampermonkey userscript：
python scripts/build-userscript.py
# 产物在 dist/xjtu-lms-downloader.user.js
# 把这个文件拖进 Tampermonkey 安装页就能本地调试
```

### 发新版

```bash
# 1. 改 content.js / manifest.json
# 2. 打个 tag 并推送
git tag v0.x.y
git push --tags

# GitHub Actions 自动 build + 发 Release，~1 分钟完成。
# Release 里会有 user.js 和 extension.zip 两个产物。
# user.js 的下载链接是 .../releases/latest/download/xjtu-lms-downloader.user.js
# Tampermonkey 用户的脚本会自动检测到新版本并提示更新。
```

### 重新生成图标

```bash
python scripts/make-icons.py
# 依赖 Pillow（pip install Pillow）
```

---

## 项目结构

```
xjtu-lms-downloader/
├── manifest.json                  # Chrome / Edge MV3 扩展清单
├── content.js                     # 唯一逻辑文件（扩展 + userscript 共用）
├── icons/                         # 扩展图标 16/48/128 PNG + SVG 源
├── scripts/
│   ├── make-icons.py              # 重新生成图标 PNG
│   └── build-userscript.py        # 把 content.js 拼成 .user.js
├── dist/                          # build 产物（gitignore）
├── docs/                          # README 用截图
├── .github/workflows/release.yml  # tag 触发自动发 Release
├── LICENSE                        # MIT
└── README.md
```

---

## 版本历史

- **v0.3.2** — Chrome / Edge 扩展加 `"world": "MAIN"`（Chrome 111+），让 content script 在 page context 跑，恢复扩展版的附件下载（v0.3 起依赖 AngularJS scope，原 ISOLATED world 拿不到）。README 同步修订。
- **v0.3.1** — Hotfix：Tampermonkey 沙箱用 `unsafeWindow.angular` 访问页面 AngularJS。v0.3.0 因为 v0.2 已 `@grant GM_xmlhttpRequest` 进了沙箱，`window.angular` 是 wrapper，导致所有附件按钮断掉。`@grant unsafeWindow` 显式声明。
- **v0.3.0** — 附件下载重构为 DOM-driven：扫所有 `.attachment-body .attachment-row`、从 AngularJS scope 直读 `upload.id`，自动覆盖课件总览页 / 章节页 / `/full-screen` 全屏页等所有有附件的页面。修复"从章节页打开的课件没有 ⬇"的核心场景。代码简化（删除 `fetchReferences` / `currentActivityId` / `OBSERVE_TIMEOUT_MS`）。
- **v0.2.0** — 新增课程回放下载（lesson 类型）：iframe 上方下载条 + lesson 列表页每行 ⬇；两路（INSTRUCTOR / ENCODER）自由选择；README 加 ffmpeg 合成示例。Chrome 扩展版回放降级。
- **v0.1.2** — ⬇ 图标换成内联 SVG（修 Edge 字符过小的字体回退问题），加载状态自带旋转动画。
- **v0.1.1** — 修 SPA pushState 不触发 hashchange 导致从课件列表切换到详情页时按钮不出现的问题。
- **v0.1.0** — 首个稳定版：课件详情页注入附件下载按钮，支持所有文件类型。

## License

[MIT](LICENSE)
