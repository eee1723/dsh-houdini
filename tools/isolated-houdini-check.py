"""Run a trusted builder or copied saved HIP, with optional checks, in a NEW hython.

Never connects to live Houdini, automatically edits the source HIP or retries
an uncertain run. Trusted scripts may save to explicitly authorized destinations.
Isolation limits our worker tree, not arbitrary script side
effects, GPU allocations or external services. --trusted is required.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from houdini_test_environment import isolated_environment, launch_directory

DETAIL_POLICY = json.loads((ROOT / 'houdini/result-detail-policy.json').read_text(encoding='utf-8'))
DETAIL_THRESHOLD = DETAIL_POLICY['detailThresholdChars']
MAX_ARCHIVE_BYTES = DETAIL_POLICY['maxArchiveBytes']
INPUT_POLICY = json.loads((ROOT / 'houdini/isolated-execution-policy.json').read_text(encoding='utf-8'))
if INPUT_POLICY.get('schemaVersion') != 1 or any(type(INPUT_POLICY.get(key)) is not int or INPUT_POLICY[key] <= 0
        for key in ('maxFiles', 'maxInputBytes', 'maxInlineCodeBytes', 'maxFrame', 'maxPadding')):
    raise ValueError('Unsupported isolated input policy')

SCOPE = ('Disposable process; trusted builder or exact copied saved HIP; optional explicit output checks. '
         'Without checks, success proves only builder execution or snapshot loading. '
         'No live HIP edits, automatic retry or visual/semantic certification. '
         'Absolute-path, imported-code, callback and external-service side effects are not sandboxed/restored.')


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def _observe_source_inputs(input_root, inputs, declared_inputs):
    """Observe original sources after execution, independently of its outcome."""
    observations = []
    staged = {row['file']: row for row in inputs}
    for name in declared_inputs:
        row = staged.get(name)
        observation = {'file': name, 'source_path': str(input_root / name),
                       'before_sha256': row['sha256'] if row else None, 'after_sha256': None,
                       'status': 'unavailable'}
        if row is None:
            observation['error'] = 'Input was not fully staged; no verified initial source hash'
            observations.append(observation)
            continue
        try:
            after = digest(regular_file(input_root, row['file']))
            observation.update(after_sha256=after,
                               status='unchanged' if after == row['sha256'] else 'changed')
        except Exception as error:
            observation['error'] = _brief_text(str(error) or type(error).__name__)
        observations.append(observation)
    return observations


MAX_MANIFEST_BYTES = 4 * 1024 * 1024
# Manifest-declared inline builder source. The generated file is ordinary run
# evidence under inputs/; it never aliases a declared source file.
INLINE_SCRIPT = '__inline_builder__.py'


def decode_json(data, max_bytes=MAX_MANIFEST_BYTES, *, expected_sha256=None):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('duplicate JSON field: ' + key)
            result[key] = value
        return result
    def invalid(value):
        raise ValueError('nonfinite JSON value: ' + value)
    if len(data) > max_bytes:
        raise ValueError('JSON exceeds the %d byte read limit' % max_bytes)
    if expected_sha256 is not None and hashlib.sha256(data).hexdigest() != expected_sha256:
        raise ValueError('Manifest changed after Host input authorization; submit the intended manifest again')
    return json.loads(data.decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid)


def read_json(path, max_bytes=MAX_MANIFEST_BYTES, *, expected_sha256=None):
    with path.open('rb') as stream:
        data = stream.read(max_bytes + 1)
    return decode_json(data, max_bytes, expected_sha256=expected_sha256)


def write_json(path, value):
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    temporary.write_text(_encoded(value), encoding='utf-8')
    os.replace(temporary, path)


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def _pointer(parent, key):
    return parent + '/' + str(key).replace('~', '~0').replace('/', '~1')


def _bounded(value, pointer, budget=DETAIL_THRESHOLD, *, retained=True):
    """A display projection only. The archived envelope owns omitted values."""
    text = _encoded(value)
    if len(text) <= budget:
        return value
    omitted = ({'detail_pointer': pointer, 'omitted_chars': len(text)} if retained else
               {'unavailable_field': pointer, 'omitted_chars': len(text),
                'reason': 'Complete execution details were not retained'})
    if isinstance(value, dict):
        out = dict(omitted)
        # These are existing execution/check facts, never inferred statuses.
        priority = ('ok', 'runtime_id', 'owner_session', 'sequence', 'nonempty', 'fresh', 'healthy',
                    'status', 'phase', 'scope', 'semantic_status', 'restored', 'current_state_preserved',
                    'dispatched', 'output', 'errors', 'failure_reasons', 'restore_errors', 'geometry')
        keys = [k for k in priority if k in value] + [k for k in value if k not in priority]
        for key in keys:
            remaining = budget - len(_encoded(out)) - len(_encoded(key)) - 16
            if remaining < 160:
                break
            out[key] = _bounded(value[key], _pointer(pointer, key), remaining, retained=retained)
        return out
    if isinstance(value, list):
        out = []
        for index, item in enumerate(value):
            remaining = budget - len(_encoded(out)) - len(_encoded(omitted)) - 16
            if remaining < 160:
                break
            out.append(_bounded(item, _pointer(pointer, index), min(remaining, 2048), retained=retained))
        return out + [omitted]
    return omitted


def _brief_text(value, budget=DETAIL_THRESHOLD, *, retained=None):
    if not isinstance(value, str) or len(value) <= budget:
        return value
    # Retain both the call context and final/root exception, with an explicit gap.
    note = ('see execution details' if retained is True else 'complete execution data was not retained'
            if retained is False else 'this field was shortened; a full source may exist separately')
    return value[:budget // 3] + '\n[Omitted; ' + note + ']\n' + value[-budget // 2:]


def execution_projection(directory, identifier, envelope, *, inline_budget=None):
    """Archive a large immutable returned envelope once; retain bounded facts.

    Failure to retain details must not change an already executed operation's
    ok/error. Mutable worker progress itself is never described by this hash.
    """
    text = _encoded(envelope)
    if len(text) < DETAIL_THRESHOLD:
        return envelope
    details = {'stored': False}
    try:
        data = text.encode('utf-8')
        if len(data) > MAX_ARCHIVE_BYTES:
            raise ValueError('returned envelope exceeds result retention budget')
        relative = 'executions/' + relative_file(identifier + '.json')
        target = directory / relative
        if is_reparse(directory) or is_reparse(target.parent) or is_reparse(target):
            raise ValueError('execution detail path contains a reparse point')
        target.parent.mkdir(exist_ok=True)
        with target.open('xb') as stream:
            stream.write(data)
        details = {'stored': True, 'path': str(target.resolve()), 'sha256': hashlib.sha256(data).hexdigest(),
                   'bytes': len(data), 'format': 'returned_bridge_envelope_json'}
    except Exception as error:
        details['error'] = str(error) or type(error).__name__
        # Retain the complete inline fallback when it fits the *remaining run*
        # budget. Several failed archives cannot each consume a whole report.
        budget = MAX_ARCHIVE_BYTES - 65536 if inline_budget is None else inline_budget
        details['fallback'] = 'Full returned envelope retained inline; no separate execution archive'
        fallback = {**envelope, 'details': details}
        if len(_encoded(fallback).encode('utf-8')) <= budget:
            return fallback
        details['fallback'] = 'Complete execution data could not be retained; unavailable fields are explicit'
        details['full_retained'] = False
    return execution_view(envelope, details)


def execution_view(envelope, details):
    """One display budget for the entire envelope, not one budget per field.

    Exact execution facts get priority; selected payloads stay opaque values.
    Every omission points into the original immutable execution (or explicitly
    says unavailable). This never changes the execution outcome or archive.
    """
    retained = details.get('stored') is True
    out = {'ok': envelope.get('ok'), 'details': {**details,
           'fields': ['/' + key for key in envelope if key != 'verbs']}}
    fields = [('error', 1600), ('outcome', 800), ('rollback', 800), ('scope', 450),
              ('semantic_status', 160), ('restored', 160), ('execution', 1000),
              ('script', 500), ('native_diagnostics', 1600), ('native_diagnostics_omitted_matches', 160),
              ('native_output_omitted_bytes', 160), ('evidence', 2300),
              ('checks', 800), ('result', 4000), ('native_output', 1200),
              ('stderr', 700), ('advisory', 450), ('stdout', 1000),
              ('transaction', 700), ('rawUsage', 500), ('artifactCandidates', 400)]
    for key, allowance in fields:
        if key not in envelope:
            continue
        remaining = DETAIL_THRESHOLD - len(_encoded(out)) - len(key) - 64
        if remaining < 180:
            break
        budget = min(allowance, remaining)
        value = envelope[key]
        if key in ('stdout', 'stderr', 'error', 'advisory') and isinstance(value, str):
            if key == 'stdout':
                value = '\n'.join(line for line in value.splitlines() if not line.startswith('[verb] '))
            # Character count here includes JSON escaping, not only raw text.
            abbreviated = _brief_text(value, max(64, budget // 2), retained=retained)
            out[key] = _bounded(abbreviated, '/' + key, budget, retained=retained)
        elif key == 'evidence' and isinstance(value, list) and len(_encoded(value)) > budget:
            ledger = envelope.get('verbs', [])
            failed = {i + 1 for i, row in enumerate(ledger) if row.get('ok') is False}
            checked = {i + 1 for i, row in enumerate(ledger) if row.get('check_status')}
            def priority(item):
                row=item[1]
                if row.get('ledgerIndex') in failed or row.get('ok') is False or ('restored' in row and row['restored'] is not True) or row.get('restore_errors'):
                    return 0
                return 1 if row.get('ledgerIndex') in checked else 2
            projected=[]
            for index,row in sorted(enumerate(value),key=priority):
                room=budget-len(_encoded(projected))-160
                if room < 256:break
                projected.append(_bounded(row,'/evidence/'+str(index),min(room,1200),retained=retained))
            out[key]=projected+[ {('detail_pointer' if retained else 'unavailable_field'):'/evidence','entries':len(value)} ]
        else:
            out[key] = _bounded(value, '/' + key, budget, retained=retained)
    return out


def read_execution(directory, envelope):
    """Read an immutable detail through its recorded content identity only."""
    details = envelope.get('details', {})
    if details.get('stored') is not True:
        return envelope
    try:
        path = Path(details['path'])
        relative = path.relative_to(directory.resolve()).as_posix()
        if len(Path(relative).parts) != 2 or not relative.startswith('executions/'):
            raise ValueError('execution details must stay inside this run executions directory')
        path = regular_file(directory, relative)
        if (details.get('format') != 'returned_bridge_envelope_json'
                or path.stat().st_size != details.get('bytes') or path.stat().st_size > MAX_ARCHIVE_BYTES
                or digest(path) != details.get('sha256')):
            raise ValueError('execution detail integrity mismatch')
        raw = read_json(path, MAX_ARCHIVE_BYTES)
        if (not isinstance(raw, dict) or raw.get('ok') != envelope.get('ok')
                or raw.get('execution', {}).get('runtime_id') != envelope.get('execution', {}).get('runtime_id')):
            raise ValueError('execution detail does not match projected execution identity')
        return raw
    except (ValueError, OSError, KeyError, TypeError) as error:
        envelope['details_error'] = str(error) or type(error).__name__
        return envelope


def relative_file(value):
    if not isinstance(value, str) or not value or value.startswith('/') or re.search(r'[\\<>:"|?*\x00-\x1f$%]', value):
        raise ValueError('file must be a literal relative path with / separators')
    reserved = {'CON', 'PRN', 'AUX', 'NUL', *('COM' + i for i in '123456789¹²³'), *('LPT' + i for i in '123456789¹²³')}
    for part in value.split('/'):
        if part in ('', '.', '..') or part != part.strip() or part.endswith('.') or part.split('.')[0].rstrip().upper() in reserved:
            raise ValueError('file contains an unsafe/aliased path component')
    return value


def is_reparse(path):
    try:
        return path.is_symlink() or bool(getattr(path.lstat(), 'st_file_attributes', 0) & 0x400)
    except FileNotFoundError:
        return False


def regular_file(root, relative):
    if is_reparse(root):
        raise ValueError('declared root is a symlink/reparse point')
    path = root
    for part in relative_file(relative).split('/'):
        path = path / part
        if is_reparse(path):
            raise ValueError('symlinks/reparse points are not accepted in inputs/artifacts')
    if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError('file must stay inside its declared root')
    return path


def artifact_target(directory, check):
    """Validate existing ancestors BEFORE export, not only after it wrote bytes."""
    if is_reparse(directory):
        raise ValueError('run directory became a symlink/reparse point')
    path = directory
    parts = relative_file('artifacts/' + check['id'] + '/' + check['file']).split('/')
    for part in parts[:-1]:
        path = path / part
        if is_reparse(path):
            raise ValueError('artifact ancestor is a symlink/reparse point')
        path.mkdir(exist_ok=True)
    target = path / parts[-1]
    if target.exists() or is_reparse(target):
        raise ValueError('artifact already exists; refusing overwrite')
    return target


def visual_artifacts(directory, executions, checks):
    """Record run-local images from actual returned executions, not just checks.

    Image transfer is separate from execution success. Every read is content
    addressed and later attachment verifies the same bytes again.
    """
    rows, seen = [], set()

    def add(path, *, role=None, source=None, status='passed', error=None):
        key = str(path).casefold()
        if key in seen:
            return
        seen.add(key)
        row = {'id': 'visual-' + str(len(rows)), 'kind': 'render', 'status': status,
               'artifact': {'file': path}, 'semantic_status': 'unverified'}
        if role is not None:
            row['role'] = role
        if source is not None:
            row['source'] = source
        if error is not None:
            row['error'] = error
        rows.append(row)
        return row

    for envelope in executions:
        for candidate in envelope.get('artifactCandidates', []):
            value = candidate.get('path')
            if not isinstance(value, str) or not value.lower().endswith(('.png', '.jpg', '.jpeg', '.webp')):
                continue
            try:
                path = Path(value).resolve()
                relative = path.relative_to(directory.resolve()).as_posix()
                artifact = regular_file(directory, relative)
                row=add(relative, role=candidate.get('role'), source=candidate.get('source'))
                if row is not None:
                    row['artifact'].update(bytes=artifact.stat().st_size, sha256=digest(artifact))
            except Exception as error:
                add(value, role=candidate.get('role'), source=candidate.get('source'),
                    status='failed', error=_brief_text(str(error) or type(error).__name__))
    for check in checks:
        artifact = check.get('artifact', {})
        value = artifact.get('file')
        if check.get('status') == 'passed' and isinstance(value, str) and value.lower().endswith(('.png', '.jpg', '.jpeg', '.webp')):
            row=add(value, role='visual-check', source='manifest_check')
            if row is not None and 'bytes' in artifact and 'sha256' in artifact:
                row['artifact'].update(bytes=artifact['bytes'], sha256=artifact['sha256'])
    return rows


def manifest_input_root(path, manifest, base=None):
    value = manifest.get('input_root')
    # Inline manifests have no durable source directory: their anchor is the
    # DSH workspace supplied by the Host. File manifests keep their own folder.
    anchor = Path(base).resolve() if base is not None else Path(path).parent
    if value is None:
        root = anchor
    else:
        if not isinstance(value, str) or not value or '\x00' in value:
            raise ValueError('input_root must be an explicit directory path')
        root = Path(value)
        if not root.is_absolute():
            root = anchor / root
    # An explicitly selected root may itself use a junction or filesystem alias.
    # After resolving that root, regular_file checks every child against it.
    root = root.resolve()
    if not root.is_dir():
        raise ValueError('input_root must be an existing directory')
    return root


def manifest_inputs(manifest):
    """Same bounded file declarations used by the Host's DSH read-policy check."""
    inputs = [relative_file(manifest[key]) for key in ('hip', 'script') if key in manifest]
    libraries = manifest.get('hda_libraries', [])
    if not isinstance(libraries, list):
        raise ValueError('hda_libraries must be an array of relative HDA/OTL files')
    for library in libraries:
        name = relative_file(library)
        if not name.lower().endswith(('.hda', '.hdalc', '.hdanc', '.otl', '.otllc', '.otlnc')):
            raise ValueError('hda_libraries requires HDA/OTL files')
        inputs.append(name)
    if len(inputs) > INPUT_POLICY['maxFiles']:
        raise ValueError('Declared inputs exceed %d files' % INPUT_POLICY['maxFiles'])
    files = manifest.get('files', [])
    if not isinstance(files, list):
        raise ValueError('files must be an array of relative files or frame sequences')
    for item in files:
        if isinstance(item, str):
            inputs.append(relative_file(item))
        else:
            if not isinstance(item, dict) or set(item) - {'pattern', 'start', 'end', 'step'}:
                raise ValueError('File sequence requires pattern/start/end and optional positive step')
            pattern, start, end, step = item.get('pattern'), item.get('start'), item.get('end'), item.get('step', 1)
            if (not isinstance(pattern, str) or any(type(value) is not int for value in (start, end, step))
                    or not 0 < step <= 9007199254740991 or end < start or max(abs(start), abs(end)) > INPUT_POLICY['maxFrame']):
                raise ValueError('File sequence requires integer start <= end, positive step and bounded frames')
            tokens = list(re.finditer(r'\$F([0-9]*)(?![A-Za-z0-9])', pattern))
            padding = int(tokens[0][1] or 1) if len(tokens) == 1 else 0
            if (len(tokens) != 1 or not 1 <= padding <= INPUT_POLICY['maxPadding']
                    or tokens[0][1] and tokens[0][1] != str(padding)):
                raise ValueError('File sequence pattern requires exactly one $F or $F1..$F%d token' % INPUT_POLICY['maxPadding'])
            frames = range(start, end + 1, step)
            if len(frames) > INPUT_POLICY['maxFiles'] - len(inputs):
                raise ValueError('Declared inputs exceed %d files' % INPUT_POLICY['maxFiles'])
            token = tokens[0]
            inputs.extend(relative_file(pattern[:token.start()] + str(frame).zfill(padding) + pattern[token.end():])
                          for frame in frames)
        if len(inputs) > INPUT_POLICY['maxFiles']:
            raise ValueError('Declared inputs exceed %d files' % INPUT_POLICY['maxFiles'])
    if len(set(value.casefold() for value in inputs)) != len(inputs):
        raise ValueError('duplicate/aliased input file')
    return inputs


