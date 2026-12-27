COMPOSE = docker compose --env-file .env.prod -f docker-compose.prod.yml

.PHONY: help env up down logs ps backup

help:    ## แสดงคำสั่งทั้งหมด
	@grep -E '^[a-z]+: .*##' Makefile | sed 's/:.*##/  -/'

env:     ## สร้าง .env.prod พร้อมสุ่มรหัสผ่าน: make env HOST=<IP ของ VM>
	@test -n "$(HOST)" || { echo "usage: make env HOST=<IP>"; exit 1; }
	@test ! -e .env.prod || { echo ".env.prod exists, not overwriting"; exit 1; }
	@umask 077; { \
	  echo "PUBLIC_HOST=$(HOST)"; \
	  echo "DB_USER=medistore"; echo "DB_NAME=medistore"; \
	  echo "DB_PASSWORD=$$(openssl rand -hex 16)"; \
	  echo "SESSION_SECRET=$$(openssl rand -hex 32)"; \
	  echo "S3_ACCESS_KEY=medistore"; \
	  echo "S3_SECRET_KEY=$$(openssl rand -hex 16)"; \
	  echo "ADMIN_EMAIL=admin@medistore.local"; \
	  echo "ADMIN_PASSWORD=$$(openssl rand -hex 8)"; \
	  echo "PHARMACIST_EMAIL=pharmacist@medistore.local"; \
	  echo "PHARMACIST_PASSWORD=$$(openssl rand -hex 8)"; \
	} > .env.prod
	@echo "created .env.prod"

up:      ## build แล้วเปิดทั้งระบบ
	$(COMPOSE) up -d --build

down:    ## ปิดระบบ (ข้อมูลใน volume ยังอยู่)
	$(COMPOSE) down

logs:    ## ดู log
	$(COMPOSE) logs -f --tail=100

ps:      ## ดูสถานะ
	$(COMPOSE) ps

backup:  ## dump ฐานข้อมูลลงไฟล์ .sql
	@$(COMPOSE) exec -T db sh -c 'pg_dump -U "$$POSTGRES_USER" "$$POSTGRES_DB"' > backup.tmp && mv backup.tmp backup-$$(date +%Y%m%d-%H%M%S).sql && ls -1t backup-*.sql | head -1
