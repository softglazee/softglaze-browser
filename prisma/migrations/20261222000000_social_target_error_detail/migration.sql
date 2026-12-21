-- Social Publisher: the platform's own error fields for a failed post (JSON text). Existing rows keep NULL.
ALTER TABLE "SocialPostTarget" ADD COLUMN "errorDetail" TEXT;
