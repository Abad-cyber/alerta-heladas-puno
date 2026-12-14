#!/usr/bin/env python3
"""09_registro_prospectivo.py
Congela HOY el pronóstico de la campaña 2026-27 (corte 9 = fin de noviembre) para los 109 distritos, con huella SHA-256,
para evaluarlo después sin posibilidad de ajuste a posteriori. Se evalúa cuando CHIRPS publique las décadas
2026.12.1 a 2027.01.3 (6 décadas siguientes): RPSS y Brier contra la climatología.
Probabilidad publicada = 25 % gemelas + 75 % tasa base (mezcla calibrada, ver 07_validacion_honesta.py).
"""
import json, hashlib, datetime
from pathlib import Path
import numpy as np
ROOT = Path(__file__).resolve().parent.parent
CUT, NY, MAXC, TOP_M, A = 9, 45, 21, 15, .25
reg = []
for d in json.loads((ROOT / "distritos_puno.json").read_text(encoding="utf-8")):
    b = json.loads((ROOT / "data" / "bloques" / f"d_{d['id']}.json").read_text(encoding="utf-8"))
    nb, sc, ci = b["n_vecinos_esp"], b["scale_i8"], CUT - 3
    X = (np.array(b["anom_i8_flat"], float).reshape(nb, NY, MAXC)[:, :, :CUT] * sc)
    q = np.array(b["anom_2026_i8"][:CUT]) * sc
    T = np.array(b["tercil_flat"]).reshape(19, NY, nb)
    dd = np.linalg.norm(X - q, axis=2)                       # (nb, 45)
    flat = dd.ravel(); order = np.argsort(flat, kind="stable")[:250]   # igual que la app: 250 vecinos exactos, máx. 1 por año
    seen, o_td, o_tt, o_yr = set(), [], [], []
    for i in order:
        c, y = divmod(int(i), NY)
        if y in seen: continue
        seen.add(y); o_td.append(flat[i]); o_tt.append(T[ci, y, c]); o_yr.append(y)
        if len(o_td) >= TOP_M: break
    td, tt, o = np.array(o_td), np.array(o_tt), np.array(o_yr)
    w = np.exp(-((td / (np.median(td) + 1e-6)) ** 2)); w /= w.sum()
    p = np.array([w[tt == k].sum() for k in range(3)])
    base = np.array(b["base_rate"][ci]); cal = A * p + (1 - A) * base
    ok = bool(b["rpss"][ci] > 0 and len(o) >= 10 and td[:5].mean() <= b["d5_p90"][ci])
    reg.append(dict(id=d["id"], distrito=d["n"], provincia=d["p"], gemelas=[int(b["years"][i]) for i in o[:5]],
                    p_gemelas=[round(float(x), 3) for x in p], tasa_base=[round(float(x), 3) for x in base],
                    p_publicada=[round(float(x), 3) for x in cal], pasa_control=ok))
body = json.dumps(reg, ensure_ascii=False, sort_keys=True)
out = dict(creado=str(datetime.date.today()), corte="fin de noviembre de 2026 (9 décadas)", evaluar_con="décadas 2026.12.1 a 2027.01.3 de CHIRPS (final)",
           sha256=hashlib.sha256(body.encode()).hexdigest(), distritos=reg)
(ROOT / "data" / "registro_prospectivo_2026.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
print(len(reg), "distritos · sha256", out["sha256"][:16], "· pasan control:", sum(r["pasa_control"] for r in reg))
