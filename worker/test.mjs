import { isDue, localParts } from './src/index.js';
import assert from 'node:assert';
// 2026-12-16 is a Wednesday. 20:00 UTC = 22:00 in Jerusalem (UTC+2 in winter).
const lp = localParts(new Date('2026-12-16T20:00:00Z'), 'Asia/Jerusalem');
assert.deepEqual(lp, { ymd: '2026-12-16', hm: '22:00', dow: 3 });
// Summer: 19:00 UTC = 22:00 (UTC+3). 2026-07-01 is a Wednesday.
assert.equal(localParts(new Date('2026-07-01T19:00:00Z'), 'Asia/Jerusalem').hm, '22:00');
// After local midnight the date and weekday roll over.
assert.deepEqual(localParts(new Date('2026-12-16T22:30:00Z'), 'Asia/Jerusalem'), { ymd: '2026-12-17', hm: '00:30', dow: 4 });
const daily = { t: '22:00', d: [0,1,2,3,4,5,6], s: '2026-12-16', e: null };
assert.ok(isDue(daily, lp));
assert.ok(!isDue({ ...daily, t: '22:01' }, lp));
assert.ok(!isDue({ ...daily, s: '2026-12-17' }, lp));           // not started yet
assert.ok(!isDue({ ...daily, e: '2026-12-15' }, lp));           // cycle ended
assert.ok(isDue({ ...daily, e: '2026-12-16' }, lp));            // last day included
assert.ok(isDue({ ...daily, d: [3] }, lp));                     // weekly, Wednesday
assert.ok(!isDue({ ...daily, d: [0, 4] }, lp));                 // other weekdays
console.log('worker schedule tests passed');
