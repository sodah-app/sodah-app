SODAH ATTENDANCE — CHECK-IN/CHECK-OUT STABILITY PATCH

Replace these two files in your project root:
- TimeSheetMain.jsx
- timesheet.css

What this patch changes:
1. Prevents automatic checkout from immediately closing a late check-in merely because the scheduled end time has already passed. Late check-ins remain active and show Checkout Pending until an allowed checkout is recorded.
2. The check-in/check-out button tooltip now shows the recorded check-in or last check-out time when hovered.
3. Face attendance prioritizes the employee's current-day attendance row before older rows, so the kiosk updates the current dashboard record.
4. Keeps the existing top toolbar, sidebar, sheet layout, and camera panel intact.

After replacing the files, restart the Next.js app and test in staging:
- Check in before scheduled start, during working hours, and after scheduled end.
- Check out using the row button.
- Check in and check out using the face kiosk.
- Confirm the same employee row/status and button update on the dashboard.

Important: This patch was syntax/ZIP checked, but a live database and camera runtime test still needs to be performed in your deployment environment.
