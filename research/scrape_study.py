#!/usr/bin/env python3
"""Scrape LPNU study-process material into research/raw/study/ (raw evidence).

Covers:
  - directory.lpnu.ua program catalog (directory-new) -> per-discipline pages
    (credits, department, lecturer, semester, control forms, learning outcomes)
  - normative documents (СВО ЛП 02.01, 03.09, 03.10, 02.04, 01.02, attestation...)
  - schedule/exam how-to pages (student.lpnu.ua, lpnu.ua)

Polite crawling: custom UA, delay between requests, only public pages.
PDFs are saved as-is; text extraction happens separately (pdf_extract.mjs).
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.request
import urllib.error
import ssl
import html as htmllib

# sandbox CA bundle is incomplete; public pages only, so unverified SSL is fine here
SSL_CTX = ssl._create_unverified_context()

UA = "polytech-ai-research/1.0 (+https://github.com/zakhar-aleks/polytech-ai)"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "raw", "study")
DELAY = 0.35

IT_LABEL = re.compile(
    r"програмн|комп'ютер|інформацій|кібер|data|даних|штучн|інтелект|"
    r"інтернет.?речей|системн|електрон|автоматизац|телекомунікац|робототехн|"
    r"software|computer|science|cyber|information|network|електроприлад|мехатрон",
    re.I,
)

REG_PAGES = {
    "svo0201_edu_process": "https://lpnu.ua/polozhennia-pro-orhanizatsiiu-osvitnoho-protsesu",
    "svo0309_semester_control": "https://lpnu.ua/sites/default/files/2020/pages/2028/svo0309polozhennyaproorganizaciyutaprovedennyapotochnogoisemestrovogokontrolyu.pdf",
    "svo0310_rating": "https://lpnu.ua/sites/default/files/2020/pages/2029/svo0310polozhennyaproreytyngoveocinyuvannyadosyagnenstudentiv.pdf",
    "svo0204_practice": "https://lpnu.ua/sites/default/files/2020/pages/2008/svo0204polozhennyaproorganizaciyuprovedennyapraktyky.pdf",
    "cvo0102_individual_plans": "https://lpnu.ua/sites/default/files/2020/pages/2001/cvo0102polozhennyaproformuvannyatarealizaciyuindyvidualnyhnavchalnyhplanivstudentiv.pdf",
    "polozhennya_atestatsiia": "https://lpnu.ua/polozhennia-pro-atestatsiiu-zdobuvachiv-vyshchoi-osvity",
    "polozhennya_praktyka": "https://lpnu.ua/polozhennia-pro-orhanizatsiiu-provedennia-praktyky-zdobuvachiv-vyshchoi-osvity",
    "polozhennya_indyvidualni_plan": "https://lpnu.ua/polozhennia-pro-formuvannia-ta-realizatsiiu-indyvidualnykh-navchalnykh-planiv-studentiv",
    "polozhennya_vns": "https://lpnu.ua/polozhennia-pro-informatsiinu-systemu-virtualne-navchalne-seredovyshche",
    "rozklad_zaniat_ekzameniv": "https://lpnu.ua/rozklad-zaniat-ta-ekzameniv",
    "osvitni_programy": "https://lpnu.ua/osvita/pro-osvitni-programy/pershyi-riven-vyshchoi-osvity",
    "news_zalikovo_ekzamenatsiina_sesiia": "https://lpnu.ua/news/zalikovo-ekzamenatsiina-sesiia",
    "news_likvidatsiia_zaborgovanostei": "https://lpnu.ua/news/likvidatsiia-akademichnykh-zaborgovanostei-za-zymovu-zalikovo-ekzamenatsiinu-sesiiu",
    "news_zakhyst_kursovykh_robit": "https://lpnu.ua/news/zakhyst-kursovykh-robit",
    "student_schedule": "https://student.lpnu.ua/students_schedule",
    "student_exam": "https://student.lpnu.ua/students_exam",
    "student_schedule_selective": "https://student.lpnu.ua/schedule_selective",
    "vns_login": "https://vns.lpnu.ua/login/index.php",
    "student_cabinet": "https://student.lpnu.ua/",
    "pershokursnyk_guide": "https://student.lpnu.ua/putivnyk-po-dlya-pershokursnyka",
}


def fetch(url: str, binary: bool = False):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=30, context=SSL_CTX) as r:
            data = r.read()
            return r.geturl(), r.status, data if binary else data.decode("utf-8", "ignore")
    except urllib.error.HTTPError as e:
        return url, e.code, b"" if binary else ""
    except Exception as e:
        return url, 0, b"" if binary else f"ERROR: {e}"


def clean(t: str) -> str:
    t = re.sub(r"(?is)<script.*?</script>|<style.*?</style>|<noscript.*?</noscript>", " ", t)
    t = re.sub(r"(?i)<[^>]+>", " ", t)
    t = htmllib.unescape(t)
    return re.sub(r"[ \t]+", " ", t).strip()


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def main():
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(os.path.join(OUT, "subjects"), exist_ok=True)
    os.makedirs(os.path.join(OUT, "pdf"), exist_ok=True)
    manifest = {"fetched": [], "programs": [], "subjects": [], "failed": []}

    # ---- 1. regulation / how-to pages + PDFs ----
    for name, url in REG_PAGES.items():
        time.sleep(DELAY)
        final, code, body = fetch(url, binary=url.lower().endswith(".pdf"))
        if code == 200 and body:
            if url.lower().endswith(".pdf"):
                with open(os.path.join(OUT, "pdf", name + ".pdf"), "wb") as f:
                    f.write(body)
            else:
                with open(os.path.join(OUT, name + ".md"), "w", encoding="utf-8") as f:
                    f.write(f"# SOURCE: {final}\n\n{clean(body)}\n")
            manifest["fetched"].append({"name": name, "url": final, "code": code})
            print(f"  page {name}: {code} ({len(body)} B)")
        else:
            manifest["failed"].append({"name": name, "url": url, "code": code})
            print(f"  FAIL {name}: {code}")

    # ---- 2. program catalog: enumerate pages, keep IT-relevant programs ----
    programs = {}
    for page in range(0, 90):
        time.sleep(DELAY)
        url = f"https://directory-new.lpnu.ua/majors?page={page}"
        final, code, body = fetch(url)
        if code != 200:
            break
        items = re.findall(r'href="(majors/([^"]+)/ua/full)"[^>]*>([^<]*)<', body)
        added = 0
        for path, code_str, label in items:
            label = htmllib.unescape(label).strip()
            if path in programs or not IT_LABEL.search(label):
                continue
            programs[path] = label
            added += 1
        if added == 0 and page > 0:
            pass
        print(f"  catalog page {page}: {len(items)} links, total kept {len(programs)}")
        if not items:
            break
    # keep at most 24, prefer ones with 2024+ entry year in path
    def year_of(p):
        m = re.search(r"/(\d{4})/ua/full", p)
        return int(m.group(1)) if m else 0
    ranked = sorted(programs.items(), key=lambda kv: year_of(kv[0]), reverse=True)[:24]
    print(f"programs selected: {len(ranked)}")

    # ---- 3. per program: meta + subject pages ----
    subjects_jsonl = open(os.path.join(OUT, "subjects.jsonl"), "w", encoding="utf-8")
    for path, label in ranked:
        time.sleep(DELAY)
        url = "https://directory.lpnu.ua/" + path
        final, code, body = fetch(url)
        if code != 200:
            manifest["failed"].append({"program": path, "code": code})
            continue
        text = clean(body)
        meta = {"path": path, "label": label, "url": final, "subjects": []}
        subj_links = sorted(set(re.findall(r'href="(/majors/subject/[^"]+)"', body)))
        prog = {"path": path, "label": label, "url": final, "n_subjects": len(subj_links)}
        manifest["programs"].append(prog)
        print(f"  program {label[:50]!r}: {len(subj_links)} subjects")
        for i, sl in enumerate(subj_links):
            time.sleep(DELAY)
            surl = "https://directory.lpnu.ua" + sl
            f2, c2, b2 = fetch(surl)
            if c2 != 200:
                manifest["failed"].append({"subject": sl, "code": c2})
                continue
            stext = clean(b2)
            sid = sl.rstrip("/").split("/")[-1]
            with open(os.path.join(OUT, "subjects", sid + ".md"), "w", encoding="utf-8") as f:
                f.write(f"# SOURCE: {f2}\n# PROGRAM: {label} ({final})\n\n{stext}\n")
            rec = {"id": sid, "url": f2, "program": path, "program_label": label, "text": stext}
            subjects_jsonl.write(json.dumps(rec, ensure_ascii=False) + "\n")
            meta["subjects"].append(sid)
            manifest["subjects"].append({"id": sid, "url": f2, "program": label})
        with open(os.path.join(OUT, "program_" + slug(path.replace("/", "_")) + ".md"), "w", encoding="utf-8") as f:
            f.write(f"# SOURCE: {final}\n# PROGRAM: {label}\n\n{text}\n")
        print(f"    done ({i + 1}/{len(subj_links)})")
    subjects_jsonl.close()

    with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    print(f"\nDONE: {len(manifest['fetched'])} pages, {len(manifest['programs'])} programs, "
          f"{len(manifest['subjects'])} subjects, {len(manifest['failed'])} failed")


if __name__ == "__main__":
    main()
