import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

// Legacy traces remain readable without DSH installed. V3/V4 are certified only
// by the public native validator; absence is reported as unknown, not emulated.
let nativeSurfaceApi = null;
try {
  const [session, store] = await Promise.all([
    import('@deepseek-ai/dsh-session'), import('@deepseek-ai/dsh-session-store'),
  ]);
  nativeSurfaceApi = {foldSurface:store.foldSurface,
    snapshot:session.snapshotSessionEvent, message:session.deriveEventMessage,
    version:session.SESSION_FORMAT_VERSION};
} catch { /* collectRequestContexts reports the unavailable validator explicitly */ }

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const SESSION_FILES = ['session.v4.jsonl.zstd', 'session.v3.jsonl.zstd', 'session.jsonl.zstd'];

/** Find the most recently modified trace under the DSH session store. */
export function newestSessionFile(root = path.join(os.homedir(), '.dsh', 'sessions')) {
  if (!fs.existsSync(root)) return null;
  let best = null;
  for (const workspace of fs.readdirSync(root)) {
    const workspaceDir = path.join(root, workspace);
    if (!fs.statSync(workspaceDir).isDirectory()) continue;
    for (const session of fs.readdirSync(workspaceDir)) {
      for (const name of SESSION_FILES) {
        const file = path.join(workspaceDir, session, name);
        if (!fs.existsSync(file)) continue;
        const modified = fs.statSync(file).mtimeMs;
        if (!best || modified > best.modified) best = { file, modified };
      }
    }
  }
  return best?.file ?? null;
}

/** Resolve either a session directory or a session.jsonl.zstd file. */
export function resolveSessionFile(input) {
  if (!input) throw new Error('session path is required');
  const absolute = path.resolve(input);
  if (!fs.existsSync(absolute)) throw new Error(`session path does not exist: ${absolute}`);
  if (!fs.statSync(absolute).isDirectory()) return absolute;
  const file = SESSION_FILES.map(name => path.join(absolute, name)).find(file => fs.existsSync(file));
  if (!file) throw new Error(`no supported session file in: ${absolute}`);
  return file;
}

/** Load every JSON event from a concatenated multi-frame zstd session. */
export function loadSessionEvents(input) {
  const file = resolveSessionFile(input);
  if (!fs.existsSync(file)) throw new Error(`session file does not exist: ${file}`);
  const buffer = fs.readFileSync(file);
  const starts = [];
  for (let i = 0; i + 4 <= buffer.length; i++) {
    if (ZSTD_MAGIC.every((byte, offset) => buffer[i + offset] === byte)) starts.push(i);
  }
  const events = [];
  const frameErrors = [];
  const lineErrors = [];
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1] : buffer.length;
    try {
      const output = zlib.zstdDecompressSync(buffer.subarray(starts[i], end));
      for (const [lineIndex, line] of output.toString('utf8').split('\n').entries()) {
        const text = line.trim();
        if (!text) continue;
        try { events.push(JSON.parse(text)); }
        catch (error) { lineErrors.push({frame:i,line:lineIndex+1,error:String(error)}); }
      }
    } catch (error) {
      frameErrors.push({ frame: i, offset: starts[i], error: String(error) });
    }
  }
  if (!starts.length) frameErrors.push({frame:null,offset:0,error:'No zstd frame found'});
  return { file, events, frames: starts.length, frameErrors, lineErrors };
}

/** Return the originating call id for a tool/result event, across known schemas. */
export function toolResultCallId(event) {
  if (event?.type === 'tool/ptc-dispatch') return event.data?.subCallId || null;
  if (event?.type !== 'tool/result') return null;
  const message = event.data?.message || {};
  return message.source?.callId || message.content?.[0]?.toolCallId || null;
}

/**
 * Keep one execution result per call id and report later history replays separately.
 *
 * DSH compaction can re-emit an old tool/result after `compaction/prune` so the
 * compacted history remains self-contained. That is history reconstruction, not a
 * second execution. Counting every result event inflates calls, verbs, failures and
 * timing. The first observed result is the execution evidence; later events with the
 * same call id are diagnostics only.
 */
