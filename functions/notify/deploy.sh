#!/bin/bash
# สร้าง Pub/Sub topic, Cloud Function และอีเมลแจ้งเตือน รันซ้ำได้
set -euo pipefail
P=medistoreops
R=asia-southeast1
TOPIC=medistore-events
FN=medistore-notify
SA=$FN@$P.iam.gserviceaccount.com
VM_SA=medistore-vm@$P.iam.gserviceaccount.com
cd "$(dirname "$0")"

echo "== 1/5 เปิด API"
gcloud services enable pubsub.googleapis.com cloudfunctions.googleapis.com run.googleapis.com \
  eventarc.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com --project=$P

echo "== 2/5 Pub/Sub topic"
gcloud pubsub topics describe $TOPIC --project=$P >/dev/null 2>&1 || gcloud pubsub topics create $TOPIC --project=$P
gcloud pubsub topics add-iam-policy-binding $TOPIC --project=$P \
  --member=serviceAccount:$VM_SA --role=roles/pubsub.publisher --format=none

echo "== 3/5 บัญชีของฟังก์ชัน"
if ! gcloud iam service-accounts describe $SA --project=$P >/dev/null 2>&1; then
  gcloud iam service-accounts create $FN --display-name="MediStore notify" --project=$P
  sleep 30
fi
gcloud projects add-iam-policy-binding $P --member=serviceAccount:$SA \
  --role=roles/run.invoker --condition=None --format=none

echo "== 4/5 Deploy Cloud Function (2-4 นาที)"
gcloud functions deploy $FN --gen2 --project=$P --region=$R --runtime=nodejs22 \
  --source=. --entry-point=notify --trigger-topic=$TOPIC \
  --service-account=$SA --trigger-service-account=$SA \
  --build-service-account=projects/$P/serviceAccounts/medistore-build@$P.iam.gserviceaccount.com \
  --no-allow-unauthenticated --memory=256Mi --max-instances=3 --quiet --format='value(state)'

echo "== 5/5 อีเมลแจ้งเตือน"
NAME="MediStore แจ้งเภสัชกร"
if [ -z "$(gcloud monitoring policies list --project=$P --filter="displayName=\"$NAME\"" --format='value(name)')" ]; then
  CH=$(gcloud beta monitoring channels list --project=$P --filter='type="email"' --format='value(name)' | head -1)
  test -n "$CH"
  T=$(mktemp)
  cat > "$T" <<EOF
{"displayName":"$NAME","combiner":"OR","notificationChannels":["$CH"],
 "conditions":[{"displayName":"มีเหตุการณ์จากร้าน","conditionMatchedLog":{
  "filter":"resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$FN\" AND jsonPayload.alertText:*",
  "labelExtractors":{"alertText":"EXTRACT(jsonPayload.alertText)"}}}],
 "alertStrategy":{"notificationRateLimit":{"period":"300s"},"autoClose":"1800s"}}
EOF
  gcloud monitoring policies create --project=$P --policy-from-file="$T"
fi
echo "== เสร็จแล้ว"
