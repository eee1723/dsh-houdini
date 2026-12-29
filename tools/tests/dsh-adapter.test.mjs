import {foldExecutorBinding} from '../../lib/executor-identity-projection.js'
import {createFixtureSession,fixtureProjectionContext,fixturePtcValue} from './fixture-session.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {Context} from '@deepseek-ai/cordis'
import {SystemPrompt} from '@deepseek-ai/dsh-system-prompt'
import ToolsService, {RUN_CODE_NAME} from '@deepseek-ai/dsh-tools'
import {NativeToolRegistry} from '@deepseek-ai/dsh-tool-registry-native'
import {PtcToolRegistry} from '@deepseek-ai/dsh-tool-registry-ptc'
import {createToolResultMessage} from '@deepseek-ai/dsh-llm'
import {validateStoredEvents} from '@deepseek-ai/dsh-session-persistence'
import {registerHoudiniTools} from '../../lib/tools.js'
import {executionHistory} from '../../lib/execution-history.js'
import {projectExecutionNotice} from '../../lib/execution-state.js'
import {installHoudiniExecutionLog,executionResult} from '../../lib/dsh-adapter.js'
import {ExecutorBinding} from '../../lib/executor-binding.js'
import {apply as applySpillPolicy} from '@deepseek-ai/dsh-spill-policy'

const ctx=await fixtureProjectionContext(new Context())
// DSH resolves run_code's working directory through this service; the
// production Host provides it, while this fixture gets an explicit stable root.
ctx.provide('workingDirectory',{ensure:async()=>process.cwd()})
const outcomeFixtures=process.env.DSH_OUTCOME_FIXTURE
  ? JSON.parse(fs.readFileSync(process.env.DSH_OUTCOME_FIXTURE,'utf8')) : null
await ctx.plugin(SystemPrompt,{}).await()
const tools=new ToolsService(ctx,{})
const nativeRegistry=new NativeToolRegistry(),ptcRegistry=new PtcToolRegistry(ctx,{name:RUN_CODE_NAME})
let releaseExecutor
const execute=async({callId,name,arguments:args,agent,signal})=>{
  releaseExecutor?.();releaseExecutor=name==='run_code'?ptcRegistry.mountRoot():tools.setRoot(nativeRegistry)
  const batch=await tools.execute({calls:[{type:'tool-call',id:callId,name,arguments:JSON.stringify(args)}],agent,signal})
  return {...batch.results[0].result,additionalContexts:batch.additionalContexts}
}
installHoudiniExecutionLog(ctx)
const session=createFixtureSession('dsh03-api'),agent={id:session.id,session,ctx,model:{current:()=>({provider:'fixture',model:'image'})}}
ctx.provide('jobs',{start(spec){spec.run({id:'houdini-live-unit',updateProgress(){}});return 'houdini-live-unit'}})
const fixtureExecutor=outcomeFixtures?.caught_read?.execution?.executor_id??'d'.repeat(32)
await new ExecutorBinding(session=>foldExecutorBinding(session.snapshotEvents())).ensure(session,fixtureExecutor)
let savedImages=0
ctx.provide('llm',{async resolveModelInfo(){return {inputModalities:['text','image']}}})
ctx.provide('attachments',{imageLimits:{mediaTypes:['image/png'],maxImageBytes:100,maxMessageImageBytes:200,maxImagesPerMessage:4},
  async saveImage({data}){return {attachmentId:'image-'+(++savedImages),mediaType:'image/png',bytes:data.length,width:1,height:1}}})