export function uniqueToolResultEvents(events) {
  const firstByCallId = new Map();
  const uniqueResults = [];
  const replayedResults = [];
  for (const event of events) {
    if (!['tool/result', 'tool/ptc-dispatch'].includes(event.type)) continue;
    const callId = toolResultCallId(event);
    if (!callId) {
      // Consumers historically ignored uncorrelated results. Preserve them here so
      // callers can still decide whether a future schema makes them meaningful.
      uniqueResults.push(event);
      continue;
    }
    const first = firstByCallId.get(callId);
    if (!first) {
      firstByCallId.set(callId, event);
      uniqueResults.push(event);
      continue;
    }
    replayedResults.push({
      callId,
      originalSeq: first.seq ?? null,
      replaySeq: event.seq ?? null,
      originalTime: first.time ?? null,
      replayTime: event.time ?? null,
      turn: event.data?.turn ?? null,
      step: event.data?.step ?? null,
    });
  }
  return { uniqueResults, replayedResults };
}

export function sessionIdFromFile(file) {
  return path.basename(path.dirname(resolveSessionFile(file))).replace(/^session-/, '');
}

import {EXECUTION_FACT_PROJECTION} from '../lib/tool-output.js';
export {EXECUTION_FACT_PROJECTION};
const RESULT_POLICY = JSON.parse(fs.readFileSync(new URL('../houdini/result-detail-policy.json', import.meta.url), 'utf8'));
const archiveCache = new Map();

/** Expand only the new lightweight fact projection. Historical full canonical
 * values and current live projections never cause filesystem reads. */
export function expandArchivedExecution(value) {
  const details = value?.details;
  if (details?.projection !== EXECUTION_FACT_PROJECTION) return value;
  if (details.stored !== true || details.format !== 'returned_bridge_envelope_json'
      || !/^[0-9a-f]{64}$/.test(details.sha256 || '') || typeof details.path !== 'string'
      || !Number.isSafeInteger(details.bytes) || details.bytes < 0 || details.bytes > RESULT_POLICY.maxArchiveBytes) {
    return {...value, details_error: 'Invalid lightweight execution archive reference'};
  }
  const key = details.sha256 + ':' + path.resolve(details.path);
  if (archiveCache.has(key)) return archiveCache.get(key);
  let expanded = value;
  try {
    if (path.basename(details.path) !== details.sha256 + '.json'
        && !/^check-[a-z0-9_-]{1,48}\.json$/.test(path.basename(details.path))
        && path.basename(details.path) !== 'builder.json') throw new Error('Unexpected execution archive filename');
    const bytes = fs.readFileSync(details.path);
    if (bytes.length !== details.bytes || bytes.length > RESULT_POLICY.maxArchiveBytes
        || createHash('sha256').update(bytes).digest('hex') !== details.sha256) throw new Error('Execution archive integrity mismatch');
    expanded = {...JSON.parse(bytes.toString('utf8')), details};
  } catch (error) {
    expanded = {...value, details_error: String(error)};
  }
  archiveCache.set(key, expanded);
  return expanded;
}

/** DSH step start to persisted assistant message, including interrupted replies.
 * The first retained stream timestamp splits that host-observed interval.
 * Older messages without streams still have a total, but no stream breakdown. */
