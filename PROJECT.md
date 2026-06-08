# KR VPS 分流管理器项目文档

更新时间：2026-06-08

## 项目定位

`split-manager` 是部署在 `ssh kr` 上的 sing-box 分流管理器。它不是订阅生成器本身，而是用 Web UI 和 API 管理 `/etc/s-box/sb.json` 里的分流规则、线路、实时连接和节点测速。

管理入口：

- 公网页面：`https://fenliu.sysmeng.com/`
- API 入口：`https://fenliu-api.sysmeng.com/`
- 本机服务：`http://127.0.0.1:3060/`
- systemd 服务：`split-manager.service`
- 工作目录：`/opt/split-manager`

## 运行结构

| 部分 | 路径或服务 | 说明 |
| --- | --- | --- |
| Web/API 服务 | `/opt/split-manager/server.js` | Node.js HTTP 服务，监听 `127.0.0.1:3060` |
| 前端静态文件 | `/opt/split-manager/public/` | `index.html`、`app.js`、`styles.css` |
| 项目文档 | `/opt/split-manager/PROJECT.md` | 本文档，可通过 API 读取 |
| LLM 上下文 | `/opt/split-manager/LLM_CONTEXT.md` | 给其他 LLM 的公开只读说明 |
| 服务单元 | `/etc/systemd/system/split-manager.service` | 由 systemd 托管 |
| 环境变量 | `/etc/split-manager.env` | 管理 token、端口、sing-box 路径等 |
| sing-box 配置 | `/etc/s-box/sb.json` | 分流规则、入站、出站的真实配置源 |
| sing-box 二进制 | `/etc/s-box/sing-box` | 用于配置检查和重启前校验 |
| sing-box 服务 | `sing-box.service` | 实际代理核心 |
| Clash API | `http://127.0.0.1:19090` | 用于实时连接读取 |
| VPNGate 管理器 | `/opt/aimilivpn` | `baoweise-bot/aimili-vpngate` 安装目录 |
| VPNGate 服务 | `aimilivpn.service` | 维护 VPNGate 节点池并运行 OpenVPN |
| VPNGate 本机代理 | `127.0.0.1:7928` | `vpngate-native` 线路的实际上游代理 |
| Cloudflare Tunnel | `/root/.cloudflared/config.yml` | 将 `fenliu.sysmeng.com` 和 `fenliu-api.sysmeng.com` 指到 `127.0.0.1:3060` |
| 旧路径兼容 | `/etc/nginx/conf.d/sysmeng.com.conf` | 仍保留 `/yisal/fenliu/` 到 `127.0.0.1:3060` |

## 当前核心功能

- 展示 sing-box 当前出站线路。
- 展示可编辑分流规则。
- 在 UI 里把域名、后缀、关键词分配到指定线路。
- 保存规则前运行 `sing-box check -c /etc/s-box/sb.json`。
- 保存成功后重启 `sing-box.service`。
- 读取最近连接，结合 Clash API 和 journal 日志展示目标、入口、线路、状态。
- 显示连接的 `用时/首字` 指标。
- 展示实时下载速度，并支持按下载速度排序。
- 展示 VPS 运行状态。
- 对每条 outbound 做临时本地代理测速。
- 读取 `aimili-vpngate` 状态，展示 `vpngate-native` 与当前 OpenVPN 节点池的桥接关系。

## 重要 API

所有管理 API 默认需要管理 token。认证方式：

