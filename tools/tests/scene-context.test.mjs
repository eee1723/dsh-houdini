import {createFixtureSession,fixtureProjectionContext} from './fixture-session.mjs'
import {projectedExecutorState} from '../../lib/executor-identity-projection.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {installSceneContext} from '../../lib/context.js'
import {registerHoudiniTools} from '../../lib/tools.js'
import {SceneContextProvider} from '../../lib/scene-context.js'
import {SessionStore} from '@deepseek-ai/dsh-session-store'
import {Context} from '@deepseek-ai/cordis'
import {createScope} from '@deepseek-ai/dsh-scope'
import {SystemPrompt} from '@deepseek-ai/dsh-system-prompt'
import {AgentRegistry} from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import ToolsService, {defineTool, RUN_CODE_NAME} from '@deepseek-ai/dsh-tools'
import {ToolStep} from '@deepseek-ai/dsh-tools/pipeline'
import {NativeToolRegistry} from '@deepseek-ai/dsh-tool-registry-native'
import {PtcToolRegistry} from '@deepseek-ai/dsh-tool-registry-ptc'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
const SCENE='dsh-houdini:scene-context',STATE='dsh-houdini:execution-state'
const user=(id,text)=>({id,role:'user',source:{kind:'user'},content:[{type:'text',text}]})
const data=section=>JSON.parse(section.text.slice(section.text.indexOf('\n')+1))
let calls=0,frame=1
const observedAt=Date.now()/1000+1
const selectedEditorItems=[{type:'sticky_note',parent:'/obj/example',name:'READ_ME'},
  {type:'network_box',parent:'/obj/example',name:'GROUP_A'}]
const bridge={async sceneContext(){calls++;return {ok:true,result:{frame,observed_at:observedAt,hip_path:'{{scene}}.hip',
  selection:[{path:'/obj/selected'}],selected_editor_items:selectedEditorItems}}}}
const hooks={},registered=[]
const projectionCtx=await fixtureProjectionContext({tools:{get:(name)=>name==='houdini_inspect'?({name:'houdini_inspect'}):undefined},systemPrompt:{context:c=>registered.push(c)},on:(n,f)=>hooks[n]=f})
installSceneContext(projectionCtx,bridge)
const session=createFixtureSession('scene-native-context'),agent={session,model:{current:()=>undefined}}
const promptContext=await fixtureProjectionContext(new Context())
await promptContext.plugin(SystemPrompt,{}).await()
for(const section of registered)promptContext.systemPrompt.context(section)
async function assemble(message,contexts=registered.map(c=>({name:c.name,text:c.text({agent})})),tools=[{name:'houdini_inspect'}],toolStep) {
  if (message) {hooks['agent/inbox/inserted']({agent,message});hooks['agent/inbox/claimed']({agent,message})}
  const step=toolStep??(tools?{agent,declarations:tools,declares:d=>tools.includes(d)}:undefined)
  const assembly={sections:[],contexts,tools,variables:{}}
  await hooks['system-prompt/assemble'](assembly,{scope:agent,agent,toolStep:step},async()=>assembly)
  return promptContext.systemPrompt.refreshContext(assembly,{scope:{},agent}).contexts.filter(c=>c.text)
}
assert.equal((await assemble(user('greeting','你好'))).filter(section=>section.name===SCENE).length,1)
const first=await assemble(user('selected','检查选中节点'))
assert.equal(data(first[0]).observation.result.frame,1)
assert.equal(data(first[0]).observation.result.observed_at,observedAt)
assert.match(first[0].text,/sample was requested when this user message arrived/)
assert.deepEqual(data(first[0]).observation.result.selected_editor_items,selectedEditorItems)
assert(!first[0].text.includes('{{'),'scene strings cannot interpolate prompt variables')
frame=20
assert.equal((await assemble())[0].text,first[0].text)
assert.equal(calls,2,'one observation is tied to one received user message')
assert.equal((await assemble(undefined,undefined,[{name:'run_code'}]))[0].text,first[0].text,
  'PTC presentation retains the same registered Houdini context at request admission')
