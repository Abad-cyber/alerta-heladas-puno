#!/usr/bin/env python3
"""Descarga clima diario histórico ERA5-Land (0.1° ≈ 11 km) vía Open-Meteo Archive API
para los 109 distritos de Puno y genera data/clima_puno_era5land.json.

Uso:
  python scripts/descargar_era5_land.py [inicio] [fin]
Ejemplo:
  python scripts/descargar_era5_land.py 1985-01-01 2025-11-25

Reanudable: guarda cada celda en data/cache_era5/. Solo usa librería estándar.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST_PATH = ROOT / 'data' / 'distritos_puno.json'
CACHE_DIR = ROOT / 'data' / 'cache_era5'
OUT_PATH = ROOT / 'data' / 'clima_puno_era5land.json'

INI = sys.argv[1] if len(sys.argv) > 1 else '2015-01-01'
FIN = sys.argv[2] if len(sys.argv) > 2 else (date.today() - timedelta(days=5)).strftime('%Y-%m-%d')

DIST = json.loads(DIST_PATH.read_text(encoding='utf-8'))

# Malla ERA5-Land a 0.1° (~11 km)
snap = lambda la, lo: (round(la, 1), round(lo, 1))

celdas, refs, dc = [], [], []
for d in DIST:
    c = snap(d['lat'], d['lon'])
    if c not in celdas:
        celdas.append(c)
        refs.append(d['n'])
    dc.append(celdas.index(c))

print(f'{len(DIST)} distritos -> {len(celdas)} celdas ERA5-Land (0.1° ≈ 11 km)')
CACHE_DIR.mkdir(parents=True, exist_ok=True)

DAILY_VARS = [
    'temperature_2m_min',
    'temperature_2m_max',
    'relative_humidity_2m_mean',
    'wind_speed_10m_max',
    'shortwave_radiation_sum',
    'precipitation_sum',
]


def bajar(la, lo):
    cache_file = CACHE_DIR / f'{la}_{lo}_{INI}_{FIN}.json'
    if cache_file.exists():
        return json.loads(cache_file.read_text(encoding='utf-8'))

    url = (
        'https://archive-api.open-meteo.com/v1/archive'
        f'?latitude={la}&longitude={lo}'
        f'&start_date={INI}&end_date={FIN}'
        f'&daily={",".join(DAILY_VARS)}'
        '&wind_speed_unit=ms'
        '&timezone=America%2FLima'
    )
    for intento in range(6):
        try:
            with urllib.request.urlopen(url, timeout=180) as resp:
                data = json.loads(resp.read().decode('utf-8'))['daily']
            cache_file.write_text(json.dumps(data), encoding='utf-8')
            return data
        except Exception as e:
            espera = 8 * (intento + 1)
            print(f'  reintento {intento + 1} ({e}), esperando {espera}s...')
            time.sleep(espera)
    raise SystemExit(f'No se pudo bajar la celda {la}, {lo}')


def limpiar(vals, factor=1.0):
    out = [None if x is None else x * factor for x in vals]
    for i, x in enumerate(out):
        if x is None:
            a = next((out[j] for j in range(i - 1, -1, -1) if out[j] is not None), None)
            b = next((out[j] for j in range(i + 1, len(out)) if out[j] is not None), None)
            out[i] = 0.0 if (a is None and b is None) else (a if b is None else b if a is None else (a + b) / 2)
    return [round(x, 1) for x in out]


cells_out = []
for k, (la, lo) in enumerate(celdas):
    print(f'[{k + 1}/{len(celdas)}] celda {la}, {lo} ({refs[k]})')
    d = bajar(la, lo)
    v = [
        limpiar(d['temperature_2m_min']),
        limpiar(d['temperature_2m_max']),
        limpiar(d['relative_humidity_2m_mean']),
        limpiar(d['wind_speed_10m_max']),
        limpiar(d['shortwave_radiation_sum']),  # MJ/m² (coincide con NASA POWER AG)
        limpiar(d['precipitation_sum']),
    ]
    cells_out.append({'lat': la, 'lon': lo, 'nom': [refs[k]], 'v': v})
    time.sleep(0.4)

n_min = min(len(c['v'][0]) for c in cells_out)
for c in cells_out:
    c['v'] = [a[:n_min] for a in c['v']]

payload = {
    'fuente': f'ERA5-Land (Open-Meteo 0.1°) {INI[:4]}-{FIN[:4]}',
    'start': INI,
    'n': n_min,
    'dc': dc,
    'ref': [refs[idx] for idx in dc],
    'cells': cells_out,
}
OUT_PATH.write_text(json.dumps(payload, separators=(',', ':')), encoding='utf-8')
print(f'Listo: {OUT_PATH} ({n_min} días x {len(cells_out)} celdas)')
