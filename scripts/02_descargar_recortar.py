#!/usr/bin/env python3
"""02_descargar_recortar.py
Hito 2 de Campañas Gemelas Puno:
1. Construye la máscara exacta de Puno (2,272 celdas CHIRPS 0.05° dentro de los 109 distritos)
   y el recuadro andino extendido para el benchmark a escala (1M-10M+ vectores reales).
2. Descarga CHIRPS v3.0 final (1981.01.1 - 2026.10.3) vía COG Range Requests (Source Cooperative)
   + CHIRPS v3.0 preliminar (2026.11.1 - 2026.11.3) vía CHC UCSB.
   Reanudable por año en data/raw/cache_years/.
3. Descarga índices NOAA RONI (principal) y ONI (contraste) -> data/indices_enso.json.
4. Guarda:
   - data/raw/chirps_puno_1981_2026.npz
   - data/raw/chirps_andes_1981_2026.npz
   - data/prelim_vs_final.json
"""
import io
import json
import re
import struct
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import requests
from matplotlib.path import Path as MplPath
from PIL import Image
from requests.adapters import HTTPAdapter

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw"
CACHE_DIR = RAW_DIR / "cache_years"
RAW_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR.mkdir(parents=True, exist_ok=True)

# Tiles 34 y 49 del COG global (512x512 cada uno):
#   x: 2048..2559 -> lon: -77.6° .. -52.0°
#   y: 1024..2047 -> lat: +8.8° .. -42.4°
TILE_X0 = 2048
TILE_Y0 = 1024

# Recorte amplio en coordenadas de tile (y_local: 1024..2047, x_local: 2048..2559)
# Puno exacto: lon [-71.5, -68.5], lat [-17.5, -12.8]
PUNO_R0, PUNO_R1 = int((60 - (-12.8)) / 0.05), int((60 - (-17.5)) / 0.05)  # en global
PUNO_C0, PUNO_C1 = int((-71.5 + 180) / 0.05), int((-68.5 + 180) / 0.05)

# Recuadro Andino extendido (para escala 1M-10M+ vectores reales):
# lon [-77.5, -64.5], lat [-23.0, +1.0] -> paso 2 (0.10° efectivo, ~30k celdas tierra)
ANDES_R0, ANDES_R1 = int((60 - 1.0) / 0.05), int((60 - (-23.0)) / 0.05)
ANDES_C0, ANDES_C1 = int((-77.5 + 180) / 0.05), int((-64.5 + 180) / 0.05)

_tls = threading.local()


def get_session():
    if not hasattr(_tls, "s"):
        s = requests.Session()
        adapter = HTTPAdapter(pool_connections=24, pool_maxsize=24)
        s.mount("https://", adapter)
        _tls.s = s
    return _tls.s


