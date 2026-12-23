import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSchedule, median, aggregateRuns, relativeToCanary, separateRetryLatency } from '../lib/runner-schedule.js';

test('official runner schedule: 3 days x 3 slots paired with canary; retries separated from latency; median aggregation', () => {
  const schedule = buildSchedule(['a::m1', 'b::m2'], { days: 3, canary: 'a::m1' });
  assert.equal(schedule.length, 18);
  assert.equal(schedule.filter((r) => r.model === 'a::m1').length, 9);
  assert.equal(schedule.every((r) => r.paired && r.canary === 'a::m1'), true);
  assert.equal(new Set(schedule.map((r) => r.slot)).size, 3);
  assert.equal(new Set(schedule.map((r) => r.date)).size, 3);
  assert.equal(median([1, 3, 2]), 2);
  assert.equal(median([1, 3, 2, 4]), 2.5);
  const agg = aggregateRuns([{ capability: 80, speed: 60 }, { capability: 90, speed: 70 }, { capability: 85, speed: 65 }]);
  assert.equal(agg.capability, 85);
  assert.equal(agg.speed, 65);
  const rel = relativeToCanary(
    [{ date: '2026-01-01', slot: '09:00', decodeTps: 200 }, { date: '2026-01-01', slot: '14:00', decodeTps: 300 }],
    [{ date: '2026-01-01', slot: '09:00', decodeTps: 100 }, { date: '2026-01-01', slot: '14:00', decodeTps: 150 }],
  );
  assert.equal(rel.samples, 2);
  assert.equal(rel.medianRatio, 2);
  const sep = separateRetryLatency([{ ok: false, ms: 1000 }, { ok: true, ms: 200 }, { ok: true, ms: 300 }]);
  assert.equal(sep.retryCount, 2);
  assert.equal(sep.latencyMs, 200, 'latency uses first successful attempt only');
  assert.equal(sep.retryWaitMs, 1000);
});
