# 思源学堂课件下载助手

让你**一键下载**西安交通大学"思源学堂"LMS 课件 —— 哪怕老师没勾选"允许下载"。

支持所有附件类型：PDF / PPTX / DOCX / RAR / ZIP / 视频等。

## 装好之后是什么样

走到任意课件详情页（`课程 → 学习活动 → 某节课件`），每个附件最右侧会出现一个蓝色小箭头 **⬇**，点一下就开始下载，文件名保留原样。

**对比**：原来老师没开启下载时是这样（没有任何下载按钮）：

![PDF 附件原本无下载按钮，插件注入后多出蓝色 ⬇](docs/effect-pdf-no-download-btn.png)

老师开启下载时，原生"下载"按钮也照常并存：

![PPTX 附件，原生下载按钮与插件 ⬇ 共存](docs/effect-pptx-coexist.png)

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

> 如果没弹安装页、而是显示了一堆代码文本，说明 Tampermonkey 没装好或没启用。回到第 1 步检查。

### 第 3 步 — 登录思源学堂，用就完了

打开 <https://lms.xjtu.edu.cn/> 登录账号，进入任意课件详情页，每个附件最右就有蓝色 ⬇，点击即下载。

> 以后插件**自动检查更新**（Tampermonkey 默认 24 小时一次），无需手动重装。

---

## 安装方式 B：直接装成 Chrome / Edge 扩展（备选，4 步）

适合**不想装 Tampermonkey** 的同学。但 Chrome 会持续提示"以开发者模式运行的扩展程序"，体验略差，所以更推荐方式 A。

1. 到本仓库的 [Releases 页面](https://github.com/AstralArtisan/xjtu-lms-downloader/releases/latest) 下载 `xjtu-lms-downloader-extension.zip`，**解压**到任意文件夹（解压后是一个含 `manifest.json` 的目录，记住路径）。
2. 浏览器地址栏输入 `chrome://extensions/`（Edge 用户输入 `edge://extensions/`）回车。
3. **打开右上角"开发者模式"开关**。
4. 点左上角"**加载已解压的扩展程序**"，选刚才解压出来的文件夹。

完成。访问课件页，效果与方式 A 完全一致。

> **更新方式**：删掉旧文件夹，重新下载新版 zip 解压，再次"加载已解压的扩展程序"。或保持文件夹路径不变，覆盖文件后回到扩展页点击插件卡片右下角"刷新"按钮。

---

## 常见问题（FAQ）

**Q：点了 ⬇ 没反应？**
按 `F12` 打开"控制台 (Console)"，看是否有红色错误。最常见原因：
- LMS 会话过期 → 重新登录一次
- 附件已被老师从课程中删除 → 服务器返回 404，刷新页面看附件是否还在
- LMS 改版了 DOM 选择器 → 来仓库提个 issue

**Q：Chrome 总是弹"请停用以开发者模式运行的扩展程序"？**
这是 Chrome 对方式 B 的安全提醒。**改用方式 A（Tampermonkey）即可避免**。

**Q：会上传我的个人信息吗？**
不会。脚本只在你已登录的浏览器里调 `lms.xjtu.edu.cn` 自己的 API，没有任何第三方网络请求。源代码完全公开，可自行审计 [`content.js`](content.js)。

**Q：能下载老师只允许预览的视频吗？**
本版（v0.1.0）只覆盖了"课件详情页"上的附件列表。视频活动页（`type=online_video`）的 DOM 结构与课件不同，**还没适配**。后续版本会加。

**Q：能批量下载整门课所有课件吗？**
本版没做。后续 v0.2 计划在课程总览页加"一键打包下载本课全部课件"按钮。

---

## 想自己改 / 自己发版

### 本地开发

```bash
git clone https://github.com/AstralArtisan/xjtu-lms-downloader.git
cd xjtu-lms-downloader

# 改 content.js 后，在 Chrome 里加载已解压扩展即可立即生效
# 想看 userscript 版本：
python scripts/build-userscript.py
# 产物在 dist/xjtu-lms-downloader.user.js
```

### 发新版

```bash
# 1. 改 content.js / manifest.json
# 2. 打个 tag 并推送
git tag v0.2.0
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

## License

[MIT](LICENSE)
