-- Outreach the AI turned down as not outreach was all mail with nothing to do with jobs (an account
-- statement, a spam): it moves to not_job, which is never shown or counted. From now on the AI says
-- which turned-down mail is still job mail, and only that stays under Not outreach.
UPDATE `mail_message` SET `signal` = 'not_job'
WHERE `kind` = 'outreach' AND `signal` = 'not_outreach';
