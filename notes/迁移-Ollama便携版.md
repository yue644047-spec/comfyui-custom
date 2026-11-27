---
project: 导演台
workspace: D:\app\comfyui
date: 2026-11-12
topic: 迁移包缺 Ollama 便携版
---

# 迁移包缺 Ollama 便携版

## 结论

Ollama 官方没有「便携版」下载，但 Windows 安装目录本身就是可搬运的：`ollama.exe` + 同目录
`lib\ollama\` 推理后端，拷到任何位置直接跑，不依赖安装器、注册表、管理员权限。
已在项目内做好：`D:\app\comfyui\ollama-portable\`（版本 0.40.15，程序本体 3.0 GB）。

## 做了什么

1. **拆出便携目录**：`ollama-portable\ollama\` 放 `ollama.exe` 和 `lib\ollama\`；
   删掉托盘程序、卸载器、快捷方式，只留运行必需。`lib\ollama\rocm_v7_1`（AMD，990 MB）
   可选删除，NVIDIA 机器用不到。
2. **修 `启动全部.bat` 的坑**：原逻辑只要便携目录存在，就把 `OLLAMA_MODELS` 指到树内
   `ollama-portable\models`，该目录不存在时 Ollama 读到空模型库，模型列表全空且不报错。
   现在的取值顺序：环境变量 `OLLAMA_MODELS` → 树内 `ollama-portable\models` → `E:\fromD\model`
   → `%USERPROFILE%\.ollama\models`。
3. **修 `make_package.ps1`**：排除 `ollama-portable\models`，模型（37.5 GB）单独成包，
   迁移包只带程序本体。

## 验证记录

在本机用 11435 端口、`OLLAMA_MODELS=E:\fromD\model` 实测：

| 项 | 结果 |
| --- | --- |
| `/api/version` | 0.40.15 |
| `ollama list` | 8 个模型全部列出 |
| bge-m3 embedding | 正常，1024 维 |
| qwen3:4b 生成 | 正常 |
| 推理子进程 | `llama-server.exe` + 14 个 DLL 全部从 `ollama-portable\ollama\lib\ollama\` 加载 |

## 目标机怎么用

拷 `ollama-portable\` 到目标机 `D:\app\comfyui\`，模型库（含 `blobs\`、`manifests\`）拷到
`ollama-portable\models\`，跑 `启动全部.bat` 即可。

注意：目标机若装过 Ollama 且占着 11434，启动脚本会优先认为「已在运行」而不启便携版。
想让便携版接管，先退出安装版。

## 打包（2026-11-12）

- `migration\ollama-portable_20261112.zip`（1.8 GB，774 项）：便携 Ollama 程序本体，不含模型。
- `migration\update_20261112_code.zip`（81 KB，9 项）：启动脚本、打包脚本、本文档、工作流与项目存档更新。

模型不进包：目标机把 `blobs\`、`manifests\` 拷到 `ollama-portable\models\`，或另设 `OLLAMA_MODELS` 指向放模型的位置。