function responseTiming(events) {
  const starts = new Map();
  const rows = [];
  for (const {type, time, seq, data} of events) {
    if (!Number.isFinite(time) || data?.turn == null || data.step == null) continue;
    const key = `${data.turn}/${data.step}`;
    if (type === 'step/start') starts.set(key, time);
    if (type !== 'assistant/message' || !starts.has(key)) continue;
    const start = starts.get(key);
    starts.delete(key);
    if (time < start) continue;
    const first = Array.isArray(data.stream) ? data.stream[0] : null;
    const firstTime = first?.time ?? first?.time0;
    const hasStreamTime = Number.isFinite(firstTime) && firstTime >= start && firstTime <= time;
    rows.push({turn:data.turn, step:data.step, seq, elapsedMs:time - start,
      beforeStreamMs:hasStreamTime ? firstTime - start : null,
      streamToMessageMs:hasStreamTime ? time - firstTime : null});
  }
  const withStream = rows.filter(row => row.beforeStreamMs !== null);
  const total = (samples, field) => samples.length ? samples.reduce((sum, row) => sum + row[field], 0) : null;
  return {measuredSteps:rows.length, measuredStreamSteps:withStream.length, elapsedMs:total(rows,'elapsedMs'),
    beforeStreamMs:total(withStream,'beforeStreamMs'), streamToMessageMs:total(withStream,'streamToMessageMs'),
    steps:rows,
    scope:'Host step start to persisted assistant message, split at its first retained stream event when available. Includes host, transport and provider time. Concurrent background work can overlap; this does not isolate network or inference latency.'};
}

/** Provider-reported request accounting, separate from tools and scene effects.
 * Repeated cumulative usage for a request is replaced, never added twice.
 * Missing fields stay unknown. No inference about billing or retained messages.
 */
export function collectRequestTelemetry(events) {
  const fields = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'reasoningTokens'];
  const requests = new Map();
  let configuration = {};
  let duplicateUsageEvents = 0;
  let updatedUsageEvents = 0;
  const count = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  for (const event of events) {
    const d = event.data;
    if(event.type==='request/header')configuration=d?.header?.config??{};
    // V3 persists settled usage on the message, including interrupted messages.
    // Keep legacy chunk logs readable; mixed records share one turn/step key.
    const reportedUsage = event.type === 'assistant/message' ? d?.usage
      : event.type === 'assistant/chunk' && d?.chunk?.type === 'usage' ? d.chunk.usage : null;
    if (!reportedUsage || typeof reportedUsage !== 'object') continue;
    const key = d.turn != null && d.step != null ? `${d.turn}/${d.step}` : `seq:${event.seq}`;
    const usage = Object.fromEntries(fields.map(f => [f, count(reportedUsage[f])]));
    const prior = requests.get(key);
    if (prior) {
      if (fields.every(f => prior[f] === usage[f])) duplicateUsageEvents++;
      else updatedUsageEvents++;
    }
    const sum = usage.inputTokens == null || usage.outputTokens == null ? null
      : usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
    const arithmeticMatches = sum == null || usage.totalTokens == null ? null : sum === usage.totalTokens;
    const source=d?.message?.source;
    const modelConfiguration={provider:configuration.provider??source?.provider??null,
      model:configuration.model??source?.model??null,
      reasoningEffort:configuration.reasoningEffort??null,
      maxTokens:configuration.maxTokens??null,
      apiReportedByAdapter:source?.replayState?.response?.api??null,
      scope:'Recorded request fields and adapter replay API only; unspecified reasoning is unknown, not off. Transport payload and provider behavior require separate evidence.'};
    requests.set(key, {seq:event.seq, time:event.time, turn:d.turn ?? null, step:d.step ?? null, ...usage,modelConfiguration,
      arithmeticMatches,
      inputWithCache: arithmeticMatches === true ? sum - usage.outputTokens : null});
  }
  const rows = [...requests.values()];
  const measuredFields = Object.fromEntries(fields.map(f => [f, rows.filter(r => r[f] != null).length]));
  const totals = Object.fromEntries(fields.map(f => [f, measuredFields[f] ? rows.reduce((n,r) => n+(r[f] ?? 0),0) : null]));
  const turnEnds = events.filter(e => e.type === 'turn/end').map(e => ({seq:e.seq,time:e.time,
    turn:e.data?.turn ?? null, kind:e.data?.reason?.kind ?? 'unknown',
    code:e.data?.reason?.error?.code ?? null,
    // Only the error message, never request headers/credentials/config bodies.
    message: typeof e.data?.reason?.error?.message === 'string'
      ? e.data.reason.error.message.replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]+/gi, '[redacted]').slice(0,800) : null}));
  return {requests:rows, requestCount:rows.length, duplicateUsageEvents, updatedUsageEvents, responseTiming:responseTiming(events),
    totals, measuredFields, last:rows.at(-1) ?? null,
    arithmeticMismatchSeqs:rows.filter(r => r.arithmeticMatches === false).map(r => r.seq),
    turnEnds, upstreamTurnErrors:turnEnds.filter(e => e.kind === 'error'),
    compactionEvents:events.filter(e => e.type?.startsWith('compaction/')).map(e => ({seq:e.seq,time:e.time,type:e.type})),
    goalChanges:events.filter(e => e.type === 'goal/change').map(e => ({seq:e.seq,time:e.time,
      operation:e.data?.operation ?? null, phase:e.data?.goal?.phase ?? null,
      objective:e.data?.goal?.objective ?? null})),
    note:'Provider-reported cumulative fields per turn/step; totals repeatedly count history, not unique content or billing. reasoningTokens is a subset of outputTokens, never added to totalTokens. Missing usage is unknown. Input plus cache is derived only when the reported arithmetic agrees (absent cache treated as zero for that check). No recorded compaction does not prove full message retention.'};
}

