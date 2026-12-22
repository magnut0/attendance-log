export const TIME_SLOTS = ['8:30', '10:15', '12:10', '14:00', '15:45'] as const;

export interface PercentDay {
  accounted?: boolean;
  transferred?: boolean;
  disabledTimeSlots?: string[];
  attendance?: {
    [studentId: string]: {
      [timeSlot: string]: { present: boolean } | null;
    };
  };
}

export function computeAttendancePercents(
  days: PercentDay[],
  studentIds: string[],
  timeSlots: readonly string[] = TIME_SLOTS,
): Map<string, number> {
  const presentCounts = new Map<string, number>(studentIds.map((id) => [id, 0]));
  let totalLessons = 0;

  for (const day of days) {
    if (day.accounted !== true) {
      continue;
    }
    const disabled = new Set(day.disabledTimeSlots ?? []);
    const activeSlots = timeSlots.filter((slot) => !disabled.has(slot));
    const attendance = day.attendance ?? {};

    for (const slot of activeSlots) {
      const markedStudents = studentIds.filter(
        (studentId) => attendance[studentId]?.[slot]?.present,
      );
      if (!markedStudents.length) {
        continue;
      }

      totalLessons++;
      for (const studentId of markedStudents) {
        presentCounts.set(studentId, (presentCounts.get(studentId) ?? 0) + 1);
      }
    }
  }

  return new Map(
    studentIds.map((studentId) => [
      studentId,
      totalLessons > 0 ? Math.round(((presentCounts.get(studentId) ?? 0) / totalLessons) * 100) : 0,
    ]),
  );
}
