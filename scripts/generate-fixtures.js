// generate-fixtures.js: author the six simulated incident log files.
//
// Fixtures are generated (not hand typed line by line) so timestamps
// stay consistent and repeated error bursts are easy to shape. The
// output is deterministic: running this script regenerates byte
// identical .jsonl files. The committed files are what the eval runs.
//
// Usage: node scripts/generate-fixtures.js

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "fixtures", "incidents");
mkdirSync(outDir, { recursive: true });

// Small builder: a moving clock plus an event list.
function builder(baseIso) {
  let t = Date.parse(baseIso);
  const events = [];
  return {
    add(afterSec, service, level, msg, fields = {}) {
      t += afterSec * 1000;
      events.push({ ts: new Date(t).toISOString(), service, level, msg, ...fields });
    },
    addMany(count, gapSec, service, level, msgFn) {
      for (let i = 0; i < count; i += 1) this.add(gapSec, service, level, msgFn(i));
    },
    write(name) {
      const text = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
      writeFileSync(join(outDir, name), text);
      console.log(`${name}: ${events.length} events`);
    },
  };
}

let req = 1000;
const rid = () => `req-${(req += 7)}`;

// ------------------------------------------------------------------
// 1. Database connection pool exhaustion
{
  const b = builder("2026-11-14T09:00:00.000Z");
  b.add(0, "api-gateway", "INFO", "request completed status=200 path=/home duration_ms=42");
  b.add(18, "checkout-service", "INFO", "checkout completed order=88121 status=200 duration_ms=180");
  b.add(22, "postgres", "INFO", "checkpoint complete wrote=812 buffers");
  b.add(30, "worker", "INFO", "scheduled job nightly-report started job_id=rep-441");
  b.add(12, "worker", "INFO", "nightly-report opened transaction for full table scan table=orders");
  b.add(45, "postgres", "WARN", "long running transaction detected duration_s=61 pid=2214 table=orders");
  b.add(30, "checkout-service", "INFO", "checkout completed order=88122 status=200 duration_ms=210");
  b.add(38, "postgres", "WARN", "connection pool usage rising: active=38 idle=4 waiting=2 pool size=50");
  b.add(25, "worker", "INFO", "nightly-report still running rows_scanned=1840000");
  b.add(40, "postgres", "WARN", "connection pool usage at 88 percent: active=44 idle=1 waiting=6 pool size=50");
  b.add(20, "checkout-service", "WARN", "connection pool wait detected: waiting for connection queue=6");
  b.add(15, "checkout-service", "ERROR", "connection pool exhausted: timeout waiting for a connection after 5000ms request=" + rid());
  b.add(8, "checkout-service", "ERROR", "could not obtain a connection for checkout query request=" + rid());
  b.add(6, "api-gateway", "ERROR", "request failed status=500 path=/checkout duration_ms=5012 request=" + rid());
  b.addMany(14, 7, "checkout-service", "ERROR", (i) => `connection pool exhausted: timeout waiting for a connection after 5000ms request=${rid()} attempt=${i}`);
  b.addMany(12, 6, "api-gateway", "ERROR", (i) => `request failed status=500 path=/checkout duration_ms=500${i} request=${rid()}`);
  b.add(9, "auth-service", "INFO", "token validation ok user_count_active=204");
  b.addMany(6, 7, "checkout-service", "ERROR", () => `connection pool exhausted: timeout waiting for a connection after 5000ms request=${rid()}`);
  b.add(10, "postgres", "ERROR", "too many connections: remaining connection slots are reserved for superuser");
  b.add(9, "checkout-service", "ERROR", "checkout failed: failed to acquire connection from pool request=" + rid());
  b.addMany(10, 8, "api-gateway", "ERROR", () => `request failed status=503 path=/checkout request=${rid()}`);
  b.add(6, "checkout-service", "WARN", "dependency timeout: postgres query exceeded 3000ms budget request=" + rid());
  b.add(9, "checkout-service", "WARN", "dependency timeout: postgres query exceeded 3000ms budget request=" + rid());
  b.add(12, "worker", "WARN", "nightly-report holding 12 connections while scanning table=orders");
  b.add(20, "api-gateway", "INFO", "request completed status=200 path=/home duration_ms=55");
  b.add(30, "worker", "INFO", "nightly-report job killed by operator to release connections job_id=rep-441");
  b.add(10, "postgres", "INFO", "connection pool recovered: active=9 idle=31 waiting=0 pool size=50");
  b.add(8, "checkout-service", "INFO", "checkout completed order=88130 status=200 duration_ms=190");
  b.add(14, "api-gateway", "INFO", "request completed status=200 path=/checkout duration_ms=230");
  b.add(20, "postgres", "INFO", "checkpoint complete wrote=402 buffers");
  b.add(25, "checkout-service", "INFO", "service healthy: connection pool stable active=11");
  b.write("db-pool-exhaustion.jsonl");
}