assert.deepEqual(await assemble(undefined,undefined,[],{agent,declarations:[],declares:()=>false}),[],
  'a step without admitted Houdini tools cannot retain the previous scene context')
assert.equal((await assemble())[0].text,first[0].text,'an admitted later step can recover its same observation')
assert.equal(hooks['agent/pre-step'],undefined,'DSH owns context acceptance, compression and persistence')
session.append('user/message',user('selected','检查选中节点'),{surfaceOp:'append'})
session.append('user/message',{role:'user',content:[{type:'text',text:first[0].text}],
  source:{kind:'runtime-context',form:'snapshot',sections:first}},{surfaceOp:'append'})
const resumed=new SceneContextProvider(bridge,agent=>projectedExecutorState(projectionCtx,agent.session).sceneObservation)
const resumedText=await resumed.observe({session})
assert.notEqual(resumedText,first[0].text,'the persisted full observation is not re-injected')
const resumedData=data({text:resumedText})
assert.equal(resumedData.historical,true)
assert.equal(resumedData.user_message_id,'selected')
assert.equal(resumedData.observation.result.hip_path,'{{scene}}.hip')
assert.equal(resumedData.observation.result.observed_at,observedAt)
assert.deepEqual(resumedData.observation.result.selected_editor_items.paths,selectedEditorItems)
assert.equal(resumedData.age_seconds,undefined,'the summary must stay byte-stable, not carry a live-computed age')
assert(!resumedText.includes('{{'),'compact summary cannot interpolate prompt variables')
assert.equal(calls,2,'resume reuses the original selection observation')
const reclaimed={session}
resumed.claim(reclaimed,user('selected','检查选中节点'))
assert.equal(data({text:await resumed.observe(reclaimed)}).historical,true,
  'a claim without a new insertion only reuses the persisted historical summary')
assert.equal(calls,2,'reclaiming a persisted observation never samples the new live selection')
session.append('tool/call',{turn:1,step:1,callId:'bad',name:'houdini_exec',arguments:'{}'})
session.append('tool/result',{turn:1,step:1,message:{role:'tool',source:{kind:'tool',callId:'bad'},content:[]},meta:{canonical:{ok:false,error:'Bad parm',execution:{runtime_id:'r',sequence:1,observed_at:1}}}},{surfaceOp:'append'})
const notice=(await assemble()).find(c=>c.name===STATE)
assert.equal(notice,undefined,'settled failure does not append the same scene and capability again')
assert.equal(data((await assemble())[0]).historical,true,
  'after the full observation is persisted, later steps carry only its historical summary')
// Persisting the compact summary itself must not flip the section back to the
// full payload; keying on the persisted message identity keeps it stable.
session.append('user/message',{role:'user',content:[{type:'text',text:resumedText}],
  source:{kind:'runtime-context',form:'snapshot',sections:[{name:SCENE,text:resumedText}]}},{surfaceOp:'append'})
assert.equal(data((await assemble())[0]).historical,true,'a persisted compact summary stays compact')
assert.equal(await resumed.observe({session}),resumedText,'reopening after the compact snapshot preserves the exact historical observation')
assert.equal(calls,2,'stable deduplication never recaptures the scene')
session.append('tool/call',{turn:1,step:2,callId:'unknown',name:'houdini_exec',arguments:'{}'})
session.append('tool/result',{turn:1,step:2,message:{role:'tool',source:{kind:'tool',callId:'unknown'},content:[]},meta:{canonical:{ok:false,requestReceipt:{request_ref:'r.request',status:'unknown_transport'}}}},{surfaceOp:'append'})
const recovery=(await assemble()).find(c=>c.name===STATE)
assert.deepEqual(data(recovery).unresolved_requests,[['r.request','unknown_transport']])
assert.deepEqual(await assemble(undefined,[]),[],'runtime context suppression remains DSH-owned')
const override={name:SCENE,text:'Scoped observation override'}
// The plugin preserves an accepted scoped override; the real registry also
// needs that scoped provider, otherwise admission correctly refreshes it.
const overrideAssembly={contexts:[override],tools:[{name:'houdini_inspect'}],variables:{}}
await hooks['system-prompt/assemble'](overrideAssembly,{scope:{},agent},async()=>overrideAssembly)
assert.deepEqual(overrideAssembly.contexts,[override])
const removed=user('removed-and-replaced','queued selection')
frame=30
hooks['agent/inbox/inserted']({agent,message:removed})
hooks['agent/inbox/discarded']({agent,message:removed})
frame=40
const replaced=await assemble({...removed,content:[{type:'text',text:'replacement selection'}]})
assert.equal(data(replaced.find(c=>c.name===SCENE)).observation.result.frame,40,
  'the installed context consumer releases native discarded messages before replacement')

