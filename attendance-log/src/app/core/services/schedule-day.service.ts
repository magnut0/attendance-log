import { Injectable, inject } from '@angular/core';
import { doc, onSnapshot, setDoc, updateDoc, writeBatch, query, collection, where, getDoc, getDocs, runTransaction, type Firestore } from 'firebase/firestore';
import { Observable } from 'rxjs';
import { ScheduleDay, AttendanceEntry, AttendanceRecord, DayFlags, TIME_SLOTS } from '../models';
import { computeAttendancePercents, type PercentDay } from '../utils/attendance-percent';
import { db } from './firestore';
import { AuthService } from './auth.service';
import { UserProfileService } from './user-profile.service';

const dayRef = (groupId: string, date: string) =>
  doc(db, `scheduleDays/${groupId}_${date}`);

export type PendingAttendanceEntry = { present: boolean; modifiedBy: string; modifiedAt: string } | null;
export interface PendingAttendance extends Map<string, Map<string, PendingAttendanceEntry>> {}

@Injectable({ providedIn: 'root' })
export class ScheduleDayService {
  private profileService = inject(UserProfileService);

  constructor(private auth: AuthService) {}

  /** Штампует время последнего обновления посещаемости текущим пользователем. */
  private touchAttendanceUpdate(): void {
    const uid = this.auth.user()?.uid;
    if (!uid) {
      return;
    }
    void this.profileService
      .update(uid, { lastAttendanceUpdateAt: new Date().toISOString() })
      .catch(() => {});
  }

  listDaysForGroupAndMonth$(groupId: string, month: Date): Observable<Map<string, DayFlags>> {
    const start = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-01`;
    const end = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-31`;
    return new Observable<Map<string, DayFlags>>((subscriber) => {
      const ref = query(
        collection(db, 'scheduleDays'),
        where('studentGroupId', '==', groupId),
        where('date', '>=', start),
        where('date', '<=', end),
      );
      const unsub = onSnapshot(
        ref,
        (snap) => {
          const map = new Map<string, DayFlags>();
          snap.docs.forEach((d) => {
            const data = d.data();
            map.set(data['date'], {
              accounted: Boolean(data['accounted']),
              transferred: Boolean(data['transferred']),
            });
          });
          subscriber.next(map);
        },
        (err) => subscriber.error(err),
      );
      return unsub;
    });
  }

  getDay$(groupId: string, date: string): Observable<ScheduleDay | undefined> {
    return new Observable<ScheduleDay | undefined>((subscriber) => {
      const unsub = onSnapshot(
        dayRef(groupId, date),
        (snap) => {
          if (!snap.exists()) {
            subscriber.next(undefined);
            return;
          }
          subscriber.next({ id: snap.id, ...snap.data() } as ScheduleDay);
        },
        (err) => subscriber.error(err),
      );
      return unsub;
    });
  }

  async fetchDay(groupId: string, date: string): Promise<ScheduleDay | undefined> {
    const snap = await getDoc(dayRef(groupId, date)).catch(() => null);
    if (!snap || !snap.exists()) {
      return undefined;
    }
    return { id: snap.id, ...snap.data() } as ScheduleDay;
  }

  private async initDay(groupId: string, date: string): Promise<void> {
    const ref = dayRef(groupId, date);
    await setDoc(ref, {
      studentGroupId: groupId,
      date,
      accounted: false,
      transferred: false,
      disabledTimeSlots: [],
      attendance: {},
    });
  }

  async recalculateAttendancePercents(groupId: string): Promise<void> {
    const [daysSnap, studentsSnap] = await Promise.all([
      getDocs(query(collection(db, 'scheduleDays'), where('studentGroupId', '==', groupId))),
      getDocs(query(collection(db, 'students'), where('studentGroupId', '==', groupId))),
    ]);
    const studentIds = studentsSnap.docs.map((d) => d.id);
    if (!studentIds.length) {
      return;
    }
    const percents = computeAttendancePercents(
      daysSnap.docs.map((d) => d.data() as PercentDay),
      studentIds,
      TIME_SLOTS,
    );
    const updates = studentsSnap.docs
      .map((d) => ({ ref: d.ref, percent: percents.get(d.id) ?? 0, current: d.data()['attendancePercent'] }))
      .filter((u) => u.current !== u.percent);
    for (let i = 0; i < updates.length; i += 400) {
      const batch = writeBatch(db);
      updates.slice(i, i + 400).forEach((u) => batch.update(u.ref, { attendancePercent: u.percent }));
      await batch.commit();
    }
  }