let executed=0
let capturesExecuted=0
let listsExecuted=0
let bridgeReceipt
const jobRuntime='b'.repeat(32),jobExecutor=fixtureExecutor
const mediaRuntime='e'.repeat(32), imageRefs=new Set()
function imageReceipt(callId) {
  const ref=mediaRuntime+'.'+(imageRefs.size+1).toString(16).padStart(32,'0')
  imageRefs.add(ref)
  return {request_ref:ref,runtime_id:mediaRuntime,owner_call:callId,status:'done'}
}
const fixtureBridge={targetExecutorId:fixtureExecutor,
  forRuntime(){return this},
  async jobStatus(){return {jobId:'a'.repeat(12),status:'done',ok:true,stdout:'',stderr:''}},
  async listUi(owner){listsExecuted++;return {ok:true,stdout:'',stderr:'',result:{surfaces:[{target:'ui:qt-fixture',kind:'qt_window',supported:true}]},
    evidence:[{operation:'ui_list',scene_writes:0}],transaction:{status:'no_scene_change'},
    execution:{runtime_id:'capture-runtime',sequence:listsExecuted,observed_at:9},
    requestReceipt:{request_ref:'list-'+listsExecuted,owner_call:owner.callId,status:'done'}}},
  async fetchMedia({requestRef,ownerSession,index}){
    assert(imageRefs.has(requestRef));assert.equal(ownerSession,session.id);assert.equal(index,0)
    return Buffer.from('image')
  },async exec(_code,owner){executed++;if(bridgeReceipt)return structuredClone(bridgeReceipt);return {ok:true,stdout:'',stderr:'',result:{box:executed},images:['C:/fixture/output.png'],
  requestReceipt:imageReceipt(owner.callId),execution:{runtime_id:mediaRuntime,sequence:executed,observed_at:executed}}},
  async captureUi(args,owner){capturesExecuted++;return {ok:true,stdout:'',stderr:'',
    result:{node:args.node??null,target:args.target??null,path:'C:/fixture/ui.png',scene_writes:0,semantic_status:'unverified',user_state_restored:true},
    images:['C:/fixture/ui.png'],evidence:[{operation:'ui_capture',scene_writes:0,semantic_status:'unverified'}],
    outcome:{batch:'completed',operations:{total:1,failed:0},checks:{failed:0,warning:0,unverified:0}},transaction:{status:'no_scene_change'},
    execution:{runtime_id:mediaRuntime,sequence:capturesExecuted,observed_at:10+capturesExecuted},
    requestReceipt:imageReceipt(owner.callId)}},
  async submitJob(){return {jobId:'a'.repeat(12),requestReceipt:{request_ref:jobRuntime+'.'+'c'.repeat(32),
    runtime_id:jobRuntime,executor_id:jobExecutor,status:'job_submitted'}}},
  async cancelJob(){return {jobId:'a'.repeat(12),status:'cancelled',ok:false,stdout:'',stderr:''}}}