- Header：`Authorization: Bearer <ADMIN_TOKEN>`
- Query：`?token=<ADMIN_TOKEN>`
- Cookie：登录后写入 `split_manager_token`

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/login` | 登录并写入 Cookie |
| `GET` | `/api/state` | 返回配置、规则、线路、最近连接、服务状态 |
| `GET` | `/api/connections` | 返回实时连接 |
| `GET` | `/api/vps` | 返回 VPS CPU、内存、磁盘、负载等状态 |
| `GET` | `/api/speed` | 测试各 outbound 的延迟和下载速度 |
| `GET` | `/api/integrations/vpngate` | 返回 `aimili-vpngate` 与 `vpngate-native` 的脱敏集成状态 |
| `POST` | `/api/rules` | 新增或合并分流规则 |
| `DELETE` | `/api/rules/:index` | 删除指定规则 |
| `POST` | `/api/check` | 运行 sing-box 配置检查 |
| `POST` | `/api/restart` | 检查通过后重启 sing-box |
| `GET` | `/api/project` | 返回本文档的 JSON 包装数据 |
| `GET` | `/api/project.md` | 返回本文档 Markdown 原文 |
| `GET` | `/api/llm-context` | 返回给 LLM 使用的公开只读 JSON 项目上下文 |
| `GET` | `/api/llm-context.md` | 返回给 LLM 使用的公开只读 Markdown 项目上下文 |

示例：

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  http://127.0.0.1:3060/api/project

curl "http://127.0.0.1:3060/api/project.md?token=$ADMIN_TOKEN"
```

公网短 API 域名：

```bash
curl "https://fenliu-api.sysmeng.com/project.md?token=$ADMIN_TOKEN"
```

给另一个 LLM 的单链接说明入口，不需要 token：

```bash
https://fenliu-api.sysmeng.com/
```

短域名别名：

- `https://fenliu.sysmeng.com/`：管理 UI。
- `https://fenliu-api.sysmeng.com/`：LLM Markdown 说明。
- `https://fenliu-api.sysmeng.com/json`：LLM JSON 说明。
- `https://fenliu-api.sysmeng.com/state`：等同 `/api/state`。
- `https://fenliu-api.sysmeng.com/vpngate`：等同 `/api/integrations/vpngate`。

## 分流规则写入方式

新增规则使用：

```http
POST /api/rules
Content-Type: application/json
Authorization: Bearer <ADMIN_TOKEN>

{
  "matchType": "domain_suffix",
  "values": ["example.com"],
  "outbound": "aws-argo"
}
```

常见 `matchType`：

- `domain`
- `domain_suffix`
- `domain_keyword`
- `ip_cidr`

服务端会：

1. 规范化输入。
2. 检查 outbound 是否存在。
3. 从其他可编辑规则中移除重复值。
4. 合并到目标规则或插入新规则。
5. 写入 `/etc/s-box/sb.json`。
6. 运行 `/etc/s-box/sing-box check -c /etc/s-box/sb.json`。
7. 检查通过后重启 `sing-box.service`。

## 与 aimili-vpngate 的集成

服务器上安装了 `baoweise-bot/aimili-vpngate`：

- GitHub：`https://github.com/baoweise-bot/aimili-vpngate`
- 目录：`/opt/aimilivpn`
- 服务：`aimilivpn.service`
- 状态文件：`/opt/aimilivpn/vpngate_data/state.json`
- 节点缓存：`/opt/aimilivpn/vpngate_data/nodes.json`
- 本机代理：`127.0.0.1:7928`

`split-manager` 里的 `vpngate-native` outbound 指向这个本机代理：

```json
{
  "type": "socks",
  "tag": "vpngate-native",
  "server": "127.0.0.1",
  "server_port": 7928,
  "version": "5"
}
```

也就是说，分流规则把某个域名分到 `vpngate-native` 后，实际链路是：

```text
目标网站 -> sing-box route rule -> outbound vpngate-native -> 127.0.0.1:7928 -> aimili-vpngate 当前 OpenVPN 节点 -> VPNGate 原生 IP 出口
```

分流管理器不会转发 `aimili-vpngate` 的完整管理 API，也不会暴露它自己的 API token。`/api/integrations/vpngate` 只读取本地状态文件和节点缓存，返回脱敏摘要：服务状态、当前活动节点、代理出口 IP、节点统计、前若干个可用节点。

示例：

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" \
  "https://fenliu-api.sysmeng.com/vpngate?country=KR&status=available&limit=10"
