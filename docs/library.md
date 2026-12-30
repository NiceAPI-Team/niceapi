# 临时文档检索

适合在小批文本中查找原文。服务在本机按英文等词项、中日韩单字和相邻字对生成稀疏向量，用 TF-IDF 余弦相似度排序。长文本按自然断句切成最多 640 个字符的片段，分段保留部分重叠。仅匹配常见单字的多字查询会被过滤。相似度不代表内容可靠性。服务不调用外部嵌入或生成模型，不收费，不会把文档自动带入对话。

![资料库与原文片段](../brand/rust/library.png)

## 工作台

1. 管理员打开「项目与预算 → 项目安全」，开启「允许文档检索」。此项默认关闭，与允许批处理分别设置。仅无状态项目不能保存文档。
2. 用 Ctrl+K 或 ⌘K 搜索「文档检索」，也可从批处理页面进入。输入该项目的当前密钥。控制台只在当前页面内存中使用密钥，其他密钥和已轮换的旧密钥无法查看资料。
3. 创建资料库，上传 TXT、MD、CSV 或 TSV 的 UTF-8 文件。单份不超过 128 KiB。可从其他文件中加入同一密钥已上传的文档。每库最多 12 份、合计 512 KiB，每把密钥最多 8 个库。原始文件和批处理共用密钥总文件限额。
4. 查询后复制片段或文件 ID。「调用示例」可复制库 ID、完整地址和 cURL，示例不含密钥。打开资料库时请注意文件与资料库分别到期。移出或解散仅解除关联，删除文件会使其从所有库立即消失。

内容和文件名加密存储。上传时受项目的密钥与联系信息检查约束，脱敏后原文无法恢复。资料库创建 24 小时后到期，文件独立保留 1 至 24 小时，默认 24 小时。到期即不可访问，存储由清理任务回收。旧备份可能仍含加密内容。关闭功能不会提前擦除文件，必要时先删除。

## 命令行

参考 [Files](https://developers.openai.com/api/reference/resources/files/methods/create/)、[创建资料库](https://developers.openai.com/api/reference/resources/vector_stores/methods/create/)、[关联文件](https://developers.openai.com/api/reference/resources/vector_stores/subresources/files/methods/create/)和[检索](https://developers.openai.com/api/reference/resources/vector_stores/methods/search/)的接口形状。字段范围见 [OpenAPI](../gateway/openapi.json)。先设置 `NICEAPI_KEY`，以下命令使用 curl 和 jq。

```sh
base=http://127.0.0.1:4198/v1
auth="Authorization: Bearer $NICEAPI_KEY"
json='Content-Type: application/json'
file=$(curl -fsS "$base/files" -H "$auth" -F purpose=user_data -F file=@handbook.md | jq -er .id)
store=$(curl -fsS "$base/vector_stores" -H "$auth" -H "$json" -d '{"name":"手册"}' | jq -er .id)
curl -fsS "$base/vector_stores/$store/files" -H "$auth" -H "$json" \
  -d "$(jq -nc --arg id "$file" '{file_id:$id,attributes:{lang:"zh"}}')"
curl -fsS "$base/vector_stores/$store/search" -H "$auth" -H "$json" \
  -d '{"query":"退款流程","filters":{"type":"eq","key":"lang","value":"zh"},"max_num_results":5}'
```

- 文件用途支持 `user_data` 与 `assistants`。批处理输入和结果不能参与文档检索。`GET /v1/files/{id}/content` 返回受保护文本。支持单独列出、读取、删除文件和资料库。
- 创建时可传 `file_ids`，也可逐份关联。检索支持 1 至 4 条查询，每条最多 1024 字节，返回 1 至 50 个片段。可传 `ranking_options.score_threshold` 与属性比较 `eq / ne / gt / gte / lt / lte / in / nin`，支持有限层级的 `and / or`。每分钟每密钥 30 次、每项目 120 次，每进程同时最多 2 个检索。
- 不解析 PDF、办公文档、音视频，不启动嵌入服务，不代管完整 Assistants 会话。该接口只提供短期资料集合和本地检索，不支持查询改写或外部排序模型。
