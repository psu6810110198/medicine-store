#!/usr/bin/env python3
"""ทดสอบขายเกินสต็อก: ตั้งของไว้ 5 ชิ้น แล้วให้ลูกค้า 20 คนสั่งพร้อมกัน

รันกับร้านบน GKE เท่านั้น เพราะจะสร้างลูกค้าและออเดอร์ทดสอบ
ใช้: ADMIN_PASSWORD=... python3 gke/race-test.py http://<IP>/api
"""
import json, os, sys, threading, time, urllib.error, urllib.request
from collections import Counter

if len(sys.argv) != 2:
    sys.exit(__doc__)
API, STOCK, BUYERS = sys.argv[1].rstrip("/"), 5, 20
if ":3001" in API:
    sys.exit("นี่คือเว็บบน VM ที่ใช้เดโม ไม่รันให้ ใช้ IP ของ GKE แทน")


def call(method, path, body=None, cookie=None):
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json", **({"Cookie": cookie} if cookie else {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"null"), (r.headers.get("Set-Cookie") or "").split(";")[0]
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace"), ""


def login(email, password):
    status, body, cookie = call("POST", "/auth/login", {"email": email, "password": password})
    if status >= 300 or not cookie:
        sys.exit(f"ล็อกอิน {email} ไม่ได้: {status} {body}")
    return cookie


admin = login(os.environ.get("ADMIN_EMAIL", "admin@medistore.local"), os.environ["ADMIN_PASSWORD"])
product = next(p for p in call("GET", "/products")[1] if not p["isControlled"] and not p["requiresPrescription"])
status, body, _ = call("PATCH", f"/products/{product['id']}", {"stockQuantity": STOCK, "inStock": True}, admin)
if status >= 300:
    sys.exit(f"ตั้งสต็อกไม่ได้: {status} {body}")

run = int(time.time())
print(f"เตรียมลูกค้า {BUYERS} คน...")
cookies = []
for i in range(BUYERS):
    user = {"email": f"race{run}-{i}@example.com", "password": f"race-{run}", "fullName": f"ลูกค้าทดสอบ {i}", "phoneNumber": "0800000000"}
    call("POST", "/auth/register", user)
    cookies.append(login(user["email"], user["password"]))

results, gate = [], threading.Barrier(BUYERS)


def buy(cookie):
    gate.wait()  # ปล่อยทุก thread พร้อมกัน
    results.append(call("POST", "/orders", {"items": [{"productId": product["id"], "quantity": 1}]}, cookie)[0])


threads = [threading.Thread(target=buy, args=(c,)) for c in cookies]
[t.start() for t in threads]
[t.join() for t in threads]
left = call("GET", f"/products/{product['id']}")[1]["stockQuantity"]
c = Counter(results)
print(f"{product['name']}: มีของ {STOCK} ชิ้น สั่งพร้อมกัน {BUYERS} คน")
print(f"  ซื้อได้     {c[201]} คน")
print(f"  ของหมด    {c[400]} คน")
print(f"  อื่นๆ       {BUYERS - c[201] - c[400]} คน")
print(f"  เหลือในสต็อก {left} ชิ้น")
print("ผ่าน: ไม่ขายเกิน" if c[201] == STOCK and left == 0 else "ไม่ผ่าน")
