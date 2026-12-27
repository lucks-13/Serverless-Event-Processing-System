# Serverless Event Processing System

Hello everyone! this is my new project build to ingest, route, retry, replay and monitor events in serverless.

# What my project does

it is an event processing system with sqlite wal persistence and prefix based handler routing, it has automatic exponential / linear retry backoff, dead letter queue, replay / purge, byok external webhook delivery with SSRF protection and simulated fallback.

# How to run this online

* Live Dashboard: https://serverless-event-processing-system.vercel.app

* Live Backend API & Swagger Docs: https://serverless-event-processing-system.onrender.com/docs