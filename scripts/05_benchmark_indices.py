#!/usr/bin/env python3
"""05_benchmark_indices.py
Hito 3: Implementación formal de índices propios (VP-Tree exacto y HNSW) y benchmark:
  - Verifica que VP-Tree == Fuerza Bruta (Recall@10 = 1.000).
  - Mide: Recall@10, QPS, ms/consulta, distancias calculadas, tiempo de construcción y memoria (MB).
  - Estudia la maldición de la dimensionalidad de forma natural: 3D (sep) -> 9D (nov) -> 18D (feb).
  - Escala con datos reales del recuadro andino CHIRPS v3 (hasta 1,000,000+ vectores reales).
  - Soporta FAISS y hnswlib automáticamente si están instalados (ej. en Google Colab).
Guarda: data/benchmark_campanas.json
"""
import heapq
import json
import math
import pickle
import time
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

try:
    import faiss
    HAS_FAISS = True
except Exception:
    HAS_FAISS = False

try:
    import hnswlib
    HAS_HNSWLIB = True
except Exception:
    HAS_HNSWLIB = False

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"


# ═══════════════════════════════════════════════════════════════════════
# 1. VP-TREE PROPIO (Yianilos 1993) CON CONTADOR DE DISTANCIAS
# ═══════════════════════════════════════════════════════════════════════
class VPTree:
    def __init__(self, X, seed=7):
        self.X = np.ascontiguousarray(X, dtype=np.float32)
        self.rng = np.random.default_rng(seed)
        self.dist_count = 0
        ids = np.arange(len(self.X), dtype=np.int32)
        self.root = self._build(ids)

    def _dist_batch(self, q, idxs):
        self.dist_count += len(idxs)
        diff = self.X[idxs] - q
        return np.sqrt((diff * diff).sum(axis=1))

    def _dist_one(self, q, i):
        self.dist_count += 1
        d = self.X[i] - q
        return float(np.sqrt(np.dot(d, d)))

    def _build(self, ids):
        n = len(ids)
        if n == 0:
            return None
        if n == 1:
            return (int(ids[0]), 0.0, None, None)
        k = int(self.rng.integers(0, n))
        vp = int(ids[k])
        rest = np.delete(ids, k)
        ds = self._dist_batch(self.X[vp], rest)
        med = float(np.median(ds))
        left_mask = ds < med
        # Evitar partición vacía si hay distancias repetidas
        if not np.any(left_mask) or np.all(left_mask):
            order = np.argsort(ds)
            half = len(order) // 2
            left_ids = rest[order[:half]]
            right_ids = rest[order[half:]]
            med = float(ds[order[half]])
        else:
            left_ids = rest[left_mask]
            right_ids = rest[~left_mask]
        return (vp, med, self._build(left_ids), self._build(right_ids))

    def query(self, q, k=10):
        heap = []  # max-heap via (-dist, idx)
        tau = float("inf")
        X = self.X

        def go(node):
            nonlocal tau
            if node is None:
                return
            vp, mu, left, right = node
            d = self._dist_one(q, vp)
            if len(heap) < k:
                heapq.heappush(heap, (-d, vp))
                if len(heap) == k:
                    tau = -heap[0][0]
            elif d < tau:
                heapq.heapreplace(heap, (-d, vp))
                tau = -heap[0][0]

            if left is None and right is None:
                return
            if d < mu:
                go(left)
                if d + tau >= mu:
                    go(right)
            else:
                go(right)
                if d - tau <= mu:
                    go(left)

        go(self.root)
        res = sorted([(-neg_d, idx) for neg_d, idx in heap])
        return np.array([idx for _, idx in res], dtype=np.int32)