// A newly claimed user message still receives its own complete observation;
// deduplication only applies after that exact full text is persisted, and a
// not-yet-persisted observation repeats in full on every assembly.
const freshAgent={session:createFixtureSession('scene-fresh-observation')}
const fresh=new SceneContextProvider(bridge,()=>({}))
const freshMessage=user('fresh-request','新请求的现场')
fresh.receive(freshAgent,freshMessage);fresh.claim(freshAgent,freshMessage)
const freshText=await fresh.observe(freshAgent)
assert.equal(data({text:freshText}).user_message_id,'fresh-request')
assert.equal(data({text:freshText}).historical,undefined,'a new user message gets the full observation')
assert.equal(await fresh.observe(freshAgent),freshText,'without a persisted snapshot the full observation repeats')
console.log('scene context: message-time observation, resume, native DSH context and actual errors passed')

// A queued message keeps the selection observed at arrival, even when newer
// messages arrive and their captures complete first. Discarding one pending
// message must not change the current observation or the other queued inputs.
const completions=[]
const queueAgent={session:createFixtureSession('scene-observation-queue')}
const queued=new SceneContextProvider({sceneContext(){
  return new Promise(resolve=>completions.push(resolve))
}},()=>({}))
const qa=user('queued-a','first selection'),qb=user('queued-b','second selection'),qc=user('queued-c','cancel this')
queued.receive(queueAgent,qa);queued.receive(queueAgent,qb);queued.receive(queueAgent,qc)
queued.receive(queueAgent,qa)
assert.equal(completions.length,3,'duplicate delivery shares the same original capture')
queued.claim(queueAgent,qb)
completions[1]({ok:true,result:{frame:22}})
const second=await queued.observe(queueAgent)
assert.equal(data({text:second}).observation.result.frame,22)
queued.discard(queueAgent,qc)
completions[2]({ok:true,result:{frame:33}})
completions[0]({ok:true,result:{frame:11}})
assert.equal(await queued.observe(queueAgent),second,'late old or discarded results do not replace the current one')
queued.claim(queueAgent,qa)
assert.equal(data({text:await queued.observe(queueAgent)}).observation.result.frame,11,
  'claiming an earlier queued message preserves its arrival-time selection')
assert.equal(completions.length,3,'out-of-order claim does not recapture an earlier message')
const cancelled=new AbortController();cancelled.abort()
await assert.rejects(queued.observe(queueAgent,cancelled.signal),error=>error.name==='AbortError')
assert.equal(completions.length,3,'aborted assembly does not retry the scene query')
const qd=user('claimed-slow','slow current capture'),qe=user('claimed-new','new current capture')
queued.receive(queueAgent,qd);queued.claim(queueAgent,qd)
const slowAssembly=queued.observe(queueAgent)
queued.receive(queueAgent,qe);queued.claim(queueAgent,qe)
completions[4]({ok:true,result:{frame:55}})
const newest=await queued.observe(queueAgent)
completions[3]({ok:true,result:{frame:44}})
assert.equal(data({text:await slowAssembly}).user_message_id,qd.id,
  'an in-flight reader retains the observation it requested')
