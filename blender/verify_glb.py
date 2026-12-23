#!/usr/bin/env python3
"""
verify_glb.py — 解析 public/world.glb（與 public/trees.json）的 glTF 2.0 結構，
依 --stage (A / B / C / D，預設 D) 驗證「alba aero」6 屋花形建築世界所有必要節點、
自訂屬性 (extras)、材質、Draco 壓縮、共用網格 (linked duplicates)、效能預算，
並確認已刪除之凹口外側空地物件、區域與水材質不再殘留。
"""

import argparse
import json
import struct
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_GLB_PATH = PROJECT_ROOT / "public" / "world.glb"
DEFAULT_TREES_PATH = PROJECT_ROOT / "public" / "trees.json"
DEFAULT_MARKERS_PATH = PROJECT_ROOT / "blender" / "world_markers.json"
DEFAULT_PUBLIC_MARKERS_PATH = PROJECT_ROOT / "public" / "world_markers.json"


def parse_glb_json(glb_path: Path) -> dict:
    with open(glb_path, "rb") as f:
        header = f.read(12)
        if len(header) < 12:
            raise ValueError("GLB 檔案過小，無法讀取檔頭")
        magic, version, _total_len = struct.unpack("<4sII", header)
        if magic != b"glTF" or version != 2:
            raise ValueError(f"非預期 GLB 標頭: magic={magic}, version={version}")

        chunk_header = f.read(8)
        chunk_len, chunk_type = struct.unpack("<I4s", chunk_header)
        if chunk_type != b"JSON":
            raise ValueError(f"第一個 Chunk 不是 JSON: {chunk_type}")
        json_bytes = f.read(chunk_len)
        return json.loads(json_bytes.decode("utf-8"))


def count_gltf_triangles(gltf: dict) -> tuple[int, int, int, int]:
    """回傳 (stored_tris, rendered_tris, dome_glass_tris, estimated_draw_calls)"""
    accessors = gltf.get("accessors", [])
    meshes = gltf.get("meshes", [])
    materials = gltf.get("materials", [])
    nodes = gltf.get("nodes", [])

    dome_mat_indices = {i for i, m in enumerate(materials) if m.get("name") == "mat_dome_glass"}

    mesh_tris: list[int] = []
    mesh_prims: list[int] = []
    mesh_dome_tris: list[int] = []

    for m in meshes:
        t_sum = 0
        d_sum = 0
        prims = m.get("primitives", [])
        for p in prims:
            mode = p.get("mode", 4)
            if mode != 4:
                continue
            if "indices" in p:
                cnt = accessors[p["indices"]].get("count", 0)
            else:
                pos_acc = p.get("attributes", {}).get("POSITION")
                cnt = accessors[pos_acc].get("count", 0) if pos_acc is not None else 0
            tris = cnt // 3
            t_sum += tris
            if p.get("material") in dome_mat_indices:
                d_sum += tris
        mesh_tris.append(t_sum)
        mesh_prims.append(len(prims))
        mesh_dome_tris.append(d_sum)

    stored_tris = sum(mesh_tris)
    rendered_tris = 0
    dome_tris = 0
    draw_calls = 0

    for n in nodes:
        m_idx = n.get("mesh")
        if m_idx is None:
            continue
        name = n.get("name", "")
        rendered_tris += mesh_tris[m_idx]
        dome_tris += mesh_dome_tris[m_idx]
        if not name.startswith(("collider_", "floor_")):
            draw_calls += mesh_prims[m_idx]

    return stored_tris, rendered_tris, dome_tris, draw_calls


