#!/usr/bin/env python3
"""จำลองเซนเซอร์อุณหภูมิของตู้ยา (IoT)

Multithread: 1 ตู้ = 1 thread อ่านค่าแล้วใส่คิวกลาง และมีอีก 1 thread รวมค่าส่งขึ้น Pub/Sub เป็นชุด
ตู้ยาแช่เย็นต้องอยู่ที่ 2-8 องศา ถ้าเกิน 8 ติดกัน 3 ครั้ง จะส่งเหตุการณ์ temp.high ไปแจ้งเภสัชกร

ใช้: python3 iot/sensors.py --seconds 60 --hot cabinet-3
"""
import argparse, base64, json, os, queue, random, subprocess, threading, time
import urllib.error, urllib.request
from datetime import datetime, timezone

API = os.environ.get("PUBSUB_API_URL", "https://pubsub.googleapis.com")
PROJECT = os.environ.get("GOOGLE_CLOUD_PROJECT") or "medistoreops"
TELEMETRY, EVENTS = "medistore-telemetry", "medistore-events"
MAX_C, STRIKES, BATCH = 8.0, 3, 50


class Publisher:
    def __init__(self):
        self._token = os.environ.get("ACCESS_TOKEN") or subprocess.check_output(
            ["gcloud", "auth", "print-access-token"], text=True).strip()

    def send(self, topic, items):
        body = json.dumps({"messages": [
            {"data": base64.b64encode(json.dumps(i, ensure_ascii=False).encode()).decode()} for i in items]}).encode()
        req = urllib.request.Request(
            f"{API}/v1/projects/{PROJECT}/topics/{topic}:publish", data=body,
            headers={"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"})
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=10):
                    return True
            except urllib.error.HTTPError as e:
                if e.code < 500:
                    print(f"ส่งไม่ได้ HTTP {e.code}: {e.read()[:200].decode(errors='replace')}", flush=True)
                    return False
            except OSError as e:
                print(f"เครือข่ายมีปัญหา ลองใหม่: {e}", flush=True)
            time.sleep(2 ** attempt)
        return False


def cabinet(name, hot, interval, stop, readings, alerts):
    """thread ของตู้ 1 ตู้"""
    rng, temp, strikes, alerted = random.Random(name), 5.0, 0, False
    while not stop.is_set():
        # ตู้ปกติแกว่งรอบ 5 องศา ส่วนตู้ที่เสียจะค่อยๆ ร้อนขึ้น
        temp = temp + rng.uniform(0.4, 0.9) if hot else 5 + (temp - 5) * 0.8 + rng.uniform(-0.4, 0.4)
        temp = min(temp, 25.0)
        value = round(temp, 2)
        readings.put({"cabinet": name, "celsius": value, "at": datetime.now(timezone.utc).isoformat()})
        strikes = strikes + 1 if value > MAX_C else 0
        if strikes >= STRIKES and not alerted:
            alerted = True
            alerts.put({"type": "temp.high", "cabinet": name, "celsius": value,
                        "at": datetime.now(timezone.utc).isoformat()})
        elif strikes == 0:
            alerted = False
        stop.wait(interval)


def sender(pub, readings, alerts, done, stats):
    """thread ส่งข้อมูล ทำงานจนกว่าเซนเซอร์จะหยุดและคิวว่าง"""
    while True:
        finishing = done.is_set()
        while not alerts.empty():
            a = alerts.get()
            ok = pub.send(EVENTS, [a])
            stats["alerts" if ok else "failed"] += 1
            print(f"!! {a['cabinet']} ร้อนเกิน {a['celsius']} องศา -> {'แจ้งเตือนแล้ว' if ok else 'ส่งไม่สำเร็จ'}", flush=True)
        batch = []
        while len(batch) < BATCH and not readings.empty():
            batch.append(readings.get())
        if batch:
            ok = pub.send(TELEMETRY, batch)
            stats["sent" if ok else "failed"] += len(batch)
            last = {r["cabinet"]: r["celsius"] for r in batch}
            print(f"[{threading.active_count()} threads] ส่ง {len(batch):>2} ค่า  " +
                  "  ".join(f"{k[-1]}:{v:.1f}" for k, v in sorted(last.items())), flush=True)
        elif finishing:
            return
        if not finishing:
            done.wait(2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cabinets", type=int, default=6)
    ap.add_argument("--seconds", type=float, default=60)
    ap.add_argument("--interval", type=float, default=2)
    ap.add_argument("--hot", default="", help="ชื่อตู้ที่ให้เสีย เช่น cabinet-3")
    a = ap.parse_args()

    names = [f"cabinet-{i}" for i in range(1, a.cabinets + 1)]
    if a.hot and a.hot not in names:
        ap.error(f"ไม่มีตู้ชื่อ {a.hot}")
    pub, readings, alerts = Publisher(), queue.Queue(), queue.Queue()
    stop, done = threading.Event(), threading.Event()
    stats = {"sent": 0, "alerts": 0, "failed": 0}

    workers = [threading.Thread(target=cabinet, name=n, args=(n, n == a.hot, a.interval, stop, readings, alerts))
               for n in names]
    tx = threading.Thread(target=sender, name="sender", args=(pub, readings, alerts, done, stats))
    for t in [*workers, tx]:
        t.start()
    print(f"เปิด {len(workers)} ตู้ ตู้ละ 1 thread กับ 1 thread ส่งข้อมูล นาน {a.seconds:g} วินาที", flush=True)
    try:
        time.sleep(a.seconds)
    except KeyboardInterrupt:
        print("กำลังหยุด...")
    stop.set()
    for t in workers:
        t.join()
    done.set()
    tx.join()
    print(f"จบ: ส่ง {stats['sent']} ค่า, แจ้งเตือน {stats['alerts']} ครั้ง, ล้มเหลว {stats['failed']}")


if __name__ == "__main__":
    main()