registerHoudiniTools(ctx,{resolve:async()=>fixtureBridge,resolveHistorical:async(_exec,target)=>{
  assert.deepEqual(target,{runtimeId:jobRuntime,executorId:jobExecutor},'job control resolves its original admission provenance')
  return fixtureBridge
}})
// The registry's real PTC bridge receives the provider's binding calls.
let ptcBindingValue
ctx.provide('ptcRuntime',{language:'typescript',resolve:request=>request,async run(request){
  const value=String(request.program).includes('houdini_ui_list')
    ? await request.bindings[0].functions.houdini_ui_list({})
    : String(request.program).includes('houdini_ui_screenshot')
    ? await request.bindings[0].functions.houdini_ui_screenshot({target:'ui:qt-fixture'})
    : await request.bindings[0].functions.houdini_exec({code:'__result__ = "nested"'})
  ptcBindingValue=fixturePtcValue(value)
  return {output:[{type:'text',text:JSON.stringify(fixturePtcValue(value))}]}
}})
const signal=new AbortController().signal
function logNative(callId,name,args,result) {
  session.append('tool/call',{turn:1,step:1,callId,name,arguments:JSON.stringify(args)})
  session.append('tool/result',{turn:1,step:1,message:createToolResultMessage({callId,content:result.content,isError:result.isError}),
    ...(result.meta===undefined?{}:{meta:result.meta})},{surfaceOp:'append'})
}
const native=await execute({callId:'native',name:'houdini_exec',arguments:{code:'__result__ = "native"'},agent,signal})
assert.equal(native.isError,false,JSON.stringify(native))
logNative('native','houdini_exec',{code:'__result__ = "native"'},native)
const nested=await execute({callId:'program',name:'run_code',arguments:{code:'return await tools.houdini_exec({code:"nested"})',description:'Exercise nested Houdini execution',workingDirectory:process.cwd()},agent,signal})
assert.equal(nested.isError,false,JSON.stringify(nested))
logNative('program','run_code',{},nested)
assert.equal(nested.additionalContexts.length,1,'nested images reach the model once through DSH')
assert.equal(nested.additionalContexts[0].content.filter(block=>block.type==='image').length,1)
assert.equal(executed,2,'log adaptation must not repeat either scene operation')
const before=executionHistory(session.snapshotEvents())
assert.equal(before.rows.length,2)
assert.deepEqual(before.rows.map(row=>row.value.result.box),[1,2])
const nestedEvent=session.snapshotEvents().find(event=>event.type==='tool/ptc-dispatch')
assert.deepEqual(nestedEvent.data.meta.canonical,ptcBindingValue,'released DSH persists the original nested canonical metadata')
assert(!nestedEvent.data.content.some(block=>block.text?.includes('dsh-houdini/execution-v1')),'current dispatch logs do not duplicate canonical JSON in a plugin wrapper')
const historical={...nestedEvent,data:{...nestedEvent.data,meta:undefined,content:[{type:'text',text:JSON.stringify({
  kind:'dsh-houdini/execution-v1',callId:nestedEvent.data.subCallId,tool:nestedEvent.data.name,value:ptcBindingValue,
})}]}}
assert.deepEqual(executionResult(historical).value,ptcBindingValue,'already stored wrappers remain readable as historical facts')
historical.data.meta={canonical:{...ptcBindingValue,result:{authoritative:'metadata'}}}
assert.equal(executionResult(historical).value.result.authoritative,'metadata','native metadata wins over obsolete display/log copies')
const persisted=validateStoredEvents(session.header,JSON.parse(JSON.stringify(session.snapshotEvents())))
const restored=createFixtureSession(session.id,persisted,session.header)
assert.deepEqual(executionHistory(restored.snapshotEvents()).rows.map(row=>row.value.result.box),[1,2])
const submit=await execute({callId:'job-submit',name:'houdini_job_submit',arguments:{code:'pass'},agent,signal})
assert.equal(submit.isError,false)
assert.deepEqual(submit.meta.canonical,submit.value,'native admission stores the same value as nested dispatch, without invented execution success')
logNative('job-submit','houdini_job_submit',{code:'pass'},submit)
assert.equal(projectExecutionNotice(session.snapshotEvents()),null,'the real terminal producer settles recovery facts without a job_output read')
const historicalCancel={jobId:'a'.repeat(12),status:'cancelled',ok:false,stdout:'',stderr:''}
const cancel={content:[{type:'text',text:'Historical queued cancellation'}],isError:false,
  meta:{canonical:historicalCancel}}
logNative('job-cancel','houdini_job_cancel',{jobId:'a'.repeat(12)},cancel)
assert.equal(projectExecutionNotice(session.snapshotEvents()),null,'real DSH metadata clears the cancelled job from recorded active work')
const nativeList=await execute({callId:'list-native',name:'houdini_ui_list',arguments:{},agent,signal})
assert.equal(nativeList.isError,false,JSON.stringify(nativeList))
logNative('list-native','houdini_ui_list',{},nativeList)
assert.equal(nativeList.value.result.surfaces[0].target,'ui:qt-fixture')
const nestedList=await execute({callId:'list-program',name:'run_code',arguments:{
  code:'return await tools.houdini_ui_list({})',description:'Discover visible UI targets'},agent,signal})
assert.equal(nestedList.isError,false,JSON.stringify(nestedList))
logNative('list-program','run_code',{},nestedList)
assert.equal(listsExecuted,2,'native/nested discovery dispatches only once each')
const listRows=executionHistory(session.snapshotEvents()).rows.filter(row=>row.tool==='houdini_ui_list')
assert.equal(listRows.length,2)
assert(listRows.every(row=>row.value.evidence[0].operation==='ui_list'&&!row.value.images&&!row.value.verbs))
const nativeCapture=await execute({callId:'capture-native',name:'houdini_ui_screenshot',arguments:{target:'ui:qt-fixture'},agent,signal})
assert.equal(nativeCapture.isError,false,JSON.stringify(nativeCapture))
logNative('capture-native','houdini_ui_screenshot',{target:'ui:qt-fixture'},nativeCapture)
assert.equal(nativeCapture.meta.canonical.result.scene_writes,0)
assert.equal(nativeCapture.meta.canonical.result.semantic_status,'unverified')
assert.equal(nativeCapture.meta.canonical.result.target,'ui:qt-fixture')
assert.equal(nativeCapture.meta.canonical.verbs,undefined,'native UI observation has no fake Python ledger')
assert.equal(nativeCapture.content.filter(block=>block.type==='image').length,1)
const nestedCapture=await execute({callId:'capture-program',name:'run_code',arguments:{
  code:'return await tools.houdini_ui_screenshot({target:"ui:qt-fixture"})',description:'Observe visible native UI'},agent,signal})