def inline_code_bytes(manifest):
    """The declared inline builder source, or None. Never executed here."""
    if 'code' not in manifest:
        return None
    value = manifest['code']
    if not isinstance(value, str) or not value.strip():
        raise ValueError('code must be a nonempty Python source string')
    try:
        data = value.encode('utf-8')
    except UnicodeEncodeError:
        raise ValueError('code must be valid UTF-8 text') from None
    if b'\x00' in data:
        raise ValueError('code must not contain NUL characters')
    if len(data) > INPUT_POLICY['maxInlineCodeBytes']:
        raise ValueError('code exceeds %d bytes' % INPUT_POLICY['maxInlineCodeBytes'])
    return data


def validate_manifest(data):
    """The sole syntax, sequence and check contract. No filesystem/HOM access."""
    if not isinstance(data, dict) or set(data) - {'script', 'hip', 'code', 'input_root', 'files', 'hda_libraries', 'checks'} \
            or not ({'script', 'hip', 'code'} & set(data)):
        raise ValueError('manifest requires script, hip and/or inline code, plus optional input_root/files/hda_libraries/checks')
    if {'script', 'code'} <= set(data):
        raise ValueError('manifest selects script or inline code, not both')
    if 'script' in data and not relative_file(data['script']).endswith('.py'):
        raise ValueError('script must be a trusted .py builder, not a HIP')
    if 'hip' in data and not relative_file(data['hip']).lower().endswith(('.hip','.hiplc','.hipnc')):
        raise ValueError('hip must be an explicit saved HIP file')
    if 'input_root' in data and (not isinstance(data['input_root'], str) or not data['input_root'].strip()):
        raise ValueError('input_root must be an explicit nonempty directory path')
    if inline_code_bytes(data) is not None and INLINE_SCRIPT in {name.casefold() for name in manifest_inputs(data)}:
        raise ValueError('declared inputs cannot reuse the inline script name ' + INLINE_SCRIPT)
    manifest_inputs(data)
    checks = data.get('checks', [])
    if not isinstance(checks, list) or len(checks) > 16:
        raise ValueError('checks must contain 0..16 explicit operations')
    ids = set()
    for check in checks:
        if not isinstance(check, dict) or set(check) - {'id', 'kind', 'node', 'frame', 'file', 'expect'}:
            raise ValueError('unknown check fields')
        ident = check.get('id')
        if not isinstance(ident, str) or not re.fullmatch(r'[a-z0-9_-]{1,48}', ident) or ident in ids:
            raise ValueError('check id must be unique lowercase ASCII letters/digits/_/-')
        relative_file(ident)
        ids.add(ident)
        node = check.get('node')
        if not isinstance(node, str) or not node.startswith('/'):
            raise ValueError('node must be an explicit absolute Houdini path')
        relative_file(node[1:])
        frame = check.get('frame')
        if type(frame) not in (int, float) or not math.isfinite(frame) or abs(frame) > 1000000:
            raise ValueError('frame must be explicit, finite and within +/-1000000')
        kind = check.get('kind')
        if kind not in ('cook', 'cache', 'render'):
            raise ValueError('kind must be cook/cache/render')
        if kind == 'cook':
            if 'file' in check:
                raise ValueError('cook does not write an artifact')
        else:
            filename = relative_file(check.get('file'))
            extensions = ('.bgeo', '.bgeo.sc') if kind == 'cache' else ('.bgeo', '.bgeo.sc', '.png', '.jpg', '.jpeg', '.tif', '.tiff', '.exr')
            if not filename.lower().endswith(extensions):
                raise ValueError('unsupported artifact extension for ' + kind)
        expected = check.get('expect', {})
        if not isinstance(expected, dict) or set(expected) - {'points', 'primitives'}:
            raise ValueError('expect accepts only points/primitives counts')
        if kind == 'render' and expected:
            raise ValueError('render does not certify geometry counts')
        if any(type(value) is not int or value < 0 for value in expected.values()):
            raise ValueError('expected counts must be nonnegative integers')
    data['checks'] = checks
    return data


