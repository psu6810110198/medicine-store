terraform {
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 6.0"
    }
  }
}

provider "google" {
  project                         = "medistoreops"
  region                          = "asia-southeast1"
  zone                            = "asia-southeast1-b"
  add_terraform_attribution_label = false
}

resource "google_compute_address" "web" {
  name = "medistore-ip"
}

resource "google_compute_firewall" "web" {
  name          = "allow-medistore"
  network       = "default"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["medistore"]
  allow {
    protocol = "tcp"
    ports    = ["3000"]
  }
  allow {
    protocol = "tcp"
    ports    = ["3001"]
  }
}

resource "google_service_account" "vm" {
  account_id   = "medistore-vm"
  display_name = "MediStore VM"
}

resource "google_storage_bucket" "backup" {
  name                        = "medistoreops-db-backup"
  location                    = "ASIA-SOUTHEAST1"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
}

resource "google_compute_instance" "vm" {
  name         = "medistore-vm"
  machine_type = "e2-medium"
  tags         = ["medistore"]
  boot_disk {
    auto_delete = true
  }
  network_interface {
    network = "default"
    access_config {
      nat_ip = google_compute_address.web.address
    }
  }
  service_account {
    email  = google_service_account.vm.email
    scopes = ["cloud-platform"]
  }
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [boot_disk, metadata]
  }
}
