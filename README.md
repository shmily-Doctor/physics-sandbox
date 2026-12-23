---
title: Physics Sandbox
emoji: ⏳
colorFrom: indigo
colorTo: blue
sdk: docker
app_port: 7860
---

# 物理沙盒（Physics Sandbox）

实时多人协作的落沙物理沙盒应用，基于 Express + WebSocket（`ws`）构建。

## 本地运行

需要 Node.js 18+。

```bash
cd physics-sandbox
npm install && npm start
```

启动后访问 `http://localhost:3000`。可通过 URL 参数 `?room=<房间名>` 进入不同房间（默认 `lobby`，仅保留 `[a-zA-Z0-9_-]`，最长 24 个字符）。

健康检查接口：`GET /health`，返回 `200 {"ok":true}`。

## 部署到 Render（免费版）

1. 将本仓库推送到 GitHub / GitLab。
2. 登录 [Render](https://render.com)，点击 **New +** -> **Blueprint**（自动读取 `render.yaml`）或 **Web Service**。
3. 若手动创建 Web Service，按以下配置填写：
   - **Runtime**: `Node`
   - **Plan**: `Free`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/health`
4. 点击 **Create Web Service** 等待构建完成即可使用。
5. 服务已内置每 25 秒的 WebSocket Ping/Pong 心跳，以减少 Render 代理超时断连并清理失效连接。