assert.equal(nestedCapture.isError,false,JSON.stringify(nestedCapture))
logNative('capture-program','run_code',{},nestedCapture)
assert.equal(nestedCapture.additionalContexts.length,1)
assert.equal(nestedCapture.additionalContexts[0].content.filter(block=>block.type==='image').length,1)
assert.equal(capturesExecuted,2,'native/nested persistence cannot repeat a UI request')
assert.equal(executed,2,'UI captures do not execute Python scene operations')
const captureRows=executionHistory(session.snapshotEvents()).rows.filter(row=>row.tool==='houdini_ui_screenshot')
assert.equal(captureRows.length,2)
assert(captureRows.every(row=>row.value.verbs===undefined&&row.value.result.scene_writes===0))
assert(captureRows.every(row=>row.value.requestReceipt.status==='done'&&row.value.imageAttachments.length===1))
assert(captureRows.every(row=>row.value.evidence[0].operation==='ui_capture'&&row.value.outcome.checks.unverified===0),
  'semantic status remains in UI observation facts, not a fabricated Python check')
const captureStored=validateStoredEvents(session.header,JSON.parse(JSON.stringify(session.snapshotEvents())))
assert.deepEqual(executionHistory(createFixtureSession(session.id,captureStored,session.header).snapshotEvents()).rows.filter(row=>row.tool==='houdini_ui_screenshot').map(row=>row.value),captureRows.map(row=>row.value))
assert.equal(projectExecutionNotice(session.snapshotEvents()),null)
console.log('UI captures: real native/PTC registry, image attachments, durable exact facts and one request each passed')
// Optional exact receipts from the isolated HOM caught-failure regression:
// same bytes reach real native and PTC registry paths, with no hand-built
// outcome oracle standing in for the Python producer.
if (outcomeFixtures) {
  for (const [name,receipt] of Object.entries(outcomeFixtures)) {
    bridgeReceipt=receipt
    const callId='outcome-'+name
    const direct=await execute({callId,name:'houdini_exec',arguments:{code:'fixture'},agent,signal})
    assert.equal(direct.isError,false,'caught reads and returned checks do not fail Python execution')
    assert.deepEqual(direct.meta.canonical.outcome,receipt.outcome)
    assert.deepEqual(direct.value.result,receipt.result,'fallback/check result remains available')
    const text=direct.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')
    assert.match(text,name==='caught_read'?/Batch completed; one or more operations raised errors/:/checks failed or contain warnings/)
    assert.doesNotMatch(text,/Executed successfully/)
    logNative(callId,'houdini_exec',{code:'fixture'},direct)
    const ptcId=callId+'-ptc'
    const ptc=await execute({callId:ptcId,name:'run_code',arguments:{code:'return await tools.houdini_exec({code:"fixture"})',description:'Read exact Houdini outcome'},agent,signal})
    assert.equal(ptc.isError,false,JSON.stringify(ptc))
    assert.deepEqual(ptcBindingValue.outcome,receipt.outcome,'PTC code consumes the same wire outcome')
    assert.deepEqual(ptcBindingValue.result,receipt.result)
    logNative(ptcId,'run_code',{},ptc)
    const rows=executionHistory(session.snapshotEvents()).rows.filter(row=>row.value.outcome)
    assert.deepEqual(rows.at(-1).value.outcome,receipt.outcome,'PTC persists the same outcome as native dispatch')
    assert.deepEqual(rows.at(-1).value.result,receipt.result)
  }
  console.log('Exact Houdini receipts: caught read/fallback and failed validation survive native/PTC dispatch')
}
// Use the released middleware, not a hand-written truncator. A display spill
// must never cut the PTC audit JSON in its middle or lose later failure facts.
const spillCtx=await fixtureProjectionContext(new Context())
spillCtx.provide('workingDirectory',{ensure:async()=>process.cwd()})
await spillCtx.plugin(SystemPrompt,{}).await()
const spillRuntime=new ToolsService(spillCtx)
new PtcToolRegistry(spillCtx,{name:RUN_CODE_NAME}).mountRoot()
const spillCopies=[]
const nativeOriginals=new Map()
spillCtx.provide('spillStore',{async saveText(input){
  spillCopies.push(input.content)
  const locator='fixture:retained:'+spillCopies.length
  nativeOriginals.set(locator,input.content)
  return {locator,retrievalHint:'Read the retained fixture',bytes:Buffer.byteLength(input.content)}
}})
applySpillPolicy(spillCtx,{maxInlineTokens:1000})
installHoudiniExecutionLog(spillCtx)
const spillSession=createFixtureSession('dsh03-spill-audit')
const spillAgent={id:spillSession.id,session:spillSession,ctx:spillCtx,model:{current:()=>({provider:'fixture',model:'text'})}}
const largeReceipt={ok:false,stdout:'large process log '.repeat(12000),stderr:'',error:'FINAL_WRITE_FAILED',
  result:{kind:'houdini/node-delivery-v1',nodes:[]},outcome:{batch:'failed',operations:{failed:1}},
  execution:{owner_session:spillSession.id,executor_id:'a'.repeat(32),runtime_id:'b'.repeat(32),sequence:1,observed_at:1,hip_path:'fixture.hip'},
  verbs:[{verb:'tool_package_create',ok:false,error:'FINAL_WRITE_FAILED',summary:{restored:false,package_exists:true}}]}