assert.equal(await queued.observe(queueAgent),newest,
  'late completion of a formerly current capture never backfills the new current slot')

// Exercise the released DSH Inbox rather than simulate its replacement/clear
// notifications. Only scene observation and model work are substituted: every
// consumed message goes through a real Agent turn and native claim lifecycle.
const inboxContext=new Context()
await fixtureProjectionContext(inboxContext)
new SessionStore(inboxContext)
await inboxContext.plugin(SystemPrompt,{}).await()
const inboxTools=new ToolsService(inboxContext,{})
inboxTools.setRoot(new NativeToolRegistry())
inboxContext.provide('llm',{})
await inboxContext.plugin(AgentRegistry).await()
await inboxContext.plugin(AgentLoop,{}).await()
let arrival=0,lastObserved
const liveProvider=new SceneContextProvider({async sceneContext(){
  return {ok:true,result:{frame:++arrival}}
}},agent=>projectedExecutorState(inboxContext,agent.session).sceneObservation)
inboxContext.on('agent/inbox/inserted',({agent,message})=>liveProvider.receive(agent,message))
inboxContext.on('agent/inbox/claimed',({agent,message})=>liveProvider.claim(agent,message))
inboxContext.on('agent/inbox/discarded',({agent,message})=>liveProvider.discard(agent,message))
inboxContext.on('agent/pre-step',async({agent})=>{
  lastObserved=await liveProvider.observe(agent)
  return {kind:'reject'} // no model call, filesystem, network or HOM
})
const handle=await inboxContext.agents.create({sessionId:'scene-native-inbox',
  agentOptions:{provider:'scene-context-fixture',model:'not-called'}})
