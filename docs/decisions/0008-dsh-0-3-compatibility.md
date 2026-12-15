# 0008 跟随 DSH 0.3.0-rc.2，放弃 DSH 0.2.x 兼容

Status: accepted
Date: 2026-12-15

## 背景

`dsh-simple-cursor` 1.0.0 面向 DSH `>=0.2.2-rc.4 <0.3.0` 与 Node.js `>=22.13`。DSH 0.3.0-rc.2 调整了运行时与宿主接口：

- Node.js 最低要求提升至 `^24.22.3 || >=26.13.1`。
- `normalizeApiKey` 从 `@deepseek-ai/dsh-llm` 迁出至 `@deepseek-ai/dsh-credentials`。
- 系统提示词改为以 `system/message` 按章节增量下发（通过 `source.sections`、`source.reset` / `complete` 及替换、退役通知块组织），不再每轮发送单一整段提示词。
- 依赖基线推进到 `@deepseek-ai/schemastery` 3.20.0 与 0.3.0-rc.2 系列 peer 包。

`1.0.0` 已通过 `v1.0.0` 标签与 Release 归档，仍停留在 DSH 0.2.x 的环境可以继续使用该版本。如果在同一主版本内双版本兼容，插件需要按宿主版本分支导入、维护两套系统消息语义并覆盖双版本宿主矩阵；考虑到插件面向本机单用户环境，维护成本高于收益。

## 决策

- 主版本升至 **2.0.0**，`engines.dsh` 设为 `^0.3.0-rc.2`，`engines.node` 设为 `^24.22.3 || >=26.13.1`（CI 同步调整为 `^24.22.3`），不再提供 DSH 0.2.x 兼容分支。
- `adapter.js` 从 `@deepseek-ai/dsh-credentials` 导入 `normalizeApiKey` 并将其列为 peer 依赖（`^0.3.0-rc.2`），`@deepseek-ai/dsh-llm` 同步收紧至 `^0.3.0-rc.2`，`@deepseek-ai/schemastery` 升至 `3.20.0`。
- 按 DSH 0.3 的章节更新语义渲染和续接系统消息：
  - `transcript.js` 按消息顺序渲染所有仍存活的 `system` 消息，将每条消息内的非空文本块去首尾空白后以空行连接置于 `System:` 下，保留章节正文与替换/退役通知。
  - 续接判定沿用前缀指纹策略：常规追加的系统更新在前缀不变时走 `follow-up` 增量发送；压缩重建系统头或改写历史时走 `fresh`；若系统更新与待决工具结果同批到达，回退到 `fresh` 重建完整转录，避免在不完整的指令状态下恢复挂起的运行。

## 影响

- 2.0.0 及后续版本仅支持 DSH 0.3.x；停留在 DSH 0.2.x 的部署固定使用 `v1.0.0`。
- 后续跟随 DSH 小版本或大版本演进时，需核对 `LlmAdapter` / `LlmError`、`normalizeApiKey` 导出位置、`ctx.credentials`、`connection.fetch.register`、`settings.section` 与 `system/message` 约定，并在本目录补充新决策。

## 备选方案

- **同时兼容 DSH 0.2.x 与 0.3.x**：需要维护条件导入、双套系统提示词语义与双宿主测试矩阵，对离线单测与本机维护而言得不偿失，放弃。
- **停留在 DSH 0.2.x，不跟进 0.3**：无法在当前 DSH 0.3 环境中加载运行，放弃。
- **在插件内复制 `normalizeApiKey` 校验逻辑**：可省去新 peer 依赖，但会与宿主凭据规则脱节，违背凭据校验归宿主的边界，放弃。