# ═══════════════════════════════════════════════════════════════════════
# 2. HNSW PROPIO (Malkov & Yashunin 2018) CON CONTADOR DE DISTANCIAS
# ═══════════════════════════════════════════════════════════════════════
class SimpleHNSW:
    def __init__(self, X, M=12, ef_construction=64, seed=3):
        self.X = np.ascontiguousarray(X, dtype=np.float32)
        self.M = M
        self.M0 = 2 * M
        self.efc = ef_construction
        self.mL = 1.0 / math.log(M)
        self.rng = np.random.default_rng(seed)
        self.nb = []
        self.ep0 = -1
        self.L0 = -1
        self.dist_count = 0
        self._build_all()

    def _dist(self, q, i):
        self.dist_count += 1
        d = self.X[i] - q
        return float(np.sqrt(np.dot(d, d)))

    def _search_layer(self, q, ep_list, ef, layer):
        vis = set(ep_list)
        cand = []
        res = []
        for e in ep_list:
            d = self._dist(q, e)
            heapq.heappush(cand, (d, e))
            heapq.heappush(res, (-d, e))
            if len(res) > ef:
                heapq.heappop(res)

        while cand:
            d_c, c = heapq.heappop(cand)
            worst_r = -res[0][0]
            if len(res) >= ef and d_c > worst_r:
                break
            for e in self.nb[c][layer]:
                if e in vis:
                    continue
                vis.add(e)
                de = self._dist(q, e)
                worst_r = -res[0][0]
                if len(res) < ef or de < worst_r:
                    heapq.heappush(cand, (de, e))
                    heapq.heappush(res, (-de, e))
                    if len(res) > ef:
                        heapq.heappop(res)

        return sorted([(-neg_d, idx) for neg_d, idx in res])

    def _build_all(self):
        n = len(self.X)
        self.nb = [[] for _ in range(n)]
        for i in range(n):
            x = self.X[i]
            lvl = int(-math.log(float(self.rng.random()) + 1e-12) * self.mL)
            self.nb[i] = [[] for _ in range(lvl + 1)]
            if self.ep0 < 0:
                self.ep0 = i
                self.L0 = lvl
                continue
            ep = [self.ep0]
            for lc in range(self.L0, lvl, -1):
                ep = [self._search_layer(x, ep, 1, lc)[0][1]]
            for lc in range(min(lvl, self.L0), -1, -1):
                R = self._search_layer(x, ep, self.efc, lc)
                m_lim = self.M0 if lc == 0 else self.M
                sel = [idx for _, idx in R[:self.M]]
                self.nb[i][lc] = sel
                for e in sel:
                    arr = self.nb[e][lc]
                    arr.append(i)
                    if len(arr) > m_lim:
                        arr.sort(key=lambda u: self._dist(self.X[e], u))
                        del arr[m_lim:]
                ep = [idx for _, idx in R]
            if lvl > self.L0:
                self.ep0 = i
                self.L0 = lvl

    def query(self, q, k=10, ef=40):
        ep = [self.ep0]
        for lc in range(self.L0, 0, -1):
            ep = [self._search_layer(q, ep, 1, lc)[0][1]]
        res = self._search_layer(q, ep, max(ef, k), 0)
        return np.array([idx for _, idx in res[:k]], dtype=np.int32)


