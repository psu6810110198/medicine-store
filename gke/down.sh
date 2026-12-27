#!/bin/bash
# ลบทุกอย่างของ GKE เพื่อหยุดค่าใช้จ่าย ไม่แตะ VM
set -uo pipefail
cd "$(dirname "$0")"
. ./env.sh
echo "== 1/3 ลบ Load Balancer และดิสก์ของร้านใน cluster"
if gcloud container clusters get-credentials $CLUSTER --zone=$ZONE 2>/dev/null; then
  kubectl -n medistore delete gateway,httproute --all --timeout=5m
  kubectl delete namespace medistore --timeout=10m
fi
echo "== 2/3 ลบ cluster (ประมาณ 5 นาที)"
gcloud container clusters delete $CLUSTER --zone=$ZONE --quiet
echo "== 3/3 คืน IP"
gcloud compute addresses delete $IP_NAME --global --quiet
echo
echo "== ของที่ยังเหลือ (ควรว่างทั้งสองรายการ)"
gcloud container clusters list
gcloud compute forwarding-rules list
echo "== ดิสก์ (ควรเหลือแค่ medistore-vm)"
gcloud compute disks list --format='table(name,sizeGb,status)'
