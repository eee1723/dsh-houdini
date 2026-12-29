/** Houdini observations contributed through DSH's native context channel. */
import type { Context } from '@deepseek-ai/cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolStep } from '@deepseek-ai/dsh-tools'
import { executionNoticeFromFacts } from './execution-state.js'
import { SceneContextProvider, type AgentView, type SceneBridge } from './scene-context.js'
import { literalData } from './prompt-data.js'
import {projectedExecutorState,projectedExecutionFacts} from './executor-identity-projection.js'

const SCENE = 'dsh-houdini:scene-context'
const EXECUTION = 'dsh-houdini:execution-state'
const GUIDANCE_SECTION = 'dsh-houdini:guidance'
const INSPECT_TOOL = 'houdini_inspect'
const RUN_CODE_TOOL = 'run_code'

function derivesFrom(entry: ToolDefinition | undefined, target: ToolDefinition): boolean {
  for (let current = entry; current !== undefined; current = current.origin) {
    if (current === target) return true
  }
  return false
}

function sdkDeclares(text: string, name: string): boolean {
  return new RegExp(`^\\s*tools(?:\\.${name}|\\["${name}"\\])\\s*:\\s*\\(`, 'm').test(text)
}

function isInspectAdmitted(
  ctx: Context,
  scope: NonNullable<AssembleContext['scope']>,
  toolStep: ToolStep | undefined,
  sections: readonly { name: string; text: string }[] | undefined,
  inspectTool?: ToolDefinition,
): boolean {
  const guidanceSection = sections?.find(section => section.name === GUIDANCE_SECTION)
  const sdkSection = sections?.find(section => section.name === 'tools:sdk')
  const ptcAdmits = (): boolean => {
    if (inspectTool !== undefined && guidanceSection !== undefined && !guidanceSection.text.trim()) return false
    if (sdkSection !== undefined) return sdkDeclares(sdkSection.text, INSPECT_TOOL)
    if (guidanceSection !== undefined) return guidanceSection.text.trim().length > 0
    return inspectTool === undefined
  }
  if (toolStep !== undefined) {
    const declarations = toolStep.declarations
    if (inspectTool !== undefined
      ? declarations.some(entry => derivesFrom(entry, inspectTool))
      : declarations.some(entry => entry.name === INSPECT_TOOL)) {
      return true
    }
    return declarations.some(entry => entry.name === RUN_CODE_TOOL) && ptcAdmits()
  }
  let direct: ToolDefinition | undefined
  let program: ToolDefinition | undefined
  try {
    direct = ctx.tools.get(INSPECT_TOOL, scope)
    if (direct === undefined) program = ctx.tools.get(RUN_CODE_TOOL, scope)
  } catch {
    return false
  }
  if (direct !== undefined) return inspectTool === undefined || derivesFrom(direct, inspectTool)
  return program !== undefined && ptcAdmits()
}

export function installSceneContext(ctx: Context, bridge: SceneBridge, inspectTool?: ToolDefinition): void {
  const provider = new SceneContextProvider(bridge,agent=>projectedExecutorState(ctx,agent.session).sceneObservation)
  // DSH refreshes registered context providers again at request admission.
  // Keep the asynchronously prepared text available to that synchronous read;
  // mutating assembly.contexts alone is overwritten by refreshContext().
  const prepared = new WeakMap<object, Record<string,string>>()
  ctx.on('agent/inbox/inserted', ({agent,message}) => provider.receive(agent as unknown as AgentView,message))
  ctx.on('agent/inbox/claimed', ({agent,message}) => provider.claim(agent,message))
  ctx.on('agent/inbox/discarded', ({agent,message}) => provider.discard(agent,message))
  for (const [name,order] of [[SCENE,150],[EXECUTION,151]] as const)
    ctx.systemPrompt.context({name,order,text:context => {
      const agent = (context as typeof context & {agent?:AgentView}).agent
      return agent ? prepared.get(agent)?.[name] ?? '' : ''
    }})

  ctx.on('system-prompt/assemble', async (_assembly,context,next) => {
    const result = await next()
    const agent = (context as typeof context & {agent?:AgentView}).agent
    if (!agent || !context.scope) return result
    const previous = prepared.get(agent) ?? {}
    // A scoped override or a suppressed section remains owned by DSH.
    const owned = (name:string) => result.contexts.find(section => section.name === name && section.text === (previous[name] ?? ''))
    // Native and PTC roots expose step declarations through ToolStep and scoped
    // guidance/SDK sections. Drop only our previous contributions when the step
    // cannot use Houdini tools.
    if (!isInspectAdmitted(ctx,context.scope,context.toolStep,result.sections,inspectTool)) {
      for(const name of [SCENE,EXECUTION]) {
        const section=owned(name)
        if(section)result.contexts.splice(result.contexts.indexOf(section),1)
      }
      prepared.delete(agent);return result
    }
    const scene = owned(SCENE), execution = owned(EXECUTION)
    const texts = {...previous}
    if (scene) texts[SCENE] = scene.text = await provider.observe(agent,context.signal)
    if (execution) {
      const notice = executionNoticeFromFacts(projectedExecutionFacts(ctx,agent.session))
      texts[EXECUTION] = execution.text = notice ? 'Houdini recorded execution state.\n'+literalData(JSON.stringify(notice)) : ''
    }
    prepared.set(agent,texts)
    return result
  },{prepend:true})
}
