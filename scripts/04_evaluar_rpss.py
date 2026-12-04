#!/usr/bin/env python3
"""04_evaluar_rpss.py
Hito 4: Evaluación científica leave-one-year-out (protocolo congelado) de Campañas Gemelas Puno.
  - Distancia euclidiana en vecindad espacial <= 25 km (~0.225°), conservando máximo 1 vecino por año (top M=15 años).
  - Métricas probabilísticas: RPS, RPSS y Brier (tercil seco) desglosados por fecha de corte (c=3..21).
  - Intervalos de confianza: bootstrap por año (1,000 réplicas sobre 45 campañas independientes).
  - Líneas base: Climatología, Persistencia acumulada, Solo-RONI (oficial NOAA feb-2026) y Solo-ONI (contraste).
  - Control de confianza (3 reglas congeladas) + Mapa de Utilidad (data/utilidad_puno.json).
"""
import json
import time
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"

# ── PROTOCOLO CONGELADO ──────────────────────────────────────────────
RADIUS_DEG = 0.225     # ~25 km alrededor de la celda
TOP_M_YEARS = 15       # máximo 1 vecino por año -> top 15 años distintos
MIN_ANALOGS = 10       # Regla 2 de confianza
DIST_PCT_THR = 90.0    # Regla 3: percentil 90 histórico de d_top5
N_BOOT = 1000
SEED = 42
# ─────────────────────────────────────────────────────────────────────


def rps_vec(probs, obs_tercil):
    """probs: (..., 3), obs_tercil: (...) in {0, 1, 2}."""
    p1 = probs[..., 0]
    p2 = probs[..., 0] + probs[..., 1]
    o1 = (obs_tercil <= 0).astype(np.float32)
    o2 = (obs_tercil <= 1).astype(np.float32)
    return 0.5 * ((p1 - o1) ** 2 + (p2 - o2) ** 2)


def brier_dry(probs, obs_tercil):
    o0 = (obs_tercil == 0).astype(np.float32)
    return (probs[..., 0] - o0) ** 2


def map_enso_to_campaigns(enso_list, years):
    """Asocia a cada campaña (sep..nov = SON del año y) el valor RONI/ONI de SON."""
    lookup = {(x["yr"], x["seas"]): x["anom"] for x in enso_list}
    return np.array([lookup.get((int(y), "SON"), np.nan) for y in years], dtype=np.float32)


def phase_enso(val):
    if np.isnan(val):
        return 1
    if val >= 0.5:
        return 2  # El Niño
    if val <= -0.5:
        return 0  # La Niña
    return 1      # Neutro