def benchmark_block(name, X, Q, k=10, include_own=True):
    n, d = X.shape
    dmat_gt = np.sqrt(((X[:, None, :] - Q[None, :, :]) ** 2).sum(axis=2))  # (n, nq)
    gt_kth_dist = np.partition(dmat_gt, k - 1, axis=0)[k - 1]               # (nq,)

    rows = []

    def run_method(label, fn, build_s, mem_mb, count_getter=None, count_reset=None, exact_n=False):
        if count_reset:
            count_reset()
        t0 = time.perf_counter()
        preds = [fn(q) for q in Q]
        elapsed = time.perf_counter() - t0
        if count_getter is not None:
            dists_per_q = count_getter() / len(Q)
        elif exact_n:
            dists_per_q = float(n)
        else:
            dists_per_q = None
        ms = elapsed / len(Q) * 1000.0
        qps = len(Q) / max(elapsed, 1e-9)
        # Recall@10 tolerante a empates exactos de distancia (ej. 0.0 lluvia en sep)
        rec_list = []
        for qi, (p, q) in enumerate(zip(preds, Q)):
            dp = np.sqrt(((X[p] - q) ** 2).sum(axis=1))
            rec_list.append(float(np.mean(dp <= gt_kth_dist[qi] + 1e-5)))
        rec = float(np.mean(rec_list))
        rows.append({
            "metodo": label,
            "ms_consulta": round(ms, 4),
            "qps": round(qps, 1),
            "recall_at_10": round(rec, 4),
            "distancias_por_consulta": round(float(dists_per_q), 1) if dists_per_q is not None else None,
            "pct_escaneado": round(100.0 * float(dists_per_q) / n, 2) if dists_per_q is not None else None,
            "construccion_s": round(build_s, 3),
            "memoria_mb": round(mem_mb, 2),
        })
        d_str = f"{dists_per_q:9.1f} ({100*dists_per_q/n:5.1f}%)" if dists_per_q is not None else "        – (intern)"
        print(
            f"  {label:22s} | {ms:7.3f} ms | {qps:8.1f} QPS | rec@10={rec:.3f} | "
            f"dists={d_str} | build={build_s:5.2f}s | mem={mem_mb:5.1f} MB",
            flush=True,
        )

    # 1. Fuerza bruta NumPy
    run_method(
        "Fuerza bruta NumPy",
        lambda q: np.argpartition(((X - q) ** 2).sum(axis=1), k)[:k],
        0.0,
        X.nbytes / 1e6,
        exact_n=True,
    )

    # 2. cKDTree (SciPy)
    t0 = time.perf_counter()
    ck = cKDTree(X)
    t_ck = time.perf_counter() - t0
    run_method("cKDTree (SciPy)", lambda q: ck.query(q, k)[1], t_ck, (X.nbytes + len(pickle.dumps(ck)) * 0.25) / 1e6)

    # 3. VP-Tree y HNSW propios
    if include_own:
        t0 = time.perf_counter()
        vp = VPTree(X)
        t_vp = time.perf_counter() - t0
        run_method(
            "VP-Tree propio",
            lambda q: vp.query(q, k),
            t_vp,
            (X.nbytes + n * 48) / 1e6,
            count_getter=lambda: vp.dist_count,
            count_reset=lambda: setattr(vp, "dist_count", 0),
        )

        # HNSW propio (solo en subconjunto manejable <= 30k en Python puro)
        if n <= 30000:
            t0 = time.perf_counter()
            hn = SimpleHNSW(X, M=12, ef_construction=64)
            t_hn = time.perf_counter() - t0
            for ef in [20, 40, 80]:
                run_method(
                    f"HNSW propio (ef={ef})",
                    lambda q, efv=ef: hn.query(q, k, ef=efv),
                    t_hn,
                    (X.nbytes + n * 12 * 2 * 4) / 1e6,
                    count_getter=lambda: hn.dist_count,
                    count_reset=lambda: setattr(hn, "dist_count", 0),
                )

    # 4. FAISS y hnswlib (si están disponibles sin bloqueo de DLL, ej. Colab)
    if HAS_FAISS:
        faiss.omp_set_num_threads(1)
        t0 = time.perf_counter()
        fl = faiss.IndexFlatL2(d)
        fl.add(X)
        t_fl = time.perf_counter() - t0
        run_method("FAISS Flat", lambda q: fl.search(q[None], k)[1][0], t_fl, len(faiss.serialize_index(fl)) / 1e6)

        t0 = time.perf_counter()
        fh = faiss.IndexHNSWFlat(d, 16)
        fh.hnsw.efConstruction = 64
        fh.add(X)
        t_fh = time.perf_counter() - t0
        for ef in [20, 40, 80]:
            def qf(q, efv=ef):
                fh.hnsw.efSearch = efv
                return fh.search(q[None], k)[1][0]
            run_method(f"FAISS HNSW (ef={ef})", qf, t_fh, len(faiss.serialize_index(fh)) / 1e6)

    if HAS_HNSWLIB:
        t0 = time.perf_counter()
        hl = hnswlib.Index(space="l2", dim=d)
        hl.init_index(max_elements=n, ef_construction=64, M=16)
        hl.add_items(X, np.arange(n))
        t_hl = time.perf_counter() - t0
        for ef in [20, 40, 80]:
            def qh(q, efv=ef):
                hl.set_ef(efv)
                return hl.knn_query(q, k=k)[0][0]
            run_method(f"hnswlib (ef={ef})", qh, t_hl, (X.nbytes + n * 16 * 8) / 1e6)

    return {"nombre": name, "n": int(n), "dim": int(d), "k": k, "resultados": rows}


