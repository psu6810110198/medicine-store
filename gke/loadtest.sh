#!/bin/bash
# ยิงโหลด 4 นาที แล้วดูจำนวน pod ขึ้นและลง
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
kubectl -n medistore delete job load --ignore-not-found >/dev/null
sed "s|__REG__|$REG|g" load.yaml | kubectl apply -f - >/dev/null
echo "เวลา   CPU ของ backend   pod   เครื่อง"
START=$SECONDS
while [ $((SECONDS - START)) -lt 480 ]; do
  CPU=$(kubectl -n medistore get hpa backend -o jsonpath='{.status.currentMetrics[0].resource.current.averageUtilization}')
  POD=$(kubectl -n medistore get deploy backend -o jsonpath='{.status.readyReplicas}')
  NODE=$(kubectl get nodes --no-headers | grep -cw Ready)
  T=$((SECONDS - START))
  [ $T -lt 240 ] && NOTE="กำลังยิงโหลด" || NOTE="หยุดยิงแล้ว"
  printf '%3ds   %4s%%              %2s    %2s    %s\n' $T "${CPU:-?}" "${POD:-0}" "$NODE" "$NOTE"
  sleep 20
done
kubectl -n medistore logs -l app=load --tail=1 2>/dev/null || true
