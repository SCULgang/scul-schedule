-- MySQL only: run after the portable part of schema.sql. MySQL 5.7 defaults to latin1, which
-- can't store every callsign, title or note.
alter table scheduler_pilot          convert to character set utf8mb4 collate utf8mb4_unicode_ci;
alter table scheduler_session        convert to character set utf8mb4 collate utf8mb4_unicode_ci;
alter table scheduler_used_assertion convert to character set utf8mb4 collate utf8mb4_unicode_ci;
alter table scheduler_schedule       convert to character set utf8mb4 collate utf8mb4_unicode_ci;
alter table scheduler_invitee        convert to character set utf8mb4 collate utf8mb4_unicode_ci;
alter table scheduler_answer         convert to character set utf8mb4 collate utf8mb4_unicode_ci;
alter table scheduler_response       convert to character set utf8mb4 collate utf8mb4_unicode_ci;
