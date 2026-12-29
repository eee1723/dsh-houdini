import {createFixtureSession,fixtureProjectionContext,fixturePtcValue} from './fixture-session.mjs'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {retainResult,readResultDetail} from '../../lib/result-details.js';
import {registerHoudiniTools} from '../../lib/tools.js';
import {normalizeTraceSteps} from '../normalized-trace-steps.mjs';
import {expandArchivedExecution} from '../trace-session-lib.mjs';
import {readResource} from '../../lib/tool-query.js';
import {HoudiniToolRuntime} from '../../lib/tool-runtime.js';
import {LIVE_JOB_KIND,LIVE_JOB_RESULT,recordHoudiniJobExecution} from '../../lib/dsh-adapter.js';
import {Context} from '@deepseek-ai/cordis';
import LocalSpillStore from '@deepseek-ai/dsh-spill-local';
import {execPresentationMeta,renderExec} from '../../lib/tool-output.js';
import {MAX_PRESENTATION_BYTES} from '../../lib/result-policy.js';
import {createHash} from 'node:crypto';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import {ToolsService,defineTool,RUN_CODE_NAME} from '@deepseek-ai/dsh-tools';
import {NativeToolRegistry} from '@deepseek-ai/dsh-tool-registry-native';
import {PtcToolRegistry} from '@deepseek-ai/dsh-tool-registry-ptc';
import {execOutputSchema} from '../../lib/tool-output.js';