let spillExecuted=0
registerHoudiniTools(spillCtx,{async exec(){spillExecuted++;return structuredClone(largeReceipt)}})
let immediateSpillValue
spillCtx.provide('ptcRuntime',{language:'typescript',resolve:request=>request,async run(request){
  immediateSpillValue=fixturePtcValue(await request.bindings[0].functions.houdini_exec({code:'fixture'}))
  return {output:[{type:'text',text:JSON.stringify(immediateSpillValue)}]}
}})
spillSession.append('turn/start',{turn:1})
spillSession.append('step/start',{turn:1,step:1})
const spillBatch=await spillRuntime.execute({calls:[{type:'tool-call',id:'large-program',name:'run_code',
  arguments:JSON.stringify({code:'return await tools.houdini_exec({code:"fixture"})',description:'Retain original audit facts'})}],
  agent:spillAgent,signal,log:{turn:1,step:1}})
const spilled=spillBatch.results[0].result
assert.equal(spilled.isError,false,JSON.stringify(spilled))
assert(spillCopies.length>0&&spilled.content[0].text.includes('Full formatted result stored at:'),'the actual model display policy remains active')
assert(!spilled.content[0].text.includes('dsh-houdini/execution-v1'),'audit framing is not model-facing text')
assert.equal(spillExecuted,1,'retention never retries a scene operation')
const durable=spillSession.snapshotEvents().find(e=>e.type==='tool/ptc-dispatch')
const durableValue=durable.data.meta.canonical
assert.equal(durableValue.stdout,undefined,'persistent PTC facts do not duplicate the complete process log')
assert.equal(durableValue.result,undefined,'persistent PTC facts do not duplicate authored bulk results')
assert.equal(durableValue.details.storage,'dsh-spill')
assert.equal(durableValue.details.stored,true)
assert.deepEqual(JSON.parse(nativeOriginals.get(durableValue.details.locator)),largeReceipt,
  'the native original store retains the exact complete receipt after the released display spill policy')
assert.deepEqual({...immediateSpillValue,details:undefined},{...largeReceipt,details:undefined},
  'the immediate PTC binding still consumes the complete structured original')
assert.equal(durableValue.error,'FINAL_WRITE_FAILED')
assert.deepEqual(durableValue.outcome,largeReceipt.outcome)
assert(Buffer.byteLength(JSON.stringify(durableValue))<16000,'canonical facts remain bounded independently of formatted output spill')
assert(durable.data.content.some(block=>block.text?.includes('Full formatted result stored at:')),'the durable display copy actually spills')
const spillStored=validateStoredEvents(spillSession.header,JSON.parse(JSON.stringify(spillSession.snapshotEvents())))
assert.deepEqual(executionHistory(createFixtureSession(spillSession.id,spillStored,spillSession.header).snapshotEvents()).rows[0].value,durableValue)
console.log('DSH 0.3 API: native/nested dispatch, durable replay, bounded canonical facts and exact native original with real display spill, one execution each passed')
