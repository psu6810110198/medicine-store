#!/bin/bash
# สรุปค่าอุณหภูมิ 24 ชั่วโมงล่าสุดจาก BigQuery
bq --project_id=medistoreops --location=asia-southeast1 query --use_legacy_sql=false '
WITH t AS (
  SELECT JSON_VALUE(data, "$.cabinet") AS cabinet,
         CAST(JSON_VALUE(data, "$.celsius") AS FLOAT64) AS c,
         TIMESTAMP(JSON_VALUE(data, "$.at")) AS ts
  FROM medistore.telemetry)
SELECT cabinet, COUNT(*) AS readings, ROUND(AVG(c), 2) AS avg_c, MAX(c) AS max_c, COUNTIF(c > 8) AS over_8c
FROM t WHERE ts > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 1 DAY)
GROUP BY cabinet ORDER BY cabinet'
