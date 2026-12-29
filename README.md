# ReadBook · AI 英语意群阅读（Chunk Reading）Web 应用

**ReadBook** 是一款专为英语学习者打造的自托管英语书籍阅读与意群训练平台，帮助你从**逐词解码（Word by Word）**转向**意群直读理解（Chunk Reading）**。

---

## 核心特性

- **多格式书架与沉浸式阅读器**：支持导入 `.epub`（自动提取目录与封面）、`.txt`、`.md` 与直接粘贴文本；支持浅色 / 护眼纸质 / 暗黑三主题、字号/行距/版心调节、章节目录与段落级阅读进度断点续读。
- **词组优先识别，告别逐词翻译**：点击句子中的任意单词（如点击 `meeting` 或 `group`），优先命中整条词组/固定搭配（如 `meeting group`、`move forward with`、`in light of`）并弹出语境释义，同时支持切换单词原义与鼠标划选任意多词解析。
- **导入可选后台预处理（阅读 0ms 秒开）**：导入时可选「不预处理（按需分析+缓存）」或「轻量 / 标准 / 深度」后台并发队列预处理（全书或前 N 章），支持 SSE 实时进度条、暂停/恢复/重试与重启断点续传。
- **意群分隔符 + 手动划分意群 + AI 点评**：支持 `/`、`|`、宽间距、意群微块与「原文 / 意群 / 顺译对照」一键切换；内置「手动划分意群」模式，点击词间空隙自由增删分隔符，支持对比 AI 切分并请 AI 点评（精准提示误拆固定词组如 `meeting / group`）。
- **阅读前几分钟意群热身（可选）+ 每日意群阅读训练**：每章开读前可选启动 2/3/5 分钟热身（核心词组闪卡 → 长句意群切分 → **Chunk Pacer 意群节奏视读**防回读训练）；独立每日训练中心含 30 天打卡日历、连续天数、WPM 与切分准确率曲线。
- **AI 词汇量自适应文章与连载小说工坊**：内置 2 分钟 25 词 CEFR 词汇量快测；按个人词汇量与 `i+1` 生词率定制生成专题文章或带 `Story Bible` 人物大纲的连载小说，读至末章可点选剧情分支一键续写下一章，并自动附带意群与词组标注。
- **词组与意群收藏本（SM-2 间隔重复）**：以词组/意群为单位沉淀表达，保留原句高亮与原文章节直达链接，内置 SM-2 闪卡复习并自动联动每日训练。
- **SQLite 一致性快照 + 本地/远程加密备份恢复**：使用 SQLite 原生 `VACUUM INTO` 生成无损快照，支持 AES-256-GCM 端到端加密（`.rdbak`）、恢复前自动生成本地回滚点，原生支持 **WebDAV**（坚果云 / NAS / Alist / Nextcloud）与 **S3 兼容存储**（Cloudflare R2 / 阿里云 OSS / MinIO / AWS S3）定时自动备份与旧版自动轮转清理。

---

## Docker 一键部署（推荐）

采用单容器架构（内置 Node 24 原生 `node:sqlite`，无外部数据库依赖，支持 `linux/amd64` 与 `linux/arm64`）。

### 方式一：使用源码直接构建运行

```bash
git clone https://github.com/Playfullycat/ReadBook.git
cd ReadBook
cp .env.example .env   # 按需修改 PORT / AUTH_PASSWORD / TZ
docker compose up -d --build
```

启动后浏览器访问：`http://<你的服务器IP>:8787`

### 方式二：直接拉取 GitHub Actions 自动编译的 GHCR 镜像

在 `docker-compose.yml` 中注释 `build:` 并启用 `image: ghcr.io/playfullycat/readbook:latest`，执行：

```bash
docker compose pull
docker compose up -d
```

### 数据持久化

所有数据均保存在挂载目录 `./data`（容器内 `/app/data`）：
- `readbook.db`（SQLite WAL 数据库）
- `books/`（上传的原书文件与封面）
- `backups/`（恢复前自动生成的回滚安全快照）
- `.app_secret`（未设置 `APP_SECRET` 时自动生成的本地主加密密钥）

---

## 环境变量说明

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `8787` | 服务监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DATA_DIR` | `./data`（容器内 `/app/data`） | SQLite 数据库与附件持久化目录 |
| `APP_SECRET` | 自动生成 | AES-256-GCM 加密主密钥（用于加密库中的 AI API Key 与远程备份密钥） |
| `AUTH_PASSWORD` | 留空（关闭） | 单用户访问密码（若设置，将接管登录门禁；留空也可在网页「系统设置」中配置） |
| `TZ` | `Asia/Shanghai` | 时区（决定每日打卡自然日与 Cron 定时备份时间） |
| `PUID` / `PGID` | `1001` / `1001` | 容器内运行进程 UID/GID，启动入口会自动修正 `/app/data` 宿主机挂载目录权限后降权运行 |

---

## 本地开发指南

环境要求：**Node.js >= 22.16**（推荐 Node 24 LTS，内置 `node:sqlite`）。

```bash
# 安装依赖
npm install

# 启动前后端热重载开发服务（后端 8787 + 前端 Vite）
npm run dev

# 全量构建（shared + server + web）
npm run build

# 类型检查
npm run typecheck

# 运行服务端自动化测试
npm test
```

---

## 首次使用推荐流程

1. 打开 **「系统设置」**，配置任意 OpenAI 兼容模型接口（DeepSeek / OpenAI / Gemini / Ollama 等）并点击「测试快速模型」。
2. 在 **「书架」** 点击「载入示例文章」或上传一本 `.epub` / `.txt` 英文书（导入时可勾选预处理档位）。
3. 进入阅读器，尝试切换「原文 / 意群 / 顺译」，点击词组体验 `0ms` 秒开，点击顶栏「划分意群」亲自练习切分并请 AI 点评。
4. 前往 **「AI 创作」** 测一下词汇量并生成你的第一部专属分级连载小说。
5. 前往 **「备份恢复」** 配置坚果云 WebDAV 或 Cloudflare R2 定时加密备份，数据无忧。

---

## 开源离线数据致谢

- **离线英汉词典（`offline-dict.tsv.gz`）**：基于 [skywind3000/ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可）精简编译。
- **离线英语词根与词源库（`word-roots.json.gz`）**：基于 [Kaikki.org](https://kaikki.org/) 抽取的英文 [Wiktionary](https://en.wiktionary.org/) 词源数据（[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) & GFDL）与 ECDICT 交叉索引编译。
