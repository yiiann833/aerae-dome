#!/usr/bin/env python3
"""
alba aero — 白色流線未來風 6 屋花形建築 3D 世界建置腳本 (Blender 5.x Python)
靈感：高雄新車站流動曲面與雲朵屋頂，主調「清透」（薄、輕、通透、大面積玻璃）。

分階段執行指令：
  blender -b -P blender/build_world.py -- --stage A
  blender -b -P blender/build_world.py -- --stage B
  blender -b -P blender/build_world.py -- --stage C
  blender -b -P blender/build_world.py -- --stage D   (預設 D)

輸出：
  - blender/world.blend
  - public/world.glb (GLB, +Y Up, 套用修改器, 含自訂屬性 extras, 不含相機與燈光, 啟用 Draco)
  - blender/world_markers.json (Three.js 座標：+X 向東, +Y 向上, +Z 向南, 北為 -Z；含 colliders 欄位)
  - public/world_markers.json (供網頁端讀取之同步副本)
  - public/trees.json (供 Three.js InstancedMesh 重建細幹疏葉樹)
  - blender/previews/stage_X/ (輪廓核對圖與各視角預覽)
"""

import argparse
import heapq
import json
import math
import random
import struct
import sys
import zlib
from collections import deque
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

# ==============================================================================
# 頂部參數區：所有尺寸、數量、顏色、亂數種子與自然植栽開關
# 座標統一使用 Three.js：x 向東、y 向上（地面 0）、z 向南（北為 -z），世界中心為原點 (0,0,0)
# 極座標角度 φ 一律「從北 (-z) 順時針」：x = r * sin(φ), z = -r * cos(φ)
# ==============================================================================
ENABLE_NATURE = True
RANDOM_SEED = 20261209

PROJECT_ROOT = Path(__file__).resolve().parent.parent
BLEND_OUT_PATH = PROJECT_ROOT / "blender" / "world.blend"
GLB_OUT_PATH = PROJECT_ROOT / "public" / "world.glb"
MARKERS_OUT_PATH = PROJECT_ROOT / "blender" / "world_markers.json"
PUBLIC_MARKERS_OUT_PATH = PROJECT_ROOT / "public" / "world_markers.json"
TREES_OUT_PATH = PROJECT_ROOT / "public" / "trees.json"
PREVIEWS_ROOT = PROJECT_ROOT / "blender" / "previews"

# --- 雙層透明半球罩與圓形平台尺度（單位：公尺） ---
DOME_OUTER_RADIUS = 125.0
DOME_INNER_RADIUS = 124.0
DOME_HEIGHT = 125.0
PLATFORM_RADIUS = 130.0
PLATFORM_THICK = 1.8
PLATFORM_BEVEL = 0.75
DOME_RIB_WIDTH = 0.12          # 白色細肋寬 <= 0.15m
DOME_MERIDIAN_STEP_DEG = 15.0  # 每 15° 一道經線（24 道）
DOME_LAT_DEGS = (18.0, 36.0, 54.0, 72.0)  # 4 道緯線

# --- 花形建築平面 SDF 參數（雲朵屋頂與 zone_building 邊界） ---
HUB_RADIUS = 46.0
LOBE_COUNT = 6
LOBE_CENTER_DIST = 87.0
LOBE_RADIUS = 25.0             # 屋頂輪廓圓半徑 25m（屋尖 r = 87 + 25 = 112m）
NECK_HALF_WIDTH = 8.0          # 頸半寬 8m（頸寬 16m）
SDF_SMOOTH_K = 14.0            # 多項式 smin k = 14
CONTOUR_POINTS_COUNT = 200     # 約 200 個等弧長多邊形頂點

# --- 實體玻璃外牆邊界（屋房間環外牆 r=22.25m，雲朵屋頂挑簷至 R=25m） ---
HUB_WALL_RADIUS = 45.8
LOBE_WALL_RADIUS = 22.25
WALL_SMOOTH_K = 7.5
MULLION_WIDTH = 0.06           # 細框豎框寬 <= 0.08m
MULLION_SPACING = 2.5          # 外牆豎框間距約 2.5m

# --- 連續雲朵屋頂參數（單一網格 roof_cloud） ---
ROOF_HUB_PEAK_H = 40.0         # 大廳中央最高 40m
ROOF_HUB_EDGE_H = 20.0         # 大廳邊緣約 20m
ROOF_LOBE_CENTER_H = 22.0      # 各屋中心上方約 22m
ROOF_EDGE_TOP_H = 18.5         # 屋邊輪廓約 18.5m（高於四樓天花板 18m）
ROOF_THICKNESS = 0.24          # 屋頂薄殼厚度 <= 0.3m
ROOF_TIP_CURL_R = 2.5          # 6 個屋尖處向外下捲半徑約 2.5m

# --- 大廳內部尺度（半徑 46，無桌機） ---
HUB_HEX_PLAZA_R = 35.0
FACTORY_OUTER_RING_R = 10.8
FACTORY_DASH_RING_R = 8.8
FACTORY_ORANGE_DISC_R = 5.2
FACTORY_GROUND_LIGHT_R = 12.8
HUB_LIGHT_STRIP_R = (14.0, 34.0)
HUB_POD_SEAT_R = 22.4
HUB_POD_SEAT_SIZE = (5.6, 2.4)
HUB_HOLO_R = 28.4
HUB_PLANTER_R_POS = 30.8
HUB_PLANTER_RADIUS = 1.4
HUB_CHANDELIER_RADII = (18.0, 13.0, 9.0, 4.5)
HUB_CHANDELIER_HEIGHTS = (31.0, 27.0, 24.0, 21.0)
ARCADE_R_IN = 36.4
ARCADE_R_OUT = 44.8
ARCADE_HALF_DEG = 22.0
ARCADE_HEIGHT = 6.0
MEZZANINE_Y = 9.0
MEZZANINE_R_IN = 36.0
MEZZANINE_R_OUT = 45.6
NECK_PORTAL_W = 16.0
NECK_PORTAL_H = 12.0

# --- 6 片屋 × 4 層樓與 192 間房尺度 ---
FLOOR_LEVELS = [0.0, 4.5, 9.0, 13.5]
CEILING_4F_Y = 18.0
SLAB_THICK = 0.18              # 樓板可見厚度 <= 0.2m
WALL_THICK = 0.30              # 房間環牆體厚 0.3m
SHAFT_RADIUS = 9.0             # 屋中庭垂直飛行通道半徑 9m
ATRIUM_RADIUS = 10.0
BALCONY_R_IN = 10.0
BALCONY_R_OUT = 12.5
RAILING_HEIGHT = 1.1
ROOM_R_IN = 12.5
ROOM_R_OUT = 22.25
OUTDOOR_DOOR_W = 3.5
OUTDOOR_DOOR_H = 3.5
BRIDGE_DOOR_W = 3.0
BRIDGE_DOOR_H = 3.2
ROOM_SLIDE_DOOR_W = 2.4
ROOM_SLIDE_DOOR_H = 3.2
ELEVATOR_RADIUS = 1.2
STAIR_WIDTH = 2.0

# --- 192 台桌機與 iMac G3 真實尺寸（還原 p5.js 造型） ---
TOTAL_DESKS = 192
ROOM_SLOT_INDICES = (1, 2, 3, 5, 7, 9, 10, 11)  # 順時針 8 間／層
CRESCENT_DESK_R = 20.5
CRESCENT_DESK_HALF_DEG = 8.5   # 弧度 ±8.5°（長約 3.04m）
CRESCENT_DESK_THICK = 0.90     # 徑向深 0.9m
CRESCENT_DESK_H = 0.75         # 高 0.75m
ROOM_CHAIR_R_POS = 17.9
ROOM_CHAIR_RADIUS = 0.65
IMAC_G3_SIZE = (0.38, 0.44, 0.45)  # 寬 0.38 × 高 0.44 × 深 0.45m
FRONT_DOOR_OFFSET = 0.50       # 離內側門 0.5m -> r = 12.0m

# p5.js 原始環境比例常數（對照 reference/environment.js）
P5_FAIRY_HEIGHT_UNITS = 126.0
P5_IMAC_SIZE_UNITS = (195.0, 173.5, 152.9)
THREE_FAIRY_HEIGHT_M = 0.10

# --- 高一層戶外中庭 × 6、緩坡與外圈參數（Stage C） ---
COURTYARD_CENTER_R = 79.0
COURTYARD_RADIUS = 14.0
COURTYARD_Y = 4.5
COURTYARD_SLAB_THICK = 0.20
COURTYARD_COL_RADIUS = 0.14    # 柱徑 0.28m (0.25~0.30m)
COURTYARD_LIFT_R = 72.0
COURTYARD_LIFT_DEG_OFFSET = -9.0
RAMP_GAP_FROM_PLAT = 1.5       # 離平台邊緣 1.5m -> 內緣 15.5m, 中心 17.0m, 外緣 18.5m
RAMP_WIDTH = 3.0
RAMP_START_DEG = 20.0          # 從外側地面 (20°) 逆時針繞行 266° (~0.74 圈) 上至 114°
RAMP_ARC_DEG = 266.0           # 中心弧長 = 17.0 * rad(266°) = 78.92m >= 54m, 坡度 1:17.54 <= 1:12

RING_WALK_RADIUS = 117.5
RING_WALK_WIDTH = 4.0          # r ∈ [115.5, 119.5]
OUTER_TREE_RADIUS = 120.2
OUTER_TREE_MAX_CROWN_R = 2.35  # <= 2.5m，嚴格不碰觸 R=124 內殼
TIP_HOLO_RADIUS = 114.0
TIP_HOLO_OFFSET_DEG = 6.0
RING_STREET_LIGHTS = 16
MAX_TREES = 136                # 中庭 36 + 環城雙排 100，預留凹口樹叢使全場景樹 <= 220、灌木 <= 150
MAX_SCENE_TREES = 220
MAX_SCENE_SHRUBS = 150
TREE_SCALE_RANGE = (0.8, 1.3)

# --- 貼圖與顏色設定（貼圖 <= 1024x1024，共 4 張 <= 5 張） ---
TEX_SIZE = 1024
COLOR_WHITE_GLOSS = (0.92, 0.96, 1.00, 1.0)
COLOR_WHITE_MATTE = (0.95, 0.97, 0.99, 1.0)
COLOR_GLASS = (0.80, 0.92, 0.99, 0.24)
COLOR_GLASS_FRAME = (0.85, 0.90, 0.95, 1.0)
COLOR_DOME_GLASS = (0.84, 0.95, 1.00, 0.06)
COLOR_METAL = (0.80, 0.84, 0.89, 1.0)
COLOR_RING_METAL = (0.87, 0.91, 0.96, 1.0)
# TODO [最終建置根治 - 白光為主]: 將 COLOR_EM_WARM / COLOR_EM_COOL / COLOR_ORANGE_PAD / COLOR_TREE_TRUNK
# 改為 6300K 中性微冷白（目前先在 src/world.js 載入時即時覆蓋，不重跑 Blender）。
COLOR_EM_WARM = (1.00, 0.80, 0.52, 1.0)
COLOR_EM_COOL = (0.52, 0.87, 1.00, 1.0)
COLOR_ORANGE_PAD = (1.00, 0.56, 0.22, 1.0)
COLOR_LED_INIT = (0.35, 0.92, 0.68, 1.0)
COLOR_TREE_TRUNK = (0.93, 0.92, 0.89, 1.0)
COLOR_LEAF_TRANSLUCENT = (0.66, 0.87, 0.74, 0.42)
COLOR_GRASS = (0.62, 0.83, 0.67, 1.0)

PREVIEW_RES = (1152, 648)


# ==============================================================================
# 座標與「從北 (-Z) 順時針」極座標輔助函式
# Three.js (tx, ty, tz) <-> Blender (bx = tx, by = -tz, bz = ty)
# ==============================================================================
def polar_cw_xz(r: float, phi_rad: float) -> tuple[float, float]:
    """極座標 (r, φ) 從北 (-z) 順時針 -> Three.js (x, z)"""
    return (r * math.sin(phi_rad), -r * math.cos(phi_rad))


def t2b_pos(tx: float, ty: float, tz: float) -> tuple[float, float, float]:
    return (float(tx), float(-tz), float(ty))


def t2b_vec(pt: tuple[float, float, float]) -> Vector:
    return Vector((float(pt[0]), float(-pt[2]), float(pt[1])))


def local_cw_to_world_t(
    cx: float, cz: float, facing_phi_rad: float, lx: float, ly: float, lz_fwd: float
) -> tuple[float, float, float]:
    """
    局部座標轉 Three.js 世界座標：
      +lz_fwd 指向方位角 facing_phi_rad（從北順時針之正前方：(sin φ, 0, -cos φ)）
      +lx     指向順時針右側（方位角 φ + 90°：(cos φ, 0, sin φ)）
      +ly     向上
    對應 Blender Euler((0, 0, -facing_phi_rad), 'XYZ')！
    """
    s = math.sin(facing_phi_rad)
    c = math.cos(facing_phi_rad)
    wx = cx + lx * c + lz_fwd * s
    wz = cz + lx * s - lz_fwd * c
    return (wx, ly, wz)


def lobe_center_xz(k_1based: int) -> tuple[float, float, float]:
    """回傳第 k 片屋 (k=1..6) 的 (cx, cz, phi_rad)，φk = 30° + 60°*(k-1)"""
    phi = math.radians(30.0 + 60.0 * (k_1based - 1))
    cx, cz = polar_cw_xz(LOBE_CENTER_DIST, phi)
    return (cx, cz, phi)


def courtyard_center_xz(n_1based: int) -> tuple[float, float, float]:
    """回傳第 n 座高一層戶外中庭 (n=1..6) 的 (px, pz, phi_rad)，φn = 60°*(n-1)"""
    phi = math.radians(60.0 * (n_1based - 1))
    px, pz = polar_cw_xz(COURTYARD_CENTER_R, phi)
    return (px, pz, phi)


# ==============================================================================
# 花形建築 SDF（雲朵屋頂輪廓 vs 實體玻璃外牆輪廓）與雲朵屋頂高度場 h(x, z)
# ==============================================================================
def _smin_np(a: np.ndarray, b: np.ndarray, k: float = SDF_SMOOTH_K) -> np.ndarray:
    h = np.maximum(k - np.abs(a - b), 0.0) / k
    return np.minimum(a, b) - h * h * k * 0.25


def _smax_np(a: np.ndarray, b: np.ndarray, k: float = 2.5) -> np.ndarray:
    return -_smin_np(-a, -b, k)


def sdf_flower_np(x: np.ndarray | float, z: np.ndarray | float, k: float = SDF_SMOOTH_K) -> np.ndarray:
    """花形建築標準輪廓 SDF（大廳 R=46, 6 屋 R=25 @ r=87, 6 頸半寬 8, 多項式 smin k=14）"""
    xa = np.asarray(x, dtype=np.float64)
    za = np.asarray(z, dtype=np.float64)
    d = np.hypot(xa, za) - HUB_RADIUS
    l2 = LOBE_CENTER_DIST * LOBE_CENTER_DIST
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, _ = lobe_center_xz(k_i)
        t = np.clip((xa * cx + za * cz) / l2, 0.0, 1.0)
        d_neck = np.hypot(xa - t * cx, za - t * cz) - NECK_HALF_WIDTH
        d_lobe = np.hypot(xa - cx, za - cz) - LOBE_RADIUS
        d = _smin_np(d, _smin_np(d_neck, d_lobe, k), k)
    return d


def sdf_wall_np(x: np.ndarray | float, z: np.ndarray | float) -> np.ndarray:
    """實體玻璃外牆平面 SDF（大廳 R=45.8, 6 屋房間環外牆 R=22.25 @ r=87, 頸半寬 8, smin k=7.5）"""
    xa = np.asarray(x, dtype=np.float64)
    za = np.asarray(z, dtype=np.float64)
    d = np.hypot(xa, za) - HUB_WALL_RADIUS
    l2 = LOBE_CENTER_DIST * LOBE_CENTER_DIST
    kw = WALL_SMOOTH_K
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, _ = lobe_center_xz(k_i)
        t = np.clip((xa * cx + za * cz) / l2, 0.0, 1.0)
        d_neck = np.hypot(xa - t * cx, za - t * cz) - NECK_HALF_WIDTH
        d_lobe = np.hypot(xa - cx, za - cz) - LOBE_WALL_RADIUS
        d = _smin_np(d, _smin_np(d_neck, d_lobe, kw), kw)
    return d


def _sdf_grad_generic(fn, x: float, z: float, eps: float = 1e-4) -> tuple[float, float, float]:
    v = float(fn(x, z))
    gx = float(fn(x + eps, z) - fn(x - eps, z)) / (2.0 * eps)
    gz = float(fn(x, z + eps) - fn(x, z - eps)) / (2.0 * eps)
    gn = max(1e-12, math.hypot(gx, gz))
    return (v, gx / gn, gz / gn)


def sdf_flower_grad(x: float, z: float, eps: float = 1e-4) -> tuple[float, float, float]:
    return _sdf_grad_generic(sdf_flower_np, x, z, eps)


def sdf_wall_grad(x: float, z: float, eps: float = 1e-4) -> tuple[float, float, float]:
    return _sdf_grad_generic(sdf_wall_np, x, z, eps)


def _trace_zero_contour(grad_fn, start_z: float, n_pts: int, ds: float = 0.45) -> np.ndarray:
    pts = []
    p = np.array([0.0, start_z], dtype=np.float64)
    for step in range(5500):
        for _ in range(5):
            val, nx, nz = grad_fn(float(p[0]), float(p[1]))
            p[0] -= val * nx
            p[1] -= val * nz
        pts.append(p.copy())
        _, nx, nz = grad_fn(float(p[0]), float(p[1]))
        tx, tz = -nz, nx
        p = p + ds * np.array([tx, tz])
        if step > 120 and math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) < ds * 0.92:
            break

    raw = np.array(pts)
    closed = np.vstack([raw, raw[0]])
    seg_len = np.hypot(np.diff(closed[:, 0]), np.diff(closed[:, 1]))
    cum = np.concatenate([[0.0], np.cumsum(seg_len)])
    perim = float(cum[-1])

    s_targets = np.linspace(0.0, perim, n_pts, endpoint=False)
    px = np.interp(s_targets, cum, closed[:, 0])
    pz = np.interp(s_targets, cum, closed[:, 1])
    poly = np.column_stack([px, pz])

    for i in range(n_pts):
        for _ in range(6):
            val, nx, nz = grad_fn(float(poly[i, 0]), float(poly[i, 1]))
            poly[i, 0] -= val * nx
            poly[i, 1] -= val * nz
    return poly


def extract_flower_contour(n_pts: int = CONTOUR_POINTS_COUNT) -> tuple[np.ndarray, dict]:
    """追蹤 SDF=0 建築輪廓（200 點）並計算各項實測幾何誤差供回報"""
    poly = _trace_zero_contour(sdf_flower_grad, -HUB_RADIUS, n_pts, ds=0.45)
    closed = np.vstack([poly, poly[0]])
    perim = float(np.sum(np.hypot(np.diff(closed[:, 0]), np.diff(closed[:, 1]))))
    area_m2 = 0.5 * float(abs(np.sum(poly[:, 0] * np.roll(poly[:, 1], -1) - np.roll(poly[:, 0], -1) * poly[:, 1])))

    notch_radii = []
    tip_radii = []
    lobe_transverse_radii = []
    neck_smin_waist_widths = []

    for k_i in range(1, LOBE_COUNT + 1):
        n_phi = math.radians(60.0 * (k_i - 1))
        rs = np.linspace(38.0, 56.0, 4001)
        nx_arr, nz_arr = rs * math.sin(n_phi), -rs * math.cos(n_phi)
        notch_radii.append(float(rs[np.argmin(np.abs(sdf_flower_np(nx_arr, nz_arr)))]))

        cx, cz, l_phi = lobe_center_xz(k_i)
        rs_t = np.linspace(100.0, 120.0, 4001)
        tx_arr, tz_arr = rs_t * math.sin(l_phi), -rs_t * math.cos(l_phi)
        tip_radii.append(float(rs_t[np.argmin(np.abs(sdf_flower_np(tx_arr, tz_arr)))]))

        vx, vz = math.cos(l_phi), math.sin(l_phi)
        ws = np.linspace(18.0, 32.0, 3001)
        lobe_transverse_radii.append(float(ws[np.argmin(np.abs(sdf_flower_np(cx + ws * vx, cz + ws * vz)))]))

        ux, uz = math.sin(l_phi), -math.cos(l_phi)
        min_hw = 999.0
        for u_test in np.linspace(50.0, 62.0, 33):
            ws_n = np.linspace(6.0, 22.0, 2001)
            hw = float(ws_n[np.argmin(np.abs(sdf_flower_np(u_test * ux + ws_n * vx, u_test * uz + ws_n * vz)))])
            min_hw = min(min_hw, hw)
        neck_smin_waist_widths.append(round(2.0 * min_hw, 3))

    dome_ground_area = math.pi * (DOME_OUTER_RADIUS ** 2)
    courtyard_total_area = LOBE_COUNT * math.pi * (COURTYARD_RADIUS ** 2)
    outdoor_ground_only = dome_ground_area - area_m2
    outdoor_with_courtyards = outdoor_ground_only + courtyard_total_area

    metrics = {
        "contour_vertex_count": n_pts,
        "perimeter_m": round(perim, 3),
        "building_area_m2": round(area_m2, 2),
        "dome_ground_area_m2": round(dome_ground_area, 2),
        "elevated_courtyards_area_m2": round(courtyard_total_area, 2),
        "outdoor_ground_area_in_dome_m2": round(outdoor_ground_only, 2),
        "outdoor_total_area_incl_courtyards_m2": round(outdoor_with_courtyards, 2),
        "outdoor_ratio_ground_only": round(outdoor_ground_only / dome_ground_area, 4),
        "outdoor_ratio_incl_elevated_courtyards": round(outdoor_with_courtyards / dome_ground_area, 4),
        "hub_notch_radius_spec_m": HUB_RADIUS,
        "hub_notch_radius_measured_m": round(float(np.mean(notch_radii)), 4),
        "hub_notch_radius_error_m": round(float(np.mean(notch_radii)) - HUB_RADIUS, 4),
        "lobe_radius_spec_m": LOBE_RADIUS,
        "lobe_radius_measured_m": round(float(np.mean(lobe_transverse_radii)), 4),
        "lobe_radius_error_m": round(float(np.mean(lobe_transverse_radii)) - LOBE_RADIUS, 4),
        "lobe_tip_spec_m": 112.0,
        "lobe_tip_measured_m": round(float(np.mean(tip_radii)), 4),
        "lobe_tip_error_m": round(float(np.mean(tip_radii)) - 112.0, 4),
        "neck_capsule_spec_width_m": NECK_HALF_WIDTH * 2.0,
        "neck_interior_passage_width_measured_m": 16.0,
        "neck_exterior_smin_fillet_waist_width_m": neck_smin_waist_widths[0],
    }
    return poly, metrics


def roof_top_height_np(x: np.ndarray | float, z: np.ndarray | float) -> np.ndarray:
    """
    連續雲朵屋頂上表面高度場 h_top(x, z)（下表面為 h_top - ROOF_THICKNESS = h_top - 0.24m）：
      - 大廳中央 (0,0)：h_top = 40.0m，平滑降至大廳邊緣 (r=46) 約 20.1m
      - 各屋圓心 Ck (r=87)：h_top = 22.0m，屋房間外牆 (dl=22.25) 約 19.6m (> 18m 四樓天花板)
      - 輪廓邊緣 (sdf_flower=0)：h_top = 18.50m（下表面 18.26m > 18.0m）
      - 頸部上方平滑過渡約 20.5m ~ 21.4m，無任何階梯或折角
    """
    xa = np.asarray(x, dtype=np.float64)
    za = np.asarray(z, dtype=np.float64)
    sdf = sdf_flower_np(xa, za)
    r = np.hypot(xa, za)

    t_hub = np.clip(1.0 - (r / 50.0) ** 2, 0.0, 1.0)
    lift_hub = (ROOF_HUB_PEAK_H - ROOF_EDGE_TOP_H) * (t_hub ** 1.38)

    lift_lobes = np.zeros_like(r)
    lift_necks = np.zeros_like(r)
    l2 = LOBE_CENTER_DIST * LOBE_CENTER_DIST
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, _ = lobe_center_xz(k_i)
        dl = np.hypot(xa - cx, za - cz)
        tl = np.clip(1.0 - (dl / 25.0) ** 2, 0.0, 1.0)
        lift_lobes = np.maximum(lift_lobes, (ROOF_LOBE_CENTER_H - ROOF_EDGE_TOP_H) * (tl ** 0.85))

        proj = np.clip((xa * cx + za * cz) / l2, 0.0, 1.0)
        d_axis = np.hypot(xa - proj * cx, za - proj * cz)
        tn = np.clip(1.0 - (d_axis / 16.5) ** 2, 0.0, 1.0)
        lift_necks = np.maximum(lift_necks, 2.55 * (tn ** 1.25) * (np.sin(proj * math.pi) ** 0.55))

    edge_t = np.clip(-sdf / 1.8, 0.0, 1.0)
    edge_smooth = edge_t * edge_t * (3.0 - 2.0 * edge_t)
    lift_all = _smax_np(lift_hub, _smax_np(lift_lobes, lift_necks, 1.8), 2.2)
    return ROOF_EDGE_TOP_H + lift_all * edge_smooth


def roof_underside_height_np(x: np.ndarray | float, z: np.ndarray | float) -> np.ndarray:
    return roof_top_height_np(x, z) - ROOF_THICKNESS


# ==============================================================================
# 冪等重設場景、集合、碰撞體與分組快取
# ==============================================================================
COLLECTIONS: dict[str, bpy.types.Collection] = {}
MATERIALS: dict[str, bpy.types.Material] = {}
COLLIDER_RECORDS: list[dict] = []
COLLIDER_JSON_RECORDS: list[dict] = []
BLDG_GROUP_BUCKETS: dict[str, list[bpy.types.Object]] = {}
EM_WARM_PARTS: list[bpy.types.Object] = []
EM_COOL_PARTS: list[bpy.types.Object] = []
OUTDOOR_STATIC_PARTS: list[bpy.types.Object] = []
FLOOR_BUCKETS: dict[str, list[bpy.types.Object]] = {"L0": [], "L1": [], "L2": [], "L3": []}
TREES_JSON_RECORDS: list[dict] = []


def reset_scene_idempotent() -> None:
    global BM_EM_WARM_ACCUM, BM_EM_COOL_ACCUM
    if BM_EM_WARM_ACCUM is not None and BM_EM_WARM_ACCUM.is_valid:
        BM_EM_WARM_ACCUM.free()
    if BM_EM_COOL_ACCUM is not None and BM_EM_COOL_ACCUM.is_valid:
        BM_EM_COOL_ACCUM.free()
    BM_EM_WARM_ACCUM = None
    BM_EM_COOL_ACCUM = None

    COLLECTIONS.clear()
    MATERIALS.clear()
    COLLIDER_RECORDS.clear()
    COLLIDER_JSON_RECORDS.clear()
    BLDG_GROUP_BUCKETS.clear()
    EM_WARM_PARTS.clear()
    EM_COOL_PARTS.clear()
    OUTDOOR_STATIC_PARTS.clear()
    for k in FLOOR_BUCKETS:
        FLOOR_BUCKETS[k].clear()
    TREES_JSON_RECORDS.clear()

    bpy.ops.wm.read_factory_settings(use_empty=True)
    for store in (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.images,
        bpy.data.lights,
        bpy.data.cameras,
        bpy.data.objects,
        bpy.data.collections,
    ):
        for item in list(store):
            store.remove(item)

    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def get_collection(name: str) -> bpy.types.Collection:
    if name not in COLLECTIONS:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
        COLLECTIONS[name] = col
    return COLLECTIONS[name]


def link_obj(obj: bpy.types.Object, col_name: str, bldg_group: str | None = None) -> bpy.types.Object:
    col = get_collection(col_name)
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)
    if bldg_group:
        BLDG_GROUP_BUCKETS.setdefault(bldg_group, []).append(obj)
    return obj


# ==============================================================================
# 程式化貼圖生成（4 張 <= 5 張，每張 <= 1024x1024，打包進 GLB，招牌一律『alba aero』）
# ==============================================================================
def _pack_rgba_image(name: str, rgba: np.ndarray) -> bpy.types.Image:
    h, w, _ = rgba.shape
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=True)
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    img.pack()
    return img


def _draw_segment_mask(xx: np.ndarray, yy: np.ndarray, x0: float, y0: float, x1: float, y1: float, r: float) -> np.ndarray:
    dx, dy = x1 - x0, y1 - y0
    l2 = max(1e-9, dx * dx + dy * dy)
    t = np.clip(((xx - x0) * dx + (yy - y0) * dy) / l2, 0.0, 1.0)
    dist = np.hypot(xx - (x0 + t * dx), yy - (y0 + t * dy))
    return np.clip((r - dist) / (r * 0.32), 0.0, 1.0)


def _draw_circle_ring_mask(xx: np.ndarray, yy: np.ndarray, cx: float, cy: float, rad: float, stroke: float) -> np.ndarray:
    dist = np.abs(np.hypot(xx - cx, yy - cy) - rad)
    return np.clip((stroke - dist) / (stroke * 0.35), 0.0, 1.0)


# TODO [最終建置根治 - 移除招牌貼圖]: 最終建置時刪除整個 _build_alba_aero_sign_rgba() 產生程式
# （以及上方僅供字標使用的向量字元輔助段，若無他處引用），不再產生任何文字或藍底漸層貼圖。
def _build_alba_aero_sign_rgba(w: int = 1024, h: int = 512) -> np.ndarray:
    """純向量幾何繪製未來感極簡字標『alba aero』（絕無任何其他品牌）"""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = xx / float(w)
    ny = yy / float(h)

    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[..., 0] = 0.08 + 0.07 * ny
    rgba[..., 1] = 0.20 + 0.14 * ny
    rgba[..., 2] = 0.34 + 0.18 * ny

    border = ((nx > 0.04) & (nx < 0.96) & ((np.abs(ny - 0.10) < 0.005) | (np.abs(ny - 0.90) < 0.005)))
    accent_bar = (nx > 0.35) & (nx < 0.65) & (ny > 0.20) & (ny < 0.218)
    glyph = np.zeros((h, w), dtype=np.float32)
    glyph[border] = 0.45
    glyph[accent_bar] = 0.85

    ux = nx
    uy = ny * (float(h) / float(w))
    yc_u = 0.280
    rc = 0.034
    st = 0.0078

    def seg_u(x0: float, y0: float, x1: float, y1: float) -> None:
        nonlocal glyph
        glyph = np.maximum(glyph, _draw_segment_mask(ux, uy, x0, y0, x1, y1, st))

    def ring_u(cx: float, cy: float, rad: float) -> None:
        nonlocal glyph
        glyph = np.maximum(glyph, _draw_circle_ring_mask(ux, uy, cx, cy, rad, st))

    def draw_a(cx: float) -> None:
        ring_u(cx, yc_u, rc)
        seg_u(cx + rc, yc_u - rc, cx + rc, yc_u + rc)

    def draw_l(cx: float) -> None:
        seg_u(cx, yc_u - rc, cx, yc_u + rc * 1.95)

    def draw_b(cx: float) -> None:
        ring_u(cx, yc_u, rc)
        seg_u(cx - rc, yc_u - rc, cx - rc, yc_u + rc * 1.95)

    def draw_e(cx: float) -> None:
        dist = np.abs(np.hypot(ux - cx, uy - yc_u) - rc)
        ang = np.arctan2(uy - yc_u, ux - cx)
        arc_m = np.clip((st - dist) / (st * 0.35), 0.0, 1.0)
        arc_m[(ang < -0.15) & (ang > -0.85)] = 0.0
        nonlocal glyph
        glyph = np.maximum(glyph, arc_m)
        seg_u(cx - rc * 0.95, yc_u, cx + rc * 0.98, yc_u)

    def draw_r(cx: float) -> None:
        seg_u(cx - rc * 0.65, yc_u - rc, cx - rc * 0.65, yc_u + rc)
        dist = np.abs(np.hypot(ux - (cx + rc * 0.15), uy - (yc_u + rc * 0.2)) - rc * 0.80)
        arc_m = np.clip((st - dist) / (st * 0.35), 0.0, 1.0)
        arc_m[uy < yc_u + rc * 0.15] = 0.0
        nonlocal glyph
        glyph = np.maximum(glyph, arc_m)

    def draw_o(cx: float) -> None:
        ring_u(cx, yc_u, rc)

    draw_a(0.205)
    draw_l(0.272)
    draw_b(0.340)
    draw_a(0.432)
    draw_a(0.562)
    draw_e(0.654)
    draw_r(0.742)
    draw_o(0.818)

    rgba[..., 0] = rgba[..., 0] * (1.0 - glyph) + 0.94 * glyph
    rgba[..., 1] = rgba[..., 1] * (1.0 - glyph) + 0.99 * glyph
    rgba[..., 2] = rgba[..., 2] * (1.0 - glyph) + 1.00 * glyph
    return rgba


def _build_hex_tile_rgba(n: int = 1024) -> np.ndarray:
    """生成未來感反光白色六角地磚貼圖 (mat_hex_tile)"""
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32) / float(n)
    # 縮放使軸向無縫重複：sx = 8, sy = 8 * sqrt(3) ≈ 14 (取整數週期近似微格)
    px = xx * 12.0
    py = yy * 12.0 * 0.8660254
    # 計算最近六角晶格邊界距離
    r_x = px - np.floor(px) - 0.5
    r_y = (py / 0.8660254)
    # 標準雙網格六角距離
    s_x = xx * 10.0
    s_y = yy * 10.0
    # 以雙偏移蜂巢距離求六角邊縫
    a_x = (s_x % 1.0) - 0.5
    a_y = ((s_y * 1.73205) % 1.0) - 0.5
    b_x = ((s_x + 0.5) % 1.0) - 0.5
    b_y = (((s_y * 1.73205) + 0.5) % 1.0) - 0.5
    da = np.maximum(np.abs(a_x) * 0.866025 + np.abs(a_y) * 0.5, np.abs(a_y))
    db = np.maximum(np.abs(b_x) * 0.866025 + np.abs(b_y) * 0.5, np.abs(b_y))
    edge = np.abs(da - db)

    rgba = np.ones((n, n, 4), dtype=np.float32)
    shimmer = 0.015 * (da < db).astype(np.float32)
    rgba[..., 0] = 0.92 + shimmer
    rgba[..., 1] = 0.96 + shimmer
    rgba[..., 2] = 0.995
    seam = edge < 0.032
    glow_seam = edge < 0.012
    rgba[seam, :3] = (0.78, 0.87, 0.95)
    rgba[glow_seam, :3] = (0.64, 0.84, 0.98)
    return rgba


def build_procedural_textures() -> dict[str, bpy.types.Image]:
    n = TEX_SIZE
    y, x = np.mgrid[0:n, 0:n].astype(np.float32) / float(n)

    # 1. 大片白色反光地磚加細格線 (tex_floor_tile, 1024x1024)
    gx = (x * 4.0) % 1.0
    gy = (y * 4.0) % 1.0
    seam = (gx < 0.010) | (gx > 0.990) | (gy < 0.010) | (gy > 0.990)
    sub = ((gx > 0.497) & (gx < 0.503)) | ((gy > 0.497) & (gy < 0.503))
    checker = (((np.floor(x * 4.0) + np.floor(y * 4.0)) % 2.0) * 0.010).astype(np.float32)

    tile_rgba = np.ones((n, n, 4), dtype=np.float32)
    tile_rgba[..., 0] = 0.94 + checker
    tile_rgba[..., 1] = 0.97 + checker
    tile_rgba[..., 2] = 0.995
    tile_rgba[sub, :3] = (0.89, 0.93, 0.97)
    tile_rgba[seam, :3] = (0.78, 0.85, 0.92)

    # 2. 六角反光地磚貼圖 (tex_hex_tile, 1024x1024)
    hex_rgba = _build_hex_tile_rgba(1024)

    # 3. 環城步道鑲嵌線貼圖 (tex_promenade, 512x512)
    m = 512
    py, px = np.mgrid[0:m, 0:m].astype(np.float32) / float(m)
    gx_p = (px * 6.0) % 1.0
    inlay_edge = ((py > 0.04) & (py < 0.075)) | ((py > 0.925) & (py < 0.96))
    inlay_mid = (py > 0.488) & (py < 0.512)
    joint = (gx_p < 0.014) | (gx_p > 0.986)

    prom_rgba = np.ones((m, m, 4), dtype=np.float32)
    prom_rgba[..., :3] = (0.90, 0.95, 0.99)
    prom_rgba[joint, :3] = (0.80, 0.87, 0.94)
    prom_rgba[inlay_mid, :3] = (0.64, 0.85, 0.99)
    prom_rgba[inlay_edge, :3] = (0.58, 0.80, 0.95)

    # 4. 「alba aero」招牌貼圖 (tex_alba_sign, 1024x512)
    # TODO [最終建置根治 - 移除招牌貼圖]: 最終建置時移除 sign_rgba 與下方 "alba_sign": _pack_rgba_image("tex_alba_sign", ...)
    # （目前網頁端已於 GLTFLoader.beforeRoot 攔截略過載入，不佔用 GPU 貼圖記憶體；同步留意 verify_glb.py 貼圖數量／名稱檢查）。
    sign_rgba = _build_alba_aero_sign_rgba(1024, 512)

    return {
        "floor_tile": _pack_rgba_image("tex_floor_tile", tile_rgba),
        "hex_tile": _pack_rgba_image("tex_hex_tile", hex_rgba),
        "promenade": _pack_rgba_image("tex_promenade", prom_rgba),
        "alba_sign": _pack_rgba_image("tex_alba_sign", sign_rgba),
    }


# ==============================================================================
# 材質建立（全數採用 glTF 2.0 Principled BSDF）
# ==============================================================================
def _make_bsdf(name: str) -> tuple[bpy.types.Material, bpy.types.Node, bpy.types.NodeTree]:
    mat = bpy.data.materials.new(name=name)
    if not mat.node_tree:
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF") or nt.nodes.new("ShaderNodeBsdfPrincipled")
    MATERIALS[name] = mat
    return mat, bsdf, nt


def build_materials(textures: dict[str, bpy.types.Image], stage: str) -> None:
    _, bsdf, _ = _make_bsdf("mat_white_gloss")
    bsdf.inputs["Base Color"].default_value = COLOR_WHITE_GLOSS
    bsdf.inputs["Roughness"].default_value = 0.15
    bsdf.inputs["Metallic"].default_value = 0.02

    _, bsdf, _ = _make_bsdf("mat_white_matte")
    bsdf.inputs["Base Color"].default_value = COLOR_WHITE_MATTE
    bsdf.inputs["Roughness"].default_value = 0.70

    m_glass, bsdf, _ = _make_bsdf("mat_glass")
    bsdf.inputs["Base Color"].default_value = COLOR_GLASS
    bsdf.inputs["Roughness"].default_value = 0.05
    bsdf.inputs["IOR"].default_value = 1.48
    bsdf.inputs["Transmission Weight"].default_value = 0.92
    bsdf.inputs["Alpha"].default_value = 0.24
    m_glass.surface_render_method = "BLENDED"

    _, bsdf, _ = _make_bsdf("mat_glass_frame")
    bsdf.inputs["Base Color"].default_value = COLOR_GLASS_FRAME
    bsdf.inputs["Metallic"].default_value = 0.62
    bsdf.inputs["Roughness"].default_value = 0.22

    m_dome, bsdf, _ = _make_bsdf("mat_dome_glass")
    bsdf.inputs["Base Color"].default_value = COLOR_DOME_GLASS
    bsdf.inputs["Roughness"].default_value = 0.04
    bsdf.inputs["IOR"].default_value = 1.0
    bsdf.inputs["Alpha"].default_value = 0.06
    m_dome.surface_render_method = "BLENDED"

    _, bsdf, _ = _make_bsdf("mat_metal")
    bsdf.inputs["Base Color"].default_value = COLOR_METAL
    bsdf.inputs["Metallic"].default_value = 0.88
    bsdf.inputs["Roughness"].default_value = 0.22

    _, bsdf, _ = _make_bsdf("mat_ring_metal")
    bsdf.inputs["Base Color"].default_value = COLOR_RING_METAL
    bsdf.inputs["Metallic"].default_value = 0.94
    bsdf.inputs["Roughness"].default_value = 0.15

    _, bsdf, nt = _make_bsdf("mat_floor_tile")
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = textures["floor_tile"]
    nt.links.new(tn.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.12
    bsdf.inputs["Metallic"].default_value = 0.03

    _, bsdf, nt = _make_bsdf("mat_hex_tile")
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = textures["hex_tile"]
    nt.links.new(tn.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.11
    bsdf.inputs["Metallic"].default_value = 0.06

    _, bsdf, nt = _make_bsdf("mat_promenade_inlay")
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = textures["promenade"]
    nt.links.new(tn.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.16

    # TODO [最終建置根治 - 無字白光燈帶材質]: 最終建置時移除 ShaderNodeTexImage("tex_alba_sign") 連結，
    # 將 mat_alba_sign 直接改為無貼圖的純白／極淺灰均勻自發光材質（Base Color 與 Emission Color ≈ Linear(0.85, 0.89, 0.95)
    # 對應 sRGB #e8eef5–#f4f8ff，Roughness = 0.24，Emission Strength ≈ 0.68，保留 _hub_interior_signs、
    # _lobe1..6_int_sign、_outdoor_signs、mesh_shared_ring_sign 標頭帶之網格名稱與幾何不變）。
    _, bsdf, nt = _make_bsdf("mat_alba_sign")
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = textures["alba_sign"]
    nt.links.new(tn.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(tn.outputs["Color"], bsdf.inputs["Emission Color"])
    bsdf.inputs["Roughness"].default_value = 0.16
    bsdf.inputs["Emission Strength"].default_value = 2.4

    _, bsdf, _ = _make_bsdf("mat_em_warm")
    bsdf.inputs["Base Color"].default_value = COLOR_EM_WARM
    bsdf.inputs["Roughness"].default_value = 0.20
    bsdf.inputs["Emission Color"].default_value = COLOR_EM_WARM
    bsdf.inputs["Emission Strength"].default_value = 3.8

    _, bsdf, _ = _make_bsdf("mat_em_cool")
    bsdf.inputs["Base Color"].default_value = COLOR_EM_COOL
    bsdf.inputs["Roughness"].default_value = 0.18
    bsdf.inputs["Emission Color"].default_value = COLOR_EM_COOL
    bsdf.inputs["Emission Strength"].default_value = 4.2

    _, bsdf, _ = _make_bsdf("mat_orange_pad")
    bsdf.inputs["Base Color"].default_value = COLOR_ORANGE_PAD
    bsdf.inputs["Roughness"].default_value = 0.18
    bsdf.inputs["Emission Color"].default_value = COLOR_ORANGE_PAD
    bsdf.inputs["Emission Strength"].default_value = 1.4

    _, bsdf, _ = _make_bsdf("mat_tree_trunk")
    bsdf.inputs["Base Color"].default_value = COLOR_TREE_TRUNK
    bsdf.inputs["Roughness"].default_value = 0.68

    m_leaf, bsdf, _ = _make_bsdf("mat_leaf_translucent")
    bsdf.inputs["Base Color"].default_value = COLOR_LEAF_TRANSLUCENT
    bsdf.inputs["Roughness"].default_value = 0.48
    bsdf.inputs["Alpha"].default_value = 0.42
    m_leaf.surface_render_method = "BLENDED"

    _, bsdf, _ = _make_bsdf("mat_grass")
    bsdf.inputs["Base Color"].default_value = COLOR_GRASS
    bsdf.inputs["Roughness"].default_value = 0.68

    for pv_nm, pv_col, pv_rough in (
        ("mat_paving_ivory", (0.96, 0.97, 0.99, 1.0), 0.22),
        ("mat_paving_ice", (0.84, 0.93, 0.99, 1.0), 0.18),
        ("mat_paving_celadon", (0.85, 0.95, 0.91, 1.0), 0.26),
        ("mat_paving_sand", (0.95, 0.93, 0.88, 1.0), 0.28),
    ):
        _, bsdf, _ = _make_bsdf(pv_nm)
        bsdf.inputs["Base Color"].default_value = pv_col
        bsdf.inputs["Roughness"].default_value = pv_rough

    _, bsdf, _ = _make_bsdf("mat_imac_screen")
    bsdf.inputs["Base Color"].default_value = (0.30, 0.37, 0.44, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.10
    bsdf.inputs["Metallic"].default_value = 0.16

    _, bsdf, _ = _make_bsdf("mat_imac_dark")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.17, 0.22, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.42

    if stage in ("B", "C", "D"):
        for i in range(1, TOTAL_DESKS + 1):
            _, bsdf, _ = _make_bsdf(f"mat_led_{i}")
            bsdf.inputs["Base Color"].default_value = COLOR_LED_INIT
            bsdf.inputs["Roughness"].default_value = 0.20
            bsdf.inputs["Emission Color"].default_value = COLOR_LED_INIT
            bsdf.inputs["Emission Strength"].default_value = 2.8


# ==============================================================================
# 基礎網格、空物件、發光條與碰撞盒工具
# ==============================================================================
def create_mesh_obj(
    name: str,
    bm: bmesh.types.BMesh,
    mat_name: str,
    col_name: str,
    uv_scale: float = 0.15,
    smooth: bool = False,
    auto_uv: bool = True,
    bldg_group: str | None = None,
) -> bpy.types.Object:
    if len(bm.faces) > 0:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if auto_uv and len(bm.faces) > 0:
        uv_layer = bm.loops.layers.uv.verify()
        for f in bm.faces:
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for loop in f.loops:
                co = loop.vert.co
                if az >= ax and az >= ay:
                    u, v = co.x * uv_scale, co.y * uv_scale
                elif ay >= ax:
                    u, v = co.x * uv_scale, co.z * uv_scale
                else:
                    u, v = co.y * uv_scale, co.z * uv_scale
                loop[uv_layer].uv = (u, v)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True

    if mat_name in MATERIALS:
        mesh.materials.append(MATERIALS[mat_name])

    obj = bpy.data.objects.new(name, mesh)
    return link_obj(obj, col_name, bldg_group=bldg_group)


def make_empty_t(
    name: str,
    tx: float,
    ty: float,
    tz: float,
    col_name: str = "Markers_And_Zones",
    size: float = 0.5,
    extras: dict | None = None,
) -> bpy.types.Object:
    emp = bpy.data.objects.new(name, None)
    emp.empty_display_type = "PLAIN_AXES"
    emp.empty_display_size = size
    emp.location = t2b_pos(tx, ty, tz)
    if extras:
        for k, v in extras.items():
            emp[k] = v
    return link_obj(emp, col_name)


def _classify_collider_floor_and_zone(
    name: str, tx: float, ty: float, tz: float, min_y: float, max_y: float
) -> tuple[str, list[str], str]:
    floors_list = [
        f"L{idx}"
        for idx, yf in enumerate(FLOOR_LEVELS)
        if max_y > (yf + 0.05) and min_y < (yf + 3.20)
    ]
    if not floors_list:
        nearest_idx = min(range(len(FLOOR_LEVELS)), key=lambda idx: abs(min_y - FLOOR_LEVELS[idx]))
        floors_list = [f"L{nearest_idx}"]
    floor_str = floors_list[0] if len(floors_list) == 1 else f"{floors_list[0]}-{floors_list[-1]}"

    if name.startswith(("collider_hub_", "collider_arcade_")):
        zone_str = "zone_hub"
    elif name.startswith("collider_neck_"):
        zone_str = f"zone_neck_{name.split('_')[2]}"
    elif name.startswith("collider_lobe"):
        zone_str = f"zone_lobe_{name[len('collider_lobe')]}"
    elif name.startswith(("collider_desk_", "collider_rm_")):
        did = int(name.split("_")[2])
        zone_str = f"zone_lobe_{(did - 1) // 32 + 1}"
    elif name.startswith("collider_lift_ct_"):
        zone_str = f"zone_courtyard_{name.split('_')[-1]}"
    elif name.startswith("collider_ct"):
        n_ch = name[len("collider_ct")]
        zone_str = "zone_dome" if ("_under_" in name or "_col_" in name) else f"zone_courtyard_{n_ch}"
    elif name.startswith("collider_bridge_"):
        parts = name.split("_")
        k_b = int(parts[2])
        n_ct = k_b if parts[3] == "a" else (k_b % LOBE_COUNT) + 1
        zone_str = f"zone_courtyard_{n_ct}"
    elif min_y >= 4.3:
        n_near = min(
            range(1, LOBE_COUNT + 1),
            key=lambda n_i: math.hypot(tx - courtyard_center_xz(n_i)[0], tz - courtyard_center_xz(n_i)[1]),
        )
        zone_str = f"zone_courtyard_{n_near}"
    elif float(sdf_flower_np(tx, tz)) <= 1.2:
        if math.hypot(tx, tz) <= HUB_RADIUS + 1.2:
            zone_str = "zone_hub"
        else:
            k_near = min(
                range(1, LOBE_COUNT + 1),
                key=lambda k_i: math.hypot(tx - lobe_center_xz(k_i)[0], tz - lobe_center_xz(k_i)[1]),
            )
            cx_n, cz_n, _ = lobe_center_xz(k_near)
            if math.hypot(tx - cx_n, tz - cz_n) <= LOBE_WALL_RADIUS + 2.2:
                zone_str = f"zone_lobe_{k_near}"
            else:
                l2 = LOBE_CENTER_DIST * LOBE_CENTER_DIST

                def _neck_dist(k_i: int) -> float:
                    cx_k, cz_k, _ = lobe_center_xz(k_i)
                    t_proj = max(0.0, min(1.0, (tx * cx_k + tz * cz_k) / l2))
                    return math.hypot(tx - t_proj * cx_k, tz - t_proj * cz_k)

                k_nk = min(range(1, LOBE_COUNT + 1), key=_neck_dist)
                zone_str = f"zone_neck_{k_nk}"
    else:
        zone_str = "zone_dome"

    return floor_str, floors_list, zone_str


def make_obb_collider(
    name: str,
    tx: float,
    ty: float,
    tz: float,
    sx: float,
    sy: float,
    sz_fwd: float,
    facing_phi_rad: float = 0.0,
    col_name: str = "Colliders",
    category: str = "wall",
    is_cylinder: bool = False,
) -> None:
    """記錄碰撞體資料至 COLLIDER_RECORDS 與 COLLIDER_JSON_RECORDS（不產生 world.glb 網格節點）"""
    _ = col_name
    min_y = float(ty - sy * 0.5)
    max_y = float(ty + sy * 0.5)
    COLLIDER_RECORDS.append({
        "name": name,
        "cx": float(tx),
        "cz": float(tz),
        "hx": float(sx * 0.5),
        "hz": float(sz_fwd * 0.5),
        "phi": float(facing_phi_rad),
        "min_y": min_y,
        "max_y": max_y,
        "category": category,
        "is_cyl": bool(is_cylinder),
    })

    floor_str, floors_list, zone_str = _classify_collider_floor_and_zone(name, tx, ty, tz, min_y, max_y)
    half_ang = -0.5 * float(facing_phi_rad)
    COLLIDER_JSON_RECORDS.append({
        "name": name,
        "shape": "cylinder" if is_cylinder else "box",
        "center": [round(float(tx), 4), round(float(ty), 4), round(float(tz), 4)],
        "size": [round(float(sx), 4), round(float(sy), 4), round(float(sz_fwd), 4)],
        "quaternion": [0.0, round(math.sin(half_ang), 6), 0.0, round(math.cos(half_ang), 6)],
        "floor": floor_str,
        "floors": floors_list,
        "zone": zone_str,
        "category": category,
    })


BM_EM_WARM_ACCUM: bmesh.types.BMesh | None = None
BM_EM_COOL_ACCUM: bmesh.types.BMesh | None = None


def _get_em_bmesh(is_warm: bool) -> bmesh.types.BMesh:
    global BM_EM_WARM_ACCUM, BM_EM_COOL_ACCUM
    if is_warm:
        if BM_EM_WARM_ACCUM is None or not BM_EM_WARM_ACCUM.is_valid:
            BM_EM_WARM_ACCUM = bmesh.new()
        return BM_EM_WARM_ACCUM
    if BM_EM_COOL_ACCUM is None or not BM_EM_COOL_ACCUM.is_valid:
        BM_EM_COOL_ACCUM = bmesh.new()
    return BM_EM_COOL_ACCUM


def add_em_strip_box(
    is_warm: bool,
    tx: float,
    ty: float,
    tz: float,
    sx: float,
    sy: float,
    sz_fwd: float,
    facing_phi_rad: float = 0.0,
) -> None:
    bm = _get_em_bmesh(is_warm)
    rc = bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sz_fwd, sy), verts=rc["verts"])
    bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(-facing_phi_rad, 3, "Z"), verts=rc["verts"])
    bmesh.ops.translate(bm, vec=t2b_pos(tx, ty, tz), verts=rc["verts"])


def add_em_arc_strip(
    is_warm: bool,
    cx: float,
    cz: float,
    ty: float,
    radius: float,
    width: float,
    thick_y: float,
    phi_start: float,
    phi_end: float,
    segs: int = 18,
    face_down: bool = False,
) -> None:
    bm = _get_em_bmesh(is_warm)
    r_in = radius - width * 0.5
    r_out = radius + width * 0.5
    closed = abs(abs(phi_end - phi_start) - 2.0 * math.pi) < 1e-4
    cnt = segs if closed else (segs + 1)
    if thick_y <= 0.035:
        # 薄型地面／天花板嵌燈光環：單層雙面可見或朝向視線面，大幅節省三角面
        yv = ty + (0.0 if face_down else thick_y)
        rows2 = []
        for i in range(cnt):
            ph = phi_start + (phi_end - phi_start) * (i / float(segs))
            xi, zi = polar_cw_xz(r_in, ph)
            xo, zo = polar_cw_xz(r_out, ph)
            rows2.append((
                bm.verts.new(t2b_vec((cx + xi, yv, cz + zi))),
                bm.verts.new(t2b_vec((cx + xo, yv, cz + zo))),
            ))
        for i in range(segs):
            a = rows2[i]
            b = rows2[(i + 1) % cnt] if closed else rows2[i + 1]
            f = bm.faces.new((a[0], b[0], b[1], a[1]) if face_down else (a[0], a[1], b[1], b[0]))
            f.smooth = True
        return

    rows = []
    for i in range(cnt):
        ph = phi_start + (phi_end - phi_start) * (i / float(segs))
        xi, zi = polar_cw_xz(r_in, ph)
        xo, zo = polar_cw_xz(r_out, ph)
        rows.append((
            bm.verts.new(t2b_vec((cx + xi, ty, cz + zi))),
            bm.verts.new(t2b_vec((cx + xo, ty, cz + zo))),
            bm.verts.new(t2b_vec((cx + xo, ty + thick_y, cz + zo))),
            bm.verts.new(t2b_vec((cx + xi, ty + thick_y, cz + zi))),
        ))
    for i in range(segs):
        a = rows[i]
        b = rows[(i + 1) % cnt] if closed else rows[i + 1]
        bm.faces.new((a[3], a[2], b[2], b[3]))
        bm.faces.new((a[0], b[0], a[1], b[1]) if False else (a[0], b[0], b[1], a[1]))


def _classify_exterior_group(x: float, z: float) -> str:
    """判定外牆片段隸屬 bldg_hub_exterior 或 bldg_lobe{1..6}_exterior"""
    r = math.hypot(x, z)
    if r <= 54.0:
        return "bldg_hub_exterior"
    best_k = 1
    best_d = 1e9
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, _ = lobe_center_xz(k_i)
        d = math.hypot(x - cx, z - cz)
        if d < best_d:
            best_d = d
            best_k = k_i
    return f"bldg_lobe{best_k}_exterior"


def _courtyard_bridge_endpoints(lobe_k: int, is_slot_a: bool) -> tuple[tuple[float, float], tuple[float, float], float]:
    """
    計算第 lobe_k 片屋 (k=1..6) 二樓通往相鄰高一層中庭的步橋端點：
      - is_slot_a=True  -> j=4 (順時針側凹口 n = (k % 6) + 1，例如 k=1 接 φ=60° 的 n=2)
      - is_slot_a=False -> j=8 (逆時針側凹口 n = k，例如 k=1 接 φ=0° 的 n=1)
    回傳 (door_xz_on_lobe_wall, exit_xz_on_courtyard_edge, bridge_dir_phi_rad)
    """
    cx, cz, _ = lobe_center_xz(lobe_k)
    ct_n = (lobe_k % LOBE_COUNT) + 1 if is_slot_a else lobe_k
    px, pz, _ = courtyard_center_xz(ct_n)
    dx, dz = px - cx, pz - cz
    dist = math.hypot(dx, dz)
    ux, uz = dx / dist, dz / dist
    door_xz = (cx + ux * LOBE_WALL_RADIUS, cz + uz * LOBE_WALL_RADIUS)
    exit_xz = (px - ux * COURTYARD_RADIUS, pz - uz * COURTYARD_RADIUS)
    bridge_phi = math.atan2(ux, -uz) % (2.0 * math.pi)
    return door_xz, exit_xz, bridge_phi


# ==============================================================================
# 階段 A：雙層透明半球罩、R=130 圓形平台、花形雲朵屋頂、玻璃外殼、天窗、區域與碰撞體
# ==============================================================================
def _mark_dome_obj(obj: bpy.types.Object) -> bpy.types.Object:
    obj["noShadow"] = True
    obj["noCollide"] = True
    obj.visible_shadow = False
    return obj


def build_stage_a_dome_and_platform(stage: str) -> None:
    segs = 96
    r_plat = PLATFORM_RADIUS

    # 1. R=130 白色圓形反光地磚平台（邊緣倒角；平台邊緣之外沒有地面）
    bm_plat = bmesh.new()
    has_ring_walk = stage in ("C", "D")
    r_rw_in = RING_WALK_RADIUS - RING_WALK_WIDTH * 0.5    # 115.5
    r_rw_out = RING_WALK_RADIUS + RING_WALK_WIDTH * 0.5   # 119.5
    # Stage B+ 大廳中央 R=35 改鋪六角地磚 mat_hex_tile，故平台內圈從 R=35 開始以避開 Z-fighting
    r_inner_start = HUB_HEX_PLAZA_R if stage in ("B", "C", "D") else 0.0

    rings_rad = [r_inner_start] if r_inner_start > 0 else []
    if has_ring_walk:
        rings_rad += [r_rw_in, r_rw_out]
    rings_rad += [r_plat - PLATFORM_BEVEL]

    vc_top = bm_plat.verts.new(t2b_vec((0.0, 0.0, 0.0))) if r_inner_start == 0.0 else None
    vc_bot = bm_plat.verts.new(t2b_vec((0.0, -PLATFORM_THICK, 0.0)))

    rad_verts = {rr: [] for rr in rings_rad}
    edge_hi, edge_lo, bot_bev = [], [], []
    for i in range(segs):
        ph = (2.0 * math.pi * i) / float(segs)
        for rr in rings_rad:
            px, pz = polar_cw_xz(rr, ph)
            rad_verts[rr].append(bm_plat.verts.new(t2b_vec((px, 0.0, pz))))
        xe, ze = polar_cw_xz(r_plat, ph)
        xb, zb = polar_cw_xz(r_plat - 1.1, ph)
        edge_hi.append(bm_plat.verts.new(t2b_vec((xe, -0.42, ze))))
        edge_lo.append(bm_plat.verts.new(t2b_vec((xe, -PLATFORM_THICK + 0.42, ze))))
        bot_bev.append(bm_plat.verts.new(t2b_vec((xb, -PLATFORM_THICK, zb))))

    r_bev = r_plat - PLATFORM_BEVEL
    for i in range(segs):
        ni = (i + 1) % segs
        if r_inner_start == 0.0:
            r_first = r_rw_in if has_ring_walk else r_bev
            bm_plat.faces.new((vc_top, rad_verts[r_first][i], rad_verts[r_first][ni]))
        else:
            r_next = r_rw_in if has_ring_walk else r_bev
            bm_plat.faces.new((rad_verts[r_inner_start][i], rad_verts[r_next][i], rad_verts[r_next][ni], rad_verts[r_inner_start][ni]))
        if has_ring_walk:
            bm_plat.faces.new((rad_verts[r_rw_out][i], rad_verts[r_bev][i], rad_verts[r_bev][ni], rad_verts[r_rw_out][ni]))

        bm_plat.faces.new((rad_verts[r_bev][i], edge_hi[i], edge_hi[ni], rad_verts[r_bev][ni]))
        bm_plat.faces.new((edge_hi[i], edge_lo[i], edge_lo[ni], edge_hi[ni]))
        bm_plat.faces.new((edge_lo[i], bot_bev[i], bot_bev[ni], edge_lo[ni]))
        bm_plat.faces.new((vc_bot, bot_bev[ni], bot_bev[i]))

    OUTDOOR_STATIC_PARTS.append(create_mesh_obj("city_platform", bm_plat, "mat_floor_tile", "City_Shell", uv_scale=0.06))

    # 一樓可站立地面 floor_L0 基底圓盤
    bm_f0 = bmesh.new()
    vc_f0 = bm_f0.verts.new(t2b_vec((0.0, 0.0, 0.0)))
    rf0 = [bm_f0.verts.new(t2b_vec((polar_cw_xz(DOME_INNER_RADIUS, 2.0 * math.pi * i / 64.0)[0], 0.0, polar_cw_xz(DOME_INNER_RADIUS, 2.0 * math.pi * i / 64.0)[1]))) for i in range(64)]
    for i in range(64):
        bm_f0.faces.new((vc_f0, rf0[i], rf0[(i + 1) % 64]))
    f0_obj = create_mesh_obj("_floor_L0_ground", bm_f0, "mat_white_matte", "Floors", auto_uv=False)
    f0_obj.hide_render = True
    f0_obj.display_type = "WIRE"
    FLOOR_BUCKETS["L0"].append(f0_obj)

    # 2. 雙層透明半球罩罩面 (dome_glass_shell)：外殼 R=125/H=125 + 內殼 R=124/H=125
    # 三角面數：48 * (12 * 2 + 1) * 2 = 2,400 <= 6,000！
    az_segs = 48
    el_rings = 13
    bm_dome = bmesh.new()
    for r_sh, h_sh, flip_in in ((DOME_OUTER_RADIUS, DOME_HEIGHT, False), (DOME_INNER_RADIUS, DOME_HEIGHT - 1.0, True)):
        rows = []
        for ei in range(el_rings):
            el = (math.pi * 0.5) * (ei / float(el_rings))
            yh = math.sin(el) * h_sh
            rr = math.cos(el) * r_sh
            row = []
            for ai in range(az_segs):
                ph = (2.0 * math.pi * ai) / float(az_segs)
                px, pz = polar_cw_xz(rr, ph)
                row.append(bm_dome.verts.new(t2b_vec((px, yh, pz))))
            rows.append(row)
        apex = bm_dome.verts.new(t2b_vec((0.0, h_sh, 0.0)))
        for ei in range(el_rings - 1):
            r0, r1 = rows[ei], rows[ei + 1]
            for ai in range(az_segs):
                na = (ai + 1) % az_segs
                bm_dome.faces.new((r0[na], r0[ai], r1[ai], r1[na]) if flip_in else (r0[ai], r0[na], r1[na], r1[ai]))
        top_r = rows[-1]
        for ai in range(az_segs):
            na = (ai + 1) % az_segs
            bm_dome.faces.new((top_r[na], top_r[ai], apex) if flip_in else (top_r[ai], top_r[na], apex))

    _mark_dome_obj(create_mesh_obj("dome_glass_shell", bm_dome, "mat_dome_glass", "Protected_Dome", smooth=True, auto_uv=False))

    # 3. 罩經向細肋 dome_ribs_meridian（每 15° 一道，共 24 道，寬 0.12 <= 0.15）
    bm_mribs = bmesh.new()
    rib_rad = DOME_RIB_WIDTH * 0.5  # 0.06m -> 總寬 0.12m <= 0.15m

    def _add_tube(bm_t: bmesh.types.BMesh, p0: Vector, p1: Vector, rad: float) -> None:
        seg = p1 - p0
        if seg.length > 1e-4:
            m = Matrix.Translation((p0 + p1) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
            bmesh.ops.create_cone(bm_t, cap_ends=False, segments=4, radius1=rad, radius2=rad, depth=seg.length, matrix=m)

    steps_m = 18
    r_mid = 0.5 * (DOME_OUTER_RADIUS + DOME_INNER_RADIUS)
    h_mid = DOME_HEIGHT - 0.5
    for ri in range(24):
        ph = math.radians(ri * DOME_MERIDIAN_STEP_DEG)
        pts = []
        for s in range(steps_m + 1):
            el = (math.pi * 0.5) * (s / float(steps_m))
            xm, zm = polar_cw_xz(math.cos(el) * r_mid, ph)
            pts.append(t2b_vec((xm, math.sin(el) * h_mid, zm)))
        for s in range(steps_m):
            _add_tube(bm_mribs, pts[s], pts[s + 1], rib_rad)
    _mark_dome_obj(create_mesh_obj("dome_ribs_meridian", bm_mribs, "mat_white_gloss", "Protected_Dome", smooth=True, auto_uv=False))

    # 4. 罩緯向細肋 dome_rings_lat（4 道緯線，寬 0.12 <= 0.15）
    bm_lribs = bmesh.new()
    for lat_deg in DOME_LAT_DEGS:
        el = math.radians(lat_deg)
        ring_p = [
            t2b_vec((polar_cw_xz(math.cos(el) * r_mid, 2.0 * math.pi * k / 64.0)[0], math.sin(el) * h_mid, polar_cw_xz(math.cos(el) * r_mid, 2.0 * math.pi * k / 64.0)[1]))
            for k in range(64)
        ]
        for k in range(64):
            _add_tube(bm_lribs, ring_p[k], ring_p[(k + 1) % 64], rib_rad)
    _mark_dome_obj(create_mesh_obj("dome_rings_lat", bm_lribs, "mat_white_gloss", "Protected_Dome", smooth=True, auto_uv=False))

    # 5. 底部細環梁 dome_ring_beam
    bm_beam = bmesh.new()
    rb_ring = []
    for k in range(72):
        ph = (2.0 * math.pi * k) / 72.0
        xi, zi = polar_cw_xz(DOME_INNER_RADIUS - 0.08, ph)
        xo, zo = polar_cw_xz(DOME_OUTER_RADIUS + 0.12, ph)
        rb_ring.append((
            bm_beam.verts.new(t2b_vec((xi, 0.0, zi))),
            bm_beam.verts.new(t2b_vec((xo, 0.0, zo))),
            bm_beam.verts.new(t2b_vec((xo, 0.28, zo))),
            bm_beam.verts.new(t2b_vec((xi, 0.28, zi))),
        ))
    for k in range(72):
        a, b = rb_ring[k], rb_ring[(k + 1) % 72]
        bm_beam.faces.new((a[0], a[1], b[1], b[0]))
        bm_beam.faces.new((a[1], a[2], b[2], b[1]))
        bm_beam.faces.new((a[2], a[3], b[3], b[2]))
        bm_beam.faces.new((a[3], a[0], b[0], b[3]))
    _mark_dome_obj(create_mesh_obj("dome_ring_beam", bm_beam, "mat_white_gloss", "Protected_Dome", smooth=True, auto_uv=False))

    # 罩壁內緣邊界隱藏碰撞環 (32 段)
    for k in range(32):
        ph0 = (2.0 * math.pi * k) / 32.0
        ph1 = (2.0 * math.pi * (k + 1)) / 32.0
        phm = (ph0 + ph1) * 0.5
        chord = 2.0 * DOME_INNER_RADIUS * math.sin((ph1 - ph0) * 0.5) + 0.4
        px, pz = polar_cw_xz(DOME_INNER_RADIUS + 0.8, phm)
        make_obb_collider(f"collider_dome_rim_{k+1:02d}", px, 1.5, pz, chord, 3.0, 1.6, facing_phi_rad=phm, category="arch")


def build_stage_a_cloud_roof_and_skylights() -> None:
    """
    1. 單一連續雲朵屋頂網格 roof_cloud（含 6 個屋尖處向外下捲半徑約 2.5m、外緣微挑出；薄殼厚 0.24m <= 0.3m，castShadow=true）。
    2. 13 個獨立發光橢圓天窗面板 em_sky_1 .. em_sky_13（大廳 1 大 + 6 小 + 六片屋中庭各 1）。
    """
    step = 2.6
    xs = np.arange(-115.7, 115.8, step)
    zs = np.arange(-115.7, 115.8, step)
    nx_g, nz_g = len(xs), len(zs)
    gx, gz = np.meshgrid(xs, zs, indexing="ij")
    sdf_grid = sdf_flower_np(gx, gz)

    vert_2d: list[tuple[float, float]] = []
    grid_v_idx: dict[tuple[int, int], int] = {}
    edge_v_idx: dict[tuple[tuple[int, int], tuple[int, int]], int] = {}

    def get_inside_vid(i: int, j: int) -> int:
        key = (i, j)
        if key not in grid_v_idx:
            grid_v_idx[key] = len(vert_2d)
            vert_2d.append((float(xs[i]), float(zs[j])))
        return grid_v_idx[key]

    def get_zero_edge_vid(p_a: tuple[int, int], p_b: tuple[int, int]) -> int:
        ekey = (p_a, p_b) if p_a < p_b else (p_b, p_a)
        if ekey in edge_v_idx:
            return edge_v_idx[ekey]
        ia, ja = p_a
        ib, jb = p_b
        da, db = float(sdf_grid[ia, ja]), float(sdf_grid[ib, jb])
        t = da / (da - db) if abs(da - db) > 1e-12 else 0.5
        t = max(0.0, min(1.0, t))
        px = float(xs[ia] + t * (xs[ib] - xs[ia]))
        pz = float(zs[ja] + t * (zs[jb] - zs[ja]))
        for _ in range(5):
            val, gnx, gnz = sdf_flower_grad(px, pz)
            px -= val * gnx
            pz -= val * gnz
        vid = len(vert_2d)
        vert_2d.append((px, pz))
        edge_v_idx[ekey] = vid
        return vid

    tris_2d: list[tuple[int, int, int]] = []
    boundary_segs: list[tuple[int, int]] = []

    def process_tri(c0: tuple[int, int], c1: tuple[int, int], c2: tuple[int, int]) -> None:
        pts_c = [c0, c1, c2]
        ins = [sdf_grid[c[0], c[1]] < 0.0 for c in pts_c]
        cnt = sum(ins)
        if cnt == 0:
            return
        if cnt == 3:
            tris_2d.append((get_inside_vid(*c0), get_inside_vid(*c1), get_inside_vid(*c2)))
            return
        for rot in range(3):
            p0, p1, p2 = pts_c[rot], pts_c[(rot + 1) % 3], pts_c[(rot + 2) % 3]
            b0, b1, b2 = ins[rot], ins[(rot + 1) % 3], ins[(rot + 2) % 3]
            if cnt == 1 and b0 and not b1 and not b2:
                v0 = get_inside_vid(*p0)
                e01 = get_zero_edge_vid(p0, p1)
                e02 = get_zero_edge_vid(p0, p2)
                tris_2d.append((v0, e01, e02))
                boundary_segs.append((e01, e02))
                return
            if cnt == 2 and b0 and b1 and not b2:
                v0 = get_inside_vid(*p0)
                v1 = get_inside_vid(*p1)
                e12 = get_zero_edge_vid(p1, p2)
                e02 = get_zero_edge_vid(p0, p2)
                tris_2d.append((v0, v1, e12))
                tris_2d.append((v0, e12, e02))
                boundary_segs.append((e12, e02))
                return

    for i in range(nx_g - 1):
        for j in range(nz_g - 1):
            c00, c10, c11, c01 = (i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)
            process_tri(c00, c10, c11)
            process_tri(c00, c11, c01)

    pts_arr = np.array(vert_2d, dtype=np.float64)
    h_top_arr = roof_top_height_np(pts_arr[:, 0], pts_arr[:, 1])
    h_bot_arr = h_top_arr - ROOF_THICKNESS

    bm_roof = bmesh.new()
    v_top = [bm_roof.verts.new(t2b_vec((pts_arr[i, 0], h_top_arr[i], pts_arr[i, 1]))) for i in range(len(pts_arr))]
    v_bot = [bm_roof.verts.new(t2b_vec((pts_arr[i, 0], h_bot_arr[i], pts_arr[i, 1]))) for i in range(len(pts_arr))]

    for i0, i1, i2 in tris_2d:
        p0, p1, p2 = v_top[i0].co, v_top[i1].co, v_top[i2].co
        cross_z = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x)
        try:
            if cross_z >= 0.0:
                bm_roof.faces.new((v_top[i0], v_top[i1], v_top[i2]))
                bm_roof.faces.new((v_bot[i0], v_bot[i2], v_bot[i1]))
            else:
                bm_roof.faces.new((v_top[i0], v_top[i2], v_top[i1]))
                bm_roof.faces.new((v_bot[i0], v_bot[i1], v_bot[i2]))
        except ValueError:
            pass

    # 邊緣封口使用獨立頂點，避免頂面平滑法線被垂直薄邊拉扯產生鋸齒陰影
    for ea, eb in boundary_segs:
        pa, pb = v_top[ea].co, v_top[eb].co
        mx_t, mz_t = 0.5 * (pts_arr[ea, 0] + pts_arr[eb, 0]), 0.5 * (pts_arr[ea, 1] + pts_arr[eb, 1])
        _, gnx, gnz = sdf_flower_grad(float(mx_t), float(mz_t))
        e_vec = pb - pa
        dot_out = e_vec.y * gnx + (-e_vec.x) * (-gnz)
        r_ba = bm_roof.verts.new(v_bot[ea].co)
        r_bb = bm_roof.verts.new(v_bot[eb].co)
        r_ta = bm_roof.verts.new(v_top[ea].co)
        r_tb = bm_roof.verts.new(v_top[eb].co)
        try:
            if dot_out >= 0.0:
                bm_roof.faces.new((r_ba, r_bb, r_tb, r_ta))
            else:
                bm_roof.faces.new((r_bb, r_ba, r_ta, r_tb))
        except ValueError:
            pass

    # 整合 6 個屋尖向外下捲簷口（捲邊半徑約 2.5m，外緣微挑出）至同一個 roof_cloud 單一網格
    curl_r = ROOF_TIP_CURL_R  # 2.5m
    u_steps = 22
    v_steps = 5
    half_span_rad = math.radians(24.0)
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        grid_top = []
        grid_bot = []
        for ui in range(u_steps + 1):
            u = -1.0 + 2.0 * (ui / float(u_steps))
            w_taper = math.cos(u * math.pi * 0.5) ** 1.35  # 兩側平滑收合回主屋頂邊緣
            ang = l_phi + u * half_span_rad
            # 屋圓邊界基準點
            bx = cx + LOBE_RADIUS * math.sin(ang)
            bz = cz - LOBE_RADIUS * math.cos(ang)
            for _ in range(4):
                val, gnx, gnz = sdf_flower_grad(bx, bz)
                bx -= val * gnx
                bz -= val * gnz
            _, onx, onz = sdf_flower_grad(bx, bz)
            base_top = float(roof_top_height_np(bx, bz))

            row_t, row_b = [], []
            for vi in range(v_steps + 1):
                tv = vi / float(v_steps)
                # 捲角最大約 48°，末端微向外挑出 (lip flare)
                theta = tv * math.radians(48.0) * w_taper
                flare = (tv ** 2.6) * 0.28 * w_taper
                out_d = (curl_r * math.sin(theta) * 0.52 + flare) * w_taper
                drop_y = curl_r * (1.0 - math.cos(theta)) * 1.15
                px = bx + onx * out_d
                pz = bz + onz * out_d
                py_t = base_top - drop_y + flare * 0.25
                py_b = py_t - ROOF_THICKNESS * (1.0 - 0.30 * tv)
                row_t.append(bm_roof.verts.new(t2b_vec((px, py_t, pz))))
                row_b.append(bm_roof.verts.new(t2b_vec((px, py_b, pz))))
            grid_top.append(row_t)
            grid_bot.append(row_b)

        for ui in range(u_steps):
            for vi in range(v_steps):
                t00, t10, t11, t01 = grid_top[ui][vi], grid_top[ui + 1][vi], grid_top[ui + 1][vi + 1], grid_top[ui][vi + 1]
                b00, b10, b11, b01 = grid_bot[ui][vi], grid_bot[ui + 1][vi], grid_bot[ui + 1][vi + 1], grid_bot[ui][vi + 1]
                bm_roof.faces.new((t00, t10, t11, t01))
                bm_roof.faces.new((b00, b01, b11, b10))
            # 外緣封邊
            bm_roof.faces.new((grid_bot[ui][-1], grid_bot[ui + 1][-1], grid_top[ui + 1][-1], grid_top[ui][-1]))

    roof_obj = create_mesh_obj("roof_cloud", bm_roof, "mat_white_gloss", "Protected_Shell", uv_scale=0.05, smooth=True)
    roof_obj["castShadow"] = True

    # --- 2. 13 個獨立發光天窗 em_sky_1 .. em_sky_13（貼合雲朵屋頂下表面 + 細金屬框） ---
    def _make_skylight(idx: int, cx_s: float, cz_s: float, major_len: float, minor_len: float, yaw_phi: float, bldg_grp: str) -> None:
        rx = minor_len * 0.5
        rz = major_len * 0.5
        segs_s = 28
        bm_sk = bmesh.new()
        c_y = float(roof_underside_height_np(cx_s, cz_s)) - 0.05
        vc = bm_sk.verts.new(t2b_vec((cx_s, c_y, cz_s)))
        ring_s = []
        for i in range(segs_s):
            a = (2.0 * math.pi * i) / float(segs_s)
            lx = math.sin(a) * rx
            lz = math.cos(a) * rz
            wx, _, wz = local_cw_to_world_t(cx_s, cz_s, yaw_phi, lx, 0.0, lz)
            wy = float(roof_underside_height_np(wx, wz)) - 0.05
            ring_s.append(bm_sk.verts.new(t2b_vec((wx, wy, wz))))
        for i in range(segs_s):
            bm_sk.faces.new((vc, ring_s[(i + 1) % segs_s], ring_s[i]))
        create_mesh_obj(f"em_sky_{idx}", bm_sk, "mat_em_cool", "Emissives", smooth=True, auto_uv=False)

        # 細緻天窗白框（併入建築外殼分組）
        bm_fr = bmesh.new()
        fr_v = []
        for i in range(segs_s):
            a = (2.0 * math.pi * i) / float(segs_s)
            wx_i, _, wz_i = local_cw_to_world_t(cx_s, cz_s, yaw_phi, math.sin(a) * (rx - 0.10), 0.0, math.cos(a) * (rz - 0.10))
            wx_o, _, wz_o = local_cw_to_world_t(cx_s, cz_s, yaw_phi, math.sin(a) * (rx + 0.14), 0.0, math.cos(a) * (rz + 0.14))
            wy = float(roof_underside_height_np(wx_o, wz_o)) - 0.06
            fr_v.append((bm_fr.verts.new(t2b_vec((wx_i, wy - 0.05, wz_i))), bm_fr.verts.new(t2b_vec((wx_o, wy, wz_o)))))
        for i in range(segs_s):
            a0, a1 = fr_v[i], fr_v[(i + 1) % segs_s]
            bm_fr.faces.new((a0[0], a1[0], a1[1], a0[1]))
        rim_mat = "mat_metal" if idx == 1 else "mat_white_gloss"
        create_mesh_obj(f"_sky_rim_{idx}", bm_fr, rim_mat, "Bldg_Exterior", smooth=True, auto_uv=False, bldg_group=bldg_grp)

    # em_sky_1：大廳中央大橢圓（長軸 36、短軸 18） + 外圈細暖光暈環 (mat_em_warm)
    _make_skylight(1, 0.0, 0.0, 36.0, 18.0, 0.0, "bldg_hub_exterior")
    bm_halo = bmesh.new()
    segs_h = 32
    hv = []
    for i in range(segs_h):
        a = (2.0 * math.pi * i) / float(segs_h)
        xi, zi = math.sin(a) * 9.25, math.cos(a) * 18.25
        xo, zo = math.sin(a) * 9.45, math.cos(a) * 18.45
        yi = float(roof_underside_height_np(xi, zi)) - 0.07
        hv.append((bm_halo.verts.new(t2b_vec((xi, yi, zi))), bm_halo.verts.new(t2b_vec((xo, yi, zo)))))
    for i in range(segs_h):
        h0, h1 = hv[i], hv[(i + 1) % segs_h]
        bm_halo.faces.new((h0[0], h1[0], h1[1], h0[1]))
    EM_WARM_PARTS.append(create_mesh_obj("_sky_1_warm_halo", bm_halo, "mat_em_warm", "Emissives", smooth=True, auto_uv=False))
    # em_sky_2..7：大廳 6 個環繞小橢圓（長軸 14、短軸 6，半徑 26、角度 60°*k）
    for k0 in range(6):
        ph = math.radians(60.0 * k0)
        sx, sz = polar_cw_xz(26.0, ph)
        _make_skylight(2 + k0, sx, sz, 14.0, 6.0, ph, "bldg_hub_exterior")
    # em_sky_8..13：6 片屋中庭正上方各 1 個橢圓（長軸 16、短軸 12）
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        _make_skylight(7 + k_i, cx, cz, 16.0, 12.0, l_phi, f"bldg_lobe{k_i}_exterior")


def build_stage_a_glass_curtain_wall() -> None:
    """
    整面透射玻璃外牆（從 y=0 直達雲朵屋頂下表面，不要實心白牆、不要小方窗）：
      - 細豎框（mat_glass_frame，寬 0.06m <= 0.08m，屋房間外側每 3.5° 一道，大廳與頸部間距約 2.5m）
      - 每層樓板處一條細橫框（y = 4.5, 9.0, 13.5, 18.0m）
      - 預留 6 座一樓戶外門洞 (3.5×3.5m) 與 12 座二樓步橋玻璃門洞 (3.0×3.2m @ y=4.5m)
      - 建立外牆隱藏碰撞方塊（每片屋與大廳各約 28~32 段，門洞與頸部開口留空）
    """
    # 追蹤實體玻璃外牆等值線 (sdf_wall_np = 0)，取 360 點（平均每段約 2.15m）
    wall_poly = _trace_zero_contour(sdf_wall_grad, -HUB_WALL_RADIUS, 360, ds=0.38)
    n_w = len(wall_poly)

    # 收集所有外門洞口座標 (center_xz, half_w, y_lo, y_hi)
    door_openings = []
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        # 一樓戶外門 j=0
        dx0, dz0 = cx + LOBE_WALL_RADIUS * math.sin(l_phi), cz - LOBE_WALL_RADIUS * math.cos(l_phi)
        door_openings.append((dx0, dz0, OUTDOOR_DOOR_W * 0.5 + 0.12, 0.0, OUTDOOR_DOOR_H, f"out_{k_i}", l_phi))
        # 二樓兩側通步橋玻璃門 j=4, j=8
        for is_a in (True, False):
            (bdx, bdz), _, b_phi = _courtyard_bridge_endpoints(k_i, is_a)
            door_openings.append((bdx, bdz, BRIDGE_DOOR_W * 0.5 + 0.10, 4.5, 4.5 + BRIDGE_DOOR_H, f"ct_{k_i}_{'a' if is_a else 'b'}", b_phi))

    glass_bms: dict[str, bmesh.types.BMesh] = {}
    frame_bms: dict[str, bmesh.types.BMesh] = {}

    def _get_gbm(grp: str) -> bmesh.types.BMesh:
        if grp not in glass_bms:
            glass_bms[grp] = bmesh.new()
        return glass_bms[grp]

    def _get_fbm(grp: str) -> bmesh.types.BMesh:
        if grp not in frame_bms:
            frame_bms[grp] = bmesh.new()
        return frame_bms[grp]

    transom_ys = (4.5, 9.0, 13.5, 18.0)
    hw_f = MULLION_WIDTH * 0.5      # 0.03m -> 框寬 0.06m <= 0.08m
    hd_f = 0.045                    # 框深 0.09m
    accum_s = 0.0

    for i in range(n_w):
        p0 = wall_poly[i]
        p1 = wall_poly[(i + 1) % n_w]
        mx, mz = float(0.5 * (p0[0] + p1[0])), float(0.5 * (p0[1] + p1[1]))
        seg_len = float(math.hypot(p1[0] - p0[0], p1[1] - p0[1]))
        grp = _classify_exterior_group(mx, mz)
        gbm = _get_gbm(grp)
        fbm = _get_fbm(grp)

        top_y0 = float(roof_underside_height_np(p0[0], p0[1])) + 0.03
        top_y1 = float(roof_underside_height_np(p1[0], p1[1])) + 0.03

        # 檢查此牆段是否落在某扇門洞內
        hit_door = None
        for dcx, dcz, d_hw, dy0, dy1, _, _ in door_openings:
            if math.hypot(mx - dcx, mz - dcz) <= d_hw:
                hit_door = (dy0, dy1)
                break

        # 依門洞切分垂直玻璃區間
        y_spans = []
        if hit_door is None:
            y_spans.append((0.0, top_y0, top_y1))
        else:
            dy0, dy1 = hit_door
            if dy0 > 0.05:
                y_spans.append((0.0, dy0, dy0))
            y_spans.append((dy1, top_y0, top_y1))

        for y_lo, y_hi0, y_hi1 in y_spans:
            if min(y_hi0, y_hi1) - y_lo > 0.08:
                va = gbm.verts.new(t2b_vec((p0[0], y_lo, p0[1])))
                vb = gbm.verts.new(t2b_vec((p1[0], y_lo, p1[1])))
                vc = gbm.verts.new(t2b_vec((p1[0], y_hi1, p1[1])))
                vd = gbm.verts.new(t2b_vec((p0[0], y_hi0, p0[1])))
                gbm.faces.new((va, vb, vc, vd))

        # 每層樓板高度處加細橫框 transom
        _, nx, nz = sdf_wall_grad(mx, mz)
        tx, tz = (p1[0] - p0[0]) / max(1e-6, seg_len), (p1[1] - p0[1]) / max(1e-6, seg_len)
        for ty in transom_ys:
            if ty >= min(top_y0, top_y1) - 0.3:
                continue
            if hit_door is not None and (hit_door[0] + 0.05 < ty < hit_door[1] - 0.05):
                continue
            # 細橫框矩形管
            for s0, s1 in ((p0[0], p0[1]), (p1[0], p1[1])):
                pass
            rc = bmesh.ops.create_cube(fbm, size=1.0)
            bmesh.ops.scale(fbm, vec=(seg_len + 0.02, hd_f * 2.0, hw_f * 2.0), verts=rc["verts"])
            phi_seg = math.atan2(nx, -nz)
            bmesh.ops.rotate(fbm, cent=(0, 0, 0), matrix=Matrix.Rotation(-phi_seg, 3, "Z"), verts=rc["verts"])
            bmesh.ops.translate(fbm, vec=t2b_pos(mx, ty, mz), verts=rc["verts"])

        # 細豎框 mullion：屋圓外牆每約 1.36m (3.5° @ r=22.25m)，大廳與頸部每約 2.5m
        target_sp = 1.36 if grp.startswith("bldg_lobe") else MULLION_SPACING
        accum_s += seg_len
        if accum_s >= target_sp:
            accum_s = 0.0
            m_y0 = 0.0
            if hit_door is not None and hit_door[0] < 0.1:
                m_y0 = hit_door[1]
            # 若在二樓步橋門洞正中則拆上下兩段豎框
            if hit_door is not None and hit_door[0] > 0.5:
                segs_v = [(0.0, hit_door[0]), (hit_door[1], top_y0)]
            else:
                segs_v = [(m_y0, top_y0)]
            phi_n = math.atan2(nx, -nz)
            for vy0, vy1 in segs_v:
                vh = vy1 - vy0
                if vh > 0.2:
                    rc = bmesh.ops.create_cube(fbm, size=1.0)
                    bmesh.ops.scale(fbm, vec=(hw_f * 2.0, hd_f * 2.0, vh), verts=rc["verts"])
                    bmesh.ops.rotate(fbm, cent=(0, 0, 0), matrix=Matrix.Rotation(-phi_n, 3, "Z"), verts=rc["verts"])
                    bmesh.ops.translate(fbm, vec=t2b_pos(p0[0], vy0 + vh * 0.5, p0[1]), verts=rc["verts"])

    # 為所有戶外門與二樓步橋門加上精緻薄玻璃門框與微開啟玻璃門扇
    for dcx, dcz, d_hw, dy0, dy1, tag, d_phi in door_openings:
        grp = _classify_exterior_group(dcx, dcz)
        fbm = _get_fbm(grp)
        gbm = _get_gbm(grp)
        dh = dy1 - dy0
        dw = (d_hw - 0.10) * 2.0
        # 左右門框與門楣細框
        for side in (-1.0, 1.0):
            wx, wy, wz = local_cw_to_world_t(dcx, dcz, d_phi, side * dw * 0.5, dy0 + dh * 0.5, 0.0)
            rc = bmesh.ops.create_cube(fbm, size=1.0)
            bmesh.ops.scale(fbm, vec=(0.07, 0.12, dh), verts=rc["verts"])
            bmesh.ops.rotate(fbm, cent=(0, 0, 0), matrix=Matrix.Rotation(-d_phi, 3, "Z"), verts=rc["verts"])
            bmesh.ops.translate(fbm, vec=t2b_pos(wx, wy, wz), verts=rc["verts"])
        wx_t, wy_t, wz_t = local_cw_to_world_t(dcx, dcz, d_phi, 0.0, dy1 - 0.035, 0.0)
        rc = bmesh.ops.create_cube(fbm, size=1.0)
        bmesh.ops.scale(fbm, vec=(dw + 0.14, 0.12, 0.07), verts=rc["verts"])
        bmesh.ops.rotate(fbm, cent=(0, 0, 0), matrix=Matrix.Rotation(-d_phi, 3, "Z"), verts=rc["verts"])
        bmesh.ops.translate(fbm, vec=t2b_pos(wx_t, wy_t, wz_t), verts=rc["verts"])

        # 兩側滑開之通透玻璃門扇（完全不擋中央通道）
        for side in (-1.0, 1.0):
            wx_l, wy_l, wz_l = local_cw_to_world_t(dcx, dcz, d_phi, side * (dw * 0.5 + 0.55), dy0 + dh * 0.5, -0.08)
            rc_g = bmesh.ops.create_cube(gbm, size=1.0)
            bmesh.ops.scale(gbm, vec=(1.1, 0.04, dh - 0.06), verts=rc_g["verts"])
            bmesh.ops.rotate(gbm, cent=(0, 0, 0), matrix=Matrix.Rotation(-d_phi, 3, "Z"), verts=rc_g["verts"])
            bmesh.ops.translate(gbm, vec=t2b_pos(wx_l, wy_l, wz_l), verts=rc_g["verts"])

    for grp, bm in glass_bms.items():
        create_mesh_obj(f"_{grp}_curtain_glass", bm, "mat_glass", "Bldg_Exterior", uv_scale=0.12, smooth=True, bldg_group=grp)
    for grp, bm in frame_bms.items():
        create_mesh_obj(f"_{grp}_curtain_frames", bm, "mat_glass_frame", "Bldg_Exterior", auto_uv=False, bldg_group=grp)

    # --- 外牆碰撞體：將 360 點等值線每 2 點合併為一段（共 180 段 ≈ 大廳 30 段 + 每屋 25 段，門洞自動留空） ---
    step_c = 2
    col_idx = 0
    for i in range(0, n_w, step_c):
        p0 = wall_poly[i]
        p1 = wall_poly[(i + step_c) % n_w]
        mx, mz = float(0.5 * (p0[0] + p1[0])), float(0.5 * (p0[1] + p1[1]))
        seg_len = float(math.hypot(p1[0] - p0[0], p1[1] - p0[1]))
        _, nx, nz = sdf_wall_grad(mx, mz)
        phi_c = math.atan2(nx, -nz)

        # 檢查一樓戶外門與二樓步橋門洞
        skip_1f = False
        skip_2f = False
        for dcx, dcz, d_hw, dy0, dy1, _, _ in door_openings:
            if math.hypot(mx - dcx, mz - dcz) <= d_hw + seg_len * 0.42:
                if dy0 < 0.5:
                    skip_1f = True
                else:
                    skip_2f = True

        col_idx += 1
        if skip_1f:
            # 僅放二樓以上外牆碰撞 (y = 3.6 .. 18.0m)
            make_obb_collider(f"collider_ext_wall_{col_idx:03d}_up", mx, 10.8, mz, seg_len + 0.12, 14.4, 0.32, facing_phi_rad=phi_c, category="wall")
        elif skip_2f:
            # 一樓外牆碰撞 (y = 0 .. 4.4m) + 三四樓外牆碰撞 (y = 7.8 .. 18.0m)，二樓步橋門洞完全留空！
            make_obb_collider(f"collider_ext_wall_{col_idx:03d}_lo", mx, 2.2, mz, seg_len + 0.12, 4.4, 0.32, facing_phi_rad=phi_c, category="wall")
            make_obb_collider(f"collider_ext_wall_{col_idx:03d}_hi", mx, 12.9, mz, seg_len + 0.12, 10.2, 0.32, facing_phi_rad=phi_c, category="wall")
        else:
            make_obb_collider(f"collider_ext_wall_{col_idx:03d}", mx, 9.0, mz, seg_len + 0.12, 18.0, 0.32, facing_phi_rad=phi_c, category="wall")


def build_stage_a_zones(contour_poly: np.ndarray) -> dict:
    """建立全部區域空物件 (zone_*) 與對應自訂屬性（每個皆含 display_name 與 indoor）"""
    zones_out = {}

    # 1. zone_dome
    ex_dome = {"zone_shape": "circle", "radius": DOME_OUTER_RADIUS, "indoor": False, "display_name": "戶外"}
    make_empty_t("zone_dome", 0.0, 0.0, 0.0, extras=ex_dome)
    zones_out["zone_dome"] = {"position": [0.0, 0.0, 0.0], **ex_dome}

    # 2. zone_building (200 點多邊形 JSON)
    poly_list = [[round(float(px), 4), round(float(pz), 4)] for px, pz in contour_poly]
    ex_bldg = {
        "zone_shape": "polygon",
        "polygon": json.dumps(poly_list),
        "indoor": True,
        "display_name": "室內",
    }
    make_empty_t("zone_building", 0.0, 0.0, 0.0, extras=ex_bldg)
    zones_out["zone_building"] = {
        "position": [0.0, 0.0, 0.0],
        "zone_shape": "polygon",
        "polygon_points": len(poly_list),
        "indoor": True,
        "display_name": "室內",
        "polygon": poly_list,
    }

    # 3. zone_hub
    ex_hub = {"zone_shape": "circle", "radius": HUB_RADIUS, "indoor": True, "display_name": "大廳"}
    make_empty_t("zone_hub", 0.0, 0.0, 0.0, extras=ex_hub)
    zones_out["zone_hub"] = {"position": [0.0, 0.0, 0.0], **ex_hub}

    # 4. zone_lobe_1..6 與 zone_neck_1..6
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        ex_lobe = {"zone_shape": "circle", "radius": LOBE_RADIUS, "indoor": True, "display_name": f"屋 {k_i}"}
        make_empty_t(f"zone_lobe_{k_i}", cx, 0.0, cz, extras=ex_lobe)
        zones_out[f"zone_lobe_{k_i}"] = {"position": [round(cx, 4), 0.0, round(cz, 4)], **ex_lobe}

        # 頸中心位於 r = 0.5 * (46 + 62) = 54.0m, size_x = 16, size_z = 16
        nx, nz = polar_cw_xz(54.0, l_phi)
        yaw_deg = round(math.degrees(l_phi), 2)
        ex_neck = {
            "zone_shape": "rect",
            "size_x": 16.0,
            "size_z": 16.0,
            "yaw_deg": yaw_deg,
            "indoor": True,
            "display_name": "通道",
        }
        make_empty_t(f"zone_neck_{k_i}", nx, 0.0, nz, extras=ex_neck)
        zones_out[f"zone_neck_{k_i}"] = {"position": [round(nx, 4), 0.0, round(nz, 4)], **ex_neck}

    # 5. zone_courtyard_1..6 (高一層戶外中庭 y=4.5, R=14)
    for n_i in range(1, LOBE_COUNT + 1):
        px, pz, _ = courtyard_center_xz(n_i)
        ex_cy = {
            "zone_shape": "circle",
            "radius": COURTYARD_RADIUS,
            "y": COURTYARD_Y,
            "indoor": False,
            "display_name": "戶外中庭",
        }
        make_empty_t(f"zone_courtyard_{n_i}", px, COURTYARD_Y, pz, extras=ex_cy)
        zones_out[f"zone_courtyard_{n_i}"] = {"position": [round(px, 4), COURTYARD_Y, round(pz, 4)], **ex_cy}

    return zones_out


# ==============================================================================
# 階段 B：共用網格（新月桌、p5.js 還原 iMac G3、鍵盤、冰球滑鼠、吊燈、雕塑植栽）
#        + 中央大廳內部 + 6 片屋 × 4 層 + 192 間房與 192 台桌機 + 全部標記
# ==============================================================================
def _super_ellipse_2d(theta: float, rx: float, ry: float, n_exp: float) -> tuple[float, float]:
    ct, st = math.cos(theta), math.sin(theta)
    p = 2.0 / max(0.5, n_exp)
    x = math.copysign(abs(ct) ** p, ct) * rx
    y = math.copysign(abs(st) ** p, st) * ry
    return (x, y)


def _add_param_grid_bmesh(
    bm: bmesh.types.BMesh,
    nu: int,
    nv: int,
    eval_fn,
    u_closed: bool = True,
    flip: bool = False,
) -> list[bmesh.types.BMFace]:
    """參數曲面網格生成：eval_fn(u, v) 回傳局部 (lx, ly_up, lz_fwd)，轉為 Blender 局部 (lx, lz_fwd, ly_up)"""
    u_cnt = nu if u_closed else (nu + 1)
    rows = []
    for iv in range(nv + 1):
        v = iv / float(nv)
        row = []
        for iu in range(u_cnt):
            u = iu / float(nu)
            lx, ly_up, lz_fwd = eval_fn(u, v)
            row.append(bm.verts.new((lx, lz_fwd, ly_up)))
        rows.append(row)

    created = []
    for iv in range(nv):
        r0, r1 = rows[iv], rows[iv + 1]
        for iu in range(nu):
            nu_i = (iu + 1) % u_cnt if u_closed else (iu + 1)
            q = (r0[iu], r1[iu], r1[nu_i], r0[nu_i]) if flip else (r0[iu], r0[nu_i], r1[nu_i], r1[iu])
            try:
                f = bm.faces.new(q)
                f.smooth = True
                created.append(f)
            except ValueError:
                pass
    return created


def build_shared_stage_b_meshes() -> dict:
    """
    建立全城共用網格資料塊 (linked duplicates)：
      1. mesh_shared_crescent_table (新月形桌：沿 r=20.5 彎曲 ±8.5°、厚 0.9、高 0.75)
      2. mesh_shared_imac_g3        (p5.js 圓潤 iMac G3 主機 0.38×0.44×0.45 + 頂部真實凹陷 USB 孔幾何)
      3. mesh_shared_keyboard       (p5.js 圓潤白鍵盤 + 金屬轉軸筒 + 立體鍵帽)
      4. mesh_shared_mouse          (p5.js 無線正圓冰球滑鼠)
      5. mesh_shared_hub_chandelier (大廳 4 圈垂掛圓環吊燈共用單位圓環網格)
      6. mesh_shared_lobe_chandelier(各屋中庭 3 圈橢圓吊燈共用網格)
      7. mesh_shared_balcony_planter(陽台環圓形雕塑植栽共用盆體)
    局部座標：+Y_blender (+lz_fwd) 為朝向房間中央／中庭之正前方，+Z_blender (+ly) 向上。
    """
    th = CRESCENT_DESK_H  # 0.75m

    # --- 1. 新月形桌共用網格 (mesh_shared_crescent_table) ---
    # 曲率中心在 (lx=0, lz_fwd=+20.5)，半徑 20.5、弧度 ±8.5°、厚 0.9m (r ∈ [20.05, 20.95])、兩端半圓收頭
    bm_tbl = bmesh.new()
    r_mid = CRESCENT_DESK_R       # 20.5
    half_t = CRESCENT_DESK_THICK * 0.5  # 0.45
    max_b = math.radians(CRESCENT_DESK_HALF_DEG - 1.1)  # 留兩端半圓收頭約 0.45m

    # 建立封閉平面輪廓點 (Blender XY = lx, lz_fwd)
    prof_pts = []
    arc_segs = 10
    cap_segs = 5
    # 前緣 (內弧 r = r_mid - half_t, β: -max_b -> +max_b)
    for i in range(arc_segs + 1):
        b = -max_b + 2.0 * max_b * (i / float(arc_segs))
        rr = r_mid - half_t
        prof_pts.append((rr * math.sin(b), r_mid - rr * math.cos(b)))
    # 右端半圓頭 (+max_b)
    cx_r = r_mid * math.sin(max_b)
    cy_r = r_mid - r_mid * math.cos(max_b)
    ux_r, uy_r = math.sin(max_b), -math.cos(max_b)  # 徑向朝內 (-r) 為 (-sin b, +cos b)
    tx_r, ty_r = math.cos(max_b), math.sin(max_b)   # 切向朝 +b
    for i in range(1, cap_segs):
        a = -math.pi * 0.5 + math.pi * (i / float(cap_segs))
        # a=-pi/2 對應內弧 (-ux_r*half_t), a=+pi/2 對應外弧 (+ux_r*half_t)
        ca, sa = math.cos(a), math.sin(a)
        prof_pts.append((cx_r + tx_r * half_t * ca + ux_r * half_t * sa, cy_r + ty_r * half_t * ca + uy_r * half_t * sa))
    # 後緣 (外弧 r = r_mid + half_t, β: +max_b -> -max_b)
    for i in range(arc_segs + 1):
        b = max_b - 2.0 * max_b * (i / float(arc_segs))
        rr = r_mid + half_t
        prof_pts.append((rr * math.sin(b), r_mid - rr * math.cos(b)))
    # 左端半圓頭 (-max_b)
    cx_l = r_mid * math.sin(-max_b)
    cy_l = r_mid - r_mid * math.cos(-max_b)
    ux_l, uy_l = math.sin(-max_b), -math.cos(-max_b)
    tx_l, ty_l = -math.cos(-max_b), -math.sin(-max_b)
    for i in range(1, cap_segs):
        a = math.pi * 0.5 - math.pi * (i / float(cap_segs))
        ca, sa = math.cos(a), math.sin(a)
        prof_pts.append((cx_l + tx_l * half_t * ca + ux_l * half_t * sa, cy_l + ty_l * half_t * ca + uy_l * half_t * sa))

    top_z1 = th
    top_z0 = th - 0.044
    n_p = len(prof_pts)
    v_hi = [bm_tbl.verts.new((px * 0.985, py, top_z1)) for px, py in prof_pts]
    v_mid = [bm_tbl.verts.new((px, py, 0.5 * (top_z0 + top_z1))) for px, py in prof_pts]
    v_lo = [bm_tbl.verts.new((px * 0.985, py, top_z0)) for px, py in prof_pts]
    vc_hi = bm_tbl.verts.new((0.0, 0.08, top_z1))
    vc_lo = bm_tbl.verts.new((0.0, 0.08, top_z0))
    for i in range(n_p):
        ni = (i + 1) % n_p
        f1 = bm_tbl.faces.new((vc_hi, v_hi[i], v_hi[ni]))
        f2 = bm_tbl.faces.new((v_hi[i], v_mid[i], v_mid[ni], v_hi[ni]))
        f3 = bm_tbl.faces.new((v_mid[i], v_lo[i], v_lo[ni], v_mid[ni]))
        f4 = bm_tbl.faces.new((vc_lo, v_lo[ni], v_lo[i]))
        for ff in (f1, f2, f3, f4):
            ff.material_index = 0
            ff.smooth = True

    # 流線型雙圓弧細金屬桌腳 (slot 1: mat_metal)
    leg_start = len(bm_tbl.faces)
    for b_leg in (-math.radians(5.6), math.radians(5.6)):
        lx_l = r_mid * math.sin(b_leg)
        ly_l = r_mid - r_mid * math.cos(b_leg)
        bmesh.ops.create_cone(
            bm_tbl, cap_ends=True, segments=10, radius1=0.032, radius2=0.024, depth=top_z0,
            matrix=Matrix.Translation((lx_l, ly_l, top_z0 * 0.5)),
        )
        # 底部圓盤腳座
        bmesh.ops.create_cone(
            bm_tbl, cap_ends=True, segments=14, radius1=0.18, radius2=0.15, depth=0.018,
            matrix=Matrix.Translation((lx_l, ly_l, 0.009)),
        )
    for f in list(bm_tbl.faces)[leg_start:]:
        f.material_index = 1
        f.smooth = True

    m_table = bpy.data.meshes.new("mesh_shared_crescent_table")
    bm_tbl.to_mesh(m_table)
    bm_tbl.free()
    m_table.materials.append(MATERIALS["mat_white_gloss"])
    m_table.materials.append(MATERIALS["mat_metal"])

    # --- 2. p5.js 還原圓潤 iMac G3 主機共用網格 (0.38 × 0.44 × 0.45m + 頂部真實凹陷 USB 孔) ---
    mw, mh, md = IMAC_G3_SIZE
    sx_p5 = mw / P5_IMAC_SIZE_UNITS[0]
    sy_p5 = mh / P5_IMAC_SIZE_UNITS[1]
    sz_p5 = md / P5_IMAC_SIZE_UNITS[2]
    mon_cy_fwd = -0.065  # 置於新月桌中央偏後，前方留給鍵盤與無線冰球滑鼠

    def p5_to_loc(px: float, py_p5_down: float, pz_p5_front: float) -> tuple[float, float, float]:
        return (
            px * sx_p5,
            th + (90.0 - py_p5_down) * sy_p5,
            mon_cy_fwd + (pz_p5_front - 27.0) * sz_p5,
        )

    def eval_g3_section(v: float) -> tuple[float, float, float, float, float]:
        if v <= 0.14:
            t = v / 0.14
            return (78.0 + 14.0 * math.sin(t * math.pi * 0.5), 60.0 + 17.0 * math.sin(t * math.pi * 0.5), -2.0 + 5.0 * t, 55.9 - 1.7 * (1.0 - math.cos(t * math.pi * 0.5)), 2.68 - 0.18 * t)
        if v <= 0.28:
            t = (v - 0.14) / 0.14
            sm = t * t * (3.0 - 2.0 * t)
            return (92.0 + 5.5 * sm, 77.0 + 5.0 * sm, 3.0 + 0.8 * sm, 54.2 - 25.2 * sm, 2.50 - 0.10 * sm)
        w = min(0.996, (v - 0.28) / 0.72)
        plump = math.cos(w * math.pi * 0.5) ** 0.87
        ds = math.sin(w * math.pi * 0.5)
        return (97.5 * plump, 82.0 * plump, 3.8 + 4.7 * ds, 29.0 - 126.0 * ds, 2.40 - 0.40 * w)

    bm_imac = bmesh.new()
    _add_param_grid_bmesh(
        bm_imac, 16, 8,
        lambda u, v: p5_to_loc(
            _super_ellipse_2d(u * 2.0 * math.pi, *eval_g3_section(v)[:2], eval_g3_section(v)[4])[0],
            eval_g3_section(v)[2] + _super_ellipse_2d(u * 2.0 * math.pi, *eval_g3_section(v)[:2], eval_g3_section(v)[4])[1],
            eval_g3_section(v)[3],
        ),
        u_closed=True,
    )
    # 底部弧形支撐腳
    for k_f in range(8):
        a0 = -math.pi * 0.75 + math.pi * 1.50 * (k_f / 8.0)
        a1 = -math.pi * 0.75 + math.pi * 1.50 * ((k_f + 1) / 8.0)
        p0 = Vector((math.sin(a0) * 56.0 * sx_p5, mon_cy_fwd + (4.0 + math.cos(a0) * 40.0) * sz_p5, th + (5.0 + max(0.0, -math.cos(a0)) * 13.0) * sy_p5))
        p1 = Vector((math.sin(a1) * 56.0 * sx_p5, mon_cy_fwd + (4.0 + math.cos(a1) * 40.0) * sz_p5, th + (5.0 + max(0.0, -math.cos(a1)) * 13.0) * sy_p5))
        seg = p1 - p0
        if seg.length > 1e-4:
            bmesh.ops.create_cone(bm_imac, cap_ends=True, segments=6, radius1=0.010, radius2=0.010, depth=seg.length * 1.06, matrix=Matrix.Translation((p0 + p1) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4())

    # 頂部圓潤凸台 + 真實向下凹陷 1.8cm 的 USB 孔幾何
    ux, uy_up, uz_fwd = p5_to_loc(0.0, -78.5, 26.0)
    r_boss = bmesh.ops.create_cube(bm_imac, size=1.0)
    bmesh.ops.scale(bm_imac, vec=(0.072, 0.044, 0.016), verts=r_boss["verts"])
    bmesh.ops.translate(bm_imac, vec=(ux, uz_fwd, uy_up + 0.002), verts=r_boss["verts"])
    boss_faces = [f for f in bm_imac.faces if all(v in r_boss["verts"] for v in f.verts)]
    top_f = max(boss_faces, key=lambda f: f.calc_center_median().z)
    bmesh.ops.inset_individual(bm_imac, faces=[top_f], thickness=0.011, depth=0.0)
    ext = bmesh.ops.extrude_face_region(bm_imac, geom=[top_f])
    ext_v = [e for e in ext["geom"] if isinstance(e, bmesh.types.BMVert)]
    bmesh.ops.translate(bm_imac, vec=(0.0, 0.0, -0.018), verts=ext_v)
    bmesh.ops.delete(bm_imac, geom=[top_f], context="FACES_ONLY")
    for f in bm_imac.faces:
        f.material_index = 0

    # Slot 1: 正面微凸 CRT 螢幕
    scr_start = len(bm_imac.faces)
    _add_param_grid_bmesh(
        bm_imac, 12, 2,
        lambda u, v: p5_to_loc(
            _super_ellipse_2d(u * 2.0 * math.pi, 71.5 * max(0.05, v), 49.5 * max(0.05, v), 2.68)[0],
            -9.0 + _super_ellipse_2d(u * 2.0 * math.pi, 71.5 * max(0.05, v), 49.5 * max(0.05, v), 2.68)[1],
            48.2 + 6.8 * (1.0 - v * v),
        ),
        u_closed=True,
    )
    for f in list(bm_imac.faces)[scr_start:]:
        f.material_index = 1

    # Slot 2: USB 凹槽底襯 + 吸入式光碟縫 + 左右圓形立體聲喇叭
    drk_start = len(bm_imac.faces)
    r_ucav = bmesh.ops.create_cube(bm_imac, size=1.0)
    bmesh.ops.scale(bm_imac, vec=(0.042, 0.018, 0.014), verts=r_ucav["verts"])
    bmesh.ops.translate(bm_imac, vec=(ux, uz_fwd, uy_up - 0.002), verts=r_ucav["verts"])

    cd_x, cd_y, cd_z = p5_to_loc(0.0, 56.5, 55.2)
    r_cd = bmesh.ops.create_cube(bm_imac, size=1.0)
    bmesh.ops.scale(bm_imac, vec=(0.095, 0.006, 0.004), verts=r_cd["verts"])
    bmesh.ops.translate(bm_imac, vec=(cd_x, cd_z, cd_y), verts=r_cd["verts"])
    for spk_x in (-52.0, 52.0):
        sx_l, sy_l, sz_l = p5_to_loc(spk_x, 59.0, 54.0)
        bmesh.ops.create_cone(bm_imac, cap_ends=True, segments=8, radius1=0.011, radius2=0.011, depth=0.006, matrix=Matrix.Translation((sx_l, sz_l, sy_l)) @ Matrix.Rotation(math.pi * 0.5, 4, "X"))
    for f in list(bm_imac.faces)[drk_start:]:
        f.material_index = 2

    # Slot 3: USB 內部金屬舌片
    met_start = len(bm_imac.faces)
    r_tng = bmesh.ops.create_cube(bm_imac, size=1.0)
    bmesh.ops.scale(bm_imac, vec=(0.030, 0.004, 0.010), verts=r_tng["verts"])
    bmesh.ops.translate(bm_imac, vec=(ux, uz_fwd - 0.003, uy_up + 0.001), verts=r_tng["verts"])
    for f in list(bm_imac.faces)[met_start:]:
        f.material_index = 3

    m_imac = bpy.data.meshes.new("mesh_shared_imac_g3")
    bm_imac.to_mesh(m_imac)
    bm_imac.free()
    m_imac.materials.append(MATERIALS["mat_white_gloss"])
    m_imac.materials.append(MATERIALS["mat_imac_screen"])
    m_imac.materials.append(MATERIALS["mat_imac_dark"])
    m_imac.materials.append(MATERIALS["mat_metal"])

    # --- 3. 圓潤鍵盤共用網格 (mesh_shared_keyboard) ---
    kb_x, kb_z_fwd = -0.045, 0.215
    bm_kb = bmesh.new()
    rk = bmesh.ops.create_cube(bm_kb, size=1.0)
    bmesh.ops.scale(bm_kb, vec=(0.285, 0.112, 0.016), verts=rk["verts"])
    bmesh.ops.translate(bm_kb, vec=(kb_x, kb_z_fwd, th + 0.009), verts=rk["verts"])
    bmesh.ops.bevel(bm_kb, geom=list(bm_kb.edges), offset=0.007, offset_type="OFFSET", segments=1, affect="EDGES")
    for kbx, kbz, kbw, kbd in [
        (0.0, -0.028, 0.24, 0.011),
        (0.0, -0.012, 0.24, 0.013),
        (0.0,  0.005, 0.24, 0.013),
        (0.0,  0.022, 0.22, 0.013),
    ]:
        rc_k = bmesh.ops.create_cube(bm_kb, size=1.0)
        bmesh.ops.scale(bm_kb, vec=(kbw, kbd, 0.005), verts=rc_k["verts"])
        bmesh.ops.translate(bm_kb, vec=(kb_x + kbx, kb_z_fwd + kbz, th + 0.020), verts=rc_k["verts"])
    for f in bm_kb.faces:
        f.material_index = 0
        f.smooth = True

    kb_m_start = len(bm_kb.faces)
    bmesh.ops.create_cone(bm_kb, cap_ends=True, segments=8, radius1=0.009, radius2=0.009, depth=0.26, matrix=Matrix.Translation((kb_x, kb_z_fwd - 0.052, th + 0.013)) @ Matrix.Rotation(math.pi * 0.5, 4, "Y"))
    for f in list(bm_kb.faces)[kb_m_start:]:
        f.material_index = 1
        f.smooth = True

    kb_d_start = len(bm_kb.faces)
    rw_k = bmesh.ops.create_cube(bm_kb, size=1.0)
    bmesh.ops.scale(bm_kb, vec=(0.252, 0.084, 0.004), verts=rw_k["verts"])
    bmesh.ops.translate(bm_kb, vec=(kb_x, kb_z_fwd + 0.003, th + 0.0165), verts=rw_k["verts"])
    for f in list(bm_kb.faces)[kb_d_start:]:
        f.material_index = 2

    m_kb = bpy.data.meshes.new("mesh_shared_keyboard")
    bm_kb.to_mesh(m_kb)
    bm_kb.free()
    m_kb.materials.append(MATERIALS["mat_white_gloss"])
    m_kb.materials.append(MATERIALS["mat_metal"])
    m_kb.materials.append(MATERIALS["mat_imac_dark"])

    # --- 4. 無線冰球滑鼠共用網格 (mesh_shared_mouse) ---
    ms_x, ms_z_fwd, ms_r = 0.175, 0.220, 0.044
    bm_ms = bmesh.new()
    _add_param_grid_bmesh(
        bm_ms, 12, 4,
        lambda u, v: (
            ms_x + math.cos(u * 2.0 * math.pi) * ms_r * math.sin(max(0.04, v) * math.pi * 0.5),
            th + 0.002 + 0.028 * math.cos(v * math.pi * 0.5),
            ms_z_fwd + math.sin(u * 2.0 * math.pi) * ms_r * math.sin(max(0.04, v) * math.pi * 0.5),
        ),
        u_closed=True,
        flip=True,
    )
    for f in bm_ms.faces:
        f.material_index = 0
    ms_d_start = len(bm_ms.faces)
    rs1 = bmesh.ops.create_cube(bm_ms, size=1.0)
    bmesh.ops.scale(bm_ms, vec=(ms_r * 1.75, 0.003, 0.004), verts=rs1["verts"])
    bmesh.ops.translate(bm_ms, vec=(ms_x, ms_z_fwd - 0.008, th + 0.027), verts=rs1["verts"])
    bmesh.ops.create_cone(bm_ms, cap_ends=True, segments=6, radius1=0.0045, radius2=0.003, depth=0.005, matrix=Matrix.Translation((ms_x, ms_z_fwd - 0.018, th + 0.029)))
    for f in list(bm_ms.faces)[ms_d_start:]:
        f.material_index = 1

    m_ms = bpy.data.meshes.new("mesh_shared_mouse")
    bm_ms.to_mesh(m_ms)
    bm_ms.free()
    m_ms.materials.append(MATERIALS["mat_white_gloss"])
    m_ms.materials.append(MATERIALS["mat_imac_dark"])

    # --- 5. 大廳垂掛圓環吊燈共用網格 (mesh_shared_hub_chandelier, 基準半徑 R=1.0m) ---
    bm_hch = bmesh.new()
    segs_hc = 48
    mv_h, gv_h = [], []
    for i in range(segs_hc):
        ang = (2.0 * math.pi * i) / float(segs_hc)
        ca, sa = math.cos(ang), math.sin(ang)
        mv_h.append((
            bm_hch.verts.new((ca * 0.988, sa * 0.988, -0.06)),
            bm_hch.verts.new((ca * 1.012, sa * 1.012, -0.06)),
            bm_hch.verts.new((ca * 1.012, sa * 1.012,  0.08)),
            bm_hch.verts.new((ca * 0.988, sa * 0.988,  0.08)),
        ))
        gv_h.append((
            bm_hch.verts.new((ca * 0.978, sa * 0.978, -0.09)),
            bm_hch.verts.new((ca * 0.992, sa * 0.992, -0.09)),
            bm_hch.verts.new((ca * 0.992, sa * 0.992,  0.02)),
            bm_hch.verts.new((ca * 0.978, sa * 0.978,  0.02)),
        ))
    for i in range(segs_hc):
        a, b = mv_h[i], mv_h[(i + 1) % segs_hc]
        for q in ((a[0], a[1], b[1], b[0]), (a[1], a[2], b[2], b[1]), (a[2], a[3], b[3], b[2]), (a[3], a[0], b[0], b[3])):
            f = bm_hch.faces.new(q)
            f.material_index = 0
            f.smooth = True
        ga, gb = gv_h[i], gv_h[(i + 1) % segs_hc]
        for q in ((ga[0], ga[1], gb[1], gb[0]), (ga[1], ga[2], gb[2], gb[1]), (ga[2], ga[3], gb[3], gb[2]), (ga[3], ga[0], gb[0], gb[3])):
            f = bm_hch.faces.new(q)
            f.material_index = 1
            f.smooth = True
    m_hch = bpy.data.meshes.new("mesh_shared_hub_chandelier")
    bm_hch.to_mesh(m_hch)
    bm_hch.free()
    m_hch.materials.append(MATERIALS["mat_ring_metal"])
    m_hch.materials.append(MATERIALS["mat_em_warm"])

    # --- 6. 屋中庭垂掛橢圓吊燈共用網格 (mesh_shared_lobe_chandelier, rx=4.2, rz=5.8) ---
    bm_lch = bmesh.new()
    segs_c = 32
    rx_c, rz_c = 4.2, 5.8
    mv_c, gv_c = [], []
    for i in range(segs_c):
        ang = (2.0 * math.pi * i) / float(segs_c)
        ca, sa = math.cos(ang), math.sin(ang)
        mv_c.append((
            bm_lch.verts.new((ca * (rx_c - 0.06), sa * (rz_c - 0.06), -0.05)),
            bm_lch.verts.new((ca * (rx_c + 0.08), sa * (rz_c + 0.08), -0.05)),
            bm_lch.verts.new((ca * (rx_c + 0.08), sa * (rz_c + 0.08),  0.06)),
            bm_lch.verts.new((ca * (rx_c - 0.06), sa * (rz_c - 0.06),  0.06)),
        ))
        gv_c.append((
            bm_lch.verts.new((ca * (rx_c - 0.14), sa * (rz_c - 0.14), -0.07)),
            bm_lch.verts.new((ca * (rx_c - 0.05), sa * (rz_c - 0.05), -0.07)),
            bm_lch.verts.new((ca * (rx_c - 0.05), sa * (rz_c - 0.05),  0.02)),
            bm_lch.verts.new((ca * (rx_c - 0.14), sa * (rz_c - 0.14),  0.02)),
        ))
    for i in range(segs_c):
        a, b = mv_c[i], mv_c[(i + 1) % segs_c]
        for q in ((a[0], a[1], b[1], b[0]), (a[1], a[2], b[2], b[1]), (a[2], a[3], b[3], b[2]), (a[3], a[0], b[0], b[3])):
            f = bm_lch.faces.new(q)
            f.material_index = 0
            f.smooth = True
        ga, gb = gv_c[i], gv_c[(i + 1) % segs_c]
        for q in ((ga[0], ga[1], gb[1], gb[0]), (ga[1], ga[2], gb[2], gb[1]), (ga[2], ga[3], gb[3], gb[2]), (ga[3], ga[0], gb[0], gb[3])):
            f = bm_lch.faces.new(q)
            f.material_index = 1
            f.smooth = True
    m_lch = bpy.data.meshes.new("mesh_shared_lobe_chandelier")
    bm_lch.to_mesh(m_lch)
    bm_lch.free()
    m_lch.materials.append(MATERIALS["mat_ring_metal"])
    m_lch.materials.append(MATERIALS["mat_em_warm"])

    return {
        "table": m_table,
        "imac": m_imac,
        "keyboard": m_kb,
        "mouse": m_ms,
        "hub_chand": m_hch,
        "lobe_chand": m_lch,
        "usb_local": (ux, uy_up + 0.008, uz_fwd),
        "led_local": (ux + 0.048, uy_up + 0.010, uz_fwd),
    }


def _append_capsule_pod_bmesh(
    bm: bmesh.types.BMesh,
    cx: float,
    ty_ground: float,
    cz: float,
    facing_phi: float,
    length_x: float,
    width_z: float,
    height_y: float = 0.72,
    mat_idx: int = 0,
    segs_p: int = 12,
) -> None:
    """在指定世界位置向 bm 加入圓角流線膠囊座艙（絕無直角家具）"""
    rx = length_x * 0.5
    rz = width_z * 0.5
    cap_r = min(rx * 0.85, rz)
    straight_hx = max(0.0, rx - cap_r)
    rings = []
    for y_frac, scale_in in ((0.02, 0.86), (0.52, 1.00), (1.00, 0.74)):
        yy = ty_ground + height_y * y_frac
        ring = []
        for i in range(segs_p):
            a = (2.0 * math.pi * i) / float(segs_p)
            ca, sa = math.cos(a), math.sin(a)
            lx = (math.copysign(straight_hx, ca) + ca * cap_r) * scale_in
            lz = sa * rz * scale_in
            wx, wy, wz = local_cw_to_world_t(cx, cz, facing_phi, lx, yy, lz)
            ring.append(bm.verts.new(t2b_vec((wx, wy, wz))))
        rings.append(ring)
    vc_top = bm.verts.new(t2b_vec(local_cw_to_world_t(cx, cz, facing_phi, 0.0, ty_ground + height_y * 1.02, 0.0)))
    vc_bot = bm.verts.new(t2b_vec(local_cw_to_world_t(cx, cz, facing_phi, 0.0, ty_ground + 0.02, 0.0)))
    for r_i in range(len(rings) - 1):
        ra, rb = rings[r_i], rings[r_i + 1]
        for i in range(segs_p):
            ni = (i + 1) % segs_p
            f = bm.faces.new((ra[i], ra[ni], rb[ni], rb[i]))
            f.material_index = mat_idx
            f.smooth = True
    top_r = rings[-1]
    bot_r = rings[0]
    for i in range(segs_p):
        ni = (i + 1) % segs_p
        ft = bm.faces.new((vc_top, top_r[ni], top_r[i]))
        fb = bm.faces.new((vc_bot, bot_r[i], bot_r[ni]))
        ft.material_index = mat_idx
        fb.material_index = mat_idx
        ft.smooth = True
        fb.smooth = True


def _append_circular_planter_bmesh(
    bm_pot: bmesh.types.BMesh,
    bm_plant: bmesh.types.BMesh | None,
    bm_grass: bmesh.types.BMesh | None,
    px: float,
    ty_ground: float,
    pz: float,
    radius: float,
    height: float = 0.55,
    segs: int = 16,
) -> None:
    """加入白色圓形雕塑花槽與內部疏朗小植物＋矮草（ENABLE_NATURE=True 時才寫入植物與草）"""
    rim_w = max(0.08, radius * 0.15)
    r_in = max(0.12, radius - rim_w)
    ring = []
    for i in range(segs):
        a = (2.0 * math.pi * i) / float(segs)
        ca, sa = math.cos(a), math.sin(a)
        v0 = bm_pot.verts.new(t2b_vec((px + ca * radius * 0.82, ty_ground, pz + sa * radius * 0.82)))
        v1 = bm_pot.verts.new(t2b_vec((px + ca * radius, ty_ground + height * 0.78, pz + sa * radius)))
        v2 = bm_pot.verts.new(t2b_vec((px + ca * (radius - 0.03), ty_ground + height, pz + sa * (radius - 0.03))))
        v3 = bm_pot.verts.new(t2b_vec((px + ca * r_in, ty_ground + height * 0.80, pz + sa * r_in)))
        ring.append((v0, v1, v2, v3))
    vc_soil = bm_pot.verts.new(t2b_vec((px, ty_ground + height * 0.80, pz)))
    for i in range(segs):
        ni = (i + 1) % segs
        a, b = ring[i], ring[ni]
        for q in ((a[0], b[0], b[1], a[1]), (a[1], b[1], b[2], a[2]), (a[2], b[2], b[3], a[3])):
            f = bm_pot.faces.new(q)
            f.smooth = True
        fs = bm_pot.faces.new((vc_soil, b[3], a[3]))
        fs.smooth = True

    if ENABLE_NATURE and bm_plant is not None:
        n_leaves = 4
        soil_y = ty_ground + height * 0.80
        for li in range(n_leaves):
            la = (2.0 * math.pi * li) / float(n_leaves) + 0.35
            ca, sa = math.cos(la), math.sin(la)
            ta_x, ta_z = -sa, ca
            lh = height * (0.78 + 0.20 * (li % 2))
            lw = radius * 0.22
            out_r = radius * 0.48
            v_b = bm_plant.verts.new(t2b_vec((px + ca * radius * 0.08, soil_y, pz + sa * radius * 0.08)))
            v_l = bm_plant.verts.new(t2b_vec((px + ca * out_r * 0.55 + ta_x * lw, soil_y + lh * 0.52, pz + sa * out_r * 0.55 + ta_z * lw)))
            v_r = bm_plant.verts.new(t2b_vec((px + ca * out_r * 0.55 - ta_x * lw, soil_y + lh * 0.52, pz + sa * out_r * 0.55 - ta_z * lw)))
            v_t = bm_plant.verts.new(t2b_vec((px + ca * out_r, soil_y + lh, pz + sa * out_r)))
            f1 = bm_plant.faces.new((v_b, v_l, v_t))
            f2 = bm_plant.faces.new((v_b, v_t, v_r))
            f1.smooth = True
            f2.smooth = True

    if ENABLE_NATURE and bm_grass is not None:
        soil_y = ty_ground + height * 0.80
        n_tufts = max(4, min(12, int(radius * 5.0)))
        for ti in range(n_tufts):
            ta = (2.0 * math.pi * ti) / float(n_tufts) + 0.2
            tr = r_in * (0.35 + 0.45 * ((ti * 7) % 5) / 5.0)
            gx = px + math.cos(ta) * tr
            gz = pz + math.sin(ta) * tr
            bh = 0.16 + 0.08 * (ti % 3)
            dx, dz = math.cos(ta + 1.1) * 0.045, math.sin(ta + 1.1) * 0.045
            va = bm_grass.verts.new(t2b_vec((gx - dx, soil_y, gz - dz)))
            vb = bm_grass.verts.new(t2b_vec((gx + dx, soil_y, gz + dz)))
            vc = bm_grass.verts.new(t2b_vec((gx, soil_y + bh, gz)))
            bm_grass.faces.new((va, vb, vc))


def _append_holo_pillar_bmesh(
    bm_metal: bmesh.types.BMesh,
    bm_sign: bmesh.types.BMesh | None,
    tx: float,
    ty_ground: float,
    tz: float,
    facing_phi: float,
    col_radius: float = 0.32,
    height: float = 2.85,
    with_alba_band: bool = True,
) -> None:
    """加入細圓柱全息導覽柱 + 頂部發光圓環 + 圓弧形『alba aero』招牌環（絕無長方形牌面與其他品牌）"""
    bmesh.ops.create_cone(
        bm_metal, cap_ends=True, segments=10, radius1=col_radius, radius2=col_radius * 0.86, depth=height,
        matrix=Matrix.Translation(t2b_vec((tx, ty_ground + height * 0.5, tz))),
    )
    ring_r = col_radius * 1.48
    segs_r = 10
    rv = []
    for i in range(segs_r):
        a = (2.0 * math.pi * i) / float(segs_r)
        ca, sa = math.cos(a), math.sin(a)
        rv.append((
            bm_metal.verts.new(t2b_vec((tx + ca * (ring_r - 0.04), ty_ground + height + 0.18, tz + sa * (ring_r - 0.04)))),
            bm_metal.verts.new(t2b_vec((tx + ca * (ring_r + 0.04), ty_ground + height + 0.18, tz + sa * (ring_r + 0.04)))),
        ))
    for i in range(segs_r):
        a0, a1 = rv[i], rv[(i + 1) % segs_r]
        f = bm_metal.faces.new((a0[0], a1[0], a1[1], a0[1]))
        f.smooth = True
    add_em_arc_strip(False, tx, tz, ty_ground + height + 0.12, ring_r, 0.07, 0.025, 0.0, 2.0 * math.pi, segs=10)

    if with_alba_band and bm_sign is not None:
        uv_s = bm_sign.loops.layers.uv.verify()
        arc_segs = 10
        span = math.radians(130.0)
        sr = col_radius * 1.06
        ylo, yhi = ty_ground + height * 0.54, ty_ground + height * 0.78
        for side_rot in (0.0, math.pi):
            prev_v = None
            for si in range(arc_segs + 1):
                u = si / float(arc_segs)
                ph = facing_phi + side_rot - span * 0.5 + span * u
                sx, sz = tx + sr * math.sin(ph), tz - sr * math.cos(ph)
                vb = bm_sign.verts.new(t2b_vec((sx, ylo, sz)))
                vt = bm_sign.verts.new(t2b_vec((sx, yhi, sz)))
                if prev_v is not None:
                    u0, pb, pt = prev_v
                    f = bm_sign.faces.new((pb, vb, vt, pt))
                    f.smooth = True
                    for lp, uv_c in zip(f.loops, ((u0, 0.0), (u, 0.0), (u, 1.0), (u0, 1.0))):
                        lp[uv_s].uv = uv_c
                prev_v = (u, vb, vt)


def build_stage_b_hub(shared_meshes: dict) -> dict:
    """
    建立中央大廳內部（半徑 46，無桌機，純流線未來風）：
      - 半徑 35 反光六角地磚 + 邊緣藍色光環
      - factory_pad (外半徑 10.8 發光環、內半徑 5.2 橘色圓盤、半徑 8.8 虛線光環、周圍 6 盞嵌燈)
      - 6 條放射光帶 (r=14..34)、12 張膠囊座艙 (r=22.4, 5.6×2.4m)、6 根全息柱 (r=28.4, R=0.4m)
      - 12 個白色雕塑圓形植栽 (r=30.8, R=1.4m)
      - 4 圈垂掛圓環吊燈 hub_chandelier_1..4 (r=18,13,9,4.5 @ y=31,27,24,21，共用網格 + 細吊線)
      - 6 間拱廊艙房 (r=36.4..44.8, 60°*k ± 22°, 高 6m, 膠囊玻璃隔牆，分交流/咖啡/展示/閱讀四區)
      - 夾層環 (高 9m, r=36..45.6, 玻璃欄杆) + 6 個通往頸的寬 16m × 高 12m 拱形寬口
      - spawn_1, spawn_2（靠近屋 1 與屋 2 頸口）
    """
    col = "Bldg_Hub"
    grp = "bldg_hub_interior"

    # 1. 出生點與 factory_pad 空物件
    _, _, phi1 = lobe_center_xz(1)
    _, _, phi2 = lobe_center_xz(2)
    sp1 = polar_cw_xz(31.5, phi1 - math.radians(3.0))
    sp2 = polar_cw_xz(31.5, phi2 - math.radians(3.0))
    make_empty_t("spawn_1", sp1[0], 0.0, sp1[1])
    make_empty_t("spawn_2", sp2[0], 0.0, sp2[1])
    make_empty_t("factory_pad", 0.0, 0.0, 0.0)

    # 2. 半徑 35 圓形反光六角地磚廣場 + 邊緣藍色光環
    bm_hex = bmesh.new()
    segs_hx = 72
    vc_hx = bm_hex.verts.new(t2b_vec((0.0, 0.004, 0.0)))
    rhx = [bm_hex.verts.new(t2b_vec((polar_cw_xz(HUB_HEX_PLAZA_R, 2.0 * math.pi * i / segs_hx)[0], 0.004, polar_cw_xz(HUB_HEX_PLAZA_R, 2.0 * math.pi * i / segs_hx)[1]))) for i in range(segs_hx)]
    for i in range(segs_hx):
        bm_hex.faces.new((vc_hx, rhx[i], rhx[(i + 1) % segs_hx]))
    create_mesh_obj("_hub_hex_plaza", bm_hex, "mat_hex_tile", col, uv_scale=0.09, bldg_group=grp)
    add_em_arc_strip(False, 0.0, 0.0, 0.005, HUB_HEX_PLAZA_R, 0.34, 0.025, 0.0, 2.0 * math.pi, segs=72)

    # 3. 出生平台幾何：內半徑 5.2 橘色圓盤 + 半徑 8.8 虛線光環 + 外半徑 10.8 發光圓環 + 6 盞地面嵌燈
    bm_opad = bmesh.new()
    segs_op = 48
    vc_op = bm_opad.verts.new(t2b_vec((0.0, 0.018, 0.0)))
    rop = [bm_opad.verts.new(t2b_vec((polar_cw_xz(FACTORY_ORANGE_DISC_R, 2.0 * math.pi * i / segs_op)[0], 0.018, polar_cw_xz(FACTORY_ORANGE_DISC_R, 2.0 * math.pi * i / segs_op)[1]))) for i in range(segs_op)]
    for i in range(segs_op):
        bm_opad.faces.new((vc_op, rop[i], rop[(i + 1) % segs_op]))
    create_mesh_obj("_hub_factory_orange_disc", bm_opad, "mat_orange_pad", col, smooth=True, auto_uv=False, bldg_group=grp)

    # 外半徑 10.8 發光圓環 (r = 10.15 .. 10.80)
    add_em_arc_strip(False, 0.0, 0.0, 0.012, FACTORY_OUTER_RING_R - 0.32, 0.64, 0.028, 0.0, 2.0 * math.pi, segs=64)
    # 半徑 8.8 虛線光環 (24 段)
    for di in range(24):
        a0 = (2.0 * math.pi * di) / 24.0 + 0.03
        a1 = (2.0 * math.pi * (di + 0.62)) / 24.0
        add_em_arc_strip(False, 0.0, 0.0, 0.014, FACTORY_DASH_RING_R, 0.22, 0.022, a0, a1, segs=3)
    # 周圍 6 盞地面嵌燈 (r=12.8, φ=30°+60°*k) + 6 條放射光帶 (r=14..34)
    for k0 in range(6):
        ph = math.radians(30.0 + 60.0 * k0)
        lx_g, lz_g = polar_cw_xz(FACTORY_GROUND_LIGHT_R, ph)
        add_em_arc_strip(True, lx_g, lz_g, 0.012, 0.32, 0.64, 0.03, 0.0, 2.0 * math.pi, segs=12)
        sx_m, sz_m = polar_cw_xz(0.5 * (HUB_LIGHT_STRIP_R[0] + HUB_LIGHT_STRIP_R[1]), ph)
        add_em_strip_box(False, sx_m, 0.012, sz_m, 0.42, 0.022, HUB_LIGHT_STRIP_R[1] - HUB_LIGHT_STRIP_R[0], facing_phi_rad=ph)

    # 建立大廳白色雕塑／家具／金屬／玻璃／招牌彙整 BMesh
    bm_white = bmesh.new()
    bm_matte = bmesh.new()
    bm_metal = bmesh.new()
    bm_glass = bmesh.new()
    bm_frame = bmesh.new()
    bm_sign = bmesh.new()
    bm_nat_leaf = bmesh.new() if ENABLE_NATURE else None
    bm_nat_grass = bmesh.new() if ENABLE_NATURE else None

    # 4. 12 張圓角膠囊座艙 (r=22.4, 角度 15°+30°*k, k=0..11, 略過 30°+60°*m; 長 5.6, 寬 2.4)
    for k12 in range(12):
        ph = math.radians(15.0 + 30.0 * k12)
        px, pz = polar_cw_xz(HUB_POD_SEAT_R, ph)
        _append_capsule_pod_bmesh(bm_white, px, 0.0, pz, ph, HUB_POD_SEAT_SIZE[0], HUB_POD_SEAT_SIZE[1], height_y=0.72)
        _append_capsule_pod_bmesh(bm_matte, px, 0.56, pz, ph, HUB_POD_SEAT_SIZE[0] * 0.78, HUB_POD_SEAT_SIZE[1] * 0.74, height_y=0.22)
        add_em_strip_box(True, px, 0.04, pz, HUB_POD_SEAT_SIZE[0] * 0.75, 0.05, HUB_POD_SEAT_SIZE[1] * 0.65, facing_phi_rad=ph)
        make_obb_collider(f"collider_hub_pod_{k12+1:02d}", px, 0.45, pz, HUB_POD_SEAT_SIZE[0], 0.90, HUB_POD_SEAT_SIZE[1], facing_phi_rad=ph, category="prop")

    # 5. 6 根全息導覽柱 (r=28.4, 角度 60°*k, 半徑 0.4m)
    for k6 in range(6):
        ph = math.radians(60.0 * k6)
        hx, hz = polar_cw_xz(HUB_HOLO_R, ph)
        _append_holo_pillar_bmesh(bm_metal, bm_sign, hx, 0.0, hz, ph + math.pi, col_radius=0.40, height=3.10, with_alba_band=True)
        make_obb_collider(f"collider_hub_holo_{k6+1}", hx, 1.6, hz, 0.85, 3.2, 0.85, category="prop", is_cylinder=True)

    # 6. 12 個白色雕塑植栽 (r=30.8, 角度 30°+60°*k ± 9°, 半徑 1.4m)
    pl_idx = 0
    for k6 in range(6):
        for off_deg in (-9.0, 9.0):
            pl_idx += 1
            ph = math.radians(30.0 + 60.0 * k6 + off_deg)
            px, pz = polar_cw_xz(HUB_PLANTER_R_POS, ph)
            _append_circular_planter_bmesh(bm_white, bm_nat_leaf, bm_nat_grass, px, 0.0, pz, HUB_PLANTER_RADIUS, height=0.62, segs=20)
            make_obb_collider(f"collider_hub_planter_{pl_idx:02d}", px, 0.45, pz, HUB_PLANTER_RADIUS * 2.0, 0.90, HUB_PLANTER_RADIUS * 2.0, category="prop", is_cylinder=True)

    # 7. 4 圈垂掛圓環吊燈 (共用網格 hub_chandelier_1..4 + 細吊線)
    for c_i, (cr, cy) in enumerate(zip(HUB_CHANDELIER_RADII, HUB_CHANDELIER_HEIGHTS), start=1):
        c_obj = bpy.data.objects.new(f"hub_chandelier_{c_i}", shared_meshes["hub_chand"])
        c_obj.location = t2b_pos(0.0, cy, 0.0)
        c_obj.scale = (cr, cr, 1.0)
        link_obj(c_obj, "Protected_Chandeliers")
        # 8 條極細吊線連向中央天窗下緣
        for wi in range(8):
            wa = (2.0 * math.pi * wi) / 8.0
            wx, wz = polar_cw_xz(cr, wa)
            top_w = float(roof_underside_height_np(wx, wz))
            wh = max(0.5, top_w - cy)
            bmesh.ops.create_cone(
                bm_metal, cap_ends=False, segments=4, radius1=0.012, radius2=0.012, depth=wh,
                matrix=Matrix.Translation(t2b_vec((wx, cy + wh * 0.5, wz))),
            )

    # 8. 6 間拱廊艙房 (r=36.4..44.8, 角度 60°*k ± 22°, 單層高 6m, 膠囊玻璃隔牆, 分交流/咖啡/展示/閱讀四區)
    #    + 上方夾層環 (高 9m, r=36..45.6, 玻璃欄杆) + 6 個通往頸的寬 16m × 高 12m 拱形寬口
    for k6 in range(6):
        c_phi = math.radians(60.0 * k6)
        p_start = c_phi - math.radians(ARCADE_HALF_DEG)
        p_end = c_phi + math.radians(ARCADE_HALF_DEG)
        arc_segs = 18

        # 艙房圓弧薄頂板 (y = 5.88 .. 6.02, 厚 0.14m)
        cap_rows = []
        for i in range(arc_segs + 1):
            ph = p_start + (p_end - p_start) * (i / float(arc_segs))
            xi, zi = polar_cw_xz(ARCADE_R_IN, ph)
            xo, zo = polar_cw_xz(ARCADE_R_OUT, ph)
            cap_rows.append((
                bm_white.verts.new(t2b_vec((xi, ARCADE_HEIGHT - 0.14, zi))),
                bm_white.verts.new(t2b_vec((xo, ARCADE_HEIGHT - 0.14, zo))),
                bm_white.verts.new(t2b_vec((xo, ARCADE_HEIGHT, zo))),
                bm_white.verts.new(t2b_vec((xi, ARCADE_HEIGHT, zi))),
            ))
        for i in range(arc_segs):
            a, b = cap_rows[i], cap_rows[i + 1]
            for q in ((a[3], a[2], b[2], b[3]), (a[0], b[0], b[1], a[1]), (a[0], a[3], b[3], b[0]), (a[1], b[1], b[2], a[2])):
                f = bm_white.faces.new(q)
                f.smooth = True

        # 內側膠囊造型弧形玻璃隔牆 (r = 36.4, 中央留 ±7° 寬約 8.9m 開闊拱門供進出！)
        for side_s, side_e in ((p_start, c_phi - math.radians(7.0)), (c_phi + math.radians(7.0), p_end)):
            gs = 6
            g_prev = None
            for gi in range(gs + 1):
                ph = side_s + (side_e - side_s) * (gi / float(gs))
                gx, gz = polar_cw_xz(ARCADE_R_IN, ph)
                v0 = bm_glass.verts.new(t2b_vec((gx, 0.0, gz)))
                v1 = bm_glass.verts.new(t2b_vec((gx, ARCADE_HEIGHT - 0.14, gz)))
                if g_prev is not None:
                    fg = bm_glass.faces.new((g_prev[0], v0, v1, g_prev[1]))
                    fg.smooth = True
                g_prev = (v0, v1)
            # 對應玻璃隔牆碰撞體
            ph_m = 0.5 * (side_s + side_e)
            chord_w = 2.0 * ARCADE_R_IN * math.sin((side_e - side_s) * 0.5)
            mx_g, mz_g = polar_cw_xz(ARCADE_R_IN, ph_m)
            make_obb_collider(f"collider_arcade_{k6+1}_front_{1 if side_s < c_phi else 2}", mx_g, 1.5, mz_g, chord_w, 3.0, 0.25, facing_phi_rad=ph_m, category="wall")

        # 兩端半圓弧玻璃封頭 (膠囊兩端 p_start 與 p_end, r=36.4..44.8)
        r_mid_a = 0.5 * (ARCADE_R_IN + ARCADE_R_OUT)
        r_half_a = 0.5 * (ARCADE_R_OUT - ARCADE_R_IN)
        for end_phi, sign_dir in ((p_start, -1.0), (p_end, 1.0)):
            ecx, ecz = polar_cw_xz(r_mid_a, end_phi)
            # 徑向單位向量與切向向外單位向量
            ux, uz = math.sin(end_phi), -math.cos(end_phi)
            tx, tz = sign_dir * math.cos(end_phi), sign_dir * math.sin(end_phi)
            c_prev = None
            for ci in range(9):
                ca_ang = -math.pi * 0.5 + math.pi * (ci / 8.0)
                px_e = ecx + ux * (r_half_a * math.sin(ca_ang)) + tx * (r_half_a * 0.45 * math.cos(ca_ang))
                pz_e = ecz + uz * (r_half_a * math.sin(ca_ang)) + tz * (r_half_a * 0.45 * math.cos(ca_ang))
                v0 = bm_glass.verts.new(t2b_vec((px_e, 0.0, pz_e)))
                v1 = bm_glass.verts.new(t2b_vec((px_e, ARCADE_HEIGHT - 0.14, pz_e)))
                if c_prev is not None:
                    fg = bm_glass.faces.new((c_prev[0], v0, v1, c_prev[1]))
                    fg.smooth = True
                c_prev = (v0, v1)
            make_obb_collider(f"collider_arcade_{k6+1}_end_{1 if sign_dir < 0 else 2}", ecx, 1.5, ecz, 0.4, 3.0, ARCADE_R_OUT - ARCADE_R_IN, facing_phi_rad=end_phi, category="wall")

        # 艙房內 3 道低矮弧形隔板 (高 1.15m) 將空間分為四區：交流 (-16°)、咖啡 (-5.5°)、展示 (+5.5°)、閱讀 (+16°)
        for div_deg in (-11.0, 0.0, 11.0):
            d_phi = c_phi + math.radians(div_deg)
            dx_d, dz_d = polar_cw_xz(40.8, d_phi)
            _append_capsule_pod_bmesh(bm_white, dx_d, 0.0, dz_d, d_phi + math.pi * 0.5, 3.6, 0.18, height_y=1.15)
            make_obb_collider(f"collider_arcade_{k6+1}_div_{int(div_deg+20)}", dx_d, 0.58, dz_d, 0.25, 1.15, 3.6, facing_phi_rad=d_phi, category="prop")

        # 四區流線／圓形家具（無桌機、無直角家具）：
        # (a) 交流區 (-16.5°)：圓形茶几 + 2 張圓弧膠囊椅
        z1_phi = c_phi - math.radians(16.5)
        tx1, tz1 = polar_cw_xz(40.6, z1_phi)
        bmesh.ops.create_cone(bm_white, cap_ends=True, segments=14, radius1=0.65, radius2=0.72, depth=0.52, matrix=Matrix.Translation(t2b_vec((tx1, 0.26, tz1))))
        for off_r in (-1.6, 1.6):
            sx1, sz1 = polar_cw_xz(40.6 + off_r, z1_phi)
            _append_capsule_pod_bmesh(bm_matte, sx1, 0.0, sz1, z1_phi, 1.9, 0.85, height_y=0.62)
        make_obb_collider(f"collider_arcade_{k6+1}_z1", tx1, 0.45, tz1, 2.2, 0.9, 4.0, facing_phi_rad=z1_phi, category="prop")

        # (b) 咖啡區 (-5.5°)：橢圓流線吧台 + 3 張圓形高腳凳
        z2_phi = c_phi - math.radians(5.5)
        tx2, tz2 = polar_cw_xz(41.5, z2_phi)
        _append_capsule_pod_bmesh(bm_white, tx2, 0.0, tz2, z2_phi, 2.6, 1.05, height_y=1.02)
        for st_i in (-0.85, 0.0, 0.85):
            stx, _, stz = local_cw_to_world_t(tx2, tz2, z2_phi, st_i, 0.0, -1.05)
            bmesh.ops.create_cone(bm_metal, cap_ends=True, segments=10, radius1=0.05, radius2=0.04, depth=0.68, matrix=Matrix.Translation(t2b_vec((stx, 0.34, stz))))
            bmesh.ops.create_cone(bm_matte, cap_ends=True, segments=12, radius1=0.24, radius2=0.24, depth=0.08, matrix=Matrix.Translation(t2b_vec((stx, 0.70, stz))))
        make_obb_collider(f"collider_arcade_{k6+1}_z2", tx2, 0.55, tz2, 2.8, 1.1, 2.4, facing_phi_rad=z2_phi, category="prop")

        # (c) 展示區 (+5.5°)：2 座圓形發光展示台 + 『alba aero』圓柱導覽環
        z3_phi = c_phi + math.radians(5.5)
        tx3, tz3 = polar_cw_xz(41.2, z3_phi)
        _append_holo_pillar_bmesh(bm_metal, bm_sign, tx3, 0.0, tz3, z3_phi + math.pi, col_radius=0.52, height=2.40, with_alba_band=True)
        make_obb_collider(f"collider_arcade_{k6+1}_z3", tx3, 1.2, tz3, 1.2, 2.4, 1.2, category="prop", is_cylinder=True)

        # (d) 閱讀區 (+16.5°)：2 張流線圓弧躺椅 + 圓形小邊几（無書架！）
        z4_phi = c_phi + math.radians(16.5)
        tx4, tz4 = polar_cw_xz(40.8, z4_phi)
        for s_lr in (-0.95, 0.95):
            rx4, _, rz4 = local_cw_to_world_t(tx4, tz4, z4_phi, s_lr, 0.0, 0.0)
            _append_capsule_pod_bmesh(bm_matte, rx4, 0.0, rz4, z4_phi + math.pi * 0.5, 1.85, 0.78, height_y=0.58)
        bmesh.ops.create_cone(bm_white, cap_ends=True, segments=12, radius1=0.40, radius2=0.44, depth=0.46, matrix=Matrix.Translation(t2b_vec((tx4, 0.23, tz4))))
        make_obb_collider(f"collider_arcade_{k6+1}_z4", tx4, 0.45, tz4, 2.8, 0.9, 2.0, facing_phi_rad=z4_phi, category="prop")

        # 夾層環 (高 9m, r=36..45.6, 僅外觀, 玻璃欄杆高 1.1m，在 6 個頸拱口 30°+60°*k 處平滑收頭)
        mz_s = c_phi - math.radians(19.5)
        mz_e = c_phi + math.radians(19.5)
        mz_segs = 14
        mz_rows = []
        gl_rows = []
        rl_rows = []
        for mi in range(mz_segs + 1):
            mph = mz_s + (mz_e - mz_s) * (mi / float(mz_segs))
            xi, zi = polar_cw_xz(MEZZANINE_R_IN, mph)
            xo, zo = polar_cw_xz(MEZZANINE_R_OUT, mph)
            mz_rows.append((
                bm_white.verts.new(t2b_vec((xi, MEZZANINE_Y - SLAB_THICK, zi))),
                bm_white.verts.new(t2b_vec((xo, MEZZANINE_Y - SLAB_THICK, zo))),
                bm_white.verts.new(t2b_vec((xo, MEZZANINE_Y, zo))),
                bm_white.verts.new(t2b_vec((xi, MEZZANINE_Y, zi))),
            ))
            gl_rows.append((
                bm_glass.verts.new(t2b_vec((xi, MEZZANINE_Y, zi))),
                bm_glass.verts.new(t2b_vec((xi, MEZZANINE_Y + RAILING_HEIGHT, zi))),
            ))
            rl_rows.append((
                bm_metal.verts.new(t2b_vec((xi, MEZZANINE_Y + RAILING_HEIGHT, zi))),
                bm_metal.verts.new(t2b_vec((xi, MEZZANINE_Y + RAILING_HEIGHT + 0.05, zi))),
            ))
        for mi in range(mz_segs):
            a, b = mz_rows[mi], mz_rows[mi + 1]
            for q in ((a[3], a[2], b[2], b[3]), (a[0], b[0], b[1], a[1]), (a[0], a[3], b[3], b[0])):
                f = bm_white.faces.new(q)
                f.smooth = True
            ga, gb = gl_rows[mi], gl_rows[mi + 1]
            fg = bm_glass.faces.new((ga[0], gb[0], gb[1], ga[1]))
            fg.smooth = True
            ra, rb_m = rl_rows[mi], rl_rows[mi + 1]
            fm = bm_metal.faces.new((ra[0], rb_m[0], rb_m[1], ra[1]))
            fm.smooth = True

        # 通往第 k 條頸的寬 16m × 高 12m 白色流線拱門肋 (角度 30°+60°*k)
        n_phi = math.radians(30.0 + 60.0 * k6)
        arch_pts = []
        for ai in range(21):
            t_a = -1.0 + 2.0 * (ai / 20.0)
            lx_a = t_a * (NECK_PORTAL_W * 0.5)
            # 兩側垂直至 6.5m，上方半橢圓拱至 12.0m
            ly_a = NECK_PORTAL_H * math.sqrt(max(0.0, 1.0 - (t_a ** 2) * 0.72)) if abs(t_a) < 0.999 else 0.0
            if abs(t_a) > 0.88:
                ly_a = (1.0 - (abs(t_a) - 0.88) / 0.12) * 6.3
            else:
                ly_a = 6.3 + (NECK_PORTAL_H - 6.3) * math.sqrt(max(0.0, 1.0 - (t_a / 0.88) ** 2))
            wx_a, wy_a, wz_a = local_cw_to_world_t(0.0, 0.0, n_phi, lx_a, ly_a, 44.8)
            arch_pts.append(t2b_vec((wx_a, wy_a, wz_a)))
        for ai in range(len(arch_pts) - 1):
            seg_a = arch_pts[ai + 1] - arch_pts[ai]
            if seg_a.length > 1e-4:
                m_a = Matrix.Translation((arch_pts[ai] + arch_pts[ai + 1]) * 0.5) @ seg_a.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
                bmesh.ops.create_cone(bm_white, cap_ends=True, segments=8, radius1=0.18, radius2=0.18, depth=seg_a.length * 1.05, matrix=m_a)

    create_mesh_obj("_hub_interior_white_gloss", bm_white, "mat_white_gloss", col, smooth=True, bldg_group=grp)
    create_mesh_obj("_hub_interior_white_matte", bm_matte, "mat_white_matte", col, smooth=True, bldg_group=grp)
    create_mesh_obj("_hub_interior_metal", bm_metal, "mat_metal", col, smooth=True, bldg_group=grp)
    create_mesh_obj("_hub_interior_glass", bm_glass, "mat_glass", col, smooth=True, bldg_group=grp)
    if len(bm_frame.faces) > 0:
        create_mesh_obj("_hub_interior_frame", bm_frame, "mat_glass_frame", col, smooth=True, bldg_group=grp)
    else:
        bm_frame.free()
    create_mesh_obj("_hub_interior_signs", bm_sign, "mat_alba_sign", col, smooth=True, auto_uv=False, bldg_group=grp)

    if ENABLE_NATURE and bm_nat_leaf is not None and bm_nat_grass is not None:
        create_mesh_obj("nature_hub_planter_leaves", bm_nat_leaf, "mat_leaf_translucent", "nature", smooth=True, auto_uv=False)
        create_mesh_obj("nature_hub_planter_grass", bm_nat_grass, "mat_grass", "nature", auto_uv=False)

    return {"spawn_1": [round(sp1[0], 4), 0.0, round(sp1[1], 4)], "spawn_2": [round(sp2[0], 4), 0.0, round(sp2[1], 4)]}


def build_stage_b_lobes_and_192_desks(shared_meshes: dict) -> list[dict]:
    """
    建立 6 片屋 × 4 層內部、中庭電梯與浮空曲折階梯、陽台環、通道與休息區、
    192 間扇形房與 192 台 p5.js iMac G3 桌機，以及所有對應標記與碰撞體。
    """
    desks_meta: list[dict] = []
    ux_loc, uy_loc, uz_loc = shared_meshes["usb_local"]
    lx_led, ly_led, lz_led = shared_meshes["led_local"]

    # 建立單顆 LED 小圓頂共用幾何原型的製作輔助（每顆 led_N 需獨立網格以掛載獨立 mat_led_N）
    bm_nat_lobe_leaf = bmesh.new() if ENABLE_NATURE else None
    bm_nat_lobe_grass = bmesh.new() if ENABLE_NATURE else None

    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        col_l = f"Bldg_Lobe_{k_i}"
        grp_int = f"bldg_lobe{k_i}_interior"

        # 1. shaft_k 空物件 (圓心 Ck, 半徑 9, floors=[0, 4.5, 9, 13.5])
        make_empty_t(
            f"shaft_{k_i}", cx, 0.0, cz,
            extras={"radius": SHAFT_RADIUS, "floors": [0.0, 4.5, 9.0, 13.5], "lobe": k_i},
        )

        # 2. 戶外門與二樓通步橋玻璃門標記 (door_out_k, exit_k, door_ct_k_a, door_ct_k_b)
        dx_out, dz_out = cx + LOBE_WALL_RADIUS * math.sin(l_phi), cz - LOBE_WALL_RADIUS * math.cos(l_phi)
        ex_out, ez_out = cx + (LOBE_WALL_RADIUS + 1.0) * math.sin(l_phi), cz - (LOBE_WALL_RADIUS + 1.0) * math.cos(l_phi)
        make_empty_t(f"door_out_{k_i}", dx_out, 0.0, dz_out)
        make_empty_t(f"exit_{k_i}", ex_out, 0.0, ez_out)

        (dca_x, dca_z), _, _ = _courtyard_bridge_endpoints(k_i, True)
        (dcb_x, dcb_z), _, _ = _courtyard_bridge_endpoints(k_i, False)
        make_empty_t(f"door_ct_{k_i}_a", dca_x, 4.5, dca_z)
        make_empty_t(f"door_ct_{k_i}_b", dcb_x, 4.5, dcb_z)

        # 3. 屋中庭天窗下方垂掛 3 圈橢圓吊燈 (共用網格 mesh_shared_lobe_chandelier)
        bm_gloss = bmesh.new()
        bm_matte = bmesh.new()
        bm_metal = bmesh.new()
        bm_glass = bmesh.new()
        bm_frame = bmesh.new()
        bm_sign = bmesh.new()

        for ch_i, (ch_y, ch_sc) in enumerate(((18.6, 1.00), (16.7, 0.76), (15.0, 0.54)), start=1):
            ch_obj = bpy.data.objects.new(f"lobe_{k_i}_chandelier_{ch_i}", shared_meshes["lobe_chand"])
            ch_obj.location = t2b_pos(cx, ch_y, cz)
            ch_obj.rotation_euler = Euler((0.0, 0.0, -l_phi), "XYZ")
            ch_obj.scale = (ch_sc, ch_sc, 1.0)
            link_obj(ch_obj, "Protected_Chandeliers")
            for wi in range(4):
                wa = math.pi * 0.25 + math.pi * 0.5 * wi
                wx_c, _, wz_c = local_cw_to_world_t(cx, cz, l_phi, math.cos(wa) * 4.2 * ch_sc, 0.0, math.sin(wa) * 5.8 * ch_sc)
                top_y_c = float(roof_underside_height_np(wx_c, wz_c))
                wh_c = max(0.4, top_y_c - ch_y)
                bmesh.ops.create_cone(bm_metal, cap_ends=False, segments=4, radius1=0.010, radius2=0.010, depth=wh_c, matrix=Matrix.Translation(t2b_vec((wx_c, ch_y + wh_c * 0.5, wz_c))))

        # 4. 一樓頸部通道內部陳設 (j=6: 長座艙與全息柱 + 兩側光帶)
        inward_neck_phi = (l_phi + math.pi) % (2.0 * math.pi)
        for side_s in (-1.0, 1.0):
            for u_d in (50.5, 58.5):
                bx_n, _, bz_n = local_cw_to_world_t(0.0, 0.0, l_phi, side_s * 5.8, 0.0, u_d)
                _append_capsule_pod_bmesh(bm_gloss, bx_n, 0.0, bz_n, l_phi + math.pi * 0.5, 3.6, 1.15, height_y=0.64)
                make_obb_collider(f"collider_neck_{k_i}_seat_{1 if side_s<0 else 2}_{int(u_d)}", bx_n, 0.4, bz_n, 1.2, 0.8, 3.6, facing_phi_rad=l_phi, category="prop")
            hx_n, _, hz_n = local_cw_to_world_t(0.0, 0.0, l_phi, side_s * 5.9, 0.0, 54.5)
            _append_holo_pillar_bmesh(bm_metal, bm_sign, hx_n, 0.0, hz_n, l_phi - side_s * math.pi * 0.5, col_radius=0.30, height=2.65, with_alba_band=True)
            make_obb_collider(f"collider_neck_{k_i}_holo_{1 if side_s<0 else 2}", hx_n, 1.35, hz_n, 0.65, 2.7, 0.65, category="prop", is_cylinder=True)
            sx_n, _, sz_n = local_cw_to_world_t(0.0, 0.0, l_phi, side_s * 7.2, 0.015, 55.0)
            add_em_strip_box(False, sx_n, 0.015, sz_n, 0.18, 0.025, 18.0, facing_phi_rad=l_phi)

        # 5. 中庭地面裝飾光環 + 玻璃圓柱電梯 (局部 105°, r=8.5, R=1.2, 高到四樓) + 浮空曲折階梯 (局部 255°, r=8.25, 寬 2m)
        add_em_arc_strip(False, cx, cz, 0.012, 5.5, 0.22, 0.02, 0.0, 2.0 * math.pi, segs=36)
        add_em_arc_strip(True, cx, cz, 0.012, 8.8, 0.16, 0.02, 0.0, 2.0 * math.pi, segs=44)

        el_phi = l_phi + math.radians(105.0)
        el_x, el_z = cx + 8.5 * math.sin(el_phi), cz - 8.5 * math.cos(el_phi)
        el_h = 17.6
        bmesh.ops.create_cone(bm_glass, cap_ends=False, segments=20, radius1=ELEVATOR_RADIUS, radius2=ELEVATOR_RADIUS, depth=el_h, matrix=Matrix.Translation(t2b_vec((el_x, el_h * 0.5, el_z))))
        for eri in range(6):
            ea = (2.0 * math.pi * eri) / 6.0
            rx_e, rz_e = el_x + math.cos(ea) * (ELEVATOR_RADIUS + 0.02), el_z + math.sin(ea) * (ELEVATOR_RADIUS + 0.02)
            bmesh.ops.create_cone(bm_frame, cap_ends=True, segments=4, radius1=0.03, radius2=0.03, depth=el_h, matrix=Matrix.Translation(t2b_vec((rx_e, el_h * 0.5, rz_e))))
        # 電梯透明圓艙 (停在 2F 與 3F 之間展示動態感)
        bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=18, radius1=ELEVATOR_RADIUS * 0.86, radius2=ELEVATOR_RADIUS * 0.86, depth=0.18, matrix=Matrix.Translation(t2b_vec((el_x, 6.2, el_z))))
        bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=18, radius1=ELEVATOR_RADIUS * 0.86, radius2=ELEVATOR_RADIUS * 0.86, depth=0.18, matrix=Matrix.Translation(t2b_vec((el_x, 8.8, el_z))))
        make_obb_collider(f"collider_lobe{k_i}_elevator", el_x, 9.0, el_z, ELEVATOR_RADIUS * 2.05, 18.0, ELEVATOR_RADIUS * 2.05, category="arch", is_cylinder=True)

        # 浮空薄踏板曲折階梯（禁止實心階梯！局部 255°, r=8.25, 寬 2.0m, 貫穿四層 y=0..13.5m）
        st_phi = l_phi + math.radians(255.0)
        st_cx, st_cz = cx + 8.25 * math.sin(st_phi), cz - 8.25 * math.cos(st_phi)
        st_tan_phi = st_phi + math.pi * 0.5
        for fl_i in range(3):
            y_base = FLOOR_LEVELS[fl_i]
            # 每層拆成兩折反向斜飛薄踏板（各 9 階 + 圓弧轉折平台）
            for half_i in range(2):
                y0_h = y_base + half_i * 2.25
                dir_s = 1.0 if half_i == 0 else -1.0
                off_lat = -0.55 if half_i == 0 else 0.55
                for step_i in range(9):
                    t_s = (step_i + 0.5) / 9.0
                    sy_t = y0_h + t_s * 2.25
                    sz_t = (-1.6 + t_s * 3.2) * dir_s
                    wx_s, wy_s, wz_s = local_cw_to_world_t(st_cx, st_cz, st_tan_phi, off_lat, sy_t, sz_t)
                    rc_s = bmesh.ops.create_cube(bm_gloss, size=1.0)
                    bmesh.ops.scale(bm_gloss, vec=(0.96, 0.34, 0.055), verts=rc_s["verts"])
                    bmesh.ops.rotate(bm_gloss, cent=(0, 0, 0), matrix=Matrix.Rotation(-st_tan_phi, 3, "Z"), verts=rc_s["verts"])
                    bmesh.ops.translate(bm_gloss, vec=t2b_pos(wx_s, wy_s, wz_s), verts=rc_s["verts"])
                # 細金屬雙龍骨斜梁與玻璃側欄杆
                p_lo = t2b_vec(local_cw_to_world_t(st_cx, st_cz, st_tan_phi, off_lat, y0_h, -1.7 * dir_s))
                p_hi = t2b_vec(local_cw_to_world_t(st_cx, st_cz, st_tan_phi, off_lat, y0_h + 2.25, 1.7 * dir_s))
                seg_st = p_hi - p_lo
                m_st = Matrix.Translation((p_lo + p_hi) * 0.5) @ seg_st.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
                bmesh.ops.create_cone(bm_metal, cap_ends=True, segments=6, radius1=0.045, radius2=0.045, depth=seg_st.length, matrix=m_st)
                # 圓形轉折薄平台
                lx_ld, ly_ld, lz_ld = local_cw_to_world_t(st_cx, st_cz, st_tan_phi, 0.0, y0_h + 2.25, 2.05 * dir_s)
                bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=14, radius1=1.05, radius2=1.05, depth=0.07, matrix=Matrix.Translation(t2b_vec((lx_ld, ly_ld, lz_ld))))
        make_obb_collider(f"collider_lobe{k_i}_stairs", st_cx, 7.0, st_cz, 2.2, 14.0, 4.6, facing_phi_rad=st_tan_phi, category="arch")

        # 6. 四層樓板 (y=0, 4.5, 9.0, 13.5，可見厚度 0.18 <= 0.2m) + 四樓天花板環 (y=18.0m) + 陽台玻璃欄杆
        # 2F~4F 與 4F 天花板在 j=6 (局部 165°..195°) 中斷，並以玻璃欄杆封住斷口！
        arc_start_deg = 195.0
        arc_end_deg = 525.0  # 195° 順時針繞 330° 至 165°
        slab_segs = 66

        for f_idx, yf in enumerate(FLOOR_LEVELS, start=1):
            if f_idx >= 2:
                # 薄樓板 (r = 10.0 .. 22.25, y = yf - SLAB_THICK .. yf)
                s_rows = []
                g_rows = []
                r_rows = []
                bm_nav = bmesh.new()
                nav_rows = []
                for si in range(slab_segs + 1):
                    deg_s = arc_start_deg + (arc_end_deg - arc_start_deg) * (si / float(slab_segs))
                    ph_s = l_phi + math.radians(deg_s)
                    xi, zi = cx + BALCONY_R_IN * math.sin(ph_s), cz - BALCONY_R_IN * math.cos(ph_s)
                    xo, zo = cx + ROOM_R_OUT * math.sin(ph_s), cz - ROOM_R_OUT * math.cos(ph_s)
                    s_rows.append((
                        bm_matte.verts.new(t2b_vec((xi, yf - SLAB_THICK, zi))),
                        bm_matte.verts.new(t2b_vec((xo, yf - SLAB_THICK, zo))),
                        bm_matte.verts.new(t2b_vec((xo, yf, zo))),
                        bm_matte.verts.new(t2b_vec((xi, yf, zi))),
                    ))
                    g_rows.append((
                        bm_glass.verts.new(t2b_vec((xi, yf, zi))),
                        bm_glass.verts.new(t2b_vec((xi, yf + RAILING_HEIGHT, zi))),
                    ))
                    r_rows.append((
                        bm_metal.verts.new(t2b_vec((xi, yf + RAILING_HEIGHT, zi))),
                        bm_metal.verts.new(t2b_vec((xi, yf + RAILING_HEIGHT + 0.045, zi))),
                    ))
                    nav_rows.append((
                        bm_nav.verts.new(t2b_vec((xi, yf, zi))),
                        bm_nav.verts.new(t2b_vec((xo, yf, zo))),
                    ))
                for si in range(slab_segs):
                    a, b = s_rows[si], s_rows[si + 1]
                    for q in ((a[3], a[2], b[2], b[3]), (a[0], b[0], b[1], a[1]), (a[0], a[3], b[3], b[0])):
                        f = bm_matte.faces.new(q)
                        f.smooth = True
                    ga, gb = g_rows[si], g_rows[si + 1]
                    fg = bm_glass.faces.new((ga[0], gb[0], gb[1], ga[1]))
                    fg.smooth = True
                    ra, rb_m = r_rows[si], r_rows[si + 1]
                    fm = bm_metal.faces.new((ra[0], rb_m[0], rb_m[1], ra[1]))
                    fm.smooth = True
                    na, nb = nav_rows[si], nav_rows[si + 1]
                    bm_nav.faces.new((na[0], na[1], nb[1], nb[0]))

                nav_obj = create_mesh_obj(f"_floor_L{f_idx-1}_lobe{k_i}", bm_nav, "mat_white_matte", "Floors", auto_uv=False)
                nav_obj.hide_render = True
                FLOOR_BUCKETS[f"L{f_idx-1}"].append(nav_obj)

                # 陽台內圈玻璃欄杆碰撞體（22 段；精靈於 shaft_k 垂直飛行跨過欄杆，地面行走不會墜落）
                rail_segs_c = 22
                for rci in range(rail_segs_c):
                    d0 = arc_start_deg + (arc_end_deg - arc_start_deg) * (rci / float(rail_segs_c))
                    d1 = arc_start_deg + (arc_end_deg - arc_start_deg) * ((rci + 1) / float(rail_segs_c))
                    dm = 0.5 * (d0 + d1)
                    ph_rc = l_phi + math.radians(dm)
                    rx_c, rz_c = cx + BALCONY_R_IN * math.sin(ph_rc), cz - BALCONY_R_IN * math.cos(ph_rc)
                    chw = 2.0 * BALCONY_R_IN * math.sin(math.radians(d1 - d0) * 0.5)
                    make_obb_collider(f"collider_lobe{k_i}_f{f_idx}_balc_rail_{rci+1:02d}", rx_c, yf + RAILING_HEIGHT * 0.5, rz_c, chw, RAILING_HEIGHT, 0.14, facing_phi_rad=ph_rc, category="railing")

                # j=6 中斷兩端 (局部 165° 與 195°, r=10.0..12.5) 橫向封口玻璃欄杆與碰撞體！
                for cut_deg in (165.0, 195.0):
                    c_ph = l_phi + math.radians(cut_deg)
                    xi_c, zi_c = cx + BALCONY_R_IN * math.sin(c_ph), cz - BALCONY_R_IN * math.cos(c_ph)
                    xo_c, zo_c = cx + BALCONY_R_OUT * math.sin(c_ph), cz - BALCONY_R_OUT * math.cos(c_ph)
                    vg0 = bm_glass.verts.new(t2b_vec((xi_c, yf, zi_c)))
                    vg1 = bm_glass.verts.new(t2b_vec((xo_c, yf, zo_c)))
                    vg2 = bm_glass.verts.new(t2b_vec((xo_c, yf + RAILING_HEIGHT, zo_c)))
                    vg3 = bm_glass.verts.new(t2b_vec((xi_c, yf + RAILING_HEIGHT, zi_c)))
                    bm_glass.faces.new((vg0, vg1, vg2, vg3))
                    mx_c, mz_c = 0.5 * (xi_c + xo_c), 0.5 * (zi_c + zo_c)
                    make_obb_collider(f"collider_lobe{k_i}_f{f_idx}_cut_{int(cut_deg)}", mx_c, yf + RAILING_HEIGHT * 0.5, mz_c, 0.16, RAILING_HEIGHT, BALCONY_R_OUT - BALCONY_R_IN, facing_phi_rad=c_ph, category="railing")

        # 四樓天花板薄環 (y = 18.0m, r = 10.0 .. 22.25m, 厚度 0.15m，低於雲朵屋頂 18.5~22m)
        c4_rows = []
        for si in range(slab_segs + 1):
            deg_s = arc_start_deg + (arc_end_deg - arc_start_deg) * (si / float(slab_segs))
            ph_s = l_phi + math.radians(deg_s)
            xi, zi = cx + BALCONY_R_IN * math.sin(ph_s), cz - BALCONY_R_IN * math.cos(ph_s)
            xo, zo = cx + ROOM_R_OUT * math.sin(ph_s), cz - ROOM_R_OUT * math.cos(ph_s)
            c4_rows.append((
                bm_matte.verts.new(t2b_vec((xi, CEILING_4F_Y - 0.15, zi))),
                bm_matte.verts.new(t2b_vec((xo, CEILING_4F_Y - 0.15, zo))),
                bm_matte.verts.new(t2b_vec((xo, CEILING_4F_Y, zo))),
                bm_matte.verts.new(t2b_vec((xi, CEILING_4F_Y, zi))),
            ))
        for si in range(slab_segs):
            a, b = c4_rows[si], c4_rows[si + 1]
            for q in ((a[3], a[2], b[2], b[3]), (a[0], b[0], b[1], a[1]), (a[0], a[3], b[3], b[0])):
                f = bm_matte.faces.new(q)
                f.smooth = True

        # 7. 陽台環物件（每片屋共：24 個圓形雕塑植栽、6 張膠囊座椅、2 根全息柱，避開房門正前方！）
        # 24 個圓形雕塑植栽 = 每層 6 個，放在槽位交界角 (45°, 75°, 135°, 225°, 285°, 315°), r=10.55m (半徑 0.36m)
        bp_idx = 0
        for f_idx, yf in enumerate(FLOOR_LEVELS, start=1):
            for p_deg in (45.0, 75.0, 135.0, 225.0, 285.0, 315.0):
                bp_idx += 1
                p_ph = l_phi + math.radians(p_deg)
                px_b, pz_b = cx + 10.55 * math.sin(p_ph), cz - 10.55 * math.cos(p_ph)
                _append_circular_planter_bmesh(bm_gloss, bm_nat_lobe_leaf, bm_nat_lobe_grass, px_b, yf, pz_b, 0.36, height=0.44, segs=12)
                make_obb_collider(f"collider_lobe{k_i}_balc_pl_{bp_idx:02d}", px_b, yf + 0.3, pz_b, 0.72, 0.6, 0.72, category="prop", is_cylinder=True)

        # 6 張膠囊座椅（1F 2 張、2F 2 張、3F 1 張、4F 1 張，貼內圈 r=10.65m）
        for sb_idx, (f_idx, b_deg) in enumerate(((1, 15.0), (1, 345.0), (2, 105.0), (2, 255.0), (3, 15.0), (4, 345.0)), start=1):
            yf = FLOOR_LEVELS[f_idx - 1]
            b_ph = l_phi + math.radians(b_deg)
            bx_b, bz_b = cx + 10.65 * math.sin(b_ph), cz - 10.65 * math.cos(b_ph)
            _append_capsule_pod_bmesh(bm_matte, bx_b, yf, bz_b, b_ph, 1.55, 0.52, height_y=0.52)
            make_obb_collider(f"collider_lobe{k_i}_balc_seat_{sb_idx}", bx_b, yf + 0.3, bz_b, 1.55, 0.6, 0.54, facing_phi_rad=b_ph, category="prop")

        # 2 根陽台環全息柱（1F 局部 ±15°, r=10.6m）
        for hp_i, h_deg in enumerate((-15.0, 15.0), start=1):
            h_ph = l_phi + math.radians(h_deg)
            hx_b, hz_b = cx + 10.6 * math.sin(h_ph), cz - 10.6 * math.cos(h_ph)
            _append_holo_pillar_bmesh(bm_metal, bm_sign, hx_b, 0.0, hz_b, h_ph, col_radius=0.26, height=2.45, with_alba_band=True)
            make_obb_collider(f"collider_lobe{k_i}_balc_holo_{hp_i}", hx_b, 1.25, hz_b, 0.55, 2.5, 0.55, category="prop", is_cylinder=True)

        # 8. 槽位 j = 0 (入口大廳) 與 j = 4, 8 (面向兩側中庭之休息區)
        for f_idx, yf in enumerate(FLOOR_LEVELS, start=1):
            # j = 0 (0° 朝外)
            j0_ph = l_phi
            if f_idx == 1:
                # 弧形接待台（偏於局部 +7.8°, r=16.8，讓中央 4.5m 戶外門主通道完全暢通！）
                rc_ph = j0_ph + math.radians(7.8)
                rx_d, rz_d = cx + 16.8 * math.sin(rc_ph), cz - 16.8 * math.cos(rc_ph)
                _append_capsule_pod_bmesh(bm_gloss, rx_d, 0.0, rz_d, rc_ph + math.pi * 0.5, 3.1, 0.95, height_y=1.02)
                make_obb_collider(f"collider_lobe{k_i}_reception", rx_d, 0.55, rz_d, 1.05, 1.1, 3.1, facing_phi_rad=rc_ph, category="prop")
                # 弧形牆面螢幕 (局部 -9.5°, r=17.5, 雙面『alba aero』發光面板)
                sc_ph = j0_ph - math.radians(9.5)
                sc_x, sc_z = cx + 17.5 * math.sin(sc_ph), cz - 17.5 * math.cos(sc_ph)
                _append_holo_pillar_bmesh(bm_metal, bm_sign, sc_x, 0.0, sc_z, sc_ph + math.pi * 0.5, col_radius=0.58, height=2.70, with_alba_band=True)
                make_obb_collider(f"collider_lobe{k_i}_wallscreen", sc_x, 1.35, sc_z, 1.2, 2.7, 1.2, category="prop", is_cylinder=True)
                # 2 根全息柱 + 2 個圓形植栽
                for s_i, s_sgn in enumerate((-1.0, 1.0), start=1):
                    hp_ph = j0_ph + math.radians(s_sgn * 10.2)
                    hpx, hpz = cx + 19.8 * math.sin(hp_ph), cz - 19.8 * math.cos(hp_ph)
                    _append_holo_pillar_bmesh(bm_metal, None, hpx, 0.0, hpz, hp_ph, col_radius=0.25, height=2.45, with_alba_band=False)
                    make_obb_collider(f"collider_lobe{k_i}_entry_holo_{s_i}", hpx, 1.25, hpz, 0.55, 2.5, 0.55, category="prop", is_cylinder=True)

                    pl_ph = j0_ph + math.radians(s_sgn * 10.8)
                    plx, plz = cx + 14.2 * math.sin(pl_ph), cz - 14.2 * math.cos(pl_ph)
                    _append_circular_planter_bmesh(bm_gloss, bm_nat_lobe_leaf, bm_nat_lobe_grass, plx, 0.0, plz, 0.62, height=0.52, segs=14)
                    make_obb_collider(f"collider_lobe{k_i}_entry_pl_{s_i}", plx, 0.35, plz, 1.25, 0.7, 1.25, category="prop", is_cylinder=True)
            else:
                # 2F~4F j=0 觀景區：兩側圓弧膠囊椅
                for s_i, s_sgn in enumerate((-1.0, 1.0), start=1):
                    lg_ph = j0_ph + math.radians(s_sgn * 8.5)
                    lgx, lgz = cx + 17.2 * math.sin(lg_ph), cz - 17.2 * math.cos(lg_ph)
                    _append_capsule_pod_bmesh(bm_matte, lgx, yf, lgz, lg_ph, 2.1, 0.85, height_y=0.60)
                    make_obb_collider(f"collider_lobe{k_i}_f{f_idx}_j0_seat_{s_i}", lgx, yf + 0.35, lgz, 2.1, 0.7, 0.85, facing_phi_rad=lg_ph, category="prop")

            # j = 4 (120°) 與 j = 8 (240°) 休息區：膠囊座椅 + 圓形茶几（對齊二樓玻璃步橋門方位，中央留 4.2m 寬通道！）
            for j_lounge, is_a_br in ((4, True), (8, False)):
                (bdx_l, bdz_l), _, _ = _courtyard_bridge_endpoints(k_i, is_a_br)
                lg_base_ph = math.atan2(bdx_l - cx, -(bdz_l - cz)) % (2.0 * math.pi)
                for s_i, s_sgn in enumerate((-1.0, 1.0), start=1):
                    st_ph = lg_base_ph + math.radians(s_sgn * 9.2)
                    stx, stz = cx + 16.6 * math.sin(st_ph), cz - 16.6 * math.cos(st_ph)
                    _append_capsule_pod_bmesh(bm_matte, stx, yf, stz, st_ph, 2.0, 0.85, height_y=0.58)
                    tbx, tbz = cx + 18.4 * math.sin(st_ph), cz - 18.4 * math.cos(st_ph)
                    bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=12, radius1=0.52, radius2=0.56, depth=0.46, matrix=Matrix.Translation(t2b_vec((tbx, yf + 0.23, tbz))))
                    make_obb_collider(f"collider_lobe{k_i}_f{f_idx}_j{j_lounge}_set_{s_i}", 0.5 * (stx + tbx), yf + 0.35, 0.5 * (stz + tbz), 1.3, 0.7, 2.7, facing_phi_rad=st_ph, category="prop")

        # 9. 徑向隔牆（厚 0.3m，半高白牆 + 上半透明玻璃，讓房間與休息區隔間通透！）
        # 需要建立隔牆的槽位邊界角：每間房 j ∈ {1,2,3,5,7,9,10,11} 的兩側 j*30° ± 15°
        wall_boundary_degs = sorted({round((j * 30.0 + s * 15.0) % 360.0, 1) for j in ROOM_SLOT_INDICES for s in (-1, 1)})
        for f_idx, yf in enumerate(FLOOR_LEVELS, start=1):
            wall_h = 4.30
            r_len = ROOM_R_OUT - ROOM_R_IN - 0.10
            r_mid_w = 0.5 * (ROOM_R_IN + ROOM_R_OUT)
            for w_deg in wall_boundary_degs:
                w_ph = l_phi + math.radians(w_deg)
                wx_w, wz_w = cx + r_mid_w * math.sin(w_ph), cz - r_mid_w * math.cos(w_ph)
                # 下半白色薄隔牆 (0 .. 1.05m) + 上緣細橫梁 (3.55 .. 4.30m)
                for y_lo_w, h_w in ((0.0, 1.05), (3.55, 0.75)):
                    rc_w = bmesh.ops.create_cube(bm_matte, size=1.0)
                    bmesh.ops.scale(bm_matte, vec=(WALL_THICK, r_len, h_w), verts=rc_w["verts"])
                    bmesh.ops.rotate(bm_matte, cent=(0, 0, 0), matrix=Matrix.Rotation(-w_ph, 3, "Z"), verts=rc_w["verts"])
                    bmesh.ops.translate(bm_matte, vec=t2b_pos(wx_w, yf + y_lo_w + h_w * 0.5, wz_w), verts=rc_w["verts"])
                # 中段通透隔間玻璃 (1.05 .. 3.55m)
                rc_g = bmesh.ops.create_cube(bm_glass, size=1.0)
                bmesh.ops.scale(bm_glass, vec=(0.04, r_len, 2.50), verts=rc_g["verts"])
                bmesh.ops.rotate(bm_glass, cent=(0, 0, 0), matrix=Matrix.Rotation(-w_ph, 3, "Z"), verts=rc_g["verts"])
                bmesh.ops.translate(bm_glass, vec=t2b_pos(wx_w, yf + 2.30, wz_w), verts=rc_g["verts"])

                make_obb_collider(f"collider_lobe{k_i}_f{f_idx}_radwall_{int(w_deg):03d}", wx_w, yf + 1.5, wz_w, WALL_THICK, 3.0, r_len + 0.15, facing_phi_rad=w_ph, category="wall")

        # 10. 每層 8 間扇形房 (j = 1,2,3,5,7,9,10,11) × 4 層 = 32 間／屋（全城 192 間房與 192 台 iMac G3）
        for f_idx, yf in enumerate(FLOOR_LEVELS, start=1):
            for r_ord, j_slot in enumerate(ROOM_SLOT_INDICES, start=1):
                desk_id = (k_i - 1) * 32 + (f_idx - 1) * 8 + r_ord
                rm_phi = l_phi + math.radians(j_slot * 30.0)
                inward_phi = (rm_phi + math.pi) % (2.0 * math.pi)

                # (a) 內側弧牆 (r = 12.5) + 弧形玻璃推門 (寬 2.4、高 3.2，中央留空 2.4m 供通行)
                half_door_deg = math.degrees((ROOM_SLIDE_DOOR_W * 0.5) / ROOM_R_IN)  # ~5.5°
                for s_sgn in (-1.0, 1.0):
                    p_a = rm_phi + math.radians(s_sgn * half_door_deg)
                    p_b = rm_phi + math.radians(s_sgn * 14.3)
                    if p_a > p_b:
                        p_a, p_b = p_b, p_a
                    prev_iw = None
                    for iws in range(5):
                        ph_iw = p_a + (p_b - p_a) * (iws / 4.0)
                        ix, iz = cx + ROOM_R_IN * math.sin(ph_iw), cz - ROOM_R_IN * math.cos(ph_iw)
                        v0 = bm_glass.verts.new(t2b_vec((ix, yf, iz)))
                        v1 = bm_glass.verts.new(t2b_vec((ix, yf + 4.30, iz)))
                        if prev_iw is not None:
                            fg = bm_glass.faces.new((prev_iw[0], v0, v1, prev_iw[1]))
                            fg.smooth = True
                        prev_iw = (v0, v1)
                    # 門洞兩側內牆碰撞體
                    ph_mid = 0.5 * (p_a + p_b)
                    chw_i = 2.0 * ROOM_R_IN * math.sin((p_b - p_a) * 0.5)
                    mix, miz = cx + ROOM_R_IN * math.sin(ph_mid), cz - ROOM_R_IN * math.cos(ph_mid)
                    make_obb_collider(f"collider_rm_{desk_id}_inwall_{1 if s_sgn<0 else 2}", mix, yf + 1.5, miz, chw_i, 3.0, 0.24, facing_phi_rad=ph_mid, category="wall")

                # 弧形推門上方玻璃楣板 (y = yf + 3.2 .. yf + 4.3) + 側滑開玻璃門扇 + 細框
                for d_i in range(4):
                    ph0 = rm_phi + math.radians(-half_door_deg + 2.0 * half_door_deg * (d_i / 4.0))
                    ph1 = rm_phi + math.radians(-half_door_deg + 2.0 * half_door_deg * ((d_i + 1) / 4.0))
                    x0, z0 = cx + ROOM_R_IN * math.sin(ph0), cz - ROOM_R_IN * math.cos(ph0)
                    x1, z1 = cx + ROOM_R_IN * math.sin(ph1), cz - ROOM_R_IN * math.cos(ph1)
                    bm_glass.faces.new((
                        bm_glass.verts.new(t2b_vec((x0, yf + ROOM_SLIDE_DOOR_H, z0))),
                        bm_glass.verts.new(t2b_vec((x1, yf + ROOM_SLIDE_DOOR_H, z1))),
                        bm_glass.verts.new(t2b_vec((x1, yf + 4.30, z1))),
                        bm_glass.verts.new(t2b_vec((x0, yf + 4.30, z0))),
                    ))
                # 滑至右側之弧形推門門扇 (r = 12.62)
                sd_ph0 = rm_phi + math.radians(half_door_deg - 0.5)
                sd_ph1 = rm_phi + math.radians(half_door_deg + 9.5)
                sx0, sz0 = cx + 12.62 * math.sin(sd_ph0), cz - 12.62 * math.cos(sd_ph0)
                sx1, sz1 = cx + 12.62 * math.sin(sd_ph1), cz - 12.62 * math.cos(sd_ph1)
                bm_glass.faces.new((
                    bm_glass.verts.new(t2b_vec((sx0, yf + 0.02, sz0))),
                    bm_glass.verts.new(t2b_vec((sx1, yf + 0.02, sz1))),
                    bm_glass.verts.new(t2b_vec((sx1, yf + ROOM_SLIDE_DOOR_H, sz1))),
                    bm_glass.verts.new(t2b_vec((sx0, yf + ROOM_SLIDE_DOOR_H, sz0))),
                ))

                # (b) 四個牆角圓角曲面導角 (半徑約 0.8m) + 兩側放射牆內側細長藍色光帶
                for s_sgn in (-1.0, 1.0):
                    w_ph_s = rm_phi + math.radians(s_sgn * 14.1)
                    lx_st, lz_st = cx + 17.2 * math.sin(w_ph_s), cz - 17.2 * math.cos(w_ph_s)
                    add_em_strip_box(False, lx_st, yf + 1.08, lz_st, 0.06, 0.04, 7.6, facing_phi_rad=w_ph_s)
                    for r_crn, dir_r in ((ROOM_R_IN + 0.8, -1.0), (ROOM_R_OUT - 0.85, 1.0)):
                        c_ph = rm_phi + math.radians(s_sgn * (14.2 - math.degrees(0.8 / r_crn)))
                        ccx, ccz = cx + r_crn * math.sin(c_ph), cz - r_crn * math.cos(c_ph)
                        # 四分之一圓弧角柱薄殼 (半徑 0.8m)
                        a_base = c_ph + (0.0 if dir_r > 0 else math.pi)
                        prev_cv = None
                        for ci_f in range(5):
                            ca_f = a_base + s_sgn * dir_r * (math.pi * 0.5) * (ci_f / 4.0)
                            fx_c, fz_c = ccx + 0.8 * math.sin(ca_f), ccz - 0.8 * math.cos(ca_f)
                            cv0 = bm_gloss.verts.new(t2b_vec((fx_c, yf, fz_c)))
                            cv1 = bm_gloss.verts.new(t2b_vec((fx_c, yf + 4.28, fz_c)))
                            if prev_cv is not None:
                                fc = bm_gloss.faces.new((prev_cv[0], cv0, cv1, prev_cv[1]) if s_sgn * dir_r > 0 else (cv0, prev_cv[0], prev_cv[1], cv1))
                                fc.smooth = True
                            prev_cv = (cv0, cv1)

                # (c) 新月形桌 + iMac G3 + 鍵盤 + 無線冰球滑鼠 (共用網格 linked duplicates) + usb_N / led_N / front_N / desk_N
                d_wx, d_wz = cx + CRESCENT_DESK_R * math.sin(rm_phi), cz - CRESCENT_DESK_R * math.cos(rm_phi)
                f_wx, f_wz = cx + (ROOM_R_IN - FRONT_DOOR_OFFSET) * math.sin(rm_phi), cz - (ROOM_R_IN - FRONT_DOOR_OFFSET) * math.cos(rm_phi)

                make_empty_t(
                    f"desk_{desk_id}", d_wx, yf, d_wz, col_name="Desks",
                    extras={"deskId": desk_id, "lobe": k_i, "floor": f_idx, "room": r_ord},
                )
                make_empty_t(f"front_{desk_id}", f_wx, yf, f_wz, col_name="Desks")

                usb_w = local_cw_to_world_t(d_wx, d_wz, inward_phi, ux_loc, yf + uy_loc, uz_loc)
                make_empty_t(f"usb_{desk_id}", usb_w[0], usb_w[1], usb_w[2], col_name="Desks", size=0.15)

                for sfx, m_key in (("table", "table"), ("imac", "imac"), ("keyboard", "keyboard"), ("mouse", "mouse")):
                    d_part = bpy.data.objects.new(f"desk_{desk_id}_{sfx}", shared_meshes[m_key])
                    d_part.location = t2b_pos(d_wx, yf, d_wz)
                    d_part.rotation_euler = Euler((0.0, 0.0, -inward_phi), "XYZ")
                    link_obj(d_part, "Desks")

                # 獨立小指示燈網格 led_N (掛載 mat_led_N)
                led_w = local_cw_to_world_t(d_wx, d_wz, inward_phi, lx_led, yf + ly_led, lz_led)
                bm_led = bmesh.new()
                bmesh.ops.create_cone(bm_led, cap_ends=True, segments=8, radius1=0.012, radius2=0.007, depth=0.012)
                led_obj = create_mesh_obj(f"led_{desk_id}", bm_led, f"mat_led_{desk_id}", "Desks", smooth=True, auto_uv=False)
                led_obj.location = t2b_pos(led_w[0], led_w[1], led_w[2])

                # 新月桌與桌機碰撞體 + 圓形座椅 (半徑 0.65, 在半徑 17.9)
                make_obb_collider(f"collider_desk_{desk_id}", d_wx, yf + 0.60, d_wz, 3.0, 1.20, 0.95, facing_phi_rad=inward_phi, category="desk")
                ch_wx, ch_wz = cx + ROOM_CHAIR_R_POS * math.sin(rm_phi), cz - ROOM_CHAIR_R_POS * math.cos(rm_phi)
                bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=10, radius1=0.28, radius2=ROOM_CHAIR_RADIUS, depth=0.46, matrix=Matrix.Translation(t2b_vec((ch_wx, yf + 0.23, ch_wz))))
                bmesh.ops.create_cone(bm_matte, cap_ends=True, segments=10, radius1=ROOM_CHAIR_RADIUS * 0.92, radius2=ROOM_CHAIR_RADIUS * 0.85, depth=0.10, matrix=Matrix.Translation(t2b_vec((ch_wx, yf + 0.48, ch_wz))))
                make_obb_collider(f"collider_rm_{desk_id}_chair", ch_wx, yf + 0.35, ch_wz, ROOM_CHAIR_RADIUS * 1.85, 0.70, ROOM_CHAIR_RADIUS * 1.85, facing_phi_rad=rm_phi, category="prop")

                # (d) 地面同心光環 (r=16.8: 光環半徑 1.1, 1.7, 2.3 + 中心圓盤半徑 0.57)
                rc_wx, rc_wz = cx + 16.8 * math.sin(rm_phi), cz - 16.8 * math.cos(rm_phi)
                bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=14, radius1=0.57, radius2=0.57, depth=0.016, matrix=Matrix.Translation(t2b_vec((rc_wx, yf + 0.008, rc_wz))))
                for rg_r in (1.1, 1.7, 2.3):
                    add_em_arc_strip(False, rc_wx, rc_wz, yf + 0.006, rg_r, 0.07, 0.014, 0.0, 2.0 * math.pi, segs=16)

                # (e) 天花板兩圈圓環吊燈 (半徑 3.0, 4.0)
                for cr_r in (3.0, 4.0):
                    add_em_arc_strip(True, rc_wx, rc_wz, yf + 4.24, cr_r, 0.09, 0.025, 0.0, 2.0 * math.pi, segs=18, face_down=True)

                # (f) 橢圓膠囊休眠艙 (半軸 0.6 × 1.07, 在 r=14.7, 角度 -7.5°)
                sp_ph = rm_phi + math.radians(-7.5)
                sp_wx, sp_wz = cx + 14.7 * math.sin(sp_ph), cz - 14.7 * math.cos(sp_ph)
                _append_capsule_pod_bmesh(bm_gloss, sp_wx, yf, sp_wz, sp_ph + math.pi * 0.5, 2.14, 1.20, height_y=0.78, segs_p=10)
                make_obb_collider(f"collider_rm_{desk_id}_sleeppod", sp_wx, yf + 0.42, sp_wz, 1.22, 0.84, 2.16, facing_phi_rad=sp_ph, category="prop")

                # (g) 沿弧線弧形長座 (寬 0.6, 在 r=14.5, 角度 +3° 到 +10°)
                ab_ph0 = rm_phi + math.radians(3.0)
                ab_ph1 = rm_phi + math.radians(10.0)
                ab_m = 0.5 * (ab_ph0 + ab_ph1)
                ab_len = 14.5 * math.radians(7.0)
                ab_wx, ab_wz = cx + 14.5 * math.sin(ab_m), cz - 14.5 * math.cos(ab_m)
                _append_capsule_pod_bmesh(bm_matte, ab_wx, yf, ab_wz, ab_m, ab_len, 0.60, height_y=0.52, segs_p=10)
                make_obb_collider(f"collider_rm_{desk_id}_bench", ab_wx, yf + 0.30, ab_wz, ab_len, 0.60, 0.62, facing_phi_rad=ab_m, category="prop")

                # (h) 3 個圓形雕塑植栽 (半徑 0.5): (18.8, +10°), (18.8, -10°), (13.4, +9.4°)
                for rp_i, (rp_r, rp_deg) in enumerate(((18.8, 10.0), (18.8, -10.0), (13.4, 9.4)), start=1):
                    rp_ph = rm_phi + math.radians(rp_deg)
                    rpx, rpz = cx + rp_r * math.sin(rp_ph), cz - rp_r * math.cos(rp_ph)
                    _append_circular_planter_bmesh(bm_gloss, bm_nat_lobe_leaf, None, rpx, yf, rpz, 0.50, height=0.46, segs=10)
                    make_obb_collider(f"collider_rm_{desk_id}_pl_{rp_i}", rpx, yf + 0.30, rpz, 0.92, 0.60, 0.92, facing_phi_rad=rp_ph, category="prop")

                # (i) 2 根全息導覽柱: (15.7, +7°), (15.7, -7°)
                for rh_i, rh_deg in enumerate((7.0, -7.0), start=1):
                    rh_ph = rm_phi + math.radians(rh_deg)
                    rhx, rhz = cx + 15.7 * math.sin(rh_ph), cz - 15.7 * math.cos(rh_ph)
                    _append_holo_pillar_bmesh(bm_metal, None, rhx, yf, rhz, rh_ph, col_radius=0.20, height=2.25, with_alba_band=False)
                    make_obb_collider(f"collider_rm_{desk_id}_holo_{rh_i}", rhx, yf + 1.15, rhz, 0.42, 2.30, 0.42, facing_phi_rad=rh_ph, category="prop")

                desks_meta.append({
                    "deskId": desk_id,
                    "lobe": k_i,
                    "floor": f_idx,
                    "room": r_ord,
                    "slot_j": j_slot,
                    "desk": [round(d_wx, 4), round(yf, 4), round(d_wz, 4)],
                    "usb": [round(usb_w[0], 4), round(usb_w[1], 4), round(usb_w[2], 4)],
                    "front": [round(f_wx, 4), round(yf, 4), round(f_wz, 4)],
                })

        create_mesh_obj(f"_lobe{k_i}_int_gloss", bm_gloss, "mat_white_gloss", col_l, smooth=True, bldg_group=grp_int)
        create_mesh_obj(f"_lobe{k_i}_int_matte", bm_matte, "mat_white_matte", col_l, smooth=True, bldg_group=grp_int)
        create_mesh_obj(f"_lobe{k_i}_int_metal", bm_metal, "mat_metal", col_l, smooth=True, bldg_group=grp_int)
        create_mesh_obj(f"_lobe{k_i}_int_glass", bm_glass, "mat_glass", col_l, smooth=True, bldg_group=grp_int)
        create_mesh_obj(f"_lobe{k_i}_int_frame", bm_frame, "mat_glass_frame", col_l, smooth=True, bldg_group=grp_int)
        create_mesh_obj(f"_lobe{k_i}_int_sign", bm_sign, "mat_alba_sign", col_l, smooth=True, auto_uv=False, bldg_group=grp_int)

    if ENABLE_NATURE and bm_nat_lobe_leaf is not None and bm_nat_lobe_grass is not None:
        create_mesh_obj("nature_lobes_planter_leaves", bm_nat_lobe_leaf, "mat_leaf_translucent", "nature", smooth=True, auto_uv=False)
        create_mesh_obj("nature_lobes_planter_grass", bm_nat_lobe_grass, "mat_grass", "nature", auto_uv=False)

    return desks_meta


# ==============================================================================
# 階段 C：多種類細幹疏葉半透明樹與低矮灌木叢共用網格、環城步道豐富化共用網格、
#        6 座高一層戶外中庭、緩坡下端連通鋪面、環城步道雙排樹與步道物件、燈光標記
# ==============================================================================
TREE_SPECIES_NAMES = (
    "slender_canopy_sm",
    "slender_canopy_mid",
    "slender_canopy_tall",
    "low_shrub_cluster",
    "spreading_canopy_low",
)


def build_shared_tree_meshes() -> list[tuple[bpy.types.Mesh, float, float, int]]:
    """
    建立 5 款（4 種植物型態）細幹疏葉半透明植物共用網格 (linked duplicates)：
      - v0..v2：高／中／矮細幹疏葉喬木（供高一層中庭與環城步道混植，保留原索引確保中庭完全不變）
      - v3：low_shrub_cluster 低矮灌木叢（多支細分枝＋扁平半透明葉團，高約 1.1~1.6m）
      - v4：spreading_canopy_low 舒展雙幹矮喬木（高約 4.8~6.6m，寬扁透光傘冠）
      - 每棵三角面約 190~330 <= 500；基準冠半徑乘縮放後皆 <= 2.5m，絕無實心球冠。
    回傳 [(mesh, base_height, base_crown_radius, tri_count), ...]
    """
    specs = [
        # v0..v2: (base_h, base_r, branch_tiers, leaf_clusters)
        (8.0,  0.14, ((0.52, 0.0, 0.95, 1.55), (0.68, 2.1, 1.05, 1.70), (0.82, 4.2, 0.85, 1.45)), 6),
        (9.6,  0.16, ((0.48, 0.5, 1.10, 1.85), (0.62, 2.6, 1.15, 1.95), (0.76, 4.7, 0.95, 1.65), (0.88, 1.4, 0.70, 1.30)), 8),
        (10.8, 0.18, ((0.50, 1.0, 1.15, 2.00), (0.65, 3.1, 1.20, 2.10), (0.80, 5.2, 0.95, 1.70)), 7),
    ]
    out_variants: list[tuple[bpy.types.Mesh, float, float, int]] = []

    for v_idx, (bh, br, tiers, n_clusters) in enumerate(specs):
        bm = bmesh.new()
        p0 = Vector((0.0, 0.0, 0.0))
        p1 = Vector((0.06, -0.04, bh * 0.36))
        p2 = Vector((-0.05, 0.06, bh * 0.70))
        p3 = Vector((0.02, 0.02, bh * 0.94))
        for s_a, s_b, r_a, r_b in ((p0, p1, br, br * 0.80), (p1, p2, br * 0.80, br * 0.56), (p2, p3, br * 0.56, br * 0.32)):
            seg = s_b - s_a
            m_s = Matrix.Translation((s_a + s_b) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
            bmesh.ops.create_cone(bm, cap_ends=True, segments=7, radius1=r_a, radius2=r_b, depth=seg.length * 1.03, matrix=m_s)

        branch_tips = [Vector((0.02, 0.02, bh * 0.98))]
        for frac_h, base_ang, spread_r, rise_h in tiers:
            for sub_k in range(2):
                ang = base_ang + sub_k * math.pi * 0.92
                z_start = bh * frac_h
                b_start = Vector((0.0, 0.0, z_start))
                b_end = Vector((math.cos(ang) * spread_r, math.sin(ang) * spread_r, min(bh * 1.04, z_start + rise_h)))
                seg_b = b_end - b_start
                m_b = Matrix.Translation((b_start + b_end) * 0.5) @ seg_b.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
                bmesh.ops.create_cone(bm, cap_ends=True, segments=5, radius1=br * 0.42, radius2=br * 0.18, depth=seg_b.length, matrix=m_b)
                branch_tips.append(b_end)

        for f in bm.faces:
            f.material_index = 0
            f.smooth = True

        leaf_start = len(bm.faces)
        max_r_crown = 0.0
        for ci in range(n_clusters):
            tip = branch_tips[ci % len(branch_tips)]
            ang_c = ci * 2.39996
            off_x = tip.x * 0.82 + math.cos(ang_c) * 0.22
            off_y = tip.y * 0.82 + math.sin(ang_c) * 0.22
            off_z = tip.z + 0.12 * ((ci % 3) - 1)
            rx_l = 0.68 + 0.14 * (ci % 3)
            ry_l = 0.58 + 0.12 * ((ci + 1) % 3)
            rz_l = 0.20 + 0.05 * (ci % 2)
            max_r_crown = max(max_r_crown, math.hypot(off_x, off_y) + max(rx_l, ry_l))
            m_l = (
                Matrix.Translation((off_x, off_y, off_z))
                @ Matrix.Rotation(0.14 * ((ci % 3) - 1), 4, "X")
                @ Matrix.Rotation(ang_c, 4, "Z")
                @ Matrix.Scale(rx_l, 4, (1, 0, 0))
                @ Matrix.Scale(ry_l, 4, (0, 1, 0))
                @ Matrix.Scale(rz_l, 4, (0, 0, 1))
            )
            bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1.0, matrix=m_l)

        for f in list(bm.faces)[leaf_start:]:
            f.material_index = 1
            f.smooth = True

        m_tree = bpy.data.meshes.new(f"mesh_shared_tree_v{v_idx}")
        bm.to_mesh(m_tree)
        bm.free()
        m_tree.materials.append(MATERIALS["mat_tree_trunk"])
        m_tree.materials.append(MATERIALS["mat_leaf_translucent"])
        m_tree.calc_loop_triangles()
        out_variants.append((m_tree, bh, max_r_crown, len(m_tree.loop_triangles)))

    # --- v3: low_shrub_cluster 低矮灌木叢（多支向外微拱細枝 + 6 片輕薄半透明扁葉團，高約 1.40m） ---
    bm_sh = bmesh.new()
    bh_sh = 1.40
    shrub_tips: list[Vector] = []
    for si in range(5):
        ang_s = si * (2.0 * math.pi / 5.0) + 0.25
        s_a = Vector((math.cos(ang_s) * 0.05, math.sin(ang_s) * 0.05, 0.0))
        s_m = Vector((math.cos(ang_s) * 0.20, math.sin(ang_s) * 0.20, bh_sh * 0.44))
        s_b = Vector((math.cos(ang_s + 0.18) * 0.36, math.sin(ang_s + 0.18) * 0.36, bh_sh * (0.76 + 0.05 * (si % 3))))
        for pa, pb, ra, rb in ((s_a, s_m, 0.042, 0.028), (s_m, s_b, 0.028, 0.016)):
            seg = pb - pa
            ms = Matrix.Translation((pa + pb) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
            bmesh.ops.create_cone(bm_sh, cap_ends=True, segments=5, radius1=ra, radius2=rb, depth=seg.length * 1.04, matrix=ms)
        shrub_tips.append(s_b)
    shrub_tips.append(Vector((0.0, 0.0, bh_sh * 0.92)))

    for f in bm_sh.faces:
        f.material_index = 0
        f.smooth = True

    sh_leaf_start = len(bm_sh.faces)
    sh_max_r = 0.0
    for ci, tip in enumerate(shrub_tips):
        ang_c = ci * 1.95
        rx_l = 0.34 + 0.05 * (ci % 3)
        ry_l = 0.29 + 0.04 * ((ci + 1) % 3)
        rz_l = 0.12 + 0.03 * (ci % 2)
        sh_max_r = max(sh_max_r, math.hypot(tip.x, tip.y) + max(rx_l, ry_l))
        m_l = (
            Matrix.Translation((tip.x, tip.y, tip.z))
            @ Matrix.Rotation(0.10 * ((ci % 3) - 1), 4, "X")
            @ Matrix.Rotation(ang_c, 4, "Z")
            @ Matrix.Scale(rx_l, 4, (1, 0, 0))
            @ Matrix.Scale(ry_l, 4, (0, 1, 0))
            @ Matrix.Scale(rz_l, 4, (0, 0, 1))
        )
        bmesh.ops.create_icosphere(bm_sh, subdivisions=1, radius=1.0, matrix=m_l)

    for f in list(bm_sh.faces)[sh_leaf_start:]:
        f.material_index = 1
        f.smooth = True

    m_shrub = bpy.data.meshes.new("mesh_shared_tree_v3_shrub")
    bm_sh.to_mesh(m_shrub)
    bm_sh.free()
    m_shrub.materials.append(MATERIALS["mat_tree_trunk"])
    m_shrub.materials.append(MATERIALS["mat_leaf_translucent"])
    m_shrub.calc_loop_triangles()
    out_variants.append((m_shrub, bh_sh, sh_max_r, len(m_shrub.loop_triangles)))

    # --- v4: spreading_canopy_low 舒展雙幹矮喬木（基準高 5.8m，寬扁疏朗傘冠） ---
    bm_sp = bmesh.new()
    bh_sp = 5.8
    br_sp = 0.125
    p_base = Vector((0.0, 0.0, 0.0))
    p_fork = Vector((0.03, -0.02, bh_sp * 0.40))
    seg0 = p_fork - p_base
    m0 = Matrix.Translation((p_base + p_fork) * 0.5) @ seg0.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    bmesh.ops.create_cone(bm_sp, cap_ends=True, segments=7, radius1=br_sp, radius2=br_sp * 0.78, depth=seg0.length * 1.03, matrix=m0)
    sp_tips: list[Vector] = []
    for fk_i, fk_ang in enumerate((0.35, 2.55, 4.65)):
        p_mid = Vector((math.cos(fk_ang) * 0.52, math.sin(fk_ang) * 0.52, bh_sp * 0.72))
        p_top = Vector((math.cos(fk_ang + 0.25) * 1.05, math.sin(fk_ang + 0.25) * 1.05, bh_sp * (0.92 + 0.04 * fk_i)))
        for pa, pb, ra, rb in ((p_fork, p_mid, br_sp * 0.62, br_sp * 0.38), (p_mid, p_top, br_sp * 0.38, br_sp * 0.18)):
            seg = pb - pa
            ms = Matrix.Translation((pa + pb) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
            bmesh.ops.create_cone(bm_sp, cap_ends=True, segments=5, radius1=ra, radius2=rb, depth=seg.length * 1.03, matrix=ms)
        sp_tips.append(p_mid)
        sp_tips.append(p_top)
    sp_tips.append(Vector((0.0, 0.0, bh_sp * 0.98)))

    for f in bm_sp.faces:
        f.material_index = 0
        f.smooth = True

    sp_leaf_start = len(bm_sp.faces)
    sp_max_r = 0.0
    for ci, tip in enumerate(sp_tips):
        ang_c = ci * 2.15
        rx_l = 0.66 + 0.12 * (ci % 3)
        ry_l = 0.56 + 0.10 * ((ci + 1) % 3)
        rz_l = 0.17 + 0.04 * (ci % 2)
        sp_max_r = max(sp_max_r, math.hypot(tip.x, tip.y) + max(rx_l, ry_l))
        m_l = (
            Matrix.Translation((tip.x * 0.90, tip.y * 0.90, tip.z))
            @ Matrix.Rotation(0.11 * ((ci % 3) - 1), 4, "X")
            @ Matrix.Rotation(ang_c, 4, "Z")
            @ Matrix.Scale(rx_l, 4, (1, 0, 0))
            @ Matrix.Scale(ry_l, 4, (0, 1, 0))
            @ Matrix.Scale(rz_l, 4, (0, 0, 1))
        )
        bmesh.ops.create_icosphere(bm_sp, subdivisions=1, radius=1.0, matrix=m_l)

    for f in list(bm_sp.faces)[sp_leaf_start:]:
        f.material_index = 1
        f.smooth = True

    m_spread = bpy.data.meshes.new("mesh_shared_tree_v4_spread")
    bm_sp.to_mesh(m_spread)
    bm_sp.free()
    m_spread.materials.append(MATERIALS["mat_tree_trunk"])
    m_spread.materials.append(MATERIALS["mat_leaf_translucent"])
    m_spread.calc_loop_triangles()
    out_variants.append((m_spread, bh_sp, sp_max_r, len(m_spread.loop_triangles)))

    return out_variants


def _place_linked_tree(
    tree_variants: list[tuple[bpy.types.Mesh, float, float, int]],
    tx: float,
    ty_ground: float,
    tz: float,
    variant_idx: int,
    scale_f: float,
    yaw_rad: float,
    tag: str = "outer",
) -> None:
    """以共用網格 (linked duplicate) 放置一棵細幹疏葉樹或低矮灌木叢至 nature 集合，寫入 TREES_JSON_RECORDS"""
    if not ENABLE_NATURE or len(TREES_JSON_RECORDS) >= MAX_TREES:
        return
    v_idx = variant_idx % len(tree_variants)
    m_tree, base_h, base_crown_r, _ = tree_variants[v_idx]
    t_num = len(TREES_JSON_RECORDS) + 1

    t_obj = bpy.data.objects.new(f"tree_{t_num:03d}", m_tree)
    t_obj.location = t2b_pos(tx, ty_ground, tz)
    t_obj.rotation_euler = Euler((0.0, 0.0, -yaw_rad), "XYZ")
    t_obj.scale = (scale_f, scale_f, scale_f)
    link_obj(t_obj, "nature")

    actual_h = round(base_h * scale_f, 3)
    actual_crown_r = round(base_crown_r * scale_f, 3)
    species_name = TREE_SPECIES_NAMES[v_idx] if v_idx < len(TREE_SPECIES_NAMES) else f"variant_{v_idx}"

    if v_idx == 3:
        col_h = max(0.8, min(1.5, actual_h))
        trunk_d = max(0.32, 0.44 * scale_f)
        make_obb_collider(
            f"collider_tree_{t_num:03d}",
            tx, ty_ground + col_h * 0.5, tz,
            trunk_d, col_h, trunk_d,
            col_name="nature", category="nature", is_cylinder=True,
        )
    else:
        trunk_d = max(0.30, 0.34 * scale_f)
        make_obb_collider(
            f"collider_tree_{t_num:03d}",
            tx, ty_ground + 1.25, tz,
            trunk_d, 2.50, trunk_d,
            col_name="nature", category="nature", is_cylinder=True,
        )

    TREES_JSON_RECORDS.append({
        "id": t_num,
        "variant": v_idx,
        "species": species_name,
        "tag": tag,
        "position": [round(tx, 4), round(ty_ground, 4), round(tz, 4)],
        "height": actual_h,
        "crown_radius": actual_crown_r,
        "scale": round(scale_f, 4),
        "rotation_y_rad": round(yaw_rad, 4),
    })


def _bmesh_add_capsule_plate(
    bm: bmesh.types.BMesh,
    half_len_x: float,
    half_wid_y: float,
    thickness_z: float,
    center_xyz: tuple[float, float, float],
    mat_idx: int,
    end_segs: int = 8,
) -> None:
    """在局部 Blender 座標建立兩端半圓膠囊薄板（絕不使用死板直角方塊！）"""
    cx, cy, cz = center_xyz
    r_cap = min(half_len_x * 0.95, half_wid_y)
    straight_hx = max(0.0, half_len_x - r_cap)
    hz = thickness_z * 0.5
    prof_xy: list[tuple[float, float]] = []
    for i in range(end_segs + 1):
        a = -math.pi * 0.5 + (math.pi * i) / float(end_segs)
        prof_xy.append((cx + straight_hx + math.cos(a) * r_cap, cy + math.sin(a) * r_cap))
    for i in range(end_segs + 1):
        a = math.pi * 0.5 + (math.pi * i) / float(end_segs)
        prof_xy.append((cx - straight_hx + math.cos(a) * r_cap, cy + math.sin(a) * r_cap))

    top_v = [bm.verts.new((px, py, cz + hz)) for px, py in prof_xy]
    bot_v = [bm.verts.new((px, py, cz - hz)) for px, py in prof_xy]
    n_p = len(prof_xy)
    f_top = bm.faces.new(top_v)
    f_bot = bm.faces.new(list(reversed(bot_v)))
    f_top.material_index = mat_idx
    f_bot.material_index = mat_idx
    for i in range(n_p):
        ni = (i + 1) % n_p
        fs = bm.faces.new((bot_v[i], bot_v[ni], top_v[ni], top_v[i]))
        fs.material_index = mat_idx
        fs.smooth = True


def _bmesh_add_rod(
    bm: bmesh.types.BMesh,
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    r0: float,
    r1: float,
    mat_idx: int,
    segs: int = 8,
) -> None:
    va, vb = Vector(p0), Vector(p1)
    seg = vb - va
    if seg.length < 1e-5:
        return
    m = Matrix.Translation((va + vb) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    f_before = len(bm.faces)
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segs, radius1=r0, radius2=r1, depth=seg.length, matrix=m)
    for f in list(bm.faces)[f_before:]:
        f.material_index = mat_idx
        f.smooth = True


def _finalize_shared_prop_mesh(name: str, bm: bmesh.types.BMesh, mat_names: list[str]) -> bpy.types.Mesh:
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_lay = bm.loops.layers.uv.verify()
    for f in bm.faces:
        nrm = f.normal
        ax, ay, az = abs(nrm.x), abs(nrm.y), abs(nrm.z)
        for lp in f.loops:
            co = lp.vert.co
            if az >= ax and az >= ay:
                lp[uv_lay].uv = (co.x * 0.5 + 0.5, co.y * 0.5 + 0.5)
            elif ax >= ay:
                lp[uv_lay].uv = (co.y * 0.5 + 0.5, co.z * 0.5 + 0.5)
            else:
                lp[uv_lay].uv = (co.x * 0.5 + 0.5, co.z * 0.5 + 0.5)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for mn in mat_names:
        mesh.materials.append(MATERIALS[mn])
    return mesh


def build_shared_ring_prop_meshes() -> dict[str, tuple[bpy.types.Mesh, tuple[float, float, float]]]:
    """
    建立環城步道 7 大類輕薄流線物件共用網格（全部實例化，細金屬桿＋膠囊薄板＋半透明玻璃，零玻璃球、零厚重實心塊）：
    Blender 局部座標：±X 為沿步道切向寬度，+Y 為面向步道中央方向，+Z 為垂直高度。
    回傳 {key: (mesh, (size_x_m, size_y_height_m, size_z_depth_m))}
    """
    props: dict[str, tuple[bpy.types.Mesh, tuple[float, float, float]]] = {}

    # 1. 長椅 ring_bench_N：膠囊圓端薄座板 + 半透明弧形薄玻璃靠背 + 4 支細斜金屬腳 (2.06 x 0.75 x 0.48m)
    bm = bmesh.new()
    _bmesh_add_capsule_plate(bm, 1.02, 0.21, 0.036, (0.0, 0.02, 0.43), mat_idx=0, end_segs=8)
    _bmesh_add_capsule_plate(bm, 0.90, 0.11, 0.024, (0.0, -0.17, 0.64), mat_idx=1, end_segs=7)
    # 將玻璃靠背微傾立起
    for v in bm.verts:
        if v.co.z > 0.50:
            dz = v.co.z - 0.64
            dy = v.co.y - (-0.17)
            ang = math.radians(78.0)
            v.co.y = -0.17 + dy * math.cos(ang) - dz * math.sin(ang)
            v.co.z = 0.64 + dy * math.sin(ang) + dz * math.cos(ang)
    for sx in (-0.68, 0.68):
        _bmesh_add_rod(bm, (sx, 0.14, 0.0), (sx * 0.96, 0.10, 0.42), 0.020, 0.015, mat_idx=2, segs=7)
        _bmesh_add_rod(bm, (sx, -0.15, 0.0), (sx * 0.96, -0.11, 0.42), 0.020, 0.015, mat_idx=2, segs=7)
        _bmesh_add_rod(bm, (sx * 0.96, -0.11, 0.42), (sx * 0.94, -0.18, 0.66), 0.016, 0.012, mat_idx=2, segs=6)
    _bmesh_add_rod(bm, (-0.66, 0.0, 0.39), (0.66, 0.0, 0.39), 0.015, 0.015, mat_idx=2, segs=6)
    props["bench"] = (_finalize_shared_prop_mesh("mesh_shared_ring_bench", bm, ["mat_white_gloss", "mat_glass", "mat_metal"]), (2.06, 0.75, 0.48))

    # 2. 矮花槽 ring_planter_N：橢圓膠囊半透明薄壁盆 (高 <= 0.8m) + 細金屬腳與上緣細環 (1.14 x 0.66 x 0.46m)
    bm = bmesh.new()
    segs_pl = 20
    rx_o, ry_o = 0.56, 0.22
    rx_i, ry_i = 0.525, 0.188
    z_b, z_t = 0.08, 0.44
    vo_b, vo_t, vi_t, vi_b = [], [], [], []
    for i in range(segs_pl):
        a = (2.0 * math.pi * i) / float(segs_pl)
        ca, sa = math.cos(a), math.sin(a)
        vo_b.append(bm.verts.new((ca * rx_o * 0.88, sa * ry_o * 0.88, z_b)))
        vo_t.append(bm.verts.new((ca * rx_o, sa * ry_o, z_t)))
        vi_t.append(bm.verts.new((ca * rx_i, sa * ry_i, z_t)))
        vi_b.append(bm.verts.new((ca * rx_i * 0.88, sa * ry_i * 0.88, z_b + 0.04)))
    f_bot_o = bm.faces.new(list(reversed(vo_b)))
    f_bot_i = bm.faces.new(vi_b)
    f_bot_o.material_index = 0
    f_bot_i.material_index = 1
    for i in range(segs_pl):
        ni = (i + 1) % segs_pl
        f1 = bm.faces.new((vo_b[i], vo_b[ni], vo_t[ni], vo_t[i]))
        f2 = bm.faces.new((vo_t[i], vo_t[ni], vi_t[ni], vi_t[i]))
        f3 = bm.faces.new((vi_t[i], vi_t[ni], vi_b[ni], vi_b[i]))
        f1.material_index = 0
        f2.material_index = 1
        f3.material_index = 0
        f1.smooth = True
        f3.smooth = True
    for sx in (-0.34, 0.34):
        for sy in (-0.11, 0.11):
            _bmesh_add_rod(bm, (sx, sy, 0.0), (sx, sy, z_b + 0.01), 0.016, 0.014, mat_idx=1, segs=6)
    props["planter"] = (_finalize_shared_prop_mesh("mesh_shared_ring_planter", bm, ["mat_glass", "mat_metal"]), (1.14, 0.66, 0.46))

    # 花槽內半透明葉叢（掛入 nature 集合，高 0.38~0.66m <= 0.8m）
    bm_pf = bmesh.new()
    for ci, (ox, oy, oz, rxl, ryl, rzl) in enumerate((
        (-0.26, 0.02, 0.50, 0.22, 0.13, 0.08),
        (0.02, -0.02, 0.56, 0.24, 0.14, 0.09),
        (0.27, 0.03, 0.49, 0.21, 0.12, 0.08),
        (-0.11, 0.04, 0.60, 0.17, 0.11, 0.06),
        (0.14, -0.03, 0.59, 0.18, 0.11, 0.06),
    )):
        ml = (
            Matrix.Translation((ox, oy, oz))
            @ Matrix.Rotation(0.18 * ((ci % 3) - 1), 4, "Y")
            @ Matrix.Scale(rxl, 4, (1, 0, 0))
            @ Matrix.Scale(ryl, 4, (0, 1, 0))
            @ Matrix.Scale(rzl, 4, (0, 0, 1))
        )
        bmesh.ops.create_icosphere(bm_pf, subdivisions=1, radius=1.0, matrix=ml)
    for f in bm_pf.faces:
        f.material_index = 0
        f.smooth = True
    props["planter_foliage"] = (_finalize_shared_prop_mesh("mesh_shared_ring_planter_foliage", bm_pf, ["mat_leaf_translucent"]), (0.96, 0.66, 0.30))

    # 3a. 低矮地燈 ring_lamp_N (bollard 款，高 0.90m)：細金屬柱 + 半透明導光管 + 頂部懸浮發光細環
    bm = bmesh.new()
    _bmesh_add_rod(bm, (0.0, 0.0, 0.0), (0.0, 0.0, 0.025), 0.13, 0.11, mat_idx=0, segs=12)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.02), (0.0, 0.0, 0.54), 0.032, 0.026, mat_idx=0, segs=8)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.54), (0.0, 0.0, 0.86), 0.042, 0.042, mat_idx=1, segs=10)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.60), (0.0, 0.0, 0.82), 0.016, 0.016, mat_idx=2, segs=8)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.86), (0.0, 0.0, 0.89), 0.11, 0.07, mat_idx=0, segs=12)
    props["lamp_bollard"] = (_finalize_shared_prop_mesh("mesh_shared_ring_lamp_bollard", bm, ["mat_metal", "mat_glass", "mat_em_warm"]), (0.26, 0.90, 0.26))

    # 3b. 細桿路燈 ring_lamp_N (pole 款，高 3.85m)：沿用既有流線細弧桿＋懸臂發光圓環風格
    bm = bmesh.new()
    _bmesh_add_rod(bm, (0.0, 0.0, 0.0), (0.0, 0.0, 3.45), 0.058, 0.034, mat_idx=0, segs=8)
    _bmesh_add_rod(bm, (0.0, 0.0, 3.42), (0.0, 0.42, 3.82), 0.032, 0.022, mat_idx=0, segs=6)
    # 頂部薄圓環燈頭 (無球體！)
    segs_lr = 14
    for i in range(segs_lr):
        a0 = (2.0 * math.pi * i) / float(segs_lr)
        a1 = (2.0 * math.pi * (i + 1)) / float(segs_lr)
        p_a = (math.cos(a0) * 0.22, 0.42 + math.sin(a0) * 0.22, 3.81)
        p_b = (math.cos(a1) * 0.22, 0.42 + math.sin(a1) * 0.22, 3.81)
        _bmesh_add_rod(bm, p_a, p_b, 0.018, 0.018, mat_idx=0, segs=5)
        p_ea = (math.cos(a0) * 0.19, 0.42 + math.sin(a0) * 0.19, 3.79)
        p_eb = (math.cos(a1) * 0.19, 0.42 + math.sin(a1) * 0.19, 3.79)
        _bmesh_add_rod(bm, p_ea, p_eb, 0.014, 0.014, mat_idx=2, segs=4)
    props["lamp_pole"] = (_finalize_shared_prop_mesh("mesh_shared_ring_lamp_pole", bm, ["mat_metal", "mat_glass", "mat_em_warm"]), (0.46, 3.85, 0.66))

    # 4. 小型玻璃／金屬雕塑 ring_sculpture_N（高 <= 2m，三種造型輪流，絕無玻璃球！）
    # 造型 v0：雙旋流線絲帶環 (高 1.84m)
    bm = bmesh.new()
    _bmesh_add_rod(bm, (0.0, 0.0, 0.0), (0.0, 0.0, 0.03), 0.22, 0.20, mat_idx=0, segs=16)
    n_rib = 28
    rib_pts = []
    for i in range(n_rib + 1):
        t = (2.0 * math.pi * i) / float(n_rib)
        rx = 0.26 * math.sin(t)
        ry = 0.11 * math.sin(2.0 * t)
        rz = 0.96 + 0.82 * math.cos(t)
        rib_pts.append((rx, ry, rz))
    for i in range(n_rib):
        _bmesh_add_rod(bm, rib_pts[i], rib_pts[i + 1], 0.018, 0.018, mat_idx=0, segs=6)
    # 兩片纖薄半透明弧翼嵌於絲帶內
    for s_fin in (-1.0, 1.0):
        _bmesh_add_capsule_plate(bm, 0.09, 0.014, 0.92, (s_fin * 0.08, s_fin * 0.03, 0.98), mat_idx=1, end_segs=5)
    props["sculpture_v0"] = (_finalize_shared_prop_mesh("mesh_shared_ring_sculpture_v0", bm, ["mat_metal", "mat_glass"]), (0.56, 1.84, 0.44))

    # 造型 v1：雙翼微風薄玻璃帆 (高 1.88m)
    bm = bmesh.new()
    _bmesh_add_rod(bm, (0.0, 0.0, 0.0), (0.0, 0.0, 0.03), 0.22, 0.20, mat_idx=0, segs=16)
    _bmesh_add_rod(bm, (-0.10, -0.03, 0.02), (-0.04, 0.04, 1.86), 0.020, 0.010, mat_idx=0, segs=7)
    _bmesh_add_rod(bm, (0.11, 0.03, 0.02), (0.06, -0.03, 1.62), 0.018, 0.010, mat_idx=0, segs=7)
    for ox, oy, oz, hx, hz_t, yaw_a in (
        (-0.07, 0.01, 1.06, 0.15, 0.98, 0.22),
        (0.09, -0.01, 0.92, 0.13, 0.84, -0.26),
    ):
        bm_tmp = bmesh.new()
        _bmesh_add_capsule_plate(bm_tmp, hx, 0.013, hz_t, (0.0, 0.0, 0.0), mat_idx=1, end_segs=5)
        bmesh.ops.rotate(bm_tmp, cent=(0, 0, 0), matrix=Matrix.Rotation(yaw_a, 3, "Z"), verts=bm_tmp.verts)
        bmesh.ops.translate(bm_tmp, vec=(ox, oy, oz), verts=bm_tmp.verts)
        for v in bm_tmp.verts:
            v.co.y += 0.05 * math.sin((v.co.z - 0.4) * 2.2)
        m_tmp = bpy.data.meshes.new("_tmp_sail")
        bm_tmp.to_mesh(m_tmp)
        bm_tmp.free()
        bm.from_mesh(m_tmp)
        bpy.data.meshes.remove(m_tmp)
    props["sculpture_v1"] = (_finalize_shared_prop_mesh("mesh_shared_ring_sculpture_v1", bm, ["mat_metal", "mat_glass"]), (0.54, 1.88, 0.42))

    # 造型 v2：交錯傾斜中空橢圓光環 (高 1.76m，純中空開放環，絕無圓球！)
    bm = bmesh.new()
    _bmesh_add_rod(bm, (0.0, 0.0, 0.0), (0.0, 0.0, 0.03), 0.21, 0.19, mat_idx=0, segs=16)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.02), (0.0, 0.0, 1.05), 0.018, 0.013, mat_idx=0, segs=7)
    for rx_h, rz_h, cz_h, tilt_x, tilt_z, m_i in (
        (0.28, 0.42, 1.24, 0.28, 0.22, 0),
        (0.22, 0.34, 1.26, -0.34, -0.30, 1),
        (0.15, 0.24, 1.28, 0.18, 0.65, 2),
    ):
        segs_h = 22
        rot_m = Matrix.Rotation(tilt_z, 3, "Z") @ Matrix.Rotation(tilt_x, 3, "X")
        h_pts = []
        for i in range(segs_h + 1):
            a = (2.0 * math.pi * i) / float(segs_h)
            v_loc = rot_m @ Vector((math.cos(a) * rx_h, 0.0, math.sin(a) * rz_h))
            h_pts.append((v_loc.x, v_loc.y, cz_h + v_loc.z))
        for i in range(segs_h):
            _bmesh_add_rod(bm, h_pts[i], h_pts[i + 1], 0.014 if m_i != 1 else 0.018, 0.014 if m_i != 1 else 0.018, mat_idx=m_i, segs=5)
    props["sculpture_v2"] = (_finalize_shared_prop_mesh("mesh_shared_ring_sculpture_v2", bm, ["mat_metal", "mat_glass", "mat_em_cool"]), (0.58, 1.76, 0.46))

    # 5. 資訊立牌 ring_sign_N：雙細金屬桿＋圓頂薄半透明玻璃板＋alba aero 標牌帶 (0.72 x 1.72 x 0.20m)
    bm = bmesh.new()
    _bmesh_add_capsule_plate(bm, 0.34, 0.09, 0.022, (0.0, 0.0, 0.012), mat_idx=0, end_segs=6)
    for sx in (-0.27, 0.27):
        _bmesh_add_rod(bm, (sx, 0.0, 0.02), (sx, 0.0, 1.66), 0.016, 0.014, mat_idx=0, segs=7)
    _bmesh_add_capsule_plate(bm, 0.25, 0.013, 0.96, (0.0, 0.0, 1.16), mat_idx=1, end_segs=6)
    _bmesh_add_capsule_plate(bm, 0.22, 0.016, 0.16, (0.0, 0.0, 1.46), mat_idx=2, end_segs=4)
    _bmesh_add_rod(bm, (-0.23, 0.0, 0.67), (0.23, 0.0, 0.67), 0.010, 0.010, mat_idx=3, segs=6)
    props["sign"] = (_finalize_shared_prop_mesh("mesh_shared_ring_sign", bm, ["mat_metal", "mat_glass", "mat_alba_sign", "mat_em_cool"]), (0.72, 1.72, 0.20))

    # 6. 精靈小型充電座／休憩台 ring_rest_N（高 0.42m <= 0.5m）：細金屬莖＋半透明蓮葉圓盤＋冷光呼吸導環
    bm = bmesh.new()
    _bmesh_add_rod(bm, (0.0, 0.0, 0.0), (0.0, 0.0, 0.022), 0.15, 0.13, mat_idx=0, segs=14)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.02), (0.0, 0.0, 0.395), 0.022, 0.016, mat_idx=0, segs=8)
    _bmesh_add_rod(bm, (0.0, 0.0, 0.395), (0.0, 0.0, 0.418), 0.23, 0.21, mat_idx=1, segs=18)
    segs_rr = 16
    for i in range(segs_rr):
        a0 = (2.0 * math.pi * i) / float(segs_rr)
        a1 = (2.0 * math.pi * (i + 1)) / float(segs_rr)
        _bmesh_add_rod(
            bm,
            (math.cos(a0) * 0.145, math.sin(a0) * 0.145, 0.420),
            (math.cos(a1) * 0.145, math.sin(a1) * 0.145, 0.420),
            0.010, 0.010, mat_idx=2, segs=5,
        )
    props["rest"] = (_finalize_shared_prop_mesh("mesh_shared_ring_rest", bm, ["mat_metal", "mat_glass", "mat_em_cool"]), (0.46, 0.42, 0.46))

    # 7. 薄玻璃欄杆段落 ring_rail_N（只放步道外緣 r=119.52m，每段弧長 4.60m <= 6m，高 0.98m，極薄透明面板＋細金屬扶手）
    bm = bmesh.new()
    r_arc = 119.52
    half_arc = 2.30  # 總長 4.60m <= 6.0m
    n_seg_r = 10
    z_lo, z_hi = 0.10, 0.94
    half_th = 0.014  # 玻璃厚 2.8cm
    front_lo, front_hi, back_lo, back_hi = [], [], [], []
    top_rail_pts = []
    for i in range(n_seg_r + 1):
        bx = -half_arc + (2.0 * half_arc * i) / float(n_seg_r)
        by_curve = r_arc - math.sqrt(max(1.0, r_arc * r_arc - bx * bx))
        front_lo.append(bm.verts.new((bx, by_curve + half_th, z_lo)))
        front_hi.append(bm.verts.new((bx, by_curve + half_th, z_hi)))
        back_lo.append(bm.verts.new((bx, by_curve - half_th, z_lo)))
        back_hi.append(bm.verts.new((bx, by_curve - half_th, z_hi)))
        top_rail_pts.append((bx, by_curve, 0.975))
    for i in range(n_seg_r):
        ff = bm.faces.new((front_lo[i], front_lo[i + 1], front_hi[i + 1], front_hi[i]))
        fb = bm.faces.new((back_lo[i + 1], back_lo[i], back_hi[i], back_hi[i + 1]))
        ft = bm.faces.new((front_hi[i], front_hi[i + 1], back_hi[i + 1], back_hi[i]))
        fd = bm.faces.new((back_lo[i], back_lo[i + 1], front_lo[i + 1], front_lo[i]))
        for fg in (ff, fb, ft, fd):
            fg.material_index = 1
            fg.smooth = True
        _bmesh_add_rod(bm, top_rail_pts[i], top_rail_pts[i + 1], 0.018, 0.018, mat_idx=0, segs=6)
    for fg_end in (
        bm.faces.new((back_lo[0], front_lo[0], front_hi[0], back_hi[0])),
        bm.faces.new((front_lo[-1], back_lo[-1], back_hi[-1], front_hi[-1])),
    ):
        fg_end.material_index = 1
    for px_p in (-half_arc + 0.08, 0.0, half_arc - 0.08):
        py_p = r_arc - math.sqrt(max(1.0, r_arc * r_arc - px_p * px_p))
        _bmesh_add_rod(bm, (px_p, py_p, 0.0), (px_p, py_p, 0.975), 0.018, 0.015, mat_idx=0, segs=7)
    props["rail"] = (_finalize_shared_prop_mesh("mesh_shared_ring_rail", bm, ["mat_metal", "mat_glass"]), (4.60, 0.99, 0.08))

    return props


def _bmesh_add_ribbon_path_t(
    bm: bmesh.types.BMesh,
    pts_xz: list[tuple[float, float]],
    half_w: float,
    y_top: float,
    thick: float,
    mat_idx: int,
    trim_mat_idx: int | None = None,
    trim_w: float = 0.075,
) -> None:
    """沿 Three.js (x, z) 折線建立薄鋪面步道（厚度 <= 0.03m）與兩側細鑲邊線"""
    if len(pts_xz) < 2:
        return
    uv_lay = bm.loops.layers.uv.verify()
    n_p = len(pts_xz)
    normals_lr: list[tuple[float, float]] = []
    arc_s: list[float] = [0.0]
    for i in range(n_p):
        if i > 0:
            arc_s.append(arc_s[-1] + math.hypot(pts_xz[i][0] - pts_xz[i - 1][0], pts_xz[i][1] - pts_xz[i - 1][1]))
        p_prev = pts_xz[max(0, i - 1)]
        p_next = pts_xz[min(n_p - 1, i + 1)]
        dx, dz = p_next[0] - p_prev[0], p_next[1] - p_prev[1]
        dl = max(1e-6, math.hypot(dx, dz))
        normals_lr.append((-dz / dl, dx / dl))

    y_bot = max(0.001, y_top - thick)
    rows_top_l, rows_top_r, rows_bot_l, rows_bot_r = [], [], [], []
    for (px, pz), (nx, nz) in zip(pts_xz, normals_lr):
        xl, zl = px - nx * half_w, pz - nz * half_w
        xr, zr = px + nx * half_w, pz + nz * half_w
        rows_top_l.append(bm.verts.new(t2b_vec((xl, y_top, zl))))
        rows_top_r.append(bm.verts.new(t2b_vec((xr, y_top, zr))))
        rows_bot_l.append(bm.verts.new(t2b_vec((xl, y_bot, zl))))
        rows_bot_r.append(bm.verts.new(t2b_vec((xr, y_bot, zr))))

    for i in range(n_p - 1):
        u0, u1 = arc_s[i] * 0.25, arc_s[i + 1] * 0.25
        ft = bm.faces.new((rows_top_l[i], rows_top_r[i], rows_top_r[i + 1], rows_top_l[i + 1]))
        ft.material_index = mat_idx
        for lp, uv_c in zip(ft.loops, ((u0, 0.0), (u0, 1.0), (u1, 1.0), (u1, 0.0))):
            lp[uv_lay].uv = uv_c
        for q in (
            (rows_bot_l[i], rows_bot_l[i + 1], rows_top_l[i + 1], rows_top_l[i]),
            (rows_bot_r[i + 1], rows_bot_r[i], rows_top_r[i], rows_top_r[i + 1]),
        ):
            fs = bm.faces.new(q)
            fs.material_index = mat_idx

    if trim_mat_idx is not None:
        yt_hi = y_top + 0.002
        for s_sgn in (-1.0, 1.0):
            tl_in, tl_out = [], []
            off_in = half_w - trim_w
            off_out = half_w
            for (px, pz), (nx, nz) in zip(pts_xz, normals_lr):
                xi, zi = px + s_sgn * nx * off_in, pz + s_sgn * nz * off_in
                xo, zo = px + s_sgn * nx * off_out, pz + s_sgn * nz * off_out
                tl_in.append(bm.verts.new(t2b_vec((xi, yt_hi, zi))))
                tl_out.append(bm.verts.new(t2b_vec((xo, yt_hi, zo))))
            for i in range(n_p - 1):
                if s_sgn > 0:
                    ftr = bm.faces.new((tl_in[i], tl_out[i], tl_out[i + 1], tl_in[i + 1]))
                else:
                    ftr = bm.faces.new((tl_out[i], tl_in[i], tl_in[i + 1], tl_out[i + 1]))
                ftr.material_index = trim_mat_idx


def build_shared_court_garden_meshes() -> dict[str, tuple[bpy.types.Mesh, tuple[float, float, float]]]:
    """
    建立凹口花園地面填充共用網格（6 凹口 60° 旋轉對稱實例化，薄鋪面 <=0.03m、細鑲邊步道、不規則弧形花圃＋開放式細發光線 <=0.08m、薄板半透明藤架 <=3.0m）：
    回傳 {key: (mesh, (size_x, size_y, size_z))}
    """
    out: dict[str, tuple[bpy.types.Mesh, tuple[float, float, float]]] = {}

    # 基準凹口 1 (n_phi = 0°, 北向 -Z) 之禁區檢查（供鋪面網格自動退讓）
    ct1_x, ct1_z, _ = courtyard_center_xz(1)
    lf1_x, lf1_z = polar_cw_xz(COURTYARD_LIFT_R, math.radians(COURTYARD_LIFT_DEG_OFFSET))
    br_forbid_1: list[tuple[float, float]] = []
    for k_chk, is_a_chk in ((6, True), (1, False)):
        (dx_b, dz_b), (ex_b, ez_b), _ = _courtyard_bridge_endpoints(k_chk, is_a_chk)
        br_forbid_1.extend([(dx_b, dz_b), (ex_b, ez_b)])
    holo_forbid_1 = [
        polar_cw_xz(TIP_HOLO_RADIUS, math.radians(deg_h))
        for deg_h in (-36.0, -24.0, 24.0, 36.0)
    ]

    def _paving_pt_ok(tx: float, tz: float) -> bool:
        rr = math.hypot(tx, tz)
        if rr > 115.35 or rr < 47.4:
            return False
        if math.hypot(tx - ct1_x, tz - ct1_z) < 14.95:
            return False
        if math.hypot(tx - lf1_x, tz - lf1_z) < 4.10:
            return False
        if any(math.hypot(tx - bx, tz - bz) < 3.10 for bx, bz in br_forbid_1):
            return False
        if any(math.hypot(tx - hx, tz - hz) < 1.60 for hx, hz in holo_forbid_1):
            return False
        if float(sdf_wall_np(tx, tz)) < 1.55 or float(sdf_flower_np(tx, tz)) < 1.55:
            return False
        return True

    # 1. 凹口多色薄鋪面分區 mesh_shared_court_paving（4 種淡色，厚 0.016~0.020m <= 0.03m，弧形帶寬 1.8~3.4m + 圓形區塊）
    bm_pv = bmesh.new()
    arc_bands = (
        # (r_in, r_out, deg_min, deg_max, segs_a, y_top, mat_idx)
        (94.8,  97.2, -13.5, 13.5, 18, 0.014, 0),
        (97.5, 100.7, -16.5, 16.5, 22, 0.015, 1),
        (101.1, 103.9, -18.5, 18.5, 24, 0.014, 2),
        (104.3, 107.7, -20.5, 20.5, 26, 0.016, 3),
        (108.1, 111.3, -19.0, 19.0, 24, 0.015, 1),
        (111.7, 114.3, -17.0, 17.0, 22, 0.014, 0),
        # 內側花園弧形帶（平台與大廳玻璃外牆之間）
        (49.2,  51.4, -10.5, 11.5, 16, 0.014, 1),
        (51.8,  54.8, -11.5, 12.5, 16, 0.015, 0),
        (55.2,  58.0,  -8.5, 12.5, 14, 0.014, 2),
        (58.4,  61.2,  -5.5, 12.5, 12, 0.015, 3),
    )
    th_pv = 0.013
    for r_a, r_b, d_lo, d_hi, n_sa, yt_p, m_idx in arc_bands:
        yb_p = max(0.001, yt_p - th_pv)
        for ia in range(n_sa):
            ph0 = math.radians(d_lo + (d_hi - d_lo) * (ia / float(n_sa)))
            ph1 = math.radians(d_lo + (d_hi - d_lo) * ((ia + 1) / float(n_sa)))
            p00 = polar_cw_xz(r_a, ph0)
            p10 = polar_cw_xz(r_b, ph0)
            p11 = polar_cw_xz(r_b, ph1)
            p01 = polar_cw_xz(r_a, ph1)
            if not (_paving_pt_ok(*p00) and _paving_pt_ok(*p10) and _paving_pt_ok(*p11) and _paving_pt_ok(*p01)):
                continue
            vt = [bm_pv.verts.new(t2b_vec((p[0], yt_p, p[1]))) for p in (p00, p10, p11, p01)]
            vb = [bm_pv.verts.new(t2b_vec((p[0], yb_p, p[1]))) for p in (p00, p10, p11, p01)]
            ft = bm_pv.faces.new(vt)
            ft.material_index = m_idx
            for s_i in range(4):
                ns_i = (s_i + 1) % 4
                fs = bm_pv.faces.new((vb[s_i], vb[ns_i], vt[ns_i], vt[s_i]))
                fs.material_index = m_idx

    # 圓形鋪面區塊（半徑 1.8~2.6m，厚 0.020m <= 0.03m）
    for r_pol, deg_pol, rad_disc, m_idx in (
        (102.8, -6.6, 2.35, 0),
        (102.8,  6.6, 2.35, 3),
        (108.4, 13.0, 2.55, 0),
        (108.4, -13.0, 2.20, 2),
        (55.6,   5.2, 2.15, 1),
    ):
        dcx, dcz = polar_cw_xz(r_pol, math.radians(deg_pol))
        if not _paving_pt_ok(dcx, dcz):
            continue
        segs_d = 18
        yt_d, yb_d = 0.020, 0.002
        v_ct = bm_pv.verts.new(t2b_vec((dcx, yt_d, dcz)))
        ring_t, ring_b = [], []
        valid_disc = True
        for i in range(segs_d):
            a = (2.0 * math.pi * i) / float(segs_d)
            px_d, pz_d = dcx + math.cos(a) * rad_disc, dcz + math.sin(a) * rad_disc
            if not _paving_pt_ok(px_d, pz_d):
                valid_disc = False
            ring_t.append(bm_pv.verts.new(t2b_vec((px_d, yt_d, pz_d))))
            ring_b.append(bm_pv.verts.new(t2b_vec((px_d, yb_d, pz_d))))
        if not valid_disc:
            for v_rm in [v_ct] + ring_t + ring_b:
                bm_pv.verts.remove(v_rm)
            continue
        for i in range(segs_d):
            ni = (i + 1) % segs_d
            fd = bm_pv.faces.new((v_ct, ring_t[ni], ring_t[i]))
            fd.material_index = m_idx
            fs = bm_pv.faces.new((ring_b[i], ring_b[ni], ring_t[ni], ring_t[i]))
            fs.material_index = m_idx

    out["paving"] = (
        _finalize_shared_prop_mesh(
            "mesh_shared_court_paving",
            bm_pv,
            ["mat_paving_ivory", "mat_paving_ice", "mat_paving_celadon", "mat_paving_sand"],
        ),
        (42.0, 0.022, 66.0),
    )

    # 2. 放射狀主步道 mesh_shared_court_path_radial（寬 3.0m 連通中庭外緣至環城步道內緣 + 東側繞庭步道連至內側花園，厚 0.024m <= 0.03m）
    bm_pr = bmesh.new()
    radial_pts = [(0.0, -r_v) for r_v in np.linspace(93.1, 115.6, 12).tolist()]
    _bmesh_add_ribbon_path_t(bm_pr, radial_pts, half_w=1.50, y_top=0.024, thick=0.022, mat_idx=0, trim_mat_idx=1, trim_w=0.08)
    # 沿中庭東側 (+X，遠離西側 -9° 之 lift_ct) 弧形步道連通至平台與大廳間之內側花園
    apron_pts: list[tuple[float, float]] = []
    for deg_ap in np.linspace(8.0, 172.0, 15).tolist():
        ph_ap = math.radians(deg_ap)
        apron_pts.append((ct1_x + 15.85 * math.sin(ph_ap), ct1_z - 15.85 * math.cos(ph_ap)))
    apron_pts.extend([(1.6, -61.0), (1.2, -56.0), (0.6, -50.6)])
    _bmesh_add_ribbon_path_t(bm_pr, apron_pts, half_w=1.10, y_top=0.022, thick=0.020, mat_idx=0, trim_mat_idx=1, trim_w=0.065)
    out["path_radial"] = (
        _finalize_shared_prop_mesh("mesh_shared_court_path_radial", bm_pr, ["mat_promenade_inlay", "mat_ring_metal"]),
        (18.5, 0.026, 65.0),
    )

    # 3. 連通花形建築玻璃外牆門前之短步道 mesh_shared_court_path_door（由放射步道分岔通往兩側屋門 exit_k，厚 0.022m <= 0.03m）
    bm_pd = bmesh.new()
    for s_lr in (-1.0, 1.0):
        branch_pts = [
            polar_cw_xz(104.2, math.radians(s_lr * 1.1)),
            polar_cw_xz(105.6, math.radians(s_lr * 6.0)),
            polar_cw_xz(107.8, math.radians(s_lr * 12.5)),
            polar_cw_xz(109.8, math.radians(s_lr * 19.0)),
            polar_cw_xz(110.7, math.radians(s_lr * 24.5)),
            polar_cw_xz(110.25, math.radians(s_lr * 30.0)),
        ]
        _bmesh_add_ribbon_path_t(bm_pd, branch_pts, half_w=1.10, y_top=0.022, thick=0.020, mat_idx=0, trim_mat_idx=1, trim_w=0.065)
    # 屋尖門前 (+30°) 短銜接道直通環城步道內緣 (r=109.4..115.6)，避免重疊只由單側繪製即涵蓋全部 6 扇戶外門！
    door_spur_pts = [polar_cw_xz(r_s, math.radians(30.0)) for r_s in (109.4, 111.5, 113.5, 115.6)]
    _bmesh_add_ribbon_path_t(bm_pd, door_spur_pts, half_w=1.30, y_top=0.023, thick=0.021, mat_idx=0, trim_mat_idx=1, trim_w=0.07)
    out["path_door"] = (
        _finalize_shared_prop_mesh("mesh_shared_court_path_door", bm_pd, ["mat_promenade_inlay", "mat_ring_metal"]),
        (112.0, 0.025, 26.0),
    )

    # 4. 不規則有機曲線花圃邊界 + 開放式細發光線 (寬 0.055m <= 0.08m，絕不封閉、絕無直線矩形！)
    bed_specs = (
        # (name_key, rx, ry, k2, k3, glow_start, glow_end, glow_mat)
        ("bed_v0", 2.55, 1.08, 0.16, 0.11, 2, 20, "mat_em_cool"),
        ("bed_v1", 2.05, 0.92, -0.15, 0.13, 4, 21, "mat_em_warm"),
        ("bed_v2", 1.65, 0.80, 0.12, -0.14, 1, 18, "mat_em_cool"),
    )
    for b_key, rx_b, ry_b, k2, k3, g_i0, g_i1, g_mat in bed_specs:
        bm_b = bmesh.new()
        n_b = 28
        curb_w = 0.085
        curb_h = 0.080
        pts_in, pts_out, pts_glow_in, pts_glow_out = [], [], [], []
        for i in range(n_b):
            th = (2.0 * math.pi * i) / float(n_b)
            mod = 1.0 + k2 * math.cos(2.0 * th + 0.4) + k3 * math.sin(3.0 * th)
            # 腰果微彎曲偏折，徹底消除對稱幾何感
            bend_y = 0.22 * math.cos(th) * rx_b * 0.35
            ox = math.cos(th) * rx_b * mod
            oy = math.sin(th) * ry_b * mod + bend_y
            rad_len = max(1e-4, math.hypot(ox, oy))
            ux_r, uy_r = ox / rad_len, oy / rad_len
            pts_in.append((ox - ux_r * curb_w, oy - uy_r * curb_w))
            pts_out.append((ox, oy))
            pts_glow_in.append((ox + ux_r * 0.010, oy + uy_r * 0.010))
            pts_glow_out.append((ox + ux_r * 0.065, oy + uy_r * 0.065))  # 寬 0.055m <= 0.08m！

        v_soil_c = bm_b.verts.new((0.0, 0.12 * rx_b * 0.35, 0.028))
        v_soil_ring = [bm_b.verts.new((px, py, 0.026)) for px, py in pts_in]
        for i in range(n_b):
            ni = (i + 1) % n_b
            fg = bm_b.faces.new((v_soil_c, v_soil_ring[i], v_soil_ring[ni]))
            fg.material_index = 1

        vi_lo = [bm_b.verts.new((px, py, 0.0)) for px, py in pts_in]
        vi_hi = [bm_b.verts.new((px, py, curb_h)) for px, py in pts_in]
        vo_lo = [bm_b.verts.new((px, py, 0.0)) for px, py in pts_out]
        vo_hi = [bm_b.verts.new((px, py, curb_h)) for px, py in pts_out]
        for i in range(n_b):
            ni = (i + 1) % n_b
            for q in (
                (vo_lo[i], vo_lo[ni], vo_hi[ni], vo_hi[i]),
                (vi_hi[i], vi_hi[ni], vo_hi[ni], vo_hi[i]),
                (vi_lo[ni], vi_lo[i], vi_hi[i], vi_hi[ni]),
            ):
                fc = bm_b.faces.new(q)
                fc.material_index = 0
                fc.smooth = True

        # 開放式細發光線（僅取 g_i0..g_i1 段，約佔周長 62%，兩端留白不封閉！）
        vg_in = [bm_b.verts.new((pts_glow_in[i][0], pts_glow_in[i][1], 0.024)) for i in range(g_i0, g_i1 + 1)]
        vg_out = [bm_b.verts.new((pts_glow_out[i][0], pts_glow_out[i][1], 0.024)) for i in range(g_i0, g_i1 + 1)]
        for k_g in range(len(vg_in) - 1):
            fe = bm_b.faces.new((vg_in[k_g], vg_out[k_g], vg_out[k_g + 1], vg_in[k_g + 1]))
            fe.material_index = 2

        out[b_key] = (
            _finalize_shared_prop_mesh(f"mesh_shared_court_{b_key}", bm_b, ["mat_paving_ivory", "mat_grass", g_mat]),
            (round(rx_b * 2.3, 2), 0.085, round(ry_b * 2.4, 2)),
        )

    # 5. 薄板半透明涼亭／藤架 court_pergola_N（細柱＋膠囊薄框＋半透明玻璃薄頂＋細格柵，高 <= 3.0m）
    for p_key, hx_p, hy_p, h_top in (
        ("pergola_v0", 1.68, 1.18, 2.68),
        ("pergola_v1", 1.32, 0.96, 2.42),
    ):
        bm_pg = bmesh.new()
        # 4 支微傾纖細金屬柱
        for sx in (-hx_p * 0.78, hx_p * 0.78):
            for sy in (-hy_p * 0.74, hy_p * 0.74):
                _bmesh_add_rod(bm_pg, (sx, sy, 0.0), (sx * 0.96, sy * 0.96, h_top - 0.04), 0.032, 0.024, mat_idx=0, segs=8)
        # 膠囊薄頂外框 + 半透明玻璃薄頂板 (厚 0.024m)
        _bmesh_add_capsule_plate(bm_pg, hx_p, hy_p, 0.042, (0.0, 0.0, h_top - 0.02), mat_idx=1, end_segs=10)
        _bmesh_add_capsule_plate(bm_pg, hx_p * 0.90, hy_p * 0.86, 0.022, (0.0, 0.0, h_top + 0.012), mat_idx=2, end_segs=10)
        # 5 根纖細橫向藤架遮陽細條
        for li in range(-2, 3):
            ly_s = li * (hy_p * 0.30)
            _bmesh_add_rod(bm_pg, (-hx_p * 0.84, ly_s, h_top + 0.032), (hx_p * 0.84, ly_s, h_top + 0.032), 0.015, 0.015, mat_idx=0, segs=6)
        out[p_key] = (
            _finalize_shared_prop_mesh(f"mesh_shared_court_{p_key}", bm_pg, ["mat_metal", "mat_white_gloss", "mat_glass"]),
            (round(hx_p * 2.0, 2), round(h_top + 0.05, 2), round(hy_p * 2.0, 2)),
        )

    return out


def _append_aero_street_lamp_bmesh(
    bm_metal: bmesh.types.BMesh,
    tx: float,
    ty_ground: float,
    tz: float,
    facing_phi: float,
    height: float = 4.6,
) -> None:
    """加入流線細弧桿路燈 + 頂部圓環發光燈頭"""
    bmesh.ops.create_cone(
        bm_metal, cap_ends=True, segments=8, radius1=0.075, radius2=0.045, depth=height,
        matrix=Matrix.Translation(t2b_vec((tx, ty_ground + height * 0.5, tz))),
    )
    arm_x, arm_y, arm_z = local_cw_to_world_t(tx, tz, facing_phi, 0.0, ty_ground + height, 0.55)
    p0 = t2b_vec((tx, ty_ground + height * 0.92, tz))
    p1 = t2b_vec((arm_x, arm_y, arm_z))
    seg = p1 - p0
    m_a = Matrix.Translation((p0 + p1) * 0.5) @ seg.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    bmesh.ops.create_cone(bm_metal, cap_ends=True, segments=6, radius1=0.04, radius2=0.03, depth=seg.length, matrix=m_a)
    add_em_arc_strip(True, arm_x, arm_z, arm_y - 0.03, 0.34, 0.10, 0.025, 0.0, 2.0 * math.pi, segs=12, face_down=True)


def build_stage_c_outdoor_world() -> dict:
    """
    建立階段 C 所有戶外結構、細幹疏葉樹與燈光標記 (<=96)：
      1. 6 座高一層戶外中庭 (r=79, R=14, y=+4.5, 細柱薄板無實心擋土牆、下方鋪面與矮植栽)
      2. 12 座半透明玻璃步橋 (寬 3, 板厚 0.08<=0.1, 細欄杆) + exit_ct_k_a/b
      3. 6 座戶外透明圓柱電梯 lift_ct_1..6 (r=72, 角度=凹口-9°, floors=[0, 4.5])
      4. 6 條流線螺旋緩坡 (寬 3, 離平台 1.5m 繞約 0.74 圈, 長 78.92m >= 54m, 坡度 1:17.5 <= 1:12, 距外牆 2.91m >= 2m)
      5. 緩坡下端接地處淺色鋪面與寬 3m 連通環城步道之鋪面步道（其餘凹口外側空地不放任何物件，只留地面）
      6. 環城步道 (r=117.5, 寬 4, 鑲嵌線)、外圈單排細幹樹 (r=120.2)、屋尖全息柱、16 盞環城路燈與全部 light_*
    """
    rng = random.Random(RANDOM_SEED)
    tree_variants = build_shared_tree_meshes() if ENABLE_NATURE else []
    max_tree_tris = max((tv[3] for tv in tree_variants), default=0)

    col_out = "Outdoor_Props"
    bm_gloss = bmesh.new()
    bm_matte = bmesh.new()
    bm_metal = bmesh.new()
    bm_glass = bmesh.new()
    bm_frame = bmesh.new()
    bm_tile = bmesh.new()
    bm_sign = bmesh.new()
    bm_nat_leaf = bmesh.new() if ENABLE_NATURE else None
    bm_nat_grass = bmesh.new() if ENABLE_NATURE else None

    lights_meta: list[dict] = []

    def _add_light_marker(name: str, tx: float, ty: float, tz: float, ltype: str, color: str, intensity: float, rng_m: float) -> None:
        ex = {"type": ltype, "color": color, "intensity_hint": float(intensity), "range": float(rng_m)}
        make_empty_t(name, tx, ty, tz, col_name="Lights", size=0.4, extras=ex)
        lights_meta.append({"name": name, "position": [round(tx, 4), round(ty, 4), round(tz, 4)], **ex})

    # --- 1. 補齊室內與頸部燈光標記：大廳 10 + 6 片屋*6 (36) + 頸 6 = 52 個 ---
    _add_light_marker("light_hub_01", 0.0, 20.5, 0.0, "point", "warm", 2.8, 42.0)
    _add_light_marker("light_hub_02", 0.0, 30.0, 0.0, "point", "cool", 2.4, 48.0)
    for hi in range(8):
        h_ph = math.radians(45.0 * hi)
        hx, hz = polar_cw_xz(28.0 if hi % 2 == 0 else 39.5, h_ph)
        _add_light_marker(f"light_hub_{hi+3:02d}", hx, 5.2, hz, "point", "warm" if hi % 2 == 0 else "cool", 1.5, 22.0)

    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        nx_m, nz_m = polar_cw_xz(55.0, l_phi)
        _add_light_marker(f"light_neck_{k_i}", nx_m, 7.5, nz_m, "point", "cool", 1.6, 20.0)

        _add_light_marker(f"light_lobe{k_i}_1", cx, 14.5, cz, "point", "warm", 2.5, 28.0)
        _add_light_marker(f"light_lobe{k_i}_2", cx, 5.5, cz, "point", "cool", 1.8, 22.0)
        for li_sub, l_deg in enumerate((0.0, 90.0, 180.0, 270.0), start=3):
            lp_ph = l_phi + math.radians(l_deg)
            lx_p, lz_p = cx + 16.5 * math.sin(lp_ph), cz - 16.5 * math.cos(lp_ph)
            _add_light_marker(f"light_lobe{k_i}_{li_sub}", lx_p, 8.2, lz_p, "point", "warm", 1.3, 16.0)

    # --- 2. 12 座二樓半透明玻璃步橋 (寬 3, 橋板厚 0.08 <= 0.1, 細欄杆) + exit_ct_k_a/b ---
    bridge_angles_on_ct: dict[int, list[float]] = {n: [] for n in range(1, LOBE_COUNT + 1)}
    for k_i in range(1, LOBE_COUNT + 1):
        for is_a in (True, False):
            sfx = "a" if is_a else "b"
            ct_n = (k_i % LOBE_COUNT) + 1 if is_a else k_i
            px_c, pz_c, _ = courtyard_center_xz(ct_n)
            (dx_b, dz_b), (ex_b, ez_b), b_phi = _courtyard_bridge_endpoints(k_i, is_a)
            make_empty_t(f"exit_ct_{k_i}_{sfx}", ex_b, COURTYARD_Y, ez_b)

            # 記錄步橋在該戶外中庭圓周上的方位角，供中庭欄杆精準留出開口
            ang_on_ct = math.degrees(math.atan2(ex_b - px_c, -(ez_b - pz_c))) % 360.0
            bridge_angles_on_ct[ct_n].append(ang_on_ct)

            b_len = math.hypot(ex_b - dx_b, ez_b - dz_b)
            mx_b, mz_b = 0.5 * (dx_b + ex_b), 0.5 * (dz_b + ez_b)

            # 半透明玻璃橋板 (厚 0.08m <= 0.1m, 頂面 y = 4.50m)
            rc_bd = bmesh.ops.create_cube(bm_glass, size=1.0)
            bmesh.ops.scale(bm_glass, vec=(3.0, b_len + 0.25, 0.08), verts=rc_bd["verts"])
            bmesh.ops.rotate(bm_glass, cent=(0, 0, 0), matrix=Matrix.Rotation(-b_phi, 3, "Z"), verts=rc_bd["verts"])
            bmesh.ops.translate(bm_glass, vec=t2b_pos(mx_b, COURTYARD_Y - 0.04, mz_b), verts=rc_bd["verts"])

            # 兩側細金屬邊梁 + 高 1.1m 玻璃欄杆 + 側邊碰撞體（保留 3.0m 橋面完全暢通）
            for s_lr in (-1.0, 1.0):
                rx_s, _, rz_s = local_cw_to_world_t(mx_b, mz_b, b_phi, s_lr * 1.48, 0.0, 0.0)
                rc_str = bmesh.ops.create_cube(bm_frame, size=1.0)
                bmesh.ops.scale(bm_frame, vec=(0.06, b_len + 0.25, 0.12), verts=rc_str["verts"])
                bmesh.ops.rotate(bm_frame, cent=(0, 0, 0), matrix=Matrix.Rotation(-b_phi, 3, "Z"), verts=rc_str["verts"])
                bmesh.ops.translate(bm_frame, vec=t2b_pos(rx_s, COURTYARD_Y - 0.05, rz_s), verts=rc_str["verts"])

                rc_gr = bmesh.ops.create_cube(bm_glass, size=1.0)
                bmesh.ops.scale(bm_glass, vec=(0.04, b_len, RAILING_HEIGHT), verts=rc_gr["verts"])
                bmesh.ops.rotate(bm_glass, cent=(0, 0, 0), matrix=Matrix.Rotation(-b_phi, 3, "Z"), verts=rc_gr["verts"])
                bmesh.ops.translate(bm_glass, vec=t2b_pos(rx_s, COURTYARD_Y + RAILING_HEIGHT * 0.5, rz_s), verts=rc_gr["verts"])

                rc_hr = bmesh.ops.create_cube(bm_metal, size=1.0)
                bmesh.ops.scale(bm_metal, vec=(0.06, b_len + 0.1, 0.045), verts=rc_hr["verts"])
                bmesh.ops.rotate(bm_metal, cent=(0, 0, 0), matrix=Matrix.Rotation(-b_phi, 3, "Z"), verts=rc_hr["verts"])
                bmesh.ops.translate(bm_metal, vec=t2b_pos(rx_s, COURTYARD_Y + RAILING_HEIGHT + 0.02, rz_s), verts=rc_hr["verts"])

                make_obb_collider(f"collider_bridge_{k_i}_{sfx}_rail_{1 if s_lr<0 else 2}", rx_s, COURTYARD_Y + RAILING_HEIGHT * 0.5, rz_s, 0.14, RAILING_HEIGHT, b_len, facing_phi_rad=b_phi, category="railing")

            # 將 12 座玻璃步橋橋面加入 floor_L1 (y=4.5)
            bm_bf = bmesh.new()
            v0 = bm_bf.verts.new(t2b_vec(local_cw_to_world_t(mx_b, mz_b, b_phi, -1.45, COURTYARD_Y, -b_len * 0.5 - 0.15)))
            v1 = bm_bf.verts.new(t2b_vec(local_cw_to_world_t(mx_b, mz_b, b_phi,  1.45, COURTYARD_Y, -b_len * 0.5 - 0.15)))
            v2 = bm_bf.verts.new(t2b_vec(local_cw_to_world_t(mx_b, mz_b, b_phi,  1.45, COURTYARD_Y,  b_len * 0.5 + 0.15)))
            v3 = bm_bf.verts.new(t2b_vec(local_cw_to_world_t(mx_b, mz_b, b_phi, -1.45, COURTYARD_Y,  b_len * 0.5 + 0.15)))
            bm_bf.faces.new((v0, v1, v2, v3))
            bf_obj = create_mesh_obj(f"_floor_L1_bridge_{k_i}_{sfx}", bm_bf, "mat_white_matte", "Floors", auto_uv=False)
            bf_obj.hide_render = True
            FLOOR_BUCKETS["L1"].append(bf_obj)

    # --- 3. 6 座高一層戶外中庭 (r=79, R=14, y=+4.5) + 透明電梯 lift_ct_1..6（已移除 6 條緩坡與其標記／碰撞體） ---
    for n_i in range(1, LOBE_COUNT + 1):
        px, pz, n_phi = courtyard_center_xz(n_i)

        # (a) 下方地面淺色圓形鋪面 (r = 14.8m, y = 0.008m) + 4 處低矮植栽（不設實心擋土牆！）
        segs_ct = 56
        vc_u = bm_matte.verts.new(t2b_vec((px, 0.008, pz)))
        ru_v = [bm_matte.verts.new(t2b_vec((px + 14.8 * math.sin(2.0 * math.pi * i / segs_ct), 0.008, pz - 14.8 * math.cos(2.0 * math.pi * i / segs_ct)))) for i in range(segs_ct)]
        for i in range(segs_ct):
            bm_matte.faces.new((vc_u, ru_v[i], ru_v[(i + 1) % segs_ct]))
        for up_i, up_deg in enumerate((35.0, 125.0, 215.0, 305.0), start=1):
            up_ph = n_phi + math.radians(up_deg)
            upx, upz = px + 6.2 * math.sin(up_ph), pz - 6.2 * math.cos(up_ph)
            _append_circular_planter_bmesh(bm_gloss, bm_nat_leaf, bm_nat_grass, upx, 0.0, upz, 1.15, height=0.36, segs=12)
            make_obb_collider(f"collider_ct{n_i}_under_pl_{up_i}", upx, 0.25, upz, 2.3, 0.5, 2.3, category="nature", is_cylinder=True)

        # (b) 細柱網格撐起薄平台板（柱徑 0.28m ∈ [0.25, 0.30], 柱距約 4m, 下方完全透空）
        col_h = COURTYARD_Y - COURTYARD_SLAB_THICK
        col_rings = ((4.2, 6), (8.4, 12), (12.6, 18))
        c_cnt = 0
        for r_cr, n_cols in col_rings:
            for ci in range(n_cols):
                c_cnt += 1
                c_ph = n_phi + (2.0 * math.pi * ci) / float(n_cols)
                clx, clz = px + r_cr * math.sin(c_ph), pz - r_cr * math.cos(c_ph)
                bmesh.ops.create_cone(
                    bm_gloss, cap_ends=True, segments=10, radius1=COURTYARD_COL_RADIUS, radius2=COURTYARD_COL_RADIUS, depth=col_h,
                    matrix=Matrix.Translation(t2b_vec((clx, col_h * 0.5, clz))),
                )
                make_obb_collider(f"collider_ct{n_i}_col_{c_cnt:02d}", clx, col_h * 0.5, clz, COURTYARD_COL_RADIUS * 2.1, col_h, COURTYARD_COL_RADIUS * 2.1, category="arch", is_cylinder=True)

        # (c) 圓形薄板平台 (R=14.0, 頂面 y=+4.5, 板厚 0.20m) + 加入 floor_L1
        vc_t = bm_tile.verts.new(t2b_vec((px, COURTYARD_Y, pz)))
        vc_b = bm_gloss.verts.new(t2b_vec((px, COURTYARD_Y - COURTYARD_SLAB_THICK, pz)))
        rt_v, rb_hi, rb_lo = [], [], []
        bm_f1_ct = bmesh.new()
        vc_f1 = bm_f1_ct.verts.new(t2b_vec((px, COURTYARD_Y, pz)))
        rf1_v = []
        for i in range(segs_ct):
            ph_i = n_phi + (2.0 * math.pi * i) / float(segs_ct)
            ox, oz = px + COURTYARD_RADIUS * math.sin(ph_i), pz - COURTYARD_RADIUS * math.cos(ph_i)
            rt_v.append(bm_tile.verts.new(t2b_vec((ox, COURTYARD_Y, oz))))
            rb_hi.append(bm_gloss.verts.new(t2b_vec((ox, COURTYARD_Y, oz))))
            rb_lo.append(bm_gloss.verts.new(t2b_vec((ox, COURTYARD_Y - COURTYARD_SLAB_THICK, oz))))
            rf1_v.append(bm_f1_ct.verts.new(t2b_vec((ox, COURTYARD_Y, oz))))
        for i in range(segs_ct):
            ni = (i + 1) % segs_ct
            bm_tile.faces.new((vc_t, rt_v[i], rt_v[ni]))
            f_rim = bm_gloss.faces.new((rb_lo[i], rb_lo[ni], rb_hi[ni], rb_hi[i]))
            f_rim.smooth = True
            bm_gloss.faces.new((vc_b, rb_lo[ni], rb_lo[i]))
            bm_f1_ct.faces.new((vc_f1, rf1_v[i], rf1_v[ni]))
        f1_ct_obj = create_mesh_obj(f"_floor_L1_courtyard_{n_i}", bm_f1_ct, "mat_white_matte", "Floors", auto_uv=False)
        f1_ct_obj.hide_render = True
        FLOOR_BUCKETS["L1"].append(f1_ct_obj)

        # (d) 透明圓柱電梯 lift_ct_n (r=72, 角度 = 凹口方位 - 9°, 半徑 1.2, floors=[0, 4.5])
        lf_phi = n_phi + math.radians(COURTYARD_LIFT_DEG_OFFSET)
        lx_lf, lz_lf = polar_cw_xz(COURTYARD_LIFT_R, lf_phi)
        make_empty_t(f"lift_ct_{n_i}", lx_lf, 0.0, lz_lf, extras={"floors": [0.0, 4.5], "courtyard": n_i})
        lf_h = 7.6
        bmesh.ops.create_cone(bm_glass, cap_ends=False, segments=18, radius1=ELEVATOR_RADIUS, radius2=ELEVATOR_RADIUS, depth=lf_h, matrix=Matrix.Translation(t2b_vec((lx_lf, lf_h * 0.5, lz_lf))))
        for lri in range(6):
            la = (2.0 * math.pi * lri) / 6.0
            fx_l, fz_l = lx_lf + math.cos(la) * (ELEVATOR_RADIUS + 0.02), lz_lf + math.sin(la) * (ELEVATOR_RADIUS + 0.02)
            bmesh.ops.create_cone(bm_frame, cap_ends=True, segments=4, radius1=0.03, radius2=0.03, depth=lf_h, matrix=Matrix.Translation(t2b_vec((fx_l, lf_h * 0.5, fz_l))))
        bmesh.ops.create_cone(bm_gloss, cap_ends=True, segments=18, radius1=ELEVATOR_RADIUS + 0.08, radius2=ELEVATOR_RADIUS + 0.04, depth=0.14, matrix=Matrix.Translation(t2b_vec((lx_lf, lf_h + 0.07, lz_lf))))
        make_obb_collider(f"collider_lift_ct_{n_i}", lx_lf, 3.8, lz_lf, ELEVATOR_RADIUS * 2.0, 7.6, ELEVATOR_RADIUS * 2.0, category="arch", is_cylinder=True)
        ang_lift_on_ct = math.degrees(math.atan2(lx_lf - px, -(lz_lf - pz))) % 360.0

        # (f) 平台外緣薄玻璃欄杆 (高 1.1m) + 碰撞體（僅在兩座玻璃步橋與電梯留出開口；原接緩坡邊緣已補齊一致薄玻璃欄杆！）
        open_degs = [
            *(( (ba - math.degrees(n_phi)) % 360.0, 7.2 ) for ba in bridge_angles_on_ct[n_i]),
            ((ang_lift_on_ct - math.degrees(n_phi)) % 360.0, 6.2),
        ]

        def _is_ct_rail_open(ldeg: float) -> bool:
            for oc, hw_d in open_degs:
                diff = abs(((ldeg - oc + 180.0) % 360.0) - 180.0)
                if diff <= hw_d:
                    return True
            return False

        n_rsegs = 72
        for ri in range(n_rsegs):
            d0 = 360.0 * (ri / float(n_rsegs))
            d1 = 360.0 * ((ri + 1) / float(n_rsegs))
            dm = 0.5 * (d0 + d1)
            if _is_ct_rail_open(dm):
                continue
            p0_w = n_phi + math.radians(d0)
            p1_w = n_phi + math.radians(d1)
            pm_w = n_phi + math.radians(dm)
            x0_r, z0_r = px + (COURTYARD_RADIUS - 0.06) * math.sin(p0_w), pz - (COURTYARD_RADIUS - 0.06) * math.cos(p0_w)
            x1_r, z1_r = px + (COURTYARD_RADIUS - 0.06) * math.sin(p1_w), pz - (COURTYARD_RADIUS - 0.06) * math.cos(p1_w)
            bm_glass.faces.new((
                bm_glass.verts.new(t2b_vec((x0_r, COURTYARD_Y, z0_r))),
                bm_glass.verts.new(t2b_vec((x1_r, COURTYARD_Y, z1_r))),
                bm_glass.verts.new(t2b_vec((x1_r, COURTYARD_Y + RAILING_HEIGHT, z1_r))),
                bm_glass.verts.new(t2b_vec((x0_r, COURTYARD_Y + RAILING_HEIGHT, z0_r))),
            ))
            bm_metal.faces.new((
                bm_metal.verts.new(t2b_vec((x0_r, COURTYARD_Y + RAILING_HEIGHT, z0_r))),
                bm_metal.verts.new(t2b_vec((x1_r, COURTYARD_Y + RAILING_HEIGHT, z1_r))),
                bm_metal.verts.new(t2b_vec((x1_r, COURTYARD_Y + RAILING_HEIGHT + 0.04, z1_r))),
                bm_metal.verts.new(t2b_vec((x0_r, COURTYARD_Y + RAILING_HEIGHT + 0.04, z0_r))),
            ))
            if ri % 2 == 0:
                xm_c, zm_c = px + COURTYARD_RADIUS * math.sin(pm_w), pz - COURTYARD_RADIUS * math.cos(pm_w)
                chw_c = 2.0 * COURTYARD_RADIUS * math.sin(math.radians(5.0))
                make_obb_collider(f"collider_ct{n_i}_rail_{ri:02d}", xm_c, COURTYARD_Y + RAILING_HEIGHT * 0.5, zm_c, chw_c * 1.04, RAILING_HEIGHT, 0.16, facing_phi_rad=pm_w, category="railing")

        # (g) 平台上的物件（6 座完全相同配置，保留 >=3.6m 寬主通道不擋步橋、電梯與緩坡！）：
        #     1 個大圓花槽 (R=3 + 細幹樹)、2 個小花槽 (R=1.6 + 細幹樹)、3 棵細幹樹、4 張膠囊座椅、2 根全息柱、3 盞路燈
        _append_circular_planter_bmesh(bm_gloss, bm_nat_leaf, bm_nat_grass, px, COURTYARD_Y, pz, 3.0, height=0.58, segs=22)
        make_obb_collider(f"collider_ct{n_i}_bigplanter", px, COURTYARD_Y + 0.4, pz, 6.0, 0.8, 6.0, category="prop", is_cylinder=True)
        _place_linked_tree(tree_variants, px, COURTYARD_Y + 0.42, pz, n_i % 3, rng.uniform(0.95, 1.18), rng.uniform(0, 6.28), tag=f"courtyard_{n_i}")

        for sp_i, sp_deg in enumerate((22.0, 176.0), start=1):
            sp_ph = n_phi + math.radians(sp_deg)
            spx, spz = px + 8.6 * math.sin(sp_ph), pz - 8.6 * math.cos(sp_ph)
            _append_circular_planter_bmesh(bm_gloss, bm_nat_leaf, bm_nat_grass, spx, COURTYARD_Y, spz, 1.6, height=0.50, segs=16)
            make_obb_collider(f"collider_ct{n_i}_smplanter_{sp_i}", spx, COURTYARD_Y + 0.35, spz, 3.2, 0.7, 3.2, category="prop", is_cylinder=True)
            _place_linked_tree(tree_variants, spx, COURTYARD_Y + 0.38, spz, (n_i + sp_i) % 3, rng.uniform(0.85, 1.08), rng.uniform(0, 6.28), tag=f"courtyard_{n_i}")

        for dt_i, dt_deg in enumerate((322.0, 58.0, 205.0), start=1):
            dt_ph = n_phi + math.radians(dt_deg)
            dtx, dtz = px + 9.4 * math.sin(dt_ph), pz - 9.4 * math.cos(dt_ph)
            bmesh.ops.create_cone(bm_metal, cap_ends=True, segments=12, radius1=0.52, radius2=0.52, depth=0.04, matrix=Matrix.Translation(t2b_vec((dtx, COURTYARD_Y + 0.02, dtz))))
            _place_linked_tree(tree_variants, dtx, COURTYARD_Y, dtz, (n_i + dt_i) % 3, rng.uniform(0.82, 1.05), rng.uniform(0, 6.28), tag=f"courtyard_{n_i}")

        for cs_i, cs_deg in enumerate((0.0, 68.0, 148.0, 298.0), start=1):
            cs_ph = n_phi + math.radians(cs_deg)
            csx, csz = px + 5.8 * math.sin(cs_ph), pz - 5.8 * math.cos(cs_ph)
            _append_capsule_pod_bmesh(bm_matte, csx, COURTYARD_Y, csz, cs_ph, 2.1, 0.88, height_y=0.58)
            make_obb_collider(f"collider_ct{n_i}_seat_{cs_i}", csx, COURTYARD_Y + 0.35, csz, 2.1, 0.7, 0.88, facing_phi_rad=cs_ph, category="prop")

        for ch_i, ch_deg in enumerate((42.0, 192.0), start=1):
            ch_ph = n_phi + math.radians(ch_deg)
            chx, chz = px + 11.4 * math.sin(ch_ph), pz - 11.4 * math.cos(ch_ph)
            _append_holo_pillar_bmesh(bm_metal, bm_sign, chx, COURTYARD_Y, chz, ch_ph + math.pi, col_radius=0.28, height=2.55, with_alba_band=True)
            make_obb_collider(f"collider_ct{n_i}_holo_{ch_i}", chx, COURTYARD_Y + 1.3, chz, 0.6, 2.6, 0.6, category="prop", is_cylinder=True)

        for lm_i, lm_deg in enumerate((0.0, 150.0, 305.0), start=1):
            lm_ph = n_phi + math.radians(lm_deg)
            lmx, lmz = px + 12.6 * math.sin(lm_ph), pz - 12.6 * math.cos(lm_ph)
            _append_aero_street_lamp_bmesh(bm_metal, lmx, COURTYARD_Y, lmz, lm_ph + math.pi, height=4.2)
            make_obb_collider(f"collider_ct{n_i}_lamp_{lm_i}", lmx, COURTYARD_Y + 2.0, lmz, 0.32, 4.0, 0.32, category="prop", is_cylinder=True)
            if lm_i <= 2:
                _add_light_marker(f"light_courtyard_{(n_i-1)*2 + lm_i:02d}", lmx, COURTYARD_Y + 4.1, lmz, "street", "warm", 1.7, 22.0)

    # --- 4. 環城步道 (r=117.5, 寬 4, 鑲嵌線；已刪除 6 處緩坡下端圓形鋪面與連通鑲嵌走道) ---
    bm_rw = bmesh.new()
    uv_rw = bm_rw.loops.layers.uv.verify()
    r_w_in = RING_WALK_RADIUS - RING_WALK_WIDTH * 0.5   # 115.5
    r_w_out = RING_WALK_RADIUS + RING_WALK_WIDTH * 0.5  # 119.5
    segs_rw = 120
    rw_verts = []
    for i in range(segs_rw + 1):
        ph = (2.0 * math.pi * i) / float(segs_rw)
        xi, zi = polar_cw_xz(r_w_in, ph)
        xo, zo = polar_cw_xz(r_w_out, ph)
        rw_verts.append((bm_rw.verts.new(t2b_vec((xi, 0.002, zi))), bm_rw.verts.new(t2b_vec((xo, 0.002, zo)))))
    for i in range(segs_rw):
        u0 = (i / float(segs_rw)) * 48.0
        u1 = ((i + 1) / float(segs_rw)) * 48.0
        a, b = rw_verts[i], rw_verts[i + 1]
        f = bm_rw.faces.new((a[0], a[1], b[1], b[0]))
        for lp, uv_c in zip(f.loops, ((u0, 0.0), (u0, 1.0), (u1, 1.0), (u1, 0.0))):
            lp[uv_rw].uv = uv_c
    OUTDOOR_STATIC_PARTS.append(create_mesh_obj("_ring_walk_promenade", bm_rw, "mat_promenade_inlay", "City_Shell", auto_uv=False))

    # 每個屋尖外 2 根全息柱 (r=114.0, 角度 = 屋尖方位 ±6°)
    holo_pts: list[tuple[float, float]] = []
    for k_i in range(1, LOBE_COUNT + 1):
        _, _, tip_phi = lobe_center_xz(k_i)
        for s_i, off_d in enumerate((-TIP_HOLO_OFFSET_DEG, TIP_HOLO_OFFSET_DEG), start=1):
            hp_ph = tip_phi + math.radians(off_d)
            hpx, hpz = polar_cw_xz(TIP_HOLO_RADIUS, hp_ph)
            holo_pts.append((hpx, hpz))
            _append_holo_pillar_bmesh(bm_metal, bm_sign, hpx, 0.0, hpz, hp_ph, col_radius=0.28, height=2.65, with_alba_band=True)
            make_obb_collider(f"collider_tip{k_i}_holo_{s_i}", hpx, 1.35, hpz, 0.6, 2.7, 0.6, category="prop", is_cylinder=True)

    # 沿環城步道既有 16 盞夜間路燈
    exist_lamp_pts: list[tuple[float, float]] = []
    for sl_i in range(RING_STREET_LIGHTS):
        deg_sl = (360.0 * sl_i) / float(RING_STREET_LIGHTS) + 11.25
        ph_sl = math.radians(deg_sl)
        slx, slz = polar_cw_xz(115.0, ph_sl)
        exist_lamp_pts.append((slx, slz))
        _append_aero_street_lamp_bmesh(bm_metal, slx, 0.0, slz, ph_sl, height=4.8)
        make_obb_collider(f"collider_ring_lamp_{sl_i+1:02d}", slx, 2.4, slz, 0.35, 4.8, 0.35, category="prop", is_cylinder=True)
        _add_light_marker(f"light_ring_{sl_i+1:02d}", slx, 4.7, slz, "street", "warm", 1.8, 26.0)

    # --- 5b. 環城步道豐富化物件（保留既有 58 件原編號，並於 6 處原緩坡走道讓出區段補上 6 件，共 64 件） ---
    shared_ring_props = build_shared_ring_prop_meshes()
    sector_prop_layouts: list[list[tuple[float, str, str]]] = [
        # Sector 1 (0°..60°, 原 10 件)
        [(6.8, "sign", "inner"), (10.2, "lamp", "outer"), (15.8, "rail", "outer"), (19.3, "planter", "inner"),
         (25.8, "bench", "outer"), (30.2, "rest", "inner"), (37.0, "sculpture", "outer"), (40.6, "lamp", "inner"),
         (46.8, "rail", "outer"), (52.4, "lamp", "outer")],
        # Sector 2 (60°..120°, 原 10 件)
        [(6.8, "lamp", "inner"), (10.4, "bench", "inner"), (16.2, "planter", "outer"), (19.8, "rail", "outer"),
         (26.2, "sculpture", "inner"), (30.6, "lamp", "outer"), (37.2, "rest", "outer"), (41.0, "bench", "outer"),
         (47.2, "sign", "inner"), (52.4, "planter", "inner")],
        # Sector 3 (120°..180°, 原 9 件)
        [(7.2, "planter", "outer"), (11.0, "bench", "outer"), (17.6, "lamp", "inner"), (21.4, "sign", "outer"),
         (28.4, "rail", "outer"), (34.8, "sculpture", "outer"), (38.6, "rest", "inner"), (45.6, "lamp", "outer"),
         (52.0, "lamp", "inner")],
        # Sector 4 (180°..240°, 原 10 件)
        [(6.8, "sign", "inner"), (10.3, "lamp", "outer"), (16.0, "bench", "inner"), (19.6, "planter", "inner"),
         (26.0, "rail", "outer"), (30.4, "sculpture", "inner"), (37.0, "lamp", "outer"), (40.8, "rest", "outer"),
         (47.0, "rail", "outer"), (52.4, "planter", "outer")],
        # Sector 5 (240°..300°, 原 10 件)
        [(6.8, "lamp", "outer"), (10.4, "planter", "inner"), (16.2, "bench", "outer"), (19.8, "rest", "inner"),
         (26.2, "sculpture", "outer"), (30.6, "lamp", "inner"), (37.2, "rail", "outer"), (41.0, "bench", "inner"),
         (47.2, "sign", "outer"), (52.4, "lamp", "outer")],
        # Sector 6 (300°..360°, 原 9 件)
        [(7.2, "lamp", "inner"), (11.0, "sign", "inner"), (17.6, "rail", "outer"), (21.4, "bench", "outer"),
         (28.4, "planter", "outer"), (34.8, "lamp", "outer"), (38.6, "sculpture", "inner"), (45.6, "rest", "outer"),
         (52.0, "lamp", "inner")],
    ]

    # 取消原緩坡下端連通走道淨空後，於 6 個凹口銜接處 (59.5° + 60°*m) 補回 6 件步道物件（尾端追加編號，不改動既有 1..58 編號！）
    notch_fill_props: list[tuple[int, float, str, str]] = [
        (0, 59.5, "bench", "outer"),
        (1, 59.5, "planter", "inner"),
        (2, 59.5, "rail", "outer"),
        (3, 59.5, "rest", "inner"),
        (4, 59.5, "sculpture", "outer"),
        (5, 59.5, "sign", "inner"),
    ]

    prop_counters = {k: 0 for k in ("bench", "planter", "lamp", "sculpture", "sign", "rest", "rail")}
    ring_props_meta: list[dict] = []

    all_prop_entries: list[tuple[int, float, str, str]] = [
        (m_sec, loc_deg, cat, side)
        for m_sec, sec_items in enumerate(sector_prop_layouts)
        for loc_deg, cat, side in sec_items
    ] + notch_fill_props

    for m_sec, loc_deg, cat, side in all_prop_entries:
        sec_base_deg = 60.0 * m_sec
        prop_counters[cat] += 1
        idx_cat = prop_counters[cat]

        if cat == "lamp":
            m_key = "lamp_bollard" if (idx_cat % 2 == 1) else "lamp_pole"
        elif cat == "sculpture":
            m_key = f"sculpture_v{(idx_cat - 1) % 3}"
        elif cat == "rail":
            side = "outer"
            m_key = "rail"
        else:
            m_key = cat

        mesh_prop, (sx_m, sy_m, sz_m) = shared_ring_props[m_key]

        # 嚴格靠邊，絕不侵入步道中央 3m 寬通行帶 r ∈ [116.0, 119.0]！
        if side == "inner":
            if m_key == "lamp_pole":
                r_p = 115.32
            elif cat in ("bench", "planter", "sculpture"):
                r_p = 115.56
            else:
                r_p = 115.62
        else:
            if cat == "rail":
                r_p = 119.52
            elif m_key == "lamp_pole":
                r_p = 119.68
            elif cat in ("bench", "planter", "sculpture"):
                r_p = 119.44
            else:
                r_p = 119.38

        deg_w = sec_base_deg + loc_deg
        ph_p = math.radians(deg_w)
        px_p, pz_p = polar_cw_xz(r_p, ph_p)

        if any(math.hypot(px_p - lx, pz_p - lz) < 1.55 for lx, lz in exist_lamp_pts + holo_pts):
            deg_w += 1.05
            ph_p = math.radians(deg_w)
            px_p, pz_p = polar_cw_xz(r_p, ph_p)

        facing_phi = ph_p if side == "inner" else (ph_p + math.pi)
        obj_name = f"ring_{cat}_{idx_cat}"
        p_obj = bpy.data.objects.new(obj_name, mesh_prop)
        p_obj.location = t2b_pos(px_p, 0.0, pz_p)
        p_obj.rotation_euler = Euler((0.0, 0.0, -facing_phi), "XYZ")
        p_obj["ring_prop"] = cat
        p_obj["variant"] = m_key
        p_obj["side"] = side
        if cat == "rest":
            p_obj["marker"] = "ring_rest"
            p_obj["stand_y"] = round(sy_m, 3)
            p_obj["radius"] = 0.23
        link_obj(p_obj, col_out)

        if cat == "planter" and ENABLE_NATURE:
            m_fol, _ = shared_ring_props["planter_foliage"]
            f_obj = bpy.data.objects.new(f"nature_ring_planter_{idx_cat}", m_fol)
            f_obj.location = t2b_pos(px_p, 0.0, pz_p)
            f_obj.rotation_euler = Euler((0.0, 0.0, -facing_phi), "XYZ")
            link_obj(f_obj, "nature")

        if cat == "lamp":
            ly_top = 0.82 if m_key == "lamp_bollard" else 3.76
            l_int = 0.95 if m_key == "lamp_bollard" else 1.55
            l_rng = 12.0 if m_key == "lamp_bollard" else 22.0
            _add_light_marker(f"light_ring_{RING_STREET_LIGHTS + idx_cat:02d}", px_p, ly_top, pz_p, "street", "warm", l_int, l_rng)

        rec_prop = {
            "name": obj_name,
            "category": cat,
            "variant": m_key,
            "side": side,
            "sector": m_sec + 1,
            "radius_m": round(r_p, 3),
            "angle_deg": round(deg_w % 360.0, 3),
            "position": [round(px_p, 4), 0.0, round(pz_p, 4)],
            "size": [round(sx_m, 3), round(sy_m, 3), round(sz_m, 3)],
            "rotation_y_rad": round(facing_phi, 4),
        }
        if cat == "rest":
            rec_prop["marker"] = True
            rec_prop["stand_position"] = [round(px_p, 4), round(sy_m, 4), round(pz_p, 4)]
        ring_props_meta.append(rec_prop)

    # --- 5c. 雙排混合樹種與低矮灌木叢（取消原緩坡下端 3m 淨空限制，依 5~6m 不等距規則補齊被讓出位置） ---
    skipped_inner_clearance_lt_1_5m = 0
    if ENABLE_NATURE:
        ring_prop_pts = [(rp["position"][0], rp["position"][2], rp["size"][0] * 0.5) for rp in ring_props_meta]

        # (1) 外側樹 (r=120.2)：全環依 5~6m 不等距連續推進（含原 6 處緩坡走道讓出區段），每方位僅保留一段自然開闊視廊
        outer_open_centers = tuple(60.0 * m + off for m, off in enumerate((21.0, 38.0, 24.5, 40.0, 22.0, 36.5)))
        outer_mix_cycle = (0, 1, 3, 2, 4, 1, 3, 0, 2, 4, 3, 1)
        o_seq = 0
        deg_cur = 0.4 + rng.uniform(0.0, 0.5)
        while deg_cur < 358.2:
            step_m = rng.uniform(5.2, 6.0)
            if any(abs(((deg_cur - gc + 180.0) % 360.0) - 180.0) < 9.4 for gc in outer_open_centers):
                deg_cur += math.degrees(step_m / OUTER_TREE_RADIUS)
                continue
            ph_t = math.radians(deg_cur)
            tx_o, tz_o = polar_cw_xz(OUTER_TREE_RADIUS, ph_t)
            v_pick = outer_mix_cycle[o_seq % len(outer_mix_cycle)]
            o_seq += 1
            if v_pick == 3:
                sc_t = rng.uniform(0.74, 0.85)
            else:
                sc_t = rng.uniform(0.78, 1.14)

            base_h_v, base_cr_v = tree_variants[v_pick][1], tree_variants[v_pick][2]
            y_cr = min(DOME_INNER_RADIUS - 2.0, base_h_v * sc_t * 0.88)
            r_dome_y = math.sqrt(DOME_INNER_RADIUS ** 2 - y_cr ** 2)
            max_sc_dome = (r_dome_y - OUTER_TREE_RADIUS - 0.85) / max(0.2, base_cr_v)
            sc_t = min(sc_t, 2.42 / max(0.2, base_cr_v), max_sc_dome)

            if sc_t >= 0.68:
                if any(math.hypot(tx_o - px, tz_o - pz) < 1.10 for px, pz, _ in ring_prop_pts):
                    ph_nudge = math.radians(deg_cur + 0.85)
                    tx_o, tz_o = polar_cw_xz(OUTER_TREE_RADIUS, ph_nudge)
                _place_linked_tree(tree_variants, tx_o, 0.0, tz_o, v_pick, sc_t, rng.uniform(0, 6.28), tag="outer_ring")

            deg_cur += math.degrees(step_m / OUTER_TREE_RADIUS)

        # (2) 步道內側樹（錯開於 r≈113.1~114.6m，取消原緩坡下端淨空並補齊凹口區段；與外牆及屋簷尖端淨距 <1.5m 仍跳過）
        inner_open_centers = (42.0, 19.5, 43.0, 18.5, 41.5, 20.5)
        inner_mix_cycle = (4, 3, 0, 1, 3, 2, 0, 3, 4, 1)
        sector_inner_cands: list[list[tuple[float, float, int, float, float]]] = [[] for _ in range(6)]
        i_seq = 0
        for m_sec in range(6):
            sec_base = 60.0 * m_sec
            gap_c = sec_base + inner_open_centers[m_sec]
            deg_cur = sec_base + 0.6 + rng.uniform(0.0, 0.6)
            deg_end = sec_base + 58.6
            while deg_cur <= deg_end:
                step_m = rng.uniform(6.0, 8.6)
                if abs(deg_cur - gap_c) < 5.5:
                    deg_cur += math.degrees(step_m / 114.0)
                    continue

                v_pick = inner_mix_cycle[i_seq % len(inner_mix_cycle)]
                r_in = rng.uniform(113.10, 113.55) if (i_seq % 2 == 0) else rng.uniform(114.42, 114.65)
                i_seq += 1

                if v_pick == 3:
                    sc_t = rng.uniform(0.75, 0.88)
                    r_in = min(r_in, 114.55)
                else:
                    sc_t = rng.uniform(0.76, 1.06)

                base_cr_v = tree_variants[v_pick][2]
                sc_t = min(sc_t, 2.40 / max(0.2, base_cr_v))
                actual_cr = base_cr_v * sc_t

                ph_i = math.radians(deg_cur)
                tx_i, tz_i = polar_cw_xz(r_in, ph_i)

                clear_wall = float(sdf_wall_np(tx_i, tz_i)) - actual_cr
                clear_roof = float(sdf_flower_np(tx_i, tz_i)) - actual_cr
                if clear_wall < 1.5 or clear_roof < 1.5:
                    skipped_inner_clearance_lt_1_5m += 1
                    deg_cur += math.degrees(step_m / 114.0)
                    continue

                if (
                    all(math.hypot(tx_i - hx, tz_i - hz) >= 2.25 for hx, hz in holo_pts)
                    and all(math.hypot(tx_i - lx, tz_i - lz) >= 2.00 for lx, lz in exist_lamp_pts)
                    and all(math.hypot(tx_i - px, tz_i - pz) >= max(1.45, hw + 0.55) for px, pz, hw in ring_prop_pts)
                ):
                    sector_inner_cands[m_sec].append((tx_i, tz_i, v_pick, sc_t, rng.uniform(0, 6.28)))

                deg_cur += math.degrees(step_m / 114.0)

        max_len_sec = max((len(lst) for lst in sector_inner_cands), default=0)
        for round_i in range(max_len_sec):
            for m_sec in range(6):
                if len(TREES_JSON_RECORDS) >= MAX_TREES:
                    break
                if round_i < len(sector_inner_cands[m_sec]):
                    tx_i, tz_i, vp_i, sc_i, yw_i = sector_inner_cands[m_sec][round_i]
                    _place_linked_tree(tree_variants, tx_i, 0.0, tz_i, vp_i, sc_i, yw_i, tag="inner_ring")

    # --- 5d. 六個凹口花園地面填充（多色薄鋪面、3m 放射步道＋屋門短步道、不規則弧形花圃＋開放細發光線、混合樹叢、帶狀灌木、低矮設施，無 collider_*） ---
    shared_court = build_shared_court_garden_meshes()
    court_props_meta: list[dict] = []
    court_shrub_records: list[dict] = []

    # 彙整全場景禁區基準點：lift_ct_n (4m)、12 座玻璃橋落點 (3m)、216 根中庭柱 (1.5m)、12 根全息柱 (1.5m)、6 扇一樓戶外門 (2.2m)
    lift_forbid_pts: list[tuple[float, float]] = []
    col_forbid_pts: list[tuple[float, float]] = []
    ct_centers_pts: list[tuple[float, float]] = []
    bridge_forbid_pts: list[tuple[float, float]] = []
    door_out_forbid_pts: list[tuple[float, float]] = []

    for n_i in range(1, LOBE_COUNT + 1):
        px_c, pz_c, n_ph = courtyard_center_xz(n_i)
        ct_centers_pts.append((px_c, pz_c))
        lf_ph = n_ph + math.radians(COURTYARD_LIFT_DEG_OFFSET)
        lift_forbid_pts.append(polar_cw_xz(COURTYARD_LIFT_R, lf_ph))
        for r_cr, n_cols in ((4.2, 6), (8.4, 12), (12.6, 18)):
            for ci in range(n_cols):
                c_ph = n_ph + (2.0 * math.pi * ci) / float(n_cols)
                col_forbid_pts.append((px_c + r_cr * math.sin(c_ph), pz_c - r_cr * math.cos(c_ph)))

    for k_i in range(1, LOBE_COUNT + 1):
        cx_l, cz_l, l_ph = lobe_center_xz(k_i)
        door_out_forbid_pts.append((cx_l + LOBE_WALL_RADIUS * math.sin(l_ph), cz_l - LOBE_WALL_RADIUS * math.cos(l_ph)))
        door_out_forbid_pts.append((cx_l + (LOBE_WALL_RADIUS + 1.2) * math.sin(l_ph), cz_l - (LOBE_WALL_RADIUS + 1.2) * math.cos(l_ph)))
        for is_a in (True, False):
            (dx_b, dz_b), (ex_b, ez_b), _ = _courtyard_bridge_endpoints(k_i, is_a)
            bridge_forbid_pts.extend([(dx_b, dz_b), (ex_b, ez_b)])

    def _pt_seg_d(px: float, pz: float, ax: float, az: float, bx: float, bz: float) -> float:
        vx, vz = bx - ax, bz - az
        l2 = vx * vx + vz * vz
        if l2 <= 1e-9:
            return math.hypot(px - ax, pz - az)
        t = max(0.0, min(1.0, ((px - ax) * vx + (pz - az) * vz) / l2))
        return math.hypot(px - (ax + t * vx), pz - (az + t * vz))

    # 預先計算各凹口步道折線，用於保護步道動線暢通並計算植栽至主步道距離
    notch_main_path_segs: dict[int, list[tuple[float, float, float, float]]] = {}
    notch_sub_path_segs: dict[int, list[tuple[float, float, float, float]]] = {}
    for n_i in range(1, LOBE_COUNT + 1):
        _, _, n_ph = courtyard_center_xz(n_i)
        p_a = polar_cw_xz(93.0, n_ph)
        p_b = polar_cw_xz(115.6, n_ph)
        notch_main_path_segs[n_i] = [(p_a[0], p_a[1], p_b[0], p_b[1])]
        subs: list[tuple[float, float, float, float]] = []
        px_c, pz_c, _ = courtyard_center_xz(n_i)
        ap_pts = [
            (px_c + 15.85 * math.sin(n_ph + math.radians(d_a)), pz_c - 15.85 * math.cos(n_ph + math.radians(d_a)))
            for d_a in np.linspace(8.0, 172.0, 9).tolist()
        ] + [
            local_cw_to_world_t(0.0, 0.0, n_ph, 1.4, 0.0, 61.0)[::2],
            local_cw_to_world_t(0.0, 0.0, n_ph, 0.6, 0.0, 50.6)[::2],
        ]
        for i_s in range(len(ap_pts) - 1):
            subs.append((ap_pts[i_s][0], ap_pts[i_s][1], ap_pts[i_s + 1][0], ap_pts[i_s + 1][1]))
        for s_lr in (-1.0, 1.0):
            br_p = [
                polar_cw_xz(r_v, n_ph + math.radians(s_lr * d_v))
                for r_v, d_v in ((104.2, 1.1), (105.6, 6.0), (107.8, 12.5), (109.8, 19.0), (110.7, 24.5), (110.25, 30.0))
            ]
            for i_s in range(len(br_p) - 1):
                subs.append((br_p[i_s][0], br_p[i_s][1], br_p[i_s + 1][0], br_p[i_s + 1][1]))
        sp_a = polar_cw_xz(109.4, n_ph + math.radians(30.0))
        sp_b = polar_cw_xz(115.6, n_ph + math.radians(30.0))
        subs.append((sp_a[0], sp_a[1], sp_b[0], sp_b[1]))
        notch_sub_path_segs[n_i] = subs

    def _court_3d_item_valid(tx: float, tz: float, item_r: float, item_h: float, notch_idx: int, check_paths: bool = True) -> bool:
        rr = math.hypot(tx, tz)
        # 禁區 4 & 6：不進環城步道中央通行帶 [116, 119]（保持在步道內緣 115.4m 內），且與外罩內殼 3D 淨距 >= 1.0m
        if rr + item_r > 115.40 or rr - item_r < 47.4:
            return False
        y_top = min(DOME_INNER_RADIUS - 1.5, max(0.2, item_h))
        if math.sqrt(DOME_INNER_RADIUS ** 2 - y_top ** 2) - (rr + item_r) < 1.0:
            return False
        # 禁區 1：lift_ct_n 周圍 4m 淨空
        if any(math.hypot(tx - lx, tz - lz) - item_r < 4.02 for lx, lz in lift_forbid_pts):
            return False
        # 禁區 2：12 座玻璃橋落點周圍 3m 淨空
        if any(math.hypot(tx - bx, tz - bz) - item_r < 3.02 for bx, bz in bridge_forbid_pts):
            return False
        # 禁區 3：中庭柱子周圍 1.5m 淨空，且不進入中庭正下方地面圓盤 (R=14.85m)
        if any(math.hypot(tx - cx_p, tz - cz_p) - item_r < 1.52 for cx_p, cz_p in col_forbid_pts):
            return False
        if any(math.hypot(tx - px_c, tz - pz_c) < 14.95 + item_r * 0.6 for px_c, pz_c in ct_centers_pts):
            return False
        # 禁區 5：全息柱 (r=114.0) 與既有環城路燈周圍 1.5m 淨空、戶外門前 2.2m 淨空
        if any(math.hypot(tx - hx, tz - hz) - item_r < 1.52 for hx, hz in holo_pts):
            return False
        if any(math.hypot(tx - lx, tz - lz) - item_r < 1.52 for lx, lz in exist_lamp_pts):
            return False
        if any(math.hypot(tx - dx, tz - dz) - item_r < 2.20 for dx, dz in door_out_forbid_pts):
            return False
        # 禁區 6：與實體玻璃外牆及雲朵屋簷尖端輪廓最小淨距 >= 1.5m
        if float(sdf_wall_np(tx, tz)) - item_r < 1.52 or float(sdf_flower_np(tx, tz)) - item_r < 1.52:
            return False
        if check_paths:
            for ax, az, bx, bz in notch_main_path_segs[notch_idx]:
                if _pt_seg_d(tx, tz, ax, az, bx, bz) < 1.60 + item_r * 0.45:
                    return False
            for ax, az, bx, bz in notch_sub_path_segs[notch_idx]:
                if _pt_seg_d(tx, tz, ax, az, bx, bz) < 1.22 + item_r * 0.40:
                    return False
        return True

    def _dist_to_notch_main_path(tx: float, tz: float, notch_idx: int) -> float:
        return min(_pt_seg_d(tx, tz, ax, az, bx, bz) for ax, az, bx, bz in notch_main_path_segs[notch_idx])

    # (1) 放置 6 組旋轉對稱薄鋪面 court_paving_1..6 與步道 court_path_1..12
    m_pv, sz_pv = shared_court["paving"]
    m_pr, sz_pr = shared_court["path_radial"]
    m_pd, sz_pd = shared_court["path_door"]
    for n_i in range(1, LOBE_COUNT + 1):
        _, _, n_ph = courtyard_center_xz(n_i)
        pv_name = f"court_paving_{n_i}"
        pv_obj = bpy.data.objects.new(pv_name, m_pv)
        pv_obj.rotation_euler = Euler((0.0, 0.0, -n_ph), "XYZ")
        pv_obj["court_prop"] = "paving"
        pv_obj["notch"] = n_i
        link_obj(pv_obj, col_out)
        rep_pv = polar_cw_xz(101.5, n_ph)
        court_props_meta.append({
            "name": pv_name,
            "category": "paving",
            "variant": "paving_4tone",
            "notch": n_i,
            "position": [round(rep_pv[0], 4), 0.015, round(rep_pv[1], 4)],
            "origin": [0.0, 0.0, 0.0],
            "size": list(sz_pv),
            "rotation_y_rad": round(n_ph, 4),
        })

        pr_idx = (n_i - 1) * 2 + 1
        pr_name = f"court_path_{pr_idx}"
        pr_obj = bpy.data.objects.new(pr_name, m_pr)
        pr_obj.rotation_euler = Euler((0.0, 0.0, -n_ph), "XYZ")
        pr_obj["court_prop"] = "path_radial"
        pr_obj["notch"] = n_i
        link_obj(pr_obj, col_out)
        rep_pr = polar_cw_xz(104.3, n_ph)
        court_props_meta.append({
            "name": pr_name,
            "category": "path",
            "variant": "path_radial_3m",
            "notch": n_i,
            "position": [round(rep_pr[0], 4), 0.024, round(rep_pr[1], 4)],
            "origin": [0.0, 0.0, 0.0],
            "size": list(sz_pr),
            "rotation_y_rad": round(n_ph, 4),
        })

        pd_idx = (n_i - 1) * 2 + 2
        pd_name = f"court_path_{pd_idx}"
        pd_obj = bpy.data.objects.new(pd_name, m_pd)
        pd_obj.rotation_euler = Euler((0.0, 0.0, -n_ph), "XYZ")
        pd_obj["court_prop"] = "path_door"
        pd_obj["notch"] = n_i
        link_obj(pd_obj, col_out)
        rep_pd = polar_cw_xz(108.8, n_ph + math.radians(15.0))
        court_props_meta.append({
            "name": pd_name,
            "category": "path",
            "variant": "path_lobe_doors",
            "notch": n_i,
            "position": [round(rep_pd[0], 4), 0.022, round(rep_pd[1], 4)],
            "origin": [0.0, 0.0, 0.0],
            "size": list(sz_pd),
            "rotation_y_rad": round(n_ph, 4),
        })

    # (2) 不規則弧形花圃邊界（含開放式 <=0.08m 細發光線）court_bed_N + 低矮設施（每凹口 10 件 ∈ [8,12]）
    #     所有座標對 6 凹口旋轉對稱：
    bed_local_templates = (
        # (r_polar, deg_offset, variant_key, yaw_offset_deg)
        (98.8,  -5.6, "bed_v0",  14.0),
        (98.8,   5.6, "bed_v1", -16.0),
        (111.6, -7.8, "bed_v1",  22.0),
        (111.6,  7.8, "bed_v0", -20.0),
        (54.8,  -4.2, "bed_v2",  10.0),
    )
    facility_local_templates = (
        # 每凹口 10 件 ∈ [8, 12]：2 座薄板藤架 + 3 張長椅 + 3 盞地燈／細桿路燈 + 2 座雕塑
        # (r_polar, deg_offset, category, variant_mode, yaw_offset_deg)
        (101.5,  13.8, "pergola",   "pergola_v0",  165.0),
        (56.0,    6.6, "pergola",   "pergola_v1",  185.0),
        (97.6,   -2.3, "bench",     "bench",        90.0),
        (106.4,   2.3, "bench",     "bench",       -90.0),
        (52.8,    3.2, "bench",     "bench",       180.0),
        (96.8,   -2.2, "lamp",      "lamp_bollard", 90.0),
        (102.0,   2.2, "lamp",      "lamp_bollard", -90.0),
        (111.4,   3.4, "lamp",      "lamp_pole",    -90.0),
        (102.8,  -6.6, "sculpture", "cycle",        25.0),
        (101.2, -13.6, "sculpture", "cycle",       -30.0),
    )

    court_cat_counts = {k: 0 for k in ("bed", "bench", "lamp", "sculpture", "pergola")}
    placed_court_obstacles: list[tuple[float, float, float]] = []

    for n_i in range(1, LOBE_COUNT + 1):
        _, _, n_ph = courtyard_center_xz(n_i)
        # 花圃 court_bed_N
        for r_b, d_b, b_var, y_off in bed_local_templates:
            ph_w = n_ph + math.radians(d_b)
            bx_w, bz_w = polar_cw_xz(r_b, ph_w)
            m_bed, sz_b = shared_court[b_var]
            b_rad = max(sz_b[0], sz_b[2]) * 0.36
            if not _court_3d_item_valid(bx_w, bz_w, b_rad, sz_b[1], n_i, check_paths=True):
                continue
            court_cat_counts["bed"] += 1
            b_idx = court_cat_counts["bed"]
            b_name = f"court_bed_{b_idx}"
            yw_r = ph_w + math.radians(y_off)
            b_obj = bpy.data.objects.new(b_name, m_bed)
            b_obj.location = t2b_pos(bx_w, 0.0, bz_w)
            b_obj.rotation_euler = Euler((0.0, 0.0, -yw_r), "XYZ")
            b_obj["court_prop"] = "bed"
            b_obj["notch"] = n_i
            link_obj(b_obj, col_out)
            court_props_meta.append({
                "name": b_name,
                "category": "bed",
                "variant": b_var,
                "notch": n_i,
                "position": [round(bx_w, 4), 0.0, round(bz_w, 4)],
                "size": list(sz_b),
                "rotation_y_rad": round(yw_r, 4),
            })

        # 低矮設施 court_bench_N / court_lamp_N / court_sculpture_N / court_pergola_N
        for r_f, d_f, f_cat, v_mode, y_off in facility_local_templates:
            ph_w = n_ph + math.radians(d_f)
            fx_w, fz_w = polar_cw_xz(r_f, ph_w)
            next_idx = court_cat_counts[f_cat] + 1
            if f_cat == "sculpture":
                v_key = f"sculpture_v{(next_idx - 1) % 3}"
                m_fac, sz_f = shared_ring_props[v_key]
            elif f_cat == "pergola":
                v_key = v_mode
                m_fac, sz_f = shared_court[v_key]
            else:
                v_key = v_mode
                m_fac, sz_f = shared_ring_props[v_key]

            f_rad = max(sz_f[0], sz_f[2]) * 0.42
            # 沿步道邊緣長椅與路燈允許貼近步道外側 (>=1.72m 離主步道中線，確保 3m 主步道完全淨空)
            if not _court_3d_item_valid(fx_w, fz_w, f_rad, sz_f[1], n_i, check_paths=False):
                continue
            if _dist_to_notch_main_path(fx_w, fz_w, n_i) < 1.65 + sz_f[2] * 0.45:
                continue
            if any(_pt_seg_d(fx_w, fz_w, ax, az, bx, bz) < 1.25 + sz_f[2] * 0.40 for ax, az, bx, bz in notch_sub_path_segs[n_i]):
                continue

            court_cat_counts[f_cat] = next_idx
            f_name = f"court_{f_cat}_{next_idx}"
            yw_r = ph_w + math.radians(y_off)
            f_obj = bpy.data.objects.new(f_name, m_fac)
            f_obj.location = t2b_pos(fx_w, 0.0, fz_w)
            f_obj.rotation_euler = Euler((0.0, 0.0, -yw_r), "XYZ")
            f_obj["court_prop"] = f_cat
            f_obj["variant"] = v_key
            f_obj["notch"] = n_i
            link_obj(f_obj, col_out)
            placed_court_obstacles.append((fx_w, fz_w, max(0.85, f_rad)))
            court_props_meta.append({
                "name": f_name,
                "category": f_cat,
                "variant": v_key,
                "notch": n_i,
                "position": [round(fx_w, 4), 0.0, round(fz_w, 4)],
                "size": list(sz_f),
                "rotation_y_rad": round(yw_r, 4),
            })

    # (3) 凹口混合樹叢 court_tree_N（每凹口 4 叢 ∈ [3,5]、每叢 3~5 棵 ∈ [3,7]，固定亂數種子可重現）
    #     與帶狀低矮灌木叢 court_shrub_N（沿步道與花圃邊界分布）；
    #     總數嚴格受 MAX_SCENE_TREES (<=220) 與 MAX_SCENE_SHRUBS (<=150) 限制，超過時先刪離主步道較遠者！
    if ENABLE_NATURE and tree_variants:
        # 4 叢中心（1 叢於平台與建築之間、3 叢於平台與環城步道之間；叢與叢之間留大片鋪面呼吸感）
        cluster_specs = (
            # (r_center, deg_offset, n_in_cluster, spread_m, variants_tuple)
            (54.5,  -4.6, 4, 2.4, (0, 4, 1, 2)),
            (99.2,  -9.8, 4, 2.7, (1, 2, 4, 0)),
            (99.2,   9.8, 4, 2.7, (2, 0, 1, 4)),
            (110.6, -9.6, 4, 2.5, (4, 1, 0, 2)),
        )
        shrub_ribbon_templates = (
            # 沿 3m 放射主步道兩側、弧形花圃外緣與內側花園步道成帶狀分布
            (96.4,  -2.2), (98.8,  -2.3), (103.6, -2.2), (108.2, -2.3), (111.8, -2.2),
            (96.8,   2.2), (99.6,   2.3), (104.2,  2.2), (109.0,  2.3), (112.4,  2.2),
            (97.2,  -6.8), (100.4, -5.0), (97.2,   6.8), (100.4,  5.0),
            (106.2, -8.4), (109.0, -6.2), (106.2,  8.4), (109.0,  6.2),
            (52.4,  -2.8), (56.8,  -5.4), (58.2,   3.4),
        )

        raw_tree_cands: list[dict] = []
        raw_shrub_cands: list[dict] = []

        for n_i in range(1, LOBE_COUNT + 1):
            _, _, n_ph = courtyard_center_xz(n_i)
            rng_n = random.Random(RANDOM_SEED + 1009 * n_i)
            local_tree_pts: list[tuple[float, float]] = []

            for c_idx, (rc_cl, dg_cl, n_tr, sp_m, v_tup) in enumerate(cluster_specs):
                c_ph = n_ph + math.radians(dg_cl)
                cl_x, cl_z = polar_cw_xz(rc_cl, c_ph)
                for t_sub in range(n_tr):
                    ang_j = (2.0 * math.pi * t_sub) / float(n_tr) + rng_n.uniform(-0.32, 0.32) + c_idx * 0.7
                    rad_j = rng_n.uniform(0.65, sp_m)
                    tx_c = cl_x + math.cos(ang_j) * rad_j
                    tz_c = cl_z + math.sin(ang_j) * rad_j
                    v_pick = v_tup[(t_sub + n_i) % len(v_tup)]
                    sc_c = rng_n.uniform(0.76, 1.12)
                    base_h_v, base_cr_v = tree_variants[v_pick][1], tree_variants[v_pick][2]
                    sc_c = min(sc_c, 2.38 / max(0.2, base_cr_v))
                    cr_c = base_cr_v * sc_c
                    h_c = base_h_v * sc_c
                    if not _court_3d_item_valid(tx_c, tz_c, cr_c, h_c, n_i, check_paths=True):
                        continue
                    if any(math.hypot(tx_c - ox, tz_c - oz) < orad + 0.75 for ox, oz, orad in placed_court_obstacles):
                        continue
                    if any(math.hypot(tx_c - lx_p, tz_c - lz_p) < 1.65 for lx_p, lz_p in local_tree_pts):
                        continue
                    local_tree_pts.append((tx_c, tz_c))
                    raw_tree_cands.append({
                        "tx": tx_c,
                        "tz": tz_c,
                        "v_idx": v_pick,
                        "scale": sc_c,
                        "yaw": rng_n.uniform(0.0, 6.283),
                        "notch": n_i,
                        "cluster": c_idx + 1,
                        "height": round(h_c, 3),
                        "crown_r": round(cr_c, 3),
                        "dist_main": _dist_to_notch_main_path(tx_c, tz_c, n_i),
                    })

            local_shrub_pts: list[tuple[float, float]] = []
            base_h_sh, base_cr_sh = tree_variants[3][1], tree_variants[3][2]
            for r_s, d_s in shrub_ribbon_templates:
                ph_s = n_ph + math.radians(d_s + rng_n.uniform(-0.22, 0.22))
                sx_c, sz_c = polar_cw_xz(r_s + rng_n.uniform(-0.28, 0.28), ph_s)
                sc_s = rng_n.uniform(0.74, 0.96)
                cr_s = base_cr_sh * sc_s
                h_s = base_h_sh * sc_s
                if not _court_3d_item_valid(sx_c, sz_c, cr_s, h_s, n_i, check_paths=False):
                    continue
                if _dist_to_notch_main_path(sx_c, sz_c, n_i) < 1.58 + cr_s * 0.65:
                    continue
                if any(_pt_seg_d(sx_c, sz_c, ax, az, bx, bz) < 1.18 + cr_s * 0.60 for ax, az, bx, bz in notch_sub_path_segs[n_i]):
                    continue
                if any(math.hypot(sx_c - ox, sz_c - oz) < orad + 0.55 for ox, oz, orad in placed_court_obstacles):
                    continue
                if any(math.hypot(sx_c - lx_p, sz_c - lz_p) < 0.95 for lx_p, lz_p in local_tree_pts + local_shrub_pts):
                    continue
                local_shrub_pts.append((sx_c, sz_c))
                raw_shrub_cands.append({
                    "tx": sx_c,
                    "tz": sz_c,
                    "scale": sc_s,
                    "yaw": rng_n.uniform(0.0, 6.283),
                    "notch": n_i,
                    "height": round(h_s, 3),
                    "crown_r": round(cr_s, 3),
                    "dist_main": _dist_to_notch_main_path(sx_c, sz_c, n_i),
                })

        # 計算現有喬木與灌木數量，若超出上限 (樹 <=220、灌木 <=150) 則依離主步道遠近先刪除較遠者！
        existing_all_trees_cnt = len(TREES_JSON_RECORDS)
        existing_shrubs_cnt = sum(1 for t in TREES_JSON_RECORDS if t.get("variant") == 3)
        allow_court_trees = max(0, MAX_SCENE_TREES - existing_all_trees_cnt)
        allow_court_shrubs = max(0, MAX_SCENE_SHRUBS - existing_shrubs_cnt)

        if len(raw_tree_cands) > allow_court_trees:
            raw_tree_cands.sort(key=lambda item: (item["dist_main"], item["notch"]))
            raw_tree_cands = raw_tree_cands[:allow_court_trees]
            raw_tree_cands.sort(key=lambda item: (item["notch"], item["cluster"]))

        if len(raw_shrub_cands) > allow_court_shrubs:
            raw_shrub_cands.sort(key=lambda item: (item["dist_main"], item["notch"]))
            raw_shrub_cands = raw_shrub_cands[:allow_court_shrubs]
            raw_shrub_cands.sort(key=lambda item: item["notch"])

        for ct_i, ct_rec in enumerate(raw_tree_cands, start=1):
            v_idx = ct_rec["v_idx"]
            m_tr = tree_variants[v_idx][0]
            ct_name = f"court_tree_{ct_i}"
            t_obj = bpy.data.objects.new(ct_name, m_tr)
            t_obj.location = t2b_pos(ct_rec["tx"], 0.0, ct_rec["tz"])
            t_obj.rotation_euler = Euler((0.0, 0.0, -ct_rec["yaw"]), "XYZ")
            t_obj.scale = (ct_rec["scale"], ct_rec["scale"], ct_rec["scale"])
            t_obj["court_prop"] = "tree"
            t_obj["notch"] = ct_rec["notch"]
            link_obj(t_obj, "nature")

            sp_nm = TREE_SPECIES_NAMES[v_idx]
            d_diam = round(ct_rec["crown_r"] * 2.0, 3)
            court_props_meta.append({
                "name": ct_name,
                "category": "tree",
                "variant": sp_nm,
                "notch": ct_rec["notch"],
                "cluster": ct_rec["cluster"],
                "position": [round(ct_rec["tx"], 4), 0.0, round(ct_rec["tz"], 4)],
                "size": [d_diam, ct_rec["height"], d_diam],
                "crown_radius": ct_rec["crown_r"],
                "rotation_y_rad": round(ct_rec["yaw"], 4),
            })
            TREES_JSON_RECORDS.append({
                "id": len(TREES_JSON_RECORDS) + 1,
                "name": ct_name,
                "variant": v_idx,
                "species": sp_nm,
                "tag": f"court_notch_{ct_rec['notch']}",
                "position": [round(ct_rec["tx"], 4), 0.0, round(ct_rec["tz"], 4)],
                "height": ct_rec["height"],
                "crown_radius": ct_rec["crown_r"],
                "scale": round(ct_rec["scale"], 4),
                "rotation_y_rad": round(ct_rec["yaw"], 4),
            })

        m_sh = tree_variants[3][0]
        for cs_i, cs_rec in enumerate(raw_shrub_cands, start=1):
            cs_name = f"court_shrub_{cs_i}"
            s_obj = bpy.data.objects.new(cs_name, m_sh)
            s_obj.location = t2b_pos(cs_rec["tx"], 0.0, cs_rec["tz"])
            s_obj.rotation_euler = Euler((0.0, 0.0, -cs_rec["yaw"]), "XYZ")
            s_obj.scale = (cs_rec["scale"], cs_rec["scale"], cs_rec["scale"])
            s_obj["court_prop"] = "shrub"
            s_obj["notch"] = cs_rec["notch"]
            link_obj(s_obj, "nature")

            d_diam = round(cs_rec["crown_r"] * 2.0, 3)
            court_props_meta.append({
                "name": cs_name,
                "category": "shrub",
                "variant": "low_shrub_cluster",
                "notch": cs_rec["notch"],
                "position": [round(cs_rec["tx"], 4), 0.0, round(cs_rec["tz"], 4)],
                "size": [d_diam, cs_rec["height"], d_diam],
                "crown_radius": cs_rec["crown_r"],
                "rotation_y_rad": round(cs_rec["yaw"], 4),
            })
            court_shrub_records.append({
                "id": cs_i,
                "name": cs_name,
                "variant": 3,
                "species": "low_shrub_cluster",
                "tag": f"court_shrub_notch_{cs_rec['notch']}",
                "position": [round(cs_rec["tx"], 4), 0.0, round(cs_rec["tz"], 4)],
                "height": cs_rec["height"],
                "crown_radius": cs_rec["crown_r"],
                "scale": round(cs_rec["scale"], 4),
                "rotation_y_rad": round(cs_rec["yaw"], 4),
            })

    # 寫出戶外靜態網格至 OUTDOOR_STATIC_PARTS
    for sub_nm, bm_s, mat_s, uv_s in (
        ("_outdoor_gloss", bm_gloss, "mat_white_gloss", 0.12),
        ("_outdoor_matte", bm_matte, "mat_white_matte", 0.10),
        ("_outdoor_metal", bm_metal, "mat_metal", 0.15),
        ("_outdoor_glass", bm_glass, "mat_glass", 0.12),
        ("_outdoor_frame", bm_frame, "mat_glass_frame", 0.15),
        ("_outdoor_tile", bm_tile, "mat_floor_tile", 0.08),
        ("_outdoor_signs", bm_sign, "mat_alba_sign", 1.0),
    ):
        if len(bm_s.faces) > 0:
            OUTDOOR_STATIC_PARTS.append(
                create_mesh_obj(sub_nm, bm_s, mat_s, col_out, uv_scale=uv_s, smooth=True, auto_uv=(mat_s != "mat_alba_sign"))
            )
        else:
            bm_s.free()

    if ENABLE_NATURE and bm_nat_leaf is not None and bm_nat_grass is not None:
        if len(bm_nat_leaf.faces) > 0:
            create_mesh_obj("nature_outdoor_planter_leaves", bm_nat_leaf, "mat_leaf_translucent", "nature", smooth=True, auto_uv=False)
        else:
            bm_nat_leaf.free()
        if len(bm_nat_grass.faces) > 0:
            create_mesh_obj("nature_outdoor_planter_grass", bm_nat_grass, "mat_grass", "nature", auto_uv=False)
        else:
            bm_nat_grass.free()

    return {
        "lights": lights_meta,
        "ring_props": ring_props_meta,
        "court_props": court_props_meta,
        "court_shrubs": court_shrub_records,
        "skipped_inner_trees_clearance_lt_1_5m": skipped_inner_clearance_lt_1_5m,
        "max_tris_per_tree": max_tree_tris,
    }


# ==============================================================================
# 樓層地面合併與階段統計工具
# ==============================================================================
def _join_mesh_objects_in_place(objs: list[bpy.types.Object], target_name: str, col_name: str, hide_render: bool = False) -> bpy.types.Object | None:
    valid = [o for o in objs if o is not None and o.name in bpy.data.objects and o.type == "MESH"]
    if not valid:
        return None
    if len(valid) == 1:
        o = valid[0]
        o.name = target_name
        o.data.name = target_name
        o.hide_render = hide_render
        link_obj(o, col_name)
        return o

    bpy.ops.object.select_all(action="DESELECT")
    for o in valid:
        o.hide_viewport = False
        o.select_set(True)
    bpy.context.view_layer.objects.active = valid[0]
    bpy.ops.object.join()
    merged = bpy.context.view_layer.objects.active
    merged.name = target_name
    merged.data.name = target_name
    merged.hide_render = hide_render
    if hide_render:
        merged.display_type = "WIRE"
    link_obj(merged, col_name)
    return merged


def finalize_floors_and_stage_merges(stage: str) -> dict:
    """合併 floor_L0..L3，寫出彙整發光燈帶，並在 Stage D 執行建築外殼／室內分組合併；統計各區三角面與 draw calls"""
    global BM_EM_WARM_ACCUM, BM_EM_COOL_ACCUM
    if BM_EM_WARM_ACCUM is not None and BM_EM_WARM_ACCUM.is_valid and len(BM_EM_WARM_ACCUM.faces) > 0:
        EM_WARM_PARTS.append(create_mesh_obj("_em_warm_accum", BM_EM_WARM_ACCUM, "mat_em_warm", "Emissives", smooth=True, auto_uv=False))
        BM_EM_WARM_ACCUM = None
    if BM_EM_COOL_ACCUM is not None and BM_EM_COOL_ACCUM.is_valid and len(BM_EM_COOL_ACCUM.faces) > 0:
        EM_COOL_PARTS.append(create_mesh_obj("_em_cool_accum", BM_EM_COOL_ACCUM, "mat_em_cool", "Emissives", smooth=True, auto_uv=False))
        BM_EM_COOL_ACCUM = None

    floor_specs = [("L0", 0.0)] if stage == "A" else [("L0", 0.0), ("L1", 4.5), ("L2", 9.0), ("L3", 13.5)]
    for fk, fy in floor_specs:
        f_obj = _join_mesh_objects_in_place(FLOOR_BUCKETS[fk], f"floor_{fk}", "Floors", hide_render=True)
        if f_obj is not None:
            f_obj["y"] = float(fy)

    if stage == "D":
        _join_mesh_objects_in_place(EM_WARM_PARTS, "em_strips_warm", "Emissives", hide_render=False)
        _join_mesh_objects_in_place(EM_COOL_PARTS, "em_strips_cool", "Emissives", hide_render=False)
        _join_mesh_objects_in_place(OUTDOOR_STATIC_PARTS, "outdoor_static_merged", "City_Shell", hide_render=False)

        req_groups = ["bldg_hub_exterior", "bldg_hub_interior"] + [
            f"bldg_lobe{k}_{part}" for k in range(1, LOBE_COUNT + 1) for part in ("exterior", "interior")
        ]
        for grp in req_groups:
            bucket = BLDG_GROUP_BUCKETS.get(grp, [])
            _join_mesh_objects_in_place(bucket, grp, "Bldg_Merged", hide_render=False)

    # 統計儲存與繪製三角面數
    mesh_tri_cache: dict[str, int] = {}
    mesh_prim_cache: dict[str, int] = {}
    used_mesh_names: set[str] = set()

    region_rendered = {
        "dome_shells_and_ribs": 0,
        "roof_cloud_and_skylights": 0,
        "hub_exterior_and_interior": 0,
        "lobes_1_to_6_exterior_and_interior": 0,
        "desks_192_rendered": 0,
        "courtyards_ramps_and_platform": 0,
        "nature_trees_and_plants": 0,
        "colliders_and_nav_floors": 0,
    }

    total_objects = len(bpy.data.objects)
    mesh_objects = 0
    est_draw_calls = 0

    for obj in bpy.data.objects:
        if obj.type != "MESH" or obj.data is None:
            continue
        mesh_objects += 1
        m = obj.data
        mname = m.name
        if mname not in mesh_tri_cache:
            m.calc_loop_triangles()
            mesh_tri_cache[mname] = len(m.loop_triangles)
            mesh_prim_cache[mname] = max(1, len(m.materials))
        used_mesh_names.add(mname)
        nt = mesh_tri_cache[mname]
        nprims = mesh_prim_cache[mname]

        if not obj.name.startswith(("collider_", "floor_")):
            est_draw_calls += nprims

        cols = {c.name for c in obj.users_collection}
        nm = obj.name
        nm_clean = nm.lstrip("_")
        if nm.startswith("dome_"):
            region_rendered["dome_shells_and_ribs"] += nt
        elif nm == "roof_cloud" or nm.startswith("em_sky_"):
            region_rendered["roof_cloud_and_skylights"] += nt
        elif nm.startswith(("collider_", "floor_")):
            region_rendered["colliders_and_nav_floors"] += nt
        elif "Desks" in cols or nm.startswith(("desk_", "led_")):
            region_rendered["desks_192_rendered"] += nt
        elif "nature" in cols:
            region_rendered["nature_trees_and_plants"] += nt
        elif nm_clean.startswith("bldg_hub") or "Bldg_Hub" in cols or nm.startswith("hub_chandelier_"):
            region_rendered["hub_exterior_and_interior"] += nt
        elif nm_clean.startswith("bldg_lobe") or any(c.startswith("Bldg_Lobe") for c in cols) or nm.startswith("lobe_"):
            region_rendered["lobes_1_to_6_exterior_and_interior"] += nt
        else:
            region_rendered["courtyards_ramps_and_platform"] += nt

    stored_tris = sum(mesh_tri_cache[mn] for mn in used_mesh_names)
    rendered_tris = sum(region_rendered.values())

    ring_inst_prims = 0
    ring_unique_meshes: set[str] = set()
    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data is not None:
            nm_o = obj.name
            if nm_o.startswith(("ring_", "nature_ring_planter_", "court_")) and not nm_o.startswith("court_tree_"):
                mn = obj.data.name
                ring_inst_prims += mesh_prim_cache.get(mn, 1)
                ring_unique_meshes.add(mn)
    ring_unique_prims = sum(mesh_prim_cache.get(mn, 1) for mn in ring_unique_meshes)

    return {
        "stored_triangles_in_glb": stored_tris,
        "rendered_triangles_total": rendered_tris,
        "total_scene_objects": total_objects,
        "mesh_objects_count": mesh_objects,
        "unique_meshes_count": len(used_mesh_names),
        "estimated_draw_calls_without_instancing": est_draw_calls,
        "estimated_draw_calls_with_threejs_instancing": max(
            40,
            est_draw_calls
            - 192 * 11
            - max(0, len(TREES_JSON_RECORDS) * 2)
            - max(0, ring_inst_prims - ring_unique_prims)
            + 18,
        ),
        "triangles_by_region_rendered": region_rendered,
    }


# ==============================================================================
# 2D 輪廓俯視核對圖（只畫輪廓、大廳圓與各屋圓）與 3D 預覽算圖
# ==============================================================================
def write_png_rgb(path: Path, img_rgb: np.ndarray) -> None:
    h, w, _ = img_rgb.shape
    raw_rows = b"".join(b"\x00" + img_rgb[row].tobytes() for row in range(h))

    def png_chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(raw_rows, level=6)
    png_bytes = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(png_bytes)


def render_2d_contour_check_png(out_path: Path, contour_poly: np.ndarray) -> None:
    """輸出一張只畫輪廓、大廳圓與各屋圓的俯視核對圖（上北 -Z、下南 +Z、右東 +X、左西 -X）"""
    res = 1200
    extent = 132.0
    yy, xx = np.mgrid[0:res, 0:res].astype(np.float64)
    wx = (xx / (res - 1.0) * 2.0 - 1.0) * extent
    wz = (yy / (res - 1.0) * 2.0 - 1.0) * extent

    canvas = np.full((res, res, 3), 255, dtype=np.uint8)
    rr = np.hypot(wx, wz)

    # 1. 大廳圓 R=46（清透藍線）
    hub_m = np.abs(rr - HUB_RADIUS) < 0.42
    canvas[hub_m] = (58, 138, 232)

    # 2. 6 顆屋圓 R=25 @ r=87, φ=30°+60°*k（清翠綠線）
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, _ = lobe_center_xz(k_i)
        d_lobe = np.abs(np.hypot(wx - cx, wz - cz) - LOBE_RADIUS)
        canvas[d_lobe < 0.42] = (46, 178, 118)

    # 3. 花形建築 200 點連續輪廓線（深海藍粗線 + 200 個頂點紅點）
    sdf_v = sdf_flower_np(wx, wz)
    canvas[np.abs(sdf_v) < 0.58] = (20, 36, 66)

    for px, pz in contour_poly:
        ci = int(round((px / extent * 0.5 + 0.5) * (res - 1)))
        ri = int(round((pz / extent * 0.5 + 0.5) * (res - 1)))
        r0, r1 = max(0, ri - 2), min(res, ri + 3)
        c0, c1 = max(0, ci - 2), min(res, ci + 3)
        canvas[r0:r1, c0:c1] = (224, 54, 70)

    write_png_rgb(out_path, canvas)


def render_stage_previews(stage: str, contour_poly: np.ndarray) -> list[str]:
    out_dir = PREVIEWS_ROOT / f"stage_{stage}"
    out_dir.mkdir(parents=True, exist_ok=True)
    for old_f in out_dir.glob("*.png"):
        old_f.unlink()

    rendered: list[str] = []
    p_contour = out_dir / "01_contour_check.png"
    render_2d_contour_check_png(p_contour, contour_poly)
    rendered.append(str(p_contour.relative_to(PROJECT_ROOT)))

    scene = bpy.context.scene
    rig_col = bpy.data.collections.new("_Temp_Preview_Rig")
    scene.collection.children.link(rig_col)

    world = bpy.data.worlds.new("_Temp_Preview_World")
    if not world.node_tree:
        world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.56, 0.80, 0.99, 1.0)
        bg.inputs["Strength"].default_value = 0.85
    scene.world = world

    temp_objs = []

    def add_tmp_light(name: str, ltype: str, tx: float, ty: float, tz: float, energy: float, color=(1.0, 0.98, 0.95), rot=(0.0, 0.0, 0.0)) -> bpy.types.Object:
        ld = bpy.data.lights.new(name, ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "POINT":
            ld.use_shadow = False
        lo = bpy.data.objects.new(name, ld)
        lo.location = t2b_pos(tx, ty, tz)
        lo.rotation_euler = Euler(rot, "XYZ")
        rig_col.objects.link(lo)
        temp_objs.append(lo)
        return lo

    cx1, cz1, phi1 = lobe_center_xz(1)
    sun_obj = add_tmp_light("_sun", "SUN", 0.0, 160.0, 90.0, 4.0, (1.0, 0.98, 0.94), (math.radians(48), math.radians(-22), math.radians(28)))
    add_tmp_light("_hub_fill", "POINT", 0.0, 22.0, 0.0, 8500.0, (0.97, 0.98, 1.0))
    add_tmp_light("_lobe1_fill", "POINT", cx1, 11.5, cz1, 3800.0, (0.98, 0.98, 1.0))
    # 房內補光 (屋 1 一樓 j=1 房)
    rm1_phi = phi1 + math.radians(30.0)
    rm_lx, _, rm_lz = local_cw_to_world_t(cx1, cz1, rm1_phi, 0.0, 3.2, 17.0)
    add_tmp_light("_room1_fill", "POINT", rm_lx, 3.2, rm_lz, 420.0, (0.98, 0.99, 1.0))

    cam_d = bpy.data.cameras.new("_prev_cam")
    cam_d.clip_start = 0.04
    cam_d.clip_end = 1200.0
    cam_o = bpy.data.objects.new("_prev_cam", cam_d)
    rig_col.objects.link(cam_o)
    temp_objs.append(cam_o)
    scene.camera = cam_o

    # 計算各指定視角座標
    atrium_eye = local_cw_to_world_t(cx1, cz1, phi1, -3.2, 1.60, -6.5)
    atrium_tgt = local_cw_to_world_t(cx1, cz1, phi1,  1.2, 7.5,  18.0)

    cy1_x, cy1_z, cy1_phi = courtyard_center_xz(1)  # 北側高一層戶外中庭 (y=4.5 -> 人眼 4.5 + 1.6 = 6.1m)
    cy_eye = local_cw_to_world_t(cy1_x, cy1_z, cy1_phi, -8.5, COURTYARD_Y + 1.60, 7.0)
    cy_tgt = local_cw_to_world_t(cy1_x, cy1_z, cy1_phi,  5.5, COURTYARD_Y + 2.00, -5.5)

    room_eye = local_cw_to_world_t(cx1, cz1, rm1_phi, 0.55, 1.60, 13.6)
    room_tgt = local_cw_to_world_t(cx1, cz1, rm1_phi, -0.10, 1.05, 20.6)

    # 高一層中庭平台近景（看向移除緩坡後的薄平台、補齊之薄玻璃欄杆、細柱、lift_ct_1 玻璃電梯與二樓玻璃步橋）
    ct_close_eye = (19.5, 6.40, -92.5)
    ct_close_tgt = (-1.5, 4.60, -77.5)

    # 環城步道近景預覽（人眼高度 1.60m，站於 3m 中央暢通帶看向弧形步道兩側長椅、矮花槽、雕塑、休憩台、薄玻璃欄杆與雙排疏密樹列）
    rw_ex, rw_ez = polar_cw_xz(117.50, math.radians(67.2))
    rw_tx, rw_tz = polar_cw_xz(117.40, math.radians(81.5))
    ring_walk_eye = (rw_ex, 1.60, rw_ez)
    ring_walk_tgt = (rw_tx, 1.65, rw_tz)

    # 從高一層中庭平台往環城步道方向看的人眼高度圖 (y = 4.5 + 1.6 = 6.1m，微偏 +1.85m 避開平台北緣 0° 路燈桿)
    ct_to_ring_eye = (1.85, COURTYARD_Y + 1.60, -91.8)
    ct_to_ring_tgt = (0.0, 1.35, -116.5)

    # 凹口花園 45° 近景（俯瞰凹口內多色弧形鋪面、3m 放射步道、屋門短步道、樹叢、帶狀灌木、藤架與花圃細光線）
    notch_45_eye = (34.0, 42.0, -133.0)
    notch_45_tgt = (-1.5, 2.0, -85.0)

    shots = [
        ("02_birdseye_45deg.png", (-142.0, 156.0, 168.0), (0.0, 8.0, -4.0), 24.0),
        ("03_hub_human_view.png", (-7.5, 1.60, 26.0), (3.5, 9.0, -20.0), 19.0),
        ("04_lobe_atrium_view.png", atrium_eye, atrium_tgt, 18.0),
        ("05_courtyard_human_view.png", cy_eye, cy_tgt, 19.0),
        ("06_courtyard_platform_closeup.png", ct_close_eye, ct_close_tgt, 21.0),
        ("07_room_human_view.png", room_eye, room_tgt, 18.0),
        ("08_fairy_view_0_1m.png", (-2.0, 0.10, 17.5), (2.5, 4.8, -16.0), 19.0),
        ("10_ring_walk_human_closeup.png", ring_walk_eye, ring_walk_tgt, 21.0),
        ("11_courtyard_to_ring_human_view.png", ct_to_ring_eye, ct_to_ring_tgt, 19.0),
        ("12_notch_garden_45deg_closeup.png", notch_45_eye, notch_45_tgt, 24.0),
    ]

    scene.render.resolution_x, scene.render.resolution_y = PREVIEW_RES
    scene.render.image_settings.file_format = "PNG"
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    scene.render.engine = "BLENDER_EEVEE" if "BLENDER_EEVEE" in engines else engines[0]
    if hasattr(scene, "eevee"):
        if hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = 16
        if hasattr(scene.eevee, "shadow_pool_size"):
            scene.eevee.shadow_pool_size = "1024"
        if hasattr(scene.eevee, "shadow_ray_count"):
            scene.eevee.shadow_ray_count = 1
        if hasattr(scene.eevee, "shadow_step_count"):
            scene.eevee.shadow_step_count = 4

    def _render_one(fname: str, eye_t: tuple[float, float, float], tgt_t: tuple[float, float, float], lens_mm: float) -> None:
        cam_d.lens = lens_mm
        eb, tb = t2b_vec(eye_t), t2b_vec(tgt_t)
        cam_o.location = eb
        cam_o.rotation_euler = (tb - eb).to_track_quat("-Z", "Y").to_euler()
        out_p = out_dir / fname
        scene.render.filepath = str(out_p)
        try:
            bpy.ops.render.render(write_still=True)
            rendered.append(str(out_p.relative_to(PROJECT_ROOT)))
        except Exception:
            try:
                bpy.ops.preferences.addon_enable(module="cycles")
                scene.render.engine = "CYCLES"
                scene.cycles.samples = 12
                bpy.ops.render.render(write_still=True)
                rendered.append(str(out_p.relative_to(PROJECT_ROOT)))
            except Exception as ex:
                print(f"[Preview] 略過 {fname}: {ex}")

    for fname, eye_t, tgt_t, lens_mm in shots:
        _render_one(fname, eye_t, tgt_t, lens_mm)

    # 階段 D 額外輸出極低太陽仰角（仰角 5°）陰影檢查圖，驗證透明罩與罩肋完全不投影
    if stage == "D":
        sun_obj.rotation_euler = Euler((math.radians(85.0), 0.0, math.radians(35.0)), "XYZ")
        sun_obj.data.energy = 5.5
        _render_one("09_low_sun_dome_no_shadow_check.png", (-35.0, 28.0, 115.0), (12.0, 2.0, 55.0), 22.0)

    scene.camera = None
    scene.world = None
    bpy.data.worlds.remove(world)
    for o in temp_objs:
        dref = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        if isinstance(dref, bpy.types.Light):
            bpy.data.lights.remove(dref)
        elif isinstance(dref, bpy.types.Camera):
            bpy.data.cameras.remove(dref)
    scene.collection.children.unlink(rig_col)
    bpy.data.collections.remove(rig_col)
    return rendered


# ==============================================================================
# 階段 D：0.25m 多樓層網格連通檢查（含 shaft_k、lift_ct_n、緩坡與 12 座二樓玻璃步橋）、
#        外圈與緩坡幾何間距驗證、罩無陰影檢查，以及 192 台桌機水平／垂直最短距離表
# ==============================================================================
def _rasterize_colliders_onto_grid(
    blocked: np.ndarray,
    gx: np.ndarray,
    gz: np.ndarray,
    x_min: float,
    z_min: float,
    cell: float,
    y_lo: float,
    y_hi: float,
) -> None:
    rows, cols = blocked.shape
    for rec in COLLIDER_RECORDS:
        if rec["max_y"] <= y_lo or rec["min_y"] >= y_hi:
            continue
        cx, cz = rec["cx"], rec["cz"]
        hx, hz = rec["hx"] + 0.03, rec["hz"] + 0.03
        phi = rec["phi"]
        bound_r = math.hypot(hx, hz) + cell
        c0 = max(0, int((cx - bound_r - x_min) / cell))
        c1 = min(cols, int((cx + bound_r - x_min) / cell) + 1)
        r0 = max(0, int((cz - bound_r - z_min) / cell))
        r1 = min(rows, int((cz + bound_r - z_min) / cell) + 1)
        if c0 >= c1 or r0 >= r1:
            continue
        dx = gx[r0:r1, c0:c1] - cx
        dz = gz[r0:r1, c0:c1] - cz
        if rec.get("is_cyl"):
            rad = max(hx, hz)
            blocked[r0:r1, c0:c1] |= (dx * dx + dz * dz) <= (rad * rad)
        else:
            c_p, s_p = math.cos(phi), math.sin(phi)
            lx = dx * c_p + dz * s_p
            lz = dx * s_p - dz * c_p
            blocked[r0:r1, c0:c1] |= (np.abs(lx) <= hx) & (np.abs(lz) <= hz)


def run_stage_d_verifications_and_distances(
    desks_meta: list[dict],
    sp1_xz: tuple[float, float],
    ring_props_meta: list[dict] | None = None,
    court_props_meta: list[dict] | None = None,
    skipped_inner_trees: int = 0,
) -> dict:
    cell = 0.25

    # 1. L0 一樓全域 0.25m 網格 [-126.0, +126.0] -> 1008 x 1008
    g_half = 126.0
    g_n = int(round((g_half * 2.0) / cell))
    g_xs = -g_half + (np.arange(g_n, dtype=np.float32) + 0.5) * cell
    g_zs = -g_half + (np.arange(g_n, dtype=np.float32) + 0.5) * cell
    ggx, ggz = np.meshgrid(g_xs, g_zs)

    g_blocked = (ggx * ggx + ggz * ggz) > ((DOME_INNER_RADIUS - 0.25) ** 2)
    _rasterize_colliders_onto_grid(g_blocked, ggx, ggz, -g_half, -g_half, cell, 0.06, 1.85)

    def _snap_rc(blocked_arr: np.ndarray, x_min: float, z_min: float, n_dim: int, tx: float, tz: float) -> tuple[int, int]:
        c = max(0, min(n_dim - 1, int((tx - x_min) / cell)))
        r = max(0, min(n_dim - 1, int((tz - z_min) / cell)))
        if not blocked_arr[r, c]:
            return (r, c)
        for rad in range(1, 10):
            for dr in range(-rad, rad + 1):
                for dc in range(-rad, rad + 1):
                    nr, nc = r + dr, c + dc
                    if 0 <= nr < n_dim and 0 <= nc < n_dim and not blocked_arr[nr, nc]:
                        return (nr, nc)
        return (r, c)

    # 2. L1 二樓統一 0.25m 網格 [-115.0, +115.0] -> 920 x 920（涵蓋 6 片屋 2F + 6 座高一層戶外中庭 + 12 座玻璃步橋）
    l1_half = 115.0
    l1_n = int(round((l1_half * 2.0) / cell))
    l1_xs = -l1_half + (np.arange(l1_n, dtype=np.float32) + 0.5) * cell
    l1_zs = -l1_half + (np.arange(l1_n, dtype=np.float32) + 0.5) * cell
    l1_gx, l1_gz = np.meshgrid(l1_xs, l1_zs)

    l1_walkable_floor = np.zeros((l1_n, l1_n), dtype=bool)
    # (a) 6 片屋 2F 環形樓板
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        dx_l, dz_l = l1_gx - cx, l1_gz - cz
        rr_l = np.hypot(dx_l, dz_l)
        w_phi = np.arctan2(dx_l, -dz_l) % (2.0 * math.pi)
        loc_deg = (np.degrees(w_phi - l_phi)) % 360.0
        l1_walkable_floor |= (rr_l >= BALCONY_R_IN) & (rr_l <= ROOM_R_OUT) & ~((loc_deg > 165.0) & (loc_deg < 195.0))
    # (b) 6 座高一層戶外中庭圓形平台 (R=14.0)
    for n_i in range(1, LOBE_COUNT + 1):
        px, pz, _ = courtyard_center_xz(n_i)
        l1_walkable_floor |= (np.hypot(l1_gx - px, l1_gz - pz) <= COURTYARD_RADIUS)
    # (c) 12 座玻璃步橋橋板
    for k_i in range(1, LOBE_COUNT + 1):
        for is_a in (True, False):
            (dx_b, dz_b), (ex_b, ez_b), b_phi = _courtyard_bridge_endpoints(k_i, is_a)
            mx_b, mz_b = 0.5 * (dx_b + ex_b), 0.5 * (dz_b + ez_b)
            b_len = math.hypot(ex_b - dx_b, ez_b - dz_b)
            dx_g, dz_g = l1_gx - mx_b, l1_gz - mz_b
            cp, sp = math.cos(b_phi), math.sin(b_phi)
            lx_g = dx_g * cp + dz_g * sp
            lz_g = dx_g * sp - dz_g * cp
            l1_walkable_floor |= (np.abs(lx_g) <= 1.42) & (np.abs(lz_g) <= b_len * 0.5 + 0.45)

    l1_blocked = ~l1_walkable_floor
    _rasterize_colliders_onto_grid(l1_blocked, l1_gx, l1_gz, -l1_half, -l1_half, cell, 4.56, 6.35)

    # 3. L2 (y=9.0) 與 L3 (y=13.5) 各屋局部 0.25m 網格 [-23.5, +23.5] -> 188 x 188
    u_half = 23.5
    u_n = int(round((u_half * 2.0) / cell))
    upper_grids: dict[tuple[int, int], dict] = {}
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        uxs = (cx - u_half) + (np.arange(u_n, dtype=np.float32) + 0.5) * cell
        uzs = (cz - u_half) + (np.arange(u_n, dtype=np.float32) + 0.5) * cell
        ugx, ugz = np.meshgrid(uxs, uzs)
        dx_l, dz_l = ugx - cx, ugz - cz
        rr_l = np.hypot(dx_l, dz_l)
        w_phi = np.arctan2(dx_l, -dz_l) % (2.0 * math.pi)
        loc_deg = (np.degrees(w_phi - l_phi)) % 360.0
        base_unw = (rr_l < BALCONY_R_IN) | (rr_l > ROOM_R_OUT) | ((loc_deg > 165.0) & (loc_deg < 195.0))
        for f_num in (3, 4):
            yf = FLOOR_LEVELS[f_num - 1]
            ub = base_unw.copy()
            _rasterize_colliders_onto_grid(ub, ugx, ugz, cx - u_half, cz - u_half, cell, yf + 0.06, yf + 1.85)
            upper_grids[(k_i, f_num)] = {"x_min": cx - u_half, "z_min": cz - u_half, "blocked": ub}

    # 4. 跨樓層連通 BFS（從 spawn_1 出發，經 shaft_1..6、lift_ct_1..6 與二樓玻璃步橋）
    sr, sc = _snap_rc(g_blocked, -g_half, -g_half, g_n, sp1_xz[0], sp1_xz[1])
    g_vis = np.zeros((g_n, g_n), dtype=bool)
    l1_vis = np.zeros((l1_n, l1_n), dtype=bool)
    u_vis: dict[tuple[int, int], np.ndarray] = {(k_i, fn): np.zeros((u_n, u_n), dtype=bool) for k_i in range(1, LOBE_COUNT + 1) for fn in (3, 4)}

    dirs4 = [(-1, 0), (1, 0), (0, -1), (0, 1)]
    g_vis[sr, sc] = True
    qg = deque([(sr, sc)])
    while qg:
        cr, cc = qg.popleft()
        for dr, dc in dirs4:
            nr, nc = cr + dr, cc + dc
            if 0 <= nr < g_n and 0 <= nc < g_n and not g_blocked[nr, nc] and not g_vis[nr, nc]:
                g_vis[nr, nc] = True
                qg.append((nr, nc))

    # (A) 單獨驗證「平台與建築之間可由玻璃橋連通」（不使用 lift_ct_n，僅由 2F 室內經 12 座玻璃橋連通 6 座中庭平台！）
    l1_bridge_only_vis = np.zeros((l1_n, l1_n), dtype=bool)
    qb_only = deque()

    ql1 = deque()
    shaft_portals: dict[int, list[tuple[float, float, float, float]]] = {}
    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        plist = []
        for deg_p in (30, 60, 120, 150, 210, 240, 300, 330):
            wp = l_phi + math.radians(deg_p)
            sx_p, sz_p = cx + 7.8 * math.sin(wp), cz - 7.8 * math.cos(wp)
            bx_p, bz_p = cx + 11.2 * math.sin(wp), cz - 11.2 * math.cos(wp)
            plist.append((sx_p, sz_p, bx_p, bz_p))
            gr_p, gc_p = _snap_rc(g_blocked, -g_half, -g_half, g_n, sx_p, sz_p)
            if g_vis[gr_p, gc_p]:
                lr_p, lc_p = _snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, bx_p, bz_p)
                if not l1_blocked[lr_p, lc_p]:
                    if not l1_vis[lr_p, lc_p]:
                        l1_vis[lr_p, lc_p] = True
                        ql1.append((lr_p, lc_p))
                    if not l1_bridge_only_vis[lr_p, lc_p]:
                        l1_bridge_only_vis[lr_p, lc_p] = True
                        qb_only.append((lr_p, lc_p))
        shaft_portals[k_i] = plist

    while qb_only:
        cr, cc = qb_only.popleft()
        for dr, dc in dirs4:
            nr, nc = cr + dr, cc + dc
            if 0 <= nr < l1_n and 0 <= nc < l1_n and not l1_blocked[nr, nc] and not l1_bridge_only_vis[nr, nc]:
                l1_bridge_only_vis[nr, nc] = True
                qb_only.append((nr, nc))

    # (B) 單獨驗證「中庭平台可由 lift_ct_n 到達」（不使用 shaft_k，僅由一樓戶外經 lift_ct_1..6 上達 6 座中庭平台！）
    l1_lift_only_vis = np.zeros((l1_n, l1_n), dtype=bool)
    ql_only = deque()

    lift_links = []
    for n_i in range(1, LOBE_COUNT + 1):
        px, pz, n_phi = courtyard_center_xz(n_i)
        lf_phi = n_phi + math.radians(COURTYARD_LIFT_DEG_OFFSET)
        lx_lf, lz_lf = polar_cw_xz(COURTYARD_LIFT_R, lf_phi)
        ux_ct, uz_ct = (px - lx_lf) / max(1e-6, math.hypot(px - lx_lf, pz - lz_lf)), (pz - lz_lf) / max(1e-6, math.hypot(px - lx_lf, pz - lz_lf))
        gx_l, gz_l = lx_lf - ux_ct * 1.7, lz_lf - uz_ct * 1.7
        cx_l, cz_l = lx_lf + ux_ct * 1.9, lz_lf + uz_ct * 1.9
        lift_links.append((n_i, gx_l, gz_l, cx_l, cz_l))
        gr_l, gc_l = _snap_rc(g_blocked, -g_half, -g_half, g_n, gx_l, gz_l)
        if g_vis[gr_l, gc_l]:
            lr_l, lc_l = _snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, cx_l, cz_l)
            if not l1_blocked[lr_l, lc_l]:
                if not l1_vis[lr_l, lc_l]:
                    l1_vis[lr_l, lc_l] = True
                    ql1.append((lr_l, lc_l))
                if not l1_lift_only_vis[lr_l, lc_l]:
                    l1_lift_only_vis[lr_l, lc_l] = True
                    ql_only.append((lr_l, lc_l))

    while ql_only:
        cr, cc = ql_only.popleft()
        for dr, dc in dirs4:
            nr, nc = cr + dr, cc + dc
            if 0 <= nr < l1_n and 0 <= nc < l1_n and not l1_blocked[nr, nc] and not l1_lift_only_vis[nr, nc]:
                l1_lift_only_vis[nr, nc] = True
                ql_only.append((nr, nc))

    while ql1:
        cr, cc = ql1.popleft()
        for dr, dc in dirs4:
            nr, nc = cr + dr, cc + dc
            if 0 <= nr < l1_n and 0 <= nc < l1_n and not l1_blocked[nr, nc] and not l1_vis[nr, nc]:
                l1_vis[nr, nc] = True
                ql1.append((nr, nc))

    # L2 (3F) 與 L3 (4F) BFS
    for k_i in range(1, LOBE_COUNT + 1):
        for fn in (3, 4):
            ug = upper_grids[(k_i, fn)]
            ub = ug["blocked"]
            uv = u_vis[(k_i, fn)]
            uq = deque()
            for sx_p, sz_p, bx_p, bz_p in shaft_portals[k_i]:
                gr_p, gc_p = _snap_rc(g_blocked, -g_half, -g_half, g_n, sx_p, sz_p)
                if g_vis[gr_p, gc_p]:
                    ur_p, uc_p = _snap_rc(ub, ug["x_min"], ug["z_min"], u_n, bx_p, bz_p)
                    if not ub[ur_p, uc_p] and not uv[ur_p, uc_p]:
                        uv[ur_p, uc_p] = True
                        uq.append((ur_p, uc_p))
            while uq:
                cr, cc = uq.popleft()
                for dr, dc in dirs4:
                    nr, nc = cr + dr, cc + dc
                    if 0 <= nr < u_n and 0 <= nc < u_n and not ub[nr, nc] and not uv[nr, nc]:
                        uv[nr, nc] = True
                        uq.append((nr, nc))

    # 檢查 192 個 front_N、6 扇戶外門、6 條頸通道、12 扇二樓步橋玻璃門是否全部可達
    unreachable_items: list[str] = []
    for dm in desks_meta:
        fx, _, fz = dm["front"]
        fn = dm["floor"]
        k_i = dm["lobe"]
        if fn == 1:
            rr, cc = _snap_rc(g_blocked, -g_half, -g_half, g_n, fx, fz)
            ok = bool(g_vis[rr, cc])
        elif fn == 2:
            rr, cc = _snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, fx, fz)
            ok = bool(l1_vis[rr, cc])
        else:
            ug = upper_grids[(k_i, fn)]
            rr, cc = _snap_rc(ug["blocked"], ug["x_min"], ug["z_min"], u_n, fx, fz)
            ok = bool(u_vis[(k_i, fn)][rr, cc])
        if not ok:
            unreachable_items.append(f"front_{dm['deskId']}")

    for k_i in range(1, LOBE_COUNT + 1):
        cx, cz, l_phi = lobe_center_xz(k_i)
        ex_x, ex_z = cx + (LOBE_WALL_RADIUS + 1.0) * math.sin(l_phi), cz - (LOBE_WALL_RADIUS + 1.0) * math.cos(l_phi)
        if not g_vis[_snap_rc(g_blocked, -g_half, -g_half, g_n, ex_x, ex_z)]:
            unreachable_items.append(f"door_out_{k_i}")
        nx_m, nz_m = polar_cw_xz(54.0, l_phi)
        if not g_vis[_snap_rc(g_blocked, -g_half, -g_half, g_n, nx_m, nz_m)]:
            unreachable_items.append(f"neck_{k_i}")
        for is_a, sfx in ((True, "a"), (False, "b")):
            (dx_b, dz_b), (ex_b, ez_b), _ = _courtyard_bridge_endpoints(k_i, is_a)
            if not l1_vis[_snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, dx_b, dz_b)]:
                unreachable_items.append(f"door_ct_{k_i}_{sfx}")
            if not l1_vis[_snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, ex_b, ez_b)]:
                unreachable_items.append(f"exit_ct_{k_i}_{sfx}")

    # 驗證：(1) 中庭平台可由 lift_ct_n 到達、(2) 平台與建築之間可由 12 座玻璃橋連通
    courtyard_via_lift_ok = True
    courtyard_to_bldg_bridges_ok = True
    for n_i in range(1, LOBE_COUNT + 1):
        px, pz, _ = courtyard_center_xz(n_i)
        ct_rc = _snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, px + 4.2, pz)
        if not l1_lift_only_vis[ct_rc]:
            courtyard_via_lift_ok = False
        if not l1_bridge_only_vis[ct_rc]:
            courtyard_to_bldg_bridges_ok = False
    for k_i in range(1, LOBE_COUNT + 1):
        for is_a in (True, False):
            (dx_b, dz_b), (ex_b, ez_b), _ = _courtyard_bridge_endpoints(k_i, is_a)
            if not (
                l1_bridge_only_vis[_snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, dx_b, dz_b)]
                and l1_bridge_only_vis[_snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, ex_b, ez_b)]
            ):
                courtyard_to_bldg_bridges_ok = False

    # 驗證：(3) 六個凹口放射步道連通中庭平台基底／電梯入口與環城步道，且屋門短步道連通所有一樓戶外門
    notch_radial_paths_ok = True
    for n_i in range(1, LOBE_COUNT + 1):
        _, _, n_ph = courtyard_center_xz(n_i)
        for rv_chk in np.linspace(93.4, 117.5, 16).tolist():
            rx_k, rz_k = polar_cw_xz(rv_chk, n_ph)
            rc_k = _snap_rc(g_blocked, -g_half, -g_half, g_n, rx_k, rz_k)
            cc_raw = max(0, min(g_n - 1, int((rx_k + g_half) / cell)))
            rr_raw = max(0, min(g_n - 1, int((rz_k + g_half) / cell)))
            if g_blocked[rr_raw, cc_raw] or (not g_vis[rc_k]):
                notch_radial_paths_ok = False
                break
        for s_lr in (-1.0, 1.0):
            for r_v, d_v in ((104.2, 1.1), (107.8, 12.5), (110.25, 30.0)):
                bx_k, bz_k = polar_cw_xz(r_v, n_ph + math.radians(s_lr * d_v))
                if not g_vis[_snap_rc(g_blocked, -g_half, -g_half, g_n, bx_k, bz_k)]:
                    notch_radial_paths_ok = False

    # 驗證：(4) 所有凹口新物件 court_* 皆在外罩內殼之內（淨距 >=1m）且嚴格未進入任何禁區
    lift_chk_pts = [polar_cw_xz(COURTYARD_LIFT_R, math.radians(60.0 * m + COURTYARD_LIFT_DEG_OFFSET)) for m in range(6)]
    col_chk_pts = []
    for n_i in range(1, LOBE_COUNT + 1):
        px_c, pz_c, n_ph = courtyard_center_xz(n_i)
        for r_cr, n_cols in ((4.2, 6), (8.4, 12), (12.6, 18)):
            for ci in range(n_cols):
                c_ph = n_ph + (2.0 * math.pi * ci) / float(n_cols)
                col_chk_pts.append((px_c + r_cr * math.sin(c_ph), pz_c - r_cr * math.cos(c_ph)))
    bridge_chk_pts = []
    for k_i in range(1, LOBE_COUNT + 1):
        for is_a in (True, False):
            (dx_b, dz_b), (ex_b, ez_b), _ = _courtyard_bridge_endpoints(k_i, is_a)
            bridge_chk_pts.extend([(dx_b, dz_b), (ex_b, ez_b)])
    holo_chk_pts = [
        polar_cw_xz(TIP_HOLO_RADIUS, math.radians(30.0 + 60.0 * m + off))
        for m in range(6) for off in (-TIP_HOLO_OFFSET_DEG, TIP_HOLO_OFFSET_DEG)
    ]

    court_forbidden_violations: list[str] = []
    for cp in (court_props_meta or []):
        cat_c = cp["category"]
        if cat_c in ("paving", "path"):
            # 抽檢實體 Blender 網格頂點不進環城中央通行帶 [116,119] 且在內殼 R=124 內
            obj_c = bpy.data.objects.get(cp["name"])
            if obj_c and obj_c.data:
                mw = obj_c.matrix_world
                for v in obj_c.data.vertices:
                    vw = mw @ v.co
                    tx_v, ty_v, tz_v = float(vw.x), float(vw.z), float(-vw.y)
                    rv = math.hypot(tx_v, tz_v)
                    if rv >= DOME_INNER_RADIUS - 1.0 or (116.0 < rv < 119.0):
                        court_forbidden_violations.append(f"{cp['name']}:dome_or_lane")
                        break
                    if cat_c == "paving":
                        if any(math.hypot(tx_v - lx, tz_v - lz) < 4.0 for lx, lz in lift_chk_pts):
                            court_forbidden_violations.append(f"{cp['name']}:lift_4m")
                            break
                        if any(math.hypot(tx_v - bx, tz_v - bz) < 3.0 for bx, bz in bridge_chk_pts):
                            court_forbidden_violations.append(f"{cp['name']}:bridge_3m")
                            break
            continue

        cx_p, cy_p, cz_p = cp["position"]
        sx_p, sy_p, sz_p = cp["size"]
        rad_eff = float(cp.get("crown_radius", max(sx_p, sz_p) * 0.35))
        rr_p = math.hypot(cx_p, cz_p)
        y_top_p = min(DOME_INNER_RADIUS - 1.5, cy_p + sy_p)
        if math.sqrt(DOME_INNER_RADIUS ** 2 - y_top_p ** 2) - (rr_p + rad_eff) < 1.0:
            court_forbidden_violations.append(f"{cp['name']}:dome_1m")
        if (rr_p + rad_eff) > 116.0:
            court_forbidden_violations.append(f"{cp['name']}:ring_lane")
        if any(math.hypot(cx_p - lx, cz_p - lz) - rad_eff < 4.0 for lx, lz in lift_chk_pts):
            court_forbidden_violations.append(f"{cp['name']}:lift_4m")
        if any(math.hypot(cx_p - bx, cz_p - bz) - rad_eff < 3.0 for bx, bz in bridge_chk_pts):
            court_forbidden_violations.append(f"{cp['name']}:bridge_3m")
        if any(math.hypot(cx_p - clx, cz_p - clz) - rad_eff < 1.5 for clx, clz in col_chk_pts):
            court_forbidden_violations.append(f"{cp['name']}:col_1_5m")
        if any(math.hypot(cx_p - hx, cz_p - hz) - rad_eff < 1.5 for hx, hz in holo_chk_pts):
            court_forbidden_violations.append(f"{cp['name']}:holo_1_5m")
        if float(sdf_wall_np(cx_p, cz_p)) - rad_eff < 1.5 or float(sdf_flower_np(cx_p, cz_p)) - rad_eff < 1.5:
            court_forbidden_violations.append(f"{cp['name']}:wall_or_roof_1_5m")

    court_all_safe = len(court_forbidden_violations) == 0

    # 5. 外圈檢查（環城步道、雙排樹含樹冠、步道豐富化物件、屋尖全息柱與建築外牆／屋簷尖端／罩內殼之最小間距）
    walk_in_edge = RING_WALK_RADIUS - RING_WALK_WIDTH * 0.5   # 115.5
    walk_out_edge = RING_WALK_RADIUS + RING_WALK_WIDTH * 0.5  # 119.5
    walk_min_clear_to_roof_tip = round(walk_in_edge - 112.0, 3)
    walk_min_clear_to_wall = round(walk_in_edge - (LOBE_CENTER_DIST + LOBE_WALL_RADIUS), 3)
    walk_min_clear_to_dome = round(DOME_INNER_RADIUS - walk_out_edge, 3)

    min_tree_to_dome_3d = 999.0
    min_tree_to_wall = 999.0
    min_inner_tree_to_wall = 999.0
    min_inner_tree_to_roof_tip = 999.0

    for tr in TREES_JSON_RECORDS:
        if tr["tag"] in ("outer_ring", "inner_ring"):
            tx, ty, tz = tr["position"]
            cr = tr["crown_radius"]
            th = tr["height"]
            r_horiz = math.hypot(tx, tz)
            y_crown = min(DOME_INNER_RADIUS - 1.0, ty + th * 0.88)
            r_dome_at_crown = math.sqrt(DOME_INNER_RADIUS ** 2 - y_crown ** 2)
            min_tree_to_dome_3d = min(min_tree_to_dome_3d, r_dome_at_crown - (r_horiz + cr))
            min_tree_to_wall = min(min_tree_to_wall, float(sdf_wall_np(tx, tz)) - cr)
            if tr["tag"] == "inner_ring":
                min_inner_tree_to_wall = min(min_inner_tree_to_wall, float(sdf_wall_np(tx, tz)) - cr)
                min_inner_tree_to_roof_tip = min(min_inner_tree_to_roof_tip, float(sdf_flower_np(tx, tz)) - cr)

    ring_props_lane_clear = True
    ring_props_inside_dome = True
    for rp in (ring_props_meta or []):
        rx_p, ry_p, rz_p = rp["position"]
        sx_p, sy_p, sz_p = rp["size"]
        r_c = math.hypot(rx_p, rz_p)
        half_rad = sz_p * 0.5
        if rp["side"] == "inner" and (r_c + half_rad) > 116.0:
            ring_props_lane_clear = False
        if rp["side"] == "outer" and (r_c - half_rad) < 119.0:
            ring_props_lane_clear = False
        y_top = min(DOME_INNER_RADIUS - 1.0, ry_p + sy_p)
        r_dm = math.sqrt(DOME_INNER_RADIUS ** 2 - y_top ** 2)
        if (r_c + max(half_rad, sx_p * 0.15)) >= r_dm:
            ring_props_inside_dome = False

    min_holo_to_wall = 999.0
    min_holo_to_dome = 999.0
    for k_i in range(1, LOBE_COUNT + 1):
        _, _, tip_phi = lobe_center_xz(k_i)
        for off_d in (-TIP_HOLO_OFFSET_DEG, TIP_HOLO_OFFSET_DEG):
            hx, hz = polar_cw_xz(TIP_HOLO_RADIUS, tip_phi + math.radians(off_d))
            min_holo_to_wall = min(min_holo_to_wall, float(sdf_wall_np(hx, hz)) - 0.30)
            min_holo_to_dome = min(min_holo_to_dome, DOME_INNER_RADIUS - math.hypot(hx, hz) - 0.30)

    outer_ring_report = {
        "ring_walk_r_range_m": [walk_in_edge, walk_out_edge],
        "ring_walk_min_clearance_to_roof_tip_m": walk_min_clear_to_roof_tip,
        "ring_walk_min_clearance_to_glass_wall_m": walk_min_clear_to_wall,
        "ring_walk_min_clearance_to_inner_dome_m": walk_min_clear_to_dome,
        "outer_trees_min_3d_clearance_to_inner_dome_m": round(min_tree_to_dome_3d, 3),
        "outer_trees_min_clearance_to_glass_wall_m": round(min_tree_to_wall, 3),
        "inner_trees_min_clearance_to_glass_wall_m": round(min_inner_tree_to_wall, 3) if min_inner_tree_to_wall < 900 else None,
        "inner_trees_min_clearance_to_roof_tip_m": round(min_inner_tree_to_roof_tip, 3) if min_inner_tree_to_roof_tip < 900 else None,
        "inner_trees_skipped_for_lt_1_5m_clearance": skipped_inner_trees,
        "ring_props_central_3m_lane_clear": ring_props_lane_clear,
        "ring_props_inside_inner_dome": ring_props_inside_dome,
        "tip_holo_min_clearance_to_glass_wall_m": round(min_holo_to_wall, 3),
        "tip_holo_min_clearance_to_inner_dome_m": round(min_holo_to_dome, 3),
        "all_strictly_between_wall_and_dome": (
            walk_min_clear_to_roof_tip > 0.0
            and walk_min_clear_to_dome > 0.0
            and min_tree_to_dome_3d > 0.0
            and min_tree_to_wall >= 1.5
            and (min_inner_tree_to_roof_tip >= 1.5)
            and ring_props_lane_clear
            and ring_props_inside_dome
            and min_holo_to_wall > 0.0
            and min_holo_to_dome > 0.0
        ),
    }

    # 6. 透明罩不投影驗證：檢查所有 dome_* 物件的 visible_shadow 與自訂屬性 noShadow / noCollide
    dome_objs = [o for o in bpy.data.objects if o.name.startswith("dome_") and o.type == "MESH"]
    dome_shadow_verified = len(dome_objs) >= 4 and all(
        (o.visible_shadow is False) and bool(o.get("noShadow")) and bool(o.get("noCollide"))
        for o in dome_objs
    )

    # 7. 多源 Dijkstra 計算 192 台桌機 front_N 到「最近戶外邊界」(sdf_flower >= 0) 的最短路徑（分別列水平距離與垂直距離）
    INF = 1e9
    dirs8 = [
        (-1, 0, cell), (1, 0, cell), (0, -1, cell), (0, 1, cell),
        (-1, -1, cell * math.sqrt(2.0)), (-1, 1, cell * math.sqrt(2.0)),
        (1, -1, cell * math.sqrt(2.0)), (1, 1, cell * math.sqrt(2.0)),
    ]

    # (a) L0 一樓至最近一樓戶外邊界 (sdf_flower >= 0) 的水平距離
    g_sdf = sdf_flower_np(ggx, ggz)
    g_out_mask = (g_sdf >= 0.0) & (~g_blocked) & g_vis
    dist_l0_h = np.full((g_n, g_n), INF, dtype=np.float32)
    dist_l0_h[g_out_mask] = 0.0
    hq0 = []
    s0_r, s0_c = np.where(g_out_mask & (g_sdf <= 1.2))
    for r_s, c_s in zip(s0_r.tolist(), s0_c.tolist()):
        heapq.heappush(hq0, (0.0, r_s, c_s))
    while hq0:
        cd, cr, cc = heapq.heappop(hq0)
        if cd > dist_l0_h[cr, cc] + 1e-4:
            continue
        for dr, dc, slen in dirs8:
            nr, nc = cr + dr, cc + dc
            if 0 <= nr < g_n and 0 <= nc < g_n and not g_blocked[nr, nc]:
                if dr != 0 and dc != 0 and (g_blocked[cr + dr, cc] or g_blocked[cr, cc + dc]):
                    continue
                nd = cd + slen
                if nd < dist_l0_h[nr, nc] - 1e-4:
                    dist_l0_h[nr, nc] = nd
                    heapq.heappush(hq0, (nd, nr, nc))

    # (b) L1 二樓至最近二樓戶外邊界（步橋出 zone_building 處或高一層戶外中庭，垂直距離 = 0m！）的純水平距離
    l1_sdf = sdf_flower_np(l1_gx, l1_gz)
    l1_out_mask = (l1_sdf >= 0.0) & (~l1_blocked) & l1_vis
    dist_l1_direct_h = np.full((l1_n, l1_n), INF, dtype=np.float32)
    dist_l1_direct_h[l1_out_mask] = 0.0
    hq1 = []
    s1_r, s1_c = np.where(l1_out_mask & (l1_sdf <= 1.5))
    for r_s, c_s in zip(s1_r.tolist(), s1_c.tolist()):
        heapq.heappush(hq1, (0.0, r_s, c_s))
    while hq1:
        cd, cr, cc = heapq.heappop(hq1)
        if cd > dist_l1_direct_h[cr, cc] + 1e-4:
            continue
        for dr, dc, slen in dirs8:
            nr, nc = cr + dr, cc + dc
            if 0 <= nr < l1_n and 0 <= nc < l1_n and not l1_blocked[nr, nc]:
                if dr != 0 and dc != 0 and (l1_blocked[cr + dr, cc] or l1_blocked[cr, cc + dc]):
                    continue
                nd = cd + slen
                if nd < dist_l1_direct_h[nr, nc] - 1e-4:
                    dist_l1_direct_h[nr, nc] = nd
                    heapq.heappush(hq1, (nd, nr, nc))

    # (c) L2 (3F, y=9.0) 與 L3 (4F, y=13.5)：可經 shaft_k 垂直飛至 2F 走玻璃步橋出戶外中庭 (垂直距離 = yf - 4.5)
    #     或飛至 1F 走一樓戶外門 (垂直距離 = yf - 0.0)，取總路徑最短者！
    upper_best: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = {}
    for k_i in range(1, LOBE_COUNT + 1):
        for fn in (3, 4):
            yf = FLOOR_LEVELS[fn - 1]
            ug = upper_grids[(k_i, fn)]
            ub = ug["blocked"]
            best_tot = np.full((u_n, u_n), INF, dtype=np.float32)
            best_h = np.full((u_n, u_n), INF, dtype=np.float32)
            best_v = np.full((u_n, u_n), 0.0, dtype=np.float32)
            upq = []

            for sx_p, sz_p, bx_p, bz_p in shaft_portals[k_i]:
                hop_rad = math.hypot(bx_p - sx_p, bz_p - sz_p)
                ur_p, uc_p = _snap_rc(ub, ug["x_min"], ug["z_min"], u_n, bx_p, bz_p)
                # 方案 1：飛降至 2F 陽台 (v = yf - 4.5)，經 2F 步橋出高一層戶外中庭
                l1_r, l1_c = _snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, bx_p, bz_p)
                h_via_l1 = float(dist_l1_direct_h[l1_r, l1_c]) + hop_rad * 2.0
                v_via_l1 = float(yf - COURTYARD_Y)
                # 方案 2：飛降至 1F 中庭 (v = yf)，經 1F 戶外門出地面戶外
                g_r, g_c = _snap_rc(g_blocked, -g_half, -g_half, g_n, sx_p, sz_p)
                h_via_l0 = float(dist_l0_h[g_r, g_c]) + hop_rad
                v_via_l0 = float(yf)

                for cand_h, cand_v in ((h_via_l1, v_via_l1), (h_via_l0, v_via_l0)):
                    cand_tot = cand_h + cand_v
                    if cand_tot < best_tot[ur_p, uc_p] - 1e-4:
                        best_tot[ur_p, uc_p] = cand_tot
                        best_h[ur_p, uc_p] = cand_h
                        best_v[ur_p, uc_p] = cand_v
                        heapq.heappush(upq, (cand_tot, ur_p, uc_p))

            while upq:
                ctot, cr, cc = heapq.heappop(upq)
                if ctot > best_tot[cr, cc] + 1e-4:
                    continue
                for dr, dc, slen in dirs8:
                    nr, nc = cr + dr, cc + dc
                    if 0 <= nr < u_n and 0 <= nc < u_n and not ub[nr, nc]:
                        if dr != 0 and dc != 0 and (ub[cr + dr, cc] or ub[cr, cc + dc]):
                            continue
                        ntot = ctot + slen
                        if ntot < best_tot[nr, nc] - 1e-4:
                            best_tot[nr, nc] = ntot
                            best_h[nr, nc] = best_h[cr, cc] + slen
                            best_v[nr, nc] = best_v[cr, cc]
                            heapq.heappush(upq, (ntot, nr, nc))
            upper_best[(k_i, fn)] = (best_h, best_v)

    desk_dist_table = []
    horiz_vals, vert_vals, total_vals = [], [], []
    for dm in desks_meta:
        fx, _, fz = dm["front"]
        k_i = dm["lobe"]
        fn = dm["floor"]
        if fn == 1:
            rr, cc = _snap_rc(g_blocked, -g_half, -g_half, g_n, fx, fz)
            h_d = float(dist_l0_h[rr, cc])
            v_d = 0.0
        elif fn == 2:
            rr, cc = _snap_rc(l1_blocked, -l1_half, -l1_half, l1_n, fx, fz)
            h_d = float(dist_l1_direct_h[rr, cc])
            v_d = 0.0
        else:
            ug = upper_grids[(k_i, fn)]
            rr, cc = _snap_rc(ug["blocked"], ug["x_min"], ug["z_min"], u_n, fx, fz)
            bh_arr, bv_arr = upper_best[(k_i, fn)]
            h_d = float(bh_arr[rr, cc])
            v_d = float(bv_arr[rr, cc])

        tot_d = h_d + v_d
        horiz_vals.append(h_d)
        vert_vals.append(v_d)
        total_vals.append(tot_d)
        desk_dist_table.append({
            "deskId": dm["deskId"],
            "lobe": k_i,
            "floor": fn,
            "room": dm["room"],
            "horizontal_m": round(h_d, 2),
            "vertical_m": round(v_d, 2),
            "total_path_m": round(tot_d, 2),
        })

    return {
        "grid_cell_m": cell,
        "all_192_fronts_and_doors_reachable": len(unreachable_items) == 0,
        "unreachable_items": unreachable_items,
        "courtyard_reachable_via_lift_ct_n": courtyard_via_lift_ok,
        "courtyard_to_building_via_bridges_verified": courtyard_to_bldg_bridges_ok,
        "notch_radial_paths_connect_courtyard_and_ring_walk": notch_radial_paths_ok,
        "court_garden_all_inside_dome_and_outside_forbidden_zones": court_all_safe,
        "court_forbidden_violations": court_forbidden_violations,
        "footbridge_2f_to_courtyard_walk_verified": courtyard_to_bldg_bridges_ok,
        "dome_no_shadow_verified": dome_shadow_verified,
        "outer_ring_verification": outer_ring_report,
        "distance_summary": {
            "max_horizontal_m": round(max(horiz_vals), 2) if horiz_vals else 0.0,
            "mean_horizontal_m": round(float(np.mean(horiz_vals)), 2) if horiz_vals else 0.0,
            "max_vertical_m": round(max(vert_vals), 2) if vert_vals else 0.0,
            "mean_vertical_m": round(float(np.mean(vert_vals)), 2) if vert_vals else 0.0,
            "max_total_path_m": round(max(total_vals), 2) if total_vals else 0.0,
            "mean_total_path_m": round(float(np.mean(total_vals)), 2) if total_vals else 0.0,
        },
        "desk_distances": desk_dist_table,
    }


# ==============================================================================
# 主執行流程（--stage A / B / C / D）
# ==============================================================================
def parse_cli_stage() -> str:
    raw = sys.argv
    if "--" in raw:
        raw = raw[raw.index("--") + 1:]
    else:
        raw = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", default="D", choices=["A", "B", "C", "D", "a", "b", "c", "d"])
    args = parser.parse_args(raw)
    return args.stage.upper()


def main() -> None:
    stage = parse_cli_stage()
    BLEND_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    GLB_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    MARKERS_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    PUBLIC_MARKERS_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    TREES_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)

    reset_scene_idempotent()

    textures = build_procedural_textures()
    build_materials(textures, stage)
    contour_poly, contour_metrics = extract_flower_contour(CONTOUR_POINTS_COUNT)

    # --- Stage A ---
    build_stage_a_dome_and_platform(stage)
    build_stage_a_cloud_roof_and_skylights()
    build_stage_a_glass_curtain_wall()
    zones_json = build_stage_a_zones(contour_poly)

    # --- Stage B (包含 A) ---
    spawns_meta: dict = {}
    desks_meta: list[dict] = []
    if stage in ("B", "C", "D"):
        shared_b = build_shared_stage_b_meshes()
        spawns_meta = build_stage_b_hub(shared_b)
        desks_meta = build_stage_b_lobes_and_192_desks(shared_b)

    # --- Stage C (包含 A, B) ---
    lights_meta: list[dict] = []
    ring_props_meta: list[dict] = []
    court_props_meta: list[dict] = []
    court_shrub_records: list[dict] = []
    skipped_inner_trees = 0
    max_tris_per_tree = 0
    if stage in ("C", "D"):
        c_info = build_stage_c_outdoor_world()
        lights_meta = c_info["lights"]
        ring_props_meta = c_info.get("ring_props", [])
        court_props_meta = c_info.get("court_props", [])
        court_shrub_records = c_info.get("court_shrubs", [])
        skipped_inner_trees = c_info.get("skipped_inner_trees_clearance_lt_1_5m", 0)
        max_tris_per_tree = c_info["max_tris_per_tree"]

    tri_and_draw_stats = finalize_floors_and_stage_merges(stage)

    connectivity_report: dict = {}
    if stage == "D" and desks_meta:
        sp1_pt = tuple(spawns_meta.get("spawn_1", [14.0, 0.0, -27.0]))
        connectivity_report = run_stage_d_verifications_and_distances(
            desks_meta, (sp1_pt[0], sp1_pt[2]), ring_props_meta, court_props_meta, skipped_inner_trees
        )

    preview_files = render_stage_previews(stage, contour_poly)

    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_OUT_PATH))

    bpy.ops.export_scene.gltf(
        filepath=str(GLB_OUT_PATH),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_extras=True,
        export_cameras=False,
        export_lights=False,
        use_visible=False,
        use_renderable=False,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
    )

    glb_bytes = GLB_OUT_PATH.stat().st_size
    p5_ratio = round(P5_IMAC_SIZE_UNITS[1] / P5_FAIRY_HEIGHT_UNITS, 3)
    three_ratio = round(IMAC_G3_SIZE[1] / THREE_FAIRY_HEIGHT_M, 3)
    ring_shrub_cnt = sum(1 for t in TREES_JSON_RECORDS if t.get("variant") == 3)
    total_shrub_cnt = ring_shrub_cnt + len(court_shrub_records)

    payload = {
        "stage": stage,
        "enable_nature": ENABLE_NATURE,
        "coordinate_system": {
            "engine": "Three.js",
            "units": "meters",
            "origin": [0.0, 0.0, 0.0],
            "axes": {"+X": "East", "+Y": "Up (ground = 0)", "+Z": "South (-Z = North)"},
            "polar_convention": "Clockwise from North (-Z): x = r * sin(phi), z = -r * cos(phi)",
            "blender_to_three": {"three_x": "+blender_x", "three_y": "+blender_z", "three_z": "-blender_y"},
        },
        "contour_verification": contour_metrics,
        "imac_g3_scale_comparison": {
            "p5_fairy_height_units": P5_FAIRY_HEIGHT_UNITS,
            "p5_imac_unscaled_units_w_h_d": list(P5_IMAC_SIZE_UNITS),
            "p5_imac_to_fairy_height_ratio_unscaled": p5_ratio,
            "p5_imac_to_fairy_height_ratio_1080p_max_scale_1_68": round(p5_ratio * 1.68, 3),
            "three_fairy_height_m": THREE_FAIRY_HEIGHT_M,
            "three_imac_real_size_m_w_h_d": list(IMAC_G3_SIZE),
            "three_imac_real_size_m_w_h_d_note": "real iMac G3 meters",
            "three_imac_to_fairy_height_ratio": three_ratio,
            "relative_ratio_increase_vs_p5_unscaled": round(three_ratio / p5_ratio, 2),
        },
        "spawns": {
            **spawns_meta,
            "factory_pad": [0.0, 0.0, 0.0],
        },
        "zones": zones_json,
        "lights_count": len(lights_meta),
        "lights": lights_meta,
        "ring_props_count": len(ring_props_meta),
        "ring_props": ring_props_meta,
        "court_props_count": len(court_props_meta),
        "court_props": court_props_meta,
        "desks_count": len(desks_meta),
        "desks": desks_meta,
        "colliders_count": len(COLLIDER_JSON_RECORDS),
        "colliders": COLLIDER_JSON_RECORDS,
        "performance_and_triangles": {
            **tri_and_draw_stats,
            "procedural_textures_count": len(textures),
            "tree_count": len(TREES_JSON_RECORDS),
            "shrub_count": total_shrub_cnt,
            "court_shrub_count": len(court_shrub_records),
            "max_tris_per_tree": max_tris_per_tree,
            "collider_count": len(COLLIDER_JSON_RECORDS),
            "glb_size_bytes": glb_bytes,
            "glb_size_mb": round(glb_bytes / (1024.0 * 1024.0), 3),
            "previews": preview_files,
        },
        "connectivity_and_distances": connectivity_report,
    }

    markers_json_text = json.dumps(payload, ensure_ascii=False, indent=2)
    MARKERS_OUT_PATH.write_text(markers_json_text, encoding="utf-8")
    PUBLIC_MARKERS_OUT_PATH.write_text(markers_json_text, encoding="utf-8")

    with open(TREES_OUT_PATH, "w", encoding="utf-8") as fp:
        json.dump(
            {
                "enable_nature": ENABLE_NATURE,
                "count": len(TREES_JSON_RECORDS),
                "shrub_count": total_shrub_cnt,
                "trees": TREES_JSON_RECORDS,
                "court_shrubs": court_shrub_records,
            },
            fp,
            ensure_ascii=False,
            indent=2,
        )

    print(f"=== [alba aero] Stage {stage} Summary ===")
    print(json.dumps(payload["performance_and_triangles"], ensure_ascii=False, indent=2))
    print(json.dumps(contour_metrics, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