/** Request-prefix surface accounting. Never includes streams, usage or canonical
 * metadata as model text. Text sizes are characters, not provider token counts.
 * V3 replacements use their exact visible endpoints; malformed/missing history
 * is marked unknown instead of certifying a stale system prompt.
 */
export function collectRequestContexts(events, {includeSystemText = false} = {}) {
  const fileVersion = events[0]?.type === 'session' ? events[0].version : undefined;
  const v3 = fileVersion >= 3 || events.some(e => e.surfaceOp !== undefined);
  const eligible = new Set(['system/message', 'user/message', 'assistant/message', 'tool/result']);
  const surface = [], rows = [], seenRequests = new Set();
  const nativeLog = [];
  let lastValidatedLen = 0, lastFolded = {nodes:[], projectedMessages:new Map()};
  const hasNative = v3 && typeof nativeSurfaceApi?.foldSurface === 'function';
  let header = {}, complete = !v3 || hasNative, projectionError = complete ? null : 'Native V3 surface validator unavailable';
  if (v3 && fileVersion > nativeSurfaceApi?.version) {
    complete = false; projectionError = 'Session format is newer than the installed native validator';
  }
  const message = (e, projectedMessages) => v3 ? nativeSurfaceApi.message(e, projectedMessages)
    : e.type === 'user/message' ? e.data : e.data?.message;
  const reject = (event, error) => {
    complete = false;
    const text = String(error?.message || '');
    const category = /surfaceOp/.test(text) ? 'invalid or missing surface marker'
      : /sourceEventSeqs/.test(text) ? 'invalid replacement provenance'
      : /tool\/result.*replace/.test(text) ? 'illegal tool-result replacement'
      : /system prompt|node 0/.test(text) ? 'protected system head replacement'
      : /seq|contiguous/.test(text) ? 'noncontiguous event sequence' : 'invalid event/message invariant';
    projectionError ??= `Native V3 validation rejected seq ${event.seq}: ${category}`;
  };
  const foldPrefix = (prefix, withNext = null) => {
    try {
      const folded = nativeSurfaceApi.foldSurface(prefix);
      if (withNext !== null) nativeSurfaceApi.foldSurface([...prefix, withNext]);
      lastFolded = folded;
      lastValidatedLen = prefix.length + (withNext !== null ? 1 : 0);
      return folded;
    } catch (error) {
      const candidate = withNext !== null ? [...prefix, withNext] : prefix;
      let failing = candidate.at(-1) || {}, firstError = error;
      for (let len = Math.max(1, lastValidatedLen + 1); len <= candidate.length; len++) {
        try { nativeSurfaceApi.foldSurface(candidate.slice(0, len)); }
        catch (err) { failing = candidate[len - 1]; firstError = err; break; }
      }
      reject(failing, firstError);
      return null;
    }
  };
  const snapshot = (event, boundary = 'before_assistant_message', folded = lastFolded) => {
    const parts = {system:0,user:0,plugin:0,skill_catalog:0,assistant_text:0,reasoning:0,tool_arguments:0,tool_results:0};
    const systems = [];
    let messageCount = 0;
    const visible = complete ? (v3 ? folded.nodes.map(seq=>nativeLog[seq]) : surface) : [];
    for (const e of visible) {
      const m = message(e, folded?.projectedMessages);
      if (!m) continue;
      if (['system/message','assistant/message'].includes(e.type) && !m.content?.length) continue;
      messageCount++;
      const category = e.type === 'system/message' ? 'system'
        : e.type === 'tool/result' ? 'tool_results'
        : e.type === 'assistant/message' ? 'assistant_text'
        : m.source?.kind === 'user' ? 'user' : m.source?.kind === 'skill-catalog' ? 'skill_catalog' : 'plugin';
      const walk = blocks => {
        for (const b of blocks || []) {
          if (typeof b.text === 'string') {
            parts[b.type === 'reasoning' ? 'reasoning' : category] += b.text.length;
            if (category === 'system' && b.type === 'text') systems.push(b.text);
          }
          if (b.type === 'tool-call') parts.tool_arguments += typeof b.arguments === 'string' ? b.arguments.length : JSON.stringify(b.arguments ?? {}).length;
          if (b.type === 'tool-result' || b.type === 'tool_result') walk(b.content);
        }
      };
      walk(m.content);
    }
    const system = systems.length ? systems.join('\n') : !v3 ? header.system || '' : '';
    if (!systems.length) parts.system = system.length;
    const tools = header.tools || [];
    rows.push({seq:event.seq,time:event.time,turn:event.data?.turn ?? null,step:event.data?.step ?? null,
      boundary,projectionComplete:complete,projectionError,model:complete ? header.config?.model ?? null : null,
      modelConfiguration:complete ? Object.fromEntries(['provider','model','reasoningEffort','maxTokens','temperature'].map(key=>[key,header.config?.[key]??null])) : null,
      systemChars:complete ? system.length : null,
      systemHash:complete ? createHash('sha256').update(system).digest('hex').slice(0,16) : null,
      systemSource:!complete ? 'unknown_invalid_surface' : systems.length ? 'surface_system_messages' : v3 ? 'no_visible_system_message' : 'legacy_header',
      toolsSchemaChars:complete ? JSON.stringify(tools).length : null,
      availableTools:complete ? tools.map(t=>t.name || t.function?.name).filter(Boolean).sort() : null,
      surfaceMessageCount:complete ? messageCount : null,
      contentChars:complete ? Object.values(parts).reduce((a,b)=>a+b,0) : null,
      charactersByKind:complete ? parts : null,
      ...(includeSystemText ? {systemText:complete ? system : null} : {}),
      scope:'Reconstructed logged request prefix; characters are not tokens or billing. Excludes transport transforms and unlogged middleware.'});
  };
  for (const [eventIndex,raw] of events.entries()) {
    if (raw.type === 'session' && raw.seq == null) {
      if (eventIndex !== 0) reject(raw,new Error('duplicate file header'));
      continue;
    }
    let e = raw;
    if (v3 && complete) {
      try {
        e = nativeSurfaceApi.snapshot(raw);
      } catch (error) { reject(raw,error); }
    }
    if (e.type === 'request/header') header = e.data?.header || {};
    if (e.type === 'assistant/message') {
      const key = e.data?.turn != null && e.data?.step != null ? `${e.data.turn}/${e.data.step}` : `seq:${e.seq}`;
      if (!seenRequests.has(key)) {
        if (v3 && complete) foldPrefix(nativeLog, e);
        snapshot(e);
        seenRequests.add(key);
      }
    }
    if (v3) {
      if (complete) nativeLog.push(e);
    } else if (eligible.has(e.type)) surface.push(e);
  }
  if (!rows.length) {
    if (v3 && complete) foldPrefix(nativeLog);
    snapshot(events.at(-1) || {}, 'header_only_no_observed_response');
  }
  return rows;
}