  private syncPercents(groupId: string): void {
    void this.recalculateAttendancePercents(groupId).catch((err) =>
      console.error('recalculateAttendancePercents failed:', err),
    );
  }

  async toggleTimeSlot(groupId: string, date: string, timeSlot: string): Promise<void> {
    const ref = dayRef(groupId, date);
    await runTransaction(db, async (t) => {
      const snap = await t.get(ref);
      const data = snap.exists() ? (snap.data() as ScheduleDay) : undefined;
      const current = data?.disabledTimeSlots ?? [];
      const next = current.includes(timeSlot) ? current.filter((t) => t !== timeSlot) : [...current, timeSlot];
      t.set(
        ref,
        {
          studentGroupId: groupId,
          date,
          accounted: data?.accounted ?? false,
          transferred: data?.transferred ?? false,
          disabledTimeSlots: next,
          attendance: data?.attendance ?? {},
        },
        { merge: true },
      );
    }).catch((err) => console.error('toggleTimeSlot failed:', err));
    this.syncPercents(groupId);
    this.touchAttendanceUpdate();
  }

  async toggleAttendance(groupId: string, date: string, studentId: string, timeSlot: string): Promise<void> {
    const ref = dayRef(groupId, date);
    await runTransaction(db, async (t) => {
      const snap = await t.get(ref);
      const data = snap.exists() ? (snap.data() as ScheduleDay) : undefined;
      const attendance = data?.attendance ?? {};
      const studentRec = attendance[studentId] ?? {};

      const existing: AttendanceEntry | null = studentRec[timeSlot] ?? null;
      const updatedStudentRec = { ...studentRec };
      if (existing) {
        delete updatedStudentRec[timeSlot];
      } else {
        updatedStudentRec[timeSlot] = {
          present: true,
          modifiedBy: this.auth.user()?.email ?? 'unknown',
          modifiedAt: new Date().toISOString(),
        };
      }

      const updatedAttendance = { ...attendance, [studentId]: updatedStudentRec };

      const hasAny = Object.values(updatedAttendance).some((studentRec) =>
        studentRec && Object.values(studentRec as AttendanceRecord).some((e) => !!e),
      );

      t.set(
        ref,
        {
          studentGroupId: groupId,
          date,
          accounted: hasAny,
          transferred: data?.transferred ?? false,
          disabledTimeSlots: data?.disabledTimeSlots ?? [],
          attendance: updatedAttendance,
        },
        { merge: true },
      );
    }).catch((err) => console.error('toggleAttendance failed:', err));
    this.syncPercents(groupId);
    this.touchAttendanceUpdate();
  }

  async setAttendanceForSlots(
    groupId: string,
    date: string,
    studentId: string,
    timeSlots: string[],
    present: boolean,
  ): Promise<void> {
    if (!timeSlots.length) {
      return;
    }
    const ref = dayRef(groupId, date);
    await runTransaction(db, async (t) => {
      const snap = await t.get(ref);
      const data = snap.exists() ? (snap.data() as ScheduleDay) : undefined;
      const attendance = data?.attendance ?? {};
      const studentRec = attendance[studentId] ?? {};
      const updatedStudentRec = { ...studentRec };

      if (present) {
        const entry: AttendanceEntry = {
          present: true,
          modifiedBy: this.auth.user()?.email ?? 'unknown',
          modifiedAt: new Date().toISOString(),
        };
        timeSlots.forEach((ts) => (updatedStudentRec[ts] = entry));
      } else {
        timeSlots.forEach((ts) => delete updatedStudentRec[ts]);
      }

      const updatedAttendance = { ...attendance, [studentId]: updatedStudentRec };

      const hasAny = Object.values(updatedAttendance).some((studentRec) =>
        studentRec && Object.values(studentRec as AttendanceRecord).some((e) => !!e),
      );

      t.set(
        ref,
        {
          studentGroupId: groupId,
          date,
          accounted: hasAny,
          transferred: data?.transferred ?? false,
          disabledTimeSlots: data?.disabledTimeSlots ?? [],
          attendance: updatedAttendance,
        },
        { merge: true },
      );
    }).catch((err) => console.error('setAttendanceForSlots failed:', err));
    this.syncPercents(groupId);
    this.touchAttendanceUpdate();
  }