def build_puno_mask():
    txt = (ROOT / "js" / "mapa.js").read_text(encoding="utf-8")
    m = re.search(r"const G=(\{.*\});", txt, re.S)
    G = json.loads(m.group(1))
    S, M, K, lon0, lat1 = G["S"], G["M"], G["K"], G["lon0"], G["lat1"]

    def inv(x, y):
        return lon0 + (x - M) / (K * S), lat1 - (y - M) / S

    polys = []
    for idx, d in enumerate(G["dist"]):
        if not d["d"]:
            continue
        for part in [p for p in d["d"].split("M") if p.strip()]:
            coords = [inv(*map(float, pt.split(","))) for pt in part.rstrip("Z").split("L")]
            polys.append((idx, MplPath(coords)))

    n_rows = PUNO_R1 - PUNO_R0
    n_cols = PUNO_C1 - PUNO_C0
    lons = -180.0 + (np.arange(PUNO_C0, PUNO_C1) + 0.5) * 0.05
    lats = 60.0 - (np.arange(PUNO_R0, PUNO_R1) + 0.5) * 0.05
    gx, gy = np.meshgrid(lons, lats)
    pts = np.column_stack([gx.ravel(), gy.ravel()])

    cell_dist = np.full(len(pts), -1, dtype=np.int16)
    for did, path in polys:
        cell_dist[path.contains_points(pts)] = did

    valid = cell_dist >= 0
    v_idx = np.where(valid)[0]
    puno_rows = (v_idx // n_cols).astype(np.int16)
    puno_cols = (v_idx % n_cols).astype(np.int16)
    puno_lats = pts[valid, 1].astype(np.float32)
    puno_lons = pts[valid, 0].astype(np.float32)
    puno_dist = cell_dist[valid]

    # Mapa de cada uno de los 109 distritos a su lista de celdas (o celda más cercana si tiene 0)
    dist_cells = []
    for i, d in enumerate(G["dist"]):
        idxs = np.where(puno_dist == i)[0].tolist()
        if not idxs:
            # Distrito muy pequeño o isla (ej. Amantaní, Cuturapi, Unicachi, Tinicachi)
            d2 = (puno_lats - d["lat"]) ** 2 + (puno_lons - d["lon"]) ** 2
            idxs = [int(np.argmin(d2))]
        dist_cells.append({
            "id": i,
            "n": d["n"],
            "p": d["p"],
            "lat": d["lat"],
            "lon": d["lon"],
            "cells": idxs,
        })

    return puno_rows, puno_cols, puno_lats, puno_lons, puno_dist, dist_cells


def decode_fp_tile(raw_comp):
    raw = zlib.decompress(raw_comp)
    b = np.frombuffer(raw, dtype=np.uint8).reshape(512, 512 * 4).copy()
    np.cumsum(b, axis=1, dtype=np.uint8, out=b)
    planes = b.reshape(512, 4, 512).transpose(0, 2, 1)
    return planes[..., ::-1].copy().view("<f4").reshape(512, 512)


def fetch_cog_puno_andes(yr, mo, dk, puno_r, puno_c):
    day = "01" if dk == 1 else ("11" if dk == 2 else "21")
    u = (
        f"https://s3.eu-central-1.amazonaws.com/eu-central-1.opendata.source.coop"
        f"/wfp/chirps-dekad/v3.0/{yr}/{mo:02d}/{day}/chirps-v3.0.{yr}.{mo:02d}.{dk}.tif"
    )
    for intento in range(6):
        s = get_session()
        try:
            r_hdr = s.get(u, headers={"Range": "bytes=0-8191"}, timeout=20)
            if r_hdr.status_code == 404:
                # Fallback a CHC latam tif si falta en Source Coop (ej. 1981.01.1)
                return fetch_latam_puno_andes(yr, mo, dk, puno_r, puno_c)
            r_hdr.raise_for_status()
            hdr = r_hdr.content
            _, ifd_off = struct.unpack("<HI", hdr[2:8])
            n_tags, = struct.unpack("<H", hdr[ifd_off:ifd_off + 2])
            off_ptr = cnt_ptr = n_tiles = 0
            for i in range(n_tags):
                pos = ifd_off + 2 + i * 12
                tag, typ, cnt, val = struct.unpack("<HHII", hdr[pos:pos + 12])
                if tag == 324:
                    off_ptr, n_tiles = val, cnt
                elif tag == 325:
                    cnt_ptr = val
            offsets = struct.unpack(f"<{n_tiles}I", hdr[off_ptr:off_ptr + 4 * n_tiles])
            counts = struct.unpack(f"<{n_tiles}I", hdr[cnt_ptr:cnt_ptr + 4 * n_tiles])

            sb = min(offsets[34], offsets[49])
            eb = max(offsets[34] + counts[34], offsets[49] + counts[49]) - 1
            r_blob = s.get(u, headers={"Range": f"bytes={sb}-{eb}"}, timeout=35)
            r_blob.raise_for_status()
            blob = r_blob.content
            t34 = decode_fp_tile(blob[offsets[34] - sb: offsets[34] - sb + counts[34]])
            t49 = decode_fp_tile(blob[offsets[49] - sb: offsets[49] - sb + counts[49]])
            full = np.vstack([t34, t49])

            pr = full[(PUNO_R0 - TILE_Y0) + puno_r, (PUNO_C0 - TILE_X0) + puno_c]
            ar = full[(ANDES_R0 - TILE_Y0):(ANDES_R1 - TILE_Y0):2, (ANDES_C0 - TILE_X0):(ANDES_C1 - TILE_X0):2]
            return pr.astype(np.float32), ar.astype(np.float32)
        except Exception as e:
            if hasattr(_tls, "s"):
                try:
                    _tls.s.close()
                except Exception:
                    pass
                delattr(_tls, "s")
            if intento == 5:
                raise RuntimeError(f"Fallo COG {yr}.{mo:02d}.{dk}: {e}")
            time.sleep(1.5 * (intento + 1))


def fetch_latam_puno_andes(yr, mo, dk, puno_r, puno_c):
    s = get_session()
    u = f"https://data.chc.ucsb.edu/products/CHIRPS/v3.0/dekads/latam/tifs/chirps-v3.0.{yr}.{mo:02d}.{dk}.tif"
    r = s.get(u, timeout=45)
    r.raise_for_status()
    arr = np.array(Image.open(io.BytesIO(r.content)), dtype=np.float32)
    # latam tiepoint: (-120.0, 35.0) -> row0_lat=35, col0_lon=-120
    lat_r0 = int((35.0 - (-12.8)) / 0.05)
    lat_c0 = int((-71.5 - (-120.0)) / 0.05)
    pr = arr[lat_r0 + puno_r, lat_c0 + puno_c]
    ar_r0, ar_r1 = int((35.0 - 1.0) / 0.05), int((35.0 - (-23.0)) / 0.05)
    ar_c0, ar_c1 = int((-77.5 - (-120.0)) / 0.05), int((-64.5 - (-120.0)) / 0.05)
    ar = arr[ar_r0:ar_r1:2, ar_c0:ar_c1:2]
    return pr, ar


def fetch_prelim_puno_andes(yr, mo, dk, puno_r, puno_c):
    s = get_session()
    u = (
        f"https://data.chc.ucsb.edu/products/CHIRPS/v3.0/prelim/dekads/global/tifs/"
        f"chirps-v3.0.{yr}.{mo:02d}.{dk}.tif"
    )
    for intento in range(4):
        try:
            r = s.get(u, timeout=45)
            r.raise_for_status()
            arr = np.array(Image.open(io.BytesIO(r.content)), dtype=np.float32)
            pr = arr[PUNO_R0 + puno_r, PUNO_C0 + puno_c]
            ar = arr[ANDES_R0:ANDES_R1:2, ANDES_C0:ANDES_C1:2]
            return pr, ar
        except Exception as e:
            if intento == 3:
                raise RuntimeError(f"Fallo prelim {yr}.{mo:02d}.{dk}: {e}")
            time.sleep(2 * (intento + 1))


def download_noaa_enso():
    def parse_file(url):
        r = requests.get(url, timeout=20)
        r.raise_for_status()
        out = []
        for line in r.text.strip().splitlines()[1:]:
            parts = line.split()
            if len(parts) < 3:
                continue
            seas = parts[0]
            yr = int(parts[1])
            anom = float(parts[-1])
            out.append({"seas": seas, "yr": yr, "anom": anom})
        return out

    roni = parse_file("https://www.cpc.ncep.noaa.gov/data/indices/RONI.ascii.txt")
    oni = parse_file("https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt")
    payload = {
        "fuente_roni": "NOAA CPC Relative Oceanic Niño Index (oficial desde feb 2026)",
        "fuente_oni": "NOAA CPC Oceanic Niño Index (contraste histórico)",
        "ultimo_roni": roni[-1],
        "ultimo_oni": oni[-1],
        "roni": roni,
        "oni": oni,
    }
    (ROOT / "data" / "indices_enso.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"NOAA ENSO guardado: último RONI={roni[-1]}, último ONI={oni[-1]}", flush=True)


def main():
    t_start = time.perf_counter()
    puno_r, puno_c, puno_lats, puno_lons, puno_dist, dist_cells = build_puno_mask()
    print(f"Máscara Puno lista: {len(puno_r)} celdas en {len(dist_cells)} distritos", flush=True)

    # Guardar mapeo distritos -> celdas para etapas siguientes y web
    (ROOT / "data" / "puno_celdas_distritos.json").write_text(
        json.dumps(
            {
                "n_celdas": int(len(puno_r)),
                "distritos": dist_cells,
                "cell_lat": [round(float(x), 3) for x in puno_lats],
                "cell_lon": [round(float(x), 3) for x in puno_lons],
                "cell_dist": [int(x) for x in puno_dist],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    download_noaa_enso()

    # Descargar por año (1981..2025 completos = 36 décadas/año, 2026 = 30 final + 3 prelim)
    all_deks = []
    all_is_prelim = []
    puno_list = []
    andes_list = []

    for yr in range(1981, 2027):
        cache_f = CACHE_DIR / f"y_{yr}.npz"
        if cache_f.exists():
            z = np.load(cache_f)
            all_deks.extend(z["deks"].tolist())
            all_is_prelim.extend(z["is_prelim"].tolist())
            puno_list.append(z["puno"])
            andes_list.append(z["andes"])
            continue

        if yr < 2026:
            jobs = [(yr, mo, dk, False) for mo in range(1, 13) for dk in (1, 2, 3)]
        else:
            # 2026: enero..octubre final (COG), noviembre preliminar (CHC)
            jobs = [(2026, mo, dk, False) for mo in range(1, 11) for dk in (1, 2, 3)]
            jobs += [(2026, 11, dk, True) for dk in (1, 2, 3)]

        def run_job(j):
            y, m, d, is_p = j
            if is_p:
                pr, ar = fetch_prelim_puno_andes(y, m, d, puno_r, puno_c)
            else:
                pr, ar = fetch_cog_puno_andes(y, m, d, puno_r, puno_c)
            return f"{y}.{m:02d}.{d}", int(is_p), pr, ar

        with ThreadPoolExecutor(max_workers=8) as ex:
            res = list(ex.map(run_job, jobs))

        deks_y = np.array([x[0] for x in res])
        isp_y = np.array([x[1] for x in res], dtype=np.uint8)
        puno_y = np.stack([x[2] for x in res], axis=0)
        andes_y = np.stack([x[3] for x in res], axis=0)
        np.savez_compressed(cache_f, deks=deks_y, is_prelim=isp_y, puno=puno_y, andes=andes_y)

        all_deks.extend(deks_y.tolist())
        all_is_prelim.extend(isp_y.tolist())
        puno_list.append(puno_y)
        andes_list.append(andes_y)
        print(f"[{yr}] {len(jobs)} décadas descargadas ({time.perf_counter() - t_start:.1f}s)", flush=True)

    puno_arr = np.concatenate(puno_list, axis=0)      # (1653, 2272) float32
    andes_raw = np.concatenate(andes_list, axis=0)    # (1653, 240, 130) float32

    # Máscara de tierra válida en recuadro andino
    land_mask = np.all(andes_raw >= 0, axis=0)
    andes_land = andes_raw[:, land_mask]              # (1653, ~25k) float32
    # Cuantizar a uint16 en décimas de mm para ahorrar espacio en disco manteniendo precisión 0.1 mm
    andes_u16 = np.clip(np.round(andes_land * 10.0), 0, 65535).astype(np.uint16)

    np.savez_compressed(
        RAW_DIR / "chirps_puno_1981_2026.npz",
        deks=np.array(all_deks),
        is_prelim=np.array(all_is_prelim, dtype=np.uint8),
        rain=puno_arr,
        lat=puno_lats,
        lon=puno_lons,
        dist_id=puno_dist,
    )
    np.savez_compressed(
        RAW_DIR / "chirps_andes_1981_2026.npz",
        deks=np.array(all_deks),
        rain_tenths_u16=andes_u16,
    )

    # Guardar resumen medido prelim vs final (2026.07..10) para documentación transparente
    prelim_diff = []
    for dek in ["2026.07.1", "2026.08.1", "2026.09.1", "2026.10.1", "2026.10.2", "2026.10.3"]:
        idx = all_deks.index(dek)
        af = puno_arr[idx]
        yr, mo, dk = map(int, dek.split("."))
        ap, _ = fetch_prelim_puno_andes(yr, mo, dk, puno_r, puno_c)
        m = (af >= 0) & (ap >= 0)
        d = ap[m] - af[m]
        prelim_diff.append({
            "dek": dek,
            "mae_mm": round(float(np.mean(np.abs(d))), 2),
            "bias_mm": round(float(np.mean(d)), 2),
            "corr": round(float(np.corrcoef(af[m], ap[m])[0, 1]), 3),
            "mean_final_mm": round(float(np.mean(af[m])), 2),
        })
    (ROOT / "data" / "prelim_vs_final.json").write_text(
        json.dumps({"comparacion_puno_2026": prelim_diff}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    print(
        f"\nLISTO en {time.perf_counter() - t_start:.1f}s -> "
        f"Puno: {puno_arr.shape} | Andes tierra: {andes_u16.shape}",
        flush=True,
    )


if __name__ == "__main__":
    main()