def manifest_requirements(manifest):
    return [{'path': name, **({'max_bytes': 1024 * 1024} if name == manifest.get('script') else {})}
            for name in manifest_inputs(manifest)]


def plan_manifest_bytes(data, *, timeout=INPUT_POLICY['defaultTimeoutSeconds'], memory_mb=INPUT_POLICY['defaultMemoryMb']):
    """Describe declared files from Host-authorized bytes, without opening any."""
    sys.path.insert(0, str(ROOT / 'houdini/python3.11libs'))
    from dsh_worker_limits import validate_worker_budgets
    validate_worker_budgets(timeout, memory_mb)
    manifest = validate_manifest(decode_json(data))
    return {'schema_version': 1, 'manifest_sha256': hashlib.sha256(data).hexdigest(),
            'input_root': manifest.get('input_root', '.'),
            'files': manifest_requirements(manifest),
            'max_input_bytes': INPUT_POLICY['maxInputBytes'],
            'budgets': {'timeout_seconds': timeout, 'memory_mb': memory_mb}}


def load_manifest(path, *, expected_sha256=None, base=None):
    manifest = validate_manifest(read_json(path, expected_sha256=expected_sha256))
    input_root = manifest_input_root(path, manifest, base)
    size = 0
    for requirement in manifest_requirements(manifest):
        name = requirement['path']
        source = regular_file(input_root, name)
        size += source.stat().st_size
        if 'max_bytes' in requirement and source.stat().st_size > requirement['max_bytes']:
            raise ValueError('declared input exceeds %d bytes: %s' % (requirement['max_bytes'], name))
    if size > INPUT_POLICY['maxInputBytes']:
        raise ValueError('declared inputs exceed %d bytes' % INPUT_POLICY['maxInputBytes'])
    return manifest


