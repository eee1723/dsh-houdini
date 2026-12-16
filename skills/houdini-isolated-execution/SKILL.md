---
name: houdini-isolated-execution
description: 用houdini_isolated在一次性独立hython中构建或检查明确builder、已保存HIP副本及其依赖，取得实际输出、缓存或渲染证据。用于需要独立计算、可复现试验或团队成员自验证的工作；简单现场编辑和依赖未保存GUI状态的操作仍使用当前Houdini。
---

# Houdini Isolated Execution

`houdini_isolated`是Host工具，不是`verb_help`中的Houdini动词：为本次调用启动独立的Houdini Python进程（hython），执行完成后退出。它消费明确文件，不接管live现场，也不为子agent长期保留执行端。DSH团队负责分工和消息；各作者可在自己的任务中调用该工具。

## 何时使用

适用于能从明确输入独立复现的模块构建、方法试验、计算/缓存、已保存工程检查和有界ROP渲染。是否拆出去取决于依赖、计算和反馈成本；同一连续曲面、强耦合求解或当前未保存修改可能更适合留在live逐步完成。

团队成员可以准备输入、执行和检查自己的产物，报告实际发现；主作者负责将选定结果接入当前工程并检查组合后的关系。同一live现场仍由一个作者修改，不共享session身份或用allow_foreign绕过归属。普通任务不要求额外agent、固定团队人数或逐模块开启独立进程。

## 准备可复现输入

调用前明确本次问题、builder或已保存HIP、需要的依赖、实际输出和能回答问题的检查。输入与检查沿当前任务的已有计划表达，不另立验收台账。

- **builder**：用任务中的明确脚本生成所需网络。脚本在worker提供的HOM/动词环境中运行，`__file__`指向本次复制的脚本、`__name__`为`__main__`；声明的输入依赖可从`Path(__file__).parent`按保留的相对结构读取，不依赖进程cwd。使用已注入的动词，先发现不确定签名和节点接口，不猜参数、不吞掉构建或cook失败。
- **HIP副本**：检查指向明确保存版本；未保存live修改不会自动进入副本。需要这部分变化时，由现场作者按原授权保存或明确导出所需输入，再提交独立计算。
- **依赖与目的地**：声明脚本、贴图、HDA/模块和缓存实际需要的文件及相对结构。引用本次返回的实际文件路径；依赖worker临时目录的内容在交付前移入工程的受管位置。

构建与检查可以放在同一入口脚本；需要共用构建逻辑时，使用普通Python模块，由入口传入所需动词或API，并将模块列入依赖。不要用`exec(open(...).read())`或`eval`隐藏另一份构建源码。普通模块仍沿任务授权运行，独立进程和导入机制不是任意Python代码的安全沙箱。

在用户已授权的构建、计算与自验证范围内直接执行，不为换到独立进程再要求一次批准。独立进程不扩大原任务范围，也不自动授权额外服务、昂贵成图或修改原工程。

## 调用入口

`operation="run"`（默认）需要`manifest`：可直接给内联对象，也可给绝对文件路径。内联对象适合一次实验——`code`是内联Python builder（与`script`互斥），可加`hip`/`input_root`/`files`/`checks`；Host把这次调用序列化为授权字节，检查器按同一清单合同校验后执行，源码与清单原字节留在run的`request.json`和`inputs/`。文件清单适合跨run复用的脚本与多文件依赖，路径规则不变。省略`output_dir`时，工具在当前DSH工作区的`execution_run`目录中分配唯一运行目录，不查询现场HIP来决定目录。可显式指定新的绝对`output_dir`；目录在启动前被原子预留，已存在或并发占用的目录直接拒绝，不搬动、不覆盖、不复用。

在插件源码工作区试作内容时，HIP与渲染／缓存仍须放在独立用户工程中。manifest的render/cache检查写到run内的artifacts；builder另存HIP不会自动改变这个目录。因此需将`output_dir`也指向用户工程下的新运行目录。开发CLI要求其父目录已存在；源码仓库中的运行目录可以用于不产出媒体的接口检查，不能把它当作模型交付目录。