// ------------------------------------------------------------------
// 2. Bad deploy causing cascading 500s
{
  const b = builder("2026-11-15T14:00:00.000Z");
  b.add(0, "api-gateway", "INFO", "request completed status=200 path=/checkout duration_ms=160");
  b.add(20, "checkout-service", "INFO", "checkout completed order=90210 status=200 duration_ms=175");
  b.add(25, "auth-service", "INFO", "token validation ok user_count_active=312");
  b.add(30, "checkout-service", "INFO", "deployment started for checkout-service version v2.14.0 build=7812");
  b.add(35, "checkout-service", "INFO", "deployed version v2.14.0 is live: deployment completed for checkout-service");
  b.add(10, "checkout-service", "INFO", "new version v2.14.0 handling traffic share=100");
  b.add(18, "checkout-service", "ERROR", "TypeError: Cannot read properties of null (reading 'applyDiscount') at priceCart checkout.js:214 request=" + rid());
  b.add(5, "api-gateway", "ERROR", "request failed status=500 path=/checkout duration_ms=88 request=" + rid());
  b.addMany(16, 6, "checkout-service", "ERROR", (i) => `TypeError: Cannot read properties of null (reading 'applyDiscount') at priceCart checkout.js:214 request=${rid()} cart=${3300 + i}`);
  b.addMany(12, 7, "api-gateway", "ERROR", () => `request failed status=500 path=/checkout duration_ms=95 request=${rid()}`);
  b.add(9, "auth-service", "INFO", "token validation ok user_count_active=301");
  b.add(9, "inventory-service", "ERROR", "failed to confirm reservation: checkout-service returned 500 request=" + rid());
  b.addMany(8, 8, "inventory-service", "ERROR", () => `reservation check failed: downstream checkout error request=${rid()}`);
  b.add(7, "inventory-service", "WARN", "cache miss for inventory snapshot key inventory:snapshot:eu, falling back to database");
  b.add(6, "inventory-service", "WARN", "cache miss for inventory snapshot key inventory:snapshot:us, falling back to database");
  b.add(11, "auth-service", "INFO", "token validation ok user_count_active=298");
  b.add(15, "checkout-service", "WARN", "error rate above threshold for version v2.14.0: 42 percent of requests failing");
  b.addMany(9, 6, "api-gateway", "ERROR", () => `request failed status=500 path=/cart duration_ms=101 request=${rid()}`);
  b.add(20, "checkout-service", "INFO", "rollback initiated for checkout-service to version v2.13.2");
  b.add(25, "checkout-service", "INFO", "rollback completed: version v2.13.2 is live for checkout-service");
  b.add(10, "checkout-service", "INFO", "checkout completed order=90244 status=200 duration_ms=168");
  b.add(12, "api-gateway", "INFO", "request completed status=200 path=/checkout duration_ms=172");
  b.add(15, "inventory-service", "INFO", "reservation confirmed status=200 request=" + rid());
  b.add(18, "checkout-service", "INFO", "service healthy: error rate back to normal for version v2.13.2");
  b.write("bad-deploy-cascade.jsonl");
}

