"""Pure game matching and episode search data, shared by build and validation."""
import re
import unicodedata


def game_key(t):
    """表記ゆれの名寄せ用キー: 全半角統一・末尾の括弧注記除去・スペース/末尾記号除去"""
    s = unicodedata.normalize("NFKC", t)
    s = re.sub(r"^.*?GOTY\d{4}[:：]", "", s, flags=re.I)  # 「○○のYourGOTY2025:」等の企画プレフィックス
    s = s.strip("『』「」")
    s = s.replace("─", "-").replace("―", "-").replace("‐", "-")  # ダッシュ類を統一
    s = re.sub(r"[(（][^)）]*[)）]\s*$", "", s)  # 「タイトル(Steam版)」等の末尾注記
    s = re.sub(r"[\s　]", "", s).lower()
    return s.rstrip("-ー–—・:：")


def episode_game_entries(e):
    """概要欄のゲームリストから索引・診断の対象行だけを返す(共通の除外規則)。
    見出し行(【…】)・注記付き行(※)・まとめ行(／)は対象外"""
    for i, g in enumerate(e["games"]):
        if g.startswith("【") or "※" in g or "／" in g:
            continue
        yield i, g


def game_aliases(titles, keys):
    """Match series stems, but never treat VI as a prefix of VII or VIII."""
    rules = []
    for entry in titles:
        stem = game_key(entry["canonical"])
        if not stem:
            continue
        boundary = r"(?![ivx])" if re.search(r"(?<![a-z])[ivx]+$", stem) else ""
        rules.append((re.compile(re.escape(stem) + boundary), entry["aliases"]))
    return {key: [a for pattern, aliases in rules if pattern.search(key) for a in aliases]
            for key in keys}


def search_data(sources):
    """Keep original game labels for display. Store each game's aliases only once."""
    episodes = [
        {"number": e["number"], "title": e["title"], "date": e["date"],
         "tags": e["tags"], "games": [g for _, g in episode_game_entries(e)],
         "image": e.get("image")}
        for e in sources["episodes"]["episodes"]
    ]
    keys = {g: game_key(g) for e in episodes for g in e["games"]}
    aliases = game_aliases(sources["aliases"]["titles"], set(keys.values()))
    return {"episodes": episodes,
            "gameAliases": {g: aliases[k] for g, k in keys.items() if aliases[k]}}
