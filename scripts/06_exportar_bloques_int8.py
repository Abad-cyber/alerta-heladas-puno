#!/usr/bin/env python3
"""06_exportar_bloques_int8.py
Hito 5 (Parte A): Exporta bloques ligeros por distrito cuantizados en enteros de 8 bits (int8):
  - data/bloques/d_<id>.json (109 archivos, ~35-55 KB c/u)
  - js/offline_sample.js (ejemplo completo embebido para modo sin conexión)
"""
import json
import time
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
BLOQUES_DIR = ROOT / "data" / "bloques"
BLOQUES_DIR.mkdir(parents=True, exist_ok=True)

MAX_NEIGHBOR_CELLS = 40  # <= 40 celdas más cercanas dentro de 25 km -> 40*45 = 1,800 vectores/corte
RADIUS_DEG = 0.225


def main():
    t0 = time.perf_counter()
    z = np.load(RAW / "puno_campanas_procesadas.npz")
    ze = np.load(RAW / "puno_evaluacion.npz")

    years = z["years"].tolist()           # [1981..2025] (45)
    cuts = z["cuts"].tolist()             # [3..21] (19)
    rain_camp = z["rain_camp"]            # (45, 27, 2272)
    rain_2026 = z["rain_2026"]            # (9, 2272)
    anom_loyo = z["anom_loyo"]            # (45, 27, 2272)
    anom_2026 = z["anom_2026"]            # (9, 2272)
    mean_45 = z["mean_45"]                # (27, 2272)
    tercil_loyo = z["tercil_loyo"]        # (45, 19, 2272)
    dry_run = z["dry_run"]                # (45, 19, 2272)
    lat = z["lat"]
    lon = z["lon"]

    cell_rpss = ze["cell_rpss"]           # (19, 2272)
    d5_p90 = ze["d5_p90"]                 # (19, 2272)

    celdas_info = json.loads((ROOT / "data" / "puno_celdas_distritos.json").read_text(encoding="utf-8"))
    distritos = celdas_info["distritos"]
    util_json = json.loads((ROOT / "data" / "utilidad_puno.json").read_text(encoding="utf-8"))

    enso = json.loads((ROOT / "data" / "indices_enso.json").read_text(encoding="utf-8"))
    roni_lookup = {(x["yr"], x["seas"]): x["anom"] for x in enso["roni"]}
    roni_by_year = [roni_lookup.get((y, "SON"), None) for y in years]

    coords = np.column_stack([lat, lon])
    tree_geo = cKDTree(coords)

    max_cut = cuts[-1]  # 21
    offline_payload = None
    best_offline_score = -999.0

    for idx_d, d in enumerate(distritos):
        cids = np.array(d["cells"], dtype=int)
        # Celda representativa: la más cercana al centroide del distrito
        d2 = (lat[cids] - d["lat"]) ** 2 + (lon[cids] - d["lon"]) ** 2
        j_rep = int(cids[int(np.argmin(d2))])

        # Vecinos espaciales dentro de 25 km (ordenados por cercanía, capados a MAX_NEIGHBOR_CELLS)
        nb = np.array(tree_geo.query_ball_point(coords[j_rep], RADIUS_DEG), dtype=int)
        dist_nb = np.linalg.norm(coords[nb] - coords[j_rep], axis=1)
        nb = nb[np.argsort(dist_nb)[:MAX_NEIGHBOR_CELLS]]
        # Asegurar que j_rep sea el índice 0
        if nb[0] != j_rep:
            nb = np.concatenate([[j_rep], nb[nb != j_rep]])[:MAX_NEIGHBOR_CELLS]

        # Cuantización int8 de las anomalías: anom_sub shape = (n_nb, 45, 21)
        anom_sub = anom_loyo[:, :max_cut, nb].transpose(2, 0, 1)  # (n_nb, 45, 21)
        max_abs = float(np.max(np.abs(anom_sub)))
        scale = max(max_abs / 127.0, 1e-4)
        anom_i8 = np.clip(np.round(anom_sub / scale), -127, 127).astype(np.int8)

        # Anomalías de 2026 en celda representativa cuantizadas con la misma escala
        anom_26_rep = np.clip(np.round(anom_2026[:, j_rep] / scale), -127, 127).astype(np.int8)

        # Tasa base local por corte (frecuencia histórica en los 45 años de las celdas del distrito)
        base_rates = []
        for ci in range(len(cuts)):
            t_slice = tercil_loyo[:, ci, cids].ravel()
            cnts = np.bincount(t_slice, minlength=3)
            tot = max(int(cnts.sum()), 1)
            base_rates.append([round(float(cnts[k] / tot), 3) for k in (0, 1, 2)])

        block = {
            "id": d["id"],
            "n": d["n"],
            "p": d["p"],
            "lat": round(float(lat[j_rep]), 3),
            "lon": round(float(lon[j_rep]), 3),
            "n_celdas_distrito": int(len(cids)),
            "n_vecinos_esp": int(len(nb)),
            "years": years,
            "roni_son": roni_by_year,
            "roni_2026": enso["ultimo_roni"]["anom"],
            "cuts": cuts,
            "scale_i8": round(scale, 5),
            "mean_rep": [round(float(x), 1) for x in mean_45[:, j_rep]],
            "rain_rep": [[round(float(x), 1) for x in row] for row in rain_camp[:, :, j_rep]],
            "rain_2026": [round(float(x), 1) for x in rain_2026[:, j_rep]],
            "anom_2026_i8": anom_26_rep.tolist(),
            "rpss": util_json["distritos"][idx_d]["rpss_por_corte"],
            "d5_p90": [round(float(x), 3) for x in d5_p90[:, j_rep]],
            "base_rate": base_rates,
            # (n_nb * 45 * 21) int8 plano para máxima compacidad en JSON
            "anom_i8_flat": anom_i8.ravel().tolist(),
            # tercil y dry_run por corte: (19 * 45 * n_nb) uint8 plano
            "tercil_flat": tercil_loyo[:, :, nb].ravel().tolist(),
            "dry_flat": dry_run[:, :, nb].ravel().tolist(),
        }

        out_f = BLOQUES_DIR / f"d_{d['id']}.json"
        out_f.write_text(json.dumps(block, separators=(",", ":")), encoding="utf-8")

        # Elegir mejor ejemplo con señal útil en c=9 para modo sin conexión
        sc = block["rpss"][cuts.index(9)]
        if d["n"] in ("Puno", "Juliaca", "Azángaro", "Ilave", "Ayaviri") and sc > best_offline_score:
            best_offline_score = sc
            offline_payload = block

    if offline_payload is None:
        offline_payload = json.loads((BLOQUES_DIR / "d_0.json").read_text(encoding="utf-8"))

    (ROOT / "js" / "offline_sample.js").write_text(
        "/** Ejemplo precargado para modo sin conexión (respaldo de presentación). */\n"
        f"export const OFFLINE_BLOCK = {json.dumps(offline_payload, separators=(',', ':'))};\n",
        encoding="utf-8",
    )

    sizes = [f.stat().st_size for f in BLOQUES_DIR.glob("d_*.json")]
    print(
        f"Exportados {len(sizes)} bloques int8 en {time.perf_counter() - t0:.1f}s | "
        f"prom={sum(sizes)/len(sizes)/1024:.1f} KB, total={sum(sizes)/1e6:.2f} MB | "
        f"offline={offline_payload['n']}",
        flush=True,
    )


if __name__ == "__main__":
    main()
