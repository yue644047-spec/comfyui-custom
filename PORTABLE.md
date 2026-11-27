# ComfyUI + MiniMax H3 离线便携包（内网版）

本目录是完整自包含的便携安装：内置 Python 环境（`python_embeded\`，torch 2.11+cu130）、
全部模型、导演台（web/app.py）、Neo4j 角色图服务与 JDK21。**不依赖 conda，不需要联网。**

## 目标机器要求
- Windows 10/11 x64
- NVIDIA RTX 40 / 50 系列（16GB 显存及以上体验最佳），驱动 ≥ 580（包里已带 610.88 安装包）
- 安装路径固定为 `D:\app\comfyui`（Neo4j 配置按此路径生成）
- D 盘可用空间 ≥ 130GB（模型 110GB + 环境 9GB + Neo4j 数据 2GB）

## 启动与停止
- 启动全部：双击 `启动全部.bat` → 依次启动 Neo4j(7688)、ComfyUI(8188)、导播台(9081)
- 停止全部：双击 `停止全部.bat`
- 环境自检：双击 `验证.bat`

## 目录结构
| 路径 | 说明 |
|---|---|
| `python_embeded/` | 内置 Python 3.10 + torch 2.11 cu130 + 全部依赖 |
| `models/` | MiniMax H3 + Wan2.2 全套模型（约 110GB） |
| `web/` | 导播台前后端（9081），字幕字体已内置 `web/fonts/simhei.ttf` |
| `custom_nodes/` | ComfyUI-KJNodes、ComfyUI-MiniMax-H3-Turbo、ComfyUI-MiniMaxH3-Director |
| `neo4j-comfyui/` | Neo4j 2026.06 + JDK21 + 角色图数据（bolt 7688） |

## 日志
- ComfyUI：`comfyui.log`；导播台：`director.log`；Neo4j：`neo4j-comfyui/logs/`

## 注意
- AI 写剧本（DeepSeek）与素材打标签（Qwen-VL）需要外网 API，内网不可用；其余功能全部本地。
- 若不需要角色图，跳过 Neo4j（`启动全部.bat` 会自动跳过服务安装，console 模式也能用）。
  可用 `安装Neo4j服务.bat`（管理员）把 Neo4j 注册为开机自启服务 `neo4j-comfyui`。