// Use retention's native async resolver: Windows short names can survive realpathSync.
const dir=await fs.promises.realpath(fs.mkdtempSync(path.join(os.tmpdir(),'dsh-result-details-')));
try {
  const code='string source = "完整原始源码";\n'.repeat(2000);
  const raw={ok:true,stdout:'useful diagnostic',stderr:'',
    execution:{runtime_id:'runtime',sequence:1,observed_at:1,impact:{attempted:false,nodes:[]}},
    transaction:{status:'committed',nodes:[{identity:1,path:'/obj/a',exists:true}]},
    verbs:[{verb:'set_parms',ok:true,check_status:'passed',args:['/obj/a',{snippet:code}],kwargs:{},result:{ok:true,set:{snippet:code}},ms:1}],
    result:{payload:'原始结果'.repeat(5000)}};
  const definitions=new Map();let executions=0;
  registerHoudiniTools({tools:{register:d=>definitions.set(d.name,d)}},
    {async exec(){executions++;return raw;},async hipDir(){return dir;}});
  const context={agent:{id:'agent',session:{header:{cwd:dir}}},callId:'call'};
  const exec=definitions.get('houdini_exec'),query=definitions.get('houdini_resource');
  const before=JSON.stringify(raw);
  const readonlyWorkspace=path.join(dir,'readonly-workspace');fs.mkdirSync(readonlyWorkspace);
  const readonlyContext={...context,agent:{...context.agent,session:{header:{cwd:readonlyWorkspace}}}};
  const readonlyRuntime=new HoudiniToolRuntime({get:name=>name==='sandboxPolicy'?{
    resolve:({session})=>{assert.equal(session,readonlyContext.agent.session);return {mode:'read-only'};},
  }:undefined},{});
  for(const result of [await readonlyRuntime.result(raw,readonlyContext,{}),await readonlyRuntime.retain(raw,readonlyContext)]) {
    assert.equal(result.ok,true,'archive policy never changes the successful operation outcome');
    assert.equal(result.details.stored,false);assert.match(result.details.error,/read-only/);
    const {details,...original}=result;assert.deepEqual(original,raw,'the complete original receipt survives read-only archival');
    assert(Buffer.byteLength(exec.output.render({},result)[0].text)<=MAX_PRESENTATION_BYTES,
      'read-only archival cannot turn complete current return values into unbounded client text');
    assert(Buffer.byteLength(JSON.stringify(execPresentationMeta(result).canonical))<=MAX_PRESENTATION_BYTES);
  }
  assert.deepEqual(fs.readdirSync(readonlyWorkspace),[],'read-only result presentation creates no project files or directories');
  const value=await exec.execute({code:'set_parms(...)'},context);
  assert.equal(value.details.stored,true);
  assert.equal(path.relative(dir,value.details.path),path.join('dsh-artifacts','results',value.details.sha256+'.json'));
  const concurrentOriginal={ok:true,stdout:'',stderr:'',result:{payload:'x'.repeat(4*1024*1024)}};
  const concurrent=await Promise.all(Array.from({length:4},()=>retainResult(concurrentOriginal,dir)));
  assert(concurrent.every(row=>row.details.stored&&row.details.path===concurrent[0].details.path),
    'concurrent identical results share one complete archive');
  assert.deepEqual(fs.readdirSync(path.dirname(value.details.path)).sort(),
    [path.basename(value.details.path),path.basename(concurrent[0].details.path)].sort(),
    'successful publication leaves only the two content-addressed files');
  const copyWorkspace=path.join(dir,'without-hard-links');fs.mkdirSync(copyWorkspace);
  const actualLink=fs.promises.link;
  try {
    fs.promises.link=async()=>{throw Object.assign(Error('Hard links unavailable'),{code:'ENOTSUP'})};
    const first=await retainResult(raw,copyWorkspace),second=await retainResult(raw,copyWorkspace);
    assert.equal(first.details.stored,true);
    assert.equal(second.details.path,first.details.path);
    assert.equal(path.relative(copyWorkspace,first.details.path),path.relative(dir,value.details.path));
    assert.deepEqual(JSON.parse(fs.readFileSync(first.details.path,'utf8')),raw);
    fs.writeFileSync(first.details.path,'already present');
    assert.equal((await retainResult(raw,copyWorkspace)).details.stored,false);
    assert.equal(fs.readFileSync(first.details.path,'utf8'),'already present');
  } finally {fs.promises.link=actualLink}
  const legacy=path.join(dir,'.dsh-houdini-results',value.details.sha256+'.json');
  fs.mkdirSync(path.dirname(legacy));fs.copyFileSync(value.details.path,legacy);
  assert.equal((await readResultDetail(dir,value.details.sha256,'/result/payload',0,16000,legacy)).result.text,
    JSON.stringify(raw.result.payload,null,2).slice(0,16000),'recorded legacy paths remain readable');
  const redirected=path.join(dir,'redirected'),outside=path.join(dir,'outside');
  fs.mkdirSync(redirected);fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(redirected,'dsh-artifacts'),process.platform==='win32'?'junction':'dir');
  assert.equal((await retainResult(raw,redirected)).details.stored,false);
  assert.deepEqual(fs.readdirSync(outside),[],'reject a redirected artifact root before creating children');
  fs.unlinkSync(path.join(redirected,'dsh-artifacts'));
  assert.deepEqual(JSON.parse(fs.readFileSync(value.details.path,'utf8')),raw);
  const compact=exec.output.render({},value)[0].text;
  const original=exec.output.render({},raw)[0].text;
  assert.ok(compact.length<before.length*0.25,[compact.length,before.length]);
  assert.ok(compact.includes('useful diagnostic') && compact.includes('result-details'));
  const meta=exec.output.presentationMeta({},value);
  assert.deepEqual(expandArchivedExecution(meta.canonical).verbs,raw.verbs,'durable audit expands full args/results from the same archive');
  assert.equal(meta.canonical.result,undefined,'the persistent browser projection does not duplicate the authored bulk');
  assert(meta.canonical.verbs[0].result===undefined);
  assert.equal(JSON.stringify(raw),before,'projection and retention do not mutate the original envelope');
  const selected=await query.execute({kind:'result',ref:value.details.sha256,
    select:['/ok','/result/payload','/not-present','/stdout'],limit:500},context);
  assert.equal(selected.result.format,'json_selection');
  assert.deepEqual(selected.result.items[0],{pointer:'/ok',status:'available',value:true});
  assert.equal(selected.result.items[1].status,'requires_pagination');
  assert.equal(selected.result.items[2].status,'missing');
  assert.equal(selected.result.items[3].value,raw.stdout);
  assert.equal(executions,1,'multi-field detail reads never execute Houdini again');
  await assert.rejects(async()=>query.execute({kind:'result',ref:value.details.sha256,select:['/ok'],pointer:'/result'},context),/cannot be combined/);
  let collected='',offset=0;
  do {
    const page=await query.execute({kind:"result",ref:value.details.sha256,pointer:'/result/payload',offset,limit:16000},context);
    collected+=page.result.text;
    offset=page.result.next_offset;
  }while(offset!==null);
  assert.equal(JSON.parse(collected),raw.result.payload);
  assert.equal(executions,1,'detail retrieval never repeats HOM or scene edits');
  const catalog=Array.from({length:1100},(_,i)=>({name:'parameter_'+i,menu:[{token:'x',label:'X'}]}));
  const catalogEnvelope=await retainResult({ok:true,stdout:'',stderr:'',verbs:[{verb:'list_parms',ok:true,result:catalog}]},dir);
  const leaf=await readResultDetail(dir,catalogEnvelope.details.sha256,'/verbs/0/result/1099/menu/0/token');
  assert.equal(JSON.parse(leaf.result.text),'x','large typed catalogs remain addressable below the array item');
  await assert.rejects(readResultDetail(dir,'../escape'),/SHA-256/);
  await assert.rejects(readResultDetail(dir,value.details.sha256,'/missing'),/not found/);
  await assert.rejects(readResultDetail(dir,value.details.sha256,'/__proto__'),/not found/);
  await assert.rejects(readResultDetail(dir,value.details.sha256,'',0,16001),/1..16000/);
  const warning={...raw,checks:[{verb:'test_controls',status:'unverified'}],
    evidence:[{ledgerIndex:1,verb:'test_controls',ok:false,restored:false,unsupported:['external solver'],reason:'restore failed',details:code}],
    result:{ok:false,warnings:['important warning'],details:code},
    rollback:{supported:true,applied:false,error:'rollback failure'},
    imageAttachments:[{from:'source',error:'relay failed'}],advisory:'ownership boundary'};
  const warningText=exec.output.render({},await retainResult(warning,dir))[0].text;
  for(const text of ['restore failed','external solver','important warning','rollback failure','relay failed','ownership boundary'])assert.ok(warningText.includes(text),text);
  const missing=await retainResult(raw,path.join(dir,'missing-workspace'));
  assert.equal(missing.details.stored,false);
  assert(Buffer.byteLength(exec.output.render({},missing)[0].text)<=MAX_PRESENTATION_BYTES,'retention failure keeps display bounded');
  const noWorkspace=await retainResult(raw,null);
  assert.equal(noWorkspace.details.stored,false);assert.deepEqual(noWorkspace.result,raw.result);
  const events=[{seq:1,type:'tool/call',data:{callId:'c',name:'houdini_exec',arguments:{code:'set_parms(...)'}}},
    {seq:2,type:'tool/result',data:{meta,message:{source:{callId:'c'},content:[{type:'tool_result',content:[{type:'text',text:compact}]}]}}}];
  const step=normalizeTraceSteps(events).steps[0];
  assert.equal(step.verbs[0].args,JSON.stringify(raw.verbs[0].args));
  assert.deepEqual(step.verbs[0].result,raw.verbs[0].result);
  assert.equal(step.resultText.length,compact.length,'cost counts actual model text, not expanded audit metadata');
  const moved=path.join(dir,'save-as');fs.mkdirSync(moved);
  const args={kind:'result',ref:value.details.sha256,pointer:'/result/payload',limit:16000};
  const native=events;
  const nested=[
    {type:'tool/ptc-dispatch-start',data:{subCallId:'nested',name:'houdini_exec'}},
    {type:'tool/ptc-dispatch',data:{subCallId:'nested',name:'houdini_exec',content:[{type:'text',text:JSON.stringify({
      kind:'dsh-houdini/execution-v1',callId:'nested',tool:'houdini_exec',value,
    })}]}},
  ];
  const nativeRead={job:{kind:LIVE_JOB_KIND,id:'houdini-live-details'},text:JSON.stringify({kind:LIVE_JOB_RESULT,job_id:'houdini-live-details',value})};
  const nativeJob=[{type:'tool/call',data:{callId:'job-read',name:'job_output'}},
    {type:'tool/result',data:{message:{source:{callId:'job-read'},content:[{type:'text',text:'[output truncated]'}]},meta:{canonical:nativeRead}}}];
  const nestedJob=[{type:'tool/ptc-dispatch-start',data:{subCallId:'nested-job',name:'job_output'}},
    {type:'tool/ptc-dispatch',data:{subCallId:'nested-job',name:'job_output',content:[{type:'text',text:JSON.stringify({
      kind:'dsh-houdini/execution-v1',callId:'nested-job',tool:'job_output',value:nativeRead})}]}}];
  const metadataJob=structuredClone(nestedJob);metadataJob[1].data.meta={canonical:nativeRead};metadataJob[1].data.content=[{type:'text',text:'[output truncated]'}];
  for(const history of [native,nested,nativeJob,nestedJob,metadataJob]) {
    const context={agent:{session:{header:{cwd:moved},snapshotEvents:()=>structuredClone(history)}}};
    const page=await readResource(args,context);
    assert.equal(page.result.text,JSON.stringify(raw.result.payload,null,2).slice(0,16000),
      'native and nested execution/job results survive a saved-project directory change');
  }
  const laterUnretained=[...native,{type:'tool/call',data:{callId:'later',name:'houdini_exec'}},
    {type:'tool/result',data:{message:{source:{callId:'later'}},meta:{canonical:noWorkspace}}}];
  const preserved=await readResource(args,{agent:{session:{header:{cwd:moved},snapshotEvents:()=>laterUnretained}}});
  assert.equal(preserved.result.text,JSON.stringify(raw.result.payload,null,2).slice(0,16000),
    'a later retention failure does not hide the stored original for the same hash');
  const alsoSpilled=await retainResult(raw,null,undefined,async content=>({
    locator:'store:original',bytes:Buffer.byteLength(content),retrievalHint:'Use the native reader.'}));
  const spilledEvents=[{type:'tool/call',data:{callId:'spill',name:'houdini_exec'}},
    {type:'tool/result',data:{message:{source:{callId:'spill'}},meta:{canonical:alsoSpilled}}}];
  for(const history of [[...native,...spilledEvents],[...spilledEvents,...native]]) {
    const ctx={agent:{session:{header:{cwd:moved},snapshotEvents:()=>history}}};
    assert.equal((await readResource(args,ctx)).result.text,preserved.result.text,'a readable archive supports JSON paging in either order');
    await assert.rejects(readResource({...args,pointer:'/missing'},ctx),/field not found/);
  }
  const archiveAbsent=structuredClone(native);
  archiveAbsent[1].data.meta.canonical.details.path=path.join(moved,path.basename(value.details.path));
  const mixedContext={agent:{session:{header:{cwd:moved},snapshotEvents:()=>[...archiveAbsent,...spilledEvents]}}};
  assert.equal((await readResource(args,mixedContext)).result.locator,alsoSpilled.details.locator,
    'a missing archive exposes the other recorded backend without trying to open its locator');
  fs.writeFileSync(archiveAbsent[1].data.meta.canonical.details.path,'corrupted');
  await assert.rejects(readResource(args,mixedContext),/hash mismatch/,'corruption remains an explicit failure');
  const generic=structuredClone(nativeJob);generic[1].data.meta.canonical.job.kind='bash';
  // Real checker archives use builder/check names and live inside the original
  // run, not the Host's content-addressed results directory. Both run and read
  // expose them, including failed checks and in-progress worker observations.
  const isolatedFile=path.join(dir,'executions','builder.json'),checkFile=path.join(dir,'executions','check-mechanical.json');
  fs.mkdirSync(path.dirname(isolatedFile));fs.copyFileSync(value.details.path,isolatedFile);fs.copyFileSync(value.details.path,checkFile);
  const execution={ok:false,details:{...value.details,path:isolatedFile}};
  const checkExecution={ok:false,details:{...value.details,path:checkFile}};
  const isolatedValues=[
    {kind:'isolated-houdini',run_directory:dir,ok:true,report:{result:{builder:execution}}},
    {kind:'isolated-houdini',run_directory:dir,report:{ok:false,result:{checks:[{id:'mechanical',execution:checkExecution}]}}},
    {kind:'isolated-houdini',run_directory:dir,report:{finished:false},progress:{builder:execution}},
    {kind:'isolated-houdini-report-selection',run_directory:dir,
      execution_references:[{archive:'builder.json',details:execution.details}]},
    {kind:'isolated-houdini-report-page',run_directory:dir,
      execution_references:[{archive:'check-mechanical.json',details:checkExecution.details}]},
  ];
  for(const isolated of isolatedValues)for(const ptc of [false,true]){
    const history=ptc?[
      {type:'tool/ptc-dispatch-start',data:{subCallId:'iso',name:'houdini_isolated'}},
      {type:'tool/ptc-dispatch',data:{subCallId:'iso',name:'houdini_isolated',meta:{canonical:isolated}}},
    ]:[
      {type:'tool/call',data:{callId:'iso',name:'houdini_isolated'}},
      {type:'tool/result',data:{message:{source:{callId:'iso'}},meta:{canonical:isolated}}},
    ];
    const page=await readResource(args,{agent:{session:{header:{cwd:moved},snapshotEvents:()=>history}}});
    assert.equal(page.result.text,JSON.stringify(raw.result.payload,null,2).slice(0,16000));
    const forged=structuredClone(history);
    const data=forged[1].data.meta.canonical;
    delete data.report;delete data.progress;delete data.execution_references;data.result={builder:execution};
    await assert.rejects(readResource(args,{agent:{session:{header:{cwd:moved},snapshotEvents:()=>forged}}}),/ENOENT/,
      'an arbitrary authored result cannot register an archive');
  }
  const wrongName=path.join(dir,'executions','other.json');fs.copyFileSync(value.details.path,wrongName);
  await assert.rejects(readResultDetail(moved,value.details.sha256,'',0,6000,wrongName),/declared isolated archive/);
  const misplaced=path.join(dir,'builder.json');fs.copyFileSync(value.details.path,misplaced);
  const misplacedValue={kind:'isolated-houdini',run_directory:dir,report:{result:{builder:{...execution,
    details:{...execution.details,path:misplaced}}}}};
  const misplacedHistory=[{type:'tool/call',data:{callId:'iso',name:'houdini_isolated'}},
    {type:'tool/result',data:{message:{source:{callId:'iso'}},meta:{canonical:misplacedValue}}}];
  await assert.rejects(readResource(args,{agent:{session:{header:{cwd:moved},snapshotEvents:()=>misplacedHistory}}}),/ENOENT/,
    'a same-named file outside the recorded run executions directory is not an archive');
  fs.writeFileSync(isolatedFile,'tampered');
  await assert.rejects(readResultDetail(moved,value.details.sha256,'',0,6000,isolatedFile),/hash mismatch/);
  for(const history of [
    [{type:'user/message',data:{content:[{type:'text',text:JSON.stringify(fixturePtcValue(value))}]}}],
    [{...events[0],data:{...events[0].data,name:'unrelated_tool'}},events[1]],
    [events[1]],
    generic,
  ]) {
    await assert.rejects(readResource(args,{agent:{session:{header:{cwd:moved},snapshotEvents:()=>history}}}),/ENOENT/);
  }
  fs.writeFileSync(value.details.path,'tampered');
  await assert.rejects(readResource(args,{agent:{session:{header:{cwd:moved},snapshotEvents:()=>native}}}),/hash mismatch/);
  await assert.rejects(readResultDetail(dir,value.details.sha256),/hash mismatch/);
  assert.equal((await retainResult(raw,dir)).details.stored,false,'existing corrupt artifacts are not silently overwritten');
  // Use the unmodified native storage backend. Its opaque locator is never
  // interpreted by production code; this fixture knows it selected local disk.
  const storageContext=new Context(),nativeRoot=path.join(dir,'native-spill');
  try {
    await storageContext.plugin(LocalSpillStore,{root:nativeRoot,cleanupPeriodDays:0});
    const spill=content=>storageContext.get('spillStore').saveText({owner:{sessionId:'result-owner'},
      source:{kind:'tool',toolName:'houdini_exec',callId:'original',label:'complete JSON'},suggestedName:'original.json',content});
    const huge={ok:true,status:'done',stdout:'original stdout',stderr:'',result:{payload:'x'.repeat(33*1024*1024)},
      requestReceipt:{request_ref:'a'.repeat(32)+'.'+'b'.repeat(32),status:'done'},
      execution:{runtime_id:'a'.repeat(32),sequence:1,observed_at:1}};
    const retained=await retainResult(huge,dir,undefined,spill);
    assert.equal(retained.details.storage,'dsh-spill');assert.equal(retained.details.stored,true);
    assert.equal(retained.result,huge.result,'native storage never replaces the immediate complete structured return');
    assert.equal(fs.statSync(retained.details.locator).size,retained.details.bytes);
    assert.equal(createHash('sha256').update(fs.readFileSync(retained.details.locator)).digest('hex'),retained.details.sha256);
    assert.equal(retained.details.sha256,createHash('sha256').update(JSON.stringify(huge)).digest('hex'),'native bytes equal every original JSON byte');
    const producerSession=createFixtureSession('retained-job-fact');
    recordHoudiniJobExecution({agent:{session:producerSession},callId:'original-submission'},retained);
    const producerRead=await readResource({kind:'result',ref:retained.details.sha256},
      {agent:{session:producerSession}});
    assert.equal(producerRead.result.locator,retained.details.locator,'producer facts keep the native original readable before job_output is called');
    for(const envelope of [retained,await retainResult(raw,readonlyWorkspace,()=> 'read-only',spill),
      await retainResult(raw,path.join(dir,'absent'),undefined,spill),await retainResult(raw,null,undefined,spill)]) {
      assert.equal(envelope.details.storage,'dsh-spill');assert.equal(envelope.details.stored,true);
      assert(Buffer.byteLength(JSON.stringify(execPresentationMeta(envelope).canonical))<=MAX_PRESENTATION_BYTES);
      assert(Buffer.byteLength(renderExec(envelope)[0].text)<=MAX_PRESENTATION_BYTES);
      const history=[{type:'tool/call',data:{callId:'native-ref',name:'houdini_exec'}},
        {type:'tool/result',data:{message:{source:{callId:'native-ref'}},meta:execPresentationMeta(envelope)}}];
      const resource=await readResource({kind:'result',ref:envelope.details.sha256,pointer:'/result/payload'},
        {agent:{session:{header:{cwd:dir},snapshotEvents:()=>history}}});
      assert.equal(resource.result.status,'native_retrieval_required');
      assert.equal(resource.result.locator,envelope.details.locator);assert.equal(resource.result.retrievalHint,envelope.details.retrievalHint);
    }
    assert.deepEqual(fs.readdirSync(readonlyWorkspace),[],'native private storage does not write into a read-only project');
    const opaque=await retainResult(raw,null,undefined,async content=>({locator:'native:opaque:original',bytes:Buffer.byteLength(content),retrievalHint:'Use the native retrieval tool.'}));
    assert.equal(opaque.details.locator,'native:opaque:original','a locator is not validated or parsed as a filesystem path');
    const unavailable=await retainResult(huge,dir,()=> 'read-only',async()=>{throw Error('ENOSPC fixture')});
    assert.equal(unavailable.ok,true);assert.equal(unavailable.details.storage,'unavailable');assert.equal(unavailable.result,huge.result);
    assert.match(unavailable.details.recovery,/not durably retained/);assert.match(unavailable.details.spill_error,/ENOSPC/);
    assert(Buffer.byteLength(JSON.stringify(execPresentationMeta(unavailable)))<=MAX_PRESENTATION_BYTES+8192);
    assert(Buffer.byteLength(renderExec(unavailable)[0].text)<=MAX_PRESENTATION_BYTES);
    const unavailableSession=createFixtureSession('unavailable-job-fact');
    recordHoudiniJobExecution({agent:{session:unavailableSession},callId:'lost-original'},unavailable);
    const unavailableRead=await readResource({kind:'result',ref:unavailable.details.sha256},{agent:{session:unavailableSession}});
    assert.equal(unavailableRead.result.status,'durable_original_unavailable');
    assert.equal(unavailableRead.result.request_ref,huge.requestReceipt.request_ref);
    const noisy={...unavailable,error:'\u0000完整失败🧪'.repeat(10000),stderr:'诊断🧪'.repeat(10000),
      outcome:{batch:'completed',operations:{total:1,failed:1},diagnostic:'x'.repeat(100000)},
      checks:Array.from({length:1000},()=>({status:'unverified',diagnostic:'x'.repeat(1000)})),
      execution:{...huge.execution,unexpected:'x'.repeat(100000)},verbs:[{verb:'new_schema',ok:false,result:{details:'x'.repeat(100000)}}]};
    const metadata=execPresentationMeta(noisy);
    assert(Buffer.byteLength(JSON.stringify(metadata.canonical))<=MAX_PRESENTATION_BYTES,'future/diagnostic fact schemas cannot bypass the client bound');
    assert.equal(metadata.canonical.ok,true);assert.equal(metadata.canonical.requestReceipt.request_ref,huge.requestReceipt.request_ref);
    assert.equal(metadata.canonical.execution.runtime_id,huge.execution.runtime_id);assert.equal(metadata.checksPending,true);
    assert.equal(metadata.outcome.operations.failed,1);assert(Buffer.byteLength(JSON.stringify(metadata))<=MAX_PRESENTATION_BYTES+8192);
    assert(!renderExec(noisy)[0].text.includes('\ufffd'),'UTF-8 presentation cuts introduce no replacement codepoint');
    // The real 0.3 registries snapshot the complete structured result while
    // persisting only presentation metadata/content, in native and PTC paths.
    await fixtureProjectionContext(storageContext);
    await storageContext.plugin(SystemPrompt,{}).await();
    const registry=new ToolsService(storageContext,{});
    registry.register(defineTool({name:'original_result',description:'Fixture result',parameters:{},
      output:{schema:execOutputSchema,render:(_args,value)=>renderExec(value),presentationMeta:(_args,value)=>execPresentationMeta(value)},
      execute:()=>noisy}));
    const liveSession=createFixtureSession('result-memory-bound'),liveAgent={id:liveSession.id,session:liveSession,ctx:storageContext,options:{}};
    const execute=(name,id)=>registry.execute({calls:[{type:'tool-call',id,name,arguments:JSON.stringify(name==='run_code'?{code:'return await tools.original_result({})',description:'Read fixture result'}:{})}],
      agent:liveAgent,signal:new AbortController().signal,log:{turn:1,step:1}});
    const releaseNative=registry.setRoot(new NativeToolRegistry());
    const nativeBatch=await execute('original_result','bounded-native');
    assert.equal(nativeBatch.results[0].result.isError,false,nativeBatch.results[0].result.error?.message);
    assert.equal(nativeBatch.results[0].result.value.result.payload,huge.result.payload);
    const nativeFact=liveSession.snapshotEvents().find(event=>event.type==='tool/result').data;
    assert(Buffer.byteLength(JSON.stringify(nativeFact.meta.canonical))<=MAX_PRESENTATION_BYTES);
    assert(Buffer.byteLength(nativeFact.message.content.map(block=>block.text??'').join(''))<=MAX_PRESENTATION_BYTES);
    await releaseNative();
    let nestedOriginal;
    storageContext.provide('workingDirectory',{ensure:async()=>dir});
    storageContext.provide('ptcRuntime',{language:'typescript',resolve:request=>request,async run(request){
      nestedOriginal=fixturePtcValue(await request.bindings[0].functions.original_result({}));return {output:[{type:'text',text:JSON.stringify({read:true})}]};
    }});
    const releasePtc=new PtcToolRegistry(storageContext,{name:RUN_CODE_NAME}).mountRoot();
    const nestedBatch=await execute('run_code','bounded-ptc');
    assert.equal(nestedBatch.results[0].result.isError,false,nestedBatch.results[0].result.error?.message);
    assert.equal(nestedOriginal.result.payload,huge.result.payload);
    const nestedFact=liveSession.snapshotEvents().find(event=>event.type==='tool/ptc-dispatch').data;
    assert(Buffer.byteLength(JSON.stringify(nestedFact.meta.canonical))<=MAX_PRESENTATION_BYTES);
    assert(Buffer.byteLength(nestedFact.content.map(block=>block.text??'').join(''))<=MAX_PRESENTATION_BYTES);
    await releasePtc();
  } finally {await storageContext.fiber.dispose()}
  console.log(`result details: compact ${compact.length}/${original.length} chars; canonical roundtrip, paged query, caution/failure fallback and tamper protection passed`);
} finally {
  assert.equal(path.dirname(dir),await fs.promises.realpath(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith('dsh-result-details-'));
  fs.rmSync(dir,{recursive:true,force:true});
}
