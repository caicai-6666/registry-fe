# 用户需求反馈

用户需求反馈沿用 `contract-service-fe` 的造型与交互结构，复用顶部栏信箱入口和信箱弹窗的“意见反馈”标签，接入注册中心后端的反馈通道探活、提交、个人历史列表、已读确认和鉴权截图接口。

---

## 入口与未读角标

[`WorkspaceLayout.vue`](../../src/layouts/WorkspaceLayout.vue) 在工作台挂载后静默调用 `GET /knowledge-accumulation/registry/api/feedbacks?limit=1&offset=0` 获取 `unread_count`（开发路径自动加 `/dev`）。存在未读处理结果时，右上角信箱圆形按钮和弹窗内的“意见反馈”标签均显示红色数字角标（超过 99 显示 `99+`）；探测失败不阻塞工作台加载。打开或操作意见反馈更新已读数与列表后，实时同步顶部入口角标。

---

## 面板布局与核心流程

[`FeedbackPanel.vue`](../../src/components/FeedbackPanel.vue) 在 [`ReviewHistoryDialog.vue`](../../src/components/ReviewHistoryDialog.vue) 中通过 `<KeepAlive include="FeedbackPanel">` 缓存，采用左右两栏布局；非发起反馈编辑态下读取或刷新列表时，在双栏上方统一居中展示单个转圈 loading 遮罩，发起反馈编辑态仅在左栏空列表加载时单独转圈（不遮挡右侧表单），单张截图加载与空状态复用 [`CenteredLoading.vue`](../../src/components/CenteredLoading.vue) 和 [`EmptyState.vue`](../../src/components/EmptyState.vue)：

1. **通道探活与入口按钮（左栏顶部）：** 调用 `GET /feedbacks/channel-status` 确认通道开启状态及当前批次是否已提交，分别呈现加载 shimmer、“＋ 发起反馈”、“本批次已提交 · 查看”／“当前批次已提交反馈”、“当前反馈通道未开启”或“通道查询失败 · 点击重试”。
2. **个人反馈列表（左栏）：** 按提交时间倒序分页读取（每页 50 条，支持“加载更多”），展示反馈类别（缺陷反馈／功能建议／数据问题）、未读红点、两行描述摘要、提交时间、截图数及结果状态（等待处理／已解决／已驳回／已延期）。
3. **发起意见反馈（右栏表单）：** 自动带入当前路由页面标题与路径，支持类别单选、必填问题描述（最多 2000 字）、选填建议方案（最多 2000 字）以及最多 5 张 `png`/`jpg`/`jpeg`/`webp` 截图（单张 ≤ 10 MiB，支持文件选择和表单内直接粘贴）。无截图时使用 `application/json`，含截图时使用 `multipart/form-data`，提交按钮采用 3 秒超时的橙色二次确认并附带幂等 `request_id`。提交、通道重查、加载更多及已读操作结果统一通过弹窗顶部的内嵌 `OperationToast` 反馈，不在布局中新增结果文案；401／403 仍走统一鉴权回退入口。
4. **反馈详情与截图预览（右栏详情）：** 展示处理结果卡片、反馈正文、建议方案及来源页面／批次／编号等元数据。选中未读记录时自动调用 `POST /feedbacks/{feedback_id}/read` 标记已读；失败时保留“标记已读”按钮支持手动重试。截图通过 `GET /resource/feedbacks/{feedback_id}/files/{file_id}` 携带共享 Bearer 获取并在弹窗会话内使用 LRU Blob 缓存（上限 30 项 / 50 MiB），支持单张失败重试与点击放大遮罩预览；关闭弹窗或按 Escape 优先关闭图片遮罩，提交期间阻止误关弹窗。

模型校验与缓存工厂位于 [`feedback.js`](../../src/models/feedback.js)，剪贴板截图提取位于 [`clipboardFiles.js`](../../src/services/clipboardFiles.js)，接口调用位于 [`feedbackApi.js`](../../src/services/feedbackApi.js)；后端契约见[用户需求反馈 API](../../../registry-be/description/api/feedback.md)与[读取用户反馈截图](../../../registry-be/description/api/resource.md#读取用户反馈截图)。