// ------------------------------------------------------------------
// 3. Disk full
{
  const b = builder("2026-11-16T03:00:00.000Z");
  b.add(0, "media-service", "INFO", "upload completed file=img-8812 size_kb=420 status=200");
  b.add(30, "postgres", "INFO", "checkpoint complete wrote=655 buffers");
  b.add(40, "media-service", "WARN", "disk usage at 81 percent on volume /data: used_gb=162 of 200");
  b.add(50, "worker", "INFO", "thumbnail job completed count=24");
  b.add(45, "media-service", "WARN", "disk usage at 89 percent on volume /data: used_gb=178 of 200");
  b.add(30, "postgres", "WARN", "disk usage at 92 percent on volume /data: used_gb=184 of 200");
  b.add(25, "media-service", "ERROR", "upload failed: No space left on device (ENOSPC) file=img-9017");
  b.add(8, "postgres", "ERROR", "failed to write WAL segment: No space left on device (ENOSPC)");
  b.add(6, "api-gateway", "ERROR", "request failed status=500 path=/upload duration_ms=310 request=" + rid());
  b.addMany(13, 9, "media-service", "ERROR", (i) => `upload failed: No space left on device (ENOSPC) file=img-${9020 + i}`);
  b.addMany(10, 8, "postgres", "ERROR", () => "could not write temporary file: No space left on device (ENOSPC)");
  b.add(10, "worker", "INFO", "thumbnail job queued count=12 (writes paused)");
  b.addMany(11, 7, "api-gateway", "ERROR", () => `request failed status=500 path=/upload request=${rid()}`);
  b.add(12, "worker", "ERROR", "thumbnail job failed: write failed with ENOSPC on volume /data");
  b.addMany(4, 7, "media-service", "ERROR", (i) => `upload failed: No space left on device (ENOSPC) file=img-${9040 + i}`);
  b.add(8, "postgres", "ERROR", "could not obtain a connection: database is rejecting connections after write failure");
  b.add(7, "postgres", "ERROR", "could not obtain a connection: database is rejecting connections after write failure");
  b.add(10, "api-gateway", "ERROR", "request failed status=500 path=/checkout duration_ms=280 request=" + rid());
  b.add(20, "media-service", "INFO", "operator cleanup started: removing rotated logs older than 7 days from /data/logs");
  b.add(35, "media-service", "INFO", "cleanup complete: freed_gb=41 disk usage at 58 percent on volume /data");
  b.add(10, "postgres", "INFO", "checkpoint complete wrote=301 buffers: writes restored");
  b.add(12, "media-service", "INFO", "upload completed file=img-9101 size_kb=380 status=200");
  b.add(15, "api-gateway", "INFO", "request completed status=200 path=/upload duration_ms=240");
  b.add(18, "media-service", "INFO", "service healthy: disk headroom restored on volume /data");
  b.write("disk-full.jsonl");
}

// ------------------------------------------------------------------
// 4. Upstream dependency outage (payment provider)
{
  const b = builder("2026-11-17T18:00:00.000Z");
  b.add(0, "checkout-service", "INFO", "checkout completed order=77101 status=200 duration_ms=240");
  b.add(20, "payment-service", "INFO", "payment succeeded provider_ref=pay-881 amount_cents=4200");
  b.add(16, "auth-service", "INFO", "token validation ok user_count_active=188");
  b.add(12, "checkout-service", "INFO", "cart viewed status=200 duration_ms=60");
  b.add(28, "payment-service", "WARN", "payment provider response time degraded: latency_ms=2400 p95 above threshold");
  b.add(22, "payment-service", "WARN", "payment provider latency rising: latency_ms=4100 retries=1");
  b.add(18, "payment-service", "ERROR", "payment provider timeout after 10000ms: upstream timeout for provider charge request=" + rid());
  b.add(7, "payment-service", "ERROR", "upstream unavailable: payment provider returned 503 for charge request=" + rid());
  b.add(6, "checkout-service", "ERROR", "payment failed: dependency unavailable for order=77109 request=" + rid());
  b.add(5, "api-gateway", "ERROR", "request failed status=502 path=/checkout duration_ms=10040 request=" + rid());
  b.addMany(14, 8, "payment-service", "ERROR", (i) => `payment provider timeout after 10000ms: upstream timeout attempt=${i} request=${rid()}`);
  b.add(9, "payment-service", "WARN", "circuit breaker opened for payment provider after repeated timeouts");
  b.addMany(12, 7, "checkout-service", "ERROR", () => `checkout failed: payment dependency unavailable request=${rid()}`);
  b.addMany(11, 6, "api-gateway", "ERROR", () => `request failed status=502 path=/checkout request=${rid()}`);
  b.add(8, "payment-service", "WARN", "connection pool usage rising for provider http client: active=27 of 30");
  b.add(9, "payment-service", "WARN", "connection pool usage rising for provider http client: active=29 of 30");
  b.add(14, "payment-service", "ERROR", "external provider api unavailable: health endpoint returned 503");
  b.add(30, "api-gateway", "INFO", "request completed status=200 path=/home duration_ms=48");
  b.add(45, "payment-service", "INFO", "payment provider recovered: health check passed latency_ms=210");
  b.add(10, "payment-service", "INFO", "circuit breaker closed for payment provider");
  b.add(9, "payment-service", "INFO", "payment succeeded provider_ref=pay-902 amount_cents=5100");
  b.add(11, "checkout-service", "INFO", "checkout completed order=77131 status=200 duration_ms=255");
  b.add(13, "api-gateway", "INFO", "request completed status=200 path=/checkout duration_ms=260");
  b.write("upstream-outage.jsonl");
}