默认消费当前明确选择的Houdini所登记的安装信息，现场离线仍可运行。也可用`houdini_installation`指定绝对安装根目录（HFS），用于未选现场或旧登记缺少安装信息的情况。委派工作将接入当前现场时，给无现场绑定的作者传当前执行端实际HFS，以免任选一套安装后重复验证；确有跨版本任务时分别检查。无登记的固定Bridge配置仍需在线读取安装信息，离线时使用显式HFS。安装选择不修改现场目标、节点归属或旧请求状态。

`timeout_seconds`默认120，`memory_mb`默认4096；依据本次计算选择，内存上限不约束GPU或外部服务。`background=true`沿DSH原生作业运行，适合超过一轮交互等待的计算。

manifest至少声明`script`、`hip`或内联`code`之一，`script`与`code`不能同时出现。HIP与准备脚本（或内联`code`）同时存在时，driver先加载声明的HIP副本并登记该次节点身份，再以同一隔离作者执行准备操作，最后运行checks；脚本不自行load/clear。文件清单的`hip/script/files`是输入根下的安全相对路径；输入根默认清单目录，也可用`input_root`明确指定绝对目录或相对清单的目录。内联清单的相对路径（含相对`input_root`）锚当前DSH工作区。这样HIP可留在工程根，准备脚本和清单留在源码目录；不必为路径绕行复制源文件或把控制文件散放工程根。

`files`列出额外输入并保留相对结构；帧序列用`{"pattern":"cache/points.$F4.bgeo.sc","start":1,"end":240}`，可加正整数`step`，端点包含在范围内。每项可以是文件名或序列对象，不需枚举几百个路径；仅展开一个`$F`或`$F1..$F8`，不执行变量、表达式或通配扫描。所有展开文件都须存在并通过DSH读取政策，重复/别名拒绝；上限为10000项输入（含HIP/script）、共2 GiB。清单语法、序列和checks由同一纯规划入口在作业准入前检查，不执行Houdini或打开依赖；每个依赖仍由Host按DSH政策读取。Host授权的manifest原字节在执行前再核对，提交后改清单会在执行前拒绝，不能悄悄换一批依赖。

测试独立 HDA 时用 `hda_libraries: ["assets/part.hda"]` 选定可信定义。worker 按声明顺序加载暂存副本，随后打开可选 HIP 并运行 builder。同级贴图、几何等依赖照原布局放进 `files`，资产库只列一次。用 `tab_create` 创建准确的类型；检查已有实例时回读其 `type().definition().libraryFilePath()`。本次加载只在 worker 内有效。检查安装包的开机发现另走真实 Package 入口。

需要定位改参卡顿时，在同一 builder 里使用 `dsh_cook_profile.sample`。例如先 `sample(node)` 取得首次读取，再以 `sample(node, lambda: set_parms(node, {'width': 2}))` 测一次增量修改。`output_index` 选公共 SOP 端口，默认 0。`top` 控制回传几行。完整参数名、具体设值和版号由本次资产决定。返回的 `wall_ms` 包含参数动作和取该端口几何的等待；原生 Performance Monitor 给出此次实际重算的节点、自身时间与次数。另列顶层多边形、打包几何数量，以及按直接多边形数排序的唯一打包原型和放置次数。嵌套几何、其他打包类型和 UE 接收端成本需分别观察。

`checks`可省略或为空数组，适合接口发现、独立断言或只需builder返回值的试验；不为这类任务额外制造几何输出。需要检查SOP、缓存或ROP时再列明每项唯一`id`、`kind`（cook/cache/render）、实际`node`与`frame`；cache/render另给相对输出`file`。可选`expect`只支持cook/cache的`points`与`primitives`计数，部件关系和控制行为在builder中用相应动词实测。

例如自验证一个2米宽的可编辑源件，`build.py`使用worker已注入的环境：

```python
geo = tab_create('/obj', 'geo', name='part')
box = tab_create(geo, 'box', name='body', parms={'sizex': 2.0})
out = tab_create(geo, 'null', name='OUT', inputs=[box])
sop_set_output(out)
verify_network(geo, output=out)
width = float(out.geometry().boundingBox().sizevec()[0])
if abs(width - 2.0) > 1e-5:
    raise RuntimeError('Expected 2 m width, got %s' % width)
__result__ = {'output': out.path(), 'width_m': width}
```

