"""Run with hython. Exercise the manifest -> staged definition -> edited output path."""
import importlib.util
import json
from pathlib import Path
import tempfile

import hou


root = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('isolated_check', root / 'tools/isolated-houdini-check.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
hython = Path(hou.getenv('HFS')) / 'bin/hython.exe'

with tempfile.TemporaryDirectory() as directory:
    source = Path(directory)
    library = source / 'fixture.hda'
    obj = hou.node('/obj').createNode('geo', run_init_scripts=False)
    subnet = obj.createNode('subnet')
    box = subnet.createNode('box')
    out = next((child for child in subnet.children() if child.type().name() == 'output'), None)
    if out is None:
        out = subnet.createNode('output')
    out.setInput(0, box)
    packed = subnet.createNode('pack')
    packed.setInput(0, box)
    second = subnet.createNode('output')
    second.parm('outputidx').set(1)
    second.setInput(0, packed)
    box_name = box.name()
    asset = subnet.createDigitalAsset('dsh::profile_fixture::1.0', str(library),
                                      min_num_inputs=0, max_num_inputs=0)
    definition = asset.type().definition()
    definition.setMaxNumOutputs(2)
    group = definition.parmTemplateGroup()
    group.append(hou.FloatParmTemplate('width', 'Width', 1, default_value=(1.0,)))
    definition.setParmTemplateGroup(group)
    asset.allowEditingOfContents()
    asset.node(box_name).parm('sizex').setExpression('ch("../width")')
    definition.updateFromNode(asset)
    asset.matchCurrentDefinition()
    saved_node = asset.path()
    hou.hipFile.save(str(source / 'saved.hip'))
    asset.destroy()
    hou.hda.uninstallFile(str(library))

    code = """from pathlib import Path
from dsh_cook_profile import sample
parent = tab_create('/obj', 'geo')
node = tab_create(parent, 'dsh::profile_fixture::1.0')
assert Path(node.type().definition().libraryFilePath()).resolve() == (Path(__file__).parent / 'fixture.hda').resolve()
sample(node)
cached = sample(node)
edited = sample(node, lambda: set_parms(node, {'width': 2}))
assert node.geometry().boundingBox().sizevec()[0] == 2
packed = sample(node, output_index=1)
__result__ = {'cached': cached, 'edited': edited, 'packed': packed}
"""
    manifest = source / 'manifest.json'
    manifest.write_text(json.dumps({'hda_libraries': ['fixture.hda'], 'code': code}), encoding='utf-8')
    report = runner.check(manifest, hython, source / 'run', trusted=True)
    assert report['ok'] and report['inputs_unchanged'], report
    result = report['result']
    assert result['hda_libraries'] == [{'file': 'fixture.hda', 'types': ['Sop/dsh::profile_fixture::1.0']}]
    samples = result['builder']['result']
    assert samples['cached']['recooked_nodes'] == 0
    assert samples['edited']['recooked_nodes'] > 0 and samples['edited']['polygons'] == 6
    assert any(row['node'].endswith('/' + box_name) and row['self_ms'] > 0
               for row in samples['edited']['top_nodes'])
    assert samples['packed']['packed_geometry_primitives'] == samples['packed']['distinct_packed_geometry_ids'] == 1
    assert samples['packed']['top_packed_prototypes'][0]['polygons'] == 6

    # A saved HIP may remember the author's old library path.
    library.rename(source / 'relocated.hda')
    inspect = f"""from pathlib import Path
n = hou.node({saved_node!r})
assert n.geometry().primCount() == 6
__result__ = Path(n.type().definition().libraryFilePath()).resolve() == (Path(__file__).parent / 'relocated.hda').resolve()
"""
    manifest.write_text(json.dumps({'hda_libraries': ['relocated.hda'], 'hip': 'saved.hip',
                                    'code': inspect}), encoding='utf-8')
    reopened = runner.check(manifest, hython, source / 'reopened', trusted=True)
    assert reopened['ok'] and reopened['result']['builder']['result'] is True, reopened
    assert "'unicodeescape' codec can't decode" not in reopened['worker']['output']

    (source / 'invalid.hda').write_bytes(b'not an asset definition')
    manifest.write_text(json.dumps({'hda_libraries': ['invalid.hda'], 'code': 'raise AssertionError("ran builder")'}))
    invalid = runner.check(manifest, hython, source / 'invalid', trusted=True)
    assert not invalid['ok'] and invalid['result']['phase'] == 'hda_load'
    assert 'invalid.hda' in invalid['error'] and not invalid['result'].get('builder')
