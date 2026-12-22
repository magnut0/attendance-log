export interface Student {
  id: string;
  studentGroupId: string;
  firstName: string;
  lastName: string;
  patronymic: string;
  attendancePercent?: number;
}

export interface StudentGroup {
  id: string;
  name: string;
  studentIds: string[];
}

export interface AttendanceEntry {
  present: boolean;
  modifiedBy: string;
  modifiedAt: string; // ISO string
}

export interface AttendanceRecord {
  [timeSlot: string]: AttendanceEntry | null;
}

export interface ScheduleDay {
  id: string;
  studentGroupId: string;
  date: string; // YYYY-MM-DD
  accounted: boolean;
  transferred: boolean;
  disabledTimeSlots?: string[]; // время, когда занятий не было
  attendance: {
    [studentId: string]: AttendanceRecord;
  };
}

export interface MonthSettings {
  id: string;
  groupId: string;
  monthKey: string; // YYYY-MM
  saturdayIsStudyDay: boolean;
}

export interface UserProfile {
  uid: string;
  email: string;
  isSuperUser: boolean;
  groupIds: string[];
  displayName?: string;
  photoUrl?: string;
  mustChangePassword?: boolean;
  tempPassword?: string;
  lastLoginAt?: string;
  lastAttendanceUpdateAt?: string;
}

export { TIME_SLOTS } from '../utils/attendance-percent';

export interface DayFlags {
  accounted: boolean;
  transferred: boolean;
}
