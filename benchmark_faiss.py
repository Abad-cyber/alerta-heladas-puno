#!/usr/bin/env python3
"""Benchmark de búsqueda por similitud: fuerza bruta (NumPy), cKDTree (SciPy), FAISS Flat y FAISS HNSW.
Datos: vectores diarios REALES de clima_puno.json (6 variables + época del año, estandarizados y ponderados).
Escala: replica los vectores reales con ruido pequeño (se marca como sintético).  pip install faiss-cpu scipy numpy
Uso: python benchmark_faiss.py [clima_puno.json] [n_escala]"""
import json, sys, time, pickle, numpy as np, faiss
from scipy.spatial import cKDTree
faiss.omp_set_num_threads(1)
ruta = sys.argv[1] if len(sys.argv) > 1 else 'clima_puno.json'
NESC = int(sys.argv[2]) if len(sys.argv) > 2 else 200000
J = json.load(open(ruta, encoding='utf-8'))
PESOS = np.sqrt(np.array([1, 4, 2, 1, 1, 0, 2, 1], float))   # pesos afinados en la validación 2024-2025
t0 = np.datetime64(J['start']); X = []
for c in J['cells']:
    v = np.array(c['v'], float).T; n = len(v); d = (t0 + np.arange(n)).astype('datetime64[D]')
    doy = (d - d.astype('datetime64[Y]')).astype(int) + 1; a = 2 * np.pi * doy / 365.25
    z = np.column_stack([v, np.sin(a), np.cos(a)]); X.append((z - z.mean(0)) / (z.std(0) + 1e-9) * PESOS)
REAL = np.vstack(X).astype('float32'); K = 6; rng = np.random.default_rng(0)
def tamano(o): return len(pickle.dumps(o)) / 1e6
def medir(nombre, X, Q):
    n, d = X.shape; res = []
    gt = np.array([np.argsort(((X - q) ** 2).sum(1))[:K] for q in Q[:50]])        # verdad exacta
    def bruto(q): return np.argpartition(((X - q) ** 2).sum(1), K)[:K]
    t = time.perf_counter(); kd = cKDTree(X); tk = time.perf_counter() - t
    t = time.perf_counter(); fl = faiss.IndexFlatL2(d); fl.add(X); tf = time.perf_counter() - t
    t = time.perf_counter(); hn = faiss.IndexHNSWFlat(d, 12); hn.hnsw.efConstruction = 64; hn.add(X); hn.hnsw.efSearch = 40; th = time.perf_counter() - t
    mets = [('Fuerza bruta NumPy', bruto, 0, X.nbytes / 1e6),
            ('cKDTree (SciPy)', lambda q: kd.query(q, K)[1], tk, X.nbytes / 1e6 + tamano(kd) * 0.3),
            ('FAISS Flat', lambda q: fl.search(q[None], K)[1][0], tf, len(faiss.serialize_index(fl)) / 1e6),
            ('FAISS HNSW', lambda q: hn.search(q[None], K)[1][0], th, len(faiss.serialize_index(hn)) / 1e6)]
    for nom, f, tb, mem in mets:
        t = time.perf_counter()
        for q in Q: f(q)
        ms = (time.perf_counter() - t) / len(Q) * 1000
        rec = np.mean([len(set(f(q)) & set(g)) / K for q, g in zip(Q[:50], gt)])
        res.append(dict(metodo=nom, ms_consulta=round(ms, 4), recall=round(float(rec), 4), construccion_s=round(tb, 3), memoria_mb=round(mem, 1)))
        print(f'{nom:20s} {ms:9.4f} ms  recall@{K}={rec:.3f}  build={tb:7.2f}s  mem={mem:7.1f} MB', flush=True)
    return dict(n=int(n), dim=int(d), resultados=res)
out = {}
print(f'\n== REAL: {len(REAL)} vectores x {REAL.shape[1]} dims'); out['real'] = medir('real', REAL, REAL[rng.choice(len(REAL), 200, replace=False)])
reps = int(np.ceil(NESC / len(REAL))); ESC = np.vstack([REAL + rng.normal(0, .4, REAL.shape).astype('float32') for _ in range(reps)])[:NESC]
print(f'\n== ESCALA (réplicas de los reales con ruido; los árboles pueden salir optimistas): {len(ESC)} vectores'); out['escala'] = medir('escala', ESC, ESC[rng.choice(len(ESC), 200, replace=False)])
json.dump(out, open('benchmark_resultados.json', 'w'), indent=1); print('\nGuardado: benchmark_resultados.json')
