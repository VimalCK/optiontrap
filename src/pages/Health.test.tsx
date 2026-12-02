import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { checkTimeLabel, HealthCheckRow, oiFeedStatus, ScheduledJobsRow, visibleJobs } from './Health';

const NOON = new Date('2026-11-05T06:30:00Z'); // Thu 12:00 IST

describe('checkTimeLabel', () => {
  it('shows the IST time today, and the date too on another day', () => {
    expect(checkTimeLabel('2026-11-05T06:30:00Z', NOON)).toBe('12:00 IST');
    expect(checkTimeLabel('2026-11-04T09:40:00Z', NOON)).toBe('04 Nov 15:10 IST');
  });
});

describe('oiFeedStatus', () => {
  const AFTER_MIDNIGHT = new Date('2026-11-11T23:41:00Z'); // Thu 12 Nov 05:11 IST

  it("shows the newest snapshot from an earlier day (not 'no data'), as Idle", () => {
    const yesterday = new Date('2026-11-11T07:00:00Z').getTime(); // Wed 11 Nov 12:30 IST
    expect(oiFeedStatus(yesterday, AFTER_MIDNIGHT)).toEqual({ text: 'Last snapshot 11 Nov 12:30 IST · 16h ago', fresh: false });
  });

  it("is Fresh with today's snapshot, timed in IST", () => {
    const tenPast = new Date('2026-11-12T03:30:00Z').getTime(); // Thu 12 Nov 09:00 IST
    expect(oiFeedStatus(tenPast, new Date('2026-11-12T03:42:00Z'))).toEqual({ text: 'Last snapshot 09:00 IST · 12m ago', fresh: true });
  });

  it('says there are no snapshots at all only when there are none', () => {
    expect(oiFeedStatus(null, AFTER_MIDNIGHT)).toEqual({ text: 'No snapshots yet', fresh: false });
  });
});

describe('HealthCheckRow', () => {
  const render = (check: Parameters<typeof HealthCheckRow>[0]['check']) =>
    renderToStaticMarkup(<HealthCheckRow icon={null} name="Trade Monitor" check={check} />);

  it('shows the name, the output and a badge for each status', () => {
    const html = render({ status: 'Fail', output: '1 open position unwatched · no admin Kite login', time: null });
    expect(html).toContain('<strong>Trade Monitor</strong>');
    expect(html).toContain('<small>1 open position unwatched · no admin Kite login</small>');
    expect(html).toContain('hx-badge--down');
    expect(html).toContain('Failing');
    expect(render({ status: 'Warn', output: 'x', time: null })).toContain('hx-badge--warn');
    expect(render({ status: 'Pass', output: 'x', time: null })).toContain('hx-badge--up');
  });

  it('adds when the check was observed', () => {
    expect(render({ status: 'Pass', output: 'Last run · 1 user · 1 signal', time: new Date().toISOString() }))
      .toMatch(/<small>Last run · 1 user · 1 signal · \d\d:\d\d IST<\/small>/);
  });
});

describe('Scheduled Jobs', () => {
  const job = (name: string, status: 'Pass' | 'Warn' | 'Fail', output: string) => ({ name, status, output, time: null });
  const jobs = [job('OI history', 'Pass', 'Done for 02 Dec'), job('1-minute snapshots', 'Warn', 'Not run yet'), job('Stock scan', 'Fail', 'Failed for 02 Dec · Kite refused')];

  it('lists only the jobs that need a look while closed, and every job when opened', () => {
    expect(visibleJobs(jobs, false).map((j) => j.name)).toEqual(['1-minute snapshots', 'Stock scan']);
    expect(visibleJobs(jobs, true)).toEqual(jobs);
  });

  it('shows one row, a show-all button, and the jobs that need a look with a dot in their tone', () => {
    const html = renderToStaticMarkup(<ScheduledJobsRow check={{ status: 'Fail', output: '1 of 3 failing', time: null, children: jobs }} />);
    expect(html).toContain('<strong>Scheduled Jobs</strong>');
    expect(html).toContain('aria-label="Show all 3 jobs"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('OI history');
    expect(html).toContain('hx-job__dot--warn');
    expect(html).toContain('<span class="hx-job__name">Stock scan</span><span class="hx-job__output">Failed for 02 Dec · Kite refused</span>');
  });

  it('shows no job lines when every job is fine', () => {
    const html = renderToStaticMarkup(<ScheduledJobsRow check={{ status: 'Pass', output: 'All 1 job OK', time: null, children: [jobs[0]] }} />);
    expect(html).not.toContain('<ul');
  });
});
