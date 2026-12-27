#!/bin/bash
# สร้างที่เก็บค่าเซนเซอร์: Pub/Sub topic -> BigQuery รันซ้ำได้
set -euo pipefail
P=medistoreops
R=asia-southeast1
TOPIC=medistore-telemetry
SUB=medistore-telemetry-bq
NUM=$(gcloud projects describe $P --format='value(projectNumber)')
AGENT=service-$NUM@gcp-sa-pubsub.iam.gserviceaccount.com

echo "== 1/4 เปิด API"
gcloud services enable pubsub.googleapis.com bigquery.googleapis.com --project=$P

echo "== 2/4 Pub/Sub topic"
gcloud pubsub topics describe $TOPIC --project=$P >/dev/null 2>&1 || gcloud pubsub topics create $TOPIC --project=$P

echo "== 3/4 ตาราง BigQuery"
bq --project_id=$P show medistore >/dev/null 2>&1 || bq --project_id=$P --location=$R mk --dataset medistore
bq --project_id=$P show medistore.telemetry >/dev/null 2>&1 || bq --project_id=$P mk --table medistore.telemetry data:STRING
bq --project_id=$P --location=$R query --use_legacy_sql=false \
  "GRANT \`roles/bigquery.dataEditor\` ON SCHEMA medistore TO 'serviceAccount:$AGENT'" >/dev/null

echo "== 4/4 ส่งจาก Pub/Sub ลงตารางอัตโนมัติ"
if ! gcloud pubsub subscriptions describe $SUB --project=$P >/dev/null 2>&1; then
  for i in 1 2 3 4 5; do
    gcloud pubsub subscriptions create $SUB --project=$P --topic=$TOPIC --bigquery-table=$P:medistore.telemetry && break
    [ $i -eq 5 ] && exit 1
    echo "รอสิทธิ์มีผล 20 วินาที แล้วลองใหม่"; sleep 20
  done
fi
echo "== เสร็จแล้ว"