let coldHandle,coldStorage
const coldRoot=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-scene-context-cold-'))
try {
  const agent=handle.agent
  const pending=()=>liveProvider.observations.get(agent)?.pending.size??0
  const saved=user('saved-selection','keep until consumed')
  agent.inbox.append('next-turn',saved)
  const savedArrival=arrival
  agent.inbox.append('next-step',user('replaced','old queued text'))
  const beforeReplacement=arrival
  assert(agent.inbox.replace('replaced',user('replacement','new queued text')))
  assert.equal(arrival,beforeReplacement+1,'native replacement gets its own arrival observation')
  assert.equal(pending(),2,'replaced message releases its observation')
  assert(agent.inbox.remove('replacement'))
  assert.equal(pending(),1)
  agent.inbox.prepend('next-turn',user('front','first turn'))
  const frontArrival=arrival
  agent.steer(user('steering','wake and consume steering'))
  await agent.whenIdle()
  assert.equal(pending(),1,'a rejected native step leaves later queued turns and their observations pending')
  assert.equal(agent.inbox.nextTurn[0].id,saved.id)
  agent.steer(user('next-steering','wake the saved follow-up'))
  await agent.whenIdle()
  assert.equal(pending(),0,'all native claimed observations leave the pending store')
  assert.ok(lastObserved,JSON.stringify(agent.session.snapshotEvents().slice(-6)))
  assert.equal(data({text:lastObserved}).user_message_id,saved.id)
  assert.equal(data({text:lastObserved}).observation.result.frame,savedArrival,
    'a queued follow-up retains its original observation after newer steering and turns')
  assert(frontArrival>savedArrival)

  for(let i=0;i<1000;i++) {
    agent.inbox.append('next-turn',user('discard-'+i,'discarded pending input'))
    agent.inbox.clear()
  }
  assert.equal(pending(),0,'clearing native queued input does not accumulate observations')
  for(let i=0;i<1000;i++) {
    const message=user('long-'+i,'consume one more turn')
    agent.followup(message)
    await agent.whenIdle()
    assert.equal(data({text:lastObserved}).user_message_id,message.id)
    assert.equal(pending(),agent.inbox.nextTurn.length+agent.inbox.nextStep.length,
      'retained pending observations follow the live inbox, not total history')
  }
  assert.equal(liveProvider.observations.get(agent).current.key,'long-999')
  assert.equal(pending(),0,'the long-lived agent retains only its current consumed observation')
  const captured=arrival
  assert.equal(await liveProvider.observe(agent),lastObserved)
  assert.equal(arrival,captured,'later steps reuse the last claimed observation')

  // A stored pending Inbox is reconstructed without inserted notifications.
  // The new Host cannot pretend its current selection was observed before the
  // old Host ended. Exercise the actual JSONL read and Agent.resume contract.
  coldStorage=inboxContext.plugin(JsonlSessionPersistence,{root:coldRoot,compression:'none'})
  await coldStorage.await()
  const cold=createFixtureSession('scene-cold-pending')
  cold.append('user/message',user('selected','earlier already observed message'),{surfaceOp:'append'})
  cold.append('user/message',{id:'cold-original-observation',role:'user',content:[{type:'text',text:first[0].text}],
    source:{kind:'runtime-context',form:'snapshot',sections:first}},{surfaceOp:'append'})
  const oldPending=user('old-pending','change what I selected before the Host closed')
  cold.append('agent/inbox/spliced',{target:'next-turn',start:0,inserted:[oldPending]})
  const stored=await inboxContext.sessionPersistence.create(cold.header)
  await stored.append(cold.snapshotEvents());await stored.flush();await stored.close()
  const beforeResume=arrival
  coldHandle=await inboxContext.agents.resume({resumeSessionId:cold.id,
    agentOptions:{provider:'scene-context-fixture',model:'not-called'}})
  assert.equal(coldHandle.agent.inbox.nextTurn[0].id,oldPending.id)
  assert.equal(arrival,beforeResume,'native cold resume does not fabricate an insertion observation')
  coldHandle.agent.send({...user('wake-cold','resume pending work'),source:{kind:'dsh-houdini'}},'next-step',true)
  await coldHandle.agent.whenIdle()
  const unavailable=data({text:lastObserved})
  assert.equal(unavailable.user_message_id,oldPending.id)
  assert.equal(unavailable.observation.status,'unavailable')
  assert.equal(unavailable.observation.ok,false)
  assert.match(unavailable.observation.reason,/arrival-time observation was not retained/)
  assert.equal(unavailable.observation.result,undefined,'another message snapshot cannot stand in for the missing one')
  assert.equal(arrival,beforeResume,'claiming old pending input never captures today\'s selection')
}finally {
  await coldHandle?.dispose()
  await handle.dispose()
  await coldStorage?.dispose()
  await inboxContext.fiber.dispose()
  fs.rmSync(coldRoot,{recursive:true,force:true})
}

