#!/bin/bash
# ภาพรวมของ cluster
cd "$(dirname "$0")"; . ./env.sh
echo "== เครื่อง (nodes)"; kubectl get nodes
echo; echo "== pods"; kubectl -n medistore get pods -o wide | cut -c1-120
echo; echo "== autoscaling"; kubectl -n medistore get hpa
echo; echo "== load balancer"; kubectl -n medistore get gateway
