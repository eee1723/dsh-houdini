/**
 * dsh-houdini: lets a DeepSeek Harness agent drive a running Houdini session
 * through the bridge in `houdini/python3.11libs/dsh_bridge.py`.
 */
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { HoudiniBridge } from './bridge.js'
import { registerBundledSkills } from './skill.js'
import { registerHoudiniTools } from './tools.js'
import { installSceneContext } from './context.js'
import { sharedExecutorConnection } from './executor-host.js'
import { installFixedTargetContext } from './executor-binding.js'
import {installSceneRecovery} from './scene-recovery.js'
import {installHoudiniExecutionLog} from './dsh-adapter.js'
import {installNodeDeliveryNavigation} from './node-delivery.js'
import {registerImageTools} from './image-generation.js'
import {registerVideoTools} from './video-transcription.js'
import {registerIsolatedTool} from './isolated-execution.js'
import {desktopPaths} from './desktop-paths.js'

export const name = 'dsh-houdini'
export const inject = ['tools', 'systemPrompt', 'skills', 'sessions', 'houdiniExecutorState']

export interface Config {
  /** Base URL of the Houdini-side bridge. */
  bridgeUrl?: string
  /** Per-request timeout for bridge calls; job submission returns long before this. */
  requestTimeoutMs: number
  automaticContext?: boolean
  /** Explicit target identity for agent-scoped routing; launcher provides the default. */
  executorId?: string
  /** Opt-in candidate shared-Host routing. No automatic target/default migration. */
  executorRegistry?: string
}

export const Config: Schema<Config> = Schema.object({
  bridgeUrl: Schema.string(),
  requestTimeoutMs: Schema.number().default(120000),
  automaticContext: Schema.boolean().default(true),
  executorId: Schema.string(),
  executorRegistry: Schema.string(),
})

export function apply(ctx: Context, config: Config) {
  installHoudiniExecutionLog(ctx)
  const targets=ctx.get('houdiniTargets') as import('./executor-controller.js').ExecutorController|undefined
  const registry=config.executorRegistry||targets?.registry||desktopPaths().registry
  const fixedTarget=config.executorId??process.env.DSH_HOUDINI_EXECUTOR_ID
  // Only an explicit developer URL + identity may mount a fixed test target.
  // A missing/unloaded Desktop service never falls back to an ambient port.
  const explicitFixed=Boolean(config.bridgeUrl&&fixedTarget&&!targets&&!config.executorRegistry)
  if(explicitFixed)installFixedTargetContext(ctx,fixedTarget!)
  const fixedToken=explicitFixed?process.env.DSH_HOUDINI_BRIDGE_TOKEN:undefined
  const connection = explicitFixed ? new HoudiniBridge(config.bridgeUrl!,config.requestTimeoutMs,fixedTarget,undefined,undefined,
    fixedToken?async()=>fixedToken:undefined)
    : sharedExecutorConnection(ctx,registry)
  installSceneRecovery(ctx,connection)
  const { inspectTool } = registerHoudiniTools(ctx, connection)
  registerImageTools(ctx,connection)
  registerVideoTools(ctx,connection)
  registerIsolatedTool(ctx,connection)
  installNodeDeliveryNavigation(ctx,connection)
  registerBundledSkills(ctx)
  if (config.automaticContext !== false) installSceneContext(ctx, connection, inspectTool)
}
