"""Real HDA definition edits: old channels, multiple instances, preview and rollback."""

import hashlib
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'houdini/python3.11libs'))
import dsh_ownership
import hou
import dsh_bridge as b
import dsh_hou_helpers as h
import dsh_hda_interfaces as api


def run(code, owner='tool-author', read_only=False):
    result = b.run_code(code, owner_session=owner, owner_call='interface-test', read_only=read_only)
    assert result['ok'], result.get('error')
    return result.get('result')


def reject(fn, text):
    try:
        fn()
    except Exception as error:
        assert text in str(error), str(error)
    else:
        raise AssertionError('expected rejection: ' + text)


with tempfile.TemporaryDirectory(prefix='dsh-interface-') as temp:
    library = Path(temp) / 'test.hda'
    target = run(f"""
n = tab_create('/obj', 'subnet', name='interface_fixture')
__result__ = hda_create(n, 'dsh_fixture::interface::1.0', hda_file={str(library)!r})
""")['node']
    spec = [{'type': 'folder', 'name': 'controls', 'label': 'Controls', 'parms': [
        {'type': 'float', 'name': 'amount', 'default': 2.0},
        {'type': 'int', 'name': 'count', 'default': 3},
        {'type': 'menu', 'name': 'variant', 'default': 0,
         'menu': {'items': ['near', 'far'], 'labels': ['Near', 'Far']}},
        {'type': 'string', 'name': 'resource', 'default': 'relative'},
    ]}]
    run(f'hda_set_interface({target!r}, {spec!r}, keep_std=False)')
    second = run("__result__=tab_create('/obj', 'dsh_fixture::interface::1.0', name='second').path()")
    n, n2 = hou.node(target), hou.node(second)
    # Direct HOM here arranges adversarial fixture state, never a user HIP.
    n.parm('amount').setExpression('$F*0.5', hou.exprLanguage.Hscript)
    key = hou.Keyframe(); key.setFrame(1); key.setValue(7)
    n.parm('count').setKeyframe(key)
    n.parm('resource').set('$HIP/asset.bgeo'); n.parm('resource').lock(True)
    n2.parm('amount').set(4.0)
    before_states = api.parameter_states(n), api.parameter_states(n2)
    old_bytes = library.read_bytes()
    info = run(f'__result__=parameter_ui({target!r}, include_state=True)', read_only=True)
    assert info['parameter_states'] == before_states[0]
    revision = info['interface_sha256']
    edits = [{'op': 'update', 'name': 'amount', 'fields': {'label': 'Magnitude', 'default': 5.0, 'help': 'Unit distance'}},
             {'op': 'update', 'name': 'variant', 'fields': {'default': 1}},
             {'op': 'add', 'folder': 'controls', 'spec': {'type': 'toggle', 'name': 'enabled', 'default': True}}]
    call = f'hda_set_interface({target!r}, edits={edits!r}, expected_sha256={revision!r}'
    preview = run('__result__=' + call + ', dry_run=True)')
    assert preview['scene_writes'] == 0 and not preview['applied']
    assert library.read_bytes() == old_bytes and api.parameter_states(n) == before_states[0]
    envelope = b.run_code('__result__=' + call + ', dry_run=True)', owner_session='tool-author')
    assert envelope['transaction']['status'] == 'no_scene_change' and envelope['transaction']['source_executed'] is True, envelope
    assert envelope['transaction']['effects'] == 'none', envelope
    result = run('__result__=' + call + ')')
    assert result['current_state_preserved'] and len(result['affected_instances']) == 2
    for node, state in zip((n, n2), before_states):
        after = {p['name']: p for p in api.parameter_states(node)}
        assert all(after[p['name']] == p for p in state)
        assert node.parm('amount').parmTemplate().label() == 'Magnitude'
        assert node.parm('amount').parmTemplate().defaultValue() == (5.0,)
    third = run("__result__=tab_create('/obj', 'dsh_fixture::interface::1.0', name='new_defaults').path()")
    assert hou.node(third).evalParm('amount') == 5.0
    assert hou.node(third).evalParm('variant') == 1 and n.evalParm('variant') == n2.evalParm('variant') == 0
    assert hou.node(third).parm('variant').menuItems() == ('near', 'far')
    # Entire batch rejected, with byte-for-byte library/state preservation.
    snapshot = library.read_bytes()
    bad = b.run_code(call + ')', owner_session='tool-author')
    assert not bad['ok'] and 'stale interface' in bad['error']
    assert bad['transaction']['status'] == 'no_scene_change' and bad['transaction']['source_executed'] is True, bad
    assert bad['transaction']['effects'] == 'none', bad
    assert library.read_bytes() == snapshot
    revision = api.interface_revision(n)
    with dsh_ownership.execution_owner('tool-author', 'negative'):
        for bad_edits, message in [
            ([{'op': 'update', 'name': 'amount', 'fields': {'label': 'Never applied'}},
              {'op': 'update', 'name': 'missing', 'fields': {'label': 'x'}}], 'missing template'),
            ([{'op': 'update', 'name': 'amount', 'fields': {'name': 'renamed'}}], 'supported fields'),
            ([{'op': 'update', 'name': 'amount', 'fields': {'default': float('nan')}}], 'invalid literal'),
            ([{'op': 'update', 'name': 'variant', 'fields': {'default': 2}}], 'item index'),
            ([{'op': 'update', 'name': 'count', 'fields': {'min': 1.5}}], 'must be an integer'),
            ([{'op': 'add', 'spec': {'type': 'float', 'name': 'amount'}}], '重复'),
            ([{'op': 'add', 'spec': {'type': 'float', 'name': 'x', 'typo': 1}}], 'unknown fields'),
            ([{'op': 'add', 'spec': {'type': 'float', 'name': 'x', 'default': float('nan')}}], 'invalid literal'),
            ([{'op': 'add', 'spec': {'type': 'float', 'name': 'x', 'callback': 'pass'}}], 'unknown fields'),
            ([{'op': 'add', 'spec': {'type': 'int', 'name': 'x', 'default': 1.5}}], 'invalid literal'),
        ]:
            reject(lambda: h.hda_set_interface(n, edits=bad_edits, expected_sha256=revision), message)
            assert library.read_bytes() == snapshot
    # Definition affects all instances, even when the explicitly targeted node is owned.
    foreign = run("__result__=tab_create('/obj', 'dsh_fixture::interface::1.0', name='foreign').path()", owner='other')
    with dsh_ownership.execution_owner('tool-author', 'foreign'):
        edit = [{'op': 'update', 'name': 'amount', 'fields': {'help': 'Updated help'}}]
        reject(lambda: h.hda_set_interface(n, edits=edit, expected_sha256=revision), 'ownership guard')
    assert library.read_bytes() == snapshot
    hou.node(foreign).destroy()
    # Query and covered raw mutation remain rejected.
    denied = b.run_code(f'hda_set_interface({target!r}, edits={edit!r}, expected_sha256={revision!r})',
                        owner_session='tool-author', read_only=True)
    assert not denied['ok'] and 'read-only' in denied['error']
    denied = b.run_code(f'n=hou.node({target!r}); n.setParmTemplateGroup(n.parmTemplateGroup())',
                        owner_session='tool-author', allow_raw='cannot bypass')
    assert not denied['ok'] and 'cannot exempt' in denied['error']
    # Fail after disk write; restore loaded definition, disk bytes and old channels.
    original_restore = api._restore
    calls = []
    def fail_once(states):
        errors = original_restore(states)
        calls.append(1)
        return errors + (['injected restoration failure'] if len(calls) == 1 else [])
    try:
        api._restore = fail_once
        with dsh_ownership.execution_owner('tool-author', 'rollback'):
            reject(lambda: h.hda_set_interface(n, edits=edit, expected_sha256=revision), 'injected restoration failure')
    finally:
        api._restore = original_restore
    assert library.read_bytes() == snapshot and api.interface_revision(n) == revision
    assert n.parm('amount').keyframes() and n.parm('resource').isLocked()
    before_condition_keys = n.parm('count').keyframes()
    with dsh_ownership.execution_owner('tool-author', 'conditional'):
        result = h.hda_set_interface(n, edits=[{'op': 'update', 'name': 'count', 'fields': {
            'disable_when': '{ enabled == 0 }', 'hide_when': '{ enabled == 0 }'}}], expected_sha256=revision)
    assert n.parm('count').parmTemplate().conditionals()[hou.parmCondType.DisableWhen] == '{ enabled == 0 }'
    assert n.parm('count').keyframes() == before_condition_keys
    assert result['current_state_preserved']
    for node in (n, n2, hou.node(third)):
        node.destroy()
    hou.hda.uninstallFile(str(library))

