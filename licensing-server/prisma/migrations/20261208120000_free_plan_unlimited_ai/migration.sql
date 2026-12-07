-- Every plan gets all SoftGlaze AI tools (owner decision, 8 Dec 2026): the Free plan loses its 25 AI actions a day.
-- Data only, no schema change. Only a Free plan row that still holds the built-in values changes; a plan an admin
-- edited is left alone. Safe to run twice.
UPDATE `Plan`
SET `limits` = JSON_SET(`limits`, '$.aiActionsPerDay', CAST('null' AS JSON))
WHERE `key` = 'free' AND `tier` = 'free' AND JSON_EXTRACT(`limits`, '$.aiActionsPerDay') = 25;

UPDATE `Plan`
SET `features` = CAST(REPLACE(CAST(`features` AS CHAR), '"25 AI actions per day"', '"Unlimited AI actions"') AS JSON)
WHERE `key` = 'free' AND `tier` = 'free' AND CAST(`features` AS CHAR) LIKE '%"25 AI actions per day"%';
