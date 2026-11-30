#!/usr/bin/env python3
"""Descarga clima diario REAL (NASA POWER) para los 109 distritos de Puno y genera clima_puno.json.
Uso:  python descargar_clima.py            (necesita internet; solo librería estándar)
Variables: T2M_MIN, T2M_MAX, RH2M, WS10M, ALLSKY_SFC_SW_DWN, PRECTOTCORR.  Reanudable: guarda cada celda en cache_power/.
Para tener un "hoy" real: ejecútalo cada día (cron o Programador de tareas); baja hasta ~5 días atrás y regenera clima_puno.json."""
import json, os, time, urllib.request, urllib.error
from datetime import date, timedelta
INI = 2001
FIN_D = (date.today() - timedelta(days=5)).strftime('%Y%m%d')   # NASA POWER publica con ~3-5 días de retraso
DIST = json.load(open('distritos_puno.json', encoding='utf-8'))
snap = lambda la, lo: (round(round(la / 0.5) * 0.5, 2), round(round(lo / 0.625) * 0.625, 3))  # malla MERRA-2
celdas, dc = [], []
for d in DIST:
    c = snap(d['lat'], d['lon'])
    if c not in celdas: celdas.append(c)
    dc.append(celdas.index(c))
print(len(DIST), 'distritos ->', len(celdas), 'celdas')
os.makedirs('cache_power', exist_ok=True)
P = ['T2M_MIN', 'T2M_MAX', 'RH2M', 'WS10M', 'ALLSKY_SFC_SW_DWN', 'PRECTOTCORR']  # mismo orden que la página
def bajar(la, lo):
    f = f'cache_power/{la}_{lo}_{FIN_D}.json'
    if os.path.exists(f): return json.load(open(f))
    url = ('https://power.larc.nasa.gov/api/temporal/daily/point?parameters=' + ','.join(P) +
           f'&community=AG&longitude={lo}&latitude={la}&start={INI}0101&end={FIN_D}&format=JSON')
    for intento in range(6):
        try:
            r = json.load(urllib.request.urlopen(url, timeout=180))['properties']['parameter']
            json.dump(r, open(f, 'w')); return r
        except Exception as e:
            print('  reintento', intento + 1, e); time.sleep(10 * (intento + 1))
    raise SystemExit('No se pudo bajar la celda %s,%s' % (la, lo))
def limpiar(v):  # -999 = faltante -> interpolar
    o = [None if x == -999 else x for x in v]
    for i, x in enumerate(o):
        if x is None:
            a = next((o[j] for j in range(i - 1, -1, -1) if o[j] is not None), None)
            b = next((o[j] for j in range(i + 1, len(o)) if o[j] is not None), None)
            o[i] = a if b is None else b if a is None else (a + b) / 2
    return o
out = []
for k, (la, lo) in enumerate(celdas):
    print(f'[{k + 1}/{len(celdas)}] celda {la}, {lo}')
    r = bajar(la, lo); fechas = sorted(r['T2M_MIN'])
    while fechas and any(r[x][fechas[-1]] == -999 for x in P): fechas.pop()   # recorta días aún sin dato
    v = [limpiar([r[p][f] for f in fechas]) for p in P]
    out.append({'lat': la, 'lon': lo, 'v': [[round(x, 1) for x in a] for a in v]})
    time.sleep(1)
N = min(len(c['v'][0]) for c in out)
for c in out: c['v'] = [a[:N] for a in c['v']]
json.dump({'fuente': 'NASA POWER (MERRA-2) 2001-2025', 'start': f'{INI}-01-01', 'n': N, 'dc': dc, 'cells': out},
          open('clima_puno.json', 'w'), separators=(',', ':'))
print('Listo: clima_puno.json  (cárgalo en la página con "Cargar clima real")')