_TEXTURE_LOAD_FAILURE = re.compile(rb"\[[0-9:]+\]\s+(?:(mantra):\s+)?Unable to load texture '(.+)'")
_NATIVE_LINE_LIMIT = 128 * 1024  # Includes a UTF-8 Windows extended-length path.
_NATIVE_DIAGNOSTIC_LIMIT = 16


def _scan_native_diagnostics(stream):
    """Collect distinct texture failures with bounded memory, including skipped preview text."""
    diagnostics, seen, omitted = [], set(), 0
    while raw := stream.readline(_NATIVE_LINE_LIMIT + 1):
        if len(raw) > _NATIVE_LINE_LIMIT:
            # Drain the remainder without interpreting its fragments as log lines.
            while raw and not raw.endswith(b'\n'):
                raw = stream.readline(_NATIVE_LINE_LIMIT + 1)
            continue
        message = raw.rstrip(b'\r\n')
        match = _TEXTURE_LOAD_FAILURE.fullmatch(message)
        if not match:
            continue
        # Husk is a delegate-agnostic renderer host. A command line elsewhere in
        # the output cannot identify the renderer that emitted this diagnostic.
        renderer, path = match[1] or b'unknown', match[2]
        key = (renderer, path)
        if key in seen:
            continue
        if len(diagnostics) >= _NATIVE_DIAGNOSTIC_LIMIT:
            omitted += 1
            continue
        seen.add(key)
        diagnostics.append({'kind': 'texture_load_failed', 'renderer': renderer.decode('ascii'),
                            'path': path.decode('utf-8', errors='replace'),
                            'message': message.decode('utf-8', errors='replace')})
    return diagnostics, omitted


