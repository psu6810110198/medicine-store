P=medistoreops
ZONE=asia-southeast1-b
CLUSTER=medistore
IP_NAME=medistore-gke-ip
REG=asia-southeast1-docker.pkg.dev/$P/medistore
NODE_SA=medistore-gke@$P.iam.gserviceaccount.com
BUILD_SA=projects/$P/serviceAccounts/medistore-build@$P.iam.gserviceaccount.com
export CLOUDSDK_CORE_PROJECT=$P
# ใช้ kubeconfig แยก จะได้ไม่ปนกับ cluster อื่น
export KUBECONFIG=$HOME/.kube/medistore
