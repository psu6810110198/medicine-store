#!/bin/bash
# เปิดร้านบน GKE รันซ้ำได้ ใช้เวลาประมาณ 15-20 นาที
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
say() { echo; echo "== $*"; }

say "1/7 เปิด API และจอง IP"
gcloud services enable container.googleapis.com compute.googleapis.com secretmanager.googleapis.com
gcloud compute addresses describe $IP_NAME --global >/dev/null 2>&1 || gcloud compute addresses create $IP_NAME --global
IP=$(gcloud compute addresses describe $IP_NAME --global --format='value(address)')
echo "IP ของ GKE: $IP"

say "2/7 บัญชีของเครื่องใน cluster"
if ! gcloud iam service-accounts describe $NODE_SA >/dev/null 2>&1; then
  gcloud iam service-accounts create medistore-gke --display-name="MediStore GKE nodes"
  sleep 30
fi
for R in roles/container.defaultNodeServiceAccount roles/artifactregistry.reader; do
  gcloud projects add-iam-policy-binding $P --member=serviceAccount:$NODE_SA --role=$R --condition=None --format=none
done

say "3/7 สั่ง build image (ทำไปพร้อมกับสร้าง cluster)"
BUILD=$(gcloud builds submit .. --config=cloudbuild.yaml --service-account=$BUILD_SA --async \
  --substitutions=_REG=$REG,_API_URL=http://$IP/api --format='value(id)')
echo "build $BUILD"

say "4/7 สร้าง cluster (5-10 นาที)"
gcloud container clusters describe $CLUSTER --zone=$ZONE >/dev/null 2>&1 || \
gcloud container clusters create $CLUSTER --zone=$ZONE --release-channel=regular \
  --machine-type=e2-standard-2 --disk-type=pd-standard --disk-size=30 \
  --num-nodes=1 --enable-autoscaling --min-nodes=1 --max-nodes=4 \
  --service-account=$NODE_SA --gateway-api=standard --quiet
gcloud container clusters get-credentials $CLUSTER --zone=$ZONE

say "5/7 รอ build เสร็จ"
while :; do
  S=$(gcloud builds describe "$BUILD" --format='value(status)')
  case $S in SUCCESS) echo "build สำเร็จ"; break;; QUEUED|PENDING|WORKING) sleep 10;; *) echo "build ไม่ผ่าน: $S"; exit 1;; esac
done

say "6/7 เปิดร้าน"
kubectl create namespace medistore --dry-run=client -o yaml | kubectl apply -f -
T=$(mktemp); trap 'rm -f "$T"' EXIT
gcloud secrets versions access latest --secret=medistore-env > "$T"
kubectl create secret generic medistore-env -n medistore --from-env-file="$T" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
rm -f "$T"
sed "s|__REG__|$REG|g; s|__IP__|$IP|g" app.yaml | kubectl apply -f -
kubectl -n medistore rollout status statefulset/db --timeout=5m
kubectl -n medistore rollout status deploy/backend --timeout=8m
kubectl -n medistore rollout status deploy/frontend --timeout=5m
kubectl apply -f scale.yaml -f gateway.yaml

say "7/7 รอ Load Balancer (อาจถึง 10 นาที)"
for i in $(seq 90); do
  A=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://$IP/ || true)
  B=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://$IP/api/products || true)
  if [ "$A" = 200 ] && [ "$B" = 200 ]; then
    echo; echo "== เปิดแล้ว: http://$IP"; exit 0
  fi
  printf '.'; sleep 10
done
echo; echo "ยังไม่พร้อม (หน้าเว็บ $A, api $B) ดูรายละเอียดข้างล่าง"
kubectl -n medistore describe gateway medistore | tail -20
exit 1
