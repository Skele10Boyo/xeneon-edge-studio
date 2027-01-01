import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseIcsCalendar } from '../src/core/integrations.mjs';
import { DeskAppsManager } from '../src/core/desk-apps.mjs';

test('parseIcsCalendar handles parameterized SUMMARY/LOCATION, RFC-5545 escapes, and CANCELLED', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY;LANGUAGE=en-US:Team\\, Standup\\nDaily',
    'LOCATION;ALTREP="https://example.com/room":Conf\\; Room 2\\\\B',
    'DTSTART:20270102T170000Z',
    'DTEND:20270102T173000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:Cancelled Meeting',
    'STATUS:CANCELLED',
    'DTSTART:20270102T180000Z',
    'DTEND:20270102T183000Z',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const now = new Date('2027-01-02T16:00:00Z');
  const events = parseIcsCalendar(ics, now);
  assert.equal(events.length, 1);
  assert.equal(events[0].summary, 'Team, Standup Daily');
  assert.equal(events[0].location, 'Conf; Room 2\\B');
  assert.equal(events[0].allDay, false);
  assert.equal(events[0].startsInMinutes, 60);
});

test('parseIcsCalendar keeps all-day VALUE=DATE events active throughout the day', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:Release Day',
    'DTSTART;VALUE=DATE:20270102',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  // 3:00 PM local time on 2027-01-02 (previously vanished at 1:00 AM with 1h default)
  const afternoon = new Date(2027, 0, 2, 15, 0, 0);
  const events = parseIcsCalendar(ics, afternoon);
  assert.equal(events.length, 1);
  assert.equal(events[0].summary, 'Release Day');
  assert.equal(events[0].allDay, true);
  assert.equal(events[0].activeNow, true);
});

test('parseIcsCalendar resolves IANA and Windows TZID timestamps', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:NYC Call',
    'DTSTART;TZID=America/New_York:20270102T090000',
    'DTEND;TZID=America/New_York:20270102T100000',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:Outlook Call',
    'DTSTART;TZID="Eastern Standard Time":20270102T110000',
    'DTEND;TZID="Eastern Standard Time":20270102T113000',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  // In January, America/New_York is EST (UTC-5)
  const now = new Date('2027-01-02T13:00:00Z');
  const events = parseIcsCalendar(ics, now);
  assert.equal(events.length, 2);
  assert.equal(events[0].startIso, '2027-01-02T14:00:00.000Z');
  assert.equal(events[0].endIso, '2027-01-02T15:00:00.000Z');
  assert.equal(events[1].startIso, '2027-01-02T16:00:00.000Z');
  assert.equal(events[1].endIso, '2027-01-02T16:30:00.000Z');
});

test('DeskAppsManager.mutateCounters creates and cleans up OBS counter files on delete', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-v133-ct-'));
  try {
    const desk = new DeskAppsManager({ dataDir: dir });
    const added = desk.mutateCounters({ action: 'add', label: 'Stream Raids', icon: '⚡' });
    const ct = added.counters.find((c) => c.label === 'Stream Raids');
    assert.ok(ct);
    const file = path.join(dir, 'counters', `${ct.slug}.txt`);
    assert.ok(fs.existsSync(file), 'counter file should be created');

    desk.mutateCounters({ action: 'step', id: ct.id, delta: 3 });
    assert.equal(fs.readFileSync(file, 'utf8').trim(), '3');

    desk.mutateCounters({ action: 'delete', id: ct.id });
    assert.equal(fs.existsSync(file), false, 'counter file should be removed on delete');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('release.yml workflow builds and uploads Setup, Portable, and SHA256SUMS on windows-latest', () => {
  const ymlPath = path.resolve('.github/workflows/release.yml');
  assert.ok(fs.existsSync(ymlPath), 'release.yml should exist');
  const yml = fs.readFileSync(ymlPath, 'utf8');
  assert.match(yml, /runs-on:\s*windows-latest/);
  assert.match(yml, /npm test/);
  assert.match(yml, /npm run dist:win/);
  assert.match(yml, /Edge-Studio-Setup-\*\.exe/);
  assert.match(yml, /Edge-Studio-Portable-\*\.exe/);
  assert.match(yml, /SHA256SUMS\.txt/);
  assert.match(yml, /contents:\s*write/);
  assert.doesNotMatch(yml, /Automation\.Automation/);
});