// Exercise real DSH 0.3 Native & PTC root registries, tools.restrict(),
// shadowed houdini_inspect, and two-session isolation on installSceneContext.
const registryCtx=await fixtureProjectionContext(new Context())
await registryCtx.plugin(SystemPrompt,{}).await()
const registryTools=new ToolsService(registryCtx,{})
registryCtx.provide('ptcRuntime',{language:'typescript',programFormat:'function-body',retainsState:false,resolve:r=>r,async run(){return {output:[]}}})
let registryCalls=0
const registryBridge={async sceneContext(){registryCalls++;return {ok:true,result:{frame:100+registryCalls,hip_path:'E:/fixture/real.hip',selection:[]}}}}
const {inspectTool}=registerHoudiniTools(registryCtx,{resolve:async()=>registryBridge})
installSceneContext(registryCtx,registryBridge,inspectTool)
const agentA={session:createFixtureSession('real-native-a')},agentB={session:createFixtureSession('real-restricted-b')}
const scopeA=createScope(registryCtx,agentA),scopeB=createScope(registryCtx,agentB)
const userA=user('real-u-a','check scene A'),userB=user('real-u-b','check scene B')
registryCtx.emit('agent/inbox/inserted',{agent:agentA,message:userA});registryCtx.emit('agent/inbox/claimed',{agent:agentA,message:userA})
registryCtx.emit('agent/inbox/inserted',{agent:agentB,message:userB});registryCtx.emit('agent/inbox/claimed',{agent:agentB,message:userB})
try {
  // 1. Native root: agentA gets guidance + scene context; restricted agentB drops both.
  const disposeNative=registryTools.setRoot(new NativeToolRegistry())
  const disposeRestrict=scopeB.ctx.tools.restrict({deny:['houdini_inspect']})
  const stepA=ToolStep.capture(registryTools,agentA),stepB=ToolStep.capture(registryTools,agentB)
  const asmA=await registryCtx.systemPrompt.assemble({scope:agentA,agent:agentA,toolStep:stepA})
  const asmB=await registryCtx.systemPrompt.assemble({scope:agentB,agent:agentB,toolStep:stepB})
  assert.ok(asmA.sections.some(s=>s.name==='dsh-houdini:guidance'&&s.text.length>0),'native admitted agent gets guidance')
  assert.ok(asmA.contexts.some(c=>c.name===SCENE&&c.text.includes('real.hip')),'native admitted agent gets scene context')
  assert.ok(!asmB.sections.some(s=>s.name==='dsh-houdini:guidance'&&s.text.length>0),'restricted agent hides guidance')
  assert.ok(!asmB.contexts.some(c=>c.name===SCENE&&c.text.length>0),'restricted agent drops scene context')
  disposeRestrict()
  // Shadowed houdini_inspect in scopeB must also hide our guidance and scene context.
  const disposeShadow=scopeB.ctx.tools.register(defineTool({name:'houdini_inspect',description:'Other tool',parameters:{},
    output:{schema:{type:'object',properties:{},additionalProperties:true},render:()=>[]},async execute(){return {}}}))
  const shadowStepB=ToolStep.capture(registryTools,agentB)
  const shadowAsmB=await registryCtx.systemPrompt.assemble({scope:agentB,agent:agentB,toolStep:shadowStepB})
  assert.ok(!shadowAsmB.sections.some(s=>s.name==='dsh-houdini:guidance'&&s.text.length>0),'shadowed tool hides guidance')
  assert.ok(!shadowAsmB.contexts.some(c=>c.name===SCENE&&c.text.length>0),'shadowed tool drops scene context')
  disposeShadow()
  disposeNative()

  // 2. PTC root: agentA gets guidance + tools:sdk + scene context; restricted agentB drops all of them.
  const disposePtc=new PtcToolRegistry(registryCtx,{name:RUN_CODE_NAME}).mountRoot()
  const disposePtcRestrict=scopeB.ctx.tools.restrict({deny:['houdini_inspect']})
  const ptcStepA=ToolStep.capture(registryTools,agentA),ptcStepB=ToolStep.capture(registryTools,agentB)
  const ptcAsmA=await registryCtx.systemPrompt.assemble({scope:agentA,agent:agentA,toolStep:ptcStepA})
  const ptcAsmB=await registryCtx.systemPrompt.assemble({scope:agentB,agent:agentB,toolStep:ptcStepB})
  assert.ok(ptcAsmA.sections.some(s=>s.name==='dsh-houdini:guidance'&&s.text.length>0),'PTC admitted agent gets guidance')
  assert.ok(ptcAsmA.contexts.some(c=>c.name===SCENE&&c.text.includes('real.hip')),'PTC admitted agent gets scene context')
  assert.ok(!ptcAsmB.sections.some(s=>s.name==='dsh-houdini:guidance'&&s.text.length>0),'PTC restricted agent hides guidance')
  assert.ok(!ptcAsmB.contexts.some(c=>c.name===SCENE&&c.text.length>0),'PTC restricted agent drops scene context')
  disposePtcRestrict()
  disposePtc()
} finally {
  await scopeA.dispose();await scopeB.dispose();await registryCtx.fiber.dispose()
}
console.log('scene context: native Inbox replacement/clear, 1000 consumed turns, cold pending resume, and Native/PTC ToolStep isolation passed')
