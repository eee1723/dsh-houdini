# 系统架构与代码地图

## 运行边界

dsh-houdini是Cordis形状的DeepSeek Harness插件，不是独立MCP服务器。TypeScript Host注册
职责明确的工具；现场操作通过HTTP驱动已运行的Houdini，独立计算通过一次性hython执行明确文件，只有Houdini侧Python使用HOM。
用户内容输出锚定$HIP，插件源码不是任务工作区。后台job是异步排队，不是同一HOM会话并行。

```text
浏览器 → bare dsh-houdini frontend-host → DSH根client graph、原生轨迹与节点交付
用户消息 → Houdini preset内dsh-houdini/agent + persona + 按需skill
         → src/context.ts + scene-context.ts：事实上下文与一次现场指代观察
         → src/tools.ts → tool-runtime.ts / tool-query.ts → src/bridge.ts
         → dsh_bridge.py：HTTP → 主线程队列 → dsh_execution.py
         → dsh_hou_helpers.py → SOP/几何/相机模块
         → dsh_execution_results.py：结构化结果与证据
         → tool-output.ts / execution-history.ts → 模型上下文、原生轨迹与节点交付
```

静态文档和构建通过不证明live已加载。查看当前/预期版本与重载要求使用[兼容设计](dsh-update-compatibility.md)
和[安装更新](setup.md)，不要从历史日志推断部署状态。
DSH公开接口、插件安装与Bridge的耦合分类、维护源及升级检查入口统一见
[DSH耦合点与升级维护](dsh-update-compatibility.md#dsh耦合点与升级维护)；本页维护目标产品边界与当前生产模块职责，不把现有模块清单当作保留要求。

## 目标产品形态

标准交付官方DSH Desktop中的标准插件，使用宿主原生会话、模型、任务与工作区，不再另维护Qt聊天窗口、独立Host或应用壳。插件贡献一个Houdini preset及对应界面；当前选中Houdini会话时显示现场选择、打开/新建及领域状态，其他模式保持原样。交互UI的显示与根客户端注册分开，后台接入和历史回执不因切换界面而丢失。

| 用户入口 | 目标行为 |
|---|---|
| 从Desktop进入 | 通过原生插件管理安装；选择Houdini模式后，明确绑定已登记现场，或选择Houdini版本和HIP/新工程，由插件启动并关联 |
| 从Houdini菜单进入 | 主线程取得当前实例/场景事实；向同一Desktop插件提交打开意图，定位或创建Houdini对话、选择合适工作区并绑定发起现场，再唤起页面。已有明确选择优先；歧义才让用户选择 |

两条入口走同一套会话、绑定与执行合同。菜单减少可由当前现场确定的步骤，不改变DSH存储含义或文件授权，也不从目录内全部历史猜测关联；未保存HIP不自动保存。绑定已有现场要求该Houdini已加载兼容Bridge，发现进程或HIP路径不等于取得控制连接。打开其他HIP默认新进程，不隐式替换已有未保存场景。

Houdini侧Package/helper在插件启用或更新加载后由同一安装路径自动部署，新建工程复用在途准备；运行中状态观察只读，缺失或失败通过现有修复入口明确触发，不由轮询重新安装用户移除的组件。Host消费安装器结构回执，启动路径使用回执中的固定版本helper，不再把可更新的Node插件目录加入Python搜索路径。环境清理复用DSH的scrubbedParentEnv，仅显式传入本次接入事实；Houdini作为独立应用可在Desktop退出后继续运行。准备失败或调用中止时不继续启动进程。标准用户在官方插件UI安装并启用tgz后即可从Houdini模式使用，无须另找Install.cmd。Desktop插件版本、helper版本、Houdini安装及Bridge执行合同分别识别。Host插件目录与Bridge安装目录可以不同，不以相同物理路径证明兼容。宿主插件管理拥有Node侧安装，插件只管理自己的Houdini侧组件与兼容信息，不替换Desktop运行时。

菜单通过插件认证窄通道提交明确意图，由原生工作区/会话接口准备并在前端核对所选任务、preset和现场后确认。`dsh://open`只负责唤起窗口，不携带宿主owner权限；其余接线在插件内完成，没有修改Desktop主程序。标准路径已移除独立Qt工作台与私有运行包，尚欠验收只维护于[H-06](handoff.md#h-06-官方dsh共存与插件边界)。

Houdini模式的「置顶」只控制当前官方Desktop所属窗口，离开该模式恢复进入前的窗口层级。当前公开客户端没有窗口置顶合同，因此使用Windows窄适配：Host只能定位自己的Desktop父进程及窗口，不接受浏览器提供PID或窗口句柄；复用官方安装已有的Koffi，不带另一份Electron。窗口身份不明确时不操作，插件重载/卸载恢复自己的变更。退出条件是官方提供等价窗口接口，届时替换该适配。

模型与账户由 DSH 原生接口及用户选择的提供方管理。Houdini 侧提供接入、组件维护和离线诊断窗口。完整会话诊断由 Desktop 提供，本端离线报告只包含组件与连接事实。

## 职责分层

部件库驱动的程序化构件由[kit工作流](../skills/houdini-kit-workflow/SKILL.md)维护风格、来源拆分与装配方法：生成或现成资产提供共享部件，Houdini维护尺寸与连接，WFC／曲线／规则按需消费完整构件。它通过已有DSH技能注册与Houdini动词工作，不新增Host编排、供应商客户端或执行准入。产品目标见[开发方向](development-directions.md#部件库驱动的程序化构件)，真实首样与运行入口的缺口见handoff。

外部生成服务使用其公开CLI/API和提供方skill。[资产接入skill](../skills/houdini-asset-integration/SKILL.md)维护Houdini消费者与工程修改方法。[prepare-glb.mjs](../skills/houdini-asset-integration/scripts/prepare-glb.mjs)可只读列出自包含GLB的网格分段、声明的局部范围、UV与材质，也可外置图像和原始BIN。节点变换、实际几何和安装关系由Houdini导入后求值。此CLI沿已有终端与文件政策。验证见[资产准备回归](../tools/tests/asset-preparation.test.mjs)及节点知识的实际GLB消费检查。

### 多Houdini执行端与任务恢复

默认入口使用官方DSH Desktop：一个原生Host、多个自行登记的Houdini Bridge。对话通过DSH原生选择事件保存当前目标；用户可以更换已执行对话的现场，旧请求与历史回执保留自己的运行身份。
工作区目录只组织文件和对话，不用于猜测工程归属；Open Workspace按明确来源创建/定位指定对话，不读取目录内全部历史。只读不领取作者预留，修改才核对单作者和节点范围；保存点恢复仅处理原节点权限，不作为连接或聊天的前提。
插件描述符只标识当前宿主的窄接入服务；场景登记与Bridge身份独立，不复用其他进程的端口或运行代际。设计与运维说明见[现场选择与工程恢复](multi-instance.md)，用户live实际加载须单独核对。

### 节点片段交换

[节点片段交换](component-collaboration.md)维护component_export/import/replace的文件与显式替换能力。它不注册子Agent或提供另一种模式。

### 现场长任务与在线状态

现场长任务只通过`houdini_job_submit`启动，先取得DSH原生jobs准入，再向Bridge提交。DSH负责job_id、归属、界面、通知与job_output/job_kill；Bridge的jobId、request_ref和runtime保留真实执行身份。Host只观察原任务，不另建调度器。运行中的HOM不能强停。排队任务取消后立即返回取消状态；已占用的后台执行名额等该工作项离开队列再释放。Host/作者卸载只释放本机观察，不等待或终止用户Houdini。重开后houdini_request按原回执重新观察，不重发代码。队列异步不保证原生长计算期间Houdini界面可交互；适合独立副本的计算可用houdini_isolated。

当前目标、待处理执行及恢复摘要由同一个DSH session projection增量维护。根Host在启动时await注册并私有持有handle，再提供`houdiniExecutorState`域服务；在线路由、上下文和恢复经该服务读取，不按key直接访问注册表，也不在工具入口重扫日志。提交／恢复结果提供可直接调用的DSH job_id，界面沿用同一标识；模型上下文把内部任务显式标为bridge_job_id，不能传给原生作业工具。

Bridge终态由生产者经DSH的`appendPluginRecord`写入同一Session中的`plugin:dsh-houdini/execution`可忽略事实，关联原sourceCallId/rootCallId和轻量canonical；它不是新的模型调用或伪造工具结果。投影、节点交付和Trace复用同一解码，事实记录不依赖用户或模型先读取job_output。generic jobs继续拥有原生工具定义、通知、取消和观察生命周期，插件不为每个Agent复制job_output定义；历史原生/嵌套job_output回执仍由同一adapter读取。job/settled本身不能替代HOM终态，普通DSH作业不会改变Houdini身份。

### 结果留存与展示

工作区可写且预算内时，完整原始JSON保存在`dsh-artifacts/results/`的hash归档，作为长期维护源。只读、工作区归档失败或超过其32MiB预算时，原文交DSH原生spill存储，保留opaque locator和后端读取指导；不解析locator、不把宿主临时后端称为长期归档。两种存储均不可用时明确标记durable unavailable，完整即时结构返回仍可供PTC程序消费，原操作的成功/失败不因留存失败改变；原Bridge请求可能仍可查回，但不保证无限期保留，不重放代码。

执行回执的持久canonical受64KiB预算约束，归档失败也不回填整份结果。exec/inspect默认保留完整模型正文；常规已归档结果可显式选择compact，把模型正文压到16KiB并沿detail pointer续读，未归档和未知结构保持完整兜底。独立run/read的模型正文默认是紧凑摘要（builder `__result__`键级事实、check事实、输入版本、失败文本与`detail_pointer`），execution块留在report与归档中按需读取；摘要与分页结果同受16KiB上限。operation=read支持select多字段与JSON Pointer分页，不把整份报告重复送入上下文。省略范围与原值/恢复入口明确表达，原生图片独立服从附件限额。预算由[结果政策](../houdini/result-detail-policy.json)同源维护，UTF-8文字保留复用DSH的TextRetainer。工作区hash归档可按字段验证和分页；原生opaque结果沿其读取指导取得，不能假装已应用JSON Pointer。完整run报告与各执行原值按自身地址读取。实际机制验证见[结果留存](../tools/tests/result-details.test.mjs)和[独立执行](../tools/tests/isolated-execution.test.mjs)，长期自然任务内存与用户加载缺口仍见[交接](handoff.md)。

### 一次性独立执行

`houdini_isolated`为本次调用在新hython中执行明确builder或已保存HIP的副本，复用[隔离检查器](../tools/isolated-houdini-check.py)、输入依赖复制与自有进程回收。结果保留本次输入版本、实际执行、进程退出、检查和产物；原生图像沿DSH附件返回，长任务沿DSH既有作业机制承载。

可选 `hda_libraries` 复用同一输入规划、读取政策和暂存流程，在 worker 加载 HIP 或 builder 前按序加载选定定义。[SOP 改参测量](../houdini/python3.11libs/dsh_cook_profile.py)供隔离 builder 按需调用，使用原生 Performance Monitor 观察一次自然求值，并按共享原型统计输出。[隔离 HDA 回归](../tools/tests/dsh-isolated-hda-profile.test.py)覆盖新实例、缓存命中、参数修改及多输出。

输入文件与有界帧序列使用同一清单，限制由[输入政策](../houdini/isolated-execution-policy.json)维护；Python检查器的纯规划入口是清单语法、序列展开和检查定义的唯一实现。清单可直接来自绝对文件，也可作为调用内联对象提交：内联`code`由Host一次性序列化、经同一规划入口校验，并由检查器写成run内的生成脚本；内联清单的相对路径锚当前DSH工作区，文件清单仍锚清单目录。Host将经DSH读取的原字节交给该入口；规划不读取依赖或调用HOM，Host再逐文件消费DSH读取政策。校验失败在作业准入前返回；worker用同一解析器并核对授权字节摘要后复制输入。run目录由Host在启动前原子预留，已存在或并发占用时直接拒绝，不覆盖也不复用旧证据；内联源码、授权清单原字节和输入版本留在同一run的`request.json`与`inputs/`。run报告与hash归档保存完整执行事实，原生canonical只保留轻量投影；工具展示与后台通知分别按交互用途投影，通知只携带定位信息和数量，不再复制全部输入异常。大型run报告通过operation=read的默认摘要、select多字段与JSON Pointer分页按需消费，聚合正文超限时不反复返回整份报告。完整执行的地址由DSH适配器returnedExecutions统一识别，只走生产者声明的live或isolated槽位；详情读取和离线审计复用它，不递归猜测用户返回值。

DSH团队负责创建子任务、上下文和消息；每个作者可以调用同一工具完成独立构建与自验证，不需要常驻子作者执行端或新的会话状态机。同一live现场仍只有一个修改作者。团队默认交付builder及输入/入口和实际检查；现场作者通过现有exec/job的script入口执行并观察实际消费者，不自动合并或重放。需保留已有节点真实状态时按需使用原生片段；未保存现场与未声明依赖不属于独立检查的证据范围。按需方法见[独立执行skill](../skills/houdini-isolated-execution/SKILL.md)。

### 现役分层

程序化建模、HDA/工具和视频教学工程共用执行内核，不各建一套状态机、权限层或完成证书。
各方向与保留的Copernicus按需能力由workflow和领域模块承载，产品范围见[主要开发方向](development-directions.md)。
DSH负责会话、模型、通用Agent循环与通用交互；插件只增加Houdini能力与观察。
执行内核校验真实调用条件，任务计划和建模方法由作者选择。任务记录使用DSH已有能力，不形成执行准入。

| 层 | 唯一职责 | 不承担 |
|---|---|---|
| preset | 目标、问询、推进和交付表达 | 复述每个领域的recipe、强制所有问题变选择题 |
| guidance / tool schema | 跨域执行边界、发现入口、参数与返回合同 | 资产特例、动画测试帧清单、第二份需求账本 |
| workflow / domain helpers | 按任务装载方法，构建并测量声明范围 | 用文档或数值启发式认证未测语义 |
| Bridge | 主线程串行、身份、事务、回执和同次执行观察 | 为展示提醒重新执行Python、抢占正在运行的原生HOM |
| Host / client | 适配DSH公共接口、原生附件、结果与历史投影 | 猜用户意图并拒绝合法问答、按端口认领或终止进程 |

性能优化优先消除重复工作：工作区提示读取同次`execution.hip_dir`；浏览器按执行回执内观察时间/序列展示Session workspace与最近观察到的$HIP目录，查回旧回执不更新现场时间，不追加health/exec或维护HIP缓存；
视频读取的完整性校验只在单次命令内复用，下一次重新校验；主线程队列在任务间按时间片让出GUI。
权限与历史结果校验继续保留，不以缓存的观察代替现场事实。

## Host与浏览器

| 源码 | 维护职责 |
|---|---|
| [desktop-paths.ts](../src/desktop-paths.ts) | 唯一插件运行命名空间、描述符、启动票据与登记路径，不另建DSH home |
| [desktop-integration.ts](../src/desktop-integration.ts) | 固定认证菜单通道、单次启动票据与原进程回执、显式继续观察和待消费导航；当前连接批次不替代原操作身份，不持有第二份会话历史 |
| [desktop-process.ts](../src/desktop-process.ts) | 复用DSH公开Win32绑定读取OS进程出生事实；按规范数据根的IPC生命周期互斥，不启动Houdini、不维护可抢删的PID锁 |
| [desktop-window.ts](../src/desktop-window.ts) | Windows Desktop父窗口的置顶读取、模式租用与原值恢复；仅操作经进程出生事实核对的自身父窗口，不提供通用窗口控制 |

HDA交付开发检查由[tools/hda-delivery-check.py](../tools/hda-delivery-check.py)启动独立hython，
复制声明库/模块后验证真实回调、菜单、输出与实际依赖路径；不向live运行态开放任意按钮执行。

| 源码 | 维护职责 |
|---|---|
| [src/tool-catalog.ts](../src/tool-catalog.ts) | 工具职责与调用种类的唯一源，注册、适配、离线分类及[工具说明](tools.md)共用；历史工具名只参与解码，不重新注册 |
| [src/dsh-adapter.ts](../src/dsh-adapter.ts) | DSH消息、原生/嵌套工具结果及Bridge终态plugin事实的同源编解码；appendPluginRecord写同一Session，节点交付生成器与Trace复用；不复制generic job_output定义，不从普通作业文本猜Houdini事实 |
| [src/live-jobs.ts](../src/live-jobs.ts) | 先原生jobs准入再提交现场任务，按原runtime观察/请求队列取消，生产者取得终态后记录同源事实，卸载释放本机观察；不重放代码、不把断线或取消意图冒充HOM终态 |
| [src/execution-facts.ts](../src/execution-facts.ts) | 同源增量执行事实转换；在线只维护待处理事实和必要锚点，冷历史读取可捕获原始记录；不建立任务完成账本 |
| [dsh_isolated_worker.py](../houdini/python3.11libs/dsh_isolated_worker.py) | 自有隔离进程初始化与退出，经[isolated-worker.py](../tools/isolated-worker.py)监管；一次性执行和开发评测复用 |
| [src/index.ts](../src/index.ts) | Cordis注册、稳定且persona中性的guidance、配置入口 |
| [src/frontend-host.ts](../src/frontend-host.ts) | bare包入口，在Host根Loader登记前端模块、前端能力与教程视频用途配置；DSH volatile字段和共享设置表单持久化provider/model/Python，设置页直接保存同源配置并诊断本机依赖；模型工具通过preset内dsh-houdini/agent加载 |
| [src/node-delivery.ts](../src/node-delivery.ts) | 从原DSH执行回执坐标取回节点交付，复用当前Agent执行端绑定与Bridge队列；浏览器不自报节点目标 |
| [src/node-delivery-record.ts](../src/node-delivery-record.ts) | Host与生成客户端共享成功present_nodes动词回执的提取，不依赖业务返回值包装 |
| [src/image-output.ts](../src/image-output.ts) | 按需读取 DSH 图片输入声明，Bridge 图像→DSH 原生附件；字节限额、原生与 Code Mode 图像返回，无工作区副本；模型设置由 DSH 维护，实际路由接受与语义识图分别验证 |
| [src/image-generation.ts](../src/image-generation.ts) | Host图片生成/编辑：复用DSH配置/凭据、上传参考图原字节；managed经Bridge只读观察所选HIP，原图与预览分别保存，不修改场景、不自动重试或替换模型 |
| [src/api-route.ts](../src/api-route.ts) | 图片与转录共用的DSH显式API路由、endpoint和凭据解析；不猜测模型协议、不维护第二份账号注册表 |
| [src/video-transcription.ts](../src/video-transcription.ts) | 教程ASR发现与执行，复用DSH的环境清理后仅显式传入本次凭据；传递明确并发/速率与模型选项，原生/PTC消费同一转录结果，attempt/outcome仍由视频脚本维护，无HOM和自动重试 |
| [src/video-runtime.ts](../src/video-runtime.ts) | 普通Python与插件私有FFmpeg/ffprobe路径及真实命令诊断；明确设置优先，已选安装使用静态登记，无现场时使用已发现Houdini，不为分析教程先唤起HOM，不依赖全局PATH或安装推理包 |
| [src/video-configuration.ts](../src/video-configuration.ts) | 教程专用非秘密设置、显式文件协议与安全状态；复用DSH凭据引用、按origin隔离自定义服务key，不造聊天模型或第二套密钥存储 |
| [src/video-process.ts](../src/video-process.ts) | 随包离线媒体/证据CLI入口及与ASR共用的DSH subprocess消费者；官方服务负责进程树、取消和Host退出，插件负责JSON输出限额及本次调用锁，确认整树退出后才清锁。离线入口沿DSH文件策略且不带凭据/云/HOM；ASR仅显式传入所选凭据，不另建证据记录 |
| [src/project-paths.ts](../src/project-paths.ts)、[dsh_project_paths.py](../houdini/python3.11libs/dsh_project_paths.py)、[project-layout.json](../houdini/project-layout.json) | 工程目录角色同源合同、只读HIP锚点投影和Host受管目的地；不维护资产账本、迁移或自动清理，合同与验证见[工程文件](project-files.md) |
| [src/tools.ts](../src/tools.ts) | 公开执行/查询工具注册、参数分支互斥与派发；按职责注册工具 |
| [src/tool-runtime.ts](../src/tool-runtime.ts) | 调用级Host身份、只读/修改准入、按原回执定位历史runtime、原生图像附件与结果留存 |
| [src/isolated-execution.ts](../src/isolated-execution.ts) | 一次性builder/HIP副本；安装来自登记或显式HFS，不要求live健康。manifest可来自文件或调用内联对象（内联code与script互斥），Host序列化授权字节、经检查器纯规划入口校验，执行源留在`request.json`与`inputs/`；run目录启动前原子预留，已存在或并发占用直接拒绝。报告元数据与执行正文分开，正文复用通用结果呈现；完整报告与执行原值留run及hash归档，canonical保留轻量事实，成功报告不再作为stdout重复展示。消费DSH输入政策、作业和附件，不建立常驻子执行端 |
| [src/execution-source.ts](../src/execution-source.ts) | exec/job共用的内联或文件源码读取；经DSH文件服务固定UTF-8字节和摘要、核对可选版本后提交，不选择现场、不执行HOM、不自动重放 |
| [src/tool-query.ts](../src/tool-query.ts) | Host来源/历史结果/能力/回执读取；工作区hash结果支持select批读与JSON Pointer分页，原生opaque结果返回真实读取指导，durable unavailable返回明确缺口及原请求恢复入口，不重复执行HOM |
| [src/houdini-help.ts](../src/houdini-help.ts)、[houdini-help.py](../tools/houdini-help.py) | 按已选或明确指定的实际安装读取 SideFX 随附帮助，沿 DSH 进程服务运行该安装的普通 Python；精确 ZIP 条目、来源和有界分页，无 HOM、网络查询或跨版本回退 |
| [src/tool-output.ts](../src/tool-output.ts) | 通用结果schema、模型正文与轻量执行事实；canonical和文字各有64KiB预算，复用DSH TextRetainer，完整即时结构返回不变；重复内容与审计清单引用原详情，不再次解释领域结论 |
| [src/bridge.ts](../src/bridge.ts) | HTTP、取消/超时、每次场景执行前比对词表及语义版本；透传非自动交付的`artifactCandidates` |
| [src/component-compatibility.ts](../src/component-compatibility.ts)、[src/component-installation.ts](../src/component-installation.ts) | 执行/界面共用兼容判断；异步消费安装器预览与实际加载身份，区分待安装和待重开，不以组件构建差异阻断兼容执行 |
| [src/executor-routing.ts](../src/executor-routing.ts) | 按对话明确选择路由、同工作区首次候选、写时作者预留和原运行实例历史查询；固定请求的runtime/scene epoch，不寻找历史替代目标；独立worker只读所选登记的静态安装事实，不领取现场权限 |
| [src/executor-controller.ts](../src/executor-controller.ts) | DSH认证Remote：按明确启动来源创建或定位指定会话，列出/选择/取消目标和退出活动查询；不扫描会话历史、不恢复节点或迁移目录 |
| [src/executor-host.ts](../src/executor-host.ts) | 官方根插件拥有的现场目录与选择服务；await私有投影handle就绪后再公开域服务，原生不唤醒上下文记录初始选择，preset不拥有Host，卸载撤销旧Bridge请求 |
| [src/executor-identity-projection.ts](../src/executor-identity-projection.ts) | 同源Session投影：目标选择/取消、Bridge终态与旧格式读取，晚到回执不能覆盖新选择；私有handle经域服务委托同步读取，不跨域按注册key访问；历史不证明在线或节点归属 |
| [src/context.ts](../src/context.ts) | 上下文装配与请求准入；原生/PTC共用本步toolSet判断可用Houdini工具；异步准备的现场观察和待决执行由原生context provider同步读取 |
| [src/scene-context.ts](../src/scene-context.ts) | 用户消息进入原生Inbox时请求一次轻量现场观察，`capture_requested_at`记录请求时间，`observed_at`记录Houdini主线程实际采样时间。热状态只保留待领取消息和当前观察，原生discard释放取消项；冷领取复用同消息的持久观察或报告缺失。完整观察持久化后，后续组装使用有界且稳定的历史摘要 |
| [src/scene-recovery.ts](../src/scene-recovery.ts) | 原节点权限的独立保存点评估与激活重试；写入时仅对匹配保存点尝试恢复，不自动找窗/加载/丢内容；本对话成功Save As可在原授权项目内跟随原生工作目录，不改会话创建目录或历史位置 |
| [src/prompt-data.ts](../src/prompt-data.ts) | 结构化补充段读取、事件定位及JSON字符串的模板转义 |
| [src/execution-history.ts](../src/execution-history.ts) | 单次快照的调用/结果索引、终态回执与job关联、未决执行和当前runtime锚；派生视图共同消费 |
| [src/executor-binding.ts](../src/executor-binding.ts) | 原生目标选择/取消的记录和固定开发连接来源；DSH负责持久化，不将历史操作作为明确换目标的门槛 |
| [src/support-report.ts](../src/support-report.ts) | 精确会话的原生持久读取与诊断投影，沿root Host认证RPC收集，不启动Agent或访问HOM |
| [dsh_support_report.py](../houdini/python3.11libs/dsh_support_report.py) | 唯一本地脱敏/ZIP收集器及不可信包检查、转义HTML；会话与离线接入报告分别声明范围，预览和保存消费同一份bytes，合同见[故障报告](support-reports.md) |
| [dsh_connection_diagnostics.py](../houdini/python3.11libs/dsh_connection_diagnostics.py) | 本端Qt接入诊断与用户明确选择的报告查看/保存；主线程只采集内存白名单，worker生成/检查报告，不探测宿主私有日志或场景 |
| [inspect-support-report.py](../tools/inspect-support-report.py) | 命令行薄入口，复用同一不可信ZIP检查和离线HTML实现，不解压或执行日志 |
| [src/execution-state.ts](../src/execution-state.ts) | 从公开工具事件重建运行状态、真实失败与未决请求；不按时间戳/计数触发注入，不维护另一事实库 |
| [src/task-sources.ts](../src/task-sources.ts) | 公开session中的原始用户消息/澄清问答来源锚、去重、有限摘录及同session分页回读；目标仅为计划记录，不推导需求替代/授权/验收 |
| [src/result-policy.ts](../src/result-policy.ts) | 结果归档阈值与64KiB展示/事实预算的唯一Host读取源；不把省略解释为执行缺失或语义结论 |
| [src/result-details.ts](../src/result-details.ts) | 完整JSON的工作区hash长期归档、DSH原生opaque spill与明确durable unavailable；原生日志同源定位，文件hash校验和JSON Pointer分页仅用于可读归档，原生后端消费其真实读取指导；不执行HOM |
| [src/skill.ts](../src/skill.ts) | 随包skill/resource注册；[任务拆分skill](../skills/houdini-task-decomposition/SKILL.md)维护跨领域模块与反馈方法，[模拟skill](../skills/houdini-simulation-workflow/SKILL.md)维护反馈状态、时序与缓存消费，[工具开发skill](../skills/houdini-tool-development/SKILL.md)维护HDA UI、脚本、Shelf与快捷键开发方法 |
| [Unreal 交接](../skills/houdini-unreal-handoff/SKILL.md) | [独立实例提取与迁移复算](../skills/houdini-unreal-handoff/scripts/package-instance.py)、[文件校验](../skills/houdini-unreal-handoff/scripts/check-package.mjs)、[UE 只读依赖导出](../skills/houdini-unreal-handoff/scripts/ue-content-files.py)；[文件回归](../tools/tests/unreal-package.test.mjs)、[真实编辑器改参／烘焙／重开验收](../tools/tests/ue-handoff-editor.py)，不注册 UE 服务 |
| [houdini-kit-workflow](../skills/houdini-kit-workflow/SKILL.md) | [风格、部件参考与成组来源](../skills/houdini-kit-workflow/references/style-and-sources.md)、[尺寸、共享实例与换源](../skills/houdini-kit-workflow/references/dimensions-and-assembly.md)；不依赖WFC。注册／资源验证见[bundled-skills](../tools/tests/bundled-skills.test.mjs)，真实构件质量按[首样验收](development-directions.md#屋顶首样与验收)，不由结构检查代替 |
| [houdini-wfc-workflow](../skills/houdini-wfc-workflow/SKILL.md) | [方法选择](../skills/houdini-wfc-workflow/references/method-selection.md)、[完整构件的实测目录与实例接入](../skills/houdini-wfc-workflow/references/asset-and-houdini.md)、安装主体与外观包络、独立catalog和风格替换；[纯Python求解器](../skills/houdini-wfc-workflow/scripts/wfc.py)处理simple-tiled约束与预算，不调用HOM；[薄适配器](../skills/houdini-wfc-workflow/scripts/houdini_bridge.py)经现有动词建立原生packed实例，消费端检查piece并保留cell身份；[算法回归](../tools/tests/dsh-wfc.test.py)与[H21/H22实例回归](../tools/tests/dsh-wfc-houdini.test.py)分别核对声明范围 |
| [src/generated-verb-contract.ts](../src/generated-verb-contract.ts) | 构建生成的Host名称/hash/语义版本，不手改 |
| [dsh_scene_recovery.py](../houdini/python3.11libs/dsh_scene_recovery.py) | Bridge主线程维护保存快照、加载基线、场景代际及部分精确恢复；保留未激活作者的可信来源，复制及原生重建不认领 |
| [dsh_recovery_store.py](../houdini/python3.11libs/dsh_recovery_store.py) | worker核对HIP字节、提交及查询可信末端保存点、保留原进程生命周期锁；查询不另建索引、不执行HOM |
| [dsh_load_warnings.py](../houdini/python3.11libs/dsh_load_warnings.py)、[结果预算](../houdini/result-detail-policy.json) | 主线程只采集有界首尾预览，HTTP worker按既有结果格式保存完整警告；同内容复用hash文件，后续现场仅引用，失败不回填全文；预算与Host结果读取同源 |
| [client.js](../client.js) | DSH CJS factory；普通任务导航、紧凑工程状态与选择组件、全局教程设置及节点交付；通用调用详情复用DSH原生轨迹 |
| [client/node-delivery.js](../client/node-delivery.js) | 原生/嵌套回执的节点卡片投影，使用DSH公开Conversation与回复尾部插槽；文件交付继续由DSH负责 |
| [gen-node-delivery-client.mjs](../tools/gen-node-delivery-client.mjs) | 只生成同源live-job解码与节点交付客户端，不再生成独立Trace或提示词镜像 |
| [gen-verb-contract.mjs](../tools/gen-verb-contract.mjs) | 从tool-design生成Host动词名称、摘要、hash与执行版本，构建及docs:check共同校验 |
| [build-release.py](../tools/build-release.py)、[build-video-runtime.py](../tools/build-video-runtime.py) | 标准插件与私有媒体发行装配；[runtime.json](../deployment/runtime.json)分别维护固定构建输入和源码分发范围，构建记录与实际交付清单保留各自事实 |

正式入口在本机回环地址申请动态端口，Host 使用所选现场的登记连接。手动 Python `start()` 的默认端口是 8765。Host 请求默认超时 120 秒，自动现场上下文默认开启。发生超时后通过原请求回执查回执行状态。

提示词按唯一职责分层，避免同一规则在多处漂移：preset persona维护身份、质量/总成本目标、任务推进、观察判断与交付表达；
插件guidance只维护每次工具调用都必须可见的执行硬边界和领域路由；tool schema/verb docstring维护精确参数与返回；
domain skill给出本领域默认方法、例外和按需路由，reference维护具体构造、验证与依赖方法。SOP的原生编辑入口偏好由SOP skill维护，不进入执行准入。低频对象recipe不得进入persona/guidance；一个规则需要跨层出现时，
上层只保留路由或不可补救的硬约束，并指向下层唯一细节源。

复杂任务由persona路由到[任务拆分skill](../skills/houdini-task-decomposition/SKILL.md)，按编辑用途和依赖选择可观察单元；SOP的完整源组件由[建模方法](../skills/houdini-sop-workflow/references/modeling-methods.md#完整源组件与布局)维护，网络分组由[网络交接skill](../skills/houdini-network-handoff/SKILL.md)消费实际职责。DSH计划记录当前工作，执行回执提供事实，不增加模块状态机、完成账本或执行门槛。

工作区差异提醒由同次执行返回的已命名HIP目录投影，按agent去重；无目录或不确定回执不另发HOM探针。
同一步领取多条用户消息时，scene-context只注入最后一条关联的metadata。同批其他消息的现场指代需另行核对。选中的便签和网络框保留类型、父网络及名称，界面上的点面选择保持未观察。execution-history关联已记录执行事实，execution-state仅提供运行状态、真实失败与未知请求。任务资料从resource按需读取。
task-sources是按需回读/历史替换恢复用的原始材料索引。补充段独立记入plugin消息，不随Host整包runtime context重发。
三者不互相替代。缺失不等于空场景，被动选择变化不构成新任务或foreign修改授权。
client消费公开trajectory snapshot，不依赖已删除的Session内部字段。
导航由DSH公开session/workspace store提供当前任务、归档及重连状态，Python只提供HIP目录意图。
启动意图等原生列表基线就绪后才接管layout导航信号，避免把DSH初始恢复误认成用户离开；
后续导航取消、实际已选任务和意图消费仍取原生状态，不读取私有启动标记或另建选择缓存。
入口只消费Host返回的精确session ID；从某个Houdini进入默认创建明确preset的原生对话，继续历史需明确指定原对话。
不按目录和历史顺序自动找任务；原位重试复用同request ID，用户操作或新意图取消旧导航。

## Houdini执行模块

| 源码 | 维护职责 / 深入文档 |
|---|---|
| [dsh_component_contracts.py](../houdini/python3.11libs/dsh_component_contracts.py) | 普通SOP subnet片段候选导出/可信导入、hash/同构建/有限依赖检查；component_replace已有显式计划与有限迁移，完整依赖迁移和质量验收不由片段往返保证 |
| [dsh_bridge.py](../houdini/python3.11libs/dsh_bridge.py) | HTTP、主线程队列、job、身份与合同；队列每轮8ms预算，在任务之间让出GUI，不抢占HOM |
| [dsh_code_analysis.py](../houdini/python3.11libs/dsh_code_analysis.py) | 内联或脚本/尾段的同一AST、源码摘要核对、共享预检与Raw Gate；同源词法调用归属区分内建值、可信标准库API、HOM与未知，分类同时供准入和执行证据消费；拒绝已知隐藏执行源码，无HOM |
| [dsh_execution.py](../houdini/python3.11libs/dsh_execution.py) | 动词注册、签名绑定、调用追踪、编辑事务与现场执行事实；固定批量查询复用实际动词或选择观察，不执行提交源码 |
| [dsh_verb_dispatch.py](../houdini/python3.11libs/dsh_verb_dispatch.py) | 请求内统一动词入口，注入与公开导入共享访问模式和执行记录；不拦截任意 Python 或私有实现导入 |
| [dsh_execution_results.py](../houdini/python3.11libs/dsh_execution_results.py) | 序列化、操作证据、检查和产物路径，统一编组公开结果信封 |
| [dsh_requests.py](../houdini/python3.11libs/dsh_requests.py) | 同runtime单次入场票、有界回执/正文缓存、owner/payload冲突拒绝；活动请求/job关联保护到执行终结，旧票不随缓存淘汰复活，无HOM |
| [dsh_hou_helpers.py](../houdini/python3.11libs/dsh_hou_helpers.py) | 公开动词导出经请求派发；领域实现不反向导入此入口，完整目录由 tool-design 维护 |
| [dsh_ownership.py](../houdini/python3.11libs/dsh_ownership.py) | 节点identity、当前调用作者、嵌套创建记录、只读快照及Undo/HDA转换身份接续的唯一维护源；路径与持久标签不授予归属 |
| [dsh_errors.py](../houdini/python3.11libs/dsh_errors.py)、[dsh_node_access.py](../houdini/python3.11libs/dsh_node_access.py)、[dsh_service_constants.py](../houdini/python3.11libs/dsh_service_constants.py) | 无上层依赖的执行错误、节点解析和值投影、持久渲染服务标识 |
| [dsh_node_types.py](../houdini/python3.11libs/dsh_node_types.py)、[dsh_node_creation.py](../houdini/python3.11libs/dsh_node_creation.py) | 节点类型/参数卡自省、真实Tab/Shelf创建与失败清理；通过ownership接口记录身份 |
| [dsh_node_operations.py](../houdini/python3.11libs/dsh_node_operations.py)、[dsh_node_inspection.py](../houdini/python3.11libs/dsh_node_inspection.py)、[dsh_node_layout.py](../houdini/python3.11libs/dsh_node_layout.py) | 节点/端口修改、场景图读取、布局与网络展示；SOP组合调用这些基础操作，基础操作不依赖组合层 |
| [dsh_parameter_templates.py](../houdini/python3.11libs/dsh_parameter_templates.py)、[dsh_parameter_values.py](../houdini/python3.11libs/dsh_parameter_values.py)、[dsh_keyframes.py](../houdini/python3.11libs/dsh_keyframes.py)、[dsh_spare_parameters.py](../houdini/python3.11libs/dsh_spare_parameters.py) | 参数模板、严格读写与恢复、关键帧、spare/参数UI入口；共享模板和通道恢复由下层提供 |
| [dsh_hda_operations.py](../houdini/python3.11libs/dsh_hda_operations.py)、[dsh_hda_sections.py](../houdini/python3.11libs/dsh_hda_sections.py) | HDA创建/独立分叉/接口修改与section编辑；共享定义权限仍由hda_interfaces维护，节点身份转换交给ownership |
| [dsh_scene.py](../houdini/python3.11libs/dsh_scene.py)、[dsh_usd_inspection.py](../houdini/python3.11libs/dsh_usd_inspection.py)、[dsh_geometry_queries.py](../houdini/python3.11libs/dsh_geometry_queries.py) | 场景保存/时间线、USD只读信息及正式渲染共用的stage/settings与产品文件观察、几何属性/分件/帧差与指纹观察 |
| [dsh_media_output.py](../houdini/python3.11libs/dsh_media_output.py)、[dsh_image_pixels.py](../houdini/python3.11libs/dsh_image_pixels.py) | 请求级图片收集、输出路径及预览预留；有界像素读取与统计，不把像素检测当语义识图 |
| [dsh_render.py](../houdini/python3.11libs/dsh_render.py)、[dsh_render_service.py](../houdini/python3.11libs/dsh_render_service.py)、[dsh_view_state.py](../houdini/python3.11libs/dsh_view_state.py) | 渲染编排、离屏视口预览、持久服务节点、取景方向与状态恢复；服务标识与像素工具来自下层 |
| [dsh_preview_paths.py](../houdini/python3.11libs/dsh_preview_paths.py) | 验证/交付图片的managed/delivery/explicit路径、唯一capture预留及artifact元数据；不负责渲染或保留策略 |
| [dsh_network_layout.py](../houdini/python3.11libs/dsh_network_layout.py) | 无HOM、完整矩形空间层级的避障/净距证明、迭代拓扑与Box handoff规划；预算约束实际搜索与空间关系计算，不按整网节点数准入 |
| [dsh_network_boxes.py](../houdini/python3.11libs/dsh_network_boxes.py) | 受治理Network Box、语义色、类型化provenance和handoff应用；首次创建网络登记原生框，整根删除通过原生Undo核对框／便签成员；局部完整补偿与按原生identity首次状态去重的Bridge恢复journal |
| [dsh_network_navigation.py](../houdini/python3.11libs/dsh_network_navigation.py) | 真实节点上的控制声明、持久交付标识、无cook读取与队列内定位；注解不代替控制有效性或ownership |
| [dsh_network_notes.py](../houdini/python3.11libs/dsh_network_notes.py) | Sticky Note读取/局部修改、独立运行身份归属、失败补偿与编辑事务恢复；在节点首次创建登记边界记录原生初始化便签，后加便签不继承父级归属；说明不承担任务完成状态 |
| [dsh_editor_checkpoints.py](../houdini/python3.11libs/dsh_editor_checkpoints.py) | Network Box与Sticky Note共用的已验证保存标记、fresh-load原生对象映射及激活复核；父网络metadata仅承载标记，各领域仍维护独立修改归属，不按父级、名称或复制标签授权 |
| [dsh_ui_capture.py](../houdini/python3.11libs/dsh_ui_capture.py) | 当前可见pane/Qt窗口/停靠面板发现、实际对象引用与精确区域截图；Bridge显式传入本次runtime身份，捕获实现不反向导入HTTP层；只观察已有界面，不建另一登记表或认证语义 |
| [dsh_cop_contracts.py](../houdini/python3.11libs/dsh_cop_contracts.py) | 原生ImageLayer全buffer观察、对齐差值和可恢复COP控制；exec-only、Manual/预算/非有限值边界，不证明艺术效果 |
| [dsh_hda_interfaces.py](../houdini/python3.11libs/dsh_hda_interfaces.py) | HDA界面版本、增量预检、通道保持及定义写入恢复；与场景Undo分离 |
| [dsh_tool_catalog.py](../houdini/python3.11libs/dsh_tool_catalog.py) | 当前原生节点/Shelf/Panel/State/Radial目录、实际来源与候选HDA定义；只读不建临时实例，不维护安装账本 |
| [dsh_package_discovery.py](../houdini/python3.11libs/dsh_package_discovery.py) | 原生Package配置与当前加载的唯一观察/解析边界；顶层磁盘目录、多资源/模块路径关系、未知条件与敏感值处理，不执行源码或推断修改权 |
| [dsh_tool_packages.py](../houdini/python3.11libs/dsh_tool_packages.py) | 原生JSON直接注册唯一源码目录、资源冲突自省和当前进程加载/启停；不复制源、不产归档、不改旧持久条件或删资源，保留部分失败和缓存事实 |
| [dsh_hda_lifecycle.py](../houdini/python3.11libs/dsh_hda_lifecycle.py) | HDA解锁/保存/锁定/参数提升的版本预览、共享实例权限和状态回读；不拆包或认领后代 |
| [dsh_hda_versions.py](../houdini/python3.11libs/dsh_hda_versions.py) | 原库追加原生类型版本、失败恢复和明确实例切换；保留旧定义，不迁移其他实例或认领foreign库/后代 |
| [dsh_parameter_ui.py](../houdini/python3.11libs/dsh_parameter_ui.py) | 共享组件展开、布局预检/诊断、单节点spare追加及状态保留 |
| [dsh_control_bindings.py](../houdini/python3.11libs/dsh_control_bindings.py) | 显式数值源/目标绑定、计划版本、现有驱动保护、回读与通道恢复 |
| [dsh_cook_control.py](../houdini/python3.11libs/dsh_cook_control.py) | Manual计算边界、单次批量依赖预检与规范不终止VEX模式识别；未知控制流不认证安全，不设隐藏上游节点数门，无跨调用缓存 |
| [dsh_worker_limits.py](../houdini/python3.11libs/dsh_worker_limits.py) | 自有Windows worker树限额、截止/取消与实际Job进程归零；GO、payload结果与树退出分开，不接管live进程 |
| [dsh_sop_contracts.py](../houdini/python3.11libs/dsh_sop_contracts.py) | build_module/verify_network、原生公共Output发布/接线验收、有界Packed内容检查、静态预检、失败清理、有序点弦长 |
| [dsh_operation_cards.py](../houdini/python3.11libs/dsh_operation_cards.py) | [节点卡](node-operation-cards.md)加载、精确类型限制、关键参数与决策提示 |
| [dsh_geometry_observation.py](../houdini/python3.11libs/dsh_geometry_observation.py) | Polygon边界/连通/朝向/截面、唯一性、稳定ID位移与变换；从最终SOP明确组采集有界观察，整件bgeo流核对大型控制实验恢复；同次复用、不跨调用缓存 |
| [dsh_geometry_evidence.py](../houdini/python3.11libs/dsh_geometry_evidence.py) | 有界Packed内存展开、面候选扫描和完整命名部件表面分区；不创建场景节点、不读Packed外部文件 |
| [dsh_modeling_units.py](../houdini/python3.11libs/dsh_modeling_units.py) | 源数量/单位到米制及显式旧场景适配的只读换算，保留源值和量纲，不改变HIP单位 |
| [dsh_procedural_plans.py](../houdini/python3.11libs/dsh_procedural_plans.py) | 只读原生SOP构造spec及代表参数状态规划；普通build/test执行仍受现有边界约束 |
| [dsh_curve_paths.py](../houdini/python3.11libs/dsh_curve_paths.py) | 少量锚点与共享控制柄规划原生Add/Curve/Resample网络；实际折线段及半径包络的有界净距观察，返回最近位置与未覆盖范围，不求解自动布线或认证最终Sweep实体 |
| [dsh_quality_contracts.py](../houdini/python3.11libs/dsh_quality_contracts.py) | 实际接口、拓扑/domain和可恢复control实验 |
| [dsh_bgeo_fingerprint.py](../houdini/python3.11libs/dsh_bgeo_fingerprint.py) | 以原生BJSON流核对完整大型几何；解析字符串引用后排除写入时间等既定元数据，不忽略用户同名属性；不支持编码明确失败 |
| [dsh_camera_framing.py](../houdini/python3.11libs/dsh_camera_framing.py) | 八角点投影、预览取景/深度分离与镜头缩放、静态OBJ camera_fit、实际USD产品预检 |
| [dsh_context.py](../houdini/python3.11libs/dsh_context.py) | 主线程现场metadata与统一HIP身份；一次读取已选节点、便签和网络框，只保留有界标识，不推断编辑权限或几何分量；GUI自动采集不探测HIP文件、目录、socket或进程 |

[执行与证据契约](execution-contract.md)维护这些模块的跨层不变量，节点领域recipe在skills。

## 生命周期与机器态

| 源码 / 配置 | 维护职责 |
|---|---|
| [houdini/install.py](../houdini/install.py)、[installer/install.ps1](../installer/install.ps1)、[installer/uninstall.ps1](../installer/uninstall.ps1) | 显式源码Package与标准不可变helper安装、原子登记/版本选择和可恢复解除注册；以UTF-8结构回执供Host消费，不管理DSH运行时或会话 |
| [installer/legacy-migration.ps1](../installer/legacy-migration.ps1) | 历史生成入口的唯一所有权识别、安装目标环境解析、只读预览、逐字节/SHA256备份、可逆停用与变更保护；未知/混合内容保留，旧运行包、凭据、会话和工程不搬动、不清空 |
| [dsh_launcher.py](../houdini/python3.11libs/dsh_launcher.py) | 当前Bridge安全修复、版本事实及Desktop快捷入口；未保存工程目录由本进程维护 |
| [dsh_desktop_client.py](../houdini/python3.11libs/dsh_desktop_client.py) | worker内读取插件描述符、认证窄通道、官方Desktop唤起与错误反馈，不取得宿主owner凭据 |
| [dsh_workbench_client.py](../houdini/python3.11libs/dsh_workbench_client.py)、[dsh_workbench_entry.py](../houdini/python3.11libs/dsh_workbench_entry.py)、[H21 uiready](../houdini/python3.11libs/uiready.py)、[H22 uiready](../houdini/python3.13libs/uiready.py) | Package唯一GUI启动入口；普通GUI仅自动登记，Desktop票据沿原准入绑定，菜单保留明确导航。主线程捕获HOM，worker解析登记根/发布；既有观察队列处理换HIP并使旧事实失效。Houdini调度全部原生uiready脚本，插件幂等、不重新执行其他脚本；Host不另生成启动器。headless不自动上线 |
| [dsh_deployment.py](../houdini/python3.11libs/dsh_deployment.py) | 原子JSON、进程创建身份和原生FileLease，供登记和恢复材料复用；不激活DSH版本 |
| [dsh_managed_runtime.py](../houdini/python3.11libs/dsh_managed_runtime.py) | 本进程执行端身份及隔离验证所需的自有进程树生命周期，不管理用户Desktop |
| [dsh_executor_registry.py](../houdini/python3.11libs/dsh_executor_registry.py)、[dsh_shared_executor.py](../houdini/python3.11libs/dsh_shared_executor.py) | 现场登记、实际运行/场景事实、节点与HIP写租约；不复制会话或推断执行终态 |
| [dsh_runtime_compat.py](../houdini/python3.11libs/dsh_runtime_compat.py) | 插件精确支持版本与本端兼容信息 |
| [dsh_ui_style.py](../houdini/python3.11libs/dsh_ui_style.py) | Houdini原生小对话框的本端样式，不是独立应用主题 |
| [dsh_web_auth.py](../houdini/python3.11libs/dsh_web_auth.py) | 隔离验证工具复用的官方Web认证与RPC客户端；不启动Host或维护用户会话 |

## 视觉、追踪和开发工具

[dsh_preview_paths.py](../houdini/python3.11libs/dsh_preview_paths.py)只维护验证与交付图片的managed/delivery/explicit路径策略、唯一capture分配
和artifact元数据；渲染、像素检查、Host原生附件及保留/清理策略仍由既有层负责。默认managed root为
当前命名HIP的`project_layout.directories.visual_check`并按run分组，delivery直接生成到`project_layout.directories.render`；两个角色按完整HIP文件主名分组。消费实际返回路径，不建立第二条图片复制管线，也不自动移动旧交付。
[dsh_network_layout.py](../houdini/python3.11libs/dsh_network_layout.py)是无HOM的矩形/间距、局部避障与Box handoff规划核心；
[dsh_network_boxes.py](../houdini/python3.11libs/dsh_network_boxes.py)维护可直接应用的Network Box分组、可选role颜色注解、
同批任意声明顺序的members/boxes嵌套、类型化Box provenance、presentation快照与Bridge undo核对。普通分组不要求预览hash；
布局handoff按其具体移动计划保留预览与应用。handoff不改变现有children/flow语义，只移动显式选中的
当前session自有扁平叶子Box及完整自有成员；component模式移动一层组件容器内的叶子框和成员，保留叶内布局。明确授权的既有网络可单次allow_foreign；服务和其他未授权/未选网络项仍固定。

规划保留全部固定障碍，以空间层级成簇证明净距，不展开全量节点对。readable按实际占用面积为宽层折行，保留主链、侧输入和真实层次；独立连通部分及显式分组共用矩形紧凑排布。宽度是阅读目标，不是准入限制；长链保留自然高度。布局只改变显式范围的位置，不创建Subnet或迁移依赖。搜索最多4096个候选，每个证据域最多250000次空间关系访问；预算耗尽明确失败，不截断障碍或报告通过。真实节点图须无环；分组折叠产生的相互依赖在同一层排列。事务只保留原生identity首次触碰状态，操作本身的失败补偿仍使用完整局部快照。

视频教程解析由[video skill](../skills/houdini-video-tutorial/SKILL.md)组织，
[video_tutorial.py](../skills/houdini-video-tutorial/scripts/video_tutorial.py)在普通宿主进程中执行
  本地媒体准备、授权云转录、全片均匀粗扫/局部重看和结果校验，不经 Bridge、不调用 HOM。
帧索引保留实际 PTS 和播放时间轴起点；缩略图联系表与按显式区域比较的像素变化候选用于导航，
候选保留前后原图、阈值、比较模式和时间区间；可选择原图区域先裁切再缩放，不做自动语义或操作识别。
局部 `context` 汇集 hash 绑定的图像与转录，`check-notes` 校验 agent 填写的状态/操作记录，
只提供引用和结构验证，不证明语义真实性，不执行其中内容，也不据此授权工程修改。
同脚本的index-init/check-index维护来源绑定的章节/多时间段模块索引；read-transcript分页原文，
read-index按模块或section分页读取原文和既有notes引用，固定跨页索引版本并保留模块目的、输入输出和依赖；容器与视频跨度分别校验。
检查依赖、证据失效和预算，不自动划分语义或认证工程完成。
同脚本notes-init生成schema-2草稿或显式迁移旧notes，记录视频对象/网络/面板上下文、逐项事实引用、
跨包修正和参考图；index-link追加到新索引版本。query-notes按模块/对象/上下文/时间/字段查询，
保留冲突与历史；final视图只汇总作者声明，不自动选最新值。review-packet从已校验原帧生成局部观察入口，
export-brief从同源记录派生JSON与Markdown，保留对象/网络、方法事实和依据、观察/推断及缺口，不维护第二份事实源。
作者方法优先、必要适配与可切回优化由[视频复现协议](../skills/houdini-video-tutorial/references/reconstruction.md)维护，领域workflow引用该协议，不由工具建立准入或完成账本。回归仍在tools/tests/video-tutorial.test.py。
索引查询的SHA与context校验在单次命令内去重，文件身份/大小/时间变化则拒绝；成功返回前每个依赖
再做一次独立SHA核验，防止同大小且保留mtime的新内容绑定旧摘要。失败后释放作用域，下一次命令重新验证。
该优化不提供跨命令新鲜度保证，也不把多文件读取当成文件系统原子快照。
ASR按本次片段选择和请求/重试预算推进，失败/未知片默认延后，不阻断未提交片；重试另需明确授权。
网络线程有界并发且单任务锁覆盖全部已派发请求的结果保存；派发速率与在途上限分开。失败停止新派发，已在途成功/失败回执分别保留。成功outcome维护原始提供方响应、usage和句词时间的唯一源，export/context/分页从该出处校验正文和真实时间偏移，不维护第二份转录状态或按字数生成时间戳。另存纠错依据与整理稿不改变原ASR。
上传只使用逐片校验过的同一份bytes；现有日志缺原模型配置时不猜补，历史格式与原始尝试记录保留。
普通Python进程复用当前Houdini安装，FFmpeg/ffprobe由正式发行随版本提供；源码开发用私有依赖准备工具。注册skill和保存设置不会安装全局软件。DSH统一管理供应商与凭据，转录支持兼容音频接口及Qwen3-ASR-Flash的音频Chat接口；接口配置与真实转录支持分别判断。图像理解仍依赖当前模型的原生图像输入能力。
原视频、切片、转录及画面依据保存在仓库外任务目录，不进入包或 Trace 来源目录。
输入目前为本地视频，脚本不下载链接、不做语义识图，也不自动复现工程或更新生产知识。

教程复现按阶段选择领域 workflow；[COP skill](../skills/houdini-cop-workflow/SKILL.md)独立维护
Copernicus 图层/端口/关系、缓存和纹理交付，通过 [src/skill.ts](../src/skill.ts) 注册。
正文与参考按需读取，不扩充默认 guidance；[表面外观skill](../skills/houdini-surface-workflow/SKILL.md)统一维护参考分析、外观程度、来源选择与SOP的常量/文件/COP预览，SOP源几何与Solaris正式渲染仍各自负责。preset提供简短路由，src/skill.ts注册完整技能，具体参考由DSH原生skill/read按需送入模型；不引入材质账本或第二套供应商配置。COP的[图案设计](../skills/houdini-cop-workflow/references/pattern-design.md)按结构关系组织图层，不绑定产品题型。
[参考工程与质量迁移](../skills/houdini-task-decomposition/references/reference-transfer.md)由任务拆分skill维护，把相关原图、观察尺度、可测精度和控制意图沿DSH现有任务／文件交给消费者；源工程不是完成证书，也不注册长期质量状态。原图与文字送达机制由既有原生附件及按需read消费，实际语义与新结果质量另验。
图层工具实现独立在 `dsh_cop_contracts.py`，skill 只组织调用；版本与行为门见其
[验收矩阵](../skills/houdini-cop-workflow/references/evidence-and-validation.md)。

上下文通过DSH原生systemPrompt.context提供现场、运行状态和视觉通道事实，按本步toolSet和modelSelection装配；工具暂不可用时只移除插件拥有的贡献，尊重宿主覆盖与抑制。插件不重写会话surface，不自行执行上下文压缩或建立持久化门槛。DSH管理会话与上下文生命周期。

图片由Bridge按请求关联产图事实，经Host送入DSH原生附件存储和多模态工具结果，不复制到工作区media目录、不调用独立识图工具。附件传递不是语义验证，当前模型须实际查看图像。
Bridge从成功动词回执提取绝对且非链接、存在且非空的`artifactCandidates`，区分`delivery-candidate`、`visual-check`和`diagnostic`；保存、组件导出、渲染和离屏预览报告各自权威路径。整个exec失败时降为诊断。候选不调用`present`，不能替代用户要求和最终验收；未进入动词回执的图片只作visual-check。
正式渲染、预览服务和用户viewport分别管理，不能通过用户视口状态选择交付目标。
节点交付使用普通执行结果或同源Bridge终态事实中的显式引用，由DSH公开Conversation回放和回复尾部插槽展示；后台交付按rootCallId关联原模型调用。Root导航RPC重读原事件，使用`agentPresets.serviceFor`取得该任务隔离preset内的连接；与普通工具共用执行端绑定。Bridge导航路由只接受持久节点ID和原工程身份，主线程执行固定定位动作；票据/排队取消由同一RequestRegistry负责，不扩展普通同步HOM修改的取消语义。节点ID保存在HIP节点上，原路径只作历史显示，不另写节点交付账本。
Trace消费原生工具结果及同一Session的Bridge终态事实，保留动词ledger、rawUsage、Gate、transaction与execution观察；浏览器取得有界事实，完整原值按上文留存合同读取，不经canonical复制全文。离线Trace按需展开可验证的hash归档；历史`.dsh-houdini-results`仍按回执原路径读取，该目录是工具返回副本，不是HIP内容输出。
原生opaque spill、缺失或篡改归档和durable unavailable分别保留未展开原因，不从展示省略推断没有错误、动词或执行，也不通过重放场景操作补证。
页面信息架构、内容来源与历史快照同步规则见[Houdini Trace设计](houdini-trace-design.md)。
该文档区分实际请求System/schema/usage、上下文事件与当前构建来源目录；逐段运行provenance和最终messages可见集合尚未提供。

程序化产品模型的开发评测集见[evaluation/product-modeling-dev-v1](../evaluation/product-modeling-dev-v1/)，信息隔离和验收原则见[评测设计](product-modeling-evaluation.md)。一次性probe及tools/out不是生产API；退役实验由Git历史保留，不在现役树维持副本。测试入口见[开发维护](development.md)。