# Repair must pick up changed domain code and aliases without opening a server.
import dsh_launcher as launcher
import dsh_hda_lifecycle as lifecycle
import dsh_network_boxes as boxes
import dsh_network_notes as notes
import dsh_ui_capture as capture
import dsh_package_discovery as discovery
import dsh_tool_catalog as catalog
import dsh_tool_packages as packages
import dsh_node_creation as creation
import dsh_parameter_values as values
import dsh_render as render
import dsh_hda_versions as versions
import dsh_execution as execution
reload_module = launcher.importlib.reload
stop_bridge, start_bridge = b.stop, b.start
events = []
fixture = run("__result__=tab_create('/obj','geo',name='repair_note_fixture').path()")
run(f"network_notes({fixture!r},[{{'name':'README','text':'Retain exact note ownership after repair'}}])")
note = hou.node(fixture).findStickyNote('README')
note_identity = note.sessionId()
note_registry = notes._OWNED_NOTES
stale_functions = [(api, 'parameter_states'), (lifecycle, '_interface_differences'),
    (boxes, 'collect_editor_obstacles'), (notes, 'apply_network_notes'), (capture, 'prepare_ui_capture'),
    (discovery, 'read_package_config'), (catalog, 'tool_catalog'), (packages, 'tool_package_create'),
    (creation, 'tab_create'), (values, 'set_parms'), (render, 'render_view'),
    (dsh_ownership, 'require_owned'), (versions, 'switch_version')]