def _execute_with_native_output(call):
    """Capture native/child-process output for exactly one Bridge execution.

    Bridge's redirect_stdout/stderr only sees Python text. Native renderers and
    their children inherit the worker's OS descriptors, so scope descriptor
    redirection to this synchronous call and restore both descriptors afterward.
    """
    with tempfile.TemporaryFile() as native_log:
        sys.stdout.flush()
        sys.stderr.flush()
        saved = [(fd, os.dup(fd)) for fd in (1, 2)]
        try:
            try:
                for fd, _backup in saved:
                    os.dup2(native_log.fileno(), fd)
                envelope = call()
            finally:
                sys.stdout.flush()
                sys.stderr.flush()
                for fd, backup in saved:
                    os.dup2(backup, fd)
        finally:
            for _fd, backup in saved:
                os.close(backup)
        # Scan the complete stream for confirmed failures, but retain only a
        # bounded head/tail preview in the execution evidence.
        edge = 128 * 1024
        native_log.seek(0, os.SEEK_END)
        size = native_log.tell()
        omitted = max(0, size - 2 * edge)
        native_log.seek(0)
        if not omitted:
            data = native_log.read()
        else:
            head = native_log.read(edge)
            marker = ('\n[native output omitted %d bytes; full stream was scanned for renderer diagnostics]\n' % omitted).encode('ascii')
            native_log.seek(-edge, os.SEEK_END)
            data = head + marker + native_log.read(edge)
        native_log.seek(0)
        diagnostics, omitted_matches = _scan_native_diagnostics(native_log)
    if data:
        envelope['native_output'] = data.decode('utf-8', errors='replace')
    if omitted:
        envelope['native_output_omitted_bytes'] = omitted
    if diagnostics:
        envelope['native_diagnostics'] = diagnostics
        envelope.setdefault('checks', []).append({'verb': 'native_renderer', 'status': 'failed'})
        checks = envelope.setdefault('outcome', {}).setdefault('checks', {})
        checks['failed'] = checks.get('failed', 0) + 1
    if omitted_matches:
        envelope['native_diagnostics_omitted_matches'] = omitted_matches
    return envelope


def _successful_execution_result(envelope):
    if not envelope['ok']:
        raise RuntimeError(envelope.get('error') or 'Bridge execution failed')
    diagnostics = envelope.get('native_diagnostics', [])
    if diagnostics:
        raise RuntimeError(diagnostics[0]['message'])
    return envelope.get('result')


def worker(request_file):
    # The caller has assigned this process to its limited Job before GO.
    request = read_json(request_file, MAX_ARCHIVE_BYTES)
    directory = request_file.parent
    result_file = directory / 'worker-result.json'
    result = {'ok': False, 'run_id': request['run_id'], 'phase': 'initialize', 'checks': [], 'scope': SCOPE}
    write_json(result_file, result)
    try:
        sys.path.insert(0, str(ROOT / 'houdini/python3.11libs'))
        import hou
        import dsh_bridge as bridge
        import dsh_hou_helpers as h
        import dsh_ownership
        session = 'isolated-' + request['run_id']
        result['runtime'] = {'houdini': hou.applicationVersionString(), 'runtime_id': bridge._RUNTIME_ID,
                             'execution_contract': bridge._EXECUTION_CONTRACT_VERSION,
                             'verb_catalog_sha256': bridge._VERB_CATALOG_HASH, 'owner_session': session}

        def execute(code, call, *, script=None):
            return _execute_with_native_output(
                lambda: bridge._execute(lambda: bridge.run_code(
                    code, owner_session=session, owner_call=call, script=script)))

        def retain(envelope, identifier):
            remaining = len(request['manifest']['checks']) - len(result['checks'])
            # Reserve room for future bounded projections and the outer report.
            # The raw fallback consumes one shared run budget, not 32 MiB per call.
            reserve = 65536 + len(_encoded(request).encode('utf-8')) + remaining * DETAIL_THRESHOLD * 80
            budget = MAX_ARCHIVE_BYTES - len(_encoded(result).encode('utf-8')) - reserve
            return execution_projection(directory, identifier, envelope, inline_budget=budget)

        def run():
            # Reserved driver initialization, on this worker's owning thread.
            # No existing scene is loaded/saved; $HIP only anchors new artifacts.
            if Path(hou.hipFile.path()).name.lower() != 'untitled.hip':
                raise RuntimeError('worker did not start with a new scene')
            hou.hipFile.setName((directory / 'scene.hip').as_posix())
            manifest = request['manifest']
            input_directory = directory / 'inputs'
            script = input_directory / manifest['script'] if 'script' in manifest else None
            snapshot = input_directory / manifest['hip'] if 'hip' in manifest else None
            for row in request['inputs']:
                if digest(regular_file(directory / 'inputs', row['file'])) != row['sha256']:
                    raise ValueError('staged input digest mismatch')
            sys.path.insert(0, str(input_directory))
            if script is not None:
                sys.path.insert(0, str(script.parent))
            if manifest.get('hda_libraries'):
                result['phase'] = 'hda_load'
                result['hda_libraries'] = []
                write_json(result_file, result)
                for name in manifest['hda_libraries']:
                    library = regular_file(input_directory, name)
                    # A current-HIP installation is discarded by hipFile.load.
                    # The scanned-library scope lives in this disposable worker.
                    try:
                        hou.hda.installFile(library.as_posix(), 'Scanned Asset Library Directories', force_use_assets=True)
                        definitions = hou.hda.definitionsInFile(library.as_posix())
                    except hou.Error as error:
                        raise ValueError(f'Cannot load declared HDA library {name}: {error}') from error
                    if not definitions:
                        raise ValueError(f'No definitions in declared HDA library {name}')
                    result['hda_libraries'].append({'file': name, 'types': [
                        definition.nodeTypeCategory().name() + '/' + definition.nodeTypeName() for definition in definitions]})
            result['phase'] = 'snapshot_load' if 'hip' in manifest else 'builder'
            write_json(result_file, result)
            if 'hip' in manifest:
                # Trusted driver import into this fresh disposable process only.
                # Attribution is to identities created by this exact load, never
                # to a path, pre-existing scene, or original user's live nodes.
                before={int(n.sessionId()) for n in hou.node('/').allSubChildren()}
                warnings=[]
                try:hou.hipFile.load(snapshot.as_posix(),suppress_save_prompt=True,ignore_load_warnings=False)
                except hou.LoadWarning as error:
                    from dsh_load_warnings import preview
                    original=str(error);excerpt,omitted=preview(original)
                    warning_file=directory/'load-warnings.txt';warning_file.write_text(original,encoding='utf-8')
                    warnings.append({'text':excerpt,'omitted_chars':omitted,'file':str(warning_file),'sha256':digest(warning_file)})
                if Path(hou.hipFile.path()).resolve()!=snapshot.resolve():raise ValueError('snapshot load did not select the copied HIP')
                with dsh_ownership.execution_owner(session,'snapshot_load'):
                    for parent in hou.node('/').children():
                        for node in parent.children():
                            if int(node.sessionId()) not in before:dsh_ownership.register_owned_node(node,exclude_ids=before)
                result['snapshot']={'path':str(snapshot),'sha256':digest(snapshot),'load_warnings':warnings,
                    'scope':'Copied saved state only; unsaved live edits and undeclared external dependencies are not represented.'}
            result['phase'] = 'builder'
            write_json(result_file, result)
            if script is not None:
                data = script.read_bytes()
                source_hash = hashlib.sha256(data).hexdigest()
                declared = next(row for row in request['inputs'] if row['file'] == manifest['script'])
                if source_hash != declared['sha256'] or len(data) != declared['bytes']:
                    raise ValueError('staged script changed before execution')
                record = {'path': str(script.resolve()), 'sha256': source_hash, 'bytes': len(data)}
                raw_builder = execute(data.decode('utf-8'), 'builder', script=record)
            else:
                raw_builder = execute('__result__={"snapshot_loaded":True}', 'snapshot_loaded')
            result['builder'] = retain(raw_builder, 'builder')
            _successful_execution_result(raw_builder)
            for check in manifest['checks']:
                row = {'id': check['id'], 'kind': check['kind'], 'node': check['node'], 'frame': check['frame'], 'status': 'running'}
                result['checks'].append(row)
                result['phase'] = 'check:' + check['id']
                write_json(result_file, result)
                try:
                    node = hou.node(check['node'])
                    if node is None:
                        raise ValueError('missing explicit output: ' + check['node'])
                    with dsh_ownership.execution_owner(session, check['id']):
                        dsh_ownership.require_owned(node, 'isolated check')
                    frame_code = f'set_timeline(current_frame={check["frame"]!r})\n'
                    if check['kind'] == 'render':
                        artifact = artifact_target(directory, check)
                        raw_execution = execute(frame_code + f'__result__=render_frame({node.path()!r},picture={str(artifact)!r},frame={check["frame"]!r})', check['id'])
                        row['execution'] = retain(raw_execution, 'check-' + check['id'])
                        rendered = _successful_execution_result(raw_execution)
                        if rendered.get('errors') or rendered.get('fresh') is not True:
                            raise ValueError('render did not produce a fresh error-free artifact')
                    else:
                        if node.type().category() != hou.sopNodeTypeCategory():
                            raise ValueError('cook/cache require a SOP output')
                        raw_execution = execute(frame_code + f'__result__=verify_network({node.parent().path()!r},output={node.path()!r},nodes=[{node.path()!r}])', check['id'])
                        row['execution'] = retain(raw_execution, 'check-' + check['id'])
                        geometry = _successful_execution_result(raw_execution)['geometry']
                        counts = {'points': geometry['points'], 'primitives': geometry['prims']}
                        row['geometry'] = counts
                        for name, value in check.get('expect', {}).items():
                            if counts[name] != value:
                                raise ValueError(f'{name}: actual={counts[name]}, expected={value}')
                        if check['kind'] == 'cache':
                            artifact = artifact_target(directory, check)
                            frozen = node.geometry().freeze(read_only=True)
                            frozen.saveToFile(str(artifact))
                            reread = hou.Geometry()
                            reread.loadFromFile(str(artifact))
                            if len(reread.points()) != counts['points'] or len(reread.prims()) != counts['primitives']:
                                raise ValueError('cache roundtrip counts changed')
                    if check['kind'] != 'cook':
                        file = regular_file(directory / 'artifacts', check['id'] + '/' + check['file'])
                        if file.stat().st_size <= 0:
                            raise ValueError('empty artifact')
                        row['artifact'] = {'file': 'artifacts/' + check['id'] + '/' + check['file'],
                                           'bytes': file.stat().st_size, 'sha256': digest(file)}
                    row['status'] = 'passed'
                except Exception as error:
                    row.update(status='failed', error=_brief_text(str(error) or type(error).__name__))
                    raise
                finally:
                    write_json(result_file, result)
            result.update(ok=True, phase='completed')
        bridge._execute(run)
    except BaseException as error:
        result['error'] = _brief_text(str(error) or type(error).__name__)
    write_json(result_file, result)
    return 0 if result['ok'] else 1


