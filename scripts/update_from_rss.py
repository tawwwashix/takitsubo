# -*- coding: utf-8 -*-
"""RSSフィードから新着エピソードを取り込み、episodes.json を更新するスクリプト。
GitHub Actions から定期実行される想定(手動実行も可)。

処理内容:
  1. RSSを取得し、各エピソードのタイトル・配信日・概要欄を読む
  2. タイトルの「第N回」からエピソード番号を特定
  3. 概要欄の「■主な登場ゲームタイトル」「■チャプター」を自動抽出
  4. aliases.json の表記ゆれ辞書でゲーム名を正式名に名寄せ
  5. タイトルにシリーズやタグのキーワードが含まれていたら自動付与
  6. 音声ファイルURL(enclosure)と再生時間を取り込む(サイト内プレイヤーが使用)
  7. episodes.json を更新し、build.py を呼んでページを再生成

使い方:  python3 scripts/update_from_rss.py
"""
import json, re, pathlib, subprocess, sys, html
import urllib.request
import xml.etree.ElementTree as ET
from datetime import timedelta, timezone
from email.utils import parsedate_to_datetime

JST = timezone(timedelta(hours=9))

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = json.loads((ROOT / "data/site.json").read_text(encoding="utf-8"))
DATA_PATH = ROOT / "data/episodes.json"
ALIAS_PATH = ROOT / "data/aliases.json"

# タイトルにこの語が含まれていたらシリーズタグ候補を付ける
SERIES_KEYWORDS = {
    "waruimura": ("わるい村", ["わるい村"]),
    "fusawashii": ("ふさわしいゲーム", ["ふさわしいゲーム"]),
    "kowai-hanashi": ("怖い話", ["怖い話"]),
    "sfc-ranking": ("SFC売上ランキング", ["SFCの売上ランキング", "SFC売上ランキング"]),
    "ps-ranking": ("初代プレステ売上ランキング", ["プレステの売上ランキング", "初代プレステの売上ランキング"]),
    "ii-shouhin": ("とてもいい商品", ["とてもいい商品"]),
    "furikaeri": ("一年の振り返り", ["決算説明会"]),
    "umigame": ("ウミガメのスープ", ["ウミガメのスープ"]),
}

# シリーズには紐づかない、タイトル由来のタグ。
# ここに追加したタグは、RSS更新時に既存回も含めて不足分だけ補完する。
TITLE_TAG_KEYWORDS = {
    "ゲスト回": ["ゲスト"],
    "記念回": ["記念"],
}


def apply_title_tags(ep, title):
    """タイトルに応じた通常タグを重複なく追加する。"""
    for label, keywords in TITLE_TAG_KEYWORDS.items():
        if any(keyword in title for keyword in keywords) and label not in ep["tags"]:
            ep["tags"].append(label)


def load_aliases():
    data = json.loads(ALIAS_PATH.read_text(encoding="utf-8"))
    table = {}
    for t in data["titles"]:
        for a in t["aliases"]:
            table[a] = t["canonical"]
        table[t["canonical"]] = t["canonical"]
    return table


def strip_html(s):
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    return html.unescape(s)


def parse_section(text, header_names):
    """概要欄から「■見出し」の次行~次の■までを行リストで返す"""
    lines = text.split("\n")
    out, capture = [], False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("■"):
            capture = any(h in stripped for h in header_names)
            continue
        if capture and stripped:
            out.append(stripped)
    return out


def undash(s):
    """「─(罫線)」で挟まれた部分を本来の「-」に戻す。
    YouTube概要欄では-で挟むと打消し線になるため、配信側の概要欄では
    ─で代用する運用にしており(例: HUNDRED LINE ─最終防衛学園─)、
    サイト・診断の表示ではここで正式表記へ復元する"""
    return re.sub(r"─([^─]*)─", r"-\1-", s)


def parse_duration(s):
    """itunes:durationを秒数に変換。「3504」でも「58:24」「1:02:03」でもOK。不明ならNone"""
    s = (s or "").strip()
    if not s:
        return None
    try:
        if ":" in s:
            sec = 0
            for p in s.split(":"):
                sec = sec * 60 + int(p)
            return sec
        return int(float(s))
    except ValueError:
        return None


def parse_chapters(lines):
    """『(00:00) オープニング』『00:00 オープニング』などの形式に対応"""
    chapters = []
    for line in lines:
        m = re.match(r"[\(\(]?(\d{1,2}:\d{2}(?::\d{2})?)[\)\)]?\s*(.+)", line)
        if m:
            chapters.append({"time": m.group(1), "label": m.group(2).strip()})
    return chapters