一次实验可直接把同一源码内联，不必先写脚本或清单文件：

```json
{"operation":"run","manifest":{"code":"<上面的build.py源码>","checks":[{"id":"part","kind":"cook","node":"/obj/part/OUT","frame":1}]}}
```

需要跨run复用同一脚本，或带贴图/HIP/缓存等依赖时，改用文件清单`{"script":"build.py","input_root":"...","files":[...]}`并把`manifest`设为它的绝对路径。内联源码与授权清单原字节保留在run的`request.json`，执行脚本在`inputs/`。

检查已有工程时使用`hip`并列出所需依赖；这是保存版本的副本，不会复制未保存现场。需调整副本的参数、相机或渲染设置时，同时声明准备`script`或内联`code`，沿原动词修改。运行器先复制并校验实际输入字节，不自动回写源HIP。需要工程文件或实际节点快照时，在builder中用相应保存/导出动词明确生成，并消费其返回路径；只声明cook不产生可编辑工程文件。保存仍遵从原任务授权与`scene_save_as`的目标、当前HIP和覆盖合同；已授权保存回本轮源文件无需另绕行scratch副本。独立执行不回滚文件副作用。团队交付可直接提供已检查的builder，由主作者在当前工程执行后产生真实节点。

只需独立查询接口时可用内联`{"code":"...","checks":[]}`或文件清单`{"script":"inspect_api.py","checks":[]}`，在builder的`__result__`返回需要的事实。builder成功只证明该脚本完成；未执行的几何、控制和视觉检查仍未验证。

## 执行与自验证

根据要证明的性质选择检查：明确SOP输出的cook与非空、指定实体的关系、代表性控制变化、缓存回读或ROP产物。数值断言应能区分正确与错误结果；`verify_network`通过不替代部件关系或美术质量。

worker没有用户视窗；`render_view`与viewport截图要求GUI。无头出图时复用工程中的有效ROP，或按[渲染工作流](../houdini-solaris-karma-workflow/SKILL.md)在builder中建立所需相机、灯光、材质和ROP。render检查通过`render_frame`出图并返回原生附件。需要直接查看时输出PNG/JPEG；EXR保留为原始产物，另生成合适的本地预览。当前路由没有声明图片输入时，在DSH原生模型设置中确认并补全声明，或切换到已声明图片能力的路由，再用`houdini_isolated(operation="read")`取回原图。低成本观察只覆盖本次画幅能看清的范围。

后台提交返回`job_id`、`run_directory`和`report_path`，用DSH原生`job_output`等待、`job_kill`取消；提交成功不等于执行结束，执行超时不等于取消。read必须使用原调用返回的`run_directory`作为`output_dir`，读取已有报告/进度并附上可用图片，不连接live、不猜最新run、不重新计算。默认run/read只返回紧凑摘要：builder的`__result__`键级事实、每个check的`id/status/geometry`、输入版本、失败文本和`detail_pointer`；execution渲染块留在report与归档中，需要时按指针读取。大执行详情优先用原回执的`details.sha256`调用`houdini_resource(kind="result", select=[...])`多选，或用`houdini_isolated(operation="read", select=[...])`直接读报告；单个大字段才用`pointer/offset/limit`分页。其他会话消费时先read原run以取得同源引用。详情不可用、归档失败与原执行结论分别报告，不因摘要没有展开字段而重跑探针。进度文件可变，不证明进程当前存活。消费原任务的结果，不通过重复提交未知计算探测状态。

需要并行继续迭代时，保持已提交脚本和声明依赖的版本稳定，在下一版文件中修改后续方案。运行器会核对源输入变化；worker完成而源已改并不能证明当前源码通过，也不表示本次几何一定失败。读取原run的输入与执行事实后再决定下一次计算，不为这种版本错位重复重渲染未受影响的内容。

把源码和原始资产作为后续迭代的维护源，不把上一次run里保存的HIP连同其`inputs/`再次作为下一轮输入；否则会形成`run/inputs/旧run/inputs/...`的深嵌套、重复资产和失效绝对引用。修改builder后从原始输入重跑必要范围，未受影响的检查不重跑。`__file__`只用于定位本次只读输入；worker初始`hou.hipFile.path()`是run根下的`scene.hip`，在另存前记录其父目录即可取得run输出根。不要把`Path(__file__).parents[N]`当作输出目录协议。

