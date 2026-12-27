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

```