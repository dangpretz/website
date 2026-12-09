import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BOH_TASKS,
  CLOSING_SURFACE_HOUR,
  completionKey,
  formatTaskClock,
  isWeeklyTask,
  resolveBohCompletions,
  shouldSurfaceClosing,
  taskHint,
  taskLabel,
  tasksForTeam,
  weekdayOf,
  weeklyOutlook,
} from './boh-tasks.js';

const WED = '2026-12-09';
const TUE = '2026-12-08';
const THU = '2026-12-10';
const SAT = '2026-12-12';
const MON = '2026-12-07';
const FRI = '2026-12-11';

function ids(date, team) {
  return tasksForTeam(date, team).map((task) => task.id);
}

describe('tasksForTeam', () => {
  it('knows the weekday of a calendar date', () => {
    assert.equal(weekdayOf(WED), 3);
    assert.equal(weekdayOf(TUE), 2);
    assert.equal(weekdayOf(''), -1);
  });

  it('gives both teams the daily work and keeps mop on the configured days', () => {
    const doughWed = ids(WED, 'shape');
    const bakeWed = ids(WED, 'bfp');
    ['cleanup-area', 'wipe-surfaces', 'sweep-floors', 'wash-dishes', 'fridge-product']
      .forEach((id) => {
        assert.ok(doughWed.includes(id), id);
        assert.ok(bakeWed.includes(id), id);
      });
    assert.equal(doughWed.includes('mop-floors'), false);
    assert.equal(bakeWed.includes('mop-floors'), false);
    assert.ok(ids(TUE, 'shape').includes('mop-floors'));
    assert.equal(ids(TUE, 'bfp').includes('mop-floors'), false);
    assert.ok(ids(SAT, 'bfp').includes('mop-floors'));
    assert.equal(ids(SAT, 'shape').includes('mop-floors'), false);
  });

  it('splits the weekly deep clean and the bathrooms one team per day', () => {
    assert.ok(ids(WED, 'shape').includes('pull-tables'));
    assert.ok(ids(WED, 'shape').includes('organize-ingredients'));
    assert.equal(ids(WED, 'shape').includes('roll-fridges'), false);
    assert.ok(ids(THU, 'bfp').includes('pull-tables'));
    assert.ok(ids(THU, 'bfp').includes('roll-fridges'));
    assert.ok(ids(THU, 'bfp').includes('organize-ingredients'));
    assert.ok(ids(THU, 'shape').includes('clean-bathrooms'));
    assert.equal(ids(THU, 'bfp').includes('clean-bathrooms'), false);
    assert.ok(ids(WED, 'bfp').includes('clean-bathrooms'));
    assert.equal(ids(WED, 'shape').includes('clean-bathrooms'), false);
  });

  it('puts the line machine on Monday for bake, and keeps suggested rows editable', () => {
    assert.ok(ids(MON, 'bfp').includes('clean-line'));
    assert.equal(ids(MON, 'shape').includes('clean-line'), false);
    assert.equal(ids(TUE, 'bfp').includes('clean-line'), false);
    assert.ok(ids(FRI, 'shape').includes('clean-mixer'));
    assert.ok(ids(FRI, 'bfp').includes('clean-ovens'));
    assert.ok(BOH_TASKS.some((task) => task.id === 'trash-recycling' && task.suggested));
    const hidden = BOH_TASKS.map((task) => (
      task.id === 'trash-recycling' ? { ...task, enabled: false } : task
    ));
    assert.equal(
      tasksForTeam(WED, 'shape', hidden).some((task) => task.id === 'trash-recycling'),
      false,
    );
  });

  it('treats every task as before-you-leave, and bathrooms include restock and mop', () => {
    assert.ok(BOH_TASKS.every((task) => task.when === 'closing'));
    const bathrooms = BOH_TASKS.find((task) => task.id === 'clean-bathrooms');
    assert.match(bathrooms.es, /repón papel, jabón y toallas, y trapea el piso/);
    assert.equal(taskLabel(bathrooms, 'es'), 'Baños: limpiar, reponer, trapear');
    assert.equal(taskLabel(BOH_TASKS.find((task) => task.id === 'wipe-surfaces'), 'es'), 'Limpiar superficies');
    assert.equal(taskLabel(BOH_TASKS.find((task) => task.id === 'mop-floors'), 'es'), 'Trapear cocina');
    BOH_TASKS.forEach((task) => {
      const hint = taskHint(task, 'es');
      const words = hint.split(/\s+/).filter(Boolean);
      assert.ok(words.length >= 6 && words.length <= 12, `${task.id} ${words.length}`);
    });
    assert.equal(isWeeklyTask(bathrooms), true);
    assert.equal(isWeeklyTask(BOH_TASKS.find((task) => task.id === 'sweep-floors')), false);
    assert.equal(isWeeklyTask(BOH_TASKS.find((task) => task.id === 'mop-floors')), true);
  });

  it('shows the week with missed, today, and upcoming weekly tasks', () => {
    const rows = weeklyOutlook('shape', WED, {});
    const mop = rows.find((row) => row.task.id === 'mop-floors');
    const baths = rows.find((row) => row.task.id === 'clean-bathrooms');
    const tables = rows.find((row) => row.task.id === 'pull-tables');
    assert.equal(mop.date, '2026-12-08');
    assert.equal(mop.status, 'missed');
    assert.equal(tables.date, WED);
    assert.equal(tables.status, 'open');
    assert.equal(baths.status, 'upcoming');
    const done = weeklyOutlook('shape', WED, {
      [completionKey('shape', '2026-12-08', 'mop-floors')]: {
        done: true, staffName: 'Julia', timeStamp: '2026-12-08T20:00:00.000Z',
      },
    });
    assert.equal(done.find((row) => row.task.id === 'mop-floors').status, 'done');
    assert.equal(done.find((row) => row.task.id === 'mop-floors').staffName, 'Julia');
  });

  it('does not include temps or pest traps', () => {
    const blob = JSON.stringify(BOH_TASKS).toLowerCase();
    assert.equal(blob.includes('pest'), false);
    assert.equal(blob.includes('walk-in'), false);
    assert.equal(blob.includes('freezer temp'), false);
  });
});