// ------------------------------------------------------------------
// 5. Memory leak crash loop
{
  const b = builder("2026-11-18T07:00:00.000Z");
  b.add(0, "recommendation-service", "INFO", "recommendations served status=200 duration_ms=90 cache_items=12000");
  b.add(35, "recommendation-service", "WARN", "heap used at 82 percent: heap_mb=1640 of 2000 cache_items=184000");
  b.add(40, "recommendation-service", "WARN", "memory usage at 88 percent: heap_mb=1760 of 2000 full gc count=12");
  b.add(30, "api-gateway", "INFO", "request completed status=200 path=/recommend duration_ms=140");
  b.add(35, "recommendation-service", "WARN", "heap used at 93 percent: heap_mb=1860 of 2000 gc overhead rising");
  b.add(28, "recommendation-service", "ERROR", "Full GC overhead limit exceeded: heap at 97 percent, pausing requests");
  b.add(15, "recommendation-service", "FATAL", "OutOfMemoryError: Java heap space: OOMKilled container exceeded memory limit 2000MB");
  b.add(8, "api-gateway", "ERROR", "request failed status=503 path=/recommend duration_ms=3000 request=" + rid());
  b.add(12, "recommendation-service", "INFO", "service restarted: restart count=1 heap_mb=310 of 2000");
  b.add(40, "recommendation-service", "WARN", "heap used at 85 percent: heap_mb=1700 of 2000 cache_items=201000");
  b.add(35, "recommendation-service", "WARN", "memory usage at 94 percent: heap_mb=1880 of 2000 full gc count=19");
  b.add(20, "recommendation-service", "FATAL", "OutOfMemoryError: heap space exhausted: OOMKilled container exceeded memory limit 2000MB restart count=2");
  b.addMany(11, 7, "api-gateway", "ERROR", () => `request failed status=503 path=/recommend request=${rid()}`);
  b.add(18, "recommendation-service", "WARN", "heap used at 87 percent: heap_mb=1740 of 2000 cache_items=219000");
  b.addMany(6, 9, "recommendation-service", "WARN", (i) => `memory usage at ${90 + i} percent: heap_mb=${1800 + i * 12} of 2000 full gc count=${22 + i}`);
  b.addMany(6, 7, "api-gateway", "ERROR", () => `request failed status=503 path=/recommend duration_ms=2800 request=${rid()}`);
  b.add(12, "recommendation-service", "INFO", "service restarted: restart count=2 heap_mb=295 of 2000, restarting again in loop");
  b.add(38, "recommendation-service", "WARN", "heap used at 89 percent: heap_mb=1780 of 2000 after restart");
  b.add(22, "recommendation-service", "FATAL", "OutOfMemoryError: OOMKilled container exceeded memory limit restart count=3 crashloop detected");
  b.addMany(5, 8, "api-gateway", "ERROR", () => `request failed status=503 path=/recommend request=${rid()}`);
  b.addMany(4, 9, "recommendation-service", "WARN", (i) => `heap used at ${91 + i} percent: heap_mb=${1820 + i * 14} of 2000 cache_items=${232000 + i * 1000}`);
  b.add(9, "api-gateway", "ERROR", "upstream timeout waiting for recommendation-service response request=" + rid());
  b.add(8, "api-gateway", "ERROR", "upstream timeout waiting for recommendation-service response request=" + rid());
  b.add(15, "worker", "INFO", "batch job completed count=18 (unaffected service)");
  b.add(18, "api-gateway", "INFO", "request completed status=200 path=/home duration_ms=44");
  b.addMany(3, 8, "recommendation-service", "ERROR", () => "request dropped: heap at 96 percent, shedding load to protect process");
  b.add(25, "recommendation-service", "INFO", "service reverted to previous build v1.9.2 by operator to stop crashloop");
  b.add(20, "recommendation-service", "INFO", "heap stable at 41 percent: heap_mb=820 of 2000 service healthy");
  b.add(14, "api-gateway", "INFO", "request completed status=200 path=/recommend duration_ms=110");
  b.add(16, "recommendation-service", "INFO", "recommendations served status=200 duration_ms=95");
  b.write("memory-leak-crashloop.jsonl");
}

