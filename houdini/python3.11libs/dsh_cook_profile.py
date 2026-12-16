"""Measure a natural SOP output evaluation in a disposable hython builder."""
from time import perf_counter

import hou
from dsh_cook_control import require_evaluation


def _cook_rows(profile):
    # The native tree includes directory totals. Only timed node events have
    # their own cook count. Statistics are grouped by thread, then by frame.
    pending = [profile.stats()]
    rows = []
    while pending:
        item = pending.pop()
        pending.extend(item.get('children', ()))
        if item.get('type') != 'Nodes':
            continue
        events = [stats for frames in item['stats'].values() for stats in frames.values()
                  if stats.get('Cook Count')]
        if events:
            rows.append({'node': item['path'], 'cooks': sum(event['Cook Count'] for event in events),
                         'self_ms': round(sum(event.get('Cook (Self)', 0) for event in events), 3)})
    return sorted(rows, key=lambda row: row['self_ms'], reverse=True)


def _packed_prototypes(geometry):
    prototypes = {}
    for prim in geometry.iterPrimsOfType(hou.primType.PackedGeometry):
        identity = prim.intrinsicValue('geometryid')
        if identity not in prototypes:
            payload = prim.getEmbeddedGeometry()
            prototypes[identity] = {'sample_prim': prim.number(), 'placements': 0,
                                    'polygons': payload.countPrimType(hou.primType.Polygon),
                                    'primitives': payload.primCount()}
        prototypes[identity]['placements'] += 1
    return sorted(prototypes.values(), key=lambda row: row['polygons'], reverse=True)


def sample(node, edit=None, *, output_index=0, top=12):
    """Time an optional parameter edit and one public output read, in the same instance."""
    require_evaluation('SOP cook profile')
    if not isinstance(node, hou.SopNode):
        raise ValueError('sample requires a SOP node')
    if type(top) is not int or top < 0:
        raise ValueError('top must be a nonnegative integer')
    if hou.perfMon.isRecording():
        raise ValueError('A Performance Monitor recording is already running')
    profile = hou.perfMon.startProfile('SOP parameter edit')
    try:
        start = perf_counter()
        if edit is not None:
            edit()
        geometry = node.geometry(output_index)
        wall_ms = (perf_counter() - start) * 1000
    finally:
        profile.stop()
    if geometry is None or node.errors():
        raise ValueError(f'Failed output {node.path()}[{output_index}]: {node.errors()}')

    changed = _cook_rows(profile)
    prototypes = _packed_prototypes(geometry)
    return {'node': node.path(), 'output_index': output_index, 'frame': hou.frame(),
            'wall_ms': round(wall_ms, 3), 'recooked_nodes': len(changed), 'top_nodes': changed[:top],
            'points': geometry.pointCount(), 'primitives': geometry.primCount(),
            'polygons': geometry.countPrimType(hou.primType.Polygon),
            'packed_geometry_primitives': sum(row['placements'] for row in prototypes),
            'distinct_packed_geometry_ids': len(prototypes), 'top_packed_prototypes': prototypes[:top]}