def check(manifest_path, hython, output_dir, *, trusted=False, timeout=INPUT_POLICY['defaultTimeoutSeconds'], memory_mb=INPUT_POLICY['defaultMemoryMb'], cancel_file=None, manifest_sha256=None, manifest_base=None, reserved_output=False):
    if trusted is not True:
        raise ValueError('explicit trusted=True/--trusted authorization is required to execute the builder and dependencies')
    manifest_path, hython, output_dir = Path(manifest_path).resolve(), Path(hython).resolve(), Path(output_dir).resolve()
    manifest = load_manifest(manifest_path, expected_sha256=manifest_sha256, base=manifest_base)
    input_root = manifest_input_root(manifest_path, manifest, manifest_base)
    declared_inputs = manifest_inputs(manifest)
    inline = inline_code_bytes(manifest)
    if reserved_output:
        # The Host created this exact directory exclusively before spawning.
        # Accept only that empty reservation; prior evidence is never overwritten.
        if not output_dir.is_dir() or is_reparse(output_dir):
            raise ValueError('reserved run directory is missing or is a link')
        if any(output_dir.iterdir()):
            raise ValueError('reserved run directory is not empty')
    else:
        output_dir.mkdir()  # exclusive run directory; never overwrite prior evidence
    cancel_file = Path(cancel_file).resolve() if cancel_file is not None else output_dir / 'cancel.request'
    run_id = uuid.uuid4().hex
    report = {'ok': False, 'run_id': run_id, 'phase': 'staging', 'finished':False,
              'cancel_file': str(cancel_file), 'scope': SCOPE}
    write_json(output_dir / 'report.json',report)
    inputs = []
    runtime_directory = None
    runtime_identity = None
    process = None
    try:
        for name in declared_inputs:
            source = regular_file(input_root, name)
            target = output_dir / 'inputs' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            before = digest(source)
            shutil.copy2(source, target)
            if digest(target) != before:
                raise ValueError('input changed during staging')
            inputs.append({'file': name, 'sha256': before, 'bytes': target.stat().st_size})
        request_manifest = manifest
        original_manifest = None
        if inline is not None:
            # Declared inline source becomes the same staged script a manifest
            # file would declare, and remains ordinary run evidence under
            # inputs/. The executed manifest never carries both script and code;
            # request.json keeps the original manifest (including code) beside it.
            target = output_dir / 'inputs' / INLINE_SCRIPT
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(inline)
            inputs.append({'file': INLINE_SCRIPT, 'sha256': hashlib.sha256(inline).hexdigest(),
                           'bytes': len(inline), 'origin': 'inline-code'})
            report['inline_source'] = {'file': INLINE_SCRIPT, 'sha256': hashlib.sha256(inline).hexdigest(),
                                       'bytes': len(inline),
                                       'scope': 'Declared inline code authorized from the manifest bytes; there is no separate source file.'}
            original_manifest = manifest
            request_manifest = {key: value for key, value in manifest.items() if key != 'code'}
            request_manifest['script'] = INLINE_SCRIPT
        request = {'run_id': run_id, 'manifest': request_manifest, 'input_root': str(input_root), 'inputs': inputs}
        if original_manifest is not None:
            request['original_manifest'] = original_manifest
        request_file = output_dir / 'request.json'
        write_json(request_file, request)
        runtime_parent = Path(tempfile.gettempdir()).resolve()
        runtime_directory = Path(tempfile.mkdtemp(prefix='dsh-isolated-runtime-', dir=runtime_parent))
        runtime_identity = runtime_directory.stat()
        report['runtime_environment'] = {'path': str(runtime_directory), 'cleaned': False}
        env = isolated_environment(runtime_directory, executable=hython if hython.is_file() else None)
        sys.path.insert(0, str(ROOT / 'houdini/python3.11libs'))
        from dsh_worker_limits import run_gated_worker
        process = run_gated_worker([str(hython), str(Path(__file__).resolve()), '--worker', str(request_file)],
                                  cwd=launch_directory(hython) if hython.is_file() else output_dir,
                                  env=env, timeout=timeout, memory_mb=memory_mb, cancel_file=cancel_file)
        report.update(phase='worker_result', worker=process)
        result_file = output_dir / 'worker-result.json'
        if result_file.exists():
            result = read_json(result_file, MAX_ARCHIVE_BYTES)
            if not isinstance(result, dict) or result.get('run_id') != run_id:
                raise ValueError('worker result identity mismatch')
            builder = read_execution(output_dir, result.get('builder', {}))
            checked_executions = [read_execution(output_dir, row.get('execution', {})) if isinstance(row, dict) else {}
                                  for row in result.get('checks', [])]
            result['visual_artifacts'] = visual_artifacts(output_dir, [builder, *checked_executions], result.get('checks', []))
            report['result'] = result
        else:
            result = {}
        if process['status'] == 'completed' and process.get('returncode') == 0 and result.get('ok') is True:
            runtime = result.get('runtime', {}).get('runtime_id')
            if (result.get('phase') != 'completed' or not isinstance(runtime, str)
                    or not re.fullmatch('[0-9a-f]{32}', runtime) or builder.get('ok') is not True
                    or builder.get('execution', {}).get('runtime_id') != runtime):
                raise ValueError('worker result lacks completed builder/runtime evidence')
            if 'hip' in manifest:
                snapshot=result.get('snapshot',{})
                hip_input = next(row for row in inputs if row['file'] == manifest['hip'])
                if (snapshot.get('sha256')!=hip_input['sha256']
                    or Path(snapshot.get('path','')).resolve()!=(output_dir/'inputs'/manifest['hip']).resolve()):
                    raise ValueError('worker snapshot source identity mismatch')
            rows = result.get('checks', [])
            if not isinstance(rows, list) or len(rows) != len(manifest['checks']):
                raise ValueError('worker result is missing checks')
            for expected, row, execution in zip(manifest['checks'], rows, checked_executions):
                if (not isinstance(row, dict) or any(row.get(key) != expected[key] for key in ('id', 'kind', 'node', 'frame'))
                        or row.get('status') != 'passed' or execution.get('ok') is not True
                        or execution.get('execution', {}).get('runtime_id') != runtime):
                    raise ValueError('worker result has incomplete/mismatched checks')
                if expected['kind'] != 'render':
                    checkpoint = execution.get('result', {})
                    if checkpoint.get('ok') is not True or checkpoint.get('nonempty') is not True:
                        raise ValueError('geometry checkpoint did not pass')
                    for name, value in expected.get('expect', {}).items():
                        actual = row.get('geometry', {}).get(name)
                        if type(actual) is not int or actual != value:
                            raise ValueError('worker geometry expectation mismatch')
                else:
                    rendered = execution.get('result', {})
                    if rendered.get('fresh') is not True or rendered.get('errors'):
                        raise ValueError('render checkpoint did not pass')
                if expected['kind'] != 'cook':
                    relative = 'artifacts/' + expected['id'] + '/' + expected['file']
                    artifact = row.get('artifact', {})
                    file = regular_file(output_dir, relative)
                    if file.stat().st_size <= 0 or artifact.get('file') != relative or artifact.get('sha256') != digest(file) or artifact.get('bytes') != file.stat().st_size:
                        raise ValueError('artifact integrity mismatch')
            report.update(ok=True, phase='completed')
        if not report['ok']:
            incomplete = (f"worker reported completed work but its process did not exit cleanly "
                          f"(status={process.get('status')}, returncode={process.get('returncode')}); "
                          'inspect the retained results before considering another execution'
                          if result.get('ok') is True and result.get('phase') == 'completed'
                          else 'worker did not complete all checks')
            report['error'] = result.get('error') or process.get('error') or incomplete
    except Exception as error:
        report.update(ok=False, error=_brief_text(str(error) or type(error).__name__))
    finally:
        if runtime_directory is not None:
            environment = report['runtime_environment']
            if process is not None and process.get('tree_reaped') is True:
                try:
                    # Remove only this invocation's exact mkdtemp identity after
                    # the owned Job reports zero processes, never a user run root.
                    current = runtime_directory.lstat()
                    if (runtime_directory.parent != runtime_parent
                            or not runtime_directory.name.startswith('dsh-isolated-runtime-')
                            or is_reparse(runtime_directory) or runtime_directory.resolve() != runtime_directory
                            or (current.st_dev, current.st_ino) != (runtime_identity.st_dev, runtime_identity.st_ino)):
                        raise ValueError('runtime temporary directory identity changed; retained')
                    shutil.rmtree(runtime_directory)
                    environment['cleaned'] = True
                except Exception as error:
                    environment['cleanup_error'] = str(error) or type(error).__name__
            else:
                environment['retained_reason'] = 'owned worker tree exit was not confirmed'
    observations = _observe_source_inputs(input_root, inputs, declared_inputs)
    statuses = {row['status'] for row in observations}
    # Inline code has no separate source file: its bytes were authorized by the
    # Host-supplied manifest hash before staging, so a code-only run has no
    # external source that can drift. Declared inputs keep their own observation.
    unchanged = (True if not declared_inputs else
                 False if 'changed' in statuses else
                 None if 'unavailable' in statuses or not observations else True)
    # The worker consumed the verified staged bytes. A source can subsequently
    # change, including an authorized save by this script; that is separate
    # evidence, not a replacement for the worker/checks' execution result.
    report.update(inputs=inputs, inputs_unchanged=unchanged,
                  input_observations=observations, finished=True)
    write_json(output_dir / 'report.json', report)
    return report


