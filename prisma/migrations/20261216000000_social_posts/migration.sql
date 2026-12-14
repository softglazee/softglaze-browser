-- Social Publisher posts and their per-account targets. New tables only; nothing existing changes.
CREATE TABLE "SocialPost" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "profileId" INTEGER,
    "title" TEXT NOT NULL DEFAULT '',
    "caption" TEXT NOT NULL DEFAULT '',
    "tags" TEXT NOT NULL DEFAULT '[]',
    "videoPath" TEXT NOT NULL,
    "coverPath" TEXT,
    "coverFrameMs" INTEGER,
    "scheduledAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdBy" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "SocialPostTarget" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "postId" INTEGER NOT NULL,
    "socialAccountId" INTEGER,
    "platform" TEXT NOT NULL,
    "title" TEXT,
    "caption" TEXT,
    "privacy" TEXT,
    "options" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "externalId" TEXT,
    "permalink" TEXT,
    "error" TEXT,
    "errorCode" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME,
    "startedAt" DATETIME,
    "publishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SocialPostTarget_postId_fkey" FOREIGN KEY ("postId") REFERENCES "SocialPost" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SocialPost_status_scheduledAt_idx" ON "SocialPost"("status", "scheduledAt");
CREATE INDEX "SocialPost_profileId_idx" ON "SocialPost"("profileId");
CREATE INDEX "SocialPostTarget_postId_idx" ON "SocialPostTarget"("postId");
CREATE INDEX "SocialPostTarget_status_nextAttemptAt_idx" ON "SocialPostTarget"("status", "nextAttemptAt");
CREATE INDEX "SocialPostTarget_socialAccountId_idx" ON "SocialPostTarget"("socialAccountId");
