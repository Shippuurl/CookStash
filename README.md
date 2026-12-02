<div align="center">
  <br />
  <a href="https://cookstash.kervein.club">
    <img src="./public/favicon.svg" alt="CookStash" width="76" />
  </a>
  <h1>CookStash · 电子料理</h1>
  <p>自托管电子元器件 BOM 库存、板卡炒料核算、PCB 广场与跨节点共享料场工作台。</p>
  <p>
    <a href="https://cookstash.kervein.club">在线实例</a>
    ·
    <a href="https://blog.kervein.club/">作者博客</a>
    ·
    <a href="https://discord.gg/9sFZJmADVv">Discord 社区</a>
    ·
    <a href="https://tool.kervein.club/">Buy Me a Coffee</a>
  </p>
  <p>
    <a href="https://github.com/Shippuurl/CookStash/stargazers"><img src="https://img.shields.io/github/stars/Shippuurl/CookStash?style=flat&logo=github" alt="GitHub Stars" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/github/license/Shippuurl/CookStash?style=flat&logo=gnu" alt="License: AGPL-3.0" /></a>
    <a href="https://github.com/Shippuurl/CookStash/commits/main"><img src="https://img.shields.io/github/last-commit/Shippuurl/CookStash?style=flat&logo=git" alt="Last Commit" /></a>
    <a href="https://discord.gg/9sFZJmADVv"><img src="https://img.shields.io/badge/Discord-社区交流-5865F2?style=flat&logo=discord&logoColor=white" alt="Discord" /></a>
    <a href="https://tool.kervein.club/"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-请喝咖啡-FFDD04?style=flat&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee" /></a>
  </p>
  <p>
    <b>简体中文</b> · <a href="./docs/README.en.md">English</a>
  </p>
</div>

<br />

<a href="https://cookstash.kervein.club">
  <img src="./docs/images/overview.png" alt="CookStash Overview" width="100%" />
</a>

## 为什么做 CookStash

硬件打样最耗时间的往往不是画板子，而是翻料盒、算齐套、补缺料和跟朋友拼单。**CookStash（电子料理）** 把个人元器件库存、板卡 BOM、开源 PCB 配方与跨服务器共享料场揉进一个轻量单容器应用——自带 Three.js 3D 交互场景与桌宠「料仔」，部署在自己的 ECS 或内网机器上，开箱即用。

- **单容器零依赖部署**：前端 React + Vite 与后端 FastAPI + SQLite 打包为单一容器，无需外置数据库，一条 `docker compose up -d` 即可跑起来。
- **跨 ECS 共享料场（联邦发现）**：你的节点和朋友自建的 CookStash 节点之间只需互相填入域名（基于 `/.well-known/cookstash-node.json` 只读协议），就能在一个界面直接浏览彼此公开的料场与 PCB 广场。
- **管理员限次邀请码**：支持 `invite_only` 注册模式，管理员可按需设置邀请码**可用次数**（`1~1000` 次或 `0` = 不限次）、**有效天数**（`0` = 永久），并可随时一键**立即注销**。
- **六层公网反滥用防护**：内置 HMAC-SHA256 签名防重放、蜜罐与耗时陷阱、ALTCHA v1 无感 PoW、Pillow 服务端生成 PCB 元件点选（Click）校验、200+ 临时邮箱域名拦截、GeoLite2 离线地理策略与 Nginx / Caddy + Fail2Ban 部署模板。
- **AI 工具原生接入（MCP）**：内置零依赖 stdio MCP 服务端（`backend/mcp_stdio.py`），可直接在支持 MCP 的 AI 客户端中查库存、算缺料与管理采购单。

## 核心模块

