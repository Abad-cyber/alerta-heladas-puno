#!/usr/bin/env python3
"""07_validacion_honesta.py
Validación adicional de Campañas Gemelas Puno usando solo los bloques int8 (data/bloques/d_<id>.json):
  A. Control de confianza WALK-FORWARD: la regla de utilidad se decide solo con años anteriores
     (y las gemelas solo se buscan entre años anteriores) -> mide cuánto optimismo había en la evaluación en muestra.
  B. Comparación de métricas de similitud (euclidiana, recencia, correlación, Mahalanobis, +RONI).
  C. Líneas base (climatología, persistencia, solo-RONI) y mezcla con encogimiento hacia la climatología.
  D. Diagrama de confiabilidad (calibración).
  E. Desenlace útil para decidir: racha seca >= 3 décadas.
  F. Desglose por provincia (altiplano vs ceja de selva).
Se evalúa en cortes c >= 9 (fin de noviembre en adelante) porque el RONI de set-nov ya es conocido.
Salida: data/validacion_honesta.json
"""
import json
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
NY, MAXC, TOP_M, MIN_AN, SEED = 45, 21, 15, 10, 42
CUTS = list(range(9, 22))            # cortes evaluados
FIRST_HIST = 10                       # años mínimos de historia para operar (1991)
YEARS = np.arange(1981, 2026)


def rps(p, o):
    p1, p2 = p[..., 0], p[..., 0] + p[..., 1]
    return 0.5 * ((p1 - (o <= 0)) ** 2 + (p2 - (o <= 1)) ** 2)


def phase(v):
    return 2 if v >= .5 else (0 if v <= -.5 else 1)


def load(did):
    b = json.loads((ROOT / "data" / "bloques" / f"d_{did}.json").read_text(encoding="utf-8"))
    nb = b["n_vecinos_esp"]
    A = np.array(b["anom_i8_flat"], float).reshape(nb, NY, MAXC) * b["scale_i8"]
    T = np.array(b["tercil_flat"]).reshape(19, NY, nb)
    Dr = np.array(b["dry_flat"]).reshape(19, NY, nb)
    return dict(b=b, A=A, T=T, D=Dr, nb=nb, rain=np.array(b["rain_rep"], float), roni=np.array(b["roni_son"], float))


def analog(A, T, Dr, ci, cut, y, dist_fn, causal):
    """Devuelve p(3), d5, p_seca3 para el año y, celda representativa 0."""
    V = A[:, :, :cut]
    d = dist_fn(V, V[0, y], y)                              # (nb, 45)
    d[:, y] = np.inf
    if causal:
        d[:, y:] = np.inf
    bc = np.argmin(d, axis=0)
    bd = d[bc, np.arange(NY)]
    ok = np.isfinite(bd)
    if ok.sum() < MIN_AN:
        return None
    idx = np.where(ok)[0]
    order = idx[np.argsort(bd[idx])][:TOP_M]
    td, tt = bd[order], T[ci, order, bc[order]]
    dr = Dr[ci, order, bc[order]]
    w = np.exp(-((td / (np.median(td) + 1e-6)) ** 2))
    w /= w.sum()
    p = np.array([w[tt == k].sum() for k in range(3)])
    p = (p * TOP_M + .5) / (TOP_M + 1.5)
    ps3 = float((w * (dr >= 3)).sum())
    return p, float(np.mean(td[:5])), ps3, len(order)


def clim(t_all, y, causal):
    m = np.arange(NY) < y if causal else np.arange(NY) != y
    tr = t_all[m]
    return np.array([(tr == k).mean() for k in range(3)])