describe('resolveBohCompletions', () => {
  it('keeps the latest check for that team and day, and ignores batch rows', () => {
    const key = completionKey('shape', WED, 'sweep-floors');
    const map = resolveBohCompletions([
      {
        action: 'shape_done', date: WED, completions: '[]', timeStamp: '2026-12-09T18:00:00.000Z',
      },
      {
        action: 'boh_task',
        team: 'shape',
        date: WED,
        taskId: 'sweep-floors',
        done: '1',
        staffName: 'Carlos',
        timeStamp: '2026-12-09T18:00:00.000Z',
      },
      {
        action: 'boh_task',
        team: 'shape',
        date: WED,
        taskId: 'sweep-floors',
        done: '0',
        staffName: 'Denise',
        timeStamp: '2026-12-09T19:00:00.000Z',
      },
      {
        action: 'boh_task',
        team: 'bfp',
        date: WED,
        taskId: 'sweep-floors',
        done: '1',
        staffName: 'Julia',
        timeStamp: '2026-12-09T19:30:00.000Z',
      },
    ]);
    assert.equal(map[key].done, false);
    assert.equal(map[key].staffName, 'Denise');
    assert.equal(map[completionKey('bfp', WED, 'sweep-floors')].staffName, 'Julia');
    assert.equal(map[completionKey('shape', '2026-12-10', 'sweep-floors')], undefined);
  });
});

describe('shouldSurfaceClosing', () => {
  it('moves closing tasks up at the configured hour or when the make-list is done', () => {
    assert.equal(CLOSING_SURFACE_HOUR, 14);
    assert.equal(shouldSurfaceClosing(13, false), false);
    assert.equal(shouldSurfaceClosing(14, false), true);
    assert.equal(shouldSurfaceClosing(9, true), true);
  });

  it('formats the check time in Denver', () => {
    const clock = formatTaskClock('2026-12-09T21:14:00.000Z', 'en');
    assert.match(clock, /2:14/);
  });
});