def main():
    z = np.load(RAW / "puno_campanas_procesadas.npz")
    anom = z["anom_loyo"]  # (45, 27, 2272)
    rng = np.random.default_rng(123)

    resultados = {"entorno": {"faiss": HAS_FAISS, "hnswlib": HAS_HNSWLIB}, "experimentos": []}

    # Experimento 1: Crecimiento natural de dimensión en Puno (muestra de 15,000 vectores reales por corte)
    # Muestra de 334 celdas x 45 años = 15,030 vectores reales
    cell_sample = rng.choice(anom.shape[2], size=334, replace=False)
    for d in [3, 9, 18]:
        X_d = anom[:, :d, cell_sample].transpose(0, 2, 1).reshape(-1, d).astype(np.float32)
        q_idx = rng.choice(len(X_d), size=60, replace=False)
        Q_d = X_d[q_idx]
        print(f"\n=== PUNO REAL: N={len(X_d)} vectores, dim={d}D ===", flush=True)
        resultados["experimentos"].append(benchmark_block(f"Puno real {d}D", X_d, Q_d, k=10, include_own=True))

    # Experimento 2: Escala real Andina (>1,000,000 vectores reales de CHIRPS v3)
    za = np.load(RAW / "chirps_andes_1981_2026.npz")
    deks = za["deks"].tolist()
    dek_to_idx = {dk: i for i, dk in enumerate(deks)}
    rain_u16 = za["rain_tenths_u16"]  # (1653, N_andes)
    n_and = rain_u16.shape[1]
    print(f"\nConstruyendo vectores reales del recuadro andino ({n_and} celdas tierra x 45 años)...", flush=True)
    # Construir vectores 12D (sep..dic = 12 décadas) reales sobre 45 años -> ~1.1M+ vectores reales
    d_scale = 12
    camp_and = np.zeros((45, d_scale, n_and), dtype=np.float32)
    for yi, yr in enumerate(range(1981, 2026)):
        s = dek_to_idx[f"{yr}.09.1"]
        camp_and[yi] = rain_u16[s:s + d_scale].astype(np.float32) / 10.0
    m_a = camp_and.mean(axis=0, keepdims=True)
    sd_a = np.maximum(camp_and.std(axis=0, keepdims=True), 1.0)
    X_big = ((camp_and - m_a) / sd_a).transpose(0, 2, 1).reshape(-1, d_scale).astype(np.float32)
    # Limitar memoria de gt para N=1,000,000 (1M * 40 * 4 bytes = 160 MB -> seguro!)
    if len(X_big) > 1_000_000:
        X_big = np.ascontiguousarray(X_big[:1_000_000])
    Q_big = X_big[rng.choice(len(X_big), size=20, replace=False)]
    print(f"\n=== ESCALA ANDES REAL: N={len(X_big):,} vectores reales, dim={d_scale}D ===", flush=True)
    resultados["experimentos"].append(
        benchmark_block(f"Escala Andes {len(X_big)//1000}k real {d_scale}D", X_big, Q_big, k=10, include_own=False)
    )

    out_f = ROOT / "data" / "benchmark_campanas.json"
    out_f.write_text(json.dumps(resultados, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nBenchmark guardado en {out_f}", flush=True)


if __name__ == "__main__":
    main()