builder和manifest checks返回的run内图片会沿同一`houdini_isolated`结果作为原生附件提供，并用记录的bytes/SHA256复核。附件元数据给出存储尺寸，并标明请求预览可能被缩放或转码；预览可用于构图和当前尺度下的可见形体，但不能据此断言源像素、抗锯齿或细边几何。像素级/关系判断用`render_check`的数值或按源取景重新渲染，而不是重新截图猜。`operation="read"`读取原run，不为查看已有图片、裁图或整理文本启动新worker。图片传输失败、文件改变与执行结果分别报告。

运行器的`released`仅表示已发送GO执行信号；`tree_reaped`才表示该次拥有的进程树已确认退出。独立prefs位于运行器独占临时目录，确认退出后仅清理本次临时环境；不清理工程、输入快照、报告或产物。未确认退出或清理失败时保留临时路径和原因。工具返回的进程退出、执行结果、检查与文件事实分别判断；没有完成回执保留未知。

## 结果范围与接入

先读本次运行状态、builder的选定结果、失败检查与恢复范围；多个小字段可用houdini_resource的select一次取得，只有大的字段才按pointer分页。报告读取不重新计算，不要为查接口、裁图或整理已有文本反复启动整份工程；无HOM依赖的处理优先使用宿主现有执行工具。原生参数发现按当前问题过滤，避免先导出全部节点参数再逐字段取回。外部命令被宿主拒绝时保留实际限制，由授权范围内的原生路径处理，不用Houdini绕过文件政策。

报告本次输入版本、运行环境、实际输出路径、执行与检查结果，以及仍未观察的部分。结果属于这次builder/HIP副本和依赖；输入变化后，旧结果不能证明新状态。文件、像素或附件送达不证明语义正确；没有实际看图时明确视觉未验证。

大型报告不要反复整份送入上下文。read默认摘要；需要具体字段时优先用`select=['/result/builder/result','/result/checks/0/execution',...]`一次取1..16个JSON Pointer，单个大字段再用`pointer='/result/builder/result'`和`limit=6000`分页，返回`next_offset`时以同一pointer和`offset=next_offset`续页。省略select/pointer才是摘要加原生图片；摘要未展开的字段不等于不存在。

`inputs`和snapshot hash记录开始执行时逐文件复制并校验的版本，不是原子化的整工程快照；未归档或绝对引用依赖不在该保证内。`inputs_unchanged`单独观察运行后的原来源：true表示各声明来源两次观测均可读且同hash，不证明期间从未改变；false表示至少一项确认改变；null表示没有已确认改变但有来源不可读、未完整staging或未能观察。逐文件的`input_observations`保留source_path、before/after hash及changed/unchanged/unavailable与原错误；未完成复制的项没有已核对before hash，不可读不冒充已改变。

源文件在执行期间改变、删除或由获授权的脚本保存，都不覆盖真实的执行成功/失败；后台摘要提示来源差异，完整事实沿同一run的read取得。工作副本可以合法继续修改，初始hash不声称它在运行结束后仍未改变。

独立图片与live数值冲突时，先固定产图报告中的输入快照、检查帧和实际输出，再在同一输入副本上检查最终几何、stage与消费者。live读数可作对照，不能替代已渲染副本的值。常量材质或简化输入能正常出图只缩小故障范围；是否修复，仍看原数据链的实际输入与输出。

独立计算不自动导入、合并或替换live节点。团队默认交付builder、实际入口与依赖、本次输入版本和检查范围；主作者通过`houdini_exec`的`script`入口执行选定文件，具体接入方式见[模块文件与复用](../houdini-sop-workflow/references/module-design-collaboration.md)。实际节点快照与显式迁移另按需要选择，不是保留可编辑网络的前提。主作者核对坐标、单位、实际端口、材质与文件引用，再验证受影响消费者；局部独立通过不外推为总装通过。

工具参数与返回以当前工具schema为准；实现与验证入口见[架构](../../docs/architecture.md)和[开发维护](../../docs/development.md#隔离执行与开发工具)。