```

支持参数：

- `limit`：返回节点数量，最多 100。
- `country` 或 `region`：按国家代码过滤，例如 `KR`、`JP`。
- `status`：按 `probe_status` 过滤，例如 `available`。
- `active=1`：只返回当前活动节点。

## 当前常见线路

线路来自 `/etc/s-box/sb.json` 的 `outbounds`。常见标签包括：

- `direct`
- `socks-out`
- `aws-argo`
- `mexico`
- `go-argo-domain`
- `freeyx-ws`
- `vpngate-native`
- `cloudflare-warp`
- `sese-veil-auto`

具体以 `/api/state` 或 `/etc/s-box/sb.json` 为准。

## 最近连接指标说明

最近连接表里的 `用时/首字` 不是节点 ping。

- `用时`：连接已经存在的时间，实时连接来自 Clash API 的连接开始时间。
- `首字`：日志或连接里可见的首个响应耗时，近似反映首包/首字节，而不是单纯 ICMP 延迟。
- `下载`：最近刷新区间内的下载速度；没有增量样本时会回退到平均速度。

因此，Karing 里的节点延迟、浏览器实际加载速度、分流管理器的 `首字`、系统 `ping` 可能不是同一个指标。

## 测速逻辑

`/api/speed` 会对每个 outbound 临时启动一个本地 mixed 入站，通过该出站访问测试 URL。

默认环境变量：

- 延迟 URL：`SPEED_TEST_LATENCY_URL=https://www.gstatic.com/generate_204`
- 下载 URL：`SPEED_TEST_DOWNLOAD_URL=https://speed.cloudflare.com/__down?bytes=1048576`
- 超时：`SPEED_TEST_TIMEOUT_MS=20000`
- 缓存：`SPEED_TEST_CACHE_MS=120000`

这个测试更接近“经节点访问外部测试 URL 的耗时”，不是节点入口 TCP 延迟。

## 与订阅管理器的边界

`split-manager` 管理服务器端 sing-box 分流，不直接生成订阅。

订阅管理器是另一个服务：

- 目录：`/opt/sub-manager`
- 服务：`sub-manager.service`
- 订阅源文件：`/opt/sub-manager/nodes.json`
- 订阅地址：`https://sysmeng.com/yisal/dingyue`

如果要新增一个客户端可见节点，应修改 `/opt/sub-manager/nodes.json` 或订阅管理器 API；如果只想让服务器端某个域名走指定线路，应通过本项目修改 `/etc/s-box/sb.json` 的 route rules。

## 运维命令

检查服务：

```bash
systemctl is-active split-manager sing-box cloudflared-oracle sub-manager
```

查看日志：

```bash
journalctl -u split-manager --no-pager -n 100
journalctl -u sing-box --no-pager -n 100
```

检查 sing-box 配置：

```bash
/etc/s-box/sing-box check -c /etc/s-box/sb.json
```

重启服务：

```bash
systemctl restart split-manager
systemctl restart sing-box
```

本机验证：

```bash
curl -sS http://127.0.0.1:3060/
curl -sS http://127.0.0.1:3060/api/vps?token="$ADMIN_TOKEN"
```

## 安全约束

- 不应在文档、日志或 API 响应里写出 `ADMIN_TOKEN`。
- 修改 `/etc/s-box/sb.json` 前必须备份。
- 修改后必须先运行 `sing-box check`。
- 重启 `sing-box`、`cloudflared`、`warp-svc` 这类网络相关服务时，SSH 可能短暂断开；断开后应重新连接并检查服务状态。
- 不要把手机或本地 Karing 配置作为默认修改范围，除非用户明确要求。

## 最近关键状态

- AdGuardHome 已从 KR 上删除，sing-box DNS 恢复默认。
- WARP 以代理模式运行，`warp-svc` 监听 `127.0.0.1:40000`，对应出站 `cloudflare-warp`。
- `cloudflare-warp` 已作为可选线路进入服务器端分流配置，也有对应订阅节点。
- `PROJECT.md` 由本项目鉴权 API 暴露，供后续自动化、脚本或其他工具读取。
- `LLM_CONTEXT.md` 由公开只读 API 暴露，适合直接丢给另一个 LLM 作为项目说明入口。