  async saveAll(
    groupId: string,
    date: string,
    pendingAttendance: PendingAttendance,
    disabledTimeSlots: string[],
    hasDisabledChanges: boolean,
  ): Promise<void> {
    if (!pendingAttendance.size && !hasDisabledChanges) {
      return;
    }
    const ref = dayRef(groupId, date);
    const snap = await getDoc(ref).catch(() => null);
    const existing = snap?.exists() ? (snap.data() as ScheduleDay) : undefined;
    const attendance = existing?.attendance ?? {};

    let merged: typeof attendance;
    if (pendingAttendance.size) {
      merged = { ...attendance };
      pendingAttendance.forEach((slots, studentId) => {
        const rec = { ...(merged[studentId] ?? {}) };
        slots.forEach((entry, ts) => {
          if (entry) rec[ts] = entry;
          else delete rec[ts];
        });
        merged[studentId] = rec;
      });
    } else {
      merged = attendance;
    }
    const hasAny = Object.values(merged).some(
      (r) => r && Object.values(r as AttendanceRecord).some((e) => !!e),
    );

    const batch = writeBatch(db);
    batch.set(ref, {
      studentGroupId: groupId,
      date,
      accounted: hasAny,
      transferred: existing?.transferred ?? false,
      disabledTimeSlots,
      attendance: merged,
    });
    await batch.commit();
    await this.recalculateAttendancePercents(groupId);
    this.touchAttendanceUpdate();
  }

  async toggleAccounted(groupId: string, date: string): Promise<void> {
    const ref = dayRef(groupId, date);
    const snap = await getDoc(ref).catch(() => null);
    const accounted = snap && snap.exists() ? Boolean(snap.data()['accounted']) : false;
    if (!snap || !snap.exists()) {
      await this.initDay(groupId, date);
    }
    await updateDoc(ref, { accounted: !accounted });
    this.syncPercents(groupId);
    this.touchAttendanceUpdate();
  }

  async toggleTransferred(groupId: string, date: string): Promise<void> {
    const ref = dayRef(groupId, date);
    const snap = await getDoc(ref).catch(() => null);
    const transferred = snap && snap.exists() ? Boolean(snap.data()['transferred']) : false;
    if (!snap || !snap.exists()) {
      await this.initDay(groupId, date);
    }
    await updateDoc(ref, { transferred: !transferred });
    this.syncPercents(groupId);
    this.touchAttendanceUpdate();
  }

  async markAll(
    groupId: string,
    monthStart: Date,
    flagType: 'accounted' | 'transferred',
    saturdayIsStudyDay: boolean,
  ): Promise<void> {
    const year = monthStart.getFullYear();
    const month = monthStart.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const dates: string[] = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const dayOfWeek = new Date(year, month, d).getDay();
      if (dayOfWeek === 0 || (dayOfWeek === 6 && !saturdayIsStudyDay)) {
        continue;
      }
      dates.push(`${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    }
    if (!dates.length) {
      return;
    }

    const ref = query(
      collection(db, 'scheduleDays'),
      where('studentGroupId', '==', groupId),
      where('date', '>=', `${year}-${String(month + 1).padStart(2, '0')}-01`),
      where('date', '<=', `${year}-${String(month + 1).padStart(2, '0')}-31`),
    );
    const snap = await getDocs(ref);
    const current = new Map<string, boolean>(
      snap.docs.map((d) => [d.data()['date'], Boolean(d.data()[flagType])]),
    );
    const allMarked = dates.every((dateStr) => current.get(dateStr) === true);

    const batch = writeBatch(db);
    for (const dateStr of dates) {
      batch.set(
        dayRef(groupId, dateStr),
        { studentGroupId: groupId, date: dateStr, [flagType]: !allMarked },
        { merge: true },
      );
    }

    await batch.commit();
    this.syncPercents(groupId);
    this.touchAttendanceUpdate();
  }
}
