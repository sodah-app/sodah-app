"use client";

import TimeSheetMain from "./app/timesheets/TimeSheetMain";

/**
 * Attendance-only workspace entry. It deliberately skips business/WhatsApp
 * onboarding and mounts the existing attendance sheets and panels inside the
 * persistent Attendance Management navigation shell.
 */
export default function AttendanceManagementLanding() {
  return <TimeSheetMain attendanceWorkspace />;
}