def verify_world_glb(glb_path: Path, stage: str = "D") -> int:
    stage = stage.upper()
    if not glb_path.exists():
        print(f"[FAIL] 找不到檔案: {glb_path}")
        return 1

    size_mb = glb_path.stat().st_size / (1024.0 * 1024.0)
    gltf = parse_glb_json(glb_path)

    nodes = gltf.get("nodes", [])
    node_map = {n.get("name"): n for n in nodes if "name" in n}
    materials = gltf.get("materials", [])
    mat_names = {m.get("name") for m in materials if "name" in m}
    images = gltf.get("images", [])
    ext_used = set(gltf.get("extensionsUsed", []))

    stored_tris, rendered_tris, dome_tris, est_draw_calls = count_gltf_triangles(gltf)

    wm_data: dict = {}
    if DEFAULT_MARKERS_PATH.exists():
        try:
            wm_data = json.loads(DEFAULT_MARKERS_PATH.read_text(encoding="utf-8"))
        except Exception:
            wm_data = {}

    pub_wm_data: dict = {}
    if DEFAULT_PUBLIC_MARKERS_PATH.exists():
        try:
            pub_wm_data = json.loads(DEFAULT_PUBLIC_MARKERS_PATH.read_text(encoding="utf-8"))
        except Exception:
            pub_wm_data = {}

    json_colliders = wm_data.get("colliders", []) if isinstance(wm_data, dict) else []
    pub_json_colliders = pub_wm_data.get("colliders", []) if isinstance(pub_wm_data, dict) else []
    json_collider_names = [c.get("name", "") for c in json_colliders if isinstance(c, dict)]

    checks: list[tuple[str, bool, str]] = []

    def check(label: str, cond: bool, detail: str = "") -> None:
        checks.append((label, bool(cond), detail))

    # 1. 全階段共通：預算、匯出選項、雙層透明罩與連續屋頂檢查
    check("GLB 檔案大小 <= 40 MB", size_mb <= 40.0, f"{size_mb:.3f} MB")
    check("啟用 Draco 壓縮 (KHR_draco_mesh_compression)", "KHR_draco_mesh_compression" in ext_used, str(sorted(ext_used)))
    check("不匯出相機 (cameras 為空)", len(gltf.get("cameras", [])) == 0, f"cameras={len(gltf.get('cameras', []))}")
    check("不匯出燈光 (無 KHR_lights_punctual)", "KHR_lights_punctual" not in ext_used, "")
    check("內嵌程式貼圖數 <= 5 張", len(images) <= 5, f"images={len(images)}")
    check("GLB 儲存三角面 <= 600,000", stored_tris <= 600_000, f"stored_tris={stored_tris:,}")
    check("實際繪製三角面（含重複實例）<= 1,200,000", rendered_tris <= 1_200_000, f"rendered_tris={rendered_tris:,}, est_draw_calls={est_draw_calls:,}")
    check("雙層透明罩罩面三角面 <= 6,000", 0 < dome_tris <= 6_000, f"dome_tris={dome_tris:,}")

    dome_meshes = [
        (name, n) for name, n in sorted(node_map.items())
        if name.startswith("dome_") and "mesh" in n
    ]
    dome_props_ok = len(dome_meshes) >= 3 and all(
        isinstance(n.get("extras"), dict)
        and bool(n["extras"].get("noShadow")) is True
        and bool(n["extras"].get("noCollide")) is True
        for _, n in dome_meshes
    )
    check(
        "透明罩所有網格以 dome_ 開頭且皆含 noShadow=true, noCollide=true",
        dome_props_ok,
        f"dome_meshes={[nm for nm, _ in dome_meshes]}",
    )

    rc = node_map.get("roof_cloud", {})
    rc_ex = rc.get("extras", {}) if isinstance(rc.get("extras"), dict) else {}
    check(
        "roof_cloud 連續雲朵屋頂單一網格存在且 castShadow=true",
        "roof_cloud" in node_map and "mesh" in rc and bool(rc_ex.get("castShadow")) is True,
        f"extras={rc_ex}",
    )

    sky_nodes = [name for name in sorted(node_map) if name.startswith("em_sky_") and "mesh" in node_map[name]]
    check(
        "em_sky_1 .. em_sky_13 獨立橢圓發光天窗存在 (大廳 1+6=7, 六片屋 6, 共 13)",
        len(sky_nodes) == 13 and all(f"em_sky_{i}" in node_map for i in range(1, 14)),
        f"共 {len(sky_nodes)} 個",
    )

    # 2. 區域空物件與自訂屬性 (Stage A+)
    zd = node_map.get("zone_dome", {}).get("extras", {})
    check(
        "zone_dome (圓, 半徑 125, indoor=false, 含 display_name)",
        "zone_dome" in node_map
        and abs(float(zd.get("radius", 0)) - 125.0) < 0.1
        and bool(zd.get("indoor")) is False
        and bool(zd.get("display_name")),
        f"extras={zd}",
    )

    zb = node_map.get("zone_building", {}).get("extras", {})
    poly_raw = zb.get("polygon", "[]")
    try:
        poly_pts = json.loads(poly_raw) if isinstance(poly_raw, str) else poly_raw
    except Exception:
        poly_pts = []
    check(
        "zone_building (多邊形約 200 點 JSON, indoor=true, display_name='室內')",
        "zone_building" in node_map
        and isinstance(poly_pts, list)
        and 180 <= len(poly_pts) <= 220
        and bool(zb.get("indoor")) is True
        and zb.get("display_name") == "室內",
        f"points={len(poly_pts)}, display_name={zb.get('display_name')}",
    )

    zh = node_map.get("zone_hub", {}).get("extras", {})
    check(
        "zone_hub (圓, 半徑 46, indoor=true, display_name='大廳')",
        "zone_hub" in node_map
        and abs(float(zh.get("radius", 0)) - 46.0) < 0.1
        and bool(zh.get("indoor")) is True
        and zh.get("display_name") == "大廳",
        f"extras={zh}",
    )

    lobes_ok = all(
        f"zone_lobe_{k}" in node_map
        and abs(float(node_map[f"zone_lobe_{k}"].get("extras", {}).get("radius", 0)) - 25.0) < 0.1
        and bool(node_map[f"zone_lobe_{k}"].get("extras", {}).get("indoor")) is True
        and node_map[f"zone_lobe_{k}"].get("extras", {}).get("display_name") == f"屋 {k}"
        for k in range(1, 7)
    )
    check("zone_lobe_1 .. zone_lobe_6 (半徑 25, indoor=true, display_name='屋 1'..'屋 6')", lobes_ok, "共 6 個")

    necks_ok = all(
        f"zone_neck_{k}" in node_map
        and abs(float(node_map[f"zone_neck_{k}"].get("extras", {}).get("size_x", 0)) - 16.0) < 0.1
        and abs(float(node_map[f"zone_neck_{k}"].get("extras", {}).get("size_z", 0)) - 16.0) < 0.1
        and "yaw_deg" in node_map[f"zone_neck_{k}"].get("extras", {})
        and bool(node_map[f"zone_neck_{k}"].get("extras", {}).get("indoor")) is True
        and node_map[f"zone_neck_{k}"].get("extras", {}).get("display_name") == "通道"
        for k in range(1, 7)
    )
    check("zone_neck_1 .. zone_neck_6 (size_x=16, size_z=16, yaw_deg, indoor=true, display_name='通道')", necks_ok, "共 6 個")

    cy_ok = all(
        f"zone_courtyard_{k}" in node_map
        and abs(float(node_map[f"zone_courtyard_{k}"].get("extras", {}).get("radius", 0)) - 14.0) < 0.1
        and abs(float(node_map[f"zone_courtyard_{k}"].get("extras", {}).get("y", 0)) - 4.5) < 0.1
        and bool(node_map[f"zone_courtyard_{k}"].get("extras", {}).get("indoor")) is False
        and node_map[f"zone_courtyard_{k}"].get("extras", {}).get("display_name") == "戶外中庭"
        for k in range(1, 7)
    )
    check("zone_courtyard_1 .. zone_courtyard_6 (圓, 半徑 14, y=4.5, indoor=false, display_name='戶外中庭')", cy_ok, "共 6 個")

    # 確認已刪除之凹口空地物件、區域與水材質皆不存在
    removed_nodes = [
        nm for nm in sorted(set(node_map) | set(json_collider_names))
        if nm.startswith(("zone_pocket_", "ring_se_", "collider_pocket", "collider_planetarium"))
        or nm in ("planetarium_ne", "ring_ne", "bridge_sw", "mist_s")
    ]
    removed_mats = [m for m in ("mat_water", "mat_mirror_water") if m in mat_names]
    check(
        "已徹底移除凹口外側空地物件 (planetarium_ne, ring_ne, ring_se_*, bridge_sw, mist_s, zone_pocket_*) 與水材質",
        len(removed_nodes) == 0 and len(removed_mats) == 0,
        f"殘留節點={removed_nodes}, 殘留材質={removed_mats}" if (removed_nodes or removed_mats) else "零殘留",
    )

    # 3. 樓層可站立地面與 JSON 碰撞體（world.glb 不再含 collider_* 網格）
    req_floors = [("floor_L0", 0.0)] if stage == "A" else [
        ("floor_L0", 0.0), ("floor_L1", 4.5), ("floor_L2", 9.0), ("floor_L3", 13.5)
    ]
    floors_ok = all(
        fn in node_map
        and "mesh" in node_map[fn]
        and abs(float(node_map[fn].get("extras", {}).get("y", -999)) - fy) < 0.05
        for fn, fy in req_floors
    )
    check(f"可站立地面 {[f[0] for f in req_floors]} 存在且自訂屬性 y 正確", floors_ok, f"共 {len(req_floors)} 層")

    collider_nodes = [name for name in node_map if name.startswith("collider_")]
    check(
        "world.glb 已移出所有 collider_* 網格（0 個殘留）",
        len(collider_nodes) == 0,
        f"殘留={collider_nodes[:5]}" if collider_nodes else "0 個殘留",
    )

    min_cols = 40 if stage == "A" else 300

    def _valid_col_entry(c: object) -> bool:
        if not isinstance(c, dict):
            return False
        nm = c.get("name")
        ctr = c.get("center")
        sz = c.get("size")
        qt = c.get("quaternion")
        fl = c.get("floor")
        zn = c.get("zone")
        if not (isinstance(nm, str) and nm.startswith("collider_")):
            return False
        if not (isinstance(ctr, list) and len(ctr) == 3 and all(isinstance(v, (int, float)) for v in ctr)):
            return False
        if not (isinstance(sz, list) and len(sz) == 3 and all(isinstance(v, (int, float)) and v > 0 for v in sz)):
            return False
        if not (isinstance(qt, list) and len(qt) == 4 and all(isinstance(v, (int, float)) for v in qt)):
            return False
        qnorm = sum(float(v) * float(v) for v in qt)
        if abs(qnorm - 1.0) > 1e-2:
            return False
        if not ((isinstance(fl, str) and bool(fl)) or (isinstance(zn, str) and bool(zn))):
            return False
        return True

    cols_schema_ok = (
        isinstance(json_colliders, list)
        and len(json_colliders) >= min_cols
        and all(_valid_col_entry(c) for c in json_colliders)
    )
    pub_sync_ok = (
        DEFAULT_PUBLIC_MARKERS_PATH.exists()
        and isinstance(pub_json_colliders, list)
        and len(pub_json_colliders) == len(json_colliders)
        and (len(json_colliders) > 0 and pub_json_colliders[0] == json_colliders[0] and pub_json_colliders[-1] == json_colliders[-1])
    )
    check(
        f"world_markers.json (blender/ 與 public/ 同步) colliders 欄位存在 (>= {min_cols}) 且結構完整",
        cols_schema_ok and pub_sync_ok,
        f"blender={len(json_colliders)}, public={len(pub_json_colliders)}, schema_ok={cols_schema_ok}, sync_ok={pub_sync_ok}",
    )

    # 4. Stage B+：大廳出生點、6 屋中庭 shaft_1..6、門標記與 192 台 iMac G3 桌機
    if stage in ("B", "C", "D"):
        check(
            "spawn_1、spawn_2 與 factory_pad 存在",
            all(n in node_map for n in ("spawn_1", "spawn_2", "factory_pad")),
            "spawn_1, spawn_2, factory_pad",
        )
        doors_out_ok = all(f"door_out_{k}" in node_map and f"exit_{k}" in node_map for k in range(1, 7))
        check("door_out_1..6 與 exit_1..6 全部存在", doors_out_ok, "各 6 個")

        doors_ct_ok = all(
            f"door_ct_{k}_a" in node_map and f"door_ct_{k}_b" in node_map
            for k in range(1, 7)
        )
        check("door_ct_1_a/b .. door_ct_6_a/b 二樓通步橋玻璃門全部存在", doors_ct_ok, "共 12 扇")

        shafts_ok = True
        for k in range(1, 7):
            sn = node_map.get(f"shaft_{k}")
            sex = sn.get("extras", {}) if sn else {}
            fls = sex.get("floors", [])
            if (
                sn is None
                or [float(v) for v in fls] != [0.0, 4.5, 9.0, 13.5]
                or abs(float(sex.get("radius", 0)) - 9.0) > 0.1
            ):
                shafts_ok = False
        check("shaft_1 .. shaft_6 存在且含 radius=9, floors=[0, 4.5, 9, 13.5]", shafts_ok, "共 6 個")

        missing_usb = [i for i in range(1, 193) if f"usb_{i}" not in node_map]
        missing_front = [i for i in range(1, 193) if f"front_{i}" not in node_map]
        missing_led = [i for i in range(1, 193) if f"led_{i}" not in node_map or "mesh" not in node_map[f"led_{i}"]]
        check("usb_1 .. usb_192 全部存在", len(missing_usb) == 0, f"缺 {len(missing_usb)}" if missing_usb else "共 192 個")
        check("front_1 .. front_192 全部存在", len(missing_front) == 0, f"缺 {len(missing_front)}" if missing_front else "共 192 個")
        check("led_1 .. led_192 獨立網格全部存在", len(missing_led) == 0, f"缺 {len(missing_led)}" if missing_led else "共 192 個")

        bad_desks = []
        shared_table_meshes = set()
        shared_imac_meshes = set()
        shared_kb_meshes = set()
        shared_ms_meshes = set()
        for k in range(1, 7):
            for f in range(1, 5):
                for r in range(1, 9):
                    n_id = (k - 1) * 32 + (f - 1) * 8 + r
                    dn = node_map.get(f"desk_{n_id}")
                    dex = dn.get("extras", {}) if dn else {}
                    if (
                        dn is None
                        or dex.get("deskId") != n_id
                        or dex.get("lobe") != k
                        or dex.get("floor") != f
                        or dex.get("room") != r
                    ):
                        bad_desks.append(n_id)
                    for sfx, st in (
                        ("table", shared_table_meshes),
                        ("imac", shared_imac_meshes),
                        ("keyboard", shared_kb_meshes),
                        ("mouse", shared_ms_meshes),
                    ):
                        sub_n = node_map.get(f"desk_{n_id}_{sfx}")
                        if sub_n and "mesh" in sub_n:
                            st.add(sub_n["mesh"])

        check(
            "desk_1 .. desk_192 空物件及自訂屬性 (deskId, lobe, floor, room) 符合公式",
            len(bad_desks) == 0,
            f"異常: {bad_desks[:5]}" if bad_desks else "共 192 台",
        )
        check(
            "192 台桌機（新月桌、主機、鍵盤、冰球滑鼠）各共用同一份網格資料",
            len(shared_table_meshes) == 1
            and len(shared_imac_meshes) == 1
            and len(shared_kb_meshes) == 1
            and len(shared_ms_meshes) == 1,
            f"table={len(shared_table_meshes)}, imac={len(shared_imac_meshes)}, kb={len(shared_kb_meshes)}, mouse={len(shared_ms_meshes)}",
        )

        hub_ch_meshes = {node_map[f"hub_chandelier_{i}"]["mesh"] for i in range(1, 5) if f"hub_chandelier_{i}" in node_map and "mesh" in node_map[f"hub_chandelier_{i}"]}
        lobe_ch_meshes = {
            node_map[f"lobe_{k}_chandelier_{i}"]["mesh"]
            for k in range(1, 7) for i in range(1, 4)
            if f"lobe_{k}_chandelier_{i}" in node_map and "mesh" in node_map[f"lobe_{k}_chandelier_{i}"]
        }
        check(
            "大廳 4 圈圓環吊燈與各屋 3 圈橢圓吊燈各自共用同一份網格",
            len(hub_ch_meshes) == 1 and len(lobe_ch_meshes) == 1,
            f"hub_chand_meshes={len(hub_ch_meshes)}, lobe_chand_meshes={len(lobe_ch_meshes)}",
        )

    # 5. Stage C+：高一層戶外中庭（電梯、步橋出口、無殘留緩坡）、樹與 light_* (<= 96)
    if stage in ("C", "D"):
        lifts_ok = all(
            f"lift_ct_{n}" in node_map
            and [float(v) for v in node_map[f"lift_ct_{n}"].get("extras", {}).get("floors", [])] == [0.0, 4.5]
            for n in range(1, 7)
        )
        check("lift_ct_1 .. lift_ct_6 存在且 floors=[0, 4.5]", lifts_ok, "共 6 座")

        exits_ct_ok = all(
            f"exit_ct_{k}_a" in node_map and f"exit_ct_{k}_b" in node_map
            for k in range(1, 7)
        )
        check("exit_ct_1_a/b .. exit_ct_6_a/b 步橋接平台地面點全部存在", exits_ct_ok, "共 12 個")

        leftover_ramps = [
            nm for nm in sorted(set(node_map) | set(json_collider_names))
            if nm.startswith(("ramp_", "collider_ramp_"))
        ]
        check(
            "已移除六條緩坡標記 (ramp_1..6_top/bot) 與緩坡碰撞體 (collider_ramp_*)",
            len(leftover_ramps) == 0,
            f"殘留={leftover_ramps[:6]}" if leftover_ramps else "零殘留",
        )

        light_nodes = [(name, n) for name, n in sorted(node_map.items()) if name.startswith("light_")]
        lights_valid = all(
            isinstance(n.get("extras"), dict)
            and n["extras"].get("type") in ("point", "street")
            and n["extras"].get("color") in ("warm", "cool")
            and "intensity_hint" in n["extras"]
            and "range" in n["extras"]
            for _, n in light_nodes
        )
        check(
            "light_* 空物件存在 (1 ~ 96 個) 且含 type/color/intensity_hint/range",
            1 <= len(light_nodes) <= 96 and lights_valid,
            f"共 {len(light_nodes)} 個",
        )

        trees_json_ok = False
        trees_detail = "missing"
        if DEFAULT_TREES_PATH.exists():
            try:
                tdata = json.loads(DEFAULT_TREES_PATH.read_text(encoding="utf-8"))
                tlist = tdata.get("trees", tdata) if isinstance(tdata, dict) else tdata
                shrub_cnt = int(tdata.get("shrub_count", 0)) if isinstance(tdata, dict) else 0
                trees_json_ok = isinstance(tlist, list) and len(tlist) <= 220 and shrub_cnt <= 150
                trees_detail = f"trees={len(tlist)} (<=220), shrubs={shrub_cnt} (<=150)"
            except Exception as ex:
                trees_detail = str(ex)
        check("public/trees.json 存在且樹總數 <= 220、灌木總數 <= 150", trees_json_ok, trees_detail)

        req_court_prefixes = (
            "court_paving_",
            "court_path_",
            "court_bed_",
            "court_tree_",
            "court_shrub_",
            "court_bench_",
            "court_lamp_",
            "court_sculpture_",
            "court_pergola_",
        )
        missing_court_pfx = [
            pfx for pfx in req_court_prefixes
            if not any(nm.startswith(pfx) and "mesh" in node_map[nm] for nm in node_map)
        ]
        court_colliders = [nm for nm in (set(node_map) | set(json_collider_names)) if nm.startswith("collider_court_")]
        check(
            "凹口花園九類物件 (court_paving/path/bed/tree/shrub/bench/lamp/sculpture/pergola_N) 皆存在且無 collider_court_*",
            len(missing_court_pfx) == 0 and len(court_colliders) == 0,
            f"缺類={missing_court_pfx}, 多餘碰撞={court_colliders}" if (missing_court_pfx or court_colliders) else "九類齊全且零新增碰撞體",
        )

    # 6. Stage D：合併燈帶、建築外殼／室內分組合併與連通／禁區／預算驗證
    if stage == "D":
        check(
            "em_strips_warm 與 em_strips_cool 合併燈帶網格皆存在",
            "em_strips_warm" in node_map and "mesh" in node_map["em_strips_warm"]
            and "em_strips_cool" in node_map and "mesh" in node_map["em_strips_cool"],
            "em_strips_warm, em_strips_cool",
        )
        req_bldg_groups = ["bldg_hub_exterior", "bldg_hub_interior"] + [
            f"bldg_lobe{k}_{part}" for k in range(1, 7) for part in ("exterior", "interior")
        ]
        missing_groups = [g for g in req_bldg_groups if g not in node_map or "mesh" not in node_map[g]]
        check(
            "建築外殼與室內分開合併 (bldg_hub_exterior/interior, bldg_lobe1..6_exterior/interior)",
            len(missing_groups) == 0,
            f"缺少: {missing_groups}" if missing_groups else "共 14 個分組網格齊全",
        )

        conn = wm_data.get("connectivity_and_distances", {}) if isinstance(wm_data, dict) else {}
        outer_rep = conn.get("outer_ring_verification", {}) if isinstance(conn, dict) else {}
        perf_rep = wm_data.get("performance_and_triangles", {}) if isinstance(wm_data, dict) else {}
        inst_dc = int(perf_rep.get("estimated_draw_calls_with_threejs_instancing", 9999))
        court_props_list = wm_data.get("court_props", []) if isinstance(wm_data, dict) else []

        check(
            "實例化後估計 draw calls <= 800 且 world_markers.json 含 court_props",
            inst_dc <= 800 and isinstance(court_props_list, list) and len(court_props_list) > 0,
            f"instanced_draw_calls={inst_dc}, court_props={len(court_props_list)}",
        )
        check(
            "中庭平台可由 lift_ct_n 到達 (courtyard_reachable_via_lift_ct_n=true)",
            conn.get("courtyard_reachable_via_lift_ct_n") is True,
            f"value={conn.get('courtyard_reachable_via_lift_ct_n')}",
        )
        check(
            "平台與建築之間可由玻璃橋連通 (courtyard_to_building_via_bridges_verified=true)",
            conn.get("courtyard_to_building_via_bridges_verified") is True,
            f"value={conn.get('courtyard_to_building_via_bridges_verified')}",
        )
        check(
            "六個凹口放射步道連通平台與環城步道 (notch_radial_paths_connect_courtyard_and_ring_walk=true)",
            conn.get("notch_radial_paths_connect_courtyard_and_ring_walk") is True,
            f"value={conn.get('notch_radial_paths_connect_courtyard_and_ring_walk')}",
        )
        check(
            "all_192_fronts_and_doors_reachable 仍為 true",
            conn.get("all_192_fronts_and_doors_reachable") is True,
            f"unreachable={conn.get('unreachable_items')}",
        )
        check(
            "所有凹口新物件都在外罩內殼之內且未進入禁區 (court_garden_all_inside_dome_and_outside_forbidden_zones=true)",
            conn.get("court_garden_all_inside_dome_and_outside_forbidden_zones") is True,
            f"violations={conn.get('court_forbidden_violations')}",
        )
        check(
            "all_strictly_between_wall_and_dome 仍為 true",
            outer_rep.get("all_strictly_between_wall_and_dome") is True,
            f"value={outer_rep.get('all_strictly_between_wall_and_dome')}",
        )
        check(
            "已移除 ramp_bot_to_ring_walk_reachable 與 ramps 欄位",
            ("ramp_bot_to_ring_walk_reachable" not in conn) and ("ramps" not in wm_data),
            "無殘留欄位",
        )

    # 7. 材質名稱檢查（已移除 mat_water 與 mat_mirror_water）
    req_mats = [
        "mat_white_gloss",
        "mat_white_matte",
        "mat_glass",
        "mat_glass_frame",
        "mat_dome_glass",
        "mat_metal",
        "mat_floor_tile",
        "mat_em_warm",
        "mat_em_cool",
    ]
    if stage in ("B", "C", "D"):
        req_mats += ["mat_hex_tile", "mat_ring_metal"] + [f"mat_led_{i}" for i in range(1, 193)]
    if stage in ("C", "D"):
        if any(nm.startswith("tree_") for nm in node_map):
            req_mats += ["mat_tree_trunk", "mat_leaf_translucent", "mat_grass"]
    missing_mats = [m for m in req_mats if m not in mat_names]
    check(
        f"階段 {stage} 所有指定材質名稱皆存在",
        len(missing_mats) == 0,
        f"缺少: {missing_mats[:6]}" if missing_mats else f"共 {len(mat_names)} 個材質",
    )

    print(f"=== verify_glb.py 檢查報告 [Stage {stage}]: {glb_path} ===")
    all_passed = True
    for label, ok, detail in checks:
        tag = "PASS" if ok else "FAIL"
        if not ok:
            all_passed = False
        suffix = f" ({detail})" if detail else ""
        print(f"[{tag}] {label}{suffix}")

    print("=========================================================")
    print("結果:", f"階段 {stage} 全部通過 (ALL PASSED)" if all_passed else f"階段 {stage} 存在未通過項目 (FAILED)")
    return 0 if all_passed else 1


if __name__ == "__main__":
    raw_args = sys.argv
    if "--" in raw_args:
        raw_args = raw_args[raw_args.index("--") + 1:]
    else:
        raw_args = raw_args[1:]

    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", default="D", choices=["A", "B", "C", "D", "a", "b", "c", "d"])
    parser.add_argument("--glb", default=str(DEFAULT_GLB_PATH))
    parsed = parser.parse_args(raw_args)
    sys.exit(verify_world_glb(Path(parsed.glb), parsed.stage.upper()))
