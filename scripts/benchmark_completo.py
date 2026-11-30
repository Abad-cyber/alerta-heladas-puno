#!/usr/bin/env python3
"""Benchmark completo de búsqueda por similitud en 8D:
Fuerza bruta (NumPy), cKDTree (SciPy), FAISS Flat y FAISS HNSW
evaluando QPS vs. Recall@10 para efSearch in [10, 20, 40, 80, 160].

Uso:
  python scripts/benchmark_completo.py [ruta_json] [n_escala]
Requisitos:
  pip install faiss-cpu scipy numpy
"""
import json
import pickle
import sys
import time
from pathlib import Path

import faiss
import numpy as np
from scipy.spatial import cKDTree

faiss.omp_set_num_threads(1)

ROOT = Path(__file__).resolve().parent.parent
RUTA = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'data' / 'clima_puno.json'
NESC = int(sys.argv[2]) if len(sys.argv) > 2 else 200000
K = 10
EF_LIST = [10, 20, 40, 80, 160]

J = json.loads(RUTA.read_text(encoding='utf-8'))
# Vector 8D unificado: [Tmin, Tmax, RH, WS, SW, P, sin(doy), cos(doy)]
PESOS = np.sqrt(np.array([4, 1, 2, 1, 1, 0, 2, 1], float))

t0 = np.datetime64(J['start'])
X_list = []
for c in J['cells']:
    v = np.array(c['v'], float).T[:, :6]
    n = len(v)
    d = (t0 + np.arange(n)).astype('datetime64[D]')
    doy = (d - d.astype('datetime64[Y]')).astype(int) + 1
    ang = 2 * np.pi * doy / 365.25
    z = np.column_stack([v, np.sin(ang), np.cos(ang)])
    X_list.append((z - z.mean(0)) / (z.std(0) + 1e-9) * PESOS)

REAL = np.vstack(X_list).astype('float32')
rng = np.random.default_rng(0)


def tamano_mb(obj):
    return len(pickle.dumps(obj)) / 1e6


def medir_bloque(nombre, X, Q):
    n, d = X.shape
    res = []
    gt = np.array([np.argsort(((X - q) ** 2).sum(1))[:K] for q in Q[:50]])

    def bruto(q):
        return np.argpartition(((X - q) ** 2).sum(1), K)[:K]

    t = time.perf_counter()
    kd = cKDTree(X)
    tk = time.perf_counter() - t

    t = time.perf_counter()
    fl = faiss.IndexFlatL2(d)
    fl.add(X)
    tf = time.perf_counter() - t

    t = time.perf_counter()
    hn = faiss.IndexHNSWFlat(d, 12)
    hn.hnsw.efConstruction = 64
    hn.add(X)
    th = time.perf_counter() - t

    mets = [
        ('Fuerza bruta NumPy', bruto, 0.0, X.nbytes / 1e6),
        ('cKDTree (SciPy)', lambda q: kd.query(q, K)[1], tk, X.nbytes / 1e6 + tamano_mb(kd) * 0.3),
        ('FAISS Flat', lambda q: fl.search(q[None], K)[1][0], tf, len(faiss.serialize_index(fl)) / 1e6),
    ]

    for ef in EF_LIST:
        def hnsw_q(q, ef_val=ef):
            hn.hnsw.efSearch = ef_val
            return hn.search(q[None], K)[1][0]
        mets.append((f'FAISS HNSW (ef={ef})', hnsw_q, th, len(faiss.serialize_index(hn)) / 1e6))

    for nom, fn, tb, mem in mets:
        t = time.perf_counter()
        for q in Q:
            fn(q)
        total_s = time.perf_counter() - t
        ms = total_s / len(Q) * 1000
        qps = len(Q) / total_s
        rec = np.mean([len(set(fn(q)) & set(g)) / K for q, g in zip(Q[:50], gt)])
        res.append(dict(
            metodo=nom,
            ms_consulta=round(ms, 4),
            qps=round(qps, 1),
            recall_at_10=round(float(rec), 4),
            construccion_s=round(tb, 3),
            memoria_mb=round(mem, 1),
        ))
        print(f'{nom:22s} {ms:8.4f} ms | {qps:9.1f} QPS | recall@{K}={rec:.3f} | build={tb:6.2f}s | mem={mem:6.1f} MB', flush=True)

    return dict(n=int(n), dim=int(d), k=K, resultados=res)


out = {}
print(f'\n== REAL ({RUTA.name}): {len(REAL)} vectores x {REAL.shape[1]} dims')
out['real'] = medir_bloque('real', REAL, REAL[rng.choice(len(REAL), 200, replace=False)])

reps = int(np.ceil(NESC / len(REAL)))
ESC = np.vstack([REAL + rng.normal(0, 0.4, REAL.shape).astype('float32') for _ in range(reps)])[:NESC]
print(f'\n== ESCALA (réplicas con ruido para probar 200k+): {len(ESC)} vectores x {ESC.shape[1]} dims')
out['escala'] = medir_bloque('escala', ESC, ESC[rng.choice(len(ESC), 200, replace=False)])

out_file = ROOT / 'benchmark_resultados.json'
out_file.write_text(json.dumps(out, indent=2), encoding='utf-8')
print(f'\nGuardado: {out_file}')
