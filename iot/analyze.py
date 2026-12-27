#!/usr/bin/env python3
"""วิเคราะห์อุณหภูมิย้อนหลังของตู้ยาแบบ Parallel (หลาย process) เทียบกับทำทีละตู้

คำนวณ Mean Kinetic Temperature (MKT) ซึ่งใช้ประเมินผลของความร้อนสะสมต่อยา
เป็นงานที่ใช้ CPU หนัก thread ของ Python ช่วยได้น้อยเพราะ GIL จึงแบ่งงานให้หลาย process
ข้อมูลย้อนหลังเป็นข้อมูลจำลอง (สุ่มแบบกำหนด seed ผลจึงเท่าเดิมทุกครั้ง)

ใช้: python3 iot/analyze.py
"""
import argparse, math, os, random, time
from multiprocessing import Pool

DH_R = 83.144 / 0.0083144  # พลังงานกระตุ้น / ค่าคงที่ก๊าซ (เคลวิน)


def analyze(job):
    name, n = job
    rng = random.Random(name)
    temp, total, over, top = 5.0, 0.0, 0, -99.0
    for _ in range(n):
        temp = 5 + (temp - 5) * 0.995 + rng.uniform(-0.15, 0.15)
        total += math.exp(-DH_R / (temp + 273.15))
        over += temp > 8
        top = max(top, temp)
    mkt = DH_R / -math.log(total / n) - 273.15
    return name, round(mkt, 3), round(top, 2), round(100 * over / n, 2), os.getpid()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cabinets", type=int, default=8)
    ap.add_argument("--days", type=int, default=365)
    ap.add_argument("--workers", type=int, default=os.cpu_count())
    a = ap.parse_args()
    n = a.days * 24 * 360  # อ่านค่าทุก 10 วินาที
    jobs = [(f"cabinet-{i}", n) for i in range(1, a.cabinets + 1)]
    print(f"{a.cabinets} ตู้ x {a.days} วัน = {n * a.cabinets:,} ค่า, CPU {os.cpu_count()} คอร์")

    t = time.perf_counter()
    serial = [analyze(j) for j in jobs]
    t1 = time.perf_counter() - t
    print(f"ทีละตู้ (1 process)      {t1:6.2f} วินาที")

    t = time.perf_counter()
    with Pool(a.workers) as pool:
        parallel = pool.map(analyze, jobs, chunksize=1)
    t2 = time.perf_counter() - t
    print(f"พร้อมกัน ({a.workers} process)   {t2:6.2f} วินาที  เร็วขึ้น {t1 / t2:.2f} เท่า")

    same = [r[:4] for r in serial] == [r[:4] for r in parallel]
    print(f"ผลตรงกันทุกตู้: {'ใช่' if same else 'ไม่ใช่'}, ใช้ {len({r[4] for r in parallel})} process\n")
    print("ตู้           MKT(C)  สูงสุด(C)  เกิน 8C (%)")
    for r in parallel:
        print(f"{r[0]:<12} {r[1]:>7.2f} {r[2]:>9.2f} {r[3]:>11.2f}")


if __name__ == "__main__":
    main()
