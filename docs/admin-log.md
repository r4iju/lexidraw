# Admin log and alerts

`AdminAuditEvents` holds who, when, what, a target id and, for exports, a
count. The entries below never hold names, contents or search terms. Nothing in
the app edits or deletes entries, but an account's entries go with it when it is
deleted.

Changes made to users and files on the admin pages are logged where they happen.
`apps/lexidraw/src/server/audit/admin-activity.ts` adds these events. A log
write that fails goes to the server log and never stops anyone's work.

| Event | Message to the owner |
| --- | --- |
| An administrator was added or removed | Every time. The list is compared at each sign-in, after a role change and by the hourly `bucket-cleanup` job, so a change made straight in the database is noticed too. |
| An administrator signed in | When that mix of country, browser and system is new for them. |
| A backup, the list of accounts or the list of files was downloaded | Once a day per person and kind. |

Messages go to the Slack webhook in `OWNER_ALERT_SLACK_WEBHOOK` and name people
by account id only. Without it, events are still logged and the server log says
what wasn't sent. The first check that finds it set sends one test message with
the number of administrators.

A changed webhook takes effect with the next release. The test message is sent
only once ever, so a later change isn't confirmed by a new one.

The first check ever only records the administrators there are. A message about
administrators that Slack refuses is tried again by the next check.
