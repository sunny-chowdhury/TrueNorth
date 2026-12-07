import type { RealtorTodayItem } from '../../../../packages/shared/src/realtorToday';

type Deadline = Extract<RealtorTodayItem, { kind: 'deadline' }>;

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function formatDueDate(dueOn: string) {
  return shortDate.format(new Date(dueOn + 'T00:00:00Z'));
}

export function deadlineTiming(dueOn: string, today: string, tomorrow: string) {
  if (dueOn < today) return `Overdue · ${formatDueDate(dueOn)}`;
  if (dueOn === today) return 'Due today';
  if (dueOn === tomorrow) return 'Due tomorrow';
  return `Due ${formatDueDate(dueOn)}`;
}

export function todaySchedule(items: RealtorTodayItem[], now = new Date()) {
  const phoenixNow = now.getTime() - 7 * 60 * 60 * 1000; // Arizona stays on UTC−7 year-round.
  const today = new Date(phoenixNow).toISOString().slice(0, 10);
  const tomorrow = new Date(phoenixNow + 86_400_000).toISOString().slice(0, 10);
  const deadlines = items.filter((item): item is Deadline => item.kind === 'deadline')
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const urgent = deadlines.filter((item) => item.dueOn <= tomorrow);
  return { today, tomorrow, deadlines, urgent };
}
