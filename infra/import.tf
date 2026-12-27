import {
  to = google_compute_address.web
  id = "projects/medistoreops/regions/asia-southeast1/addresses/medistore-ip"
}
import {
  to = google_compute_firewall.web
  id = "projects/medistoreops/global/firewalls/allow-medistore"
}
import {
  to = google_service_account.vm
  id = "projects/medistoreops/serviceAccounts/medistore-vm@medistoreops.iam.gserviceaccount.com"
}
import {
  to = google_storage_bucket.backup
  id = "medistoreops/medistoreops-db-backup"
}
import {
  to = google_compute_instance.vm
  id = "projects/medistoreops/zones/asia-southeast1-b/instances/medistore-vm"
}