selected_modules = {module for module, _name in stale_functions} | {h, execution}
original_functions = {(module, name): getattr(module, name) for module, name in stale_functions}
def reload_selected(module):
    events.append(module.__name__)
    return reload_module(module) if module in selected_modules else module
try:
    for module, name in stale_functions:
        setattr(module, name, lambda *args, **kwargs: 'stale domain module')
    b.stop = lambda: events.append('stop')
    def fake_start(*args):
        from types import SimpleNamespace
        events.append('start')
        return SimpleNamespace(server_port=args[0])
    b.start = fake_start
    launcher.importlib.reload = reload_selected
    launcher.restart_bridge()
    for module, name in stale_functions:
        assert getattr(module, name).__module__ == module.__name__, (module.__name__, name)
        assert getattr(module, name) is not original_functions[(module, name)]
    for module, name in ((creation, 'tab_create'), (values, 'set_parms'), (render, 'render_view')):
        # The facade wraps every public callable so aliases use the current
        # request dispatch; identity lives in the recorded implementation.
        assert getattr(h, name).__dsh_verb_implementation__ is getattr(module, name), \
            f'public export retained an old implementation: {module.__name__}.{name}'
        assert execution._VERBS[name] is getattr(module, name), 'dispatch retained an old implementation'
    assert events[0] == 'stop' and events[-1] == 'start', events
    for source, consumer in (('dsh_network_layout','dsh_network_boxes'),
            ('dsh_network_boxes','dsh_network_notes'), ('dsh_network_navigation','dsh_network_notes'),
            ('dsh_ownership','dsh_hda_lifecycle'), ('dsh_hda_interfaces','dsh_hda_lifecycle'),
            ('dsh_media_output','dsh_ui_capture'), ('dsh_package_discovery','dsh_tool_packages'),
            ('dsh_tool_catalog','dsh_execution'), ('dsh_tool_packages','dsh_execution')):
        assert events.index(source) < events.index(consumer), (source, consumer, events)
    assert notes.collect_editor_obstacles is boxes.collect_editor_obstacles
    assert packages.read_package_config is discovery.read_package_config
    assert notes._OWNED_NOTES is note_registry and note.sessionId() == note_identity
    assert notes.note_provenance(note, 'tool-author')['status'] == 'owned_current_session'
    run(f"network_notes({fixture!r},[{{'name':'README','text':'Actual repaired note operation'}}])")
    assert note.text() == 'Actual repaired note operation'
finally:
    launcher.importlib.reload = reload_module
    b.stop, b.start = stop_bridge, start_bridge
    for module, name in stale_functions:
        if getattr(module, name).__module__ != module.__name__:
            setattr(module, name, original_functions[(module, name)])

print('HDA interface preview/state/ownership/rollback/reload passed on ' + hou.applicationVersionString())
