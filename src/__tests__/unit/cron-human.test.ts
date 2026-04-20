import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { cronToHuman } from '../../lib/cron-human';

describe('cronToHuman', () => {
  describe('every N minutes', () => {
    it('*/1 * * * * -> Every minute', () => {
      assert.equal(cronToHuman('*/1 * * * *'), 'Every minute');
    });

    it('*/5 * * * * -> Every 5 minutes', () => {
      assert.equal(cronToHuman('*/5 * * * *'), 'Every 5 minutes');
    });

    it('*/15 * * * * -> Every 15 minutes', () => {
      assert.equal(cronToHuman('*/15 * * * *'), 'Every 15 minutes');
    });

    it('*/30 * * * * -> Every 30 minutes', () => {
      assert.equal(cronToHuman('*/30 * * * *'), 'Every 30 minutes');
    });
  });

  describe('every hour', () => {
    it('0 * * * * -> Every hour', () => {
      assert.equal(cronToHuman('0 * * * *'), 'Every hour');
    });

    it('30 * * * * -> Every hour at :30', () => {
      assert.equal(cronToHuman('30 * * * *'), 'Every hour at :30');
    });
  });

  describe('every N hours', () => {
    it('0 */2 * * * -> Every 2 hours', () => {
      assert.equal(cronToHuman('0 */2 * * *'), 'Every 2 hours');
    });

    it('30 */3 * * * -> Every 3 hours at :30', () => {
      assert.equal(cronToHuman('30 */3 * * *'), 'Every 3 hours at :30');
    });

    it('0 */1 * * * -> Every hour (n=1 special case)', () => {
      assert.equal(cronToHuman('0 */1 * * *'), 'Every hour');
    });
  });

  describe('daily', () => {
    it('0 9 * * * -> Every day at 9:00 AM', () => {
      const result = cronToHuman('0 9 * * *');
      assert.ok(result.includes('9:00'), `Expected time in result, got: ${result}`);
      assert.ok(result.startsWith('Every day'), `Expected "Every day" prefix, got: ${result}`);
    });

    it('30 14 * * * -> Every day at 2:30 PM', () => {
      const result = cronToHuman('30 14 * * *');
      assert.ok(result.includes('2:30'), `Expected time in result, got: ${result}`);
    });

    it('0 0 * * * -> Every day at 12:00 AM', () => {
      const result = cronToHuman('0 0 * * *');
      assert.ok(result.includes('12:00'), `Expected time in result, got: ${result}`);
    });
  });

  describe('day of week', () => {
    it('0 9 * * 0 -> Every Sunday at 9:00 AM', () => {
      const result = cronToHuman('0 9 * * 0');
      assert.ok(result.includes('Sunday'), `Expected "Sunday", got: ${result}`);
    });

    it('0 9 * * 1 -> Every Monday at 9:00 AM', () => {
      const result = cronToHuman('0 9 * * 1');
      assert.ok(result.includes('Monday'), `Expected "Monday", got: ${result}`);
    });

    it('30 18 * * 5 -> Every Friday at 6:30 PM', () => {
      const result = cronToHuman('30 18 * * 5');
      assert.ok(result.includes('Friday'), `Expected "Friday", got: ${result}`);
    });

    it('0 9 * * 6 -> Every Saturday at 9:00 AM', () => {
      const result = cronToHuman('0 9 * * 6');
      assert.ok(result.includes('Saturday'), `Expected "Saturday", got: ${result}`);
    });
  });

  describe('weekday range', () => {
    it('0 9 * * 1-5 -> Weekdays at 9:00 AM', () => {
      const result = cronToHuman('0 9 * * 1-5');
      assert.ok(result.startsWith('Weekdays'), `Expected "Weekdays" prefix, got: ${result}`);
      assert.ok(result.includes('9:00'), `Expected time in result, got: ${result}`);
    });

    it('30 17 * * 1-5 -> Weekdays at 5:30 PM', () => {
      const result = cronToHuman('30 17 * * 1-5');
      assert.ok(result.startsWith('Weekdays'), `Expected "Weekdays" prefix, got: ${result}`);
    });
  });

  describe('edge cases', () => {
    it('returns original string for invalid input (wrong field count)', () => {
      assert.equal(cronToHuman('*/5 * * *'), '*/5 * * *');
    });

    it('returns original string for unknown patterns', () => {
      // 6-field cron (with seconds) is not supported
      assert.equal(cronToHuman('0 */5 * * * *'), '0 */5 * * * *');
    });

    it('returns original string for complex patterns it cannot parse', () => {
      assert.equal(cronToHuman('0 9 15 * *'), '0 9 15 * *');
    });

    it('handles extra whitespace by trimming', () => {
      const result = cronToHuman('  */5 * * * *  ');
      assert.equal(result, 'Every 5 minutes');
    });

    it('returns original for empty string', () => {
      assert.equal(cronToHuman(''), '');
    });

    it('returns original for single number', () => {
      assert.equal(cronToHuman('42'), '42');
    });

    it('handles day-of-week with wrapping (7 -> Sunday via mod 7)', () => {
      // 7 % 7 = 0 -> Sunday
      const result = cronToHuman('0 9 * * 7');
      assert.ok(result.includes('Sunday'), `Expected "Sunday" for day 7, got: ${result}`);
    });
  });
});