def status(directory, cancel=False):
    directory=Path(directory).resolve()
    report=read_json(directory/'report.json', MAX_ARCHIVE_BYTES)
    request=(read_json(directory/'request.json', MAX_ARCHIVE_BYTES) if (directory/'request.json').exists()
             else {'run_id':report.get('run_id'),'inputs':report.get('inputs',[])})
    if not re.fullmatch('[0-9a-f]{32}',str(report.get('run_id',''))):raise ValueError('invalid run report identity')
    if report.get('run_id')!=request.get('run_id'):raise ValueError('run report identity mismatch')
    cancel_file=Path(report.get('cancel_file',directory/'cancel.request'))
    if cancel and report.get('finished') is not True:
        write_json(cancel_file,{'run_id':request['run_id'],'action':'cancel_owned_worker'})
    progress=read_json(directory/'worker-result.json', MAX_ARCHIVE_BYTES) if (directory/'worker-result.json').exists() else None
    if progress is not None and progress.get('run_id')!=request['run_id']:raise ValueError('progress identity mismatch')
    result=report.get('result') or progress or {}
    def brief(value):
        if not isinstance(value,str) or len(value)<=2000:return value
        return value[:2000]+'\n[Longer error preview retained in report.json]'
    worker=report.get('worker')
    if isinstance(worker,dict):
        # The report keeps worker output and complete execution errors. Status
        # is a small machine-readable view, not a second execution ledger.
        worker={key:brief(value) if key=='error' else value for key,value in worker.items() if key!='output'}
    return {'ok':report.get('ok') is True,'run_id':request['run_id'],'finished':report.get('finished') is True,
        'phase':report.get('phase') if report.get('finished') else result.get('phase',report.get('phase')),
        'worker':worker, 'error':brief(report.get('error')),
        'cancel_requested':cancel_file.exists(),
        'inputs':report.get('inputs',request['inputs']),'inputs_unchanged':report.get('inputs_unchanged'),
        'input_observations':report.get('input_observations'),
        'snapshot':result.get('snapshot'),
        'checks':[{k:brief(r[k]) if k=='error' else r[k] for k in ('id','kind','node','frame','status','geometry','artifact','error') if k in r}
                  for r in result.get('checks',[])],
        'report':str(directory/'report.json'),'progress':str(directory/'worker-result.json'),
        'runtime_environment':report.get('runtime_environment'),
        'scope':'Last recorded run evidence, not a live-process liveness claim. Cancellation is a request until a terminal report confirms it. Large immutable execution details are referenced from the report.'}


