-- Every plan gets all SoftGlaze AI tools (owner decision, 8 Dec 2026): the Free plan loses its 25 AI actions a day.
-- Data only, no schema change. Only a Free plan row that still holds the built-in values changes; a plan an admin
-- edited is left alone. Safe to run twice.
-- Written for MariaDB as well as MySQL: CAST(.. AS JSON) is MySQL only and failed on production (MariaDB 12).
UPDATE `Plan`
SET `limits` = JSON_SET(`limits`, '$.aiActionsPerDay', JSON_EXTRACT('null', '$'))
WHERE `key` = 'free' AND `tier` = 'free' AND JSON_EXTRACT(`limits`, '$.aiActionsPerDay') = 25;

UPDATE `Plan`
SET `features` = REPLACE(`features`, '"25 AI actions per day"', '"Unlimited AI actions"')
WHERE `key` = 'free' AND `tier` = 'free' AND `features` LIKE '%"25 AI actions per day"%';
