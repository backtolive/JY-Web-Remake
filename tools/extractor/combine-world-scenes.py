"""Combine world + scene previews into a single content package with portals.
Usage: python tools/extractor/combine-world-scenes.py <original-directory> [scene-ids...]
Defaults to scenes 1 and 53 if no IDs specified.
Outputs to assets/generated/combined-world/."""
import sys, struct, json, base64, hashlib
from pathlib import Path
from importlib.util import spec_from_file_location, module_from_spec

_spec = spec_from_file_location('scene_rle', Path(__file__).with_name('decode-scene-region.py'))
_decoder = module_from_spec(_spec)
_spec.loader.exec_module(_decoder)
decode, png = _decoder.decode, _decoder.png

def load_world(root):
    """Load world map data (same logic as prepare-world-preview.py)."""
    names = ['EARTH.002', 'SURFACE.002', 'BUILDING.002', 'BUILDX.002', 'BUILDY.002',
             'MMAP.IDX', 'MMAP.GRP', 'MMAP.COL', 'RANGER.IDX', 'RANGER.GRP']
    data = {n: (root / n).read_bytes() for n in names}
    sha = lambda b: hashlib.sha256(b).hexdigest()
    layers = {}
    for n in names[:5]:
        if len(data[n]) != 480 * 480 * 2:
            raise ValueError('WORLD_LAYER_SIZE:' + n)
        layers[n] = struct.unpack('<230400h', data[n])
    idx = struct.unpack('<' + str(len(data['MMAP.IDX']) // 4) + 'I', data['MMAP.IDX'])
    last = next(i for i in range(len(idx) - 1, -1, -1) if idx[i])
    # Ground + surface + building images
    tile_ids = sorted(set(t for n in names[:3] for t in layers[n] if t > 0))
    images = []
    for tile in tile_ids:
        if tile % 2:
            raise ValueError('WORLD_ODD_ID')
        r = tile // 2
        if r > last:
            continue
        a = idx[r - 1] if r else 0
        b = idx[r]
        raw = data['MMAP.GRP'][a:b]
        im = decode(raw, data['MMAP.COL'])
        image = png(im['width'], im['height'], im['rgba'])
        images.append({
            'tileValue': tile, 'assetId': f'local.world:tile/{tile}',
            'width': im['width'], 'height': im['height'],
            'xOffset': im['xOffset'], 'yOffset': im['yOffset'],
            'sha256': sha(image),
            'dataUri': 'data:image/png;base64,' + base64.b64encode(image).decode(),
        })
    blocked = [y * 480 + x for y in range(480) for x in range(480)
               if x < 10 or y < 10 or x > 470 or y > 470
               or layers['BUILDX.002'][y * 480 + x] != 0 or layers['BUILDY.002'][y * 480 + x] != 0]
    # Scene 1 entrance (world coordinates); nudge to a free cell if the raw
    # entrance is on a blocked tile so the player spawns walkable.
    ends = struct.unpack('<6I', data['RANGER.IDX'])
    scene1_offset = ends[2] + 52
    ex, ey = struct.unpack_from('<2h', data['RANGER.GRP'], scene1_offset + 20)
    blocked_set = set(blocked)
    entry = (ex, ey)
    if not (0 <= ex < 480 and 0 <= ey < 480) or ey * 480 + ex in blocked_set:
        for radius in range(0, 16):
            for dx in range(-radius, radius + 1):
                for dy in range(-radius, radius + 1):
                    cx, cy = ex + dx, ey + dy
                    if 0 <= cx < 480 and 0 <= cy < 480 and cy * 480 + cx not in blocked_set:
                        entry = (cx, cy)
                        break
                else:
                    continue
                break
    return {
        'layers': layers, 'images': images, 'blocked': blocked,
        'entry': entry, 'sha': sha, 'data': data,
    }

def load_scene(root, scene_id):
    """Load a single scene's ground + building layers, tile images, and NPC slots from ALLDEF."""
    sha = lambda b: hashlib.sha256(b).hexdigest()
    sdx_name = f'SDX{scene_id:03d}'
    smp_name = f'SMP{scene_id:03d}'
    sdx = (root / sdx_name).read_bytes()
    smp = (root / smp_name).read_bytes()
    palette = (root / 'MMAP.COL').read_bytes()
    allsin = (root / 'ALLSIN.GRP').read_bytes()
    alldef = (root / 'ALLDEF.GRP').read_bytes()
    ranger_idx = (root / 'RANGER.IDX').read_bytes()
    ranger_grp = (root / 'RANGER.GRP').read_bytes()

    idx = struct.unpack('<' + str(len(ranger_idx) // 4) + 'I', ranger_idx)
    scene_section_offset = idx[3] if len(idx) > 3 else 0
    record_offset = scene_section_offset + scene_id * 52
    ex, ey = struct.unpack_from('<2h', ranger_grp, record_offset + 20)
    name_bytes = ranger_grp[record_offset + 2:record_offset + 12]
    nul = name_bytes.find(0)
    name = name_bytes[:nul if nul >= 0 else 10].decode('big5', errors='replace')

    layer_size = 4096 * 2
    scene_map_offset = scene_id * 49152
    ground_raw = allsin[scene_map_offset: scene_map_offset + layer_size]
    building_raw = allsin[scene_map_offset + layer_size: scene_map_offset + 2 * layer_size]
    ground = struct.unpack('<4096h', ground_raw)
    building = struct.unpack('<4096h', building_raw)

    sdx_entries = struct.unpack('<' + str(len(sdx) // 4) + 'I', sdx)
    last = next((i for i in range(len(sdx_entries) - 1, -1, -1) if sdx_entries[i]), -1)
    tile_ids = sorted(set(t for t in ground + building if t > 0))
    images = []
    for tile in tile_ids:
        if tile % 2:
            continue
        r = tile // 2
        if r > last:
            continue
        a = sdx_entries[r - 1] if r > 0 else 0
        b = sdx_entries[r]
        if not (0 <= a < b <= len(smp)):
            continue
        raw = smp[a:b]
        im = decode(raw, palette)
        image = png(im['width'], im['height'], im['rgba'])
        images.append({
            'tileValue': tile, 'assetId': f'local.scene{scene_id}:tile/{tile}',
            'width': im['width'], 'height': im['height'],
            'xOffset': im['xOffset'], 'yOffset': im['yOffset'],
            'sha256': sha(image),
            'dataUri': 'data:image/png;base64,' + base64.b64encode(image).decode(),
        })
    blocked = [y * 64 + x for y in range(64) for x in range(64) if building[y * 64 + x] != 0]
    # NPC positions from ALLDEF DData[scene, slot, field] (200 slots × 11 int16).
    # Per kys_main.pas interaction logic (CallEvent(DData[scene,slot,2])):
    #   f2  = NPC dialogue event ID (the event triggered on interaction)
    #   f9  = x coordinate (0..57)
    #   f10 = y coordinate (0..56)
    # NPCs may stand on building tiles (inside buildings), so we do NOT skip blocked
    # cells — reachability is handled by game interaction logic, not here.
    alldef_view = struct.unpack('<' + str(len(alldef) // 2) + 'h', alldef)
    npcs = []
    scene_alldef_offset = scene_id * 2200  # 200 slots * 11 fields
    for slot in range(200):
        field_offset = scene_alldef_offset + slot * 11
        if field_offset + 11 > len(alldef_view):
            break
        event_id = alldef_view[field_offset + 2]  # f2: dialogue event
        if event_id > 0:
            nx = alldef_view[field_offset + 9]     # f9: x
            ny = alldef_view[field_offset + 10]    # f10: y
            if 0 <= nx < 64 and 0 <= ny < 64:
                npcs.append({'slot': slot, 'x': nx, 'y': ny, 'event': event_id})
    # Entry: nudge the RANGER entrance to a free, non-NPC cell so portals/destinations are walkable.
    blocked_set = set(blocked)
    npc_cells = {n['y'] * 64 + n['x'] for n in npcs}
    entry = (ex, ey)
    if not (0 <= ex < 64 and 0 <= ey < 64) or ey * 64 + ex in blocked_set or ey * 64 + ex in npc_cells:
        for radius in range(0, 16):
            for dx in range(-radius, radius + 1):
                for dy in range(-radius, radius + 1):
                    cx, cy = ex + dx, ey + dy
                    if 0 <= cx < 64 and 0 <= cy < 64 and cy * 64 + cx not in blocked_set \
                       and cy * 64 + cx not in npc_cells:
                        entry = (cx, cy)
                        break
                else:
                    continue
                break
    return {
        'ground': ground, 'building': building, 'images': images,
        'blocked': blocked, 'entry': entry, 'name': name,
        'npcs': npcs, 'sha': sha, 'sdx': sdx, 'smp': smp,
    }

def load_scene_entrances(root):
    """Extract ALL scene entrance/exit positions from RANGER.GRP section 2 (TScence).
    Returns list of (scene_id, world_x, world_y, scene_entry_x, scene_entry_y,
    exit_points, name).
      world_x,world_y = MainEntrance (the door, often on a building tile).
      scene_entry      = Entrance (where the player spawns in the scene).
      exit_points      = the original ExitY/ExitX array (up to 3 points, scene coords)
                         — the scene's actual doorway (with width) at specific coords.
    Coordinate convention (validated against known-correct positions): a position is
    (X, Y) = (first field, second field). For the exit array, field[16+i] is X and
    field[19+i] is Y (the Pascal names ExitY/ExitX are swapped relative to usage)."""
    data = (root / 'RANGER.GRP').read_bytes()
    idx = (root / 'RANGER.IDX').read_bytes()
    sections = struct.unpack('<' + str(len(idx) // 4) + 'I', idx)
    scene_base = sections[2]
    scene_count = (sections[3] - scene_base) // 52
    results = []
    for s in range(scene_count):
        off = scene_base + s * 52
        name_bytes = data[off + 2:off + 12]
        nul = name_bytes.find(0)
        name = name_bytes[:nul if nul >= 0 else 10].decode('big5', errors='replace')
        wx, wy = struct.unpack_from('<2h', data, off + 20)   # fields 10-11: world door
        sx, sy = struct.unpack_from('<2h', data, off + 28)   # fields 14-15: scene entry
        exit_points = []
        for i in range(3):
            ex = struct.unpack_from('<h', data, off + 32 + i * 2)[0]  # field[16+i] = X
            ey = struct.unpack_from('<h', data, off + 38 + i * 2)[0]  # field[19+i] = Y
            if 0 < ex < 64 and 0 < ey < 64:
                exit_points.append((ex, ey))
        if 0 < wx < 480 and 0 < wy < 480:
            results.append((s, wx, wy, sx, sy, exit_points, name))
    return results

def resolve_world_entrance(wx, wy, world_blocked):
    """Resolve the world door (RANGER MainEntrance, usually on a building tile) to the
    walkable road cell in front of it. The door is 1 tile offset from the actual road;
    we pick the adjacent free cell (cardinal direction) with the highest LOCAL OPENNESS
    (free-cell count in a 7x7 window) — the main road is the most open area. Validated
    against known-correct positions:
      河洛客棧 (359,228)->(359,229), 主角的家 (356,235)->(357,235), 福威鏢局 (368,258)->(369,258)."""
    W = 480
    def blocked(x, y):
        return not (0 <= x < W and 0 <= y < W) or (y * W + x) in world_blocked
    if not blocked(wx, wy):
        return (wx, wy)
    def openness(x, y, r=3):
        c = 0
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                if not blocked(x + dx, y + dy):
                    c += 1
        return c
    best = None
    for dx, dy in ((0, 1), (1, 0), (0, -1), (-1, 0)):
        nx, ny = wx + dx, wy + dy
        if blocked(nx, ny):
            continue
        o = openness(nx, ny)
        if best is None or o > best[0]:
            best = (o, nx, ny)
    if best is None:
        for r in range(1, 8):
            for dx in range(-r, r + 1):
                for dy in range(-r, r + 1):
                    cx, cy = wx + dx, wy + dy
                    if not blocked(cx, cy):
                        return (cx, cy)
        return (wx, wy)
    return (best[1], best[2])

def make_exit_portals(exit_points, entry_x, entry_y, occupied, world_map_id, to_x, to_y):
    """Create exit portal cells from the ORIGINAL RANGER.GRP TScence exit points
    (ExitY/ExitX array, up to 3 points). These are the scene's actual doorway — with
    width and at specific coordinates (NOT the 64x64 boundary, since some scenes do not
    fill the full grid). Any blocked point is nudged to a nearby free cell. If no valid
    points remain, fall back to the entry position.
    """
    W = H = 64
    is_free = lambda x, y: (y * W + x) not in occupied
    portals = []
    seen = set()
    for (px, py) in exit_points:
        if not (0 <= px < W and 0 <= py < H):
            continue
        if not is_free(px, py):
            for r in range(0, 6):
                found = False
                for dx in range(-r, r + 1):
                    for dy in range(-r, r + 1):
                        cx, cy = px + dx, py + dy
                        if 0 <= cx < W and 0 <= cy < H and is_free(cx, cy):
                            px, py = cx, cy
                            found = True
                            break
                    if found:
                        break
        if (px, py) not in seen:
            seen.add((px, py))
            portals.append({'x': px, 'y': py, 'mapId': world_map_id, 'toX': to_x, 'toY': to_y})
    if not portals:
        portals.append({'x': entry_x, 'y': entry_y, 'mapId': world_map_id, 'toX': to_x, 'toY': to_y})
    return portals

def main():
    if len(sys.argv) < 2:
        print('Usage: python tools/extractor/combine-world-scenes.py <original-directory> [full-scene-ids...]')
        print('  All scenes get portals at original RANGER.GRP positions.')
        print('  Only listed scene-ids get full tile data + NPCs (default: 1,53).')
        sys.exit(1)
    root = Path(sys.argv[1])
    if len(sys.argv) > 2 and sys.argv[2] == 'all':
        full_scene_ids = None  # all scenes with valid world entrances
    elif len(sys.argv) > 2:
        full_scene_ids = [int(x) for x in sys.argv[2:]]
    else:
        full_scene_ids = [1, 53]
    out = Path('assets/generated/combined-world')

    print(f'Loading world map...')
    world = load_world(root)
    print(f'  {len(world["images"])} world images, {len(world["blocked"])} blocked cells')

    # Load ALL scene entrances from RANGER.GRP (original positions)
    all_entrances = load_scene_entrances(root)
    print(f'  {len(all_entrances)} scenes with world entrances')
    if full_scene_ids is None:
        full_scene_ids = [s for s, wx, wy, sx, sy, exit_points, name in all_entrances]
        print(f'  "all" -> {len(full_scene_ids)} full scenes')

    # Load full tile data only for specified scenes
    scenes = {}
    for sid in full_scene_ids:
        try:
            print(f'Loading scene {sid} (full)...')
            scenes[sid] = load_scene(root, sid)
            print(f'  scene {sid}: {len(scenes[sid]["images"])} images')
        except Exception as e:
            print(f'  scene {sid}: SKIPPED ({e})')

    # Build combined content package
    pid = 'local.original.combined-world'
    world_map_id = pid + ':map/world'
    maps = [{
        'id': world_map_id, 'name': '世界地圖',
        'width': 480, 'height': 480,
        'blocked': world['blocked'], 'npcs': [],
        'portals': [],
    }]
    placeholder_event_id = pid + ':event/npc-placeholder'
    placeholder_dialogue_id = pid + ':dialogue/npc-placeholder'
    world_blocked = set(world['blocked'])

    # Place portals at ORIGINAL scene entrance positions from RANGER.GRP
    # Full scenes get tile data + NPCs; others get minimal placeholder maps.
    scene_map_ids = {}
    for sid, wx, wy, sx, sy, exit_points, name in all_entrances:
        mid = f'{pid}:map/scene{sid}'
        scene_map_ids[sid] = mid
        # World portal: resolve the door (RANGER MainEntrance, on a building tile) to
        # the walkable road cell in front of it (the door is 1 tile offset from the road).
        portal_x, portal_y = resolve_world_entrance(wx, wy, world_blocked)
        # Scene entry: use original RANGER.GRP position, nudge if blocked/NPC
        entry_x, entry_y = sx, sy
        if sid in scenes:
            scene_blocked = set(scenes[sid]['blocked'])
            npc_cells = {n['y'] * 64 + n['x'] for n in scenes[sid]['npcs']}
            occupied = scene_blocked | npc_cells
            if not (0 <= entry_x < 64 and 0 <= entry_y < 64) or entry_y * 64 + entry_x in occupied:
                for r in range(0, 16):
                    found = False
                    for dx in range(-r, r+1):
                        for dy in range(-r, r+1):
                            cx, cy = entry_x+dx, entry_y+dy
                            if 0 <= cx < 64 and 0 <= cy < 64 and cy*64+cx not in occupied:
                                entry_x, entry_y = cx, cy
                                found = True
                                break
                        if found: break
                    if found: break
        else:
            # Placeholder scene: just use (32, 32) as entry
            entry_x, entry_y = 32, 32

        maps[0]['portals'].append({
            'x': portal_x, 'y': portal_y, 'mapId': mid,
            'toX': entry_x, 'toY': entry_y,
        })

        if sid in scenes:
            # Full scene with tile data + NPCs
            npcs = [
                {'id': f'{pid}:npc-{sid}-{n["slot"]}', 'x': n['x'], 'y': n['y'],
                 'eventId': placeholder_event_id}
                for n in scenes[sid]['npcs']
            ]
            scene_blocked = set(scenes[sid]['blocked'])
            npc_cells = {n['y'] * 64 + n['x'] for n in scenes[sid]['npcs']}
            occupied = scene_blocked | npc_cells
            # Exit: use the ORIGINAL RANGER.GRP TScence exit points (ExitY/ExitX array,
            # up to 3 points) — the scene's actual doorway (with width) at specific
            # coords, not the 64x64 boundary.
            exit_portals = make_exit_portals(exit_points, entry_x, entry_y, occupied,
                                             world_map_id, portal_x, portal_y)
            maps.append({
                'id': mid, 'name': f'場景 {sid}：{name}',
                'width': 64, 'height': 64,
                'blocked': scenes[sid]['blocked'],
                'npcs': npcs,
                'portals': exit_portals,
            })
            ex_desc = ','.join(f"({pp['x']},{pp['y']})" for pp in exit_portals)
            print(f'  Full portal: world({portal_x},{portal_y}) -> scene{sid} entry({entry_x},{entry_y}); '
                  f'scene{sid} exit[{len(exit_portals)} cells] {ex_desc} -> world({portal_x},{portal_y})')
        else:
            # Minimal placeholder scene (no tile data, just a return portal)
            maps.append({
                'id': mid, 'name': f'場景 {sid}：{name}（未載入）',
                'width': 64, 'height': 64,
                'blocked': [y * 64 + x for y in range(64) for x in range(64)
                            if x < 1 or y < 1 or x > 62 or y > 62],
                'npcs': [],
                'portals': [{'x': entry_x, 'y': entry_y, 'mapId': world_map_id,
                             'toX': portal_x, 'toY': portal_y}],
            })

    # World projected map (always included - needed for world rendering)
    world_layers = []
    sha = world['sha']
    data = world['data']
    for n, lid, proj in [('EARTH.002', 'world-ground', 'ground'),
                          ('SURFACE.002', 'world-surface', 'billboard'),
                          ('BUILDING.002', 'world-building', 'billboard')]:
        raw = data[n]
        world_layers.append({
            'id': lid, 'projection': proj,
            'data': base64.b64encode(raw).decode(), 'sha256': sha(raw),
        })
    world_projected = {
        'mapId': world_map_id,
        'projectedMap': {
            'version': 1, 'width': 480, 'height': 480,
            'images': world['images'],
            'layers': world_layers,
        },
    }

    # Scene projected maps: written as SEPARATE files for lazy loading
    scene_projected_files = {}
    for sid in full_scene_ids:
        if sid not in scenes:
            continue
        ground_raw = struct.pack('<4096h', *scenes[sid]['ground'])
        building_raw = struct.pack('<4096h', *scenes[sid]['building'])
        scene_pm = {
            'mapId': scene_map_ids[sid],
            'projectedMap': {
                'version': 1, 'width': 64, 'height': 64,
                'images': scenes[sid]['images'],
                'layers': [
                    {'id': f'scene{sid}-ground', 'projection': 'ground',
                     'data': base64.b64encode(ground_raw).decode(), 'sha256': sha(ground_raw)},
                    {'id': f'scene{sid}-building', 'projection': 'billboard',
                     'data': base64.b64encode(building_raw).decode(), 'sha256': sha(building_raw)},
                ],
            },
        }
        scene_projected_files[sid] = scene_pm
        print(f'  Scene {sid} projected map: {len(scenes[sid]["images"])} images, 64x64')

    pkg = {
        'manifest': {
            'id': pid, 'version': '0.1.0', 'schemaVersion': 1, 'runtimeVersion': '0.1.0',
            'kind': 'base', 'classification': 'original-derived',
            'license': 'Local original data only; redistribution not authorized',
            'ruleset': 'community-combined-world-v1', 'priority': 0, 'dependencies': [],
        },
        'entry': {'mapId': world_map_id, 'x': world['entry'][0], 'y': world['entry'][1]},
        'maps': maps,
        'events': [{'id': placeholder_event_id,
                    'steps': [{'op': 'say', 'dialogueId': placeholder_dialogue_id}, {'op': 'end'}]}],
        'dialogues': [{'id': placeholder_dialogue_id,
                       'text': '（此處為原版場景 NPC；互動將觸發對應的原版事件。）', 'speaker': '引路人'}],
        'items': [], 'patches': [],
    }

    bundle = {
        'package': pkg,
        'projectedMaps': [world_projected],
        'sceneProjectedFiles': {scene_map_ids[sid]: f'scene-projected-{sid:03d}-{sha(json.dumps(scene_projected_files[sid], ensure_ascii=True, separators=(",",":")).encode())[:8]}.local.json' for sid in scene_projected_files},
        'previewNotes': [
            f'結合世界地圖（480×480）＋{len(all_entrances)} 個場景入口（RANGER.GRP 原版座標）。',
            f'完整場景（tile+NPC）：{sum(1 for s in full_scene_ids if s in scenes)} 個；其餘為佔位場景。',
            f'場景 tile 數據按需載入（scene-projected-{sid}.json）。',
            '3D 模型暫擱；事件未接入。',
        ],
        'provenance': {
            'converterVersion': '0.3.0', 'confidence': 'Community Implementation',
            'worldEntry': list(world['entry']),
            'fullScenes': {str(sid): {'name': scenes[sid]['name'], 'entry': list(scenes[sid]['entry'])} for sid in full_scene_ids if sid in scenes},
            'totalSceneEntrances': len(all_entrances),
            'sources': [
                {'sourceFile': n, 'sha256': sha(data[n]), 'byteLength': len(data[n])}
                for n in ['EARTH.002', 'SURFACE.002', 'BUILDING.002', 'BUILDX.002', 'BUILDY.002',
                          'MMAP.IDX', 'MMAP.GRP', 'MMAP.COL', 'RANGER.IDX', 'RANGER.GRP']
            ] + [
                {'sourceFile': 'ALLSIN.GRP', 'sha256': sha((root / 'ALLSIN.GRP').read_bytes()), 'byteLength': (root / 'ALLSIN.GRP').stat().st_size},
                {'sourceFile': 'ALLDEF.GRP', 'sha256': sha((root / 'ALLDEF.GRP').read_bytes()), 'byteLength': (root / 'ALLDEF.GRP').stat().st_size},
            ] + [
                {'sourceFile': f'SDX{sid:03d}', 'sha256': sha(scenes[sid]['sdx']), 'byteLength': len(scenes[sid]['sdx'])}
                for sid in full_scene_ids if sid in scenes
            ] + [
                {'sourceFile': f'SMP{sid:03d}', 'sha256': sha(scenes[sid]['smp']), 'byteLength': len(scenes[sid]['smp'])}
                for sid in full_scene_ids if sid in scenes
            ],
            'worldImages': len(world['images']),
            'sceneImages': {str(sid): len(scenes[sid]['images']) for sid in full_scene_ids if sid in scenes},
        },
    }

    out.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(bundle, ensure_ascii=True, separators=(',', ':')).encode()
    target = out / f'combined-{sha(serialized)[:16]}.local.json'
    if target.exists() and target.read_bytes() != serialized:
        raise ValueError('OUTPUT_CHANGED')
    target.write_bytes(serialized)

    # Write scene projected maps as separate files for lazy loading
    scene_files = {}
    for sid, scene_pm in scene_projected_files.items():
        scene_serialized = json.dumps(scene_pm, ensure_ascii=True, separators=(',', ':')).encode()
        scene_target = out / f'scene-projected-{sid:03d}-{sha(scene_serialized)[:8]}.local.json'
        scene_target.write_bytes(scene_serialized)
        scene_files[str(sid)] = scene_target.name
        print(f'  Scene {sid} file: {scene_target.name} ({len(scene_serialized)} bytes)')

    print(json.dumps({
        'destination': str(target.resolve()),
        'worldImages': len(world['images']),
        'fullSceneIds': full_scene_ids,
        'totalSceneEntrances': len(all_entrances),
        'portals': len(maps[0]['portals']),
        'bytes': len(serialized),
        'sceneFiles': scene_files,
    }))

if __name__ == '__main__':
    main()
