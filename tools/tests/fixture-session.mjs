import {PtcInspectableValue} from '@deepseek-ai/dsh-ptc-runtime'
// Detached fixture sessions for tests and smoke runners.
// Header schema version is read from the library's own creation default so
// fixtures cannot drift when DSH bumps the session format.
import {buildSessionHeader,checkSessionLog} from '@deepseek-ai/dsh-session'
import {ArraySessionData} from '@deepseek-ai/dsh-session-data'
import {PersistedSessionDataService} from '@deepseek-ai/dsh-session-data-persisted'
import {Session} from '@deepseek-ai/dsh-session-store'
import {Context} from '@deepseek-ai/cordis'
import {SessionProjectionRegistry} from '@deepseek-ai/dsh-session-projection'
import {registerExecutorIdentityProjection} from '../../lib/executor-identity-projection.js'

const detachedContext = new Context()
const detachedSessionData = new PersistedSessionDataService(detachedContext)

/** Exercise DSH's real cursor/materialization contract in detached fixtures. */
export async function fixtureProjectionContext(overrides={}) {
  const ctx=overrides instanceof Context?overrides:new Context()
  if(!ctx.get('sessionData'))new PersistedSessionDataService(ctx)
  if(!ctx.get('sessionProjections'))new SessionProjectionRegistry(ctx)
  await registerExecutorIdentityProjection(ctx)
  if(overrides instanceof Context)return ctx
  return {...overrides,get:name=>['sessionData','sessionProjections','houdiniExecutorState'].includes(name)?ctx.get(name):overrides.get?.(name)}
}

/**
 * Create a detached session matching the previous `Session.create(id, seed?, header?)`
 * helper while exercising DSH 0.3's SessionData boundary.
 */
export function createFixtureSession(id, seed, header, sessionData = detachedSessionData) {
  const resolvedHeader = header ?? buildSessionHeader(id)
  const log = checkSessionLog(id, resolvedHeader, seed, undefined, 'snapshot')
  return Session.fromData(new ArraySessionData(log, sessionData), {mode: 'create'})
}

/**
 * Create a detached session. Pass meta.cwd / meta.agentPreset only when the
 * case needs them. meta.seed defaults to [] to match historical fixture
 * construction (a non-undefined seed marks the inherited cut).
 */
export function fixtureSession(id, meta = {}) {
  const base = buildSessionHeader(id, {
    ...(meta.cwd === undefined ? {} : {cwd: meta.cwd}),
    ...(meta.agentPreset === undefined ? {} : {agentPreset: meta.agentPreset}),
  })
  const header = meta.createdAt === undefined ? base : {...base, createdAt: meta.createdAt}
  const sessionData = meta.sessionData ?? meta.ctx?.get?.('sessionData') ?? detachedSessionData
  return createFixtureSession(id, 'seed' in meta ? meta.seed : [], header, sessionData)
}

// Mirror the official Node worker's program-facing value for in-process PTC tests.
export function fixturePtcValue(binding) {
  return binding instanceof PtcInspectableValue ? binding.value : binding
}
