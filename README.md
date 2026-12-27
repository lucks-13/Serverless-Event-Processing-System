# Serverless Event Processing System

Hello everyone! this is my new project build to ingest, route, retry, replay and monitor events in serverless.

# What my project does

it is an event processing system with sqlite wal persistence and prefix based handler routing, it has automatic exponential / linear retry backoff, dead letter queue, replay / purge, byok external webhook delivery with SSRF protection and simulated fallback.

# How to run this online

* Live Dashboard: https://serverless-event-processing-system.vercel.app

* Live Backend API & Swagger Docs: https://serverless-event-processing-system.onrender.com/docs

sample env file when you deploy backend

```
APP_MODE=internal
ADMIN_TOKEN=your-strong-random-token
CORS_ORIGINS=https://serverless-event-processing-system.vercel.app
ALLOW_PRIVATE_TARGETS=false
MAX_RETRIES=3
RETRY_BASE_DELAY=0.2
EVENTS_DB_PATH=/var/data/events.db
ALLOW_PUBLIC_DEMO_SEED=true
ALLOW_PUBLIC_DEMO_OPS=true
PUBLIC_SEED_COOLDOWN_SEC=30
```

# To run this project locally

```
git clone https://github.com/lucks-13/Serverless-Event-Processing-System.git
cd Serverless-Event-Processing-System
```

## To run fullstac using docker

```
docker-compose up --build
```
* Frontend UI: http://localhost:3000

* FastAPI Backend & Docs: http://localhost:8000 (http://localhost:8000/docs)

## Run the backend

on a new terminal

```
cd backend
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

## Run the frontend

on a new terminal

```
cd frontend
npm install
npm run dev
```

## Run tests

```
cd backend
python -m pytest -v
```

# Key features and Endpoints

Ingestion, Batching and Routing

```
GET    /health
POST   /events
POST   /events/batch
GET    /events
GET    /events/search
GET    /events/routing-summary
GET    /events/export
GET    /events/{event_id}
```

Demo and Public Sandbox Endpoints

```
POST   /demo/seed
POST   /demo/public-seed
POST   /events/{event_id}/public-requeue
POST   /dlq/{event_id}/public-replay
POST   /dlq/public-replay-all
```

Admin ops, dlq and audit

```
POST   /events/{event_id}/requeue
DELETE /events/{event_id}
GET    /dlq
POST   /dlq/{event_id}/replay
POST   /dlq/replay-all
DELETE /dlq
POST   /admin/prune
GET    /audit
```

Worker status and observability

```
GET    /worker/status
GET    /metrics
GET    /metrics/prometheus
```

# What i have learned

* Designing async python loop with sqlite wal hydration, idempotent, deduplication and bounded retries.