def main():
    dist = json.loads((ROOT / "distritos_puno.json").read_text(encoding="utf-8"))
    nC, nD = len(CUTS), len(dist)
    VAR = ["euc", "recencia", "correlacion", "mahalanobis", "euc+RONI"]
    out = {v: np.full((nD, nC, NY), np.nan) for v in VAR}
    R = {k: np.full((nD, nC, NY), np.nan) for k in ["cl", "pers", "roni", "euc_c", "cl_c", "d5_c", "d5", "shr25", "shr50", "shr75"]}
    PD = np.full((nD, nC, NY, 3), np.nan)      # prob analogos euc (LOYO)
    PS = np.full((nD, nC, NY), np.nan)         # p racha seca >=3 (analogos)
    OS = np.full((nD, nC, NY), np.nan)         # observado racha seca >=3
    CS = np.full((nD, nC, NY), np.nan)         # climatologia racha seca
    OB = np.full((nD, nC, NY), -1)
    PRV = []
    for di, dd in enumerate(dist):
        B = load(dd["id"]); A, T, Dr = B["A"], B["T"], B["D"]; roni = B["roni"]; PRV.append(dd["p"])
        rph = np.array([phase(v) for v in roni])
        for ci_, cut in enumerate(CUTS):
            ci = cut - 3
            t_j = T[ci, :, 0]; OB[di, ci_] = t_j
            dry_j = Dr[ci, :, 0]
            V = A[:, :, :cut]
            flat = V.reshape(-1, cut)
            cov = np.cov(flat.T) + .15 * np.eye(cut)
            Li = np.linalg.cholesky(np.linalg.inv(cov))
            wrec = np.sqrt(np.linspace(.5, 1.5, cut))
            Vz = (V - V.mean(2, keepdims=True)) / (V.std(2, keepdims=True) + 1e-6)
            Vw = V @ Li
            acc = B["rain"][:, :cut].sum(1)

            def e_euc(Vv, q, y): return np.linalg.norm(Vv - q, axis=2)
            def e_rec(Vv, q, y): return np.linalg.norm((Vv - q) * wrec, axis=2)
            def e_cor(Vv, q, y): return np.linalg.norm(Vz - Vz[0, y], axis=2)
            def e_mah(Vv, q, y): return np.linalg.norm(Vw - Vw[0, y], axis=2)
            def e_rn(Vv, q, y):
                d2 = ((Vv - q) ** 2).sum(2) + (1.0 * (roni[None, :] - roni[y])) ** 2
                return np.sqrt(d2)
            fns = dict(zip(VAR, [e_euc, e_rec, e_cor, e_mah, e_rn]))
            for y in range(NY):
                o = t_j[y]
                pc = clim(t_j, y, False); R["cl"][di, ci_, y] = rps(pc, o)
                for v in VAR:
                    r = analog(A, T, Dr, ci, cut, y, fns[v], False)
                    out[v][di, ci_, y] = rps(r[0], o)
                    if v == "euc":
                        p, d5, ps3, _ = r
                        R["d5"][di, ci_, y] = d5; PD[di, ci_, y] = p; PS[di, ci_, y] = ps3
                        OS[di, ci_, y] = dry_j[y] >= 3
                        CS[di, ci_, y] = np.mean(np.delete(dry_j, y) >= 3)
                        for a, nm in [(.25, "shr25"), (.5, "shr50"), (.75, "shr75")]:
                            R[nm][di, ci_, y] = rps(a * p + (1 - a) * pc, o)
                m = np.arange(NY) != y
                q33, q67 = np.percentile(acc[m], [33.333, 66.667])
                ap = np.where(acc[m] <= q33, 0, np.where(acc[m] > q67, 2, 1)); cp = 0 if acc[y] <= q33 else (2 if acc[y] > q67 else 1)
                sub = t_j[m][ap == cp]; pp = np.array([((sub == k).sum() + .5) / (len(sub) + 1.5) for k in range(3)])
                R["pers"][di, ci_, y] = rps(pp, o)
                sub = t_j[m][rph[m] == rph[y]]; pr_ = np.array([((sub == k).sum() + .5) / (len(sub) + 1.5) for k in range(3)])
                R["roni"][di, ci_, y] = rps(pr_, o)
                # causal (solo años anteriores)
                if y >= FIRST_HIST:
                    r = analog(A, T, Dr, ci, cut, y, e_euc, True)
                    if r is not None:
                        R["euc_c"][di, ci_, y] = rps(r[0], o); R["d5_c"][di, ci_, y] = r[1]
                        R["cl_c"][di, ci_, y] = rps(clim(t_j, y, True), o)
        if (di + 1) % 20 == 0:
            print(f"distritos {di + 1}/{nD}", flush=True)

    rng = np.random.default_rng(SEED)
    def skill(a, c, yrs):  # pooled RPSS
        return 1 - np.nanmean(a[:, :, yrs]) / np.nanmean(c[:, :, yrs])
    def boot(fn, yrs, n=600):
        v = []
        for _ in range(n):
            s = rng.choice(yrs, len(yrs)); v.append(fn(s))
        return [round(float(np.percentile(v, 2.5)), 4), round(float(np.percentile(v, 97.5)), 4)]
    ally = np.arange(NY)
    res = {"cortes": CUTS, "nota": "RPSS agrupado sobre distritos, cortes 9..21 y 45 años; IC95 % por bootstrap de años."}

    # B/C: métricas y líneas base
    met = {}
    for v in VAR:
        met[v] = dict(rpss=round(float(skill(out[v], R["cl"], ally)), 4), ic=boot(lambda s: skill(out[v], R["cl"], s), ally))
    for k, nm in [("pers", "persistencia"), ("roni", "solo-RONI"), ("shr25", "analogos25+clim75"), ("shr50", "analogos50+clim50"), ("shr75", "analogos75+clim25")]:
        met[nm] = dict(rpss=round(float(skill(R[k], R["cl"], ally)), 4), ic=boot(lambda s: skill(R[k], R["cl"], s), ally))
    res["metricas"] = met

    # A: control walk-forward
    test = np.arange(FIRST_HIST + 10, NY)  # 2001..2025
    g_wf = np.zeros((nD, nC, NY), bool); g_in = np.zeros((nD, nC, NY), bool)
    for y in test:
        hist = np.arange(FIRST_HIST, y)
        s_h = 1 - np.nanmean(R["euc_c"][:, :, hist], 2) / np.nanmean(R["cl_c"][:, :, hist], 2)
        thr = np.nanpercentile(R["d5_c"][:, :, hist], 90, axis=2)
        g_wf[:, :, y] = (s_h > 0) & (R["d5_c"][:, :, y] <= thr)
        full_s = 1 - np.nanmean(R["euc_c"][:, :, FIRST_HIST:], 2) / np.nanmean(R["cl_c"][:, :, FIRST_HIST:], 2)
        thr_f = np.nanpercentile(R["d5_c"][:, :, FIRST_HIST:], 90, axis=2)
        g_in[:, :, y] = (full_s > 0) & (R["d5_c"][:, :, y] <= thr_f)
    def gated(g, a, c, yrs):
        m = np.zeros_like(g); m[:, :, yrs] = g[:, :, yrs]
        m &= np.isfinite(a) & np.isfinite(c)
        return 1 - a[m].mean() / c[m].mean(), m.sum() / np.isfinite(a[:, :, yrs]).sum()
    ung = 1 - np.nanmean(R["euc_c"][:, :, test]) / np.nanmean(R["cl_c"][:, :, test])
    sw, cw = gated(g_wf, R["euc_c"], R["cl_c"], test)
    si, ci_cov = gated(g_in, R["euc_c"], R["cl_c"], test)
    def bs_gate(g):
        def f(s):
            mm = np.zeros_like(g); mm[:, :, s] = g[:, :, s]
            a = np.concatenate([R["euc_c"][:, :, y][g[:, :, y] & np.isfinite(R["euc_c"][:, :, y])] for y in s]); c = np.concatenate([R["cl_c"][:, :, y][g[:, :, y] & np.isfinite(R["euc_c"][:, :, y])] for y in s])
            return 1 - a.mean() / c.mean()
        return boot(f, test, 300)
    res["control_walk_forward"] = dict(
        anios_prueba=[int(YEARS[test[0]]), int(YEARS[test[-1]])],
        sin_control=dict(rpss=round(float(ung), 4)),
        control_en_muestra=dict(rpss=round(float(si), 4), cobertura=round(float(ci_cov), 3)),
        control_walk_forward=dict(rpss=round(float(sw), 4), cobertura=round(float(cw), 3), ic=bs_gate(g_wf)),
        nota="en_muestra decide con TODOS los años (optimista); walk_forward decide solo con años anteriores y gemelas solo de años anteriores.")

    # D: confiabilidad P(lluvia baja), todos vs control walk-forward
    def rel(mask, p):
        pr = p[..., 0][mask]; ob = (OB[mask] == 0)
        bins = np.linspace(0, 1, 7); rows = []
        for i in range(6):
            s = (pr >= bins[i]) & (pr < bins[i + 1] + (1e-9 if i == 5 else 0))
            if s.sum() >= 30: rows.append([round(float(pr[s].mean()), 3), round(float(ob[s].mean()), 3), int(s.sum())])
        return rows
    allm = np.isfinite(PD[..., 0]) & (OB >= 0)
    base_dry = float((OB[allm] == 0).mean())
    PM = .25 * PD + .75 * (1 / 3)                         # mezcla calibrada: 25 % gemelas + 75 % climatología
    res["confiabilidad_lluvia_baja"] = dict(analogos_crudo=rel(allm, PD), mezcla_25_75=rel(allm, PM), frecuencia_base_baja=round(base_dry, 3),
                                           nota="cada fila = [prob. pronosticada media, frecuencia observada, n]")

    # E: racha seca >= 3 décadas
    m = np.isfinite(PS)
    bs_an = ((PS - OS) ** 2)[m].mean(); bs_cl = ((CS - OS) ** 2)[m].mean()
    # control (regla RPSS en muestra, como la demo) aplicado a racha seca
    res["racha_seca_3dec"] = dict(brier_skill=round(float(1 - bs_an / bs_cl), 4), frecuencia_base=round(float(np.nanmean(OS)), 3),
                                  nota="BSS > 0 = mejor que la frecuencia climatológica")
    shr = .5 * PS + .5 * CS
    res["racha_seca_3dec"]["brier_skill_mezcla50"] = round(float(1 - ((shr - OS) ** 2)[m].mean() / bs_cl), 4)

    # F: provincias (altiplano vs ceja de selva)
    sel = np.array([p in ("Carabaya", "Sandia") for p in PRV])
    fam = {}
    for nm, mk in [("Carabaya+Sandia (ceja de selva)", sel), ("resto (altiplano)", ~sel)]:
        fam[nm] = dict(distritos=int(mk.sum()), rpss=round(float(1 - np.nanmean(out["euc"][mk]) / np.nanmean(R["cl"][mk])), 4),
                       rpss_mezcla50=round(float(1 - np.nanmean(R["shr50"][mk]) / np.nanmean(R["cl"][mk])), 4))
    res["por_region"] = fam

    # por corte (euc, mezcla50, solo-roni) para tabla
    res["por_corte"] = [dict(corte=c, euc=round(float(1 - np.nanmean(out["euc"][:, i]) / np.nanmean(R["cl"][:, i])), 4),
                             mezcla50=round(float(1 - np.nanmean(R["shr50"][:, i]) / np.nanmean(R["cl"][:, i])), 4),
                             roni=round(float(1 - np.nanmean(R["roni"][:, i]) / np.nanmean(R["cl"][:, i])), 4)) for i, c in enumerate(CUTS)]
    (ROOT / "data" / "validacion_honesta.json").write_text(json.dumps(res, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(res, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
