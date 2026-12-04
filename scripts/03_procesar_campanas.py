#!/usr/bin/env python3
"""03_procesar_campanas.py
Hito 2/3: Procesa CHIRPS v3 de Puno (1981-2026) en campañas agrícolas desde el 1 de septiembre:
  - 45 campañas históricas completas (1981..2025), 27 décadas/campaña (09.1 .. 05.3).
  - Campaña en curso 2026 (09.1 .. 11.3 = 9 décadas preliminares).
  - Cortes c = 3..21 (3D al fin de septiembre hasta 21D al fin de marzo).
  - Anomalías estandarizadas leave-one-year-out (sin fuga de datos del año evaluado).
  - Desenlaces en las 6 décadas siguientes (c .. c+5):
      * tercil local (0=bajo, 1=normal, 2=alto) leave-one-year-out
      * racha seca más larga (0..6 décadas consecutivas bajo p33 local / 2 mm)
Guarda: data/raw/puno_campanas_procesadas.npz
"""
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"

CUTS = np.arange(3, 22, dtype=np.int16)  # 3D .. 21D (19 cortes)
HIST_YEARS = np.arange(1981, 2026, dtype=np.int16)  # 45 campañas completas


def max_consecutive_true(mask_1d):
    best = cur = 0
    for v in mask_1d:
        if v:
            cur += 1
            if cur > best:
                best = cur
        else:
            cur = 0
    return best


def main():
    t0 = time.perf_counter()
    z = np.load(RAW / "chirps_puno_1981_2026.npz")
    deks = z["deks"].tolist()
    rain = z["rain"].astype(np.float32)  # (T, 2272)
    dek_to_idx = {d: i for i, d in enumerate(deks)}

    n_years = len(HIST_YEARS)  # 45
    n_cells = rain.shape[1]    # 2272

    # 27 décadas por campaña: sep(3)+oct(3)+nov(3)+dic(3)+ene(3)+feb(3)+mar(3)+abr(3)+may(3)
    rain_camp = np.zeros((n_years, 27, n_cells), dtype=np.float32)
    for yi, yr in enumerate(HIST_YEARS):
        start_idx = dek_to_idx[f"{yr}.09.1"]
        rain_camp[yi] = rain[start_idx:start_idx + 27]

    # Campaña en curso 2026 (sep..nov = 9 décadas)
    s2026 = dek_to_idx["2026.09.1"]
    rain_2026 = rain[s2026:dek_to_idx["2026.11.3"] + 1]  # (9, 2272)

    # Anomalías estandarizadas leave-one-year-out (LOYO)
    sum_r = rain_camp.sum(axis=0, keepdims=True)
    sum_r2 = (rain_camp ** 2).sum(axis=0, keepdims=True)
    mean_loyo = (sum_r - rain_camp) / (n_years - 1)
    var_loyo = np.maximum((sum_r2 - rain_camp ** 2) / (n_years - 1) - mean_loyo ** 2, 0.0)
    std_loyo = np.maximum(np.sqrt(var_loyo), 1.0)
    anom_loyo = ((rain_camp - mean_loyo) / std_loyo).astype(np.float32)

    # Para consultar 2026: normal calculada sobre las 45 campañas completas
    mean_45 = rain_camp[:, :rain_2026.shape[0]].mean(axis=0)
    std_45 = np.maximum(rain_camp[:, :rain_2026.shape[0]].std(axis=0), 1.0)
    anom_2026 = ((rain_2026 - mean_45) / std_45).astype(np.float32)

    # Desenlaces en las 6 décadas siguientes para cada corte c in CUTS
    n_cuts = len(CUTS)
    fut_sum = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    tercil_loyo = np.zeros((n_years, n_cuts, n_cells), dtype=np.uint8)
    dry_run = np.zeros((n_years, n_cuts, n_cells), dtype=np.uint8)

    # Umbral de década seca por (y_leave_out, m, cell): max(2.0 mm, p33 de las 44 otras campañas)
    dry_mask = np.zeros((n_years, 27, n_cells), dtype=bool)
    for y in range(n_years):
        others = np.delete(rain_camp, y, axis=0)  # (44, 27, 2272)
        thr_m = np.maximum(2.0, np.percentile(others, 33.3333, axis=0))
        dry_mask[y] = rain_camp[y] < thr_m

    for ci, c in enumerate(CUTS):
        fut_sum[:, ci, :] = rain_camp[:, c:c + 6, :].sum(axis=1)
        # Terciles LOYO
        for y in range(n_years):
            others_sum = np.delete(fut_sum[:, ci, :], y, axis=0)
            q33 = np.percentile(others_sum, 33.3333, axis=0)
            q67 = np.percentile(others_sum, 66.6667, axis=0)
            cur_val = fut_sum[y, ci, :]
            t_arr = np.ones(n_cells, dtype=np.uint8)
            t_arr[cur_val <= q33] = 0
            t_arr[cur_val > q67] = 2
            tercil_loyo[y, ci, :] = t_arr

            # Racha seca más larga (en décadas) dentro de [c .. c+5]
            dm = dry_mask[y, c:c + 6, :]  # (6, 2272)
            # Vectorizado sobre 6 pasos
            run = np.zeros(n_cells, dtype=np.uint8)
            best = np.zeros(n_cells, dtype=np.uint8)
            for step in range(6):
                run = np.where(dm[step], run + 1, 0)
                best = np.maximum(best, run)
            dry_run[y, ci, :] = best

    # Terciles globales (usando los 45 años) para referencia al consultar 2026
    q33_all = np.percentile(fut_sum, 33.3333, axis=0).astype(np.float32)  # (19, 2272)
    q67_all = np.percentile(fut_sum, 66.6667, axis=0).astype(np.float32)

    out_path = RAW / "puno_campanas_procesadas.npz"
    np.savez_compressed(
        out_path,
        years=HIST_YEARS,
        cuts=CUTS,
        rain_camp=rain_camp,
        rain_2026=rain_2026,
        anom_loyo=anom_loyo,
        anom_2026=anom_2026,
        mean_45=rain_camp.mean(axis=0).astype(np.float32),
        std_45=np.maximum(rain_camp.std(axis=0), 1.0).astype(np.float32),
        fut_sum=fut_sum,
        tercil_loyo=tercil_loyo,
        dry_run=dry_run,
        q33_all=q33_all,
        q67_all=q67_all,
        lat=z["lat"],
        lon=z["lon"],
        dist_id=z["dist_id"],
    )
    print(f"Procesado completo en {time.perf_counter() - t0:.1f}s -> {out_path}", flush=True)
    print(f"Distribución global terciles (bajo/normal/alto): {np.bincount(tercil_loyo.ravel())}", flush=True)


if __name__ == "__main__":
    main()