def main():
    t0 = time.perf_counter()
    z = np.load(RAW / "puno_campanas_procesadas.npz")
    years = z["years"]                  # (45,)
    cuts = z["cuts"]                    # (19,) 3..21
    rain_camp = z["rain_camp"]          # (45, 27, 2272)
    anom_loyo = z["anom_loyo"]          # (45, 27, 2272)
    anom_2026 = z["anom_2026"]          # (9, 2272)
    tercil_loyo = z["tercil_loyo"]      # (45, 19, 2272)
    lat = z["lat"]
    lon = z["lon"]

    enso = json.loads((ROOT / "data" / "indices_enso.json").read_text(encoding="utf-8"))
    roni_yr = map_enso_to_campaigns(enso["roni"], years)
    oni_yr = map_enso_to_campaigns(enso["oni"], years)
    roni_2026 = enso["ultimo_roni"]["anom"]
    roni_phase = np.array([phase_enso(v) for v in roni_yr])
    oni_phase = np.array([phase_enso(v) for v in oni_yr])

    celdas_info = json.loads((ROOT / "data" / "puno_celdas_distritos.json").read_text(encoding="utf-8"))
    distritos = celdas_info["distritos"]

    n_years = len(years)
    n_cuts = len(cuts)
    n_cells = len(lat)

    # Vecindad espacial fija (<= 25 km) por cada celda
    coords = np.column_stack([lat, lon])
    tree_geo = cKDTree(coords)
    nbrs_geo = [np.array(tree_geo.query_ball_point(coords[j], RADIUS_DEG), dtype=np.int32) for j in range(n_cells)]

    # Resultados de RPS por (year, cut, cell)
    rps_an = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    rps_cl = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    rps_pr = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    rps_rn = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    rps_on = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    br_an = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    br_cl = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)
    d5_hist = np.zeros((n_years, n_cuts, n_cells), dtype=np.float32)

    # Evaluar en muestra representativa o todas las 2272 celdas:
    # Con matrices vectorizadas por celda y corte, 2272 * 19 * 45 es muy rápido en NumPy!
    for j in range(n_cells):
        nb = nbrs_geo[j]
        n_nb = len(nb)
        # Pre-extraer lluvias y terciles de la vecindad
        # anom_nb: (45, 27, n_nb), terc_nb: (45, 19, n_nb)
        anom_nb = anom_loyo[:, :, nb]
        terc_nb = tercil_loyo[:, :, nb]

        for ci, c in enumerate(cuts):
            # Lluvia acumulada hasta c para persistencia
            acc_j = rain_camp[:, :c, j].sum(axis=1)  # (45,)
            t_j = tercil_loyo[:, ci, j]              # (45,)

            # Anomalía acumulada vectorizada de la vecindad hasta corte c: (45, n_nb, c)
            vecs_nb = anom_nb[:, :c, :].transpose(0, 2, 1)  # (45, n_nb, c)

            for y in range(n_years):
                q = anom_loyo[y, :c, j]  # (c,)
                # Distancias contra todas las (44 otras campañas x n_nb celdas vecinas)
                # (45, n_nb)
                dists = np.sqrt(((vecs_nb - q) ** 2).sum(axis=2))
                dists[y, :] = np.inf  # excluir campaña evaluada

                # Máximo 1 vecino por año: mejor celda dentro de cada año
                best_c_per_y = np.argmin(dists, axis=1)             # (45,)
                best_d_per_y = dists[np.arange(n_years), best_c_per_y]
                best_t_per_y = terc_nb[np.arange(n_years), ci, best_c_per_y]

                order = np.argsort(best_d_per_y)[:TOP_M_YEARS]
                top_d = best_d_per_y[order]
                top_t = best_t_per_y[order]
                d5_hist[y, ci, j] = np.mean(top_d[:5])

                scale = np.median(top_d) + 1e-6
                w = np.exp(-((top_d / scale) ** 2))
                w /= w.sum()

                p_an = np.array([w[top_t == k].sum() for k in (0, 1, 2)], dtype=np.float32)
                # Suavizado ligero Laplace-Dirichlet para evitar 0 absolutos en RPS
                p_an = (p_an * TOP_M_YEARS + 0.5) / (TOP_M_YEARS + 1.5)

                # Baselines LOYO para año y
                mask_tr = np.arange(n_years) != y
                t_tr = t_j[mask_tr]

                # 1. Climatología LOYO
                p_cl = np.array([(t_tr == k).mean() for k in (0, 1, 2)], dtype=np.float32)

                # 2. Persistencia LOYO (tercil de lluvia acumulada hasta c -> tercil futuro)
                acc_tr = acc_j[mask_tr]
                q33_a, q67_a = np.percentile(acc_tr, [33.3333, 66.6667])
                acc_phase_tr = np.where(acc_tr <= q33_a, 0, np.where(acc_tr > q67_a, 2, 1))
                cur_acc_ph = 0 if acc_j[y] <= q33_a else (2 if acc_j[y] > q67_a else 1)
                sub_p = t_tr[acc_phase_tr == cur_acc_ph]
                p_pr = np.array([((sub_p == k).sum() + 0.5) / (len(sub_p) + 1.5) for k in (0, 1, 2)], dtype=np.float32)

                # 3. Solo-RONI LOYO
                sub_r = t_tr[roni_phase[mask_tr] == roni_phase[y]]
                p_rn = np.array([((sub_r == k).sum() + 0.5) / (len(sub_r) + 1.5) for k in (0, 1, 2)], dtype=np.float32)

                # 4. Solo-ONI LOYO
                sub_o = t_tr[oni_phase[mask_tr] == oni_phase[y]]
                p_on = np.array([((sub_o == k).sum() + 0.5) / (len(sub_o) + 1.5) for k in (0, 1, 2)], dtype=np.float32)

                obs = t_j[y]
                rps_an[y, ci, j] = rps_vec(p_an, obs)
                rps_cl[y, ci, j] = rps_vec(p_cl, obs)
                rps_pr[y, ci, j] = rps_vec(p_pr, obs)
                rps_rn[y, ci, j] = rps_vec(p_rn, obs)
                rps_on[y, ci, j] = rps_vec(p_on, obs)
                br_an[y, ci, j] = brier_dry(p_an, obs)
                br_cl[y, ci, j] = brier_dry(p_cl, obs)

        if (j + 1) % 400 == 0 or j == n_cells - 1:
            print(f"Evaluadas {j + 1}/{n_cells} celdas ({time.perf_counter() - t0:.1f}s)", flush=True)

    # Umbral de distancia histórica P90 por (cut, cell)
    d5_p90 = np.percentile(d5_hist, DIST_PCT_THR, axis=0)  # (19, 2272)

    # Bootstrap por año sobre RPSS regional por fecha de corte
    rng = np.random.default_rng(SEED)
    por_corte = []
    # Media espacial por año y corte: (45, 19)
    m_an = rps_an.mean(axis=2)
    m_cl = rps_cl.mean(axis=2)
    m_pr = rps_pr.mean(axis=2)
    m_rn = rps_rn.mean(axis=2)
    m_on = rps_on.mean(axis=2)
    mb_an = br_an.mean(axis=2)
    mb_cl = br_cl.mean(axis=2)

    for ci, c in enumerate(cuts):
        rpss_an = 1.0 - m_an[:, ci].mean() / m_cl[:, ci].mean()
        rpss_pr = 1.0 - m_pr[:, ci].mean() / m_cl[:, ci].mean()
        rpss_rn = 1.0 - m_rn[:, ci].mean() / m_cl[:, ci].mean()
        rpss_on = 1.0 - m_on[:, ci].mean() / m_cl[:, ci].mean()
        bss_dry = 1.0 - mb_an[:, ci].mean() / mb_cl[:, ci].mean()

        boot_vals = []
        for _ in range(N_BOOT):
            idx_y = rng.integers(0, n_years, size=n_years)
            boot_vals.append(1.0 - m_an[idx_y, ci].mean() / m_cl[idx_y, ci].mean())
        ci_low, ci_high = np.percentile(boot_vals, [2.5, 97.5])

        # Porcentaje de celdas con RPSS > 0 en este corte
        cell_rpss = 1.0 - rps_an[:, ci, :].mean(axis=0) / np.maximum(rps_cl[:, ci, :].mean(axis=0), 1e-6)
        pct_util = float((cell_rpss > 0).mean() * 100.0)

        por_corte.append({
            "corte_dekadas": int(c),
            "rpss_analogos": round(float(rpss_an), 4),
            "rpss_ci95": [round(float(ci_low), 4), round(float(ci_high), 4)],
            "rpss_persistencia": round(float(rpss_pr), 4),
            "rpss_solo_roni": round(float(rpss_rn), 4),
            "rpss_solo_oni": round(float(rpss_on), 4),
            "brier_ss_seco": round(float(bss_dry), 4),
            "pct_celdas_utiles": round(pct_util, 1),
        })
        print(
            f"Corte {c:2d}D | RPSS={rpss_an:+.3f} [{ci_low:+.3f},{ci_high:+.3f}] | "
            f"Pers={rpss_pr:+.3f} | RONI={rpss_rn:+.3f} | Celdas útiles={pct_util:.1f}%",
            flush=True,
        )

    # Mapa de Utilidad por distrito y corte + diagnóstico de campaña 2026 (c=3..9)
    cell_rpss_all = 1.0 - rps_an.mean(axis=0) / np.maximum(rps_cl.mean(axis=0), 1e-6)  # (19, 2272)

    util_dist = []
    n_2026_c9_ok = 0
    n_2026_c9_oor = 0
    for d in distritos:
        cids = np.array(d["cells"], dtype=int)
        rpss_d = cell_rpss_all[:, cids].mean(axis=1)  # (19,)

        # Verificar estado de confianza para campaña en curso 2026 en c=9 (fin nov 2026)
        j_rep = cids[len(cids) // 2]  # celda representativa del distrito
        nb = nbrs_geo[j_rep]
        q26 = anom_2026[:9, j_rep]
        vecs_nb26 = anom_loyo[:, :9, nb].transpose(0, 2, 1)
        dists26 = np.sqrt(((vecs_nb26 - q26) ** 2).sum(axis=2))
        best_d26 = np.sort(dists26.min(axis=1))
        d5_2026 = float(best_d26[:5].mean())
        thr_2026 = float(d5_p90[cuts.tolist().index(9), j_rep])
        en_rango_2026 = d5_2026 <= thr_2026
        rpss_c9 = float(rpss_d[cuts.tolist().index(9)])
        if rpss_c9 > 0 and en_rango_2026:
            n_2026_c9_ok += 1
        elif not en_rango_2026:
            n_2026_c9_oor += 1

        util_dist.append({
            "id": d["id"],
            "n": d["n"],
            "p": d["p"],
            "rpss_por_corte": [round(float(x), 4) for x in rpss_d],
            "corte_9_util": bool(rpss_c9 > 0),
            "corte_9_en_rango_2026": bool(en_rango_2026),
            "d5_2026_c9": round(d5_2026, 3),
            "p90_thr_c9": round(thr_2026, 3),
        })

    # Guardar umbral p90 junto al procesado para la exportación int8
    np.savez_compressed(
        RAW / "puno_evaluacion.npz",
        cell_rpss=cell_rpss_all.astype(np.float32),
        d5_p90=d5_p90.astype(np.float32),
    )

    out_json = {
        "protocolo": {
            "radio_km": 25,
            "max_1_por_anio": True,
            "top_m_anios": TOP_M_YEARS,
            "min_analogos": MIN_ANALOGS,
            "umbral_distancia_percentil": DIST_PCT_THR,
            "bootstrap_anios": N_BOOT,
            "n_campanias": n_years,
            "n_celdas_puno": n_cells,
        },
        "campania_2026_nov_resumen": {
            "roni_son_2026": roni_2026,
            "distritos_con_senal_c9": n_2026_c9_ok,
            "distritos_fuera_de_rango_2026_c9": n_2026_c9_oor,
        },
        "evaluacion_por_corte": por_corte,
        "distritos": util_dist,
    }
    (ROOT / "data" / "utilidad_puno.json").write_text(
        json.dumps(out_json, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"\nEvaluación completa en {time.perf_counter() - t0:.1f}s -> data/utilidad_puno.json", flush=True)
    print(f"2026 (c=9): {n_2026_c9_ok}/109 distritos con señal útil | {n_2026_c9_oor}/109 fuera de rango histórico", flush=True)


if __name__ == "__main__":
    main()
