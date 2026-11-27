# Studio v2（仅后端）

Studio v2 的前端页面已删除，只保留 `/api/v2` 后端接口。需要时直接运行：

```bat
python_embeded\python.exe -s web\studio_server.py
```

接口监听 `http://127.0.0.1:9082/api/v2/`，不再提供 `/studio` 页面。

完整架构、格式边界和配置见 `docs/系统架构-v2.md`。运行数据默认保存在 `web/studio_data/`，该目录已加入忽略列表。
