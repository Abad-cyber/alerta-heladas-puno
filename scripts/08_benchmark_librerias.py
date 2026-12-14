#!/usr/bin/env python3
"""08_benchmark_librerias.py
Benchmark con vectores REALES de campañas (bloques int8 de los 109 distritos) frente a librerías de referencia:
fuerza bruta NumPy, cKDTree (SciPy), FAISS Flat, FAISS HNSW y hnswlib. k=10, consulta individual (latencia).
Salida: data/benchmark_librerias.json
"""
import json, sys, time
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree
import faiss, hnswlib
ROOT = Path(__file__).resolve().parent.parent
dims = [int(a) for a in sys.argv[1:]] or [3, 9, 18]
X = []
for d in json.loads((ROOT / "distritos_puno.json").read_text(encoding="utf-8")):
    b = json.loads((ROOT / "data" / "bloques" / f"d_{d['id']}.json").read_text(encoding="utf-8"))
    X.append(np.array(b["anom_i8_flat"], np.float32).reshape(b["n_vecinos_esp"] * 45, 21) * b["scale_i8"])
X = np.unique(np.vstack(X), axis=0); rng = np.random.default_rng(42)
qi = rng.choice(len(X), 400, replace=False); K = 10
out = {"n_vectores_unicos": int(len(X)), "k": K, "consultas": 400, "resultados": {}}
for dm in dims:
    V = np.ascontiguousarray(X[:, :dm]); Q = V[qi]; res = []
    t = time.perf_counter(); gt = []
    for q in Q:
        d = ((V - q) ** 2).sum(1); o = np.argsort(d)[:K + 1]; gt.append(d[o[K]] * (1 + 1e-5) + 1e-9)   # radio del k-ésimo vecino
    tb = (time.perf_counter() - t) / len(Q) * 1000
    res.append(["Bruta NumPy", round(tb, 3), 1.0, 0.0])
    def run(name, build, query):
        t0 = time.perf_counter(); ix = build(); tc = time.perf_counter() - t0
        t0 = time.perf_counter(); rc = 0
        for q, g in zip(Q, gt):
            r = [int(i) for i in query(ix, q) if i >= 0]; rc += int((((V[r] - q) ** 2).sum(1) <= g).sum()) if r else 0
        res.append([name, round((time.perf_counter() - t0) / len(Q) * 1000, 3), round(rc / (len(Q) * K), 3), round(tc, 2)])
    run("cKDTree", lambda: cKDTree(V), lambda ix, q: ix.query(q, K + 1)[1][1:])
    def f_flat():
        i = faiss.IndexFlatL2(dm); i.add(V); return i
    run("FAISS Flat", f_flat, lambda ix, q: ix.search(q[None], K + 1)[1][0][1:])
    def f_hn():
        i = faiss.IndexHNSWFlat(dm, 16); i.hnsw.efConstruction = 100; i.add(V); i.hnsw.efSearch = 64; return i
    run("FAISS HNSW", f_hn, lambda ix, q: ix.search(q[None], K + 1)[1][0][1:])
    def h_lib():
        i = hnswlib.Index(space="l2", dim=dm); i.init_index(len(V), M=16, ef_construction=100); i.add_items(V); i.set_ef(64); return i
    run("hnswlib", h_lib, lambda ix, q: ix.knn_query(q[None], K + 1)[0][0][1:])
    out["resultados"][str(dm)] = res; print(dm, res, flush=True)
p = ROOT / "data" / "benchmark_librerias.json"
old = json.loads(p.read_text()) if p.exists() else {}
old.setdefault("resultados", {}).update(out["resultados"]); old.update({k: v for k, v in out.items() if k != "resultados"})
p.write_text(json.dumps(old, ensure_ascii=False, indent=1), encoding="utf-8")
