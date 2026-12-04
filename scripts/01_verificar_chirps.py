#!/usr/bin/env python3
"""01_verificar_chirps.py
Verifica en detalle:
  - CHC UCSB: dekads/latam/, dekads/global/, prelim/dekads/latam/, prelim/dekads/global/
  - Source Cooperative S3: wfp/chirps-dekad/v3.0/
  - NOAA CPC: RONI.ascii.txt y oni.ascii.txt
"""
import re
import xml.etree.ElementTree as ET
import requests

TIMEOUT = 20


def ls_html(url):
    print(f"\n=== {url} ===")
    try:
        r = requests.get(url, timeout=TIMEOUT)
        print("HTTP", r.status_code)
        if r.status_code != 200:
            return []
        links = re.findall(r'href=["\']([^"\']+)["\']', r.text)
        links = [l for l in links if not l.startswith("?") and not l.startswith("/") and l != "../"]
        print(f"  total={len(links)} | primeros 5: {links[:5]} | últimos 5: {links[-5:]}")
        return links
    except Exception as e:
        print("  ERR:", e)
        return []


def check_s3_year(yr):
    r = requests.get(
        "https://s3.eu-central-1.amazonaws.com/eu-central-1.opendata.source.coop",
        params={"list-type": "2", "prefix": f"wfp/chirps-dekad/v3.0/{yr}/", "max-keys": "100"},
        timeout=TIMEOUT,
    )
    root = ET.fromstring(r.text)
    ns = {"s3": "http://s3.amazonaws.com/doc/2006-03-01/"}
    items = [(c.find("s3:Key", ns).text, int(c.find("s3:Size", ns).text)) for c in root.findall("s3:Contents", ns)]
    print(f"S3 {yr}: {len(items)} archivos | último: {items[-1] if items else None}")


if __name__ == "__main__":
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/dekads/latam/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/dekads/latam/tifs/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/dekads/latam/netcdf/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/dekads/global/netcdf/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/dekads/global/tifs/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/prelim/dekads/latam/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/prelim/dekads/latam/tifs/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/prelim/dekads/global/")
    ls_html("https://data.chc.ucsb.edu/products/CHIRPS/v3.0/prelim/dekads/global/tifs/")
    check_s3_year(2025)
    check_s3_year(2026)
