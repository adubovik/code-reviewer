PORT ?= 8765
URL  := http://localhost:$(PORT)

.PHONY: start stop logs dev test lint

start: ## Build & start the stack in the background, then open Chrome
	GH_TOKEN=$$(gh auth token 2>/dev/null) PORT=$(PORT) docker compose up -d --build
	@until curl -sf $(URL)/api/sessions >/dev/null; do sleep 1; done
	@open -a "Google Chrome" $(URL) 2>/dev/null || xdg-open $(URL) 2>/dev/null || echo "Open $(URL)"

stop: ## Stop the stack (data volume is kept)
	docker compose down

logs:
	docker compose logs -f

dev: ## Backend on :8765 with reload + Vite dev server on :5173
	cd backend && (test -d .venv || (uv venv -q .venv && uv pip install -q -p .venv -r requirements.txt)) && \
	  .venv/bin/uvicorn app.main:app --port 8765 --reload & \
	cd frontend && npm install --no-audit --no-fund && npx vite

test:
	cd backend && .venv/bin/python -m app.diffing && .venv/bin/python -m tests.test_review
	cd frontend && npx tsc -b && node --experimental-strip-types checks/util.check.ts && node --experimental-strip-types checks/layout.check.ts

lint:
	cd frontend && npx oxlint src