// ------------------------------------------------------------------
// 6. Cache stampede
{
  const b = builder("2026-11-19T12:00:00.000Z");
  b.add(0, "product-service", "INFO", "product page served status=200 duration_ms=38 cache hit ratio at 96 percent");
  b.add(20, "redis-cache", "INFO", "cache hit ratio at 96 percent: hits=18200 misses=740");
  b.add(12, "product-service", "INFO", "product page served status=200 duration_ms=41 cache hit ratio at 95 percent");
  b.add(10, "api-gateway", "INFO", "request completed status=200 path=/products duration_ms=47");
  b.add(25, "api-gateway", "INFO", "traffic spike detected: requests_per_min=8400 (baseline 2100)");
  b.add(15, "redis-cache", "WARN", "hot key expired: key product:catalog:home ttl expired during traffic spike");
  b.add(8, "redis-cache", "WARN", "cache hit rate dropped to 31 percent: hits=2100 misses=4600");
  b.add(6, "product-service", "ERROR", "cache miss storm: product catalog query hit database directly request=" + rid());
  b.add(5, "postgres", "WARN", "query latency high: read load at 410 percent of baseline from product catalog queries");
  b.addMany(15, 6, "product-service", "ERROR", (i) => `cache miss for hot key product:catalog:home: database fallback slow request=${rid()} shard=${i}`);
  b.addMany(12, 7, "api-gateway", "ERROR", () => `request failed status=500 path=/products duration_ms=2400 request=${rid()}`);
  b.addMany(5, 8, "postgres", "WARN", (i) => `query latency high: catalog read p95_ms=${1900 + i * 90} under cache miss load`);
  b.add(9, "postgres", "ERROR", "query timeout: catalog read exceeded 2000ms under stampede load request=" + rid());
  b.addMany(8, 8, "product-service", "WARN", () => `cache miss rate still elevated: hit rate at 38 percent request=${rid()}`);
  b.add(8, "postgres", "WARN", "connection pool usage at 84 percent for catalog reader: active=42 of 50");
  b.add(7, "postgres", "WARN", "connection pool usage at 86 percent for catalog reader: active=43 of 50");
  b.add(10, "redis-cache", "WARN", "cache eviction rate rising under memory pressure from rebuild traffic");
  b.add(20, "product-service", "INFO", "cache warming started for top 200 product keys by operator");
  b.add(30, "redis-cache", "INFO", "cache warming complete: hot keys repopulated, cache hit rate restored to 94 percent");
  b.add(12, "product-service", "INFO", "product page served status=200 duration_ms=44 cache hit ratio at 94 percent");
  b.add(14, "postgres", "INFO", "query latency back to normal: read load at 105 percent of baseline, service healthy");
  b.add(15, "api-gateway", "INFO", "request completed status=200 path=/products duration_ms=52");
  b.write("cache-stampede.jsonl");
}

console.log("done");
