"""Export the selected writing exercises with a native Anki typed-answer template."""
import contextlib
import hashlib
import html
import io
import json
import sqlite3
import tempfile
import time
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

import memory
import exercises
import prepared
import studio


def safe_field(value):
    return html.escape(value).replace("\x1f", " ").replace("\n", "<br>")


def export_progress(db, out, card, nid, position, epoch, scheduler):
    """Translate the shared output schedule into Anki's card and review tables."""
    cid = card["id"]
    state = memory.pref(db, memory.state_key(cid, "cloze"))
    if not state:
        return (0, 0, position, 0, 0, 0, 0, 0, "")
    saved = memory.Card.from_dict(state["card"])
    reviews = db.execute("""SELECT r.moment,r.result,a.value FROM reviews r
        JOIN prefs m ON m.key='review-mode:'||r.id AND m.value IN ('recall','cloze')
        LEFT JOIN prefs a ON a.key='attempt:'||r.id WHERE r.card=? ORDER BY r.moment,r.rowid""", (cid,))
    replay = memory.Card(card_id=0)
    lapses = previous_interval = 0
    for moment, result, detail in reviews:
        rating = memory.RATINGS.get("good" if result=="recall" else result)
        if rating is None:
            continue
        old_state = replay.state
        date = memory.stamp(moment)
        replay, _ = scheduler.review_card(replay, rating, date)
        lapses += int(old_state == memory.State.Review and rating == memory.Rating.Again)
        due_ms = json.loads(detail or "{}").get("due") or memory.millis(replay.due)
        if replay.state == memory.State.Review:
            interval = max(1,(datetime.fromtimestamp(due_ms/1000).date()-date.astimezone().date()).days)
        else:
            interval = -max(1,round((due_ms-moment)/1000))
        # Review IDs are globally unique, including when a note has multiple source decks.
        log_id = moment
        while out.execute("SELECT 1 FROM revlog WHERE id=?", (log_id,)).fetchone():
            log_id += 1
        out.execute("INSERT INTO revlog VALUES(?,?,?,?,?,?,?,?,?)",
                    (log_id,nid,-1,int(rating),interval,previous_interval,0,0,int(old_state)-1))
        previous_interval = interval
    progress = json.dumps(dict(s=saved.stability, d=saved.difficulty,
                               lrt=int(saved.last_review.timestamp())))
    if saved.state == memory.State.Review:
        due_date = datetime.fromtimestamp(memory.available_at(saved)/1000).date()
        return (2,2,(due_date-epoch).days,max(1,(saved.due-saved.last_review).days),
                2500,state["count"],lapses,0,progress)
    steps = scheduler.learning_steps if saved.state == memory.State.Learning else scheduler.relearning_steps
    left = max(1,len(steps)-(saved.step or 0))
    return (int(saved.state),1,int(saved.due.timestamp()),0,2500,state["count"],lapses,left*1001,progress)


def package(db, rows):
    studio.require(isinstance(rows, list) and rows, "请选择要导出的表达。")
    cards = {c["id"]: c for c in studio.cardlist(db) if not c["archived"]}
    seeds = {}
    for q in exercises.history(db):
        if q.get("span") and q.get("chinese") and q["sentence"].count(q["span"]) == 1:
            seeds.setdefault(q["card"], q)
    now = int(time.time())
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "collection.anki2"
        with contextlib.closing(sqlite3.connect(path)) as out:
            out.executescript((studio.ROOT / "catalog/anki-template.sql").read_text(encoding="utf-8"))
            decks = json.loads(out.execute("SELECT decks FROM col").fetchone()[0])
            root = decks["1630546198"]
            # Anki stores review due dates as day numbers relative to collection creation.
            epoch = datetime.fromtimestamp(now).date() - timedelta(days=3650)
            creation = int(datetime.combine(epoch,datetime.min.time()).timestamp())
            conf = json.loads(out.execute("SELECT conf FROM col").fetchone()[0])
            conf.update(schedVer=2,rollover=0)
            out.execute("UPDATE col SET crt=?,conf=?", (creation,json.dumps(conf)))
            scheduler = memory.engine(memory.options(db))
            seen = set()
            for row in rows:
                card = cards.get(row["id"])
                studio.require(card, "所选表达已弃用或不存在，请刷新重试。")
                q = card["prepared"] or seeds.get(card["id"]) or prepared.local_question(card)
                studio.require(q and q["span"] and q["sentence"].count(q["span"]) == 1,
                               "缺少有效挖空题，请先为该表达生成一轮练习："+card["target"])
                span, sentence = q["span"], q["sentence"]
                fields = [sentence.replace(span, "________", 1), q["chinese"], span, sentence,
                          "\n".join(filter(None, [card["target"],card.get("meaning"),card.get("usage"),card.get("collocation")]))]
                deck = row["deck"]
                studio.require(isinstance(deck,str) and deck.startswith("雅思作文::") and len(deck)<=1200, "牌组名称无效。")
                did = int(hashlib.sha256(deck.encode()).hexdigest()[:12],16)
                decks[str(did)] = dict(root, id=did, name=deck)
                key = json.dumps([card["id"],row["sid"],row["qid"]])
                guid = hashlib.sha256(("typed:"+key).encode()).hexdigest()[:20]
                if guid in seen:
                    continue
                seen.add(guid)
                idx = len(seen)
                nid = now*1000 + idx
                checksum = int(hashlib.sha1(fields[0].encode()).hexdigest()[:8],16)
                out.execute("INSERT INTO notes VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                            (nid,guid,1630546197,now,-1," 写作室熟练度::"+card["memory"]["cloze"]["level"]+" ", "\x1f".join(map(safe_field,fields)),fields[0],checksum,0,""))
                kind,queue,due,ivl,ease,reps,lapses,left,data = export_progress(db,out,card,nid,idx,epoch,scheduler)
                out.execute("INSERT INTO cards VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (nid,nid,did,0,now,-1,kind,queue,due,ivl,ease,reps,lapses,left,0,0,0,data))
            out.execute("UPDATE col SET decks=?,mod=?", (json.dumps(decks),now*1000))
            out.commit()
        buf = io.BytesIO()
        with zipfile.ZipFile(buf,"w",zipfile.ZIP_DEFLATED) as archive:
            archive.write(path,path.name)
            archive.writestr("media","{}")
        return buf.getvalue()
