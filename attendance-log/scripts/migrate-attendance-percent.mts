import { existsSync, readFileSync } from 'node:fs';
import { deleteApp, initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { collection, doc, getDocs, getFirestore, writeBatch } from 'firebase/firestore';
import {
  computeAttendancePercents,
  TIME_SLOTS,
  type PercentDay,
} from '../src/app/core/utils/attendance-percent.ts';

const firebaseConfig = {
  apiKey: process.env.FIREBASE_API_KEY ?? 'AIzaSyDMwd5Nhar76_SfCEIbcxFgmTSG6eJPz-g',
  authDomain: process.env.FIREBASE_AUTH_DOMAIN ?? 'attendance-log-3a673.firebaseapp.com',
  projectId: process.env.FIREBASE_PROJECT_ID ?? 'attendance-log-3a673',
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET ?? 'attendance-log-3a673.firebasestorage.app',
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID ?? '1070989838472',
  appId: process.env.FIREBASE_APP_ID ?? '1:1070989838472:web:4b374fce1d7cad3fbcf73d',
};

const envFile = '.env.local';
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

const email = process.env.FIREBASE_EMAIL;
const password = process.env.FIREBASE_PASSWORD;

if (!email || !password) {
  console.error('Set FIREBASE_EMAIL and FIREBASE_PASSWORD in environment or .env.local');
  process.exit(1);
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

interface StudentDoc {
  id: string;
  studentGroupId: string;
  attendancePercent?: number;
}

interface DayDoc extends PercentDay {
  studentGroupId: string;
}

async function main(): Promise<void> {
  await signInWithEmailAndPassword(auth, email!, password!);
  console.log(`Signed in as ${email}`);

  const [studentsSnap, daysSnap] = await Promise.all([
    getDocs(collection(db, 'students')),
    getDocs(collection(db, 'scheduleDays')),
  ]);

  const students = studentsSnap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as Omit<StudentDoc, 'id'>),
  }));
  const days = daysSnap.docs.map((d) => d.data() as DayDoc);

  const studentsByGroup = new Map<string, StudentDoc[]>();
  for (const student of students) {
    const list = studentsByGroup.get(student.studentGroupId) ?? [];
    list.push(student);
    studentsByGroup.set(student.studentGroupId, list);
  }

  const daysByGroup = new Map<string, PercentDay[]>();
  for (const day of days) {
    const list = daysByGroup.get(day.studentGroupId) ?? [];
    list.push(day);
    daysByGroup.set(day.studentGroupId, list);
  }

  const updates: Array<{ id: string; percent: number; current?: number }> = [];
  for (const [groupId, groupStudents] of studentsByGroup) {
    const percents = computeAttendancePercents(
      daysByGroup.get(groupId) ?? [],
      groupStudents.map((s) => s.id),
      TIME_SLOTS,
    );
    for (const student of groupStudents) {
      const percent = percents.get(student.id) ?? 0;
      if (student.attendancePercent !== percent) {
        updates.push({ id: student.id, percent, current: student.attendancePercent });
      }
    }
  }

  for (let i = 0; i < updates.length; i += 400) {
    const batch = writeBatch(db);
    updates.slice(i, i + 400).forEach((u) => {
      batch.update(doc(db, 'students', u.id), { attendancePercent: u.percent });
    });
    await batch.commit();
  }

  console.log(`Students: ${students.length}, days: ${days.length}, updated: ${updates.length}`);
  await signOut(auth);
  await deleteApp(app);
}

main().catch(async (err) => {
  console.error('Migration failed:', err);
  await deleteApp(app).catch(() => {});
  process.exitCode = 1;
});