| 模块 | 能做什么 |
| --- | --- |
| **理料（库存与 BOM）** | 导入立创 / CSV / Excel BOM 清单，在线表格批量编辑，追踪价格曲线、安全库存与盘点/损耗记录 |
| **炒料（我的板子）** | 多版本板卡 BOM 管理，一键核算可打样套数、精准列出缺料清单并记录出板扣料 |
| **发料场（料场与共享料场）** | 将缺料一键发往料场匹配余料，支持接入其他自建 CookStash 节点的共享料场 |
| **PCB 广场** | 发布原创或整理类 PCB 配方（快照隔离，修改私有库不影响公开帖子），一键转缺料需求 |
| **私人料库与好友** | 公开展示层与交易联系层严格隔离，双向好友授权后可共享余量、发配料单并同步入库 |
| **个人备份与恢复** | 一键导出/导入个人名下料库、板卡与封装的 JSON 备份，支持合并更新或覆盖恢复 |

> 翻盒算料交给 CookStash，灵感和焊台留给你。

## 快速开始

### Docker Compose 一键部署（推荐）

```bash
git clone https://github.com/Shippuurl/CookStash.git
cd CookStash
cp .env.example .env
docker compose up -d --build
```

启动后访问 `http://127.0.0.1:8160`：

1. 首次空库启动会自动进入管理员初始化引导。
2. 数据库持久化在 `./backend/data/studio.db`（WAL 模式 + 升级前自动热备份）。
3. 管理员可在「**设置 -> 注册邀请码**」生成限次/不限次邀请码分享给团队成员，或随时点击「**立即注销**」作废。

### 公网 ECS 与 HTTPS 防护模板

仓库的 [`deploy/`](./deploy) 目录已备好可直接套用的生产配置：

- [`deploy/nginx-cookstash.conf`](./deploy/nginx-cookstash.conf)：Nginx 反向代理与 `auth` / `api` 分级限流
- [`deploy/Caddyfile`](./deploy/Caddyfile)：Caddy v2 自动 HTTPS 反向代理模板
- [`deploy/fail2ban/`](./deploy/fail2ban)：针对高频爆破与异常触发自动封禁 IP 的 Fail2Ban 规则

常用环境变量详见 [`.env.example`](./.env.example)。

### 本地开发

```bash
# 1. 启动后端（Python 3.12+）
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8160

# 2. 启动前端（Node 22+）
npm install
npm run dev
```

运行全部后端安全与业务测试：

```bash
python -m unittest discover -s backend/tests -v
```

### MCP 接入（可选）

内置 [`backend/mcp_stdio.py`](./backend/mcp_stdio.py) 提供 14 个 BOM / 板卡 / 采购工具，配置环境变量即可接入支持 MCP 的 AI 客户端：

```json
{
  "mcpServers": {
    "cookstash": {
      "command": "python3",
      "args": ["/path/to/CookStash/backend/mcp_stdio.py"],
      "env": {
        "STUDIO_API_URL": "http://127.0.0.1:8160",
        "STUDIO_USERNAME": "your_username",
        "STUDIO_PASSWORD": "your_password"
      }
    }
  }
}
```

## 技术栈

- **前端**：React 19 · TypeScript · Vite · Tailwind CSS v4 · shadcn/ui · Three.js · i18next（中英双语）
- **后端**：FastAPI · SQLite（WAL）· Pillow 13（7 步图片安全清洗与验证码渲染）· `maxminddb`（可选 GeoLite2）
- **部署**：Docker 多阶段构建 · Nginx / Caddy · Fail2Ban

## 社区与支持

- 交流反馈 / 分享你的自建料场节点：加入 [Discord 社区](https://discord.gg/9sFZJmADVv) 或提交 [GitHub Issue](https://github.com/Shippuurl/CookStash/issues)
- 更多硬件与软件折腾笔记：访问作者博客 [blog.kervein.club](https://blog.kervein.club/)
- 如果 CookStash 帮你在焊台前省下了不少时间，欢迎点亮右上角 **Star**，或前往 [tool.kervein.club](https://tool.kervein.club/) 请作者喝一杯咖啡（自愿打赏，量力而行）：

<p align="left">
  <a href="https://tool.kervein.club/">
    <img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-tool.kervein.club-FFDD04?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee at tool.kervein.club" />
  </a>
</p>

## 开源协议

本项目基于 [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE) 开源。

Copyright © 2026 [Shippuurl](https://github.com/Shippuurl)
