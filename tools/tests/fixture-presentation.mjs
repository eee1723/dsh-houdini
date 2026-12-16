import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'

// Resolve registries from the running DSH Host so PtcToolRegistry shares the
// exact PtcInspectableValue class instance as the Host's dsh-ptc-runtime-node.
async function loadFromHost(name) {
  for (const base of [process.argv[1], import.meta.url].filter(Boolean)) {
    try {
      const require = createRequire(base)
      return await import(pathToFileURL(require.resolve(name)).href)
    } catch {}
  }
  return await import(name)
}

const [{NativeToolRegistry}, {PtcToolRegistry}, {RUN_CODE_NAME}] = await Promise.all([
  loadFromHost('@deepseek-ai/dsh-tool-registry-native'),
  loadFromHost('@deepseek-ai/dsh-tool-registry-ptc'),
  loadFromHost('@deepseek-ai/dsh-tools'),
])

// Scripted integration tests choose the official scoped root only after
// a root receipt, before the next model step captures its capability set.
export function fixturePresentation(ctx) {
  const disposers=new WeakMap(),next=new Map()
  const select=(agent,mode)=>{
    disposers.get(agent)?.()
    disposers.set(agent,mode==='ptc'
      ?new PtcToolRegistry(agent.ctx,{name:RUN_CODE_NAME}).mountRoot()
      :agent.ctx.tools.setRoot(new NativeToolRegistry()))
  }
  ctx.on('agent/created',({agent})=>select(agent,'native'))
  ctx.on('session/event',(session,event)=>{
    const id=event.type==='tool/result'&&event.data?.message?.source?.callId
    if(!next.has(id))return
    const mode=next.get(id);next.delete(id)
    select(ctx.agents.get(session.id),mode)
  })
  return {select,after(callId,nextTool){next.set(callId,nextTool==='run_code'?'ptc':'native')}}
}
