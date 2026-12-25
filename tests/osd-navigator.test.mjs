import test from 'node:test';
import assert from 'node:assert/strict';

import { MENU_ONLY_SETTINGS } from '../src/core/protocol-spec.mjs';
import {
  OSD_MENU,
  OPEN_KEYS,
  CLOSE_KEYS,
  pressOsdKeyInModel,
  planMenuSettingEdit,
  verifySingleLostKeySafety,
  OsdSessionTracker,
} from '../src/core/osd-navigator.mjs';
import { SafetyRefusedError } from '../src/core/frame-gate.mjs';

test('OSD_MENU matches exact firmware 20250714V1 page order and DCR skip rule', () => {
  assert.deepEqual(OSD_MENU.map((p) => p.name), ['Picture', 'Colour', 'Display', 'Audio', 'Misc']);
  assert.equal(OSD_MENU[4].entries[4].isReset, true);

  let s = { level: 'closed', page: null, entry: null, dcr: false, resetTouched: false };
  for (const k of OPEN_KEYS) s = pressOsdKeyInModel(s, k);
  assert.equal(s.level, 'pages');
  assert.equal(s.page, 0);

  // DCR off -> enters Picture on Brightness (0)
  let sOff = pressOsdKeyInModel(s, 'select');
  assert.equal(sOff.level, 'entries');
  assert.equal(sOff.entry, 0);

  // DCR on -> enters Picture on Sharpness (2)
  let sOn = pressOsdKeyInModel({ ...s, dcr: true }, 'select');
  assert.equal(sOn.level, 'entries');
  assert.equal(sOn.entry, 2);
});

test('exhaustive single-lost-key proof passes for all 10 hidden OSD-only settings under DCR off and on', () => {
  for (const dcrActive of [false, true]) {
    for (const def of MENU_ONLY_SETTINGS) {
      if (def.kind === 'slider') {
        for (const target of [def.min, Math.round((def.min + def.max) / 2), def.max]) {
          const plan = planMenuSettingEdit(def.name, target, def.defaultValue, dcrActive);
          assert.ok(plan.keys.length > 0);
          assert.doesNotThrow(() => verifySingleLostKeySafety(plan.keys, dcrActive));
        }
      } else {
        for (const target of def.options) {
          const current = def.options.find((o) => o !== target);
          const plan = planMenuSettingEdit(def.name, target, current, dcrActive);
          assert.ok(plan.keys.length > 0);
          assert.doesNotThrow(() => verifySingleLostKeySafety(plan.keys, dcrActive));
        }
      }
    }
  }
});

test('DCR on shifts Picture path for effect from 3 right presses to 1 right press', () => {
  const planOff = planMenuSettingEdit('effect', 'game', 'standard', false);
  const planOn = planMenuSettingEdit('effect', 'game', 'standard', true);
  // Under DCR off: [select(Picture), right, right, right, select(Effect), right, select]
  assert.deepEqual(planOff.pathKeys, ['select', 'right', 'right', 'right', 'select']);
  // Under DCR on: [select(Picture->Sharpness), right(Effect), select]
  assert.deepEqual(planOn.pathKeys, ['select', 'right', 'select']);
});

test('verifySingleLostKeySafety catches sequences that could select Reset on a dropped key', () => {
  // Entering Misc page (page 4) and walking to index 3/4 near Reset
  const risky = ['right', 'right', 'right', 'right', 'select', 'right', 'right', 'right', 'select'];
  assert.throws(() => verifySingleLostKeySafety(risky, false), SafetyRefusedError);
  assert.throws(() => planMenuSettingEdit('osd-h-position', 50, 0, false), SafetyRefusedError);
});

test('OsdSessionTracker enforces Reset confirmation and 8s timeout', () => {
  const tracker = new OsdSessionTracker({ now: () => 1000 });
  tracker.recordOpen(false, 1000);
  // Navigate to Misc (4 rights -> select) and Reset (4 rights)
  for (const k of ['right', 'right', 'right', 'right', 'select', 'right', 'right', 'right', 'right']) {
    tracker.assertCanSend(k, {}, 1200);
    tracker.recordKey(k, 1200);
  }
  const where = tracker.where(1200);
  assert.equal(where.pageName, 'Misc');
  assert.equal(where.entryName, 'Reset');
  assert.equal(where.resetTouched, true);

  // Refuses select without RESET confirmation
  assert.throws(() => tracker.assertCanSend('select', {}, 1200), SafetyRefusedError);
  assert.throws(() => tracker.assertCanSend('select', { confirmReset: 'yes' }, 1200), SafetyRefusedError);
  assert.doesNotThrow(() => tracker.assertCanSend('select', { confirmReset: 'RESET' }, 1200));

  // Even after moving off Reset, resetTouched blocks Misc select until close/reopen
  tracker.recordKey('left', 1400);
  assert.throws(() => tracker.assertCanSend('select', {}, 1500), SafetyRefusedError);

  // 8s auto-close expires tracked state
  const expired = tracker.where(10000);
  assert.equal(expired.known, false);
  assert.equal(expired.level, 'unknown');
  assert.deepEqual(CLOSE_KEYS, ['back', 'back', 'back']);
});