def parse_games(desc, aliases):
    """ゲーム名は1行1作品。作品名中の @ や末尾の - はそのまま残す。"""
    star_format = bool(re.search(r"■[^\n]*登場ゲームタイトル[^\n]*★", desc))
    games, mains = [], []
    for line in parse_section(desc, ["登場ゲームタイトル"]):
        if re.search(r"https?://|www\.|%[0-9A-Fa-f]{2}", line) or re.fullmatch(r"【[^】]*】", line):
            continue
        title = undash(line.lstrip("★・-").strip("　 "))
        if not title:
            continue
        name = aliases.get(title, title)
        games.append(name)
        if line.startswith("★"):
            mains.append(name)
    # ★の凡例がある場合は空のリストも有効。旧形式では手動指定を維持する。
    return list(dict.fromkeys(games)), list(dict.fromkeys(mains)) if star_format else None


def main():
    from fetch_images import download_image, IMG_DIR

    aliases = load_aliases()
    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    by_num = {e["number"]: e for e in data["episodes"]}

    req = urllib.request.Request(SITE["rss"], headers={"User-Agent": "takitsubo-site-updater"})
    with urllib.request.urlopen(req, timeout=30) as r:
        xml_text = r.read()

    tree = ET.fromstring(xml_text)
    ns = {"itunes": "http://www.itunes.com/dtds/podcast-1.0.dtd"}

    updated, created, images, locked = 0, 0, 0, 0

    for item in tree.iter("item"):
        title = (item.findtext("title") or "").strip()
        m = re.match(r"第(\d+)回\s*(.*)", title)
        if not m:
            continue
        num = int(m.group(1))
        clean_title = m.group(2).strip() or title

        desc = strip_html(item.findtext("description") or "")
        pub = item.findtext("pubDate")
        guid = item.findtext("guid")
        link = item.findtext("link")
        img_el = item.find("itunes:image", ns)
        img_url = img_el.get("href") if img_el is not None else None
        # 音声ファイル(MP3)のURLと再生時間。サイト内プレイヤーの再生・チャプター頭出しに使う
        enc = item.find("enclosure")
        audio_url = enc.get("url") if enc is not None else None
        duration = parse_duration(item.findtext("itunes:duration", default="", namespaces=ns))

        games, mains = parse_games(desc, aliases)
        chapters = parse_chapters(parse_section(desc, ["チャプター"]))
        for c in chapters:
            c["label"] = undash(c["label"])

        # 概要文は全文を保存する。表示側で最初の■までを常時表示し、残りを展開できるようにする
        description = desc.strip()

        ep = by_num.get(num)
        if ep is None:
            ep = {"number": num, "title": clean_title, "tags": [], "series": None,
                  "description": "", "games": [], "chapters": [], "links": {}, "guid": None}
            data["episodes"].append(ep)
            by_num[num] = ep
            created += 1
            # 新規回: タイトルからシリーズタグ候補を自動付与
            for slug, (label, kws) in SERIES_KEYWORDS.items():
                if any(k in clean_title for k in kws):
                    ep["series"] = slug
                    if label not in ep["tags"]:
                        ep["tags"].append(label)
        else:
            # "locked": true の回は手動修正を優先し、RSSでの上書きを行わない。
            # ただし音声URL・再生時間は手直しの対象外(RSS由来の機械的な情報)なので、
            # ロック回でも常に最新へ更新する
            if ep.get("locked"):
                locked += 1
                if audio_url:
                    ep["audio"] = audio_url
                if duration:
                    ep["duration"] = duration
                continue
            updated += 1

        ep["title"] = clean_title
        apply_title_tags(ep, clean_title)
        if pub:
            # pubDateはUTC表記なのでJSTに直してから日付にする(深夜配信のズレ防止)
            ep["date"] = parsedate_to_datetime(pub).astimezone(JST).date().isoformat()
            ep["date_estimated"] = False
        if description:
            ep["description"] = description
        if games:
            ep["games"] = games
        if mains is not None:
            ep["featured_games"] = mains
        if chapters:
            ep["chapters"] = chapters
        ep["guid"] = guid
        if link:
            ep["links"]["spotify"] = link  # anchor/Spotifyのエピソードリンク
        if audio_url:
            ep["audio"] = audio_url
        if duration:
            ep["duration"] = duration

        # エピソード個別画像: URLが変わった or ローカルに未保存のときだけ取得
        if img_url and (ep.get("image_src") != img_url or not (IMG_DIR / f"{num}.jpg").exists()):
            try:
                ep["image"] = download_image(img_url, num)
                ep["image_src"] = img_url
                images += 1
            except Exception as ex:
                print(f"  画像取得失敗 #{num}: {ex}")

    # エピソード別の配信リンク(Apple/LISTEN/YouTube)を自動更新
    try:
        from fetch_links import update_links
        linked = update_links(data["episodes"], SITE)
        print(f"配信リンク更新: {linked}件")
    except Exception as ex:
        print(f"配信リンク更新をスキップ({ex})")

    data["episodes"].sort(key=lambda e: e["number"])
    DATA_PATH.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")

    print(f"更新: {updated}件 / 新規: {created}件 / 画像取得: {images}件 / ロック保護: {locked}件")

    subprocess.run([sys.executable, str(ROOT / "scripts/build.py")], check=True)


if __name__ == "__main__":
    main()
