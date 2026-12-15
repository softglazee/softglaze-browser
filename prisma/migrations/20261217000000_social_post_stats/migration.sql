-- Social Publisher Posts library: the latest numbers on each target and the history of snapshots. Existing rows keep NULL.
ALTER TABLE "SocialPostTarget" ADD COLUMN "statViews" INTEGER;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statLikes" INTEGER;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statComments" INTEGER;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statShares" INTEGER;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statSaves" INTEGER;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statReach" INTEGER;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statsAt" DATETIME;
ALTER TABLE "SocialPostTarget" ADD COLUMN "statsError" TEXT;

CREATE TABLE "SocialPostStat" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "targetId" INTEGER NOT NULL,
    "capturedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "views" INTEGER,
    "likes" INTEGER,
    "comments" INTEGER,
    "shares" INTEGER,
    "saves" INTEGER,
    "reach" INTEGER,
    CONSTRAINT "SocialPostStat_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "SocialPostTarget" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SocialPostStat_targetId_capturedAt_idx" ON "SocialPostStat"("targetId", "capturedAt");
CREATE INDEX "SocialPostStat_capturedAt_idx" ON "SocialPostStat"("capturedAt");
