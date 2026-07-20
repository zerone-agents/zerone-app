import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { cronToHuman } from '../../lib/cron-human';

describe('cronToHuman (default english fallback)', () => {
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
    it('0 9 * * * -> Every day at 09:00', () => {
      const result = cronToHuman('0 9 * * *');
      assert.ok(result.includes('09:00'), `Expected time in result, got: ${result}`);
      assert.ok(result.startsWith('Every day'), `Expected "Every day" prefix, got: ${result}`);
    });

    it('30 14 * * * -> Every day at 14:30', () => {
      const result = cronToHuman('30 14 * * *');
      assert.ok(result.includes('14:30'), `Expected time in result, got: ${result}`);
    });

    it('0 0 * * * -> Every day at 00:00', () => {
      const result = cronToHuman('0 0 * * *');
      assert.ok(result.includes('00:00'), `Expected time in result, got: ${result}`);
    });
  });

  describe('day of week', () => {
    it('0 9 * * 0 -> Every Sun at 09:00', () => {
      const result = cronToHuman('0 9 * * 0');
      assert.ok(result.includes('Sun'), `Expected "Sun", got: ${result}`);
    });

    it('0 9 * * 1 -> Every Mon at 09:00', () => {
      const result = cronToHuman('0 9 * * 1');
      assert.ok(result.includes('Mon'), `Expected "Mon", got: ${result}`);
    });

    it('30 18 * * 5 -> Every Fri at 18:30', () => {
      const result = cronToHuman('30 18 * * 5');
      assert.ok(result.includes('Fri'), `Expected "Fri", got: ${result}`);
    });

    it('0 9 * * 6 -> Every Sat at 09:00', () => {
      const result = cronToHuman('0 9 * * 6');
      assert.ok(result.includes('Sat'), `Expected "Sat", got: ${result}`);
    });
  });

  describe('weekday range', () => {
    it('0 9 * * 1-5 -> Weekdays at 09:00', () => {
      const result = cronToHuman('0 9 * * 1-5');
      assert.ok(result.startsWith('Weekdays'), `Expected "Weekdays" prefix, got: ${result}`);
      assert.ok(result.includes('09:00'), `Expected time in result, got: ${result}`);
    });

    it('30 17 * * 1-5 -> Weekdays at 17:30', () => {
      const result = cronToHuman('30 17 * * 1-5');
      assert.ok(result.startsWith('Weekdays'), `Expected "Weekdays" prefix, got: ${result}`);
    });
  });

  describe('edge cases', () => {
    it('returns original string for invalid input (wrong field count)', () => {
      assert.equal(cronToHuman('*/5 * * *'), '*/5 * * *');
    });

    it('returns original string for unknown patterns', () => {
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
      const result = cronToHuman('0 9 * * 7');
      assert.ok(result.includes('Sun'), `Expected "Sun" for day 7, got: ${result}`);
    });
  });
});

describe('cronToHuman (with custom t function)', () => {
  const zhT = (key: string, params?: Record<string, string | number>): string => {
    const dict: Record<string, string> = {
      'cron.schedule.everyMinute': '每分钟',
      'cron.schedule.everyNMinutes': '每{n}分钟',
      'cron.schedule.everyHour': '每小时',
      'cron.schedule.everyHourAt': '每小时 :{minute}',
      'cron.schedule.everyNHours': '每{n}小时',
      'cron.schedule.everyNHoursAt': '每{n}小时 :{minute}',
      'cron.schedule.everyDayAt': '每天 {time}',
      'cron.schedule.everyDayNameAt': '每{day} {time}',
      'cron.schedule.weekdaysAt': '工作日 {time}',
      'cron.day.0': '周日', 'cron.day.1': '周一', 'cron.day.2': '周二',
      'cron.day.3': '周三', 'cron.day.4': '周四', 'cron.day.5': '周五', 'cron.day.6': '周六',
    };
    let text = dict[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return text;
  };

  it('*/5 -> 每5分钟', () => {
    assert.equal(cronToHuman('*/5 * * * *', zhT), '每5分钟');
  });

  it('0 9 * * * -> 每天 09:00', () => {
    const result = cronToHuman('0 9 * * *', zhT);
    assert.ok(result.startsWith('每天'), `Expected "每天" prefix, got: ${result}`);
    assert.ok(result.includes('09:00'), `Expected time, got: ${result}`);
  });

  it('0 9 * * 1 -> 每周一 09:00', () => {
    const result = cronToHuman('0 9 * * 1', zhT);
    assert.ok(result.includes('周一'), `Expected "周一", got: ${result}`);
  });

  it('0 9 * * 1-5 -> 工作日 09:00', () => {
    const result = cronToHuman('0 9 * * 1-5', zhT);
    assert.ok(result.startsWith('工作日'), `Expected "工作日" prefix, got: ${result}`);
  });
});
