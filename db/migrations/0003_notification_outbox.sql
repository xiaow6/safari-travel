-- Schema version 3: e-mail outbox (DBState.notificationOutbox).
select safiri_create_collection('notificationOutbox', 'notification_outbox');

-- The delivery loop looks for due work; keep that cheap for later queries.
create index notification_outbox_status_idx on notification_outbox ((doc->>'status'));
