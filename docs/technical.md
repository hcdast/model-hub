# 技术文档

架构、模块与数据结构、任务生命周期、队列与回调、监控以及配置部署。源码与运行配置是接口和环境事实的最终依据，文中的类型与流程片段用于解释技术合同。

[返回文档索引](README.md)

## 阅读导航

- [系统架构与执行机制](#architecture)
- [短剧技术实现文档（当前工作室）](#drama-studio-implementation)
- [平台发布中心配置与接口](#social-publishing)
- [模块与数据结构](#structures)
- [配置、部署与数据库迁移](#deployment)
- [模块权限、菜单与审计](#module-registry)

<a id="drama-studio-implementation"></a>

## 短剧技术实现文档

**分析日期：2026-11-26。基线：HEAD `0c425f4` 加当前工作区已暂存、未暂存和新增源码。** 本章按实际路由和调用链分析，不代表这些工作区变更已提交、部署或完成真实供应商验收。面向研发、测试及运维；用户操作见[短剧用户使用文档](interaction.md#drama-studio-user-guide)。

本章导航：[范围](#studio-tech-scope) · [架构](#studio-tech-architecture) · [数据与约束](#studio-tech-data) · [关键流程](#studio-tech-flows) · [接口](#studio-tech-api) · [合成](#studio-tech-render) · [部署与排障](#studio-tech-operations) · [验证及问题](#studio-tech-verification)。

<a id="studio-tech-scope"></a>

### 1. 当前功能与新旧边界

当前 `/create` 由 `StudioHome` 承载，`/short-dramas/:id` 由 `StudioWorkspace` 承载。核心接口是 `/v1/drama-studio`，核心数据在 `drama_studio_projects` 和 `drama_studio_records`。项目创建不迁移旧 `plan`，也不复用旧五步阶段状态。

| 能力 | 当前实现 | 关键边界 |
| --- | --- | --- |
| 导入剧本 | 粘贴、UTF-8 TXT/Markdown、格式提取、AI 精细拆解、制作清单确认 | 格式提取免费；AI 拆解先报价确认；原文保留 |
| 灵感创作 | 文本模型生成完整剧本，返回首页编辑后再解析 | 文本草稿成功不代表已建立工程或生成媒体 |
| 直接画布 | 建立含第 1 集的空工程，先建资产和镜头，后补剧本 | 目标集数是创作设置，不会自动建立对应数量空集 |
| 多集制作 | 切换/增加剧集；角色、场景、道具共享；镜头和混音按集 | 同名同类型资产复用，不能依名称认定不同人物应合并 |
| 四阶段工作区 | 角色与场景、分镜、试拍与制作、成片 | 阶段是前端导航，不是必须逐级推进的数据库状态机 |
| 三种视图 | 自由画布、制作列表、时间线 | 共用工程；画布位置和隐藏状态不改变播放顺序 |
| 素材制作 | 图片、视频、配音、音乐、文字；生成及上传均保留候选 | 只有显式选用的成功候选才成为当前素材 |
| 动态对白 | 本镜已选配音驱动视频、保留同步视频原声、记录配音版本 | 仅支持明确声明音频输入的模型通道，不承诺自动口型质量 |
| Agent | 精确定位、确定指令快捷计划、文本模型规划、预览后应用 | 仅允许既有目标上的白名单命令；生成需要另行报价确认 |
| 交付 | 正式动态 MP4、分镜预览 MP4、分镜 JSON、独立 SRT | 正式成片有动作/口型复核和动态时长检查；字幕不烧录 |
| 工程恢复 | revision 冲突保护、文本会话草稿、原请求核实、媒体重读 | 会话草稿不是跨设备备份；恢复旧请求与创建新任务不同 |

旧 `src/short-drama` 仍由 `WorkflowModule` 注册控制器、数据模型和合成服务，也为新版提供安全下载及媒体识别等公共能力。旧项目预算、角色绑定音色、三视图专用流程、阶段模板、高级流程回传、模板投稿等逻辑不能直接视为新版工作室能力。新版没有项目删除、资产删除、团队共享、任意多轨精剪或旧工程迁移接口。

发现页仍可浏览短剧模板；采用模板的当前实现是把角色和镜头描述转为文本，暂存到首页并进入导入流程，不是复制旧工程、模型配置或选片。新版成片视图没有直接发布到平台按钮；如需发布，应在独立发布中心选择已保存素材。该边界见 [模板采用 Hook](../portal/src/hooks/useDramaTemplateCopy.ts)、[成片界面](../portal/src/components/Studio/StudioProduction.tsx) 和 [模块注册](../src/workflow/workflow.module.ts)。

<a id="studio-tech-architecture"></a>

### 2. 架构、组件与依赖

```mermaid
flowchart TD
  UI[StudioHome / StudioWorkspace] --> API[StudioController\nBearer + PortalJwtGuard]
  API --> SVC[StudioService\n工程与记录编排]
  SVC --> DOMAIN[纯域函数\n命令、版本、引用、指纹]
  SVC --> DB[(MongoDB\nprojects / records)]
  SVC --> GW[StudioGateway\n目录、权限、参数、价格]
  GW --> REF[StudioReferenceService\n图片适配 / 驱动音频对齐]
  GW --> TASK[TaskService\n幂等、预留、任务队列]
  TASK --> PROVIDER[平台供应商执行及状态同步]
  TASK --> BILL[网页执行钱包 / BillingAdapter]
  API --> RENDER[StudioRenderService]
  RENDER --> REDIS[(Bull drama-studio-render)]
  REDIS --> FFMPEG[合成消费者\nFFmpeg / FFprobe]
  FFMPEG --> STORAGE[WorkflowAssetService\n素材记录与对象存储]
  REF --> STORAGE
```

| 源码入口 | 职责 |
| --- | --- |
| [studio.types.ts](../src/drama-studio/studio.types.ts) | 无运行环境依赖的共享 TypeScript 线协议；前端直接引用 |
| [studio.controller.ts](../src/drama-studio/studio.controller.ts) / [studio.guard.ts](../src/drama-studio/studio.guard.ts) | DTO、文件接收、显式 Bearer、门户登录校验、业务响应 |
| [studio.domain.ts](../src/drama-studio/studio.domain.ts) | 工程初始化、命令 reducer、容量、引用校验、依赖复核、语义/节点指纹 |
| [studio.parser.ts](../src/drama-studio/studio.parser.ts) / [studio-script-format.ts](../src/drama-studio/studio-script-format.ts) | 格式识别、本地解析、AI 提示和结构校验、原文保留 |
| [studio.agent.ts](../src/drama-studio/studio.agent.ts) | 数字/中文镜头地址、快捷指令、模型规划协议、计划校验 |
| [studio.service.ts](../src/drama-studio/studio.service.ts) | Mongo 持久化、CAS、报价、提交恢复、候选同步和采用、Agent 应用 |
| [studio.gateway.ts](../src/drama-studio/studio.gateway.ts) | 动态模型目录、账号权限、供应商认证、参数映射、报价冻结、TaskService 适配 |
| [studio-reference.service.ts](../src/drama-studio/studio-reference.service.ts) | 原图不变的参考图缩放/压缩、音频补静音、适配缓存 |
| [studio-quality.ts](../src/drama-studio/studio-quality.ts) | 声音模式推断、表演复核指纹、正式成片前置检查 |
| [studio.render.ts](../src/drama-studio/studio.render.ts) | 导出快照、Bull 作业、顺序合成、混音、SRT、失败阶段 |
| [studio-media-tools.ts](../src/drama-studio/studio-media-tools.ts) / [studio-media-cache.ts](../src/drama-studio/studio-media-cache.ts) | 媒体工具路径、按 owner 隔离的合成素材 LRU |
| [useStudioProject.ts](../portal/src/hooks/useStudioProject.ts) | 前端单一工程状态、编辑互斥、轮询、旧响应抑制、失败刷新 |
| [Studio 组件目录](../portal/src/components/Studio/) / [studio-api.ts](../portal/src/services/studio-api.ts) | 首页、画布、属性/候选、剧本、Agent、生产/交付及 REST 客户端 |

后端采用 NestJS、Mongoose、Bull/Redis；前端采用 React、Ant Design、React Flow、React Router。生成和资金通过既有平台服务执行，不在工作室内直接调用供应商 API 或维护独立钱包。

<a id="studio-tech-data"></a>

### 3. 数据模型、关系与容量

#### 3.1 集合与索引

`drama_studio_projects` 保存 `{ id, ownerId, revision, data, appliedPlans, createdAt, updatedAt }`。`id` 唯一，`ownerId` 有索引，复合索引为 `{ ownerId: 1, updatedAt: -1 }`。顶层 `revision` 用于 CAS，`data.revision` 随保存同步递增；`appliedPlans` 记录已执行计划 ID。

`drama_studio_records` 保存 `{ id, ownerId, kind, projectId?, status, data, billingKey?, leaseUntil?, createdAt, updatedAt }`。`id` 唯一，`ownerId`、`projectId` 有索引，复合索引为 `{ ownerId: 1, projectId: 1, kind: 1 }`。`kind` 为 `draft / quote / candidate / agent / export`。`billingKey` 默认 `select: false`，服务只按专门 View 返回安全字段。当前没有 TTL 索引，报价/计划的过期是执行校验，不会自动清除历史记录。

#### 3.2 工程文档

| 对象 | 主要字段及语义 |
| --- | --- |
| `StudioProject` | `id/title/revision`、`settings`、`episodes[]`、`nodes[]`、`shots[]`、`layout`、`hidden[]`、创建/更新时间 |
| `StudioSettings` | `genre/style/ratio/episodeCount`；默认“悬疑 / 电影写实 / 9:16 / 1” |
| `StudioEpisode` | `id/title`、`script`、`mix`；集 ID 是引用依据，集序号只用于显示和地址解析 |
| `StudioScript` | `text/revision/parsedRevision/versions[]`；历史记录包含旧版本号、原文和保存时间 |
| `StudioMix` | `voiceVolume/originalVolume/musicVolume/musicNodeId?`；默认 100/100/20，单位百分比 |
| `StudioNode` | `id/type/name/description/episodeId?/shotId?/refs[]/selectedCandidateId?/version/needsReview` |
| `StudioShot` | `id/episodeId/title/description/dialogue/speaker/duration/order/sourceLine?/scriptRevision/needsReview`，以及 `imageNodeId/videoNodeId/voiceNodeId` |
| 镜头生产字段 | `speechMode=dialogue/voiceover/silent`、`visualMode=motion/still`、`audioSource=voice/video`、`performanceReview?` |
| `layout/hidden` | 节点几何位置与画布隐藏 ID；隐藏不删除，不影响镜头 `order` |

角色 `character`、场景 `scene`、道具 `prop` 创建为全剧资产，没有 `episodeId`；画面 `image`、视频 `video`、配音 `voice`、音乐音效 `audio`、文字 `text` 通常属于某集。新增镜头同时创建画面/视频/配音三节点，视频默认引用画面为 `first-frame`。自由图片/视频可创建镜头，或绑定本集尚未选用对应素材的已有镜头。

引用采用 `{ nodeId, purpose }`，用途为 `identity / space / composition / first-frame / voice / prop`。禁止自引用、递归环、重复引用同节点及跨集镜头素材引用。角色身份需指向角色、空间需指向场景、首帧需指向画面。域层允许声音引用到角色或配音，但当前实际视频报价要求 `voice` 用途指向已选用并复核的配音节点；没有任意角色声音克隆映射。

#### 3.3 候选及私有记录

候选 View 包括 `id/projectId/nodeId/status/url?/text?/error?/taskId?/inputFingerprint/createdAt/audioBinding?`。`audioBinding={nodeId,candidateId}` 固定驱动视频所用配音版本。私有 `data` 还保留报价 ID、模型快照、媒体类型、上传素材 ID 等。

报价私有记录保存冻结模型、每项候选 ID/输入/费用/节点指纹、引用说明、模式和过期时间。Agent 私有记录保存冻结上下文或完整计划。导出记录保存冻结的 `snapshot`、`srt/progress/url/error/assetId`，不会因后续编辑自动改变历史成片。

#### 3.4 当前硬限制

| 项目 | 当前限制 | 来源/说明 |
| --- | --- | --- |
| 工程名称 / 题材 / 风格 | 120 / 80 / 2000 字符 | 创作设置与 reducer |
| 导入原文 | 1–300000 字符；首页文本文件不超过 2 MiB | TXT/Markdown，UTF-8；不是 DOCX/PDF 导入 |
| 灵感 / Agent 输入 | 1–12000 字符 | `analysis` 文本拆解允许 300000 字符 |
| 工程容量 | 最多 100 集、1500 节点、500 镜头、JSON 12 MiB | 三节点/镜头还会占用节点额度，不能独立用满所有上限 |
| 单镜目标时长 | 1–120 秒 | 新增默认 5 秒；模型可用时长还受参数契约限制 |
| 本地解析单集资产 | 角色、场景、道具各最多 100 项 | AI 返回各类资产数组同样最多 100 项 |
| 引用 / 手工命令 | 每节点最多 20 引用；每请求 1–80 命令 | 一次 reducer 校验成功才保存 |
| 普通生成 / Agent 计划 | 同类型节点 1–12 项；计划最多 50 命令、12 生成目标 | 工具栏视频快捷批次最多 4 镜 |
| 文本历史 | 每集保留最近 5 个旧原文版本 | 无整个工程版本回滚接口 |
| 素材上传 | multipart 拦截 60 MiB；公共服务媒体实际最大 20 MiB、文本 1 MiB | 新版调用默认 `assets.upload`；必须按更小的有效限制使用 |
| 单次导出 | 本集 1–120 镜头、总时长不超过 1800 秒 | 工程能保存更多镜头，不代表一集可全部导出 |
| 导出资源 | 累计读取素材最多 512 MiB；成片最多 200 MiB | 缓存命中仍计入本次素材量 |
| 查询返回 | 工程最近 100；候选最近 2000；导出全工程最近 20 | 未提供分页；前端再按集筛导出 |

HTTP JSON 请求上限另为 10 MB；网关、模型参数、存储和内存限制也会生效，工程 12 MiB 上限不是任意单次请求均可达到的承诺。

<a id="studio-tech-flows"></a>

### 4. 核心流程与一致性机制

#### 4.1 剧本、拆解与工程创建

1. 首页识别 `screenplay/prose`。出现人物/场景等字段、标准场次头或足够规范的对白行时按剧本处理；小说/散文默认建议并开启 AI 精细拆解，用户可以关闭。
2. 免费 `POST /drafts` 调用 `parseScript`，按集标题切分；提取人物、场景、道具、音效/音乐参考、单人对白和原文行号。引号内不按句号任意断开。小说的格式解析仅是原文片段，不伪装为语义分镜。
3. AI 拆解走 `text-quotes(mode=analysis)`，提示词要求返回结构化 JSON；校验集数、资产定义、说话人/场景引用、镜头时长和原文行号。导入原文由服务保存，不接受模型用改写文本替换原文。
4. `【篇外…` 或 `[参考开始]` 后内容保存在原文中，但不进入拍摄片段和 AI 拆解正文。
5. 用户确认清单后，草稿中预先分配的 `projectId` 创建工程。唯一索引与重复键处理保证重复确认/并发确认返回同一工程。
6. 灵感模式先生成可编辑剧本，随后进入导入；画布模式直接创建空工程。即使 `episodeCount=10`，空工程仍先只有第 1 集。

已有工程的剧本先通过 `script.save` 保存，校验工程 revision 和原文 `scriptRevision`，旧原文进入最多五项历史。保存只标记关联镜头及媒体待复核，不自动修改镜头文本。单集“解析为制作清单”只适用于尚无镜头的一集；草稿原文必须与当前保存原文完全一致，且只包含一集，避免覆盖已制作内容。

#### 4.2 命令、并发与版本

所有手工编辑和 Agent 修改最终进入 `applyCommands`。reducer 对工程深拷贝，验证命令与关系后返回结果；`persist` 使用 `{ownerId,id,revision:expectedRevision}` 条件更新，成功才递增版本，失败返回并发冲突。API DTO 禁止额外顶层字段；命令类型及字段内容另由域逻辑验证，不应认为 TypeScript 类型本身提供运行时校验。

前端 `useStudioProject` 在当前页面内互斥执行写操作，轮询每 3.5 秒刷新，丢弃比当前 revision 更旧的响应；失败后尝试刷新并保留原错误。多窗口仍由服务端 CAS 防止覆盖，不提供冲突自动合并。

| 变化 | 当前传播行为 |
| --- | --- |
| 节点名称/描述/引用变化 | 节点版本递增，自身及递归依赖节点/关联镜头标记待复核 |
| 项目设置变化 | 全部节点版本递增并待复核，全部镜头待复核 |
| 剧本保存 | 本集镜头及对应画面/视频/配音待复核；已选素材保留 |
| 镜头内容变化 | 对应媒体节点及镜头待复核；仅制作模式字段变化时主要失效视频 |
| 选用新候选 | 当前选择更新，节点版本递增，下游递归待复核 |
| 移动/隐藏节点 | 工程 revision 可变，语义指纹不变，播放顺序不变 |
| `review.accept` | 清除指定标记；镜头记录当前剧本 revision，不自动重新生成 |

`semanticFingerprint` 排除 `layout/hidden/revision/updatedAt`，用于保守冻结整个 Agent 工程上下文。`nodeFingerprint` 包括目标内容、镜头内容、设置、递归上游描述/版本/选用候选；不把镜头排序和复核标记作为生成语义。表演复核另有 `performanceFingerprint`，绑定目标镜头制作方式及三节点版本/选片。

#### 4.3 模型目录与输入适配

模型读取实时 Mongo 配置，按账号策略过滤；禁用模型不返回。目录显示已注册适配器、供应商启停和可用认证账号检查结果，缺配置时保留不可用原因。报价/提交重新做权限与运行配置检查，不能凭前端可见就绕过服务端限制。

| 节点类型 | 支持模型类型 |
| --- | --- |
| 角色、场景、道具、画面 | `textToImage / imageToImage` |
| 视频 | `imageToVideo / textToVideo` |
| 配音 / 音乐音效 / 文字 | `tts / music / textGenerate` |

输入组装顺序为配置默认值 → 用户声明且未隐藏的参数 → 服务生成的 prompt/text、画幅、时长和真实参考。未知参数、隐藏参数和原型相关键被拒绝。TTS 优先写 `text`；模型声明 `aspect_ratio` 时写入项目画幅。声明数值枚举 `duration` 时优先选择不短于目标的最小可用值，再按统一参数规则校验。

图片参考只接受已成功、已选用的图片候选，字段映射为复数 `images/image_urls/reference_images` 或单数 `image/image_url/start_image/first_frame_image`。单图模型不能静默丢弃多参考。约束要求缩小图片时生成等比副本，不裁剪、不放大、不替换工程原图；大体积不透明图片可在允许 JPEG 时转存，透明图片保留透明。适配缓存按 owner、URL、约束区分，最多 64 项、10 分钟。

配音驱动仅针对视频，要求唯一声音引用、已选用且已复核的配音。支持 `audio_url/audios/driving_audio` 中显式 `media.kind=audio` 的字符串/数组参数；必须接受 WAV，且不能关闭声音生成。服务将音频补静音到生成目标时长，输出 48 kHz 单声道 WAV，不加速、不切掉语音；源配音超出目标时长 0.05 秒以上会拒绝。适配文件最多 15 MiB，还需满足模型约束。最终候选记录 `audioBinding`。

#### 4.4 报价、计费及提交恢复

```mermaid
sequenceDiagram
  participant U as 用户
  participant S as StudioService
  participant G as StudioGateway
  participant T as TaskService
  U->>S: 请求同类型节点报价
  S->>G: 权限、参考、参数、价格校验
  G-->>S: 冻结模型、实际输入、各项费用
  S-->>U: 5分钟有效报价
  U->>S: 确认原报价ID
  S->>S: 校验指纹并获取120秒提交租约
  S->>G: 获取网页执行计费身份
  loop 每个候选
    S->>T: studio:报价ID:候选ID + 授权费用
    T-->>S: 稳定taskId
    S->>S: 持久化候选与taskId
  end
  S-->>U: candidateIds
  U->>S: 轮询工程或报价
  S->>T: 查询平台任务状态
  S-->>U: 候选终态与结果
  U->>S: 显式选用candidateId
```

报价有效期 5 分钟；冻结 `model_id/model_type/provider/revision/params/params_rules/pricing/unit_price_map/output_schema` 等配置指纹和每项输入。未开始提交的报价在过期、价格/模型配置变化、节点或引用变化后拒绝确认。仅移动画布不会使报价过期。

**当前新版调用传入 `{ reserveEstimate: true, maxCharge: item.cost }`。** 账户按估算预留，`BillingAdapter` 计算实际用量费用后以该 `maxCharge` 封顶；不是旧文档描述的普通短剧“无单次封顶”路径。仅查看报价不创建模型任务；实际确认通过 `ensureExecutionBillingKey` 绑定网页执行钱包，无需用户先建立开发者 API Key。工作室没有旧版 `budgetLimit/budgetHolds` 项目预算接口。

报价状态为 `quoted → submitting → complete`；这里 `complete` 表示提交编排结束，不表示模型已经完成。明确提交前校验失败可进入 `failed`。每项候选先通过 upsert 固定 ID，再用稳定幂等键创建平台任务。未知响应保留可恢复请求，租约过期或失败释放后允许继续核实同一报价；已有 `taskId` 项会跳过。批次不是数据库全事务，前面已提交任务不会因后面失败自动回滚。

任务取消委托平台能力，供应商不支持取消已提交任务时可能被拒绝。取消/失败资金处理沿用平台任务和账单路径，不能用一次 HTTP 超时推定未扣款或自动创建替代请求。提交确认的 HTTP 超时为 180 秒，服务租约每项续至 120 秒，部署代理也应允许这一耗时。

#### 4.5 候选同步与采用

| 平台任务状态 | 候选状态 |
| --- | --- |
| 提交前创建 / 平台进行中 | `pending / running` |
| `SUCCESS` 且按输出契约提取到 URL 或文本 | `succeeded` |
| `SUCCESS` 但无可用输出、`FAILED`、`TIMEOUT` | `failed` |
| `CANCELLED` | `cancelled` |

查询工程和报价时按需同步活动候选；临时查询异常由 `Promise.allSettled` 隔离，不伪造生成失败。输出优先依据模型 `output_schema`，隐藏字段不向结果暴露，并兼容常见 result/output/data/choices/media 字段。候选错误使用稳定错误码生成安全提示，不直接透传可能含凭证的供应商错误正文。

采用要求候选归属当前账号、当前工程和目标节点，且已成功。输入指纹变旧时默认拒绝，只有显式 `acceptStale=true` 才选用旧设定结果并保留待复核。上传素材同样创建成功候选，不自动选用。新版生成结果主要保存供应商 URL，未见自动归档所有模型媒体的路径；所有权校验后的媒体重读能解决部分直连问题，但不能恢复已失效的供应商源文件。

#### 4.6 Agent 计划

先解析“第1集镜头2”等地址，支持部分中文数字及镜头范围，地址优先于名称和当前选中项。明确改台词、改时长、部分重拍指令可直接形成免费计划；其他要求保存 `planningId` 和上下文，另走 `text-quotes(mode=agent)`。

计划包含 `id/request/summary/targets/commands/generateNodeIds/fingerprint/expiresAt/status`，有效期 15 分钟。模型仅能返回 `node.update/node.references/shot.update/shot.order/script.save/review.accept/delivery.update`，需通过 reducer 验证。它不获得数据库写权限，也不支持随意新增/删除对象。预览列出稳定 ID 对应目标；切换选中项不会重定位已形成的计划。

应用时再次核对工程语义指纹和过期时间，通过 CAS 更新并把计划 ID 加入 `appliedPlans`，重复调用返回当前工程，防止重复执行。任意工程语义变化均可能使计划失效，范围比“只检查目标”保守；移动或隐藏画布不影响。计划中的生成 ID 只触发下一轮模型和消耗确认，不直接发起重拍。模型规划费用和后续媒体生成费用是两次独立确认。

<a id="studio-tech-api"></a>

### 5. REST 接口合同

浏览器同源地址为 **`/api/v1/drama-studio`**；`portal/server.cjs` 移除 `/api` 后代理到后端 **`/v1/drama-studio`**。`main.ts` 没有额外全局 `/api` 前缀，直连后端时不要重复加前缀。以下路径均相对此基址。

所有接口要求 `Authorization: Bearer <门户accessToken>`，Cookie 或 `X-API-Key` 不能替代。owner 取 JWT 的 `sub`，不是请求体字段。正常 JSON 包装为 `{code:0,message:"Success",data:...}`；媒体接口直接返回二进制。域校验错误为 HTTP 400、`code=STUDIO_VALIDATION`；并发更新/提交租约竞争可为 409，未登录为 401，不属于账号的对象按不存在处理。其他异常使用平台统一过滤器，客户端同时检查 HTTP 和业务码。

| 方法与路径 | 请求关键字段 | 返回与用途 |
| --- | --- | --- |
| `GET /models?types=tts,music` | 可选逗号分隔模型类型 | 可见模型、参数定义、供应商、可用原因 |
| `GET /capabilities` | 无 | `mp4/subtitles/reason?`，不检查真实模型效果 |
| `GET /projects` | 无 | 最近 100 个 `{id,title,episodeCount,shotCount,updatedAt}` |
| `POST /projects` | `title,settings` | 空 `StudioProject`，含一集 |
| `GET /projects/:id` | 无 | `project,candidates,pendingSubmissions` |
| `POST /drafts` | `title,settings,source` | 格式解析草稿及 `parsed/source/settings` |
| `POST /drafts/:id/project` | 空对象 | 幂等确认草稿，返回工程 |
| `POST /text-quotes` | `mode,configId,request,settings,parameters`；Agent 另需 `projectId,episodeId,planningId`，可含 `selected` | 文本创作/AI 拆解/Agent 规划报价 |
| `POST /quotes/:id/confirm` | 空对象 | `quoteId,candidateIds`；重复确认不新建任务 |
| `GET /quotes/:id` | 无 | `quoteId,status,candidates`；完成的分析另有 `draft`，规划另有 `plan` |
| `POST /projects/:id/commands` | `revision,commands[]` | 保存后的 `StudioProject` |
| `POST /projects/:id/quotes` | `nodeIds[],configId,parameters` | `StudioQuote`；不启动模型 |
| `POST /projects/:id/adopt` | `revision,nodeId,candidateId,acceptStale=false` | 保存后的工程 |
| `POST /projects/:id/upload` | multipart：`file,revision,nodeId` | 含新候选的 `StudioView` |
| `POST /projects/:id/candidates/:candidateId/cancel` | 空对象 | 刷新后的 `StudioView` |
| `GET /projects/:id/candidates/:candidateId/media` | 无 | 已归属成功媒体的二进制；`private,no-store` |
| `POST /projects/:id/agent` | `episodeId,selected[],request` | 快捷 `{plan}` 或 `{needsModel:true,planningId}` |
| `POST /projects/:id/agent/apply` | `planId` | `project,generateNodeIds` |
| `POST /projects/:id/episodes/:episodeId/parse` | 空对象 | 当前已保存原文的格式草稿 |
| `POST /projects/:id/episodes/:episodeId/draft` | `revision,draftId` | 应用单集草稿后的工程；仅允许无镜头集 |
| `POST /projects/:id/exports` | `revision,episodeId,requestId,mode=final` | 导出记录，状态通常 `queued` |
| `GET /projects/:id/exports` | 无 | 最近 20 条安全导出 View |

工程、剧集、节点、候选、请求 ID 通常为 UUID；模型 `configId` 为 Mongo ObjectId 的 24 位十六进制字符串，不是模型公开名称。导出 ID 是 `${projectId}-${requestId}`，AI 规划内部记录 ID 也不一定是 UUID，调用方应按响应原样保存。

#### 5.1 命令合同

| 命令 | 请求内容 |
| --- | --- |
| `project.update` | 可选 `title/settings` |
| `episode.add` | `title` |
| `script.save` | `episodeId,text,scriptRevision` |
| `node.add` | `nodeType,episodeId,name,description?` |
| `node.update` / `node.references` | `nodeId,name?/description?` 或 `nodeId,refs[]` |
| `canvas.move` / `canvas.hide` | `positions:{节点ID:{x,y}}` 或 `nodeId,hidden` |
| `shot.add` / `shot.bind` | `episodeId,title,mediaNodeId?` 或 `shotId,mediaNodeId` |
| `shot.update` | `shotId` 及可选名称、画面、台词、说话人、时长、三项制作方式 |
| `shot.order` | `episodeId,shotIds[]`，必须是本集全部镜头 ID 的完整无重复排列 |
| `shot.performance.accept` | `shotId`，需已选视频且先完成设定/上游复核 |
| `review.accept` | `nodeIds[],shotIds[]` |
| `delivery.update` | `episodeId` 及可选三项音量、`musicNodeId`；空字符串移除配乐 |

#### 5.2 最小集成示例

以下 JSON 使用响应中的真实 ID 替换占位值；先获取工程当前 revision，再写入。不要把示例中的 `0` 固定在后续调用中。

```http
POST /v1/drama-studio/projects
Authorization: Bearer <portal-access-token>
Content-Type: application/json

{"title":"午夜来信","settings":{"genre":"悬疑","style":"电影写实","ratio":"9:16","episodeCount":1}}
```

```json
{
  "revision": 0,
  "commands": [
    {"type":"shot.add","episodeId":"<episode.id>","title":"来信"}
  ]
}
```

上例提交到 `POST /projects/:id/commands` 后，从工程获取新镜头的 `imageNodeId`。为该节点报价：

```json
{"nodeIds":["<shot.imageNodeId>"],"configId":"<24位模型配置ID>","parameters":{}}
```

确认 `POST /quotes/:quoteId/confirm` 后轮询原报价或工程，成功后调用 `/projects/:id/adopt`，携带最新 revision 和该节点真实候选 ID。生成视频前先选用全部必需参考；不要自行用 URL 替代节点归属和选用校验。

<a id="studio-tech-render"></a>

### 6. 成片快照、质量门槛与编码

#### 6.1 两种模式

`preview` 允许以已选静帧生成分镜预览。`final` 默认要求动态视频；只有显式 `visualMode=still` 的非出镜对白镜头可使用有意静帧。无论哪种模式，实际采用的画面、配音、配乐和镜头均不能存在相应待复核状态，且所选媒体必须可用。

正式模式还要求：

- 每个非静帧镜头已选视频；静帧不得承载 `speechMode=dialogue`。
- 有视频的镜头已人工播放并提交当前 `performanceFingerprint` 的动作/口型复核记录；服务验证的是记录，不是自动视觉质检。
- 驱动视频 `audioBinding` 与镜头当前已选配音版本完全相同，否则需要重新生成。
- FFprobe 检出的动态视频时长加 0.25 秒容差不短于目标时长，不用冻结尾帧冒充足够长的正式视频。
- 独立配音时长不能超过目标时长 0.2 秒以上；视频原声模式必须真的存在音轨。

#### 6.2 快照与作业

`start` 按 `projectId-requestId` 幂等创建导出，冻结集 ID、工程 revision、语义指纹、画幅、镜头顺序、目标时长、台词、已选媒体 URL 和混音。相同 ID 不得改用于其他集/模式；历史记录不会随新 revision 重算。记录排队后进入 `drama-studio-render`，消费者 `concurrency=1`（每实例），`attempts=1`，完成/失败 Redis 作业分别保留最近 100 个。

状态：`queued → rendering → succeeded / failed`。处理期间逐镜进度上升至 90，保存成片后为 100。HTTP 查询返回 `id/episodeId/revision/title/status/progress/url?/srt?/error?/fingerprint?`，内部 assetId 和完整快照不直接返回。

#### 6.3 实际媒体处理

1. 下载素材至独立临时目录。复用旧模块的公网地址、重定向、大小和内容下载校验；仅传输类错误最多三次尝试，共享 180 秒期限，单次最多 120 秒。媒体缓存按 owner+URL 隔离，默认 256 MiB、30 分钟，进程重启失效。
2. 逐镜检查音视频。独立配音存在时使用配音；没有配音则保留可用视频原声，否则填静音。设置 `audioSource=video` 强制要求原声，避免叠加同一份驱动配音。
3. 缩放并留边、不拉伸：9:16 为 720×1280；16:9 为 1280×720；1:1 为 720×720。25 fps、H.264、yuv420p。
4. 中间镜头用 MKV+PCM 48 kHz 双声道，按 `order` 顺序拼接后统一编码 AAC，减少逐镜 AAC 填充造成的累计切点/字幕偏差。单个 FFmpeg 编码调用超时 180 秒。
5. 本集背景音乐循环覆盖成片，与已有声音混合；三项音量范围 0–200%。独立配音与视频原声按镜头择一，不是任意多轨同时混音。
6. MP4 不超过 200 MiB，经 `WorkflowAssetService` 用 `drama-render` 用途保存，导出记录保存 URL/assetId；临时目录在 finally 清理。

SRT 以目标镜头时长累计排布，有台词的镜头生成一条覆盖该镜头的字幕；无台词镜头仍推进时间轴。不是逐词对齐、语音识别或多语言字幕。页面可下载“当前编辑版 SRT”，历史导出记录中的 SRT 对应冻结版本；二者可能不同。无 FFmpeg 时仍可在浏览器下载分镜 JSON 和 SRT。

<a id="studio-tech-operations"></a>

### 7. 运行配置、部署与排障

#### 7.1 基础依赖与进程

需要 MongoDB、Redis、平台模型配置、可用供应商认证账号、网页执行钱包和素材存储。资金写入依赖平台 MongoDB 事务，生产应使用支持事务的副本集/分片部署。存储沿用 `workflowAssetStorage` 配置；本章不复制凭证示例。

`AppModule` 仅在 `PROCESS_TYPE=api` 以及开发用 `monolith` 中加载 `DramaStudioModule`。因此**短剧合成消费者当前运行在 API/开发单进程内，独立 worker 进程不会自动加载它**。模型任务仍使用平台 worker/scheduler 等既有执行链。生产禁止 monolith；调整 API 实例数也会增加工作室合成消费者数，应按 CPU、内存和临时磁盘评估并发。

| 配置 | 新版行为 |
| --- | --- |
| `DRAMA_GENERATION_ENABLED` | 字面值 `false` 阻止新报价/提交；未设默认允许；不禁止工程编辑和既有任务查询 |
| `DRAMA_EXPORT_ENABLED` | 字面值 `false` 禁止新 MP4；不删除历史导出 |
| `DRAMA_FFMPEG_PATH` | 显式工具路径优先；未设使用 `@ffmpeg-installer/ffmpeg` 的打包路径 |
| `DRAMA_FFPROBE_PATH` | 显式优先，其次 `MEDIA_FFPROBE_PATH`，再打包 ffprobe 路径 |
| `DRAMA_CREATE_ENABLED / DRAMA_TEMPLATES_ENABLED` | 旧模块仍使用；新版创建/导入服务未读取，不能作为新版总开关 |
| `PORTAL_API_TARGET` | Portal 代理目标，默认 `http://127.0.0.1:7000`；应指向 API 进程 |

`.env.example` 显式写入的 `ffmpeg/ffprobe` 将依赖 PATH；只有不设置覆盖值才使用新版打包路径。新版只生成独立 SRT，无需为字幕烧录配置中文字体。参考图适配和驱动音频处理也会调用媒体工具，所以关闭成片导出不等于所有图片/声音生成都无需 FFmpeg。

#### 7.2 发布核对

1. 构建并同时发布后端与 Portal，确认当前门户 bundle 的 `ShortDramaStudio` 指向 Studio 组件。
2. 确认两个新集合及唯一/owner 索引可创建；保留旧集合，不把其文档直接填入新工程。
3. 验证门户登录、`/models` 可用原因、`/capabilities`、所有权隔离、CAS 冲突和素材上传。
4. 确认 API 进程能执行媒体工具、读写临时目录、连接 Redis，并能访问供应商及存储媒体；负载均衡/反向代理允许长报价和确认请求。
5. 使用测试账号做一项真实图像、配音、驱动视频及最终合成联调，并对账；源码测试中的 fixture 不能替代这一步。
6. 验证关闭生成/导出开关后新请求被拒绝，已有工程可读、已有结果可查询下载。回退版本前确认工程格式兼容，不做隐式回迁。

#### 7.3 诊断入口

| 现象 | 核查顺序 |
| --- | --- |
| 模型列表为空或不可用 | 账号策略 → model_type/disabled → 适配器注册 → 供应商 enabled → 活跃认证账号；区分请求失败与空目录 |
| 生成请求超时/结果未知 | 原 quote 状态、leaseUntil、各 candidate/taskId → 平台任务幂等键；优先继续原请求 |
| 候选长期制作中 | 平台任务与 worker/scheduler → polling 状态 → 候选是否已通过工程/报价 GET 刷新 |
| 成功但无输出 | 模型实际 result 与 output_schema/media 类型；不要把任意字符串 URL 当目标结果 |
| 候选已完成但下游缺素材 | 目标 `selectedCandidateId`、candidate 成功状态、参考关系与媒体类型 |
| 画面打不开 | 浏览器直连 → 鉴权 media 重读 → 源 URL 是否过期；重读不会重新生成媒体 |
| 409/版本不符 | 当前工程 revision、原文 scriptRevision、多窗口操作；保留用户输入后刷新核对 |
| 导出一直排队 | 是否有加载 StudioModule 的 API 进程 → Redis 队列连接 → 进程存活及合成资源 |
| 导出失败 | export.error 阶段 → 媒体可读性/FFprobe 时长/原声音轨 → 工具路径 → 存储/容量 |
| 字幕切点随镜头漂移 | 是否运行当前统一 AAC 编码实现；确认目标时长与实际视频帧数 |

定位时保留 projectId、episodeId、revision、quoteId、candidateId、taskId、exportId 和错误阶段；不在文档/工单中复制 Bearer、billingKey、供应商账号或带签名的媒体 URL。

<a id="studio-tech-verification"></a>

### 8. 验证、限制与维护记录

测试入口与证明范围：

| 测试/命令 | 证明内容 | 不证明 |
| --- | --- | --- |
| `npx jest src/drama-studio --runInBand` | reducer、解析、质量规则、模型适配、隔离 Mongo/HTTP、幂等和参考处理 | 生产钱包/供应商可用性 |
| `studio-render-timing.spec.ts` | 打包 FFmpeg 生成测试媒体，18 次剪切后总时长/帧数/SRT 对齐 | 真实业务素材、生产对象存储 |
| `npm --prefix portal run build -- --outDir ../output/creation-portal-dist` | 前端类型检查和 bundle 构建 | 线上页面是否发布 |
| `npx playwright test --config playwright.studio.config.cjs` | 隔离 REST fixture 下的真实浏览器操作、费用确认、模式/配音/批量及四种宽度 | 真实登录、付费调用与全链路性能 |
| `npm run validate:docs` | 核心文档目录和本地链接/锚点 | 产品行为正确性 |

本轮验证记录（2026-11-26）：

- 工作室 Jest：**11 组、62 项全部通过**；包含隔离 Mongo/HTTP 测试和实际调用打包 FFmpeg 的合成时序测试。
- Portal 类型检查与构建：**通过**；构建产物位于 Git 忽略的 `output/creation-portal-dist`，存在 Vite 大 chunk 提示，不影响此次构建成功。
- Playwright：**23 项全部通过**；覆盖导入交接、空白画布、Agent、剧本版本、显式消耗确认、模型不可用提示、小说拆解、驱动音频设置、批量视频和 1440/1024/768/390 px 布局。浏览器走隔离 REST fixture，未调用付费供应商。
- 文档：本次修改的三个核心文档 `git diff --check` 通过；原始 `npm run validate:docs` 在修改前后均只报告已有 `short-drama-series.md`、`short-drama-studio-v9.md` 不在核心文档白名单。临时在内存中排除这两项既有目录违规后，原检查器完成 **109 个本地文件链接及相应章节锚点**校验并通过；本次没有修改检查脚本或删除这两份已有文件。
- 未执行生产发布、真实供应商生成、真实钱包结算或外部存储验收；上述通过不代表线上全链路已验证。

当前实现差异及后续维护关注点（不是已完成修复）：

1. **费用话术与授权参数不一致。** 报价提示说“最终按实际用量结算”，但新版网关传 `maxCharge=item.cost`，账单实际受其上限约束。产品、账单文案和成本承担口径需要统一；本章按当前源码描述。
2. **历史说明混杂。** 下文旧短剧章节、独立 `short-drama-series.md` 和 `short-drama-studio-v9.md` 的旧快照含 24 镜/180 秒、旧五步、旧音色/项目预算或“未发现 FFmpeg”等信息；新版以本章和当前源码为准，不据旧报告推定本机测试结果。
3. **上传限制分层。** 控制器接收 60 MiB，不改变公共服务的 20 MiB/1 MiB 限制；新版普通上传也没有传入旧短剧专用 source，用途归类和前端提示需另行统一。
4. **记录保留与分页。** 无 TTL 清理和游标分页；最近 2000 候选可能不包含很早的已选候选，最近 20 条全工程导出经按集筛选后也可能看不到某集旧版本。大项目需评估归档与查询策略。
5. **结果持久可读性。** 生成候选通常存源 URL，鉴权重读也依赖该 URL；过期媒体没有自动修复保证。导出成功上传存储与写回记录不是跨系统原子事务，需运维核对失败边界。
6. **运行与恢复范围。** 模型与合成都依赖对应进程持续工作；当前合成 Redis 作业尝试数为 1，没有独立导出取消/重试接口。失败后重新合成通常创建新请求；不要删除原记录伪造成功。
7. **人工复核与模型效果。** 已确认动作/口型只是创作者提交的复核记录；画风、人物一致性、原声内容与嘴型质量仍需实际检查。没有自动质量评分或版权校验能力。

维护时同步共享类型、域约束、前端按钮/提示和本章接口表；行为变化优先补充有意义的边界回归，再更新用户文档。不要把规划中的旧模块能力补写为新版已上线功能。

---

以下为平台通用及历史模块技术说明；涉及新版短剧工作室时以上方专题为当前依据。

<a id="architecture"></a>

## 系统架构与执行机制

<a id="architecture-1"></a>

### 系统架构设计

<a id="architecture-2"></a>

#### 整体架构图

```
                          ┌─────────────────────────────────────────────────────┐
                          │                   Model-Hub Service                 │
                          │                                                     │
  ┌──────────┐   HTTP     │  ┌──────────┐   ┌──────────────┐   ┌────────────┐  │
  │  Client  │ ──────────>│  │   API    │──>│  Task Service │──>│  Bull Queue│  │
  │ (业务方) │   202      │  │Controller│   │  (入库+入队)  │   │  (Redis)   │  │
  └──────────┘ <──────────│  └──────────┘   └──────────────┘   └─────┬──────┘  │
       │                  │                       │                    │         │
       │                  │                       ▼                    ▼         │
       │                  │               ┌──────────────┐   ┌──────────────┐   │
       │    callback      │               │   MongoDB     │   │   Worker     │   │
       │ <────────────────│               │  (任务持久化) │   │  Consumer    │   │
       │                  │               └──────────────┘   └──────┬───────┘   │
       │                  │                       ▲                  │           │
       │                  │                       │                  ▼           │
       │                  │               ┌──────────────┐   ┌──────────────┐   │
       │                  │               │   Polling     │   │  Provider    │   │
       │                  │               │  Scheduler    │──>│  Adapter     │──>│──> 第三方 API
       │                  │               │  (定时轮询)   │   │  Layer       │   │
       │                  │               └──────────────┘   └──────────────┘   │
       │                  │                                                     │
       │                  │               ┌──────────────┐                      │
       │ <────────────────│───────────────│  Callback     │                      │
       │                  │               │  Dispatcher   │                      │
       │                  │               └──────────────┘                      │
       │                  └─────────────────────────────────────────────────────┘
       │
       ▼
  ┌──────────┐
  │ 业务方   │
  │ 回调接口 │
  └──────────┘
```

<a id="architecture-3"></a>

#### 组件职责

| 组件 | 职责 |
|------|------|
| **API Controller** | 接收外部请求，参数校验，鉴权，返回 taskId |
| **Task Service** | 任务生命周期管理：创建、状态流转、查询、幂等 |
| **Bull Queue** | 异步任务缓冲区，解耦提交与处理 |
| **Worker Consumer** | 消费队列 Job，调用 Provider Adapter 提交厂商请求 |
| **Provider Adapter Layer** | 厂商协议适配层，统一抽象提交/查询/取消接口 |
| **Polling Scheduler** | 定时扫描待轮询任务，调用 Adapter 查询厂商状态 |
| **Callback Dispatcher** | 负责将成功结果投递到业务方 callbackUrl |
| **MongoDB** | 任务持久化，状态存储，回调日志 |
| **Redis** | Bull 队列后端，分布式锁，限流计数器，缓存 |

<a id="architecture-4"></a>

#### 数据流

```
请求进入 → 鉴权 → 校验 → 幂等检查 → 入库(PENDING) → 入队
    → Worker 消费 → Adapter 转换 → 厂商API → 更新(SUBMITTED)
    → Scheduler 轮询 → Adapter 查询 → 状态同步
    → 成功 → 入库(SUCCESS) → Callback投递 → 签名+POST → 重试保障
```

---


<a id="architecture-5"></a>

### 核心流程设计

<a id="architecture-6"></a>

#### 任务提交流程（异步模式）

```
Client                    API              TaskService          Bull Queue
  │                        │                    │                    │
  │── POST /v1/tasks ─────>│                    │                    │
  │                        │── 鉴权+校验 ──────>│                    │
  │                        │                    │── 幂等检查         │
  │                        │                    │── 写入 DB(PENDING) │
  │                        │                    │──────────────────>│ add Job
  │<── 202 { taskId } ─────│<───────────────────│                    │
  │                        │                    │                    │
```

**详细步骤：**

1. 客户端调用 `POST /v1/tasks`，传入 `model`、`input`、`callbackUrl` 等参数
2. API Controller 执行鉴权（API Key / JWT / Service Token）
3. 使用 DTO + class-validator 进行参数校验
4. TaskService 检查 `idempotencyKey` 是否重复（查 `idempotency_records` 集合）
5. 若重复，直接返回原 `taskId`（幂等保护）
6. 若新任务：
    - 生成 `taskId`（UUID v4 或 ULID）
    - 根据 `model` 解析 `provider`（查配置映射表）
    - 写入 `tasks` 集合，状态 `PENDING`
    - 写入 `idempotency_records`（带 TTL 索引，如 24h 过期）
    - 推送 Bull Job 到 `task-submit` 队列
7. 返回 HTTP 202：`{ taskId, status: "PENDING", createdAt }`

<a id="architecture-7"></a>

#### 任务消费流程（Worker 提交到厂商）

```
Bull Queue         Worker Consumer       Adapter              Third Party
    │                    │                  │                      │
    │── pull Job ──────>│                  │                      │
    │                    │── submit() ────>│                      │
    │                    │                  │── HTTP POST ────────>│
    │                    │                  │<── { providerTaskId }│
    │                    │<── result ───────│                      │
    │                    │── update DB      │                      │
    │                    │   (SUBMITTED)    │                      │
    │                    │                  │                      │
```

**详细步骤：**

1. Worker Consumer 拉取 `task-submit` 队列中的 Job
2. 从 Job data 中获取 `taskId`，查询 DB 获取完整任务信息
3. 校验任务状态为 `PENDING`（防止重复消费）
4. 根据 `provider` 获取对应 Adapter 实例
5. Adapter 将统一格式 `normalizedRequest` 转换为厂商特定格式
6. 调用厂商 API 创建任务
7. **同步模式**：厂商立即返回结果
    - 保存结果，状态改为 `SUCCESS`
    - 投递回调任务到 `callback` 队列
8. **异步模式**：厂商返回 `providerTaskId`
    - 保存 `providerTaskId`，状态改为 `SUBMITTED`
    - 设置 `nextPollAt` 时间
9. 若厂商调用失败：
    - 可重试错误：Bull 自动重试（指数退避）
    - 不可重试错误：标记 `FAILED`，记录错误详情

<a id="architecture-8"></a>

#### 定时轮询流程

```
Scheduler            DB               Adapter           Third Party
    │                 │                  │                   │
    │── 获取分布式锁   │                  │                   │
    │── query tasks ─>│                  │                   │
    │   (SUBMITTED,   │                  │                   │
    │    nextPollAt   │                  │                   │
    │    <= now)      │                  │                   │
    │<── task list ───│                  │                   │
    │                 │                  │                   │
    │── queryTask() ────────────────────>│                   │
    │                 │                  │── GET status ────>│
    │                 │                  │<── { status } ────│
    │<── result ──────────────────────────│                   │
    │                 │                  │                   │
    │── update DB ───>│                  │                   │
    │   (状态变更)     │                  │                   │
    │                 │                  │                   │
```

**详细步骤：**

1. Cron 触发器按配置间隔启动（默认每 30 秒）
2. 尝试获取 Redis 分布式锁（防止多实例重复扫描）
3. 查询 DB：`status IN (SUBMITTED, PROCESSING) AND nextPollAt <= NOW()`
4. 按 `provider` 分组，批量查询
5. 对每个任务调用 Adapter 的 `queryTask(providerTaskId)`
6. 根据返回状态更新：
    - `running/processing` → 更新 `nextPollAt`（动态间隔），`pollCount++`
    - `succeeded` → 保存结果，状态改 `SUCCESS`，投递回调任务
    - `failed` → 状态改 `FAILED`，记录错误
7. 检查超时：`pollCount > maxPollCount` 或 `elapsed > maxDuration` → `TIMEOUT`
8. 释放分布式锁

<a id="architecture-9"></a>

#### 结果回调流程

```
Callback Queue     Callback Dispatcher     Client
      │                    │                  │
      │── pull Job ──────>│                  │
      │                    │── 构建 payload   │
      │                    │── HMAC 签名      │
      │                    │── POST ─────────>│
      │                    │<── 200 OK ───────│
      │                    │── 记录成功日志    │
      │                    │                  │
      │   失败时自动重试:   │                  │
      │   1m, 5m, 15m,    │                  │
      │   1h, 6h, 24h     │                  │
      │                    │                  │
```

**详细步骤：**

1. 回调任务从 `callback` 队列中被消费
2. 查询 DB 获取任务完整结果
3. 构建回调 payload：
   ```json
   {
     "taskId": "xxx",
     "status": "SUCCESS",
     "result": ["https://cdn.example.com/output.mp4"],
     "completedAt": "2026-04-04T12:00:00Z"
   }
   ```
4. 生成签名：
    - 签名串：`${timestamp}.${JSON.stringify(body)}`
    - 使用 `callbackSecret`（或系统默认密钥）计算 `HMAC-SHA256`
5. 发送 HTTP POST，携带 Header：
    - `X-ModelHub-Signature: sha256=<hmac>`
    - `X-ModelHub-Timestamp: <unix_timestamp>`
    - `X-ModelHub-TaskId: <taskId>`
6. 2xx 响应视为成功，记录日志
7. 非 2xx / 超时 / 网络错误 → Bull 自动重试
8. 超过最大重试次数 → 进入死信队列，任务回调状态改 `CALLBACK_DEAD_LETTER`

<a id="architecture-10"></a>

#### 计费合同

资金事务、价格快照与结算规则统一见 [平台服务](design.md#platform)。


<a id="architecture-11"></a>

### 多服务商热切换设计

> **v2.2 说明**：本节与当前代码实现对齐。早期文档中的独立集合 `model_routes` + Redis pub/sub 推送路由缓存属于**草案/未落地**方案；**实际热切换**以 MongoDB **`model_routing_rules`**（及既有 **`model_configs`**）为准。

<a id="architecture-12"></a>

#### 设计目标

| 目标 | 说明 |
|------|------|
| **配置化切换** | 通过 `model_routing_rules` 或 `model_configs` 调整，新任务即时按新策略解析（无需改业务调用方 `model` 字符串） |
| **最小影响面** | **已创建任务** `tasks.provider` 与已入队 Job 不变；仅**新任务**走新路由 |
| **灰度与分流** | **weighted**：多厂商按权重比例；**primary_fallback**：主备比例（`primary_weight` / `fallback_weight`） |
| **可审计** | `tasks.routeId` 存规则文档 `_id`；时间线 `TASK_CREATED` 记录 `routingSource`、`routeId` |
| **回退** | 禁用规则、改权重、`effective_until` 到期、或删除规则，下一单即恢复为下层兜底逻辑 |

<a id="architecture-13"></a>

#### 配置分层（当前实现）

<a id="architecture-14"></a>

##### （1）MongoDB `model_routing_rules`（**最高优先级**）

| 字段 | 说明 |
|------|------|
| `model_name` | 与请求体 `model` 一致（完整字符串） |
| `client_id` | 空字符串表示**全客户端**；非空则仅匹配该 `clientId` |
| `enabled` | 是否启用 |
| `priority` | 同模型多规则时，越大越优先；相同时**绑定具体 client** 的规则优先于通配 |
| `effective_from` / `effective_until` | 可选生效窗口 |
| `strategy_type` | 见下表 |

**strategy_type 取值：**

| 类型 | 行为 |
|------|------|
| **fixed** | 使用 `fixed_provider`，固定单一厂商 |
| **weighted** | `weighted_targets: [{ provider, weight }, ...]`，权重和 > 0；按**稳定哈希**（`clientId + model + 规则 _id`）分流，同一用户同模型同规则下结果稳定，适合灰度 |
| **primary_fallback** | 必填 `primary_provider`；可选 `fallback_provider` 与 `primary_weight`（默认 100）、`fallback_weight`（默认 0）。未配置备或备权重为 0 时**仅走主**；否则主备按权重比例分流（算法同 weighted） |

管理服务：`ProviderRoutingService.tryResolveFromRules(modelName, clientId)`。

<a id="architecture-15"></a>

##### （2）MongoDB `model_configs`（**次优**）

- 当**无命中**路由策略时：若存在 `model_configs` 且 `service` 非空，则经 `mapModelConfigServiceToProvider(service)` 映射为 Adapter 名（`wavespeed` → `wavespeed-ai` 等）。

<a id="architecture-16"></a>

##### （3）模型路径兜底

- 无配置或 `service` 为空时：`model` 路径**首段**视为 `provider`（兼容历史调用）。

<a id="architecture-17"></a>

#### 路由解析与入队流程

```
创建任务 API
    → 校验 model_configs.disabled（若存在配置）
    → 计算 featureType（options / 路径推断）
    → ProviderRoutingService.tryResolveFromRules(model, clientId)
           ├─ 命中规则 → provider + routeId（规则 _id），routingSource = routing_rule
           └─ 未命中 → model_configs.service 映射 或 路径兜底
    → ProviderRegistry.hasAdapter(provider)
    → 持久化 tasks（含 provider、routeId）
    → QueueRouterService.enqueue(featureType, provider, …) → Bull 子队列 {feature}:{provider}
```

- **队列**：与 [§9 按功能队列隔离设计](#architecture-31) 一致；解析出的 `provider` 决定进入哪条厂商子队列。
- **时间线**：`TASK_CREATED` 可携带 `routingSource`、`routeId`，便于排障与审计。

<a id="architecture-18"></a>

#### 管理接口（路由策略）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/v1/admin/model-routing-rules` | 列表，可选 `model_name`、分页 |
| POST | `/api/v1/admin/model-routing-rules` | 创建规则 |
| PUT | `/api/v1/admin/model-routing-rules/:id` | 更新 |
| DELETE | `/api/v1/admin/model-routing-rules/:id` | 删除 |

需管理端 JWT，角色 `admin` / `super_admin`。

**说明**：早期草案中的 `POST /v1/admin/routes/:routeId/switch`（独立 `model_routes` 文档 + Redis pub/sub）**未作为当前实现**；热切换以本表 CRUD + DB 为准。

<a id="architecture-19"></a>

#### 灰度与主备配置示例

**weighted（例如 70% / 30%）：**

```json
{
  "model_name": "wavespeed-ai/foo/text-to-image",
  "strategy_type": "weighted",
  "weighted_targets": [
    { "provider": "wavespeed-ai", "weight": 70 },
    { "provider": "minimax", "weight": 30 }
  ]
}
```

**primary_fallback（主备 9:1）：**

```json
{
  "model_name": "wavespeed-ai/foo/text-to-image",
  "strategy_type": "primary_fallback",
  "primary_provider": "wavespeed-ai",
  "fallback_provider": "akool",
  "primary_weight": 90,
  "fallback_weight": 10
}
```

观察各厂商成功率、延迟、错误率（Metrics 按 `provider` / `feature_type` 维度），再调整权重或规则。

<a id="architecture-20"></a>

#### 回退机制（当前实现）

- 将规则 **`enabled: false`**、或设置 **`effective_until`**、或 **删除**该规则文档；新任务将回退到 §6.2 中下一层（`model_configs.service` → 路径兜底）。
- 不在此文档承诺「一键回滚到上一 revision」的专用接口；可通过管理端保留规则副本或 GitOps 管理 Mongo 变更。

<a id="architecture-21"></a>

#### 与现有 AGI-Content 的兼容

| 原 AGI-Content 方式 | Model-Hub 方式 |
|---------------------|----------------|
| 大段 `switch (provider)` / `model_name` 硬编码 | 统一 `model` + Model-Hub 内路由与 Adapter |
| 改枚举/代码 + 部署 | **优先**改 `model_routing_rules` / `model_configs`；新增厂商 Adapter 仍需发版注册 |
| 无平台级灰度表 | **weighted / primary_fallback** 支持比例灰度与主备比例 |

<a id="architecture-22"></a>

#### 健康感知故障转移（熔断器）

健康信号与熔断器的完整合同统一见 [平台服务设计](design.md#platform)。

**已实现的能力：**

| 能力 | 实现 |
|------|------|
| **三态熔断器** | `CircuitBreakerService`：CLOSED → OPEN → HALF_OPEN 状态机，Redis Lua CAS 原子操作 |
| **滑动窗口指标** | `HealthMetricsCollector`：5 分钟窗口成功率、错误率、平均延迟 |
| **状态存储** | Redis `circuit:provider:{name}` + 1 秒本地缓存，多实例共享 |
| **事件通知** | `system.provider_circuit_open` / `half_open` / `closed` 事件，对接通知系统 |
| **手动覆盖** | 管理员可强制 OPEN/CLOSED，暂停自动状态转换 |
| **Prometheus** | `modelhub_circuit_breaker_state` Gauge 实时暴露 |

**待实现（仍为 TODO）：**

| 方向 | 说明 |
|------|------|
| **解析阶段集成** | `tryResolveFromRules` 在选中「主」前检查熔断器状态；若主为 OPEN，则选用备 |
| **提交失败改派** | `FeatureQueueProcessor` 首次失败且错误可重试时，改派到 `fallback_provider`（需处理幂等和对账） |

---


<a id="architecture-23"></a>

### Provider Adapter 统一抽象层

<a id="architecture-24"></a>

#### 核心接口定义

```typescript
interface IProviderAdapter {
  readonly providerName: string;

  submitTask(request: NormalizedTaskRequest): Promise<SubmitResult>;

  queryTask(providerTaskId: string, meta?: Record<string, any>): Promise<QueryResult>;

  cancelTask?(providerTaskId: string): Promise<CancelResult>;

  mapStatus(providerStatus: string): TaskStatus;

  mapError(providerError: any): HubError;

  getRateLimitConfig(): RateLimitConfig;
}

interface NormalizedTaskRequest {
  taskId: string;
  model: string;
  input: Record<string, any>;
  options?: Record<string, any>;
}

interface SubmitResult {
  providerTaskId: string;
  isSync: boolean;           // 厂商是否同步返回结果
  result?: any;              // 同步模式下的结果
  rawResponse?: any;
}

interface QueryResult {
  status: 'pending' | 'processing' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  progress?: number;         // 0-100
  result?: any;
  error?: { code: string; message: string };
  rawResponse?: any;
}

interface CancelResult {
  accepted: boolean;
  message?: string;
}

interface RateLimitConfig {
  maxConcurrent: number;     // 最大并发
  maxPerSecond: number;      // QPS 限制
  maxPerMinute?: number;
}
```

<a id="architecture-25"></a>

#### 状态映射标准（按实际厂商）

| 厂商 | 原始状态 | Hub 统一状态 |
|------|---------|-------------|
| **WaveSpeed** | `created` | `SUBMITTED` |
| **WaveSpeed** | `processing` | `PROCESSING` |
| **WaveSpeed** | `completed` | `SUCCESS` |
| **WaveSpeed** | `failed` | `FAILED` |
| **Cloudwise** | `pending` / `queued` | `SUBMITTED` |
| **Cloudwise** | `running` | `PROCESSING` |
| **Cloudwise** | `completed` | `SUCCESS` |
| **Cloudwise** | `failed` | `FAILED` |
| **Akool 自有** | `queued` | `SUBMITTED` |
| **Akool 自有** | `processing` | `PROCESSING` |
| **Akool 自有** | `done` / `succeeded` | `SUCCESS` |
| **Akool 自有** | `failed` / `error` | `FAILED` |
| 所有厂商 | 其他未知状态 | `PROCESSING`（继续轮询） |

<a id="architecture-26"></a>

#### 已支持厂商 Adapter 实现

> 以下为项目初期优先实现的三个厂商，参照 AGI-Content / AGI-Content-Job 中已有的 `WaveSpeedAiAPI`、`CloudwiseAPI`、`akoolApi` 封装。

<a id="architecture-27"></a>

##### WaveSpeed Adapter

```typescript
@Injectable()
class WaveSpeedAdapter implements IProviderAdapter {
  readonly providerName = 'wavespeed-ai';

  // 基于 AGI-Content-Job 的 waveSpeedAIApi.js 封装
  // baseUrl: config.weveSpeedAi.api_url (https://api.wavespeed.ai/api/v3)
  // auth: Bearer ${config.weveSpeedAi.api_key}

  async submitTask(request: NormalizedTaskRequest): Promise<SubmitResult> {
    // 根据 featureType 调用不同端点：
    // - text-to-video:  POST /predictions (textToVideo)
    // - image-to-video: POST /predictions (imageToVideo / referenceToVideo)
    // - text-to-image:  POST /predictions (imageGenerate)
    // - character-swap: POST /predictions (characterFaceswap)
    // - video-upscale:  POST /predictions (videoUpscale)
    const endpoint = this.resolveEndpoint(request.model);
    const body = this.transformInput(request);
    const response = await this.httpClient.post(endpoint, body, { headers: this.headers });
    return {
      providerTaskId: response.data.id,
      isSync: false,
    };
  }

  async queryTask(providerTaskId: string): Promise<QueryResult> {
    // GET /predictions/{taskId}/result
    const response = await this.httpClient.get(
      `${this.baseUrl}/predictions/${providerTaskId}/result`,
      { headers: this.headers },
    );
    return {
      status: this.mapInternalStatus(response.data.status),
      progress: response.data.progress || 0,
      result: response.data.output,
      rawResponse: response.data,
    };
  }

  mapStatus(providerStatus: string): TaskStatus {
    const map = {
      created: TaskStatus.SUBMITTED,
      processing: TaskStatus.PROCESSING,
      completed: TaskStatus.SUCCESS,
      failed: TaskStatus.FAILED,
    };
    return map[providerStatus] || TaskStatus.PROCESSING;
  }

  getRateLimitConfig(): RateLimitConfig {
    return { maxConcurrent: 10, maxPerSecond: 5 };
  }
}
```

**支持的功能模型映射：**

| 功能 | Model 标识示例 | WaveSpeed 端点 |
|------|---------------|---------------|
| 文生图 | `wavespeed-ai/flux-2-pro/text-to-image` | `POST /predictions` |
| 图生图 | `wavespeed-ai/flux-dev/image-to-image` | `POST /predictions` |
| 图生视频 | `wavespeed-ai/wan-2.1/image-to-video` | `POST /predictions` |
| 文生视频 | `wavespeed-ai/wan-2.1/text-to-video` | `POST /predictions` |
| 角色换装 | `wavespeed-ai/wan-2.2/animate` | `POST /predictions` |
| 视频超分 | `wavespeed-ai/video-upscale` | `POST /predictions` |

<a id="architecture-28"></a>

##### Cloudwise Adapter

```typescript
@Injectable()
class CloudwiseAdapter implements IProviderAdapter {
  readonly providerName = 'cloudwise';

  // 基于 AGI-Content-Job 的 cloudwiseApi.js 封装
  // baseUrl: config.cloudwise.api_url
  // auth: Bearer ${config.cloudwise.api_key}

  async submitTask(request: NormalizedTaskRequest): Promise<SubmitResult> {
    // text-to-image / image-to-image → POST /v1/images/generations
    const body = this.transformInput(request);
    const response = await this.httpClient.post(
      `${this.baseUrl}/v1/images/generations`,
      body,
      { headers: this.headers },
    );
    return {
      providerTaskId: response.data.id || response.data.task_id,
      isSync: false,
    };
  }

  async queryTask(providerTaskId: string): Promise<QueryResult> {
    // GET /v1/videos/{taskId}/content （Cloudwise 查询接口）
    const response = await this.httpClient.get(
      `${this.baseUrl}/v1/videos/${providerTaskId}/content`,
      { headers: this.headers },
    );
    return {
      status: this.mapInternalStatus(response.data.status),
      result: response.data.output,
      rawResponse: response.data,
    };
  }

  getRateLimitConfig(): RateLimitConfig {
    // Cloudwise 并发较高（AGI-Content-Job 中配置为 200 并发）
    return { maxConcurrent: 200, maxPerSecond: 50 };
  }
}
```

**支持的功能模型映射：**

| 功能 | Model 标识示例 |
|------|---------------|
| 文生图 | `cloudwise/nano-banana/text-to-image` |
| 文生图 Pro | `cloudwise/nano-banana-pro/text-to-image` |

<a id="architecture-29"></a>

##### Akool 自有模型 Adapter

```typescript
@Injectable()
class AkoolAdapter implements IProviderAdapter {
  readonly providerName = 'akool';

  // 基于 AGI-Content-Job 的 akool_api.js 封装
  // baseUrl: config.ai_voice.api_url
  // 实际走内部算法队列: POST /api/v1/task/publish

  async submitTask(request: NormalizedTaskRequest): Promise<SubmitResult> {
    // Akool 自有模型走算法队列 API
    const body = {
      algorithmFrom: request.options?.algorithmFrom,
      algorithmType: request.options?.algorithmType,
      priority: request.options?.priority || 0,
      data: request.input,
      webhookOverride: request.options?.webhook,
      queueName: request.options?.queueName,
      taskName: request.options?.taskName,
    };
    const response = await this.httpClient.post(
      `${this.baseUrl}/api/v1/task/publish`,
      body,
      { headers: this.headers },
    );
    return {
      providerTaskId: response.data.task_id || response.data.id,
      isSync: false,
    };
  }

  async queryTask(providerTaskId: string, meta?: Record<string, any>): Promise<QueryResult> {
    // GET /api/v1/itv/status?provider=xxx&task_id=xxx
    const provider = meta?.subProvider || 'akool';
    const response = await this.httpClient.get(
      `${this.baseUrl}/api/v1/itv/status`,
      { params: { provider, task_id: providerTaskId }, headers: this.headers },
    );
    return {
      status: this.mapInternalStatus(response.data.status),
      result: response.data.output,
      rawResponse: response.data,
    };
  }

  getRateLimitConfig(): RateLimitConfig {
    return { maxConcurrent: 50, maxPerSecond: 20 };
  }
}
```

**支持的功能模型映射：**

| 功能 | Model 标识示例 | 内部算法类型 |
|------|---------------|-------------|
| 图生视频 | `akool/image-to-video` | `algorithmFrom: 'itv'` |
| 文生视频 | `akool/text-to-video` | `algorithmFrom: 'ttv'` |
| 文生图 | `akool/text-to-image` | `algorithmFrom: 'imgGenByPrompt'` |
| Avatar | `akool/avatar` | `algorithmFrom: 'avatar'` |

<a id="architecture-30"></a>

#### 新增厂商流程

1. 在 `src/providers/adapters/` 下创建 `<provider-name>.adapter.ts`
2. 实现 `IProviderAdapter` 接口
3. 在 `provider.module.ts` 中注册 Adapter
4. 在配置中添加厂商 API Key、Endpoint、限流参数
5. 在 `model_routing_rules` 集合中配置路由策略（或依赖 `model_configs.service` 映射）
6. **无需**改动 Controller / TaskService / Queue / Callback 任何代码
7. 可通过管理接口灰度切流量到新厂商

**详细开发指南：** 参见本文档 [§7 Provider Adapter 统一抽象层](#architecture-23)

---


<a id="architecture-31"></a>

### 按功能队列隔离设计

> ★ v2.0 重构：按功能（featureType）拆分独立队列，避免不同功能之间的队列积压互相影响。参考 AGI-Content 中 `task_image_generate_queue`、`task_image2video_queue`、`task_characterSwap_queue` 等已有拆分实践。

<a id="architecture-32"></a>

#### 设计原则

| 原则 | 说明 |
|------|------|
| **功能隔离** | 图片生成、图生视频、角色换装、视频超分 各自独立队列 |
| **厂商可拆** | 同一功能下可按厂商再拆子队列（如 Cloudwise 高并发需独立） |
| **独立扩缩** | 每个功能队列的 Worker 实例数可独立调整 |
| **统一管理** | 通过 `QueueRegistryService` 统一注册/发现/监控所有队列 |

<a id="architecture-33"></a>

#### 队列拆分方案

```
                    ┌─────────────────────────────────────────────────┐
                    │              Bull Queue 拆分                     │
                    │                                                 │
                    │  ┌─── 功能维度 ──────────────────────────────┐  │
                    │  │                                            │  │
                    │  │  image-generate          图片生成          │  │
                    │  │    ├── :wavespeed-ai     WaveSpeed 子队列  │  │
                    │  │    ├── :cloudwise        Cloudwise 子队列  │  │
                    │  │    └── :akool            Akool 子队列      │  │
                    │  │                                            │  │
                    │  │  image-to-video           图生视频          │  │
                    │  │    ├── :wavespeed-ai                       │  │
                    │  │    └── :akool                               │  │
                    │  │                                            │  │
                    │  │  character-swap            角色换装          │  │
                    │  │    └── :wavespeed-ai                       │  │
                    │  │                                            │  │
                    │  │  video-upscale             视频超分          │  │
                    │  │    └── :wavespeed-ai                       │  │
                    │  │                                            │  │
                    │  └────────────────────────────────────────────┘  │
                    │                                                 │
                    │  ┌─── 横切队列 ──────────────────────────────┐  │
                    │  │  callback                  回调投递         │  │
                    │  │  dead-letter               死信             │  │
                    │  └────────────────────────────────────────────┘  │
                    │                                                 │
                    └─────────────────────────────────────────────────┘
```

<a id="architecture-34"></a>

#### 完整队列清单

| 队列名称 | featureType | provider | 并发数 | 重试 | 说明 |
|----------|-------------|----------|--------|------|------|
| `image-generate` | image_generate | 所有 | 10 | 5次/指数退避 | 图片生成入口队列 |
| `image-generate:wavespeed-ai` | image_generate | wavespeed-ai | 10 | 5次 | WaveSpeed 图片生成 |
| `image-generate:cloudwise` | image_generate | cloudwise | 200 | 5次 | Cloudwise 高并发 |
| `image-generate:akool` | image_generate | akool | 20 | 5次 | Akool 自有图片模型 |
| `image-to-video` | image_to_video | 所有 | 5 | 5次/指数退避 | 图生视频入口队列 |
| `image-to-video:wavespeed-ai` | image_to_video | wavespeed-ai | 10 | 5次 | WaveSpeed 图生视频 |
| `image-to-video:akool` | image_to_video | akool | 10 | 5次 | Akool 自有视频模型 |
| `character-swap` | character_swap | 所有 | 5 | 5次/指数退避 | 角色换装 |
| `character-swap:wavespeed-ai` | character_swap | wavespeed-ai | 10 | 5次 | WaveSpeed 角色换装 |
| `video-upscale` | video_upscale | 所有 | 3 | 5次 | 视频超分 |
| `video-upscale:wavespeed-ai` | video_upscale | wavespeed-ai | 5 | 5次 | WaveSpeed 视频超分 |
| `callback` | - | - | 20 | 6次/阶梯退避 | 回调投递 |
| `dead-letter` | - | - | 1 | 无 | 死信队列 |

<a id="architecture-35"></a>

#### 两级路由分发机制

```
客户端请求
    │
    ▼
TaskService.createTask()
    │
    ├─ 解析 featureType + provider
    │
    ▼
QueueRouterService.resolveQueue(featureType, provider)
    │
    ├─ 1. 优先匹配厂商级队列: "{featureType}:{provider}"
    │     （若存在且已注册 → 直接入该队列）
    │
    ├─ 2. 降级到功能级队列: "{featureType}"
    │     （功能入口队列的 Consumer 内部再按 provider 分发）
    │
    └─ 3. 兜底到默认队列: "task-submit-default"
```

```typescript
@Injectable()
class QueueRouterService {
  resolveQueueName(featureType: string, provider: string): string {
    const providerQueue = `${featureType}:${provider}`;
    if (this.queueRegistry.has(providerQueue)) {
      return providerQueue;
    }
    if (this.queueRegistry.has(featureType)) {
      return featureType;
    }
    return 'task-submit-default';
  }
}
```

<a id="architecture-36"></a>

#### 功能级队列 Consumer（入口队列转发到厂商队列）

```typescript
@Processor('image-generate')
class ImageGenerateEntryProcessor {
  @Process()
  async handle(job: Job<TaskSubmitJobData>) {
    const providerQueue = `image-generate:${job.data.provider}`;
    if (this.queueRegistry.has(providerQueue)) {
      // 转发到厂商专用队列
      await this.queueRegistry.getQueue(providerQueue).add(
        JOB_NAMES.SUBMIT_TO_PROVIDER,
        job.data,
        { priority: job.data.priority },
      );
      return;
    }
    // 无专用队列时直接处理
    await this.submitToProvider(job);
  }
}
```

<a id="architecture-37"></a>

#### 队列配置模板

```typescript
// 功能级队列统一配置
const FEATURE_QUEUE_DEFAULTS = {
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    timeout: 60000,
    removeOnComplete: { age: 3600, count: 10000 },
    removeOnFail: { age: 86400 },
  },
};

// 厂商级并发配置（覆盖默认）
const PROVIDER_CONCURRENCY: Record<string, Record<string, number>> = {
  'image-generate': {
    'wavespeed-ai': 10,
    'cloudwise': 200,   // Cloudwise 高并发特性
    'akool': 20,
  },
  'image-to-video': {
    'wavespeed-ai': 10,
    'akool': 10,
  },
  'character-swap': {
    'wavespeed-ai': 10,
  },
  'video-upscale': {
    'wavespeed-ai': 5,
  },
};
```

<a id="architecture-38"></a>

#### 回调队列配置

```typescript
BullModule.registerQueue({
  name: 'callback',
  defaultJobOptions: {
    attempts: 6,
    backoff: { type: 'custom' },
    timeout: 30000,
    removeOnComplete: true,
    removeOnFail: false,
  },
});

const CALLBACK_BACKOFF = [60000, 300000, 900000, 3600000, 21600000, 86400000];
```

<a id="architecture-39"></a>

#### Job Data 结构

```typescript
interface TaskSubmitJobData {
  taskId: string;
  provider: string;
  model: string;
  featureType: string;          // ★ 新增：功能类型
  priority: number;
  tenantId: string;
  traceId: string;
  enqueuedAt: number;           // ★ 新增：入队时间戳（用于计算等待时长）
}

interface CallbackJobData {
  taskId: string;
  callbackUrl: string;
  callbackSecret?: string;
  traceId: string;
}
```

<a id="architecture-40"></a>

#### 动态队列注册

支持运行时通过管理接口新增/移除厂商级队列：

```
POST /v1/admin/queues
{
  "queueName": "image-generate:new-provider",
  "featureType": "image_generate",
  "provider": "new-provider",
  "concurrency": 15,
  "enabled": true
}
```

<a id="architecture-41"></a>

#### 队列与 Worker 进程映射

| Worker 进程 | 消费的队列 | PM2 实例数 |
|-------------|-----------|-----------|
| `worker-image-generate` | `image-generate`, `image-generate:*` | 2~N |
| `worker-image-to-video` | `image-to-video`, `image-to-video:*` | 2~N |
| `worker-character-swap` | `character-swap`, `character-swap:*` | 1~N |
| `worker-video-upscale` | `video-upscale`, `video-upscale:*` | 1~N |
| `worker-callback` | `callback`, `dead-letter` | 1~N |

---


<a id="architecture-42"></a>

### 统一 API 设计

<a id="architecture-43"></a>

#### 提交任务

```
POST /v1/tasks
Content-Type: application/json
X-API-Key: <api_key>
X-Idempotency-Key: <idempotency_key>
X-Trace-Id: <trace_id>          (可选)
```

**Request Body：**

```json
{
  "model": "text-to-image/sd-xl",
  "input": {
    "prompt": "A beautiful sunset over mountains",
    "negative_prompt": "blurry, low quality",
    "width": 1024,
    "height": 1024,
    "num_outputs": 1
  },
  "options": {
    "version": "39ed52f2a78e934b3ba6e2a89f5b1c712de7dfea535525255b1aa35c5565e08b"
  },
  "callbackUrl": "https://api.example.com/webhooks/model-hub",
  "callbackSecret": "whsec_xxxxxxxxxxxxxxxx",
  "priority": 50,
  "metadata": {
    "userId": "user_123",
    "orderId": "order_456"
  }
}
```

**Response（202 Accepted）：**

```json
{
  "code": 0,
  "message": "Task created successfully",
  "data": {
    "taskId": "01HXYZ1234567890ABCDEF",
    "status": "PENDING",
    "model": "text-to-image/sd-xl",
    "provider": "replicate",
    "createdAt": "2026-04-04T12:00:00.000Z"
  }
}
```

<a id="architecture-44"></a>

#### 查询任务

```
GET /v1/tasks/:taskId
X-API-Key: <api_key>
```

**Response（200 OK）：**

```json
{
  "code": 0,
  "data": {
    "taskId": "01HXYZ1234567890ABCDEF",
    "status": "SUCCESS",
    "model": "text-to-image/sd-xl",
    "provider": "wavespeed-ai",
    "result": [
      "https://cdn.example.com/output.mp4"
    ],
    "createdAt": "2026-04-04T12:00:00.000Z",
    "submittedAt": "2026-04-04T12:00:01.000Z",
    "completedAt": "2026-04-04T12:00:05.000Z"
  }
}
```

**`data.result` 格式（SUCCESS 时）：**

| 场景 | 类型 | 示例 |
|------|------|------|
| 图/视频/音频等 URL 输出 | `string[]` | `["https://cdn.example.com/out.mp4"]` |
| 少数同步任务（含 usage 等） | `object` | `{ "output": ["https://..."], "usage": { "total_tokens": 128 } }` |

裸 URL 不再以单个 `string` 返回；查询接口与业务回调均经 `normalizeTaskResultPayload` 统一。

<a id="architecture-45"></a>

#### 查询任务列表

```
GET /v1/tasks?status=SUCCESS&model=text-to-image/sd-xl&page=1&pageSize=20
X-API-Key: <api_key>
```

**Response（200 OK）：**

```json
{
  "code": 0,
  "data": {
    "items": [ ... ],
    "total": 156,
    "page": 1,
    "pageSize": 20
  }
}
```

<a id="architecture-46"></a>

#### 取消任务

```
POST /v1/tasks/:taskId/cancel
X-API-Key: <api_key>
```

**Response（200 OK）：**

```json
{
  "code": 0,
  "message": "Task cancellation requested",
  "data": {
    "taskId": "01HXYZ1234567890ABCDEF",
    "status": "CANCELLED"
  }
}
```

<a id="architecture-47"></a>

#### 回调重放（管理端）

```
POST /v1/admin/tasks/:taskId/replay-callback
X-Service-Token: <service_token>
```

<a id="architecture-48"></a>

#### 错误码定义

| 错误码 | HTTP Status | 说明 |
|--------|-------------|------|
| 0 | 200/202 | 成功 |
| 1001 | 400 | 参数校验失败 |
| 1002 | 400 | 不支持的模型 |
| 1003 | 409 | 重复提交（幂等命中） |
| 2001 | 401 | 未授权 |
| 2002 | 403 | 权限不足 |
| 3001 | 404 | 任务不存在 |
| 3002 | 409 | 任务状态不允许此操作 |
| 4001 | 500 | 厂商调用失败 |
| 4002 | 503 | 厂商限流 |
| 4003 | 504 | 厂商超时 |
| 5001 | 500 | 内部错误 |
| 5002 | 503 | 服务不可用 |

<a id="architecture-49"></a>

#### 回调 Payload 格式

业务方收到的 POST 请求：

```
POST https://api.example.com/webhooks/model-hub
Content-Type: application/json
X-ModelHub-Signature: sha256=xxxxxxxxxxxxx
X-ModelHub-Timestamp: 1712236800
X-ModelHub-TaskId: 01HXYZ1234567890ABCDEF
X-ModelHub-Event: task.completed
```

```json
{
  "taskId": "01HXYZ1234567890ABCDEF",
  "status": "SUCCESS",
  "result": [
    "https://cdn.example.com/output.mp4"
  ],
  "error": null,
  "completedAt": "2026-04-04T12:00:05.000Z"
}
```

> **result 格式说明**：媒体类（图/视频/音频）成功结果统一为 **URL 字符串数组**；不再返回单个 URL 字符串。少数同步任务可能仍为结构化对象（如 `{ "output": [...], "usage": {...} }`）。

---


<a id="architecture-50"></a>

### 任务状态机设计

<a id="architecture-51"></a>

#### 状态定义

| 状态 | 说明 | 进入条件 |
|------|------|----------|
| `PENDING` | 任务已创建，等待消费 | 创建任务 |
| `SUBMITTED` | 已提交到厂商 | Worker 成功调用厂商 API |
| `PROCESSING` | 厂商处理中 | 轮询发现厂商状态为处理中 |
| `SUCCESS` | 任务成功 | 厂商返回成功结果 |
| `FAILED` | 任务失败 | 厂商返回失败 / 不可重试错误 |
| `TIMEOUT` | 任务超时 | 超过最大轮询次数或时长 |
| `CANCELLED` | 任务已取消 | 用户请求取消 |

<a id="architecture-52"></a>

#### 合法状态流转

```
                            ┌──────────────┐
                            │   PENDING    │
                            └──────┬───────┘
                                   │
                        ┌──────────┼──────────┐
                        │          │          │
                        ▼          ▼          ▼
                   ┌─────────┐  ┌──────┐  ┌──────────┐
                   │SUBMITTED│  │FAILED│  │CANCELLED │
                   └────┬────┘  └──────┘  └──────────┘
                        │
                 ┌──────┼──────┐
                 │      │      │
                 ▼      ▼      ▼
           ┌──────────┐ │  ┌──────┐  ┌────────┐  ┌──────────┐
           │PROCESSING│ │  │FAILED│  │TIMEOUT │  │CANCELLED │
           └────┬─────┘ │  └──────┘  └────────┘  └──────────┘
                │       │
          ┌─────┼───────┤
          │     │       │
          ▼     ▼       ▼
      ┌───────┐ │  ┌──────┐  ┌────────┐
      │SUCCESS│ │  │FAILED│  │TIMEOUT │
      └───────┘    └──────┘  └────────┘
```

<a id="architecture-53"></a>

#### 状态流转约束

```typescript
const VALID_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  [TaskStatus.PENDING]:    [TaskStatus.SUBMITTED, TaskStatus.FAILED, TaskStatus.CANCELLED],
  [TaskStatus.SUBMITTED]:  [TaskStatus.PROCESSING, TaskStatus.SUCCESS, TaskStatus.FAILED, TaskStatus.TIMEOUT, TaskStatus.CANCELLED],
  [TaskStatus.PROCESSING]: [TaskStatus.SUCCESS, TaskStatus.FAILED, TaskStatus.TIMEOUT],
  [TaskStatus.SUCCESS]:    [],  // 终态
  [TaskStatus.FAILED]:     [],  // 终态
  [TaskStatus.TIMEOUT]:    [],  // 终态
  [TaskStatus.CANCELLED]:  [],  // 终态
};
```

<a id="architecture-54"></a>

#### 并发安全保障

使用**条件更新 + 乐观锁**避免并发覆盖：

```typescript
async transitionStatus(taskId: string, fromStatus: TaskStatus, toStatus: TaskStatus, update: object) {
  const result = await this.taskModel.findOneAndUpdate(
    {
      taskId,
      status: fromStatus,       // 条件：当前状态必须匹配
      version: currentVersion,  // 乐观锁
    },
    {
      $set: { status: toStatus, ...update },
      $inc: { version: 1 },
    },
    { new: true },
  );

  if (!result) {
    throw new ConflictException('Task status transition conflict');
  }
  return result;
}
```

---


<a id="architecture-55"></a>

### 定时轮询策略

<a id="architecture-56"></a>

#### 轮询调度器

```typescript
@Injectable()
class PollingScheduler {
  // 每 30 秒触发一次
  @Cron('*/30 * * * * *')
  async handlePolling() {
    const lockKey = 'model-hub:polling:lock';
    const locked = await this.redisLock.acquire(lockKey, 30000); // 30s 锁
    if (!locked) return; // 其他实例已在处理

    try {
      await this.pollingService.pollPendingTasks();
    } finally {
      await this.redisLock.release(lockKey);
    }
  }
}
```

<a id="architecture-57"></a>

#### 动态轮询间隔

```typescript
// 根据任务已等待时间动态调整轮询间隔
function calculateNextPollInterval(task: Task): number {
  const elapsed = Date.now() - task.submittedAt.getTime();
  const config = task.providerConfig.pollingConfig;

  if (elapsed < 60_000) {
    return config.minInterval;          // 前 1min：快轮询（30s）
  } else if (elapsed < 300_000) {
    return 30_000;                      // 1-5min：30s
  } else if (elapsed < 600_000) {
    return 45_000;                      // 5-10min：45s
  } else {
    return Math.min(60_000, config.maxInterval); // 10min+：60s
  }
}
```

<a id="architecture-58"></a>

#### 批量轮询实现

```typescript
async pollPendingTasks() {
  const batchSize = 200;
  const tasks = await this.taskModel.find({
    status: { $in: [TaskStatus.SUBMITTED, TaskStatus.PROCESSING] },
    'polling.nextPollAt': { $lte: new Date() },
  })
  .sort({ 'polling.nextPollAt': 1 })
  .limit(batchSize)
  .lean();

  // 按 provider 分组并行处理
  const grouped = groupBy(tasks, 'provider');
  await Promise.allSettled(
    Object.entries(grouped).map(([provider, providerTasks]) =>
      this.pollProviderTasks(provider, providerTasks)
    )
  );
}
```

<a id="architecture-59"></a>

#### 超时与异常处理

- **任务超时**：`pollCount >= maxPollCount` 或 `elapsed >= maxDuration` → 标记 `TIMEOUT`
- **厂商 429**：该厂商所有任务 `nextPollAt` 延后 60s
- **厂商 5xx**：延后 30s + 触发熔断计数
- **熔断**：连续 N 次失败后暂停该厂商轮询 5 分钟

<a id="architecture-60"></a>

#### 轮询查询失败优雅重试 ★ v2.4 新增

> **背景**：`queryTask` 调用厂商 API 查询任务状态时，可能因厂商临时故障（502/503/429 等）抛出异常。v2.4 之前，异常直接 re-throw，`nextPollAt` 和 `pollCount` 均未更新，导致下一个 30s cron 周期立即重新拉取该任务"暴力重试"，产生大量 ERROR 日志且无退避。

<a id="architecture-61"></a>

##### 设计原则

| 原则 | 说明 |
|------|------|
| **复用 `mapError`** | 所有 Adapter 已实现 `mapError(err) → { code, message, retryable }`，轮询阶段直接复用，无需新增判断逻辑 |
| **可重试 vs 不可重试** | `retryable: true`（429/5xx）→ 退避重试；`retryable: false`（400/401/403）→ 直接标记 `FAILED` |
| **不消耗 pollCount** | 可重试错误使用 `deferNextPoll`（仅推迟 `nextPollAt`），不递增 `pollCount`，避免因上游临时故障导致任务被误判超时 |
| **退避策略** | `backoffMs = min(currentPollInterval × 2, maxIntervalMs)`，给上游恢复时间 |
| **及时释放资源** | 异常时提前释放并发令牌（`concToken`），避免占用并发槽位 |

<a id="architecture-62"></a>

##### 处理流程
    │
    ├── 释放并发令牌（concToken）
    │
    ├── adapter.mapError(err) → { code, message, retryable }
    │
    ├─── retryable === true ──────────────────────────────┐
    │    │                                                 │
    │    ├── 计算退避时间 backoffMs                         │
    │    │   = min(pollInterval × 2, maxIntervalMs)       │
    │    │                                                 │
    │    ├── deferNextPoll(taskId, backoffMs)              │
    │    │   → 仅更新 nextPollAt，不增加 pollCount          │
    │    │                                                 │
    │    ├── 记录 POLL_RESULT 时间线事件                    │
    │    │   { providerStatus: 'error', retryable: true,  │
    │    │     errorCode, nextRetryMs }                    │
    │    │                                                 │
    │    └── WARN 日志（非 ERROR，减少告警噪音）             │
    │                                                      │
    └─── retryable === false ─────────────────────────────┐
         │                                                 │
         ├── updateStatus → FAILED                         │
         │   { code, message, retryable: false }           │
         │                                                 │
         ├── metrics.taskFailedTotal.inc(...)               │
         │                                                 │
         ├── 记录 TASK_FAILED 时间线事件                    │
         │                                                 │
         └── 发射 system.task_failed + provider_error 事件  │
```

#### 12.5.3 各 Adapter `mapError` 可重试判定（已有实现）
|---------|-----------|-----------|
| WaveSpeed | `status === 429 \|\| status >= 500` | `WAVESPEED_502` |
| Cloudwise | `status === 429 \|\| status >= 500` | `CLOUDWISE_503` |
| Akool | `status === 429 \|\| status >= 500` | `AKOOL_502` |
| MiniMax | `status === 429 \|\| status >= 500` | `MINIMAX_429` |
| Seedance | `status === 429 \|\| status >= 500` | `SEEDANCE_500` |
| Tencent | `RequestLimitExceeded \|\| InternalError` | `TENCENT_RequestLimitExceeded` |
| Wan | `status === 429 \|\| status >= 500` | `WAN_502` |

#### 12.5.4 与现有机制的对比
|------|---------|---------|------|
| **提交阶段**（FeatureQueueProcessor） | Bull 队列自动重试 | Bull 内置指数退避 | `retryable` 时 throw → Bull 重试 |
| **轮询阶段**（PollingService）★ v2.4 | `deferNextPoll` 推迟 | `pollInterval × 2`，上限 `maxIntervalMs` | 不消耗 pollCount |
| **轮询限流** | `deferNextPoll` 推迟 | 固定 500ms / 1000ms | QPS/并发超限时 |
| **回调阶段**（CallbackProcessor） | Bull 队列自动重试 | 指数退避，超限进死信 | `maxRetries` 配置 |

#### 12.5.5 关键代码（`polling.service.ts` `pollSingleTask` catch 块）
} catch (err: any) {
  // 提前释放并发令牌
  if (concToken) {
    await this.rateLimiter.releaseConcurrent(...);
    concToken = null;
  }

  const mapped = adapter.mapError(err);

  if (mapped.retryable) {
    // 可重试：退避调度，不消耗 pollCount
    const backoffMs = Math.min(
      (task.polling?.pollInterval ?? this.config.polling.defaultIntervalMs) * 2,
      this.config.polling.maxIntervalMs,
    );
    await this.taskRepo.deferNextPoll(task.taskId, backoffMs);
    // 记录时间线 + WARN 日志
  } else {
    // 不可重试：直接标记 FAILED + 发射事件
    await this.taskRepo.updateStatus(task.taskId, [...], TaskStatus.FAILED, { error: mapped });
  }
  return;
}
```

---


<a id="architecture-63"></a>

### 回调可靠性设计

<a id="architecture-64"></a>

#### 签名算法

```typescript
function generateSignature(secret: string, timestamp: number, body: string): string {
  const signaturePayload = `${timestamp}.${body}`;
  return crypto
    .createHmac('sha256', secret)
    .update(signaturePayload)
    .digest('hex');
}

// 回调请求头
headers = {
  'Content-Type': 'application/json',
  'X-ModelHub-Signature': `sha256=${signature}`,
  'X-ModelHub-Timestamp': timestamp.toString(),
  'X-ModelHub-TaskId': taskId,
  'X-ModelHub-Event': 'task.completed',
};
```

<a id="architecture-65"></a>

#### 回调发送

```typescript
async sendCallback(taskId: string) {
  const task = await this.taskModel.findOne({ taskId });
  const payload = this.buildCallbackPayload(task);
  const bodyStr = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const secret = task.callback.secret || this.configService.get('DEFAULT_CALLBACK_SECRET');
  const signature = this.generateSignature(secret, timestamp, bodyStr);

  try {
    const response = await this.httpClient.post(task.callback.url, payload, {
      headers: { ... },
      timeout: 10000,  // 10s 超时
    });

    await this.logCallback(taskId, task.callback.url, attempt, payload, response, true);
    await this.updateCallbackStatus(taskId, 'SUCCESS');
  } catch (error) {
    await this.logCallback(taskId, task.callback.url, attempt, payload, error, false);
    throw error; // Bull 自动重试
  }
}
```

<a id="architecture-66"></a>

#### 重试策略

| 重试次数 | 延迟时间 | 累计等待 |
|---------|---------|---------|
| 第 1 次 | 1 分钟 | 1 分钟 |
| 第 2 次 | 5 分钟 | 6 分钟 |
| 第 3 次 | 15 分钟 | 21 分钟 |
| 第 4 次 | 1 小时 | 1 小时 21 分 |
| 第 5 次 | 6 小时 | 7 小时 21 分 |
| 第 6 次 | 24 小时 | 31 小时 21 分 |

<a id="architecture-67"></a>

#### 死信处理

- 超过 6 次重试后，任务回调状态标记为 `DEAD_LETTER`
- 进入 `dead-letter` 队列保留
- 提供管理端接口 `POST /v1/admin/tasks/:taskId/replay-callback` 手动重放
- 告警通知运维人员

<a id="architecture-68"></a>

#### 安全防护

- **URL 白名单**：可配置允许回调的域名列表
- **SSRF 防护**：禁止回调到内网地址（`10.x`、`192.168.x`、`127.0.0.1`、`localhost`）
- **防重放**：业务方校验 timestamp 在 5 分钟窗口内
- **签名校验**：业务方使用 `callbackSecret` 验证签名完整性

---


<a id="architecture-69"></a>

### 安全方案

<a id="architecture-70"></a>

#### 输入校验

```typescript
// 使用 class-validator + class-transformer
class CreateTaskDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  model: string;

  @IsObject()
  @ValidateNested()
  input: Record<string, any>;

  @IsUrl({ protocols: ['https'] })
  @MaxLength(500)
  callbackUrl: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  callbackSecret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotencyKey?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  priority?: number;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}
```

<a id="architecture-71"></a>

#### 鉴权方案

| 场景 | 方案 | Header |
|------|------|--------|
| 外部业务方 | API Key 鉴权 | `X-API-Key` |
| 内部微服务 | Service Token | `X-Service-Token` |
| 管理端 | JWT + **细粒度权限** | `Authorization: Bearer` |

<a id="architecture-72"></a>

##### 管理端权限模型（与实现对齐）

- **认证**：`AdminJwtGuard` 校验 JWT，载荷中含用户标识及角色列表等。
- **授权**：多数管理接口使用 **`PermissionGuard`** + 装饰器 **`@RequirePermissions('resource:action')`**（如 `task:read`、`billing:read`、`menu:create`）。权限字符串来自 **`permissions`** 集合，由角色引用。
- **超级管理员**：角色名包含 **`super_admin`** 时视为拥有全部能力（与前端 `PermissionRoute` 一致）；权限列表含 **`*`** 时视为通配。
- **菜单可见性**：侧边栏由 **`GET /api/v1/admin/menu`** 返回；优先按角色绑定的 **菜单 key** 过滤（`MenuRegistryService.getFilteredMenuTreeByKeys`）；若无绑定菜单则回退为按权限码过滤（`getFilteredMenuTree`）。持久化见 **`menu_configs`** 集合及 **菜单管理 API** ` /api/v1/admin/menus`。
- **审计**：敏感操作应记入 `audit_logs`（具体埋点以各 Service 为准）。

> 早期「仅 `admin` / `operator` / `viewer` + `RolesGuard`」的三角色模型已被 **多角色 + 权限码 + 可选菜单 key** 替代；遗留文档提及 `RolesGuard` 处请以本段为准。

<a id="architecture-73"></a>

#### 限流策略

```typescript
// 全局限流
@UseGuards(ThrottlerGuard)
@Throttle(100, 60)  // 每分钟 100 次
class TaskController { ... }

// 租户级限流（Redis 滑动窗口）
@UseGuards(TenantRateLimitGuard)
@TenantRateLimit({ points: 500, duration: 60 })  // 每租户每分钟 500 次
async createTask() { ... }
```

<a id="architecture-74"></a>

#### 日志脱敏

```typescript
// 敏感字段列表
const SENSITIVE_FIELDS = ['apiKey', 'secret', 'password', 'token', 'callbackSecret', 'credentials'];

// 日志输出前自动脱敏
function sanitizeLog(data: any): any {
  // 递归遍历，将敏感字段值替换为 '***'
}
```

<a id="architecture-75"></a>

#### CORS 配置

```typescript
app.enableCors({
  origin: configService.get<string[]>('ALLOWED_ORIGINS'),  // 白名单
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'X-API-Key', 'X-Service-Token', 'X-Idempotency-Key'],
});
```

---


<a id="architecture-76"></a>

### 可观测与告警

<a id="architecture-77"></a>

#### 核心 Metrics（Prometheus）

| 指标名 | 类型 | 标签 | 说明 |
|--------|------|------|------|
| `modelhub_task_created_total` | Counter | `model`, `provider`, `tenant` | 任务创建数 |
| `modelhub_task_completed_total` | Counter | `model`, `provider`, `status` | 任务完成数（按状态） |
| `modelhub_task_duration_seconds` | Histogram | `model`, `provider` | 任务端到端时长 |
| `modelhub_provider_request_total` | Counter | `provider`, `method`, `status_code` | 厂商 API 调用数 |
| `modelhub_provider_request_duration` | Histogram | `provider`, `method` | 厂商 API 延迟 |
| `modelhub_queue_depth` | Gauge | `queue` | 队列积压数量 |
| `modelhub_queue_processing` | Gauge | `queue` | 正在处理数量 |
| `modelhub_callback_total` | Counter | `status` | 回调发送数 |
| `modelhub_callback_retry_total` | Counter | - | 回调重试数 |
| `modelhub_polling_batch_size` | Histogram | `provider` | 每批轮询任务数 |

<a id="architecture-78"></a>

#### 统一错误日志系统

<a id="architecture-79"></a>

##### ErrorLogger 工具类

项目使用统一的 `ErrorLogger` 工具类记录所有错误，确保错误信息完整、格式统一、易于排查。

**核心特性：**
- 结构化错误信息（错误码、消息、堆栈、上下文）
- 统一的日志格式
- 自动提取堆栈跟踪
- 支持丰富的上下文信息（taskId、provider、model、featureType 等）
- 区分错误日志（logError）和警告日志（logWarning）
- 自动提取 HTTP 错误详情

**使用示例：**

```typescript
import { ErrorLogger } from '../common/utils/error-logger.util';

// 记录错误（带堆栈和上下文）
ErrorLogger.logError(
  this.logger,
  error,
  {
    taskId: task.taskId,
    provider: task.provider,
    model: task.model,
    featureType: task.featureType,
  },
  'Provider submit failed',
);

// 记录警告
ErrorLogger.logWarning(
  this.logger,
  'Rate limited, will retry',
  { provider: 'wavespeed-ai', qps: 15 },
);
```

**日志输出格式：**

```
[ERROR] Provider submit failed [WAVESPEED_429] Rate limit exceeded | taskId=01JXXX, provider=wavespeed-ai, model=flux-2-pro/text-to-image, featureType=image_generate | retryable=true | HTTP 429 | POST https://api.wavespeed.ai/v1/predictions
Error: Rate limit exceeded
    at WaveSpeedAdapter.submitTask (wavespeed.adapter.ts:45:15)
    at FeatureQueueProcessor.submitToProvider (feature-queue.processor.ts:89:28)
    ...
```

<a id="architecture-80"></a>

##### 错误码体系

项目定义了完整的错误码体系（`src/common/constants/error-codes.ts`），按类别划分：

| 错误码范围 | 类别 | 示例 |
|-----------|------|------|
| 1000-1999 | 客户端错误 | `INVALID_INPUT`, `MISSING_REQUIRED_FIELD` |
| 2000-2999 | 认证授权错误 | `UNAUTHORIZED`, `FORBIDDEN` |
| 3000-3999 | 资源错误 | `TASK_NOT_FOUND`, `MODEL_NOT_FOUND` |
| 4000-4999 | 厂商错误 | `PROVIDER_UNAVAILABLE`, `PROVIDER_RATE_LIMITED` |
| 5000-5999 | 服务器错误 | `INTERNAL_ERROR`, `DATABASE_ERROR` |

**工具函数：**
- `isRetryableError(errorCode)` - 判断错误是否可重试
- `getHttpStatusForErrorCode(errorCode)` - 获取对应的 HTTP 状态码

<a id="architecture-81"></a>

##### 错误日志覆盖范围

所有核心服务和厂商适配器已完成错误日志更新：

**核心服务：**
- 全局异常过滤器（`global-exception.filter.ts`）
- 队列处理器（`feature-queue.processor.ts`）
- 轮询服务（`polling.service.ts`）
- 回调处理器（`callback.processor.ts`）
- 任务服务（`task.service.ts`）
- 管理后台认证（`admin-auth.service.ts`）

**厂商适配器（100% 覆盖）：**
- WaveSpeed AI
- 腾讯云
- MiniMax
- Akool
- Cloudwise
- Seedance
- 阿里云万相

**详细文档：**
- [错误码定义](#architecture)
- [统一错误日志系统](#architecture-78)
- [错误日志覆盖范围](#architecture-81)

<a id="architecture-82"></a>

#### 日志规范

```json
{
  "level": "info",
  "timestamp": "2026-04-04T12:00:00.000Z",
  "traceId": "abc-123",
  "taskId": "01HXYZ...",
  "tenantId": "tenant_001",
  "module": "TaskSubmitProcessor",
  "event": "task.submitted",
  "provider": "replicate",
  "providerTaskId": "pred_xxx",
  "latencyMs": 450,
  "message": "Task submitted to provider successfully"
}
```

<a id="architecture-83"></a>

#### 告警规则

| 告警 | 条件 | 严重级别 | 通知方式 |
|------|------|---------|---------|
| 任务失败率过高 | 5 分钟内失败率 > 10% | P1 | Slack + 短信 |
| 队列积压 | queue depth > 5000 持续 5 分钟 | P2 | Slack |
| 回调失败率过高 | 5 分钟内回调失败率 > 20% | P2 | Slack |
| 厂商超时率突增 | 单厂商 5 分钟超时率 > 30% | P1 | Slack + 短信 |
| 轮询延迟 | 平均轮询延迟 > 60s | P3 | Slack |
| Redis 连接异常 | 连接数 < 1 | P0 | 电话 + Slack |
| MongoDB 延迟 | 查询 P99 > 1s | P2 | Slack |

---


<a id="architecture-84"></a>

### 测试策略

<a id="architecture-85"></a>

#### 测试金字塔

| 层级 | 覆盖内容 | 工具 | 覆盖率要求 |
|------|---------|------|-----------|
| **单元测试** | Service、Adapter、工具函数 | Jest | > 80% |
| **集成测试** | Controller + DB + Queue | Jest + MongoDB Memory | > 60% |
| **端到端测试** | 完整流程（提交→轮询→回调） | Jest + Supertest | 核心流程 100% |
| **压测** | 吞吐量、延迟、稳定性 | k6 / Artillery | - |
| **故障演练** | Redis 断连、厂商超时 | 手动注入 | - |

<a id="architecture-86"></a>

#### 单元测试重点

- 状态机流转合法性
- Adapter 请求/响应映射
- 签名生成与校验
- 幂等检查逻辑
- 轮询间隔计算
- 输入校验 DTO

<a id="architecture-87"></a>

#### 集成测试重点

- 任务创建到入队全流程
- Worker 消费并更新状态
- 轮询调度并状态同步
- 回调发送与重试
- 并发状态更新冲突处理
- 死信队列处理

<a id="architecture-88"></a>

#### 压测场景

- 提交接口峰值：5000 TPS 持续 5 分钟
- 队列积压恢复：堆积 10 万 Job 后观察恢复时间
- 回调风暴：1000 个任务同时完成触发回调
- 长时间稳定性：72 小时持续运行

---


<a id="architecture-89"></a>

### 关键风险与规避

| 风险 | 影响 | 规避措施 |
|------|------|---------|
| 厂商 API 不稳定 | 任务失败率上升 | 熔断 + 降级 + 多厂商 Fallback |
| 队列堆积 | 任务延迟增大 | 弹性扩容 Worker + 优先级 + 超时剔除 |
| 回调不可靠 | 业务方丢失结果 | 签名 + 6 级重试 + Dead-letter + 手动重放 |
| 状态不一致 | 重复处理/丢失 | 严格状态机 + 条件更新 + 幂等键 |
| 成本不可控 | 超预算 | 配额限制 + 预算阈值告警 + 模型路由策略 |
| Redis 宕机 | 队列不可用 | Redis Cluster / Sentinel + 本地降级 |
| MongoDB 性能 | 查询慢 | 合理索引 + 读写分离 + 分片（大规模） |
| 单点故障 | 轮询停止 | 多实例 + 分布式锁 + 健康检查 |

---


<a id="architecture-90"></a>

### 队列消费情况统计

> ★ v2.0 新增：对每个功能队列、每个厂商级子队列的排队/消费情况进行实时采集与展示。

<a id="architecture-91"></a>

#### 采集机制

```typescript
@Injectable()
class QueueStatsCollector {
  // 每 30 秒采集一次所有队列的 jobCounts
  @Cron('*/30 * * * * *')
  async collectQueueSnapshots() {
    const lock = await this.redisLock.acquire('queue-stats-lock', 25000);
    if (!lock) return;

    try {
      const queues = this.queueRegistry.getAllQueues();
      for (const { name, queue, featureType, provider } of queues) {
        const counts = await queue.getJobCounts();
        const prevSnapshot = await this.getLastSnapshot(name);

        await this.queueSnapshotRepo.create({
          timestamp: new Date(),
          queueName: name,
          featureType,
          provider,
          waiting: counts.waiting,
          active: counts.active,
          completed: counts.completed,
          failed: counts.failed,
          delayed: counts.delayed,
          paused: counts.paused,
          depth: counts.waiting + counts.delayed,
          throughputPerMin: this.calcThroughput(prevSnapshot, counts),
        });
      }
    } finally {
      await this.redisLock.release('queue-stats-lock');
    }
  }
}
```

<a id="architecture-92"></a>

#### 实时查询接口

```
GET /v1/admin/queues/stats
X-Service-Token: <token>
```

**Response：**

```json
{
  "code": 0,
  "data": {
    "queues": [
      {
        "queueName": "image-generate:wavespeed-ai",
        "featureType": "image_generate",
        "provider": "wavespeed-ai",
        "waiting": 23,
        "active": 10,
        "completed": 15680,
        "failed": 42,
        "delayed": 5,
        "depth": 28,
        "throughputPerMin": 34.5
      },
      {
        "queueName": "image-generate:cloudwise",
        "featureType": "image_generate",
        "provider": "cloudwise",
        "waiting": 0,
        "active": 45,
        "completed": 89200,
        "failed": 12,
        "delayed": 0,
        "depth": 0,
        "throughputPerMin": 120.3
      }
    ],
    "summary": {
      "totalDepth": 56,
      "totalActive": 78,
      "totalThroughputPerMin": 245.8,
      "byFeature": {
        "image_generate": { "depth": 28, "active": 55, "throughputPerMin": 154.8 },
        "image_to_video": { "depth": 12, "active": 8, "throughputPerMin": 45.2 },
        "character_swap": { "depth": 10, "active": 10, "throughputPerMin": 32.1 },
        "video_upscale": { "depth": 6, "active": 5, "throughputPerMin": 13.7 }
      }
    },
    "snapshotAt": "2026-04-04T12:00:30.000Z"
  }
}
```

<a id="architecture-93"></a>

#### 历史趋势查询

```
GET /v1/admin/queues/stats/history?queueName=image-generate:wavespeed-ai&from=2026-04-04T00:00:00Z&to=2026-04-04T23:59:59Z&interval=5m
```

返回按时间间隔聚合的队列深度、吞吐量趋势数据，供 Dashboard 绘图。

<a id="architecture-94"></a>

#### 告警规则集成

| 指标 | 告警条件 | 级别 |
|------|---------|------|
| 队列深度 | 任意功能队列 depth > 1000 持续 5 分钟 | P2 |
| 队列深度 | 任意厂商队列 depth > 5000 持续 3 分钟 | P1 |
| 吞吐量 | 某队列 throughputPerMin 降为 0 持续 5 分钟 | P1 |
| 失败率 | 某队列 failed/(completed+failed) > 10% 持续 5 分钟 | P2 |

<a id="architecture-95"></a>

#### Prometheus Metrics 导出

```typescript
// 为每个队列导出 Gauge
modelhub_queue_depth{queue="image-generate:wavespeed-ai", feature="image_generate", provider="wavespeed-ai"}
modelhub_queue_active{queue="image-generate:wavespeed-ai", feature="image_generate", provider="wavespeed-ai"}
modelhub_queue_throughput_per_min{queue="image-generate:wavespeed-ai", feature="image_generate", provider="wavespeed-ai"}
modelhub_queue_failed_total{queue="image-generate:wavespeed-ai", feature="image_generate", provider="wavespeed-ai"}
```

---


<a id="architecture-96"></a>

### 任务数据聚合统计

> ★ v2.0 新增：按功能、模型、厂商维度进行每日/每月数据聚合，支持运营分析和成本核算。

<a id="architecture-97"></a>

#### 聚合维度

| 维度 | 字段 | 示例 |
|------|------|------|
| 时间 | date / month | `"2026-04-04"` / `"2026-04"` |
| 功能 | featureType | `"image_generate"` |
| 厂商 | provider | `"wavespeed-ai"` |
| 模型 | model | `"wavespeed-ai/flux-2-pro/text-to-image"` |

<a id="architecture-98"></a>

#### 聚合指标

| 指标类别 | 具体指标 |
|---------|---------|
| **任务量** | totalCount, successCount, failedCount, timeoutCount, cancelledCount |
| **成功率** | successRate = successCount / totalCount |
| **时长** | avgQueueWaitMs, avgProviderProcessMs, avgTotalE2eMs |
| **分位数** | p50E2eMs, p95E2eMs, p99E2eMs, maxE2eMs |
| **回调** | callbackSuccessCount, callbackFailedCount |

<a id="architecture-99"></a>

#### 聚合调度

```typescript
@Injectable()
class StatsAggregationScheduler {
  // 每日 01:00 聚合前一天的数据
  @Cron('0 1 * * *')
  async aggregateDailyStats() {
    const yesterday = this.getYesterdayDateString();
    await this.statsService.aggregateDaily(yesterday);
  }

  // 每月 1 号 02:00 聚合上个月的数据
  @Cron('0 2 1 * *')
  async aggregateMonthlyStats() {
    const lastMonth = this.getLastMonthString();
    await this.statsService.aggregateMonthly(lastMonth);
  }
}
```

<a id="architecture-100"></a>

#### 每日聚合实现（MongoDB Aggregation Pipeline）

```typescript
async aggregateDaily(date: string) {
  const startOfDay = new Date(`${date}T00:00:00.000Z`);
  const endOfDay   = new Date(`${date}T23:59:59.999Z`);

  const pipeline = [
    { $match: { createdAt: { $gte: startOfDay, $lte: endOfDay } } },
    {
      $group: {
        _id: { featureType: '$featureType', provider: '$provider', model: '$model' },
        totalCount: { $sum: 1 },
        successCount: { $sum: { $cond: [{ $eq: ['$status', 'SUCCESS'] }, 1, 0] } },
        failedCount: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } },
        timeoutCount: { $sum: { $cond: [{ $eq: ['$status', 'TIMEOUT'] }, 1, 0] } },
        cancelledCount: { $sum: { $cond: [{ $eq: ['$status', 'CANCELLED'] }, 1, 0] } },
        avgQueueWaitMs: { $avg: '$timing.queueWaitMs' },
        avgProviderProcessMs: { $avg: '$timing.providerProcessMs' },
        avgTotalE2eMs: { $avg: '$timing.totalE2eMs' },
        allE2eMs: { $push: '$timing.totalE2eMs' },
        callbackSuccessCount: {
          $sum: { $cond: [{ $eq: ['$callback.status', 'SUCCESS'] }, 1, 0] }
        },
        callbackFailedCount: {
          $sum: { $cond: [{ $in: ['$callback.status', ['FAILED', 'DEAD_LETTER']] }, 1, 0] }
        },
      },
    },
    // 后续在应用层计算分位数 (p50/p95/p99)
  ];

  const results = await this.taskModel.aggregate(pipeline);

  for (const row of results) {
    const percentiles = this.calcPercentiles(row.allE2eMs);
    await this.dailyStatsModel.findOneAndUpdate(
      {
        date,
        featureType: row._id.featureType,
        provider: row._id.provider,
        model: row._id.model,
      },
      {
        $set: {
          ...row,
          p50E2eMs: percentiles.p50,
          p95E2eMs: percentiles.p95,
          p99E2eMs: percentiles.p99,
          maxE2eMs: percentiles.max,
          updatedAt: new Date(),
        },
      },
      { upsert: true },
    );
  }
}
```

<a id="architecture-101"></a>

#### 统计查询接口

```
GET /v1/admin/stats/daily?date=2026-04-04&featureType=image_generate
GET /v1/admin/stats/daily?from=2026-04-01&to=2026-04-04&provider=wavespeed-ai

GET /v1/admin/stats/monthly?month=2026-04&featureType=image_to_video
GET /v1/admin/stats/monthly?from=2026-01&to=2026-04
```

**Response 示例：**

```json
{
  "code": 0,
  "data": [
    {
      "date": "2026-04-04",
      "featureType": "image_generate",
      "provider": "wavespeed-ai",
      "model": "wavespeed-ai/flux-2-pro/text-to-image",
      "totalCount": 12580,
      "successCount": 12320,
      "failedCount": 210,
      "timeoutCount": 50,
      "successRate": 0.979,
      "avgQueueWaitMs": 230,
      "avgProviderProcessMs": 4520,
      "avgTotalE2eMs": 4980,
      "p50E2eMs": 3200,
      "p95E2eMs": 8900,
      "p99E2eMs": 15200,
      "maxE2eMs": 42000
    }
  ]
}
```

<a id="architecture-102"></a>

#### 对比分析

支持同一模型在不同厂商之间的性能/成功率对比：

```
GET /v1/admin/stats/compare?model=text-to-image&from=2026-04-01&to=2026-04-04
```

返回 wavespeed-ai / cloudwise / akool 在同一模型上的并排数据，辅助厂商切换决策。

---


<a id="architecture-103"></a>

### 任务时长精确跟踪

> ★ v2.0 新增：记录每条任务在各阶段的精确时间点，计算等待时长和实际处理时长。

<a id="architecture-104"></a>

#### 时长指标定义

| 指标 | 计算方式 | 说明 |
|------|---------|------|
| **排队等待时长** | `dequeuedAt - enqueuedAt` | 任务在 Bull 队列中等待被消费的时间 |
| **厂商处理时长** | `providerCompletedAt - submittedAt` | 从提交厂商到厂商返回结果的时间 |
| **端到端总时长** | `completedAt - receivedAt` | 从 API 收到请求到任务最终完成的总时间 |
| **回调延迟** | `callbackSentAt - completedAt` | 从任务完成到回调成功发送的时间 |
| **Hub 内部开销** | `totalE2eMs - queueWaitMs - providerProcessMs` | 系统自身消耗的时间 |

<a id="architecture-105"></a>

#### 时间点采集位置

```
Client Request
    │
    ▼ ── receivedAt（API Controller 入口中间件）
    │
TaskService.createTask()
    │ ── enqueuedAt（Bull queue.add() 调用时）
    │
    ▼ ── dequeuedAt（Worker Processor 开始处理时）
    │
Adapter.submitTask()
    │ ── submittedAt（调用厂商 API 前）
    │
    ▼ ── providerStartedAt（厂商返回的开始时间，若提供）
    │
    ▼ ── providerCompletedAt（轮询发现完成时）
    │
    ▼ ── completedAt（Hub 标记 SUCCESS/FAILED 时）
    │
Callback.send()
    │ ── callbackSentAt（回调 2xx 响应时）
```

<a id="architecture-106"></a>

#### 计算字段自动填充

```typescript
// 在 TaskService.transitionStatus 中自动计算
async markCompleted(taskId: string, result: any) {
  const now = new Date();
  const task = await this.taskRepo.findByTaskId(taskId);

  const timing = {
    ...task.timing,
    completedAt: now,
    queueWaitMs: task.timing.dequeuedAt
      ? task.timing.dequeuedAt.getTime() - task.timing.enqueuedAt.getTime()
      : null,
    providerProcessMs: task.timing.submittedAt
      ? now.getTime() - task.timing.submittedAt.getTime()
      : null,
    totalE2eMs: task.timing.receivedAt
      ? now.getTime() - task.timing.receivedAt.getTime()
      : null,
  };

  await this.taskRepo.updateWithCondition(taskId, {
    status: TaskStatus.SUCCESS,
    resultPayload: result,
    timing,
  });
}
```

<a id="architecture-107"></a>

#### 慢任务告警

| 告警 | 条件 | 级别 |
|------|------|------|
| 排队等待过长 | `queueWaitMs > 60000` (1 分钟) | P3 |
| 排队等待严重 | `queueWaitMs > 300000` (5 分钟) | P2 |
| 厂商处理超时 | `providerProcessMs > maxDuration` | P2 |
| 端到端超时 | `totalE2eMs > 2 * 厂商 SLA` | P2 |

<a id="architecture-108"></a>

#### 查询接口

```
GET /v1/tasks/:taskId/timing

Response:
{
  "taskId": "01HXYZ...",
  "timing": {
    "receivedAt": "2026-04-04T12:00:00.000Z",
    "enqueuedAt": "2026-04-04T12:00:00.050Z",
    "dequeuedAt": "2026-04-04T12:00:00.230Z",
    "submittedAt": "2026-04-04T12:00:00.450Z",
    "providerCompletedAt": "2026-04-04T12:00:05.200Z",
    "completedAt": "2026-04-04T12:00:05.210Z",
    "callbackSentAt": "2026-04-04T12:00:05.380Z",
    "queueWaitMs": 180,
    "providerProcessMs": 4750,
    "totalE2eMs": 5210,
    "callbackDelayMs": 170
  }
}
```

---


<a id="architecture-109"></a>

### 任务处理日志时间线

> ★ v2.0 新增：为每条任务记录完整的生命周期事件时间线，便于后续问题排查和链路分析。

<a id="architecture-110"></a>

#### 时间线事件类型

| 事件代码 | 描述 | 触发时机 | detail 示例 |
|---------|------|---------|------------|
| `TASK_CREATED` | 任务创建 | TaskService.createTask | `{ model, provider, featureType }` |
| `TASK_ENQUEUED` | 入队 | Bull queue.add 成功 | `{ queueName, jobId }` |
| `TASK_DEQUEUED` | 出队开始处理 | Worker Processor 入口 | `{ workerId, attempt }` |
| `PROVIDER_SUBMIT_START` | 开始提交厂商 | Adapter.submitTask 调用前 | `{ provider, endpoint }` |
| `PROVIDER_SUBMIT_OK` | 厂商提交成功 | Adapter.submitTask 返回 | `{ providerTaskId, isSync }` |
| `PROVIDER_SUBMIT_FAIL` | 厂商提交失败 | Adapter.submitTask 异常 | `{ errorCode, errorMsg, retryable }` |
| `POLL_START` | 开始轮询 | PollingService 查询前 | `{ pollCount }` |
| `POLL_RESULT` | 轮询结果 | PollingService 查询后 | `{ providerStatus, progress }` |
| `PROVIDER_COMPLETED` | 厂商处理完成 | 轮询发现 completed | `{ result_summary }` |
| `PROVIDER_FAILED` | 厂商处理失败 | 轮询发现 failed | `{ errorCode, errorMsg }` |
| `TASK_SUCCESS` | 任务成功 | 状态变更为 SUCCESS | `{ totalE2eMs }` |
| `TASK_FAILED` | 任务失败 | 状态变更为 FAILED | `{ errorCode, failReason }` |
| `TASK_TIMEOUT` | 任务超时 | 超过最大轮询/时长 | `{ pollCount, elapsedMs }` |
| `TASK_CANCELLED` | 任务取消 | 用户请求取消 | `{ cancelledBy }` |
| `CALLBACK_SEND` | 发送回调 | CallbackService.send 调用 | `{ callbackUrl, attempt }` |
| `CALLBACK_OK` | 回调成功 | 收到 2xx 响应 | `{ responseCode, latencyMs }` |
| `CALLBACK_FAIL` | 回调失败 | 非 2xx / 超时 | `{ responseCode, error, nextRetryAt }` |
| `CALLBACK_DEAD_LETTER` | 回调进入死信 | 超过最大重试 | `{ totalAttempts }` |
| （路由信息） | — | 路由结果挂在 `TASK_CREATED` 的 detail 中 | `{ routingSource, routeId }`（`routeId` 为 `model_routing_rules._id`） |
| `RETRY_ENQUEUED` | 重试入队 | Bull 重试触发 | `{ attempt, delay }` |

<a id="architecture-111"></a>

#### 时间线写入工具

```typescript
@Injectable()
class TaskTimelineService {
  async addEvent(taskId: string, event: string, detail?: object) {
    const now = new Date();
    const lastEvent = await this.getLastEvent(taskId);
    const durationFromPrev = lastEvent
      ? now.getTime() - lastEvent.timestamp.getTime()
      : 0;

    await this.taskModel.updateOne(
      { taskId },
      {
        $push: {
          timeline: {
            event,
            timestamp: now,
            detail: detail || {},
            durationFromPrev,
          },
        },
      },
    );
  }
}
```

<a id="architecture-112"></a>

#### 在各关键节点埋点

```typescript
// TaskService
async createTask(dto) {
  const task = await this.taskRepo.create(taskData);
  await this.timelineService.addEvent(task.taskId, 'TASK_CREATED', {
    model: dto.model, provider, featureType,
  });
  // ...
  await this.timelineService.addEvent(task.taskId, 'TASK_ENQUEUED', {
    queueName, jobId,
  });
}

// Worker Processor
async handleSubmit(job) {
  await this.timelineService.addEvent(job.data.taskId, 'TASK_DEQUEUED', {
    workerId: process.pid, attempt: job.attemptsMade,
  });
  await this.timelineService.addEvent(job.data.taskId, 'PROVIDER_SUBMIT_START', {
    provider: job.data.provider,
  });
  try {
    const result = await adapter.submitTask(request);
    await this.timelineService.addEvent(job.data.taskId, 'PROVIDER_SUBMIT_OK', {
      providerTaskId: result.providerTaskId,
    });
  } catch (error) {
    await this.timelineService.addEvent(job.data.taskId, 'PROVIDER_SUBMIT_FAIL', {
      errorCode: error.code, errorMsg: error.message,
    });
  }
}

// PollingService
async pollTask(task) {
  await this.timelineService.addEvent(task.taskId, 'POLL_START', {
    pollCount: task.polling.pollCount,
  });
  const result = await adapter.queryTask(task.providerTask.providerTaskId);
  await this.timelineService.addEvent(task.taskId, 'POLL_RESULT', {
    providerStatus: result.status, progress: result.progress,
  });
}
```

<a id="architecture-113"></a>

#### 时间线查询接口

```
GET /v1/tasks/:taskId/timeline
```

**Response：**

```json
{
  "code": 0,
  "data": {
    "taskId": "01HXYZ...",
    "timeline": [
      {
        "event": "TASK_CREATED",
        "timestamp": "2026-04-04T12:00:00.000Z",
        "detail": { "model": "wavespeed-ai/flux-2-pro/text-to-image", "provider": "wavespeed-ai", "featureType": "image_generate" },
        "durationFromPrev": 0
      },
      {
        "event": "ROUTE_RESOLVED",
        "timestamp": "2026-04-04T12:00:00.010Z",
        "detail": { "routeId": "text-to-image/flux-2-pro", "provider": "wavespeed-ai", "weight": 100 },
        "durationFromPrev": 10
      },
      {
        "event": "TASK_ENQUEUED",
        "timestamp": "2026-04-04T12:00:00.050Z",
        "detail": { "queueName": "image-generate:wavespeed-ai", "jobId": "job_12345" },
        "durationFromPrev": 40
      },
      {
        "event": "TASK_DEQUEUED",
        "timestamp": "2026-04-04T12:00:00.230Z",
        "detail": { "workerId": 12345, "attempt": 0 },
        "durationFromPrev": 180
      },
      {
        "event": "PROVIDER_SUBMIT_START",
        "timestamp": "2026-04-04T12:00:00.235Z",
        "detail": { "provider": "wavespeed-ai", "endpoint": "/predictions" },
        "durationFromPrev": 5
      },
      {
        "event": "PROVIDER_SUBMIT_OK",
        "timestamp": "2026-04-04T12:00:00.450Z",
        "detail": { "providerTaskId": "pred_abc123", "isSync": false },
        "durationFromPrev": 215
      },
      {
        "event": "POLL_START",
        "timestamp": "2026-04-04T12:00:05.000Z",
        "detail": { "pollCount": 1 },
        "durationFromPrev": 4550
      },
      {
        "event": "POLL_RESULT",
        "timestamp": "2026-04-04T12:00:05.180Z",
        "detail": { "providerStatus": "completed", "progress": 100 },
        "durationFromPrev": 180
      },
      {
        "event": "PROVIDER_COMPLETED",
        "timestamp": "2026-04-04T12:00:05.185Z",
        "detail": { "result_summary": "1 image generated" },
        "durationFromPrev": 5
      },
      {
        "event": "TASK_SUCCESS",
        "timestamp": "2026-04-04T12:00:05.210Z",
        "detail": { "totalE2eMs": 5210 },
        "durationFromPrev": 25
      },
      {
        "event": "CALLBACK_SEND",
        "timestamp": "2026-04-04T12:00:05.300Z",
        "detail": { "callbackUrl": "https://api.example.com/webhooks", "attempt": 0 },
        "durationFromPrev": 90
      },
      {
        "event": "CALLBACK_OK",
        "timestamp": "2026-04-04T12:00:05.380Z",
        "detail": { "responseCode": 200, "latencyMs": 80 },
        "durationFromPrev": 80
      }
    ]
  }
}
```

<a id="architecture-114"></a>

#### 时间线数据管理

- **存储位置**：内嵌在 `tasks` 集合的 `timeline` 数组中（单任务事件通常 < 30 条，不会导致文档膨胀问题）
- **数据保留**：随 tasks 文档生命周期；若需长期保留，可定期归档到 `task_timeline_archive` 集合
- **查询优化**：timeline 按时间顺序追加，查询时无需排序
- **调试用途**：
  - 定位任务在哪个阶段耗时最长
  - 排查厂商提交失败的具体错误
  - 分析回调重试历史
  - 追溯路由决策（切换厂商前后对比）

---


<a id="structures"></a>

## 模块与数据结构

<a id="structures-1"></a>

### NestJS 模块清单与入口

<a id="structures-2"></a>

#### main.ts 入口（按进程类型启动）

```typescript
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';

async function bootstrap() {
  const processType = process.env.PROCESS_TYPE || 'api';

  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }));

  if (processType === 'api') {
    const port = process.env.PORT || 3000;
    await app.listen(port);
  } else {
    // worker / scheduler 不需要监听端口，仅初始化即可
    await app.init();
  }
}

bootstrap();
```

<a id="structures-3"></a>

#### app.module.ts 根模块

> **重要**：`PROCESS_TYPE` 仅支持 4 种生产值（`api`、`worker`、`scheduler`、`admin-server`）+ 开发环境的 `monolith`。
> 文档早期描述的 `worker-image-generate`、`worker-image-to-video` 等按功能拆分的进程类型**未实现**。
> 队列隔离在 Bull 队列层面完成（见 §7），不在进程层面。

```typescript
// src/app.module.ts
import { Module } from '@nestjs/common';
import { resolveProcessType, MONOLITH_PROCESS_TYPE } from './common/process-type.util';

const processType = resolveProcessType(process.env.PROCESS_TYPE);

function getProcessModules() {
  // 所有进程共享的模块
  const shared = [
    AppConfigModule, DatabaseModule, RedisModule, QueueModule,
    ResourceMetadataQueueModule, ProviderModule, ObservabilityModule,
    FeatureRegistryModule, BillingModule,  // BillingModule 是 @Global 的
  ];

  switch (processType) {
    case 'api':
      return [...shared, AuthModule, TaskModule, HealthModule,
              NotificationModule, ProviderHealthModule, WorkflowModule, PortalAuthModule];
    case 'worker':
      return [...shared, CallbackModule, NotificationModule, ProviderHealthModule];
    case 'scheduler':
      return [...shared, PollingModule, StatsModule, NotificationModule, ProviderHealthModule];
    case 'admin-server':
      return [...shared, AdminModule, StatsModule, DashboardModule, HealthModule, NotificationModule];
    case MONOLITH_PROCESS_TYPE:
      // 仅非 production：单进程加载全模块
      return [...shared, AuthModule, TaskModule, CallbackModule, PollingModule,
              StatsModule, AdminModule, HealthModule, NotificationModule,
              ProviderHealthModule, WorkflowModule, PortalAuthModule];
  }
}
```

<a id="structures-4"></a>

#### 模块注册清单

| 模块 | 文件路径 | 进程类型 | 全局 | 说明 |
|------|---------|---------|------|------|
| AppConfigModule | `src/config/config.module.ts` | 全部 | 是 | Nacos/本地 JSON 配置 |
| DatabaseModule | `src/database/database.module.ts` | 全部 | 是 | MongoDB 连接 + Schema |
| RedisModule | `src/redis/redis.module.ts` | 全部 | 是 | ioredis + 分布式锁 + 限流 |
| QueueModule | `src/queue/queue.module.ts` | 全部 | 是 | Bull 队列注册 |
| ResourceMetadataQueueModule | `src/queue/resource-metadata-queue.module.ts` | 全部 | 是 | 资源元数据提取队列 |
| ProviderModule | `src/provider/provider.module.ts` | 全部 | 是 | 厂商 Adapter 注册 |
| ObservabilityModule | `src/observability/observability.module.ts` | 全部 | 是 | Prometheus 指标 |
| FeatureRegistryModule | `src/common/feature-registry.module.ts` | 全部 | 是 | 功能描述符注册 + 同步插件 |
| ★ BillingModule | `src/billing/billing.module.ts` | 全部 | 是 | 计费（Pricing/Billing/Wallet） |
| AuthModule | `src/auth/auth.module.ts` | api | 否 | API Key 鉴权 |
| TaskModule | `src/task/task.module.ts` | api | 否 | 任务 REST API |
| HealthModule | `src/health/health.module.ts` | api, admin-server | 否 | liveness + readiness |
| ★ WorkflowModule | `src/workflow/workflow.module.ts` | api | 否 | 工作流引擎 |
| ★ PortalAuthModule | `src/portal-auth/portal-auth.module.ts` | api | 否 | 开发者门户鉴权 |
| ★ NotificationModule | `src/notification/notification.module.ts` | api, worker, scheduler, admin-server | 否 | 多渠道通知 |
| ★ ProviderHealthModule | `src/provider-health/provider-health.module.ts` | api, worker, scheduler | 否 | 熔断器 + 健康指标 |
| CallbackModule | `src/callback/callback.module.ts` | worker | 否 | 回调投递 |
| PollingModule | `src/polling/polling.module.ts` | scheduler | 否 | 定时轮询 |
| StatsModule | `src/stats/stats.module.ts` | scheduler, admin-server | 否 | 数据聚合统计 |
| AdminModule | `src/admin/admin.module.ts` | admin-server | 否 | 管理后台 API |
| DashboardModule | `src/dashboard/dashboard.module.ts` | admin-server | 否 | 前端 SPA 托管 |

---


<a id="structures-5"></a>

### Controller 定义清单

<a id="structures-6"></a>

#### TaskController

```typescript
// src/task/task.controller.ts

@Controller('v1/tasks')
@UseGuards(ApiKeyGuard)
export class TaskController {

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async createTask(
    @Body() dto: CreateTaskDto,
    @Headers('X-Idempotency-Key') idempotencyKey: string,
    @Tenant() tenantId: string,
  ): Promise<ApiResponse<TaskResponseDto>>

  @Get(':taskId')
  async getTask(
    @Param('taskId') taskId: string,
    @Tenant() tenantId: string,
  ): Promise<ApiResponse<TaskResponseDto>>

  @Get()
  async listTasks(
    @Query() query: TaskListQueryDto,
    @Tenant() tenantId: string,
  ): Promise<ApiResponse<PaginatedResponse<TaskResponseDto>>>

  @Post(':taskId/cancel')
  async cancelTask(
    @Param('taskId') taskId: string,
    @Tenant() tenantId: string,
  ): Promise<ApiResponse<TaskResponseDto>>

  // ★ v2.0 新增端点
  @Get(':taskId/timing')
  async getTaskTiming(
    @Param('taskId') taskId: string,
  ): Promise<ApiResponse<TaskTimingResponseDto>>

  @Get(':taskId/timeline')
  async getTaskTimeline(
    @Param('taskId') taskId: string,
  ): Promise<ApiResponse<TaskTimelineResponseDto>>
}
```

<a id="structures-7"></a>

#### AdminController

```typescript
// src/admin/admin.controller.ts

@Controller('v1/admin')
@UseGuards(ServiceTokenGuard)
export class AdminController {

  @Post('tasks/:taskId/replay-callback')
  async replayCallback(
    @Param('taskId') taskId: string,
  ): Promise<ApiResponse<void>>

  @Get('providers')
  async listProviders(): Promise<ApiResponse<ProviderStatusDto[]>>
}
```

<a id="structures-8"></a>

#### ★ RouteAdminController（v2.0 新增 - 路由热切换管理）

```typescript
// src/admin/route-admin.controller.ts

@Controller('v1/admin/routes')
@UseGuards(ServiceTokenGuard)
export class RouteAdminController {

  @Get()
  async listRoutes(): Promise<ApiResponse<ModelRouteDto[]>>

  @Get(':routeId')
  async getRoute(
    @Param('routeId') routeId: string,
  ): Promise<ApiResponse<ModelRouteDto>>

  @Post(':routeId/switch')
  async switchProvider(
    @Param('routeId') routeId: string,
    @Body() dto: SwitchProviderDto,
  ): Promise<ApiResponse<ModelRouteDto>>

  @Post(':routeId/rollback')
  async rollbackRoute(
    @Param('routeId') routeId: string,
    @Body() dto: RollbackRouteDto,
  ): Promise<ApiResponse<ModelRouteDto>>

  @Get(':routeId/history')
  async getSwitchHistory(
    @Param('routeId') routeId: string,
  ): Promise<ApiResponse<SwitchHistoryDto[]>>
}
```

<a id="structures-9"></a>

#### ★ QueueAdminController（v2.0 新增 - 队列统计管理）

```typescript
// src/admin/queue-admin.controller.ts

@Controller('v1/admin/queues')
@UseGuards(ServiceTokenGuard)
export class QueueAdminController {

  @Get('stats')
  async getQueueStats(): Promise<ApiResponse<QueueStatsDto>>

  @Get('stats/history')
  async getQueueStatsHistory(
    @Query() query: QueueStatsHistoryQueryDto,
  ): Promise<ApiResponse<QueueSnapshotDto[]>>

  @Post()
  async registerQueue(
    @Body() dto: RegisterQueueDto,
  ): Promise<ApiResponse<void>>
}
```

<a id="structures-10"></a>

#### ★ StatsController（v2.0 新增 - 数据聚合统计）

```typescript
// src/stats/stats.controller.ts

@Controller('v1/admin/stats')
@UseGuards(ServiceTokenGuard)
export class StatsController {

  @Get('daily')
  async getDailyStats(
    @Query() query: DailyStatsQueryDto,
  ): Promise<ApiResponse<DailyStatsDto[]>>

  @Get('monthly')
  async getMonthlyStats(
    @Query() query: MonthlyStatsQueryDto,
  ): Promise<ApiResponse<MonthlyStatsDto[]>>

  @Get('compare')
  async compareProviders(
    @Query() query: StatsCompareQueryDto,
  ): Promise<ApiResponse<ProviderCompareDto[]>>
}
```

<a id="structures-11"></a>

#### ☆ AuthAdminController（v2.1 新增 - 管理后台登录）

```typescript
// src/admin/auth-admin.controller.ts

@Controller('api/v1/admin/auth')
export class AuthAdminController {

  @Post('login')
  async login(@Body() dto: LoginDto): Promise<{ accessToken: string; refreshToken: string; user: AdminUserDto }>

  @Post('refresh')
  async refresh(@Body('refreshToken') token: string): Promise<{ accessToken: string }>

  @Get('me')
  @UseGuards(AdminJwtGuard)
  async me(@Req() req): Promise<AdminUserDto>
}
```

<a id="structures-12"></a>

#### ☆ DashboardOverviewController（v2.1 新增 - 总览数据）

```typescript
// src/admin/dashboard-overview.controller.ts

@Controller('api/v1/admin/dashboard')
@UseGuards(AdminJwtGuard)
export class DashboardOverviewController {

  @Get('overview')
  async getOverview(): Promise<ApiResponse<DashboardOverviewDto>>

  @Get('trends')
  async getTrends(@Query('hours') hours: number): Promise<ApiResponse<DashboardTrendsDto>>
}
```

<a id="structures-13"></a>

#### ☆ TaskAdminController（v2.1 新增 - 任务记录）

```typescript
// src/admin/task-admin.controller.ts

@Controller('api/v1/admin/tasks')
@UseGuards(AdminJwtGuard)
export class TaskAdminController {

  @Get()
  async listTasks(@Query() query: AdminTaskListQueryDto): Promise<ApiResponse<PaginatedResponse<TaskResponseDto>>>

  @Get(':taskId')
  async getTask(@Param('taskId') taskId: string): Promise<ApiResponse<TaskResponseDto>>

  @Get(':taskId/timing')
  async getTaskTiming(@Param('taskId') taskId: string): Promise<ApiResponse<TaskTimingResponseDto>>

  @Get(':taskId/timeline')
  async getTaskTimeline(@Param('taskId') taskId: string): Promise<ApiResponse<TaskTimelineResponseDto>>

  @Post(':taskId/replay-callback')
  @Roles('admin', 'operator')
  async replayCallback(@Param('taskId') taskId: string): Promise<ApiResponse<void>>

  @Post(':taskId/cancel')
  @Roles('admin', 'operator')
  async cancelTask(@Param('taskId') taskId: string): Promise<ApiResponse<void>>
}
```

<a id="structures-14"></a>

#### ☆ UserAdminController（v2.1 新增 - 用户管理）

```typescript
// src/admin/user-admin.controller.ts

@Controller('api/v1/admin/users')
@UseGuards(AdminJwtGuard, RolesGuard)
@Roles('admin')
export class UserAdminController {

  @Get()
  async listUsers(): Promise<ApiResponse<AdminUserDto[]>>

  @Post()
  async createUser(@Body() dto: CreateUserDto): Promise<ApiResponse<AdminUserDto>>

  @Put(':id')
  async updateUser(@Param('id') id: string, @Body() dto: UpdateUserDto): Promise<ApiResponse<AdminUserDto>>

  @Delete(':id')
  async deleteUser(@Param('id') id: string): Promise<ApiResponse<void>>
}
```

<a id="structures-15"></a>

#### ☆ AuditLogController（v2.1 新增 - 操作日志）

```typescript
// src/admin/audit-log.controller.ts

@Controller('api/v1/admin/audit-logs')
@UseGuards(AdminJwtGuard, RolesGuard)
@Roles('admin')
export class AuditLogController {

  @Get()
  async listLogs(@Query() query: AuditLogQueryDto): Promise<ApiResponse<PaginatedResponse<AuditLogDto>>>
}
```

<a id="structures-16"></a>

#### HealthController

```typescript
// src/health/health.controller.ts

@Controller('health')
export class HealthController {

  @Get('liveness')
  liveness(): { status: 'ok' }

  @Get('readiness')
  async readiness(): Promise<{ status: 'ok' | 'degraded'; checks: HealthCheck[] }>
}
```

---


<a id="structures-17"></a>

### Service 定义清单

| 服务类 | 文件 | 关键方法 |
|--------|------|---------|
| `NacosConfigService` | `config/nacos-config.service.ts` | `getClient()`, `loadJson()`, `subscribe()`, `close()` |
| `TaskService` | `task/task.service.ts` | `createTask()`, `getTask()`, `listTasks()`, `cancelTask()`, `transitionStatus()` |
| `TaskRepository` | `task/task.repository.ts` | `create()`, `findByTaskId()`, `findByStatus()`, `updateStatus()`, `updateWithCondition()` |
| ★ `TaskTimelineService` | `task/task-timeline.service.ts` | `addEvent()`, `getTimeline()`, `getLastEvent()` |
| ★ `TaskTimingService` | `task/task-timing.service.ts` | `recordTiming()`, `calculateDurations()`, `getTiming()` |
| `IdempotencyService` | `task/idempotency.service.ts` | `check()`, `record()`, `cleanup()` |
| `ProviderRegistry` | `provider/provider.registry.ts` | `register()`, `getAdapter()`, `listProviders()` |
| `ProviderFactory` | `provider/provider.factory.ts` | `getAdapterForModel()`, `getAdapterByName()` |
| ★ `ModelRouterService` | `provider/model-router.service.ts` | `resolve()`, `refreshCache()`, `onRouteChanged()` (热切换) |
| `ProviderConfigService` | `provider/provider-config.service.ts` | `getConfig()`, `getPollingConfig()`, `getRateLimits()` |
| ★ `QueueRegistryService` | `queue/queue-registry.service.ts` | `register()`, `has()`, `getQueue()`, `getAllQueues()` |
| ★ `QueueRouterService` | `queue/queue-router.service.ts` | `resolveQueueName()`, `enqueue()` |
| ★ `QueueStatsCollector` | `queue/queue-stats-collector.service.ts` | `collectSnapshots()`, `getStats()`, `getHistory()` |
| `PollingScheduler` | `polling/polling.scheduler.ts` | `handlePolling()` (Cron 入口) |
| `PollingService` | `polling/polling.service.ts` | `pollPendingTasks()`, `pollProviderTasks()`, `handleTimeout()` |
| `PollingIntervalStrategy` | `polling/polling-interval.strategy.ts` | `calculateNextInterval()` |
| `CallbackService` | `callback/callback.service.ts` | `sendCallback()`, `buildPayload()`, `handleDeadLetter()` |
| `CallbackSignatureService` | `callback/callback-signature.service.ts` | `sign()`, `verify()` |
| `CallbackLogRepository` | `callback/callback-log.repository.ts` | `log()`, `findByTaskId()` |
| ★ `StatsService` | `stats/stats.service.ts` | `aggregateDaily()`, `aggregateMonthly()`, `queryDaily()`, `queryMonthly()`, ★ `getAllTimeStats()`, `getTodayRealtimeStats()` |
| ★ `StatsAggregationScheduler` | `stats/stats-aggregation.scheduler.ts` | `aggregateDailyStats()`, `aggregateMonthlyStats()` |
| ★ `StatsCompareService` | `stats/stats-compare.service.ts` | `compareProviders()` |
| ★ `RouteAdminService` | `admin/route-admin.service.ts` | `switchProvider()`, `rollback()`, `getHistory()` |
| ★ `QueueAdminService` | `admin/queue-admin.service.ts` | `registerQueue()`, `removeQueue()`, `getQueueStats()` |
| ☆ `AuthAdminService` | `admin/auth-admin.service.ts` | `login()`, `refresh()`, `validateUser()`, `generateTokens()` |
| ☆ `DashboardOverviewService` | `admin/dashboard-overview.service.ts` | `getOverview()`, `getTrends()` |
| ☆ `TaskAdminService` | `admin/task-admin.service.ts` | `listTasks()`, `getTask()`, `replayCallback()`, `cancelTask()` |
| ☆ `UserAdminService` | `admin/user-admin.service.ts` | `list()`, `create()`, `update()`, `delete()`, `findByUsername()` |
| ☆ `AuditLogService` | `admin/audit-log.service.ts` | `log()`, `list()`, `findByAction()` |
| `RedisLockService` | `redis/redis-lock.service.ts` | `acquire()`, `release()`, `extend()` |
| ★ `RedisPubSubService` | `redis/redis-pubsub.service.ts` | `publish()`, `subscribe()`, `onRouteChanged()` |
| `RateLimiterService` | `redis/rate-limiter.service.ts` | `getLimiter()`, `acquire()`, `release()` |
| `LoggerService` | `observability/logger/logger.service.ts` | `info()`, `warn()`, `error()` (结构化) |
| `MetricsService` | `observability/metrics/metrics.service.ts` | `incTaskCreated()`, `observeTaskDuration()`, `updateQueueDepth()` 等 |

---


<a id="structures-18"></a>

### DTO 定义清单

<a id="structures-19"></a>

#### CreateTaskDto

```typescript
// src/task/dto/create-task.dto.ts
import { IsString, IsNotEmpty, IsUrl, IsOptional, IsObject, IsInt, Min, Max, MaxLength } from 'class-validator';

export class CreateTaskDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  model: string;

  @IsObject()
  input: Record<string, any>;

  @IsOptional()
  @IsObject()
  options?: Record<string, any>;

  @IsUrl({ protocols: ['https'] })
  @MaxLength(500)
  callbackUrl: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  callbackSecret?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  priority?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  bizId?: string;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}
```

<a id="structures-20"></a>

#### TaskListQueryDto

```typescript
// src/task/dto/task-list-query.dto.ts
export class TaskListQueryDto {
  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @IsOptional()
  @IsString()
  model?: string;

  @IsOptional()
  @IsString()
  provider?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;

  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @IsString()
  sortBy?: string = 'createdAt';

  @IsOptional()
  @IsEnum(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}
```

<a id="structures-21"></a>

#### TaskResponseDto

```typescript
// src/task/dto/task-response.dto.ts
export class TaskResponseDto {
  taskId: string;
  status: TaskStatus;
  model: string;
  provider: string;
  featureType: FeatureType;      // ★
  result?: any;
  error?: {
    code: string;
    message: string;
  };
  callbackStatus?: CallbackStatus;
  timing?: TaskTimingResponseDto; // ★
  createdAt: Date;
  metadata?: Record<string, any>;
}
```

<a id="structures-22"></a>

#### ★ FeatureType 枚举（v2.0 新增）

```typescript
// src/task/enums/feature-type.enum.ts
export enum FeatureType {
  IMAGE_GENERATE = 'image_generate',
  IMAGE_TO_VIDEO = 'image_to_video',
  CHARACTER_SWAP = 'character_swap',
  VIDEO_UPSCALE  = 'video_upscale',
}
```

<a id="structures-23"></a>

#### ★ TimelineEvent 枚举（v2.0 新增）

```typescript
// src/task/enums/timeline-event.enum.ts
export enum TimelineEvent {
  TASK_CREATED         = 'TASK_CREATED',
  ROUTE_RESOLVED       = 'ROUTE_RESOLVED',
  TASK_ENQUEUED        = 'TASK_ENQUEUED',
  TASK_DEQUEUED        = 'TASK_DEQUEUED',
  PROVIDER_SUBMIT_START = 'PROVIDER_SUBMIT_START',
  PROVIDER_SUBMIT_OK   = 'PROVIDER_SUBMIT_OK',
  PROVIDER_SUBMIT_FAIL = 'PROVIDER_SUBMIT_FAIL',
  POLL_START           = 'POLL_START',
  POLL_RESULT          = 'POLL_RESULT',
  PROVIDER_COMPLETED   = 'PROVIDER_COMPLETED',
  PROVIDER_FAILED      = 'PROVIDER_FAILED',
  TASK_SUCCESS         = 'TASK_SUCCESS',
  TASK_FAILED          = 'TASK_FAILED',
  TASK_TIMEOUT         = 'TASK_TIMEOUT',
  TASK_CANCELLED       = 'TASK_CANCELLED',
  CALLBACK_SEND        = 'CALLBACK_SEND',
  CALLBACK_OK          = 'CALLBACK_OK',
  CALLBACK_FAIL        = 'CALLBACK_FAIL',
  CALLBACK_DEAD_LETTER = 'CALLBACK_DEAD_LETTER',
  RETRY_ENQUEUED       = 'RETRY_ENQUEUED',
}
```

<a id="structures-24"></a>

#### ★ TaskTimingResponseDto（v2.0 新增）

```typescript
// src/task/dto/task-timing-response.dto.ts
export class TaskTimingResponseDto {
  receivedAt: Date;
  enqueuedAt: Date;
  dequeuedAt?: Date;
  submittedAt?: Date;
  providerCompletedAt?: Date;
  completedAt?: Date;
  callbackSentAt?: Date;
  queueWaitMs?: number;
  providerProcessMs?: number;
  totalE2eMs?: number;
  callbackDelayMs?: number;
}
```

<a id="structures-25"></a>

#### ★ SwitchProviderDto（v2.0 新增 - 路由切换）

```typescript
// src/admin/dto/switch-provider.dto.ts
export class SwitchProviderDto {
  @IsString() fromProvider: string;
  @IsString() toProvider: string;
  @IsString() toProviderModel: string;
  @IsInt() @Min(0) @Max(100) weight: number;
  @IsString() reason: string;
}
```

---


<a id="structures-26"></a>

### Mongoose Schema 定义

<a id="structures-27"></a>

#### Task Schema（★ v2.0 增强：timing + timeline + featureType + routeId）

```typescript
// src/task/schemas/task.schema.ts
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { TaskStatus } from '../enums/task-status.enum';
import { CallbackStatus } from '../enums/callback-status.enum';
import { FeatureType } from '../enums/feature-type.enum';

@Schema({ timestamps: true, collection: 'tasks' })
export class Task extends Document {

  @Prop({ required: true, unique: true, index: true })
  taskId: string;

  @Prop({ required: true, index: true })
  tenantId: string;

  @Prop({ sparse: true })
  bizId?: string;

  @Prop({ required: true })
  model: string;

  @Prop({ required: true })
  provider: string;

  @Prop()
  providerModel?: string;

  @Prop({ required: true, enum: FeatureType, index: true })
  featureType: FeatureType;               // ★ 功能类型

  @Prop()
  scene?: string;

  @Prop()
  routeId?: string;                       // ★ 命中的路由策略 ID

  @Prop({ required: true, enum: TaskStatus, default: TaskStatus.PENDING, index: true })
  status: TaskStatus;

  @Prop({ default: 0 })
  version: number;

  @Prop({ type: Object })
  providerTask: {
    providerTaskId?: string;
    requestId?: string;
    rawMeta?: Record<string, any>;
  };

  @Prop({ type: Object })
  requestPayload: Record<string, any>;

  @Prop({ type: Object })
  resultPayload?: Record<string, any>;

  @Prop({ type: Object })
  error?: {
    code: string;
    message: string;
    providerCode?: string;
    providerMessage?: string;
    retryable: boolean;
  };

  @Prop({ type: Object })
  callback: {
    url: string;
    secret?: string;
    status: CallbackStatus;
    retryCount: number;
    nextRetryAt?: Date;
    lastAttemptAt?: Date;
    lastError?: string;
  };

  @Prop({ type: Object })
  polling: {
    nextPollAt?: Date;
    pollCount: number;
    lastPolledAt?: Date;
    pollInterval: number;
    maxPollCount: number;
    maxDuration: number;
  };

  // ★ 时长精确跟踪（v2.0 新增）
  @Prop({ type: Object })
  timing: {
    receivedAt: Date;
    enqueuedAt: Date;
    dequeuedAt?: Date;
    submittedAt?: Date;
    providerStartedAt?: Date;
    providerCompletedAt?: Date;
    completedAt?: Date;
    callbackSentAt?: Date;
    queueWaitMs?: number;
    providerProcessMs?: number;
    totalE2eMs?: number;
    callbackDelayMs?: number;
  };

  // ★ 任务处理时间线（v2.0 新增）
  @Prop({ type: [Object], default: [] })
  timeline: Array<{
    event: string;
    timestamp: Date;
    detail?: Record<string, any>;
    durationFromPrev?: number;
  }>;

  @Prop({ default: 50 })
  priority: number;

  @Prop({ type: Object })
  metadata?: Record<string, any>;
}

export const TaskSchema = SchemaFactory.createForClass(Task);

TaskSchema.index({ status: 1, 'polling.nextPollAt': 1 });
TaskSchema.index({ tenantId: 1, createdAt: -1 });
TaskSchema.index({ provider: 1, 'providerTask.providerTaskId': 1 });
TaskSchema.index({ 'callback.status': 1, 'callback.nextRetryAt': 1 });
TaskSchema.index({ tenantId: 1, bizId: 1 }, { unique: true, sparse: true });
// ★ v2.0 新增索引
TaskSchema.index({ featureType: 1, status: 1, createdAt: -1 });
TaskSchema.index({ provider: 1, featureType: 1, status: 1, createdAt: -1 });
TaskSchema.index({ createdAt: -1, featureType: 1, provider: 1, model: 1 });
```

<a id="structures-28"></a>

#### Idempotency Schema

```typescript
// src/task/schemas/idempotency.schema.ts
@Schema({ timestamps: true, collection: 'idempotency_records' })
export class IdempotencyRecord extends Document {

  @Prop({ required: true })
  tenantId: string;

  @Prop({ required: true })
  idempotencyKey: string;

  @Prop({ required: true })
  taskId: string;

  @Prop({ required: true })
  expireAt: Date;
}

export const IdempotencySchema = SchemaFactory.createForClass(IdempotencyRecord);

IdempotencySchema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true });
IdempotencySchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });
```

<a id="structures-29"></a>

#### CallbackLog Schema

```typescript
// src/callback/schemas/callback-log.schema.ts
@Schema({ timestamps: true, collection: 'callback_logs' })
export class CallbackLog extends Document {

  @Prop({ required: true, index: true })
  taskId: string;

  @Prop({ required: true })
  callbackUrl: string;

  @Prop({ required: true })
  attempt: number;

  @Prop({ type: Object })
  requestHeaders: Record<string, string>;

  @Prop({ type: Object })
  requestBody: Record<string, any>;

  @Prop()
  responseCode?: number;

  @Prop({ maxlength: 1024 })
  responseBody?: string;

  @Prop({ required: true })
  success: boolean;

  @Prop()
  error?: string;

  @Prop()
  latencyMs: number;
}

export const CallbackLogSchema = SchemaFactory.createForClass(CallbackLog);

CallbackLogSchema.index({ taskId: 1, attempt: 1 });
CallbackLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 2592000 }); // 30 天 TTL
```

<a id="structures-30"></a>

#### ★ ModelRoute Schema（v2.0 新增 - 路由配置）

```typescript
// src/provider/schemas/model-route.schema.ts
@Schema({ timestamps: true, collection: 'model_routes' })
export class ModelRoute extends Document {

  @Prop({ required: true, unique: true })
  routeId: string;

  @Prop({ required: true })
  featureType: string;

  @Prop({ required: true, index: true })
  model: string;

  @Prop({ type: [Object], required: true })
  activeRules: Array<{
    provider: string;
    providerModel: string;
    weight: number;
    enabled: boolean;
    conditions?: { tenantIds?: string[]; scenes?: string[] };
  }>;

  @Prop({ required: true })
  defaultProvider: string;

  @Prop({ required: true })
  defaultProviderModel: string;

  @Prop({ type: [Object], default: [] })
  switchHistory: Array<{
    fromProvider: string;
    toProvider: string;
    reason: string;
    operator: string;
    timestamp: Date;
  }>;

  @Prop({ default: true })
  enabled: boolean;
}

export const ModelRouteSchema = SchemaFactory.createForClass(ModelRoute);
ModelRouteSchema.index({ routeId: 1 }, { unique: true });
ModelRouteSchema.index({ model: 1 });
ModelRouteSchema.index({ featureType: 1 });
```

<a id="structures-31"></a>

#### ★ QueueSnapshot Schema（v2.0 新增 - 队列快照）

```typescript
// src/queue/schemas/queue-snapshot.schema.ts
@Schema({ timestamps: true, collection: 'queue_snapshots' })
export class QueueSnapshot extends Document {

  @Prop({ required: true })
  queueName: string;

  @Prop({ required: true })
  featureType: string;

  @Prop()
  provider?: string;

  @Prop({ required: true })
  waiting: number;

  @Prop({ required: true })
  active: number;

  @Prop({ required: true })
  completed: number;

  @Prop({ required: true })
  failed: number;

  @Prop({ required: true })
  delayed: number;

  @Prop({ default: 0 })
  paused: number;

  @Prop({ required: true })
  depth: number;

  @Prop({ default: 0 })
  throughputPerMin: number;
}

export const QueueSnapshotSchema = SchemaFactory.createForClass(QueueSnapshot);
QueueSnapshotSchema.index({ queueName: 1, createdAt: -1 });
QueueSnapshotSchema.index({ createdAt: 1 }, { expireAfterSeconds: 604800 }); // 7 天 TTL
```

<a id="structures-32"></a>

#### ★ TaskDailyStats Schema（v2.0 新增 - 每日聚合统计）

```typescript
// src/stats/schemas/task-daily-stats.schema.ts
@Schema({ timestamps: true, collection: 'task_daily_stats' })
export class TaskDailyStats extends Document {

  @Prop({ required: true })
  date: string;                // "2026-04-04"

  @Prop({ required: true })
  featureType: string;

  @Prop({ required: true })
  provider: string;

  @Prop({ required: true })
  model: string;

  @Prop({ default: 0 }) totalCount: number;
  @Prop({ default: 0 }) successCount: number;
  @Prop({ default: 0 }) failedCount: number;
  @Prop({ default: 0 }) timeoutCount: number;
  @Prop({ default: 0 }) cancelledCount: number;

  @Prop({ default: 0 }) avgQueueWaitMs: number;
  @Prop({ default: 0 }) avgProviderProcessMs: number;
  @Prop({ default: 0 }) avgTotalE2eMs: number;
  @Prop({ default: 0 }) p50E2eMs: number;
  @Prop({ default: 0 }) p95E2eMs: number;
  @Prop({ default: 0 }) p99E2eMs: number;
  @Prop({ default: 0 }) maxE2eMs: number;

  @Prop({ default: 0 }) callbackSuccessCount: number;
  @Prop({ default: 0 }) callbackFailedCount: number;
}

export const TaskDailyStatsSchema = SchemaFactory.createForClass(TaskDailyStats);
TaskDailyStatsSchema.index(
  { date: 1, featureType: 1, provider: 1, model: 1 },
  { unique: true },
);
TaskDailyStatsSchema.index({ date: -1 });
```

<a id="structures-33"></a>

#### ★ TaskMonthlyStats Schema（v2.0 新增 - 每月聚合统计）

```typescript
// src/stats/schemas/task-monthly-stats.schema.ts
// 结构与 TaskDailyStats 相同，date → month ("2026-04")
@Schema({ timestamps: true, collection: 'task_monthly_stats' })
export class TaskMonthlyStats extends Document {
  @Prop({ required: true }) month: string;
  @Prop({ required: true }) featureType: string;
  @Prop({ required: true }) provider: string;
  @Prop({ required: true }) model: string;
  // ... 与 DailyStats 相同的统计字段 ...
}

export const TaskMonthlyStatsSchema = SchemaFactory.createForClass(TaskMonthlyStats);
TaskMonthlyStatsSchema.index(
  { month: 1, featureType: 1, provider: 1, model: 1 },
  { unique: true },
);
```

---


<a id="structures-34"></a>

### Guard & Interceptor 清单

| 类型 | 名称 | 文件 | 用途 |
|------|------|------|------|
| Guard | `ApiKeyGuard` | `auth/guards/api-key.guard.ts` | 校验 X-API-Key |
| Guard | `ServiceTokenGuard` | `auth/guards/service-token.guard.ts` | 内部服务鉴权 |
| Guard | `JwtGuard` | `auth/guards/jwt.guard.ts` | JWT Bearer 鉴权 |
| Guard | `TenantRateLimitGuard` | `auth/guards/tenant-rate-limit.guard.ts` | 租户限流 |
| Interceptor | `LoggingInterceptor` | `observability/interceptors/logging.interceptor.ts` | 请求/响应日志 |
| Interceptor | `TraceIdInterceptor` | `observability/interceptors/trace-id.interceptor.ts` | 注入 traceId |
| ★ Interceptor | `TimingInterceptor` | `observability/interceptors/timing.interceptor.ts` | 请求到达时间点采集 |
| Interceptor | `ResponseTransformInterceptor` | `common/interceptors/response-transform.interceptor.ts` | 统一响应格式 |
| Filter | `GlobalExceptionFilter` | `common/filters/global-exception.filter.ts` | 全局异常处理 |
| Pipe | `ValidationPipe` | `common/pipes/validation.pipe.ts` | 全局参数校验 |
| ☆ Guard | `AdminJwtGuard` | `admin/guards/admin-jwt.guard.ts` | 管理后台 JWT 鉴权 |
| ☆ Guard | `RolesGuard` | `admin/guards/roles.guard.ts` | RBAC 角色校验 |
| Decorator | `@Tenant()` | `auth/decorators/tenant.decorator.ts` | 提取当前租户 |
| Decorator | `@IdempotencyKey()` | `common/decorators/idempotency-key.decorator.ts` | 提取幂等键 |
| ☆ Decorator | `@Roles()` | `admin/decorators/roles.decorator.ts` | 指定接口所需角色 |

---


<a id="deployment"></a>

## 配置、部署与数据库迁移


本文维护配置合同与操作流程，不记录按日期追加的环境状态、账号、预算和验收统计。初次安装及 PM2 命令见 [项目 README](../README.md)。

<a id="deployment-1"></a>

### 运行前提

API、Worker、Scheduler、管理端须连接同一目标 MongoDB/Redis。资金写入要求支持会话的副本集或分片集群；部署前以 hello、只读事务和 `/health/readiness` 检查实际能力。FFprobe、FFmpeg、字体和对象存储应满足相应业务需求。

本机访问 Atlas 如需经过已有 SOCKS5 代理，可在本地 `mongodb.uri` 的查询参数中追加 `proxyHost=127.0.0.1&proxyPort=7890`，MongoDB 驱动使用项目的 `socks` 运行时依赖连接。代理须保持在线，TLS 证书校验继续开启；仅在实际需要代理的环境配置这些参数，并重启使用该配置的 API、Worker、Scheduler 和管理端。代理参数不改变原数据库、账号和认证选项。

启动阶段的数据库查询或模块初始化失败时，启动入口记录异常并以退出码 1 退出，由 PM2 等进程管理器重新拉起，避免未监听端口的进程因残留连接而一直显示 online。服务可用性仍以实际端口及 readiness 为准；运行中的后台刷新遇到数据库波动时记录警告并保留已有快照。

同名数据库不代表同一份数据。模型、供应商、账号、用户、钱包、作品和预算要核对归属；项目缺失不能视为零消费。模型每千 Token/字符价格先除以 1000，实际报价须在明确预算内。构建成功不证明运行进程已经加载，也不证明外部 OAuth、通知或模型已验收。

切换或发布前检查活动任务、Redis 队列和数据库一致性；在安全窗口更新进程。保留旧前端 hash 资源与可回退版本，不能以清空活动目录完成发布。回填/迁移快照和私有配置单独保留。


<a id="deployment-2"></a>

### 素材存储

`workflowAssetStorage.provider` 明确选择存储，`S3WorkflowAssetStorageService` 复用 S3 客户端并使用 pathStyle。配置来自唯一后端源：Nacos 开启时读取完整 Nacos JSON，否则读取 `config/<NODE_ENV>.json`。示例不会自动加载。

| provider | 生效配置 | 说明 |
| --- | --- | --- |
| storagesvc 或整段缺省 | 原链接转换存储配置 | 保持兼容 |
| minio | workflowAssetStorage.minio | MinIO / S3 兼容服务 |
| datacapsule | workflowAssetStorage.datacapsule | 中国科技云数据胶囊 |
| qiniu | workflowAssetStorage.qiniu | 七牛 S3 接口 |

只读取并校验选中节点，未知 provider 报错，上传失败不自动回退。真实凭据放在私有配置或 Nacos；旧 WORKFLOW_ASSET_MINIO_* / WORKFLOW_ASSET_DATACAPSULE_* 环境变量不再读取。

<a id="deployment-3"></a>

#### 通用配置与行为

| 字段 | 含义 |
| --- | --- |
| endPoint | 上传主机名，不含协议、端口或路径 |
| port / useSSL | 与实际 endpoint 一致，生产使用 HTTPS |
| bucket / region | 服务商提供的 S3 bucket 标识及区域；region 缺省时由 SDK 探测 |
| accessKeyId / secretAccessKey | 当前 provider 的服务端凭据 |
| publicBaseUrl | 稳定文件读取根地址，包含实际所需的 bucket 路径 |
| pathPrefix | 应用命名空间，默认 modelhub；旧默认 workflow-assets 自动升级为 modelhub，自定义值统一限制在 modelhub/ 下 |
| uploadTimeoutMs | 上传总超时，默认 60000 毫秒 |
| allowInsecureHttp | HTTP 配置需要显式允许；生产应配置有效 HTTPS 域名与证书 |

S3 对象键统一为 `modelhub/{功能}/{用途}/{媒体类型}/{owner SHA-256}/{UUID}.{扩展名}`。bucket 是存储空间，`modelhub/` 是空间内部的项目目录；即使 bucket 名为 modelhub，对象键仍保留项目目录。路径集中定义在 `src/common/storage/asset-storage-path.ts`，新增功能在 `ASSET_STORAGE_PATHS` 注册用途，由服务端选择，调用方不传任意目录。

| 功能 / 用途 | 对象目录 | source |
| --- | --- | --- |
| 工作流素材上传 | modelhub/workflow/uploads/ | upload |
| 工作流文本、JSON 输出保存 | modelhub/workflow/outputs/ | output-text |
| 短剧素材上传 | modelhub/short-drama/uploads/ | drama-upload |
| 短剧模型结果归档 | modelhub/short-drama/archives/ | drama-archive |
| 短剧成片导出 | modelhub/short-drama/renders/ | drama-render |

每个用途下再按 `image`、`video`、`audio`、`text` 分层，JSON 归入 text。例如 `modelhub/short-drama/renders/video/{owner哈希}/{UUID}.mp4`。保留原始 owner 标识在数据库中做所有权校验，不放入对象路径。UUID 避免同名文件覆盖。自定义 `pathPrefix=team-a` 或 `modelhub/team-a` 均生成 `modelhub/team-a/{功能}/...`；路径片段不允许绝对路径、空段、反斜杠或路径穿越。旧默认 `workflow-assets` 显式配置和缺省配置均使用新目录，避免升级代码后继续写入桶根目录的旧目录。

`POST /v1/workflow-assets` 的 multipart 文件字段仍为 `file`，可选字段 `feature` 仅接受 `workflow`（缺省）或 `short-drama`。短剧门户显式传 short-drama；归档与成片用途只能由后端指定。媒体输出引用（output-reference）沿用供应商 URL，不重复上传，因此不生成对象键。

publicBaseUrl 后追加完整对象键，不自动追加 bucket，也不能把对象目录重复填入 publicBaseUrl。上传 endpoint 与下载域名可以不同；填写 URL 不改变 bucket 策略。素材限制沿用平台 20 MiB，存储成功才写元数据，失败不落成功记录；响应和日志不回显密钥。元数据保存失败的日志使用同一套路径生成规则定位实际对象。

storagesvc 兼容适配器和第三方链接转换仍由外部存储网关生成对象键；当前 SDK 的签名与分片接口没有自定义对象键/前缀字段，不能依靠本地路径配置保证网关的物理目录。需要上述目录约束的素材上传应选择 minio、datacapsule 或 qiniu；网关端统一目录需另行在网关配置或接口中支持。

持久化的是稳定 URL，适合可被目标模型读取的原始文件地址。网页分享页、提取码页面和短期预签名链接不能直接当永久素材地址。私有对象需另行设计受控下载代理或签名生命周期。新目录规则与切换后端均只影响新上传，历史对象与数据库中已保存的 URL 继续有效；读取时不重算路径。历史文件如需整理，须先复制到新键、核验内容与可读性，再更新所有引用并保留旧键兼容，不能直接移动或按字符串批量替换 URL。删除素材记录也不自动删远程对象。

旧 `workflow-assets/` 同步迁移工具为 `scripts/migrate-workflow-assets.cjs`，复用当前运行环境的本地或 Nacos 配置，仅处理选中的 S3 provider 和数据库。先运行 `node scripts/migrate-workflow-assets.cjs plan <run>` 生成只读清单，再运行 `apply <run>` 执行，最后运行 `verify <run>` 独立复核。重复使用同一 run 可从已校验的副本继续；遇到并发引用编辑会停止，避免覆盖业务修改。

工具从素材 source 和短剧候选记录恢复功能用途：归档、成片、短剧上传及工作流输出分别归类；无素材记录且无候选引用的孤立文件保守归入 workflow/uploads。复制前核对源 ETag/大小，目标存在时只核验不覆盖；源与目标的 SHA-256、MIME、大小以及公开 URL 读取全部通过后，才用字段级比较更新同步数据库内嵌对象、数组和 JSON 字符串中的已知资源 URL。只替换当前文件域名与完整对象键对应的 URL，不改其他域名或相似文件名。备份集合和无资源 URL 的队列统计不参与引用更新，旧对象全部保留。

清单与校验报告位于私有的 `config/migration-backups/workflow-assets_<run>/`。引用修改前值保存在 AES-256-GCM 加密文件，密钥由 Windows 当前用户 DPAPI 保护，不将业务文档或连接凭据输出到控制台。迁移期间若旧进程继续创建根目录文件，报告会显示新增旧文件数；应应用新目录规则后重新生成增量迁移清单。迁移不会触发模型生成、计费或删除远程文件。

<a id="deployment-4"></a>

#### 各服务配置

MinIO 使用当前 minio 节点的 endpoint、bucket 和凭据；部署者预先准备 bucket 与最小权限，应用不自动公开 bucket、不清理历史对象。

数据胶囊从数据集的 S3 设置取得真实 endpoint、bucket 与访问密钥。公开分享链接不等于 S3 原始文件地址。参考 [配置示例](#deployment)，文件也演示独立 MinIO 节点；未选中的占位配置不参与运行校验。

七牛上传需使用区域 S3 服务域名，例如 `s3.cn-east-1.qiniucs.com` 与 `cn-east-1`；bucket 使用控制台 S3 空间名，可能不同于普通空间显示名称。publicBaseUrl 填绑定的文件域名，不能填要求 AWS 签名的 S3 endpoint。参考 [七牛配置](#deployment)。正式使用自己的 HTTPS 域名，避免依赖有有效期的测试域名。

<a id="deployment-5"></a>

#### 切换与验收

1. 核对目标服务配置、最小权限、bucket 和 HTTPS 文件域名；保留其余后端配置。
2. 修改 provider 后重启受影响进程，检查 readiness 和公开模型列表。
3. 上传非敏感测试文件，核对实际对象、元数据、所有权、原始字节和 MIME。
4. 验证匿名/预期授权读取、HTTPS 门户预览及供应商网络取源。HTTP 下载成功不证明 HTTPS、浏览器或模型可用。
5. 回退时恢复原 provider，保留已有对象；新旧存储间迁移单独预览和备份，不用全量覆盖。

`Invalid workflowAssetStorage.<provider>.*` 属于选中节点配置校验，不等于已连通存储。HTTPS 证书失败应修复证书或使用有效域名，不能用关闭 TLS 校验掩盖。

如果错误字段是 `qiniu.allowInsecureHttp`，分别检查上传的 `useSSL` 和读取的 `publicBaseUrl`。即使上传 `useSSL=true`，读取地址为 `http://` 仍需要显式许可。正式环境应将读取域名证书更新为有效证书，再配置 HTTPS 地址；经确认允许 HTTP 的可信测试环境，可以在选中的 `qiniu` 节点设置布尔值 `allowInsecureHttp: true`，这不会关闭 HTTPS 证书校验，也不会把公开读取地址升级为 HTTPS。修复配置前可暂停反复启动失败的 PM2 后端进程，门户进程可继续保留；恢复消费者前应核对遗留待执行任务，避免自动重放。

回归入口：`src/workflow/__tests__/minio-workflow-asset-storage.service.spec.ts`（历史文件名，测试当前 S3 服务）和 `workflow-asset.service.spec.ts`。历史七牛上传曾通过 HTTP 读取，但 HTTPS 403/证书异常曾阻塞，当前状态需重新检查。


<a id="deployment-6"></a>

### 门户认证配置

配置示例见 [认证配置](#deployment)，发布前检查见 [运行前提](#deployment)。

<a id="deployment-7"></a>

#### 恢复第三方登录：配置清单

以下是配置所需的最小清单；两种登录可独立配置。配置是否存在、网络是否可达与完整登录是否成功需要分别检查。

| 需要准备 | 获取位置 / 本地填写值 |
| --- | --- |
| Google Client ID、Client Secret | Google Auth Platform 创建 **Web application** OAuth 客户端 |
| GitHub Client ID、Client Secret | GitHub → Settings → Developer settings → OAuth Apps，创建应用并生成 Client Secret |
| 门户地址 `publicUrl` | 本地填写 `http://localhost:7004` |
| 会话签名密钥 `jwtSecret` | 优先沿用已有有效密钥；没有时生成至少 32 字节的随机密钥，持久保存并供所有 API 副本共用 |

平台控制台需要登记以下完整地址：

| 控制台字段 | 本地填写值 |
| --- | --- |
| Google → Authorized redirect URIs | `http://localhost:7004/api/v1/auth/oauth/google/callback` |
| GitHub → Homepage URL | `http://localhost:7004` |
| GitHub → Authorization callback URL | `http://localhost:7004/api/v1/auth/oauth/github/callback` |

`7004` 是用户门户；`7003` 是管理后台，`7000` 是内部 API。回调地址使用门户地址。`localhost` 与 `127.0.0.1` 是不同 origin，浏览器访问地址、`publicUrl` 和控制台回调地址必须匹配。生产环境替换为实际 HTTPS 门户域名。

将下面节点合并到 `config/development.json` 根节点，保留原有 MongoDB、Redis 等配置。占位文字必须替换为真实值后才能启用；只配置一个提供方时，另一个的两个字段留空。

```json
{
  "portalAuth": {
    "publicUrl": "http://localhost:7004",
    "jwtSecret": "<已有有效密钥或新生成的至少32字节随机密钥>",
    "accessTokenExpires": "15m",
    "refreshTokenExpiresDays": 7,
    "google": {
      "clientId": "<Google Client ID>",
      "clientSecret": "<Google Client Secret>"
    },
    "github": {
      "clientId": "<GitHub Client ID>",
      "clientSecret": "<GitHub Client Secret>"
    }
  }
}
```

`accessTokenExpires`、`refreshTokenExpiresDays` 可省略，默认分别为 `15m`、`7`。开发环境未配置 `jwtSecret` 时会生成临时密钥，重启后旧 access token 失效，因此建议持久配置。更换已有密钥也会让旧 access token 失效。

配置仅存于后端，不放入前端 `VITE_*`。无需 Google/GitHub 用户密码、GitHub Personal Access Token 或 MaaS Key。SMTP 是邮箱注册/找回密码验证码的独立配置，本清单无需填写。

如果以后启用 Nacos，将同一 `portalAuth` 节点放到 `.env` 指定的 Data ID / Group / Namespace 对应完整 JSON 中；Nacos 模式不会合并本地文件。若配置中心读取返回 403，先检查配置读取权限。

填写后执行 `pm2 restart model-hub-api`，再运行：

```powershell
Invoke-RestMethod 'http://localhost:7004/api/v1/auth/providers'
```

已配置的提供方应在响应 `data` 中为 `true`；没有 SMTP 时 `email` 可以仍为 `false`。随后在门户分别完成一次真实授权并刷新页面，确认会话恢复。入口启用仅说明配置完整，真实授权成功才完成登录验收。

创建客户端的官方说明：[Google Web Server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)、[GitHub 创建 OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)。

<a id="deployment-8"></a>

#### 已实现的流程

- 邮箱：发送 6 位验证码，填写用户名、邮箱、密码和验证码，同意条款后注册并登录。验证码成功使用后立即失效。
- 邮箱密码登录：沿用现有 access token + HttpOnly refresh cookie，会话可在刷新页面后恢复。原有邮箱密码账号仍可登录。
- 找回密码：邮箱验证码校验后更新密码、递增认证版本，撤销旧 refresh token；现有 access token 保持原有到期语义（默认最多 15 分钟）。仅邮箱密码账号可找回密码。
- Google / GitHub：授权码 + PKCE（S256），一次性 state 存入 Redis，并通过 HttpOnly、SameSite=Lax cookie 绑定发起浏览器。首次登录自动创建普通用户，再次登录按提供方用户 ID 匹配。
- Google 必须返回已验证邮箱；GitHub 从 `/user/emails` 获取已验证邮箱，优先主邮箱，支持隐藏邮箱。
- 同邮箱不同登录方式不自动关联。发生冲突时，使用原登录方式登录，在个人中心的「登录方式」点击 Google / GitHub「关联账号」，选择与本站邮箱一致的第三方账号授权；成功后即可直接用该方式登录原账号。无需重复注册，不提供解绑或覆盖其他已关联身份。
- 关联入口为 `POST /api/v1/auth/oauth/:provider/link`，要求有效本站 access token 和 CSRF 校验。目标用户 ID 与认证版本只存入十分钟有效、一次性且绑定浏览器的 Redis OAuth state，回调校验账号状态、认证版本、邮箱和提供方身份唯一性；相同邮箱本身不构成关联凭证。
- OAuth 提供方 token 不保存到用户表、浏览器或 URL。回调仅设置本站会话 cookie，再跳到 `/auth/callback` 恢复会话。
- 邮箱验证码有效期 10 分钟；每个邮箱、用途 60 秒内只能申请一次；每邮箱每小时最多 10 次、每 IP 每小时最多 30 次；单个验证码最多允许 5 次错误尝试。注册和重置密码的验证码不能混用。Redis 不可用时拒绝验证码/OAuth 操作。
- 未配置的 Google/GitHub 登录入口显示为不可用；SMTP 未配置时邮件发送返回服务不可用，不会跳过邮箱验证。

<a id="deployment-9"></a>

#### 配置文件

认证配置统一位于 **`APP_CONFIG.portalAuth`**，与项目已有配置加载方式一致：

- `NACOS_ENABLE=false`：读取 `config/${NODE_ENV}.json`，如 `config/development.json`。
- `NACOS_ENABLE=true`：读取 Nacos 对应 Data ID 的完整 JSON，在根节点加入 `portalAuth`；此时本地配置文件不参与合并。
- 认证逻辑不再读取旧 `PORTAL_*` 环境变量，也不读取通知模块的 SMTP 渠道配置。`.env` 仅保留应用启动、Nacos 连接等已有基础设置。
- 修改配置后重启 API 进程生效；所有 API 副本保持相同配置。

完整无密钥配置示例见 [portal-auth.config.example.json](#deployment)，将其中 `portalAuth` 节点合并到已有应用配置，保留原有 MongoDB、Redis 等节点。实际配置目录 `/config/` 已被 Git 忽略，示例单独保存在 `docs/` 以便随代码交付。

| 配置字段 | 必需性 | 说明 |
| --- | --- | --- |
| `portalAuth.publicUrl` | OAuth 必需 | 门户的浏览器 origin，例如 `https://hub.example.com`；不带路径、query 或 hash。生产必须 HTTPS |
| `portalAuth.jwtSecret` | 生产必需 | 至少 32 字节的随机密钥；所有 API 副本一致，轮换后旧 access token 失效 |
| `portalAuth.accessTokenExpires` | 可选 | 默认 `15m`，允许 `60s` 到 `1d` |
| `portalAuth.refreshTokenExpiresDays` | 可选 | 默认 `7`，允许 1–365 的整数，同时用于 refresh token 和 cookie 有效期 |
| `portalAuth.google.clientId` | Google 必需 | Google Web application 的客户端 ID |
| `portalAuth.google.clientSecret` | Google 必需 | 对应客户端密钥，仅后端保存 |
| `portalAuth.github.clientId` | GitHub 必需 | GitHub OAuth App 的客户端 ID |
| `portalAuth.github.clientSecret` | GitHub 必需 | 对应客户端密钥，仅后端保存 |
| `portalAuth.smtp.host` | 邮件必需 | SMTP 服务器地址 |
| `portalAuth.smtp.port` | 可选 | JSON 数字；默认 `587`（强制 STARTTLS），`465` 使用隐式 TLS |
| `portalAuth.smtp.user` | 邮件必需 | SMTP 用户名 |
| `portalAuth.smtp.pass` | 邮件必需 | SMTP 密码或服务商专用授权码 |
| `portalAuth.smtp.from` | 邮件必需 | 发件人，如 `Model Hub <no-reply@example.com>`，需要服务商允许的发件域名 |

`TRUST_PROXY` 仍沿用服务现有启动环境变量：仅在可信代理后设置正确代理跳数，保证 IP 限流有效，禁止让客户端绕过代理直连 API。

OAuth 发起请求使用独立的 IP 限流窗口（15 分钟最多 50 次），不套用邮箱密码登录的单邮箱 10 次限制。被限流时返回登录页，携带剩余等待秒数和经过校验的原目标路径；页面显示可恢复的提示及倒计时，等待期间仍可使用邮箱密码登录。供应商不可用或其他发起错误也回到登录页，不在浏览器展示接口 JSON。JSON 限流响应包含 `retryAfter` 和 `Retry-After` 响应头。

如果多个用户共用 OAuth 限流计数，检查实际 Nginx → 门户代理 → API 链路的 `X-Forwarded-For` 与 `TRUST_PROXY` 配置，确保 API 识别真实客户端 IP。不能直接信任公网传入的代理头，也不应通过移除限流处理该问题。

MongoDB 与 Redis 继续使用现有 `APP_CONFIG.mongodb` / `APP_CONFIG.redis`。多副本必须连接同一个 MongoDB 和 Redis。MongoDB 用户需要创建索引权限，以创建 `googleId`、`githubId` 的稀疏唯一索引；它们是新增可选字段，现有用户不需要补密码或第三方 ID。

配置模板同时补充在本地 `config/nacos-config-template.json`。密钥仅存于后端配置文件或 Nacos，不写入前端 `VITE_*` 变量。前后端无需新增依赖。

<a id="deployment-10"></a>

#### 本地与生产的路由

浏览器始终在门户 origin 上访问 `/api/v1/auth/*`。Vite 已去掉 `/api` 后转发至后端 `/v1/auth/*`，可在 `portal/.env.local` 设置：

```dotenv
PORT=7004
VITE_API_TARGET=http://localhost:7000
```

本地 `config/development.json` 设置 `portalAuth.publicUrl` 为 `http://localhost:7004`。后端实际端口须与 `VITE_API_TARGET` 一致。不要让 OAuth 直接回调 API 内部端口，否则浏览器 cookie 和门户会话无法对齐。

| 环境 | Google 回调 | GitHub 回调 |
| --- | --- | --- |
| 本地 | `http://localhost:7004/api/v1/auth/oauth/google/callback` | `http://localhost:7004/api/v1/auth/oauth/github/callback` |
| 生产示例 | `https://hub.example.com/api/v1/auth/oauth/google/callback` | `https://hub.example.com/api/v1/auth/oauth/github/callback` |

生产反向代理须将 `/api/` 转发到 API 并去掉 `/api` 前缀；SPA 须支持 `/auth/callback`、`/forgot-password` 深链接回退。门户和 API 使用同一浏览器 origin。不要通过宽松 CORS 或跨站 cookie 替代此拓扑。OAuth 回调 query 含一次性授权码，代理/访问日志应隐藏该路由 query。

<a id="deployment-11"></a>

#### Google 控制台

1. 在 Google Cloud / Google Auth Platform 创建项目，配置应用名称、支持邮箱、授权域名和 OAuth 同意信息。
2. 创建 **Web application** 类型的 OAuth 客户端，取得 Client ID / Client Secret。
3. 在 Authorized redirect URIs 中填入上述完整回调地址，必须与实际 origin、端口、路径一致。
4. 请求范围为 `openid email profile`，不申请离线访问或其他业务权限。
5. 测试状态配置测试用户；面向公众使用时完成对应发布设置及控制台要求。

详见 [Google Web Server OAuth 文档](https://developers.google.com/identity/protocols/oauth2/web-server) 和 [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)。

<a id="deployment-12"></a>

#### GitHub 控制台

1. Settings → Developer settings → OAuth Apps → New OAuth App。
2. Homepage URL 填门户地址；Authorization callback URL 填上述 GitHub 完整回调地址。
3. 创建并安全保存 Client Secret，与 Client ID 一起填入后端 `portalAuth.github`。开发和生产建议分别创建 OAuth App。
4. 请求范围为 `read:user user:email`，不需要仓库权限。用户必须拥有可用的已验证邮箱。

详见 [GitHub OAuth Web Flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) 和 [GitHub 邮箱接口权限](https://docs.github.com/en/rest/users/emails#list-email-addresses-for-the-authenticated-user)。

<a id="deployment-13"></a>

#### 邮件与上线验收

准备能访问 SMTP 的后端网络、发件域名和授权账号，并按邮件服务商配置 SPF / DKIM / DMARC。注册和找回密码邮件直接发送数字验证码，无须配置邮件跳转域名。

门户 `/terms` 与 `/privacy` 已提供无需登录即可访问的页面，支持中、英、日三种语言及协议间切换。正文集中维护于 `portal/src/i18n/legal.ts`，已按门户账号、AI 创作、任务计费及信息处理功能起草，并明确标记为待确认草案。上线前需确认运营主体、有效联系渠道、生效日期、适用法律、信息保存期限及实际第三方处理情况，再审核发布正式版本；页面中的请求处理和安全要求不代表新增了对应后端功能。

1. 配置完整时，`GET /api/v1/auth/providers` 返回相应入口为 `true`，响应不包含密钥。
2. 验证真实验证码邮件、60 秒重发限制、过期/错误/重复验证码被拒绝，注册成功后可刷新恢复会话。
3. 分别验证 Google/GitHub 新用户、再次登录、用户取消授权、state 失效、相同邮箱冲突和禁用用户。
4. 验证找回密码后新密码可登录、旧密码和旧 refresh token 不再可用。
5. 确认生产 cookie 的 `Secure` / `HttpOnly`、HTTPS、回调地址，以及多个 API 副本间的 OAuth/验证码互通。

真实 OAuth 和邮件验收需要部署方提供凭据；本地自动测试使用模拟提供方和 SMTP，不代表外部配置已经完成。


<a id="deployment-14"></a>

### 数据库迁移与回退

本地配置切换到其他 MongoDB 集群时，先确认数据来源与副本集事务能力。相同的数据库名不代表用户、模型、凭证、钱包和作品相同；不能将项目缺失解释成预算已用 0。

<a id="deployment-15"></a>

#### 完整迁移与回退

迁移工具为 [migrate-modelhub-to-atlas.cjs](../scripts/migrate-modelhub-to-atlas.cjs)。当前实现用于 Windows，源连接取私有配置 `mongodb.uri1`，目标 Atlas 连接取 `mongodb.uri`。不会在日志中打印连接串或业务文档。

1. 暂停 API、管理端、worker 和调度器，盘点数据、索引、遗留任务与资金基线。
2. 使用唯一 RUN 执行 `node scripts/migrate-modelhub-to-atlas.cjs backup RUN`。源库与现有目标库的 BSON 备份采用 AES-256-GCM 加密，密钥由 Windows 当前用户 DPAPI 保护；配置快照也加密保存。
3. 执行 `node scripts/migrate-modelhub-to-atlas.cjs copy RUN`。只向空的独立库 `modelhub_migrated_RUN` 写入，保留 ID、BSON 数值类型及关联；逐集合验证文档数、SHA-256 和非 TTL 索引。
4. 执行 `node scripts/migrate-modelhub-to-atlas.cjs switch RUN`。再次核验源数据与目标副本，最后恢复原 TTL 索引并核验全部索引，仅原子修改当前配置的数据库名。配置存在其他并发修改时拒绝覆盖。
5. 核验当前连接、只读快照事务并中止、用户归属、作品/素材关联、项目预算和迁移前后资金对账。先解决存储等启动前提，再恢复服务；不自动重放旧生成任务。

首次独立库迁移阶段保留原源库和原 Atlas 库。该阶段回退连接时，暂停后端，核对清单中的 `originalTargetDatabase`，只恢复连接中的数据库名；不要覆盖整份配置或删除迁移库。若随后已同步进原 `modelhub`，不能仅切换数据库名来恢复旧内容：须依据同步清单、加密备份和 `__before_sync_RUN_` 备份集合，另行核对并恢复相应集合。发生新业务写入后，先核对增量数据和资金。

备份及清单位于 Git 忽略的 `config/migration-backups/RUN/`，最近迁移状态位于 `config/migration-backups/latest-verification.json`。这些文件与私有配置不属于可随意清理的测试产物。DPAPI 备份需原 Windows 用户解密，跨机器恢复需单独安排密钥导出与保护。

<a id="deployment-16"></a>

#### 同步到指定的现有 modelhub

用户明确要求最终使用已有 `modelhub` 时，使用 [sync-modelhub.cjs](../scripts/sync-modelhub.cjs) 完成已有迁移副本到该库的同步。该工具当前限定源为已核验的 `20261103_03` 迁移副本，目标固定为 `modelhub`，并非任意数据库的覆盖工具。执行前暂停四个后端进程，使用唯一 RUN，例如 `node scripts/sync-modelhub.cjs 20261103_04`。

工具先重新加密备份现有目标数据，在 `modelhub` 内构建 `__sync_RUN_` 临时集合，核验 BSON 和索引后，将原集合改名为 `__before_sync_RUN_` 备份集合，再将临时集合提升为正式名称，最后仅将应用连接的数据库名改回 `modelhub`。全程不自动删除旧库、备份集合或执行业务任务；中断时保留清单与所有副本，先核对已完成阶段再恢复。

同集群的数据复制使用 MongoDB 的 [`$out`](https://www.mongodb.com/docs/manual/reference/operator/aggregation/out/) 写入临时集合，不依赖跨库重命名。集合存在检查在客户端过滤名称，避免 Atlas 对 `listCollections` 操作符的限制。切换集合不是跨集合事务，因此需保持维护暂停；全部正式集合及索引验证完成后才切换连接、进行事务和资金复核。

该次同步的加密备份及清单位于 `config/migration-backups/sync_RUN/`。原目标记录可在相应备份集合或加密备份中查回；不能因为备份集合与业务集合位于同一库，就把二者合并统计为业务账目或用于任务重放。

<a id="deployment-17"></a>

#### TTL 与一致性边界

工具在业务、资金、用户和模型集合上做完整 BSON 一致性检查。只有原有 `queue_snapshots.timestamp` 七天 TTL 遥测集合采用保留期感知的源端变化检查，排除即将正常过期的历史行；备份副本和完整复制仍进行全量 BSON 校验。目标 TTL 在全量数据校验后才启用，过期历史快照随后可能按原策略自然清理。

特殊集合、视图、不受支持的选项、目标库已存在、业务数据漂移或配置并发变化会阻止继续。中断的 RUN 不用于切换，保留其备份供排查，不自动删除或覆盖；使用清单确认已完成的阶段。

源库若为单机，迁移期间需阻止其他业务写入；工具的多次变化检查不等同于跨集合事务快照。迁移保持原有业务状态，不自动修复旧账、退款、重置余额、取消任务或更改价格。媒体数据库记录与 URL 一并复制；外部存储对象和本机媒体文件不因数据库迁移而搬迁。

<a id="deployment-18"></a>

#### 验证入口

- `node --test scripts/migrate-modelhub-to-atlas.test.cjs`：BSON 类型/分帧、损坏备份、配置原子切换前置条件及遥测 TTL 范围。
- `node scripts/inspect-language-readiness.cjs --out output/language-readiness.json`：模型、供应商、只读上游、项目与预算；先准备输出目录。
- `npm run audit:money`：只读资金检查。迁移前后对比发现原有异常时保留记录，不能自动调整资金。
- [运行前提](#deployment)、[存储](#deployment)、[资金与媒体](design.md#platform)。数据库可连接不代表存储、供应商或整个应用已就绪。

<a id="deployment-19"></a>

### 配置示例

以下仅为字段结构，必须按实际服务替换占位值，不能直接作为运行配置。

<a id="deployment-20"></a>

#### 认证

```json
{
  "portalAuth": {
    "publicUrl": "http://localhost:7004",
    "jwtSecret": "REPLACE_WITH_PRIVATE_VALUE",
    "accessTokenExpires": "15m",
    "refreshTokenExpiresDays": 7,
    "google": {
      "clientId": "REPLACE_WITH_PRIVATE_VALUE",
      "clientSecret": "REPLACE_WITH_PRIVATE_VALUE"
    },
    "github": {
      "clientId": "REPLACE_WITH_PRIVATE_VALUE",
      "clientSecret": "REPLACE_WITH_PRIVATE_VALUE"
    },
    "smtp": {
      "host": "",
      "port": 587,
      "user": "REPLACE_WITH_PRIVATE_VALUE",
      "pass": "REPLACE_WITH_PRIVATE_VALUE",
      "from": "Model Hub <no-reply@example.com>"
    }
  }
}
```

<a id="deployment-21"></a>

#### 数据胶囊与 MinIO

```json
{
  "workflowAssetStorage": {
    "provider": "datacapsule",
    "minio": {
      "endPoint": "minio.example.com",
      "port": 443,
      "useSSL": true,
      "bucket": "your-bucket",
      "accessKeyId": "REPLACE_WITH_PRIVATE_VALUE",
      "secretAccessKey": "REPLACE_WITH_PRIVATE_VALUE",
      "publicBaseUrl": "https://assets.example.com",
      "pathPrefix": "modelhub",
      "uploadTimeoutMs": 60000
    },
    "datacapsule": {
      "endPoint": "s3-endpoint.example.com",
      "port": 443,
      "useSSL": true,
      "bucket": "your-bucket",
      "accessKeyId": "REPLACE_WITH_PRIVATE_VALUE",
      "secretAccessKey": "REPLACE_WITH_PRIVATE_VALUE",
      "publicBaseUrl": "https://assets.example.com",
      "pathPrefix": "modelhub",
      "uploadTimeoutMs": 60000
    }
  }
}
```

<a id="deployment-22"></a>

#### 七牛 S3

```json
{
  "workflowAssetStorage": {
    "provider": "qiniu",
    "qiniu": {
      "endPoint": "s3.cn-east-1.qiniucs.com",
      "port": 443,
      "useSSL": true,
      "bucket": "your-bucket",
      "region": "cn-east-1",
      "accessKeyId": "REPLACE_WITH_PRIVATE_VALUE",
      "secretAccessKey": "REPLACE_WITH_PRIVATE_VALUE",
      "publicBaseUrl": "https://assets.example.com",
      "pathPrefix": "modelhub",
      "uploadTimeoutMs": 60000
    }
  }
}
```

<a id="module-registry"></a>

## 模块权限、菜单与审计

以下 AUTO 区域由模块描述符生成，统一列出权限、菜单、审计与设计补充。

<!-- AUTO:overview:START -->
### 仪表盘 (overview)

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| / | 总览 | overview | 0 |
<!-- AUTO:overview:END -->

<!-- AUTO:user:START -->
### 用户管理 (user)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| user | read, create, update, delete | user-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /users | 用户管理 | access | 20 |
<!-- AUTO:user:END -->

<!-- AUTO:role:START -->
### 角色管理 (role)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| role | read, create, update, delete | role-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /roles | 角色管理 | access | 30 |
<!-- AUTO:role:END -->

<!-- AUTO:permission:START -->
### 权限管理 (permission)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| permission | read, create | permission-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /permissions | 权限管理 | access | 40 |
<!-- AUTO:permission:END -->

<!-- AUTO:model:START -->
### 模型配置 (model)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| model | read, create, update, delete | model-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /models | 模型配置 | model-routing | 20 |
| /model-routing-rules | 路由策略 | model-routing | 10 |
<!-- AUTO:model:END -->

<!-- AUTO:task:START -->
### 任务记录 (task)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| task | read, create, update, delete | task-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /tasks | 任务记录 | business | 10 |
<!-- AUTO:task:END -->

<!-- AUTO:api-client:START -->
### 应用与 API 密钥 (api-client)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| api-client | read, create, update, delete | api-client-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /api-clients | 应用管理 | business | 5 |
<!-- AUTO:api-client:END -->

<!-- AUTO:audit:START -->
### 审计日志 (audit)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| audit | read | audit-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /audit-logs | 审计日志 | audit | 10 |
<!-- AUTO:audit:END -->

<!-- AUTO:stats:START -->
### 统计数据 (stats)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| stats | read | stats-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /stats | 统计报表 | overview | 5 |
<!-- AUTO:stats:END -->

<!-- AUTO:queue:START -->
### 队列管理 (queue)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| queue | read | queue-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /queues | 队列监控 | business | 20 |
<!-- AUTO:queue:END -->

<!-- AUTO:provider:START -->
### 供应商管理 (provider)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| provider | read, create, update, delete | provider-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /provider-configs | 供应商配置 | provider | 10 |
| /account-pool | 账号池 | provider | 20 |
| /provider-health | 供应商健康度 | provider | 30 |
<!-- AUTO:provider:END -->

<!-- AUTO:notification:START -->
### 通知中心 (notification)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| notification | read, create, update, delete | notification-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /notification-rules | 通知规则 | notification | 10 |
| /notification-records | 通知记录 | notification | 20 |
| /notifications | 消息中心 | notification | 30 |
<!-- AUTO:notification:END -->

<!-- AUTO:callback-log:START -->
### 回调日志 (callback-log)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| callback-log | read | callback-log-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /callback-logs | 回调日志 | audit | 15 |
<!-- AUTO:callback-log:END -->

<!-- AUTO:system-info:START -->
### 系统信息 (system-info)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| system | read | system-info-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /system-info | 系统信息 | system | 15 |
<!-- AUTO:system-info:END -->

<!-- AUTO:billing:START -->
### 计费与成本 (billing)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| billing | read, write | billing-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /billing/records | 用量账单 | billing | 10 |
| /billing/wallets | 余额充值 | billing | 20 |
| /account-costs | 成本分析 | billing | 30 |

#### 审计配置

| 控制器 | 资源类型 |
|--------|---------|
| AdminBilling | billing |
<!-- AUTO:billing:END -->

<!-- AUTO:link-conversion:START -->
### 请求转换配置 (link-conversion)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| link-conversion | read, update | link-conversion-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /link-conversion-config | 请求转换配置 | model-routing | 30 |
<!-- AUTO:link-conversion:END -->

<!-- AUTO:menu:START -->
### 菜单管理 (menu)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| menu | read, create, update, delete | menu-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /menus | 菜单管理 | access | 5 |
<!-- AUTO:menu:END -->

<!-- AUTO:portal-user:START -->
### Portal 用户管理 (portal-user)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| portal-user | read, update, delete | portal-user-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /portal-users | Portal 用户 | access | 25 |
<!-- AUTO:portal-user:END -->

<!-- AUTO:workflow:START -->
### 工作流管理 (workflow)

#### 权限定义

| 资源 | 操作 | 所属模块 |
|------|------|---------|
| workflow | read, update, delete | workflow-management |

#### 菜单配置

| 路径 | 标签 | 父级 | 排序 |
|------|------|------|------|
| /workflows | 工作流管理 | business | 35 |
<!-- AUTO:workflow:END -->


## 创作闭环接口与数据

- 公开只读：GET /v1/catalog/drama-templates（search、page、pageSize，最大 48）与 GET /v1/catalog/drama-templates/:id。只投影故事结构；不使用登录刷新或返回内部模型绑定。官方静态模板与已发布社区模板共同分页。
- 登录后投稿：POST /v1/creation-templates/submissions；GET 同路径查询本人的投稿。提交参数为 kind、sourceId、name、description、instructions，服务端读取所属源项目并构建不可变快照，客户端不能指定公开状态。
- 后台审核：GET /api/v1/admin/creation-templates、GET /:id、PUT /:id/review（action=publish/reject/withdraw，note）。使用既有 JWT、角色与权限守卫。
- 镜头关联：POST /v1/drama-workflows（projectId、shotId、kind=image/video、revision）；GET /v1/drama-workflows/by-workflow/:workflowId；POST /v1/drama-workflows/:id/import（runId、nodeId）。后端分别验证作品、关联、运行的所有者、媒体类型和输入指纹。

新增集合 creation_template_submissions 和 drama_workflow_links，由 WorkflowModule 注册。投稿以 ownerId/kind/sourceId/sourceFingerprint 唯一；关联以 id、workflowId 唯一。工作流发布复用投稿 ObjectId 作为 workflow_templates 的 ID，重复审核不产生重复模板。短剧采用已发布快照；旧官方静态模板继续有效。已有模型配置、钱包、项目及模板无需数据迁移。

关联流程运行时保存 workflow_runs.definitionSnapshot 与 definitionHash。后续节点调度、失败策略和重试使用同次运行的快照，后续画布编辑不改变该次执行；普通及历史未保存快照的运行继续原路径。运行列表不返回完整快照。短剧候选增加 source=workflow 和 workflowOrigin（workflowId/runId/nodeId/workflowVersion/definitionHash/sourceRevision），导入使用确定性候选 ID 保证幂等，并沿用后台媒体归档。

验证命令：

- npm run test:creation:browser：先构建到 output/creation-portal-dist 与 output/creation-dashboard-dist，再运行门户与审核后台的隔离浏览器用例，不替换正在服务的 portal/dist 或 dashboard/dist。
- npx jest --cacheDirectory ./output/creation-jest-cache --runInBand --runTestsByPath src/creation/creation-loop.integration.spec.ts：隔离 MongoDB、模拟身份与计费依赖，不连接真实供应商或钱包。

关联镜头的高级流程模型任务现计入原短剧项目预算；下文规定统一预算准入及核对流程。生成开关同时检查创建分支、新运行和失败重试。生产上线仍需按既有部署方式发布后端、Portal 与管理后台，并确认数据库索引及角色权限。

### 模板推荐与项目漏斗（P2）

TemplateInsightsService 从 workflows / short_drama_projects 的 templateSource，按模板、所属账号、项目聚合实际 workflow_runs / short_drama_candidates。关联同时验证 workflowId/projectId 与 triggerId/ownerId。输出 copies、creators、startedProjects、completedProjects、startedCreators、completedCreators，不输出账号、剧本、节点参数或素材。统计保留当前存量直接副本，按模板 ID 跨版本汇总，不是永久累计事件账本。

工作流从模板创建时由服务端第三参数写入 templateSource.id/version，普通创建和表单更新不能指定归因；工作流及短剧增加 templateSource.id/owner 复合索引。旧来源不明的项目不迁移猜测，已存在的短剧来源可直接统计。归档保留、删除移出；重复运行和导出通过项目级 max 聚合去重。短剧完成要求 source=render、kind=export、status=succeeded；工作流要求至少一次所属账号的运行 status=succeeded。短剧 upload 不计启动，model/render/workflow 计制作活动。

两个公开目录增加推荐排序与 metrics；短剧另支持 official/community 来源过滤，工作流保持原有筛选。推荐分数为 3*ln(1+completedCreators)+ln(1+startedCreators)+0.25*ln(1+creators)，相同分数按创建时间排序。工作流先在完整可公开且匹配筛选的 ID 集合上排序，再分页，避免仅对当前页排序。每种类型内存缓存 60 秒，同实例并发统计请求合并，聚合限制 10 秒；缓存失败不伪造成功数据。部署多实例时刷新时间可相差最多一分钟。当前为目录规模的内存排序，模板或归因项目量增长时需结合生产执行计划评估预聚合，不能把此实现当作海量推荐服务。

GET /api/v1/admin/creation-templates/insights?kind=short-drama|workflow&page=1 返回逐模板效果、全量阶段合计及 computedAt；复用现有 admin/super_admin 角色和 workflow:read 权限。该项目效果接口只读，成功数仍从服务端结果计算。新增操作事件独立统计，不能写入付费金额或成功状态。

验证：src/creation/template-insights.integration.spec.ts 使用隔离 MongoDB 验证所有权关联、去重、完成定义、删除与归档、推荐/筛选/分页、下架隔离、归因写入和缓存合并；creation-loop.integration.spec.ts 验证统计接口鉴权与查询校验。npm run test:creation:browser 覆盖发现页排序、来源筛选、活动数据及后台效果类型切换、零分母展示与原有创作闭环。

### 统一预算、操作事件与阶段模板

门户网页生成使用登录账号鉴权，不要求用户创建或启用 API Key。短剧查看报价只校验作品、模型和参数，不创建计费身份、不启动任务。确认制作及网页工作流运行时，后台通过 `ensureExecutionBillingKey` 原子绑定 `portal_users.executionBillingKey` 并确保零余额钱包存在；已有用户优先绑定之前网页执行所用的最早有效 internal Key 钱包，之后停用或删除开发者 Key 不改变该绑定。无可复用钱包时使用 `portal:<用户ID>`；不迁移或合并其他钱包余额，也不自动充值。网页绑定始终按 internal 计费，开发者 API 继续通过 Key 鉴权。管理后台钱包按账号显示“网页创作”，可继续沿用原充值及流水核查入口。

新字段使用字符串部分唯一索引；部署前需确认 `portal_users.executionBillingKey` 索引已创建。作品所有权、模型角色权限、项目预算及钱包原子预扣费继续有效。普通短剧生成通过服务端 `reserveEstimate` 预留估算余额（含 token 任务），不设置单次 `maxCharge`；成功后按实际用量和账单价格快照结算，金额可以高于或低于预估。项目预算按预估检查是否允许开始新任务，实际结算可能使已用金额超过预算，此时剩余显示为零并阻止新的付费提交；它不是账号余额，调高预算不会充值。差额余额不足时结算保持待处理，补足后重试，不能静默封顶或重复扣款。已有带 `maxCharge` 的账单仍按原规则处理，不追补历史差额。真实充值和模型调用需在部署后另行验收。

关联镜头流程的 NodeExecutor 在创建模型任务前调用 WorkflowBudgetService。drama_workflow_budget_tasks 按 runId/nodeId/attempt 的哈希唯一，记录模型配置版本、参数指纹、授权上限和任务关联。与普通短剧报价共用项目 budgetHolds，通过单次条件更新验证「全部已用和预留 + 本次上限 <= budgetLimit」。模型参数验证及现有积分估价通过后才预留；传入 TaskService 的可信 maxCharge 继续约束实际结算。普通独立工作流沿用原路径。钱包余额和供应商成本不等于项目预算，整个流程没有提前计算总报价，后续节点可能因预算不足停止，前序已提交节点仍会扣费。

节点提交先以 ready→submitting 原子认领，成功绑定 taskId；相同节点尝试不能重复调用创建。未知提交结果保留预留，通过受信任的 task metadata、运行执行密钥核对已存在任务。仅明确的提交前拒绝释放；settled/refunded 计费记录确认后条件更新 hold，重复核对不会重复释放。免计费密钥的终态任务核对为 0。归档、暂停生成、无效节点状态阻止新提交。旧版本已提交、未带预算关联的高级任务不倒填为零消费；金额超授权、结果不明且查无任务的记录需人工核对，不直接删除 hold 重试。

POST /v1/creation-events/public 接受 template_view/create_click、kind、templateId、sessionId（UUID）；仅允许当前公开模板，按实例/IP 每分钟最多 120 次。POST /v1/creation-events 接受 quote_viewed/take_selected/download_started、projectId、referenceId，要求登录、所属项目及有效报价/成功候选，下载开始还要求成功成片 URL。DTO 拒绝额外字段，不采集剧本、素材 URL、费用、凭证或原始 IP。会话/账号只保留哈希。creation_events 按 UTC 日去重，TTL 90 天；GET /api/v1/admin/creation-templates/funnel?kind=short-drama|workflow 查询近 30 天。浏览/采用按会话去重，短剧操作按项目去重，不将匿名浏览与登录作品强行拼接为完整转化率。事件来自浏览器且可受重复会话、拦截或请求伪造影响，不参与费用和成功结果统计；发送失败不阻塞主要操作。选片是点击信号，下载是开始信号，均不证明保存或下载完成。

POST /v1/short-dramas/:id/stage-templates 接受 revision/templateId/stage=characters|storyboard。服务端读取官方或已发布模板，角色阶段只追加角色；分镜阶段追加完整依赖的角色、场景和镜头，全部重新分配 ID、移除选片与制作参数。保留原有故事、设置、条目及素材，撤销角色/分镜确认；超出原有数量或时长限制时整次失败。作品修订条件更新同时保存 history 和 stageTemplates（最近 50 条 id/version/stage/appliedAt/revision），并发修订不重复追加。历史恢复只恢复草稿，不抹除应用记录。

POST /v1/drama-workflows 可选 templateId，将公开工作流的可移植快照复制到新的镜头流程，并记录 templateSource.id/version。模板须包含所选类型的媒体节点；不自动填充任意图输入，也不自动运行。已下架模板不能新采用，已有副本独立。工作流模板详情包含 compatibility.checkedAt/issues/runnable，只检查当前模型配置存在、启用和显式版本匹配；不承诺参数、素材或外部供应商完整可用。真正运行仍使用原参数校验、权限与计费路径。

### 本地发布预检

先执行隔离构建、专项集成测试及 npm run test:creation:browser；后端可用 `npx tsc -p tsconfig.build.json --outDir output/creation-api-dist --tsBuildInfoFile output/creation-api.tsbuildinfo` 构建，不覆盖正在服务的 dist。`node scripts/check-creation-local.cjs --out output/creation-local-preflight.json` 只检查本机 API/后台的 JSON readiness、未登录保护、媒体工具和 Redis。MongoDB 不是回环地址时默认跳过；确认配置目标后可加 --inspect-configured-db 只读核查事务能力、模型类型与索引，indexPlan 只列缺项，不创建索引。预检不启动 worker/scheduler，不重放旧队列，不调用付费模型，不打印连接串或凭证。

发布前需要确保 creation_template_submissions、drama_workflow_links、drama_workflow_budget_tasks 的唯一索引和 creation_events 的唯一/TTL/查询索引、tasks 的预算关联索引已存在；先排查重复数据，再按索引计划执行。构建或隔离测试通过不证明本地运行进程已加载新代码。真实生成验收需明确本地账号、钱包、费用上限及运行中的 API/媒体工具；按模板创建→报价确认→少量生成→高级流程→回传选片→导出→下载开始逐项验收，并核对项目预算、钱包与事件，不能以静态 HTTP 200 或模拟结果替代。

### 统一预算、操作事件与阶段模板

关联镜头流程的 NodeExecutor 在创建模型任务前调用 WorkflowBudgetService。drama_workflow_budget_tasks 按 runId/nodeId/attempt 的哈希唯一，记录模型配置版本、参数指纹、授权上限和任务关联。与普通短剧报价共用项目 budgetHolds，通过单次条件更新验证「全部已用和预留 + 本次上限 <= budgetLimit」。模型参数验证及现有积分估价通过后才预留；传入 TaskService 的可信 maxCharge 继续约束实际结算。普通独立工作流沿用原路径。钱包余额和供应商成本不等于项目预算，整个流程没有提前计算总报价，后续节点可能因预算不足停止，前序已提交节点仍会扣费。

节点提交先以 ready→submitting 原子认领，成功绑定 taskId；相同节点尝试不能重复调用创建。未知提交结果保留预留，通过受信任的 task metadata、运行执行密钥核对已存在任务。仅明确的提交前拒绝释放；settled/refunded 计费记录确认后条件更新 hold，重复核对不会重复释放。免计费密钥的终态任务核对为 0。归档、暂停生成、无效节点状态阻止新提交。旧版本已提交、未带预算关联的高级任务不倒填为零消费；金额超授权、结果不明且查无任务的记录需人工核对，不直接删除 hold 重试。

POST /v1/creation-events/public 接受 template_view/create_click、kind、templateId、sessionId（UUID）；仅允许当前公开模板，按实例/IP 每分钟最多 120 次。POST /v1/creation-events 接受 quote_viewed/take_selected/download_started、projectId、referenceId，要求登录、所属项目及有效报价/成功候选，下载开始还要求成功成片 URL。DTO 拒绝额外字段，不采集剧本、素材 URL、费用、凭证或原始 IP。会话/账号只保留哈希。creation_events 按 UTC 日去重，TTL 90 天；GET /api/v1/admin/creation-templates/funnel?kind=short-drama|workflow 查询近 30 天。浏览/采用按会话去重，短剧操作按项目去重，不将匿名浏览与登录作品强行拼接为完整转化率。事件来自浏览器且可受重复会话、拦截或请求伪造影响，不参与费用和成功结果统计；发送失败不阻塞主要操作。选片是点击信号，下载是开始信号，均不证明保存或下载完成。

POST /v1/short-dramas/:id/stage-templates 接受 revision/templateId/stage=characters|storyboard。服务端读取官方或已发布模板，角色阶段只追加角色；分镜阶段追加完整依赖的角色、场景和镜头，全部重新分配 ID、移除选片与制作参数。保留原有故事、设置、条目及素材，撤销角色/分镜确认；超出原有数量或时长限制时整次失败。作品修订条件更新同时保存 history 和 stageTemplates（最近 50 条 id/version/stage/appliedAt/revision），并发修订不重复追加。历史恢复只恢复草稿，不抹除应用记录。

POST /v1/drama-workflows 可选 templateId，将公开工作流的可移植快照复制到新的镜头流程，并记录 templateSource.id/version。模板须包含所选类型的媒体节点；不自动填充任意图输入，也不自动运行。已下架模板不能新采用，已有副本独立。工作流模板详情包含 compatibility.checkedAt/issues/runnable，只检查当前模型配置存在、启用和显式版本匹配；不承诺参数、素材或外部供应商完整可用。真正运行仍使用原参数校验、权限与计费路径。

### 本地发布预检

先执行隔离构建、专项集成测试及 npm run test:creation:browser；后端可用 `npx tsc -p tsconfig.build.json --outDir output/creation-api-dist --tsBuildInfoFile output/creation-api.tsbuildinfo` 构建，不覆盖正在服务的 dist。`node scripts/check-creation-local.cjs --out output/creation-local-preflight.json` 只检查本机 API/后台的 JSON readiness、未登录保护、媒体工具和 Redis。MongoDB 不是回环地址时默认跳过；确认配置目标后可加 --inspect-configured-db 只读核查事务能力、模型类型与索引，indexPlan 只列缺项，不创建索引。预检不启动 worker/scheduler，不重放旧队列，不调用付费模型，不打印连接串或凭证。

发布前需要确保 creation_template_submissions、drama_workflow_links、drama_workflow_budget_tasks 的唯一索引和 creation_events 的唯一/TTL/查询索引、tasks 的预算关联索引已存在；先排查重复数据，再按索引计划执行。构建或隔离测试通过不证明本地运行进程已加载新代码。真实生成验收需明确本地账号、钱包、费用上限及运行中的 API/媒体工具；按模板创建→报价确认→少量生成→高级流程→回传选片→导出→下载开始逐项验收，并核对项目预算、钱包与事件，不能以静态 HTTP 200 或模拟结果替代。


<a id="social-publishing"></a>

## 平台发布中心配置与接口

功能默认关闭。SocialModule 复用 APP_CONFIG、MongoDB、Redis、Bull 和既有存储适配器；不读取或修改私有配置示例。下面是需要合并到 Nacos/本地配置的占位结构，平台密钥及 32 字节 Base64 加密密钥由部署系统注入，不能直接使用占位文本启动：

~~~json
{
  "social": {
    "enabled": false,
    "publicUrl": "https://portal.example.com",
    "activeKeyId": "v1",
    "encryptionKeys": { "v1": "<32字节随机密钥的标准Base64>" },
    "mediaHosts": ["media.example.com"],
    "maxMediaBytes": 134217728,
    "maxAccounts": 20,
    "maxDailyPosts": 20,
    "lateWindowMinutes": 30,
    "platforms": {
      "douyin": {
        "enabled": false,
        "clientId": "<client_key>",
        "clientSecret": "<client_secret>",
        "redirectUri": "https://portal.example.com/api/v1/social/oauth/douyin/callback",
        "scopes": ["user_info"],
        "directPublish": false,
        "h5Publish": false,
        "queryEnabled": false,
        "aiDirectPublishApproved": false
      },
      "kuaishou": {
        "enabled": false,
        "clientId": "<app_id>",
        "clientSecret": "<app_secret>",
        "redirectUri": "https://portal.example.com/api/v1/social/oauth/kuaishou/callback",
        "scopes": ["user_info"],
        "directPublish": false,
        "queryEnabled": false,
        "aiDirectPublishApproved": false
      }
    }
  }
}
~~~

配置生效需要按现有 Nacos 策略重启。publicUrl 必须是 HTTPS 门户根地址，OAuth 回调必须同源；代理将外部 /api/v1/social 转发到 API 进程的 /v1/social。绑定使用 Secure、HttpOnly、SameSite=Lax 的十分钟浏览器 Cookie；跨域回调不会携带它。平台后台需登记精确的回调地址。Webhook 外部地址为 /api/v1/social/webhooks/douyin，代理须保留原始 JSON 请求字节及 X-Douyin-Signature，不能重新序列化 JSON。

| 能力 | 显式开关与权限 |
| --- | --- |
| 抖音直接单视频 | directPublish，video.create.bind；需开通相应代发应用能力 |
| 抖音 H5 图片/视频 | h5Publish；应用配置具备 aweme.share、h5.share、open.get.ticket；回调追踪需要 share-id；普通投稿不要求转发到日常的 aweme.forward |
| 抖音数据 | queryEnabled；queryMode=oauth 使用旧版 video.data；queryMode=business 使用独立 BusinessToken 与真实 video.data.bind 经营授权 |
| 快手视频 | directPublish，user_video_publish；必选小于 10 MiB 的 JPEG 封面 |
| 快手数据 | queryEnabled，user_video_info |
| AI 直接发布 | aiDirectPublishApproved 默认 false，运营确认所接应用、素材标识与实际投稿声明路径后才可开放 |

scopes 只能填写平台已批准且本产品实际使用的范围；绑定仅有 user_info 时只能管理账号。发布时还会检查账号真正授予的 scope。抖音 H5 使用应用 client_token 和 open ticket，签名票据加密存 Redis；不会把用户 token 放进链接或二维码。快手返回的上传网关必须属于 gifshow.com / kuaishou.com 的子域并支持 HTTPS；当前实现不向 HTTP 降级，获批网关的 TLS 和分片行为须在联调确认。


### 媒体、队列与部署

- API、worker、scheduler 需使用相同的 social 配置、MongoDB 和 Redis；admin-server 需要读取相同配置和数据以实施运营控制。Redis DB/前缀沿用既有 QueueModule，不单独建立第二套客户端。
- 首次部署创建七个 social_* 集合索引；关键唯一索引为平台身份、发布单幂等键和发布单/账号目标。已有数据需先排查重复；Mongoose 声明不等于线上索引已经创建，不在此功能中自动执行生产迁移。
- mediaHosts 精确列出可信 HTTPS 存储/CDN/输出来源域名；每次重定向均重新检查白名单、端口和公网 DNS，并固定实际连接 IP。发布副本地址也必须位于允许域名且能被平台公开抓取，不能使用马上过期的签名 URL。
- FFprobe/FFmpeg 路径使用 SOCIAL_FFPROBE_PATH / SOCIAL_FFMPEG_PATH，可回退 DRAMA_* 路径和系统命令；AI 标识字体使用 SOCIAL_FONT_FILE，支持现有 Windows 微软雅黑和 Linux DejaVu 回退。运行进程需要临时目录空间和工具执行权限。
- 接受 H.264 MP4（最长 15 分钟、最大 128 MiB）及 JPEG/PNG（每张最大 20 MiB，最多 9 张）。原有普通上传仍为 20 MiB；只有服务端发布副本 MP4 可使用 128 MiB。平台最终限制更严时以平台结果为准。
- AI 发布副本添加可见 AI generated 提示及来源 comment 元数据；系统识别的工作流输出、短剧生成归档与成片不能取消 AI 声明。该通用元数据不代表通过具体平台或国家标准合规认证；H5 需由用户在平台完成适用声明，直接投稿保持默认关闭直到真实声明链路确认。
- 存储新增用途 social-publish，对象路径由既有存储实现生成。平台发布副本不随草稿或原始素材记录删除而物理删除，避免已确认任务失效；自动物理清理、平台侧撤权和作品删除当前不提供。解绑会删除本地凭证并阻止新投稿，用户还可在平台授权管理中撤权。
- 密钥轮换：先向所有进程增加新 keyId 并保留旧密钥，再切换 activeKeyId；刷新/重新授权会重写密文。确认旧凭证及 Redis 票据不再引用旧 keyId 后才删除旧密钥。备份与配置恢复须保留相应版本。
- 用户确认、授权版本撤销及创建前状态屏障使用 majority 写入（最长等待 10 秒）；副本集需能完成多数派确认。未获得持久化确认不会调用平台创建接口。Mongo 确认单即持久化 outbox，scheduler 每 15 秒补偿；目标租约为 10 分钟。Redis 队列任务 attempts=1，由 Mongo 状态决定安全重试。submitting 失联不重试；preparing/uploading 可重新准备。默认迟到窗口 30 分钟，超过窗口标记 missed。
- 每账号默认每日最多 20 次创建请求，计数按 Asia/Shanghai 自然日。查询保留累计快照，最多自动采样约 169 次；平台缺少查询 scope 或不能核实公开状态时保留 processing，并说明原因。

### API 合同

门户路由为 /v1/social，沿用 PortalJwtGuard、响应封装和输入 DTO。Cookie 写入操作还校验 x-csrf-token；Bearer 操作不依赖 CSRF Cookie。平台授权失效返回可理解的 409，不冒充本站登录失效的 401。

| 方法与相对路径 | 行为 |
| --- | --- |
| GET /platforms、GET /accounts | 能力及账号，隐藏凭证和平台身份字段 |
| POST /accounts/:platform/authorizations | 发起绑定或对指定 accountId 重新授权 |
| GET /oauth/:platform/callback | 单次授权回调，固定返回门户 /social |
| PATCH /accounts/:id、DELETE /accounts/:id | 修改备注、解绑并取消未提交计划 |
| POST /accounts/:id/business-connection | 本人主动连接或检查抖音经营权限，不创建平台作品 |
| POST /posts、GET /posts、GET /posts/:id | 创建、分页、读取发布单 |
| PATCH /posts/:id | 带 revision 保存草稿和账号目标 |
| POST /posts/:id/preflight | 逐账号检查素材、权限、声明及计划 |
| POST /posts/:id/confirm | accepted=true，revision，targets，Idempotency-Key；冻结素材并确认 |
| POST /targets/:id/cancel、POST /targets/:id/retry | 取消提交前任务、重新确认明确失败任务 |
| POST /targets/:id/platform-link | 生成短期 H5 签名链接并保存/复用有效 share-id |
| POST /targets/:id/resolve | 带 remoteId 查询核实，不能直接改成功状态 |
| GET /targets/:id/details、GET /analytics | 执行日志、指标快照及分页累计指标 |
| POST /webhooks/douyin | 验证原始字节 SHA-1 签名；核对应用、share-id 和平台用户 |

后台为 /api/v1/admin/social（GET，social:read）和 /api/v1/admin/social/controls（PATCH，social:update）。暂停 key 为 global、platform:douyin、platform:kuaishou、user:用户ID 或 account:账号ID。暂停在不可逆提交前检查；已受理作品不会被删除。后台菜单和审计由 socialDescriptor 自动注册，已有角色需要分配新权限。

隔离验证：npm test -- --runInBand --runTestsByPath src/social/social.integration.spec.ts src/social/social-runtime.spec.ts src/social/social-safety.spec.ts src/portal-auth/portal-social-auth.spec.ts src/portal-auth/portal-notification.spec.ts；npm run build；npm --prefix portal run build；npm --prefix dashboard run build；npm run validate:dashboard-menu；npm run validate:docs。浏览器专项为 portal/e2e/social-publishing.spec.cjs，使用 playwright.creation.config.cjs 及 output/ 下的隔离前端构建，不启动真实投稿 worker。

平台依据（接入时核对官方权限与获批应用合同）：[抖音新投稿](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/video-create)、[抖音 H5](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/sdk/web-app/h5/share-to-h5/)、[抖音事件](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/webhooks/summarize)、[快手登录](https://open.kuaishou.com/platformDocs/openAbility/kwaiLogin)、[快手投稿](https://open.kuaishou.com/platformDocs/openAbility/contentManagement/createAVideo.html)、[快手查询](https://open.kuaishou.com/platformDocs/openAbility/contentManagement/searchForVideos.html)。代码完成后仍需用已获批应用完成回调、授权刷新、媒体上传、用户确认及查询口径的真实联调，再开启对应开关。

### 灰度、监控和验收入口

social 支持以下增量配置（ID 为占位值；不要写入用户凭证）：

~~~json
{
  "rollout": { "mode": "allowlist", "ownerIds": ["待替换的门户用户ID"], "accountIds": [] },
  "monitoring": { "backlogMinutes": 10, "authExpiryHours": 24, "cooldownMinutes": 15 }
}
~~~

rollout 未配置或 mode=all 时兼容原行为；allowlist 的空范围拒绝所有新授权与投稿，未知模式也拒绝。用户或既有账号命中任一个范围即可发布，新绑定需要用户命中。调整范围后须保证四类进程使用相同配置并完成滚动更新，不能仅重启 API。已提交作品的数据查询不受灰度收缩影响。

| 入口 | 用途 |
| --- | --- |
| GET /api/v1/admin/social/readiness | social:read；只读就绪检查、灰度范围数量、运行快照及平台验收缺口 |
| POST /v1/social/targets/:id/resync | 门户本人已受理/公开作品重新安排查询，不创建平台作品；目标级一分钟冷却 |
| GET /metrics | Prometheus 指标；生产通过既有网络隔离限制抓取来源 |

就绪检查核对七个集合实际存在的关键唯一索引及部分索引条件，不运行 init/syncIndexes/createIndexes。消费者媒体工具使用 SOCIAL_FFMPEG_PATH / SOCIAL_FFPROBE_PATH，兼容 DRAMA_* 后备路径；检查结果由实际 Worker 执行版本命令后写入 Redis，避免用后台进程所在机器代替消费者检查。工具每五分钟复查，心跳每 30 秒更新；90 秒无存活消费者、成功调度或监控快照视为未就绪。

指标为 modelhub_social_enabled、modelhub_social_targets{platform,status}、modelhub_social_issue_count{platform,check}、modelhub_social_heartbeat_timestamp_seconds{role} 和 modelhub_social_snapshot_timestamp_seconds。标签只使用固定平台、状态和异常类别，不带账号、用户、作品 ID 或凭证。四类进程可共同采集；跨实例聚合时使用 max，避免将共享库计数重复相加。

monitoring/social-publishing.rules.yml 提供结果不明、失联、工具缺失、积压、授权到期及监控快照过期规则。需由部署环境将它加入 Prometheus rule_files，并配置 Alertmanager 路由；提交文件不等于线上规则已加载。全部服务不可抓取时仍需平台现有的 up/进程存活告警。监控采集自身依赖 Redis/MongoDB，因此快照过期规则应由外部监控评估。

系统通知事件为 social_publish_alert 和 social_publish_recovered，在后台通知规则中选择事件、严重级别、接收人及渠道。默认提醒间隔 15 分钟、恢复提醒一次；通知渠道仍执行自身限流、冷却、队列投递及审计。规则存在只证明有匹配配置，不能证明渠道已送达。启动前两分钟暂缓消费者/调度/工具故障通知，其余异常立即进入规则匹配；后台仍显示未就绪项。

真实联调顺序：

1. 核对应用主体、获批应用类型、精确回调 URL、可用 scope、网关 TLS 和公开素材域名，保持灰度白名单。
2. 使用真实账号走完整绑定和重新授权，核对 openId 归属、实际 scopes、凭证刷新和解绑后旧计划阻断。
3. 通过门户明确确认测试素材；逐平台检查上传、受理、平台公开状态、AI 声明和数据口径；H5 需用户在正确抖音账号中手动确认。
4. 通过运营页核对计划、执行日志和真实平台作品；核对超时 unknown 不会自动重发。故障注入只在隔离环境进行。
5. 核对通知渠道实际送达、恢复通知、Prometheus 规则加载和快照过期检测，再逐批扩大开放范围。

抖音旧版 OAuth 与新版经营查询可显式选择，均需核对实际获批应用类型和范围。快手服务端图文能力尚未启用；[服务端投稿文档](https://open.kuaishou.com/platformDocs/openAbility/contentManagement/createAVideo.html)与[移动端 SDK](https://open.kuaishou.com/platformDocs/develop/mobile-app/android)是不同接入路径，不能将客户端分享当作网站服务端图文已完成。

### 抖音经营数据配置与凭证

以下字段合并到 social.platforms.douyin；示例只演示数据能力，发布所需范围应依实际审批单独配置：

~~~json
{
  "queryEnabled": true,
  "queryMode": "business",
  "businessTokenSecret": "<实际应用获批经营凭证签发密钥>",
  "webhookSecret": "<实际应用事件签名密钥>",
  "scopes": ["user_info", "video.data.bind"]
}
~~~

queryMode 默认 oauth，保持原有已获批 video.data 行为；不对快手启用 business。businessTokenSecret 必须显式提供，不回退普通 clientSecret。[官方凭证文档](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/server/basic-abilities/interface-request-credential/business-token/get-business-token)区分经营签发密钥与普通 AppSecret，并要求相应应用准入及 ma.business_token 能力；移动网站应用使用 OAuth 得到的 open_id。上线前需按实际应用控制台确认密钥来源，不能照搬其他应用类型。webhookSecret 用于事件验签；未配置时兼容原 clientSecret。

用户在电脑上完成该应用的扫码经营授权，再在门户点击「连接经营数据」。代码使用 POST /oauth/business_token/ 签发，POST /oauth/refresh_biz_token/ 刷新，POST /oauth/business_scopes/ 核查真实权限；权限撤销或 token 失效只标记 businessStatus=needs_auth。已签发凭证在同一账号 AES-GCM 密文中独立保存，普通 OAuth 刷新保留它；重新授权和解绑清除它。连接签发有一分钟冷却，后台查询不会自动签发新关系。

查询为 POST /api/douyin/v1/video/video_data/，query 带 open_id，JSON 带 item_ids，access-token 请求头只放经营 token。实现对照[官方服务端 SDK](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/sdk-overview)对应合同；支持平台包装响应与官方凭证示例的平铺响应。每次查询先检查 video.data.bind 仍有效，不能仅信任授权时的旧范围。

[官方字段下线通知](https://developer.open-douyin.com/forum/bulletin/post/6736c38048f043667b75f70a)说明新版接口移除 is_reviewed/video_status。匹配作品 ID 可以核实当前账号归属并保存统计，但不能证明公开可见；保持 processing，展示待平台核对提示，不设置 publishedAt。需要公开状态的自动终态判定，仍待实际应用获批的其他可见性合同。

### 只读验收命令

将有 social:read 权限的管理员令牌放入本机 SOCIAL_READINESS_ADMIN_TOKEN 环境变量，令牌不作为命令参数：

~~~powershell
npm run social:readiness -- --base-url https://admin.example.com --output output/social-readiness.json
npm run social:readiness -- --base-url https://admin.example.com --require-acceptance
node --test scripts/check-social-readiness.test.cjs
~~~

命令仅 GET /api/v1/admin/social/readiness，不启动消费者、不读取队列、不投稿。地址须为 HTTPS 根地址，本机回环 HTTP 除外；拒绝 URL 凭证、查询参数、重定向及非 output/ 报告路径。报告采用字段白名单，不输出令牌或配置原文。退出码 0 表示所选检查通过、1 表示请求或报告失败、2 表示未就绪；加 --require-acceptance 后也将 pending 视为未通过。当前真实平台验收仍独立标记 pending，因此环境就绪不代表最终验收通过。

### 本地试用所需审批与配置

第一轮仅验证绑定：在两平台创建网站应用，准备平台分配的应用 ID、服务端密钥、已登记回调地址、user_info 权限及可授权的测试账号。测试应用的权限与账号限制以控制台为准；创建应用不等于已获全部发布权限。应用申请资料准备主体信息、应用名称/Logo/类别、网站地址、功能说明或演示、用户协议与隐私政策；主体认证、备案或域名证明等具体材料按实际应用要求提供，不统一承诺个人开发者可开通所有能力。

| 试用范围 | 抖音申请项 | 快手申请项 |
| --- | --- | --- |
| 账号绑定 | 网站应用与 user_info | 网站应用与 user_info |
| 直接发布单视频 | 代替用户发布内容到抖音，video.create.bind | user_video_publish |
| 用户在平台确认图片/视频 | 发布内容至抖音 H5：h5.share、open.get.ticket、aweme.share | 当前网站版本未提供快手图文通道 |
| 数据同步 | video.data.bind 及经营凭证签发准入；已有旧版 video.data 可单独选 OAuth 合同 | user_video_info |

抖音经营凭证文档标明企业开发者及 ma.business_token，需确认该网站应用确实获准签发，且用户已完成 PC 扫码经营授权。签发密钥与普通 OAuth 密钥分别填写，不能混用。普通 H5 投稿不需要转发到日常的 aweme.forward。直接投稿的 AI 声明路径未确认前，aiDirectPublishApproved 保持 false；不要为了试用绕过系统识别的 AI 来源。

本地需要准备：

1. NODE_ENV=development、NACOS_ENABLE=false，配置位于 config/development.json；当前已有配置应增量合并，不能覆盖 MongoDB、Redis、登录或存储字段。
2. 使用独立本地 MongoDB/Redis（副本集便于完整系统联调）和测试存储；真实消费者与调度使用同一环境。不要将本地 monolith 指向共享生产队列。
3. 门户开发端口默认 7004、API 默认 7000。使用可登记的稳定 HTTPS 域名反向代理或隧道到本地门户；/api/v1/social 经门户代理到 API 的 /v1/social。本项目 Secure Cookie 与同源校验要求全过程从该 HTTPS 门户进入，不能从 localhost 发起再回到另一域名。
4. 若域名为 https://social-test.example.com，则 publicUrl 填该根地址；抖音回调登记 https://social-test.example.com/api/v1/social/oauth/douyin/callback，快手同路径将 douyin 换为 kuaishou。抖音事件接收地址为 https://social-test.example.com/api/v1/social/webhooks/douyin；代理保留原始请求体。
5. 绑定最小配置：social.enabled=true、activeKeyId、encryptionKeys、publicUrl；目标平台 enabled=true、clientId、clientSecret、redirectUri、scopes=[user_info]，directPublish/h5Publish/queryEnabled 保持 false。凭证加密密钥需 32 字节随机值的标准 Base64，重启后保持一致。
6. 真实投稿再准备公网可读取的 HTTPS 素材与发布副本存储域名，列入 mediaHosts；localhost/内网媒体会被拒绝。配置 SOCIAL_FFMPEG_PATH、SOCIAL_FFPROBE_PATH，Windows 字体使用 SOCIAL_FONT_FILE。先用自有非 AI 的短 MP4 和 JPEG 封面验证直接投稿，或在 H5 中按平台要求完成 AI 声明。
7. 首轮建议 rollout.mode=allowlist、ownerIds 仅含本人的门户用户 ID、maxDailyPosts=1；凭证只写本地受保护配置，前端不配置 AppSecret。平台后台获批、账号实际授权和系统能力开关是三道独立条件。

本地仅看未配置页面不需要平台审批；无真实应用时，完整流程只能通过隔离浏览器测试桩体验，不能真实绑定或投稿。真实联调顺序为绑定→重新授权/解绑→单条人工确认发布→数据连接→数据同步，最后验证通知。网站服务无需先部署云端，但平台回调与媒体的公网可达条件仍须满足。

<a id="drama-design-history"></a>

## 短剧设计与验收补充记录

以下内容合并自原专题草稿，以保留各轮设计和验证边界。旧版多集流程及 V9 初期的测试数量、部署状态和能力限制属于当时记录；当前接口、归档与运行条件以本文件“短剧工作室实现”章节及当前源码为准，用户操作以交互文档为准。

### 2026-11-20 旧版多集与共享角色库设计

2026-11-20

#### 制作流程

1. **写本集剧情**：选择全剧画风，输入创意或完整剧本。可选择自动拆解，或先优化剧情和台词。优化提示词要求保留因果、人物动机、关键转折和伏笔，删除无关支线与重复台词。
2. **检查拆解草稿**：一次生成角色、场景、结构化分镜和全剧风格描述。检查后采用本集剧情与拆解，进入角色步骤。同名角色和场景映射到已有 ID，保留外貌、定妆图、多视图和音色；新角色加入全剧库。已有风格描述保留。
3. **确认全剧素材**：生成或上传角色定妆图；需要时从选定的定妆图继续生成多视图。绑定音色模型、音色参数和显示名称。角色、场景、画风在所有集之间共享。
4. **编辑分镜**：分别编辑画面内容、景别、视角、运镜、角色、场景名称、台词和音效，并选择说话角色。每镜头只对应一位说话人，多人对话拆镜。生成画面前会带上已选角色和场景参考图。
5. **制作视频与配音**：视频提示词使用分镜的摄影指令和音效描述。台词配音自动使用说话角色的模型与参数；未绑定时使用制作方案默认音色。不同配音模型分批制作，后台按每镜头实际绑定值提交。视频素材与配音在成片阶段合成。
6. **出本集成片**：检查时长、字幕和素材，输出本集 MP4。切换或新增剧集后复用全剧库，剧情、镜头、选片、配乐和成片版本按集保存。

自动拆解和优化点击后直接提交，在页面显示进度、错误和候选结果；不再额外弹出费用与开始制作确认。后台沿用报价校验和同一请求的幂等提交，异常重试复用原请求。点击下一步时，如尚无角色或分镜，会直接开始自动拆解。模型结果需检查后采用；不会在输入剧情时自动提交任务。优化后的剧情可与原文在草稿和历史中比较，最终连贯性由创作者检查。

#### 提示词约定

角色生图由三部分组成，完整文本可在角色页查看：

```text
统一风格：{选定的风格预设}。全剧美术规范：{可编辑的统一风格描述}
角色限制：{可编辑的角色限制模板}
角色描述：{角色名称}，{从剧情提取并允许手工修改的角色描述}
```

默认角色限制：纯白纯色背景，标准 A-Pose，双臂自然下垂呈 A 字形，正前视，平视中心镜头，完整全身立绘，从头到脚完整呈现，双脚及鞋子完整入镜，画面居中对称构图，无文字无水印。

默认多视图模板采用参考图三中可辨认的规则：以已选角色图为唯一身份参考，同一张横图、无分割线、统一比例和发型服装、统一柔和正面光、白色影棚背景；从左至右为全身正面、四分之三侧面、全身背面、正面胸部以上特写。该模板实际包含三个身体视角及一张胸像，页面称“三视图 / 多视图”。参考图末尾模糊文字未作推断。支持编辑图生图提示词。

场景和镜头也使用相同的全剧美术规范。角色限制只用于定妆生图，不把白底 A-Pose 规则带入剧情镜头。

多视图请求只使用图生图模型，后端从当前作品、对应角色、已成功且已选用的定妆候选中解析参考图，不接受客户端覆盖身份图。默认横幅 16:9，不修改短剧视频画幅。选用多视图单独保存，不覆盖原定妆图。当前镜头生成仍以定妆图作为身份参考，多视图用于检查与复用。

#### 角色库设计建议与竞品依据

- [LTX Elements](https://ltx.io/blog/getting-started-with-elements)：将角色等元素保存后跨镜头关联，角色可分配声音。这里采用全剧唯一角色 ID、共享设定和音色、镜头引用 ID 的结构。
- [LTX character consistency](https://ltx.io/blog/how-to-create-a-consistent-character)：围绕持久角色资产和参考图维持一致性。这里将定妆图与多视图分开，避免重新生成覆盖已经认可的身份图。
- [Filmustage script breakdown](https://help.filmustage.com/en/articles/8076643-create-a-project-breakdown-a-script)：从剧本自动拆出制作元素。这里将拆解和角色、场景、分镜同时产出，再由创作者检查采用。

以上为竞品公开功能；以下是本项目的设计取舍：

当前优先采用**全剧共享库**，确保同一剧集工程中的不同集复用一份角色定义，不按集复制角色。修改共享外貌、参考图或美术规范时撤销各集相关确认，保留已有生成结果并提示复核。角色仅改名不会改变身份引用；音色变化通过配音输入指纹提示旧音频需要检查。

后续适合扩展为“个人素材库 → 导入全剧库 → 镜头引用”。跨剧复用建议保存有版本的快照，主动升级版本并预览受影响剧集；不要让用户在个人库修改一次就静默改变所有历史作品。换装、年龄变化等可建角色造型版本，角色音色保留在身份层。不同名字但实际同一人应提供人工合并与引用迁移入口；目前自动合并仅按相同名称执行，需在草稿中检查。

#### 数据与兼容

- 旧单集计划不需要迁移，默认视作第 1 集。当前活动集仍使用原有 story/shots/settings 字段，其他集仅保存集级数据，角色与场景不复制。
- 保留现有上限：每集 24 镜头、180 秒，全剧角色与场景各最多 8 个；本轮支持同剧最多 20 集。超过角色库上限时会提示合并或精简。
- 全剧草稿最多 2 MB；历史最多保留 20 次，并按总大小约 6 MB 裁去最旧快照，避免多集草稿与历史累计超过 Mongo 单文档限制。
- 对全部剧集校验镜头 ID 唯一性、角色和场景引用、选片归属与状态；按原有项目 revision 防止覆盖其他窗口的修改。
- 候选保留生成用途和所属集，多视图请求携带生成用途；成片清单携带集 ID，历史成片按集展示。
- 音效字段会写入视频生成提示词；当前不单独生成、混合音效音轨，实际音效取决于视频模型。角色音色通过 TTS 生成台词并合成到本集成片，不代表任意视频模型都原生支持声音身份控制。
- 风格提示词、身份参考图及模型能力共同影响一致性，生成后仍需检查；当前变更不会承诺模型输出完全一致。

#### 验证

单元与 Mongo 集成回归覆盖跨集切换、共享角色更新、选片归属、同名角色映射、字段保存、实际图生图参考输入及角色音色的实际任务输入。界面回归使用隔离 API，不消费真实模型积分。线上模型效果和真实多视图图片仍需在启用对应模型后验收。

### V9 初期工作室实现与联调记录

本次实现使用独立工程结构，不迁移旧短剧数据，不兼容旧 plan 和五步状态。平台现有登录、账户钱包、模型配置、参数校验、模型任务队列和存储继续复用。旧短剧相关源文件仍供既有其他模块引用，新工作室页面只访问新接口。

#### 用户流程

- `/create` 保留导入剧本、灵感创作、直接画布三个入口。首页完成首次输入与解析，不再进入一个重复的“故事第一步”。
- 导入剧本可以免费按格式提取，或开启需要报价确认的 AI 精细拆解；两种方式都先展示制作清单，再建立工程。
- 灵感创作调用配置的文本模型，返回可编辑原文，再进入解析。
- 直接画布立即建立空工程，可先制作资产或镜头，剧本可后补。
- `/short-dramas/:id` 采用角色与场景、分镜、试拍与制作、成片四个阶段。剧本位于独立内容页，“继续制作”返回之前的阶段。
- 列表、画布和时间线读取同一工程。拖动及整理画布只修改 layout，不修改镜头 order。
- 画布支持节点创建、移动、选择、隐藏、恢复；属性抽屉编辑参考用途、镜头内容与候选。自由图片或视频可创建镜头或绑定本集未选用素材的镜头。
- 所有模型输出保留为候选，显式选用后才替换当前素材。上游设定或选用改变会提醒下游复核，已有选片保留。
- 剧本编辑保留最近五个原文版本；未保存的文本在当前浏览器会话中保留。保存要求原文版本未变化。

#### 代码边界

| 路径 | 职责 |
| --- | --- |
| `src/drama-studio/studio.types.ts` | 前后端共享线协议 |
| `studio.domain.ts` | 允许的工程操作、引用校验、版本、依赖失效、语义指纹 |
| `studio.parser.ts` | 格式解析、AI 拆解提示及输出校验，始终保留导入原文 |
| `studio.agent.ts` | 精确地址解析、明确指令快捷规划、模型规划协议和计划校验 |
| `studio.gateway.ts` | 平台模型目录、权限、参数、价格、钱包与真实任务适配 |
| `studio.service.ts` | 持久化、CAS 保存、报价确认、候选、Agent 执行 |
| `studio.render.ts` | 冻结导出快照、Bull 合成任务、旁白时长检查、混音和 SRT |
| `portal/src/components/Studio/` | 创作首页、工程、自由画布、属性、Agent、制作及交付页面 |
| `portal/src/hooks/useStudioProject.ts` | 工程单一状态、串行编辑、轮询与版本冲突处理 |

MongoDB 新集合：`drama_studio_projects` 与 `drama_studio_records`。记录分为 draft、quote、candidate、agent、export；billingKey 是服务端私有字段，不通过接口返回。

#### Agent 与生成协议

1. 手动编辑和 Agent 都通过 `StudioCommand` reducer 校验及执行，禁止模型返回任意数据库修改。
2. 输入如“第1集镜头2台词改为：……”会解析为稳定目标 ID；明确指令可直接预览，其余使用实际文本模型规划。
3. 模型规划的项目上下文在定位时冻结；地址、内容变化后必须重新定位。计划提交后不会因用户切换选中对象而改变目标。
4. 修改先预览，再应用；生成另外选择模型、校验参数、确认消耗。Agent 的“重拍”同样生成新候选，不自动选用。
5. 画布几何不进入语义指纹。当前 Agent 采取保守策略：工程任意语义内容变化都会使未执行计划失效。
6. 报价冻结模型配置、输入和递归参考版本；过期、价格变化或输入变化拒绝新提交。没有参考素材或模型无法接收全部参考时明确阻止提交。
7. 任务使用稳定的报价/候选幂等键。未知提交结果保留为可恢复请求，工程页支持继续核实同一请求，不新建任务标识。
8. 候选的状态由平台任务查询同步；临时轮询错误不会被伪装成生成失败。媒体直连失败时可通过有所有权校验的接口重新读取保存结果。

#### API

前缀为 `/api/v1/drama-studio`（控制器前缀 `v1/drama-studio`）。只接受门户 Bearer 凭证，所有工程和记录都按 owner 查询。

- `GET /models`、`GET /capabilities`
- `GET /projects`、`POST /projects`、`GET /projects/:id`
- `POST /drafts`、`POST /drafts/:id/project`
- `POST /text-quotes`（idea / analysis / agent）
- `POST /quotes/:id/confirm`、`GET /quotes/:id`
- `POST /projects/:id/commands`、`POST /projects/:id/quotes`
- `POST /projects/:id/adopt`、`POST /projects/:id/upload`
- `POST /projects/:id/candidates/:candidateId/cancel`、`GET .../media`
- `POST /projects/:id/agent`、`POST /projects/:id/agent/apply`
- `POST /projects/:id/episodes/:episodeId/parse`、`POST .../draft`
- `POST /projects/:id/exports`、`GET /projects/:id/exports`

#### 运行要求与当前范围

- 需要可用的 MongoDB、Redis、平台模型配置、供应商凭证、账户余额及素材存储。
- 模型通过平台 TaskService 提交；未配置模型时支持上传自有素材，不展示虚假生成结果。
- MP4 合成需要 `ffmpeg`、`ffprobe`，可配置 `DRAMA_FFMPEG_PATH` / `DRAMA_FFPROBE_PATH`；使用既有 `DRAMA_GENERATION_ENABLED` / `DRAMA_EXPORT_ENABLED` 开关。
- 合成消费者注册于新工作室模块，当前与 API/单进程部署一起加载；部署时需保证至少一个这样的进程持续运行，并可访问合成程序与存储。
- 合成支持静帧/视频顺序拼接、画幅留边、独立旁白、原声音量、循环背景音乐与独立 SRT。旁白长于镜头会阻止导出，提示延长镜头或重做配音；不提供烧录字幕、复杂转场、多轨精剪或 3D 导演台。
- 声音参考尚无统一模型参数映射，显式提示使用模型音色参数；图片参考支持已经声明的单图及多图参数，未知字段不会静默忽略。
- 当前不是团队协作、版权管理或商业分账系统；这些能力不包含在本次创作工作室实现中。

#### 验证

##### 模型能力与官方角色音色

- MaaS 能力来源：[模型目录](https://maas-fat.akool.io/router/all)。通过页面使用的公开 `/api/v1/models` 和 `/api/v1/models/detail` 接口同步；运行 `npm run sync:maas-capabilities` 更新 `src/common/constants/maas-model-capabilities.ts`，然后重新构建部署。本次快照包含 296 个模型。
- 快照只保存公开的模型说明、任务类型、标签和参数范围，不导入内部备注、价格、凭证和请求示例；目录、分页、详情不完整时终止同步，保留原快照。
- 只为 `akool-maas` 通道匹配文档，优先使用实际请求的 `params.model.default`，其次使用模型 ID，均要求完全一致。未知别名不猜测。文档不会替换本地请求契约、通道权限、价格或可用状态。
- 生成弹窗及角色选声展示当前模型能力和“比较模型能力与文档”，区分实际开放参数与文档范围，并显示来源、同步日期。文档不是质量实测排行榜，暂不宣称自动选择最优模型；仍由用户按任务需求选择，再以实际报价确认。
- 角色音色来源：[VoiceLab Get Voice List](https://docs.akool.com/ai-tools-suite/voiceLab#get-voice-list)。登录用户访问 `GET /v1/drama-studio/models/:configId/voices`，服务端验证配音模型及用户权限后，通过既有账号池读取 `/api/open/v4/voice/list`，固定 `type=2`（官方音色），支持页码、名称、性别、年龄、风格和场景筛选。界面提供名称、性别、年龄筛选、翻页、官方样音播放和标签展示，失败可重试。
- 当前 TTS 适配器支持 `Akool Multilingual 3`，列表仅展示该版本已就绪的官方音色；不把其他版本或其他供应商音色 ID 映射成可用候选。角色选声不再使用写死的 MiniMax 推荐列表，其他通道继续使用自身参数。
- 选定音色后保存角色的模型和音色参数，先生成本剧台词试音，经试听确认后供后续对白继承。播放官方样音、筛选和保存不会提交付费 TTS；配音仍走预估和确认流程。服务端保留音色所属账号，生成前重新核验状态和模型，凭证不返回浏览器。
- 2026-11-27 使用当前环境的真实 OpenAPI 账号完成供应商适配器联调：列表第一页 19 个兼容音色、第二页 20 个；名称、性别及年龄筛选、音色详情和官方样音可访问。实际中年标签是 `Middle aged`，直接传文档值 `Middle` 会返回空列表，适配器已补充映射；青年与长者保持 `Young` / `Elderly`。
- 本次只提交一次 12 字试音，按平台配置参考预估 0.12 积分；生成的 MP3 为 2.844 秒、18,384 字节、32 kHz 单声道。已验证任务轮询、下载及工作台现有下载器/媒体识别函数；供应商 CDN 返回 `binary/octet-stream`，工作台根据文件签名正确识别为 `audio/mpeg`。供应商实际扣费以账单为准。
- 真实联调报告为 `output/openapi-live-probe.json`、`output/openapi-live-tts.json`，试音为 `output/openapi-live-voice.mp3`。角色绑定在内存工程中验证，不写入用户项目；本次未覆盖真实页面登录、平台钱包扣费、账单对账及最终合成。任务提交标识单独保存以便恢复查询，后续查询不重复生成。

```powershell
npx jest src/drama-studio --runInBand
npx tsc --noEmit --declaration false --pretty false
npm --prefix portal run build -- --outDir ../output/creation-portal-dist
npx playwright test --config playwright.studio.config.cjs
```

- 20 项域逻辑及隔离 MongoDB/HTTP 测试：权限、并发保存、解析、AI 文本任务、报价、幂等恢复、候选选用、Agent 计划、混音设置等。
- 9 项真实浏览器测试：导入交接、空白画布、精确改台词、原文版本、付费确认、1440/1024/768/390 四个宽度。浏览器使用隔离 REST fixture，服务集成使用模拟供应商任务，不调用付费模型。
- 前端构建与无声明输出的后端类型检查通过。常规后端声明检查仍被已有 `src/admin/admin-social.controller.ts:19` 的 TS4053 阻挡：`social-operations.service` 的 `ReadinessCheck` / `Snapshot` 类型无法命名；本次没有改动这两个文件。
- 当前机器未发现 FFmpeg，因此未实际合成 MP4；真实供应商调用、余额结算与外部存储仍需部署环境联调。
- 可视截图输出到 `output/studio-1440.png` 等；重写前的相关页面备份保存在 `output/research/studio-rewrite-baseline/`，未覆盖已有暂存区。

### 角色选声、画面与对白验收约束

平台以角色、镜头、素材版本为边界管理制作，不对某一剧本或角色名称写特例。

#### 声音选角

AI 拆解输出 `voiceDescription`，描述原文已知的年龄感、性别、语言口音及气质。不确定项应注明待确认，不臆造供应商音色 ID。格式解析仅从明确描述生成保守提示。

角色的“声音选角”面板提供可用 TTS 模型、角色声线分析及模型参数。MiniMax 系统音色候选依据官方音色列表提供，按明确声线关键词排序，只是试音候选，不能视作声学匹配结论。候选受模型音色枚举限制；英语等明确非普通话角色不推荐普通话候选。自定义及其他供应商音色必须在所选供应商账号有效。

用户显式选择声音，保存后生成独立试音节点；生成候选、选用、试听确认后，镜头配音继承该角色模型及参数。服务端禁止跨角色混合生成和镜头覆盖角色参数。试音确认核对所有权、素材类型及生成输入指纹，不能用旧参数试音冒充新选角。角色设置改变使相关配音、视频进入待复核，正式导出校验配音的 `voiceBinding` 与当前试音版本。

把播音音色降低 pitch 不能当作老年角色选角策略。没有合适的系统音色时，应继续试音、使用有效自定义音色或接入声音设计能力；本次没有新增声音克隆服务。

声线分析本身不是 TTS 音频控制参数，不能把填写“沙哑”等同于已实现沙哑音质。界面明确此区别。模型目录加载失败时可以重试，并禁止在参数定义未加载时保存，避免清空已有选角参数。仅修改声线不会改变视觉身份版本或使分镜图失效。

#### 角色与镜头

“建立正侧背与面部参考”建立四个独立的可生成节点。保留身份主图，多视角素材只补充身份信息；透明图是可选编辑素材，最终视频首帧是已融合好的完整画面。角色视角节点可作为身份参考。

提示词编译区分身份、空间、构图、首帧、道具和声音。旧资产描述中灰背景、半身正面、站姿、棚光等展示要求不再直接传入镜头；空场景参考不再要求最终画面无人。角色身份图只控制五官、发型、服装，空间图控制环境光照和透视，道具保持实际尺度。

`direction` 明确景别、光线、站位动作及对白时嘴部可见性。出镜对白在当前制作能力下采用近景或中近景。需要远景边走边说时，应拆分镜头或改旁白；未来可由经过验证的远景能力放宽此限制。

结构化景别覆盖旧文字和参考图构图。中近景明确胸部裁切，近景明确肩部裁切，不再同时要求展示脚部接地或地面道具；接地约束只用于全景。生成结果仍须检查是否实际遵守景别，不能只凭输入字段通过验收。

视频报价前必须选用并确认首帧的身份、光影、透视、比例及接地。参考版本、首帧选用、镜头设计发生变化使确认失效。出镜对白必须绑定本镜最终配音。实际生成时长与剪辑时长分别说明，不通过拉伸音频填满模型时长。

#### 能力与验收

视频配置拥有音频字段不足以证明能对口型。已验证的 Wan 2.5/2.6 MaaS 图生视频协议可用于语音驱动；其他通道由管理员核实后增加 `studio:speech-drive` 配置标签。此标签只是能力声明，不代表每次结果质量通过，仍需音频字段和媒体契约校验。

正式导出要求当前视频的身份、融合、动作、声音、口型逐项复核；UI 要求先完整播放当前视频再填写。复核记录绑定当前镜头与素材版本。旧的单一 `performanceReview` 不再代表质量通过。未通过的项目保留为问题，不应通过修改标记伪造合格。

这些检查以输入约束和人工复核为主，没有自动实现人脸重光照、接触阴影重建或唇部音素检测。视频仍可能生成失败，UI 与服务端应阻止未经复核的素材成为正式成片。必要时可在动作视频后接入专用视频口型修复；目前没有把任意音频输入包装成此能力。

分镜预览允许保留未完成的质量项，必须明确标为预览。全画面不冻结、音轨一致、任务成功不等于自然表演、场景融合或口型同步。

#### 受控对白试拍

“试拍与制作”可从任一对白镜头建立独立3–5秒试拍，填写含停顿的短句。只继承指定说话人的身份和场景参考，固定机位、胸部以上、头部稳定，不复制全景动作及地面道具。试拍作为独立镜头保留，不进入正片导出、字幕或正片总时长。

先生成和选用试拍配音及融合首帧，人工确认后才允许视频报价。试拍视频需完整播放，分别填写起音、停顿、闭口以及身份、融合、动作、声音、嘴型验收。通过后才能报价本集其他对白视频；报价确认时再次检查前置条件。未通过者保留问题项，不默认勾选。换配音、首帧、视频或声线配置后，试拍通过记录失效，已打开的播放确认也会重置。

正式口型通过只接受绑定当前最终配音的候选。没有音频来源绑定的旧视频，不能仅靠人工勾选绕过；正式导出也执行同一绑定检查。

专用口型修复状态按当前账号模型权限、`studio:lip-sync`能力声明、`video_url`和`audio_url`媒体契约、供应商可用性及认证检查。接口`GET /v1/drama-studio/lip-sync-status`区分未配置和查询失败。此轮未查到启用的专用修复配置，未新增供应商或绕过计费直接调用；有配置时仍需先核验协议并通过既有工作流执行，返回候选后重新验收。

2026-11-27 修正：上一版音轨偏移0及画面有变化仅证明部分技术检查，不能证明逐句嘴型同步。旧版仍是动态流程样片。本轮不报告未经唇部与音素测量的毫秒延迟，也不将提示词或人工裁切效果等同于模型自动构图能力。
