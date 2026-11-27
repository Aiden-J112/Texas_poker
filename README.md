# Texas Poker

React + TypeScript 前端。单机模式完全在浏览器内运行；联机模式由 Node 服务（Express + WebSocket）作为权威服务器。

## 环境要求

- Node.js 20 及以上（项目验证使用 Node 24）
- npm
- 一键联机命令 `npm run online:test` 依赖 Windows PowerShell；其他系统请使用下方手动启动方式

## 安装依赖

```bash
npm install
```

## 单机模式

```bash
npm run dev:solo
```

打开 Vite 输出的地址（默认 <http://localhost:5173>）。单机不需要启动后端服务，电脑玩家决策与策略模型推理都在浏览器内完成。在大厅可设置座位数、电脑玩家数量以及每个 Bot 的档位（Low / Medium / High / Xhigh / Max；对手记忆包含在 Max 档位里）。

## 联机模式

联机包含两个进程：

1. 联机服务：默认监听 `3000` 端口，WebSocket 路径为 `/ws`。
2. 前端：开发时由 Vite 提供；生产时由联机服务直接托管构建产物。

开发模式下前端默认连接 `ws://<当前页面主机名>:3000/ws`；如需指向其他服务，可设置环境变量 `VITE_WS_URL`。

### 开发：一键启动（Windows）

```bash
npm run online:test
```

该命令会先清理 `3000`、`5173` 端口，后台启动 `server/index.ts`，再前台运行 `npm run dev:online`。浏览器打开 <http://localhost:5173> 即可创建或加入房间；按 `Ctrl+C` 结束后台服务会被自动关闭。

### 开发：手动双终端

终端 1（联机服务，自动清理 3000 端口）：

```bash
npm run server:dev
```

终端 2（前端）：

```bash
npm run dev:online
```

浏览器打开 <http://localhost:5173>。

### 生产模式（前端构建 + 联机服务）

```bash
npm run online:publish
```

依次执行前端构建、服务端构建，并用 `node dist-server/index.js` 启动。启动前会自动清理 `3000` 端口。生产模式下前端静态文件与 WebSocket 共用同一端口，浏览器访问 <http://localhost:3000>；可用 `PORT` 环境变量修改端口。

## 端口与地址

| 端口 | 用途 |
| --- | --- |
| 3000 | 联机服务；开发时只提供 WebSocket，生产时同时托管前端静态文件 |
| 5173 | Vite 开发服务器（单机或联机前端） |

## 验证命令

```bash
npm test            # 测试
npm run check:fast  # 快线：测试 + 类型检查 + 前后端构建（CI 与本机共用）
npm run check       # 快线 + 浏览器回归（需要可用的 Chrome/Chromium）
```

`pull_request` 与推送到 `main` 时，GitHub Actions 自动执行 `npm run check:fast`，工作流见 `.github/workflows/check.yml`。
CI 与本地共用 `scripts/check-steps.mjs` 的同一份步骤定义，不会出现"两边各查一半"。

更多专题文档见 [docs/README.md](docs/README.md)。