def _exit_worker(code):
    """Finish only the disposable hython, after its work and report are done.

    USD cleanup can still schedule Work tasks during native library teardown.
    H22's observed shutdown failure is avoided by ending that concurrency here,
    without restricting the builder/checks or changing the caller environment.
    hou.exit is the documented non-graphical Houdini shutdown path; the actual
    worker code is preserved and the supervisor still verifies process exit.
    """
    import hou
    if hou.isUIAvailable():
        raise RuntimeError('Disposable worker shutdown requires a headless process')
    from pxr import Work
    Work.SetConcurrencyLimit(1)
    hou.exit(exit_code=code, suppress_save_prompt=True)
    raise RuntimeError('Houdini worker shutdown unexpectedly returned')


def main():
    if sys.argv[1:2] == ['--plan']:
        parser = argparse.ArgumentParser(description='Pure isolated input planning; no dependency reads or HOM')
        parser.add_argument('--timeout', type=float, default=INPUT_POLICY['defaultTimeoutSeconds'])
        parser.add_argument('--memory-mb', type=int, default=INPUT_POLICY['defaultMemoryMb'])
        args = parser.parse_args(sys.argv[2:])
        try:
            plan = plan_manifest_bytes(sys.stdin.buffer.read(MAX_MANIFEST_BYTES + 1), timeout=args.timeout, memory_mb=args.memory_mb)
            print(_encoded({'ok': True, 'plan': plan}))
            return 0
        except (ValueError, TypeError) as error:
            print(_encoded({'ok': False, 'phase': 'preflight', 'error': str(error)}))
            return 1
    if len(sys.argv) == 3 and sys.argv[1] == '--worker':
        if sys.stdin.readline().strip() != 'GO':
            return 2
        code = worker(Path(sys.argv[2]))
        _exit_worker(code)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=Path)
    parser.add_argument('--manifest-sha256', help='Host-authorized manifest bytes; reject edits before staging')
    parser.add_argument('--manifest-base', type=Path,
                        help='Base directory for a relative/absent input_root; default the manifest directory')
    parser.add_argument('--reserved-output', action='store_true',
                        help='The caller created this empty run directory exclusively before spawning')
    parser.add_argument('--hython', type=Path)
    parser.add_argument('--output-dir', required=True, type=Path)
    parser.add_argument('--trusted', action='store_true')
    parser.add_argument('--timeout', type=float, default=INPUT_POLICY['defaultTimeoutSeconds'])
    parser.add_argument('--memory-mb', type=int, default=INPUT_POLICY['defaultMemoryMb'])
    parser.add_argument('--cancel-file', type=Path)
    parser.add_argument('--status',action='store_true',help='Read durable progress/result without executing Houdini')
    parser.add_argument('--cancel',action='store_true',help='Request cancellation of this run only; does not start or retry work')
    args = parser.parse_args()
    if args.status or args.cancel:
        print(json.dumps(status(args.output_dir,cancel=args.cancel),ensure_ascii=False,separators=(',',':')))
        return 0
    if args.manifest is None or args.hython is None:parser.error('--manifest and --hython required for execution')
    try:
        result = check(args.manifest, args.hython, args.output_dir, trusted=args.trusted,
                       timeout=args.timeout, memory_mb=args.memory_mb, cancel_file=args.cancel_file,
                       manifest_sha256=args.manifest_sha256, manifest_base=args.manifest_base,
                       reserved_output=args.reserved_output)
    except Exception as error:
        result = {'ok': False, 'phase': 'preflight', 'error': str(error) or type(error).__name__}
    print(json.dumps(status(args.output_dir) if result.get('run_id') else result, ensure_ascii=False, separators=(',',':')))
    return 0 if result['ok'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
